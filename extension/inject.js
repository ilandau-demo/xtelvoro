// inject.js — runs in the MAIN world of the NCC agent desktop at document_start.
// Wraps getUserMedia so the audio track the desktop sends to the call is
// (microphone + synthesised speech). Speech arrives as decoded audio from the
// extension through window.postMessage (relayed by voicebridge.js).
(() => {
  if (window.__xtelvoroVoice) return;
  const state = { ctx: null, dest: null, micGain: null, ttsGain: null, mics: [], hooked: 0, speaking: 0, mode: 'duck', monitor: false, monitorGain: null };
  window.__xtelvoroVoice = state;
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;
  const orig = md.getUserMedia.bind(md);

  function graph() {
    if (state.ctx) return state.ctx;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    state.ctx = ctx;
    state.dest = ctx.createMediaStreamDestination();
    state.micGain = ctx.createGain(); state.micGain.gain.value = 1;
    state.ttsGain = ctx.createGain(); state.ttsGain.gain.value = 1;
    state.micGain.connect(state.dest); state.ttsGain.connect(state.dest);
    state.monitorGain = ctx.createGain(); state.monitorGain.gain.value = 0; state.ttsGain.connect(state.monitorGain); state.monitorGain.connect(ctx.destination);
    return ctx;
  }

  md.getUserMedia = async function (constraints) {
    const stream = await orig(constraints);
    if (!constraints || !constraints.audio || !stream.getAudioTracks().length) return stream;
    try {
      const ctx = graph();
      const src = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      src.connect(state.micGain);
      state.mics.push({ stream, src });
      state.hooked++;
      const out = new MediaStream([...state.dest.stream.getAudioTracks(), ...stream.getVideoTracks()]);
      // keep the hardware mic in step with the track the page controls
      const t = out.getAudioTracks()[0];
      const realStop = t.stop.bind(t);
      t.stop = () => { stream.getAudioTracks().forEach((x) => x.stop()); try { src.disconnect(); } catch {} state.hooked = Math.max(0, state.hooked - 1); realStop(); };
      Object.defineProperty(t, 'label', { get: () => stream.getAudioTracks()[0].label + ' (XTelvoro)' });
      const origSettings = t.getSettings.bind(t);
      t.getSettings = () => Object.assign({}, origSettings(), stream.getAudioTracks()[0].getSettings());
      let enabled = true;
      Object.defineProperty(t, 'enabled', { get: () => enabled, set: (v) => { enabled = !!v; stream.getAudioTracks().forEach((x) => x.enabled = enabled); } });
      post({ type: 'xt-voice-state', hooked: state.hooked });
      return out;
    } catch (e) { return stream; }
  };

  function post(m) { window.postMessage(Object.assign({ __xt: 1 }, m), '*'); }

  let current = null;
  async function say(b64, opts) {
    const ctx = graph();
    if (ctx.state !== 'running') { try { await ctx.resume(); } catch {} }
    const bin = atob(b64); const buf = new ArrayBuffer(bin.length); const u8 = new Uint8Array(buf); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    let audio; try { audio = await ctx.decodeAudioData(buf); } catch (e) { post({ type: 'xt-voice-done', id: opts.id, error: 'decode: ' + e.message }); return; }
    stop();
    const node = ctx.createBufferSource(); node.buffer = audio; node.connect(state.ttsGain);
    state.mode = opts.mode || state.mode; state.monitorGain.gain.value = opts.monitor ? 0.6 : 0;
    if (state.mode === 'duck') state.micGain.gain.setTargetAtTime(0.05, ctx.currentTime, 0.02);
    state.speaking++;
    current = node;
    node.onended = () => { if (current === node) { current = null; state.micGain.gain.setTargetAtTime(1, ctx.currentTime, 0.05); } post({ type: 'xt-voice-done', id: opts.id, seconds: audio.duration }); };
    node.start();
    post({ type: 'xt-voice-started', id: opts.id, seconds: audio.duration, hooked: state.hooked });
  }
  function stop() { if (current) { try { current.stop(); } catch {} current = null; } if (state.ctx) state.micGain.gain.setTargetAtTime(1, state.ctx.currentTime, 0.05); }

  window.addEventListener('message', (ev) => {
    const m = ev.data; if (!m || !m.__xtCmd) return;
    if (m.type === 'say') say(m.b64, m);
    else if (m.type === 'stop') stop();
    else if (m.type === 'state') post({ type: 'xt-voice-state', hooked: state.hooked, ctx: state.ctx ? state.ctx.state : 'none' });
  });
  post({ type: 'xt-voice-ready' });
})();
