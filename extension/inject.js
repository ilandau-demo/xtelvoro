// inject.js — runs in the MAIN world of the agent desktop (NEXT at
// next.nextiva.io, NCC at nextiva.thrio.io / *.thrio.io) at document_start.
// Makes the audio the desktop sends to the call = (microphone + synthesised
// speech). It hooks every way a page can hand a microphone to WebRTC:
//   navigator.mediaDevices.getUserMedia, the legacy navigator.getUserMedia /
//   webkitGetUserMedia, RTCPeerConnection.addTrack / addStream and
//   RTCRtpSender.replaceTrack — so it works whichever softphone stack the
//   desktop uses. Speech arrives as decoded audio from the extension through
//   window.postMessage (relayed by voicebridge.js).
(() => {
  if (window.__xtelvoroVoice) return;
  const state = { ctx: null, dest: null, micGain: null, ttsGain: null, mics: [], hooked: 0, speaking: 0, plays: 0, mode: 'duck', monitor: false, monitorGain: null, hooks: [] };
  window.__xtelvoroVoice = state;
  const md = navigator.mediaDevices;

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

  // Wraps one raw microphone track: returns a track carrying mic + speech.
  // The mixed track is a clone of the destination's, so each hook can be
  // stopped on its own; stop/enabled/getSettings are forwarded to the real mic.
  function mix(track, via) {
    if (!track || track.kind !== 'audio' || track.__xtMixed) return track;
    const ctx = graph();
    const src = ctx.createMediaStreamSource(new MediaStream([track]));
    src.connect(state.micGain);
    const t = state.dest.stream.getAudioTracks()[0].clone();
    t.__xtMixed = true;
    state.mics.push({ track, src, out: t });
    state.hooked++; state.hooks.push(via);
    const realStop = t.stop.bind(t);
    t.stop = () => { try { track.stop(); } catch {} try { src.disconnect(); } catch {} state.hooked = Math.max(0, state.hooked - 1); realStop(); };
    track.addEventListener('ended', () => { try { src.disconnect(); } catch {} state.hooked = Math.max(0, state.hooked - 1); });
    Object.defineProperty(t, 'label', { get: () => track.label + ' (XTelvoro)' });
    const origSettings = t.getSettings.bind(t);
    t.getSettings = () => Object.assign({}, origSettings(), track.getSettings());
    let enabled = track.enabled;
    Object.defineProperty(t, 'enabled', { get: () => enabled, set: (v) => { enabled = !!v; track.enabled = enabled; } });
    post({ type: 'xt-voice-state', hooked: state.hooked, via });
    return t;
  }
  function mixStream(stream, via) {
    if (!stream || !stream.getAudioTracks || !stream.getAudioTracks().length) return stream;
    try {
      const out = new MediaStream([...stream.getAudioTracks().map((a) => mix(a, via)), ...stream.getVideoTracks()]);
      return out;
    } catch (e) { return stream; }
  }

  // 1. modern getUserMedia
  if (md && md.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async function (constraints) {
      const stream = await orig(constraints);
      if (!constraints || !constraints.audio) return stream;
      return mixStream(stream, 'getUserMedia');
    };
  }
  // 2. legacy callback-style getUserMedia (older softphone stacks)
  for (const name of ['getUserMedia', 'webkitGetUserMedia', 'mozGetUserMedia']) {
    const legacy = navigator[name];
    if (typeof legacy !== 'function') continue;
    navigator[name] = function (constraints, ok, err) {
      return legacy.call(navigator, constraints, (stream) => ok(constraints && constraints.audio ? mixStream(stream, name) : stream), err);
    };
  }
  // 3. whatever reaches a peer connection
  if (window.RTCPeerConnection) {
    const P = RTCPeerConnection.prototype;
    if (P.addTrack) { const o = P.addTrack; P.addTrack = function (track, ...streams) { return o.call(this, track && track.kind === 'audio' ? mix(track, 'addTrack') : track, ...streams); }; }
    if (P.addStream) { const o = P.addStream; P.addStream = function (stream) { return o.call(this, mixStream(stream, 'addStream')); }; }
    if (window.RTCRtpSender && RTCRtpSender.prototype.replaceTrack) {
      const o = RTCRtpSender.prototype.replaceTrack;
      RTCRtpSender.prototype.replaceTrack = function (track) { return o.call(this, track && track.kind === 'audio' ? mix(track, 'replaceTrack') : track); };
    }
  }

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
    state.speaking++; state.plays++;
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
    else if (m.type === 'state') post({ type: 'xt-voice-state', hooked: state.hooked, hooks: state.hooks.slice(-3), ctx: state.ctx ? state.ctx.state : 'none' });
  });
  post({ type: 'xt-voice-ready', hooked: state.hooked });
})();
