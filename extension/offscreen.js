// offscreen.js — hosts one PresenceEngine per account so the polling survives
// the service worker sleeping, and runs the local Piper voice. Talks to
// background.js over runtime messages; every account-bound message carries
// `account` (the account id).
const engines = new Map();                 // accountId -> PresenceEngine

function emit(accountId) { return (snap) => chrome.runtime.sendMessage({ type: 'team', account: accountId, snap }).catch(() => {}); }
function eng(msg) { return engines.get(msg.account) || (engines.size === 1 ? [...engines.values()][0] : null); }

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return;
  switch (msg.type) {
    case 'team-start': {
      const id = msg.cfg.id || msg.account || 'a1';
      const old = engines.get(id); if (old) old.stop();
      const e = new Thrio.PresenceEngine(msg.cfg, emit(id)); e.accountId = id; e.accountLabel = msg.cfg.label || msg.cfg.username;
      engines.set(id, e); e.start();
      sendResponse({ ok: true }); return;
    }
    case 'team-stop': {
      const ids = msg.account ? [msg.account] : [...engines.keys()];
      for (const id of ids) { const e = engines.get(id); if (e) e.stop(); engines.delete(id); }
      sendResponse({ ok: true }); return;
    }
    case 'team-snapshot': { const e = eng(msg); sendResponse(e ? e.snapshot() : null); return; }
    case 'team-health': {
      if (msg.account) { const e = engines.get(msg.account); sendResponse(e ? e.health() : { running: false }); return; }
      const out = {}; for (const [id, e] of engines) out[id] = e.health(); sendResponse(out); return;
    }
    case 'call-action': {
      const e = eng(msg);
      if (!e) { sendResponse({ ok: false, error: 'engine not running for this account' }); return; }
      e.client.callAction(msg.actions, msg.name, msg.ctx || {}).then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    case 'refs': {
      const e = eng(msg);
      if (!e) { sendResponse(null); return; }
      const c = e.client;
      (async () => {
        if (!c.token) await c.login();
        const out = {};
        for (const [k, fn] of [['campaigns', () => c.campaigns()], ['queues', () => c.queuesList()], ['dispositions', () => c.dispositions()]]) {
          try { out[k] = await fn(); } catch (err) { out[k] = []; out[k + '_error'] = String(err.message || err); }
        }
        e.refs = out;
        sendResponse(out);
      })();
      return true;
    }
    case 'contacts': {
      const e = eng(msg);
      if (!e) { sendResponse([]); return; }
      e.client.contactsSearch(msg.q).then(sendResponse).catch(() => sendResponse([]));
      return true;
    }
    case 'sup-workitems': {
      const e = eng(msg);
      if (!e) { sendResponse({ ok: false, error: 'engine not running for this account' }); return; }
      e.client.supervisorWorkitems(msg.user).then((list) => sendResponse({ ok: true, workitems: list })).catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
      return true;
    }
    case 'history': {
      const e = eng(msg);
      if (!e) { sendResponse({ ok: false, error: 'engine not running for this account' }); return; }
      e.client.history(msg.range, msg.q).then((list) => sendResponse({ ok: true, items: list })).catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
      return true;
    }
    case 'contact-get': {
      const e = eng(msg);
      if (!e) { sendResponse({ ok: false, error: 'engine not running for this account' }); return; }
      e.client.contactGet(msg.id).then((c) => sendResponse({ ok: true, contact: c })).catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
      return true;
    }
    case 'contact-create': {
      const e = eng(msg);
      if (!e) { sendResponse({ ok: false, error: 'engine not running for this account' }); return; }
      e.client.contactCreate(msg.fields || {}).then((c) => sendResponse({ ok: true, contact: c })).catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
      return true;
    }
    case 'me-session': {
      const e = eng(msg);
      sendResponse(e && e.meSession ? JSON.parse(JSON.stringify(e.meSession, (k, v) => (/token|password|secret|identity/i.test(k) ? '[redacted]' : v))) : null);
      return;
    }
    case 'team-probe':
      Thrio.probe(msg.cfg).then(sendResponse).catch((err) => sendResponse({ ok: false, steps: [{ step: 'probe', ok: false, error: String(err) }] }));
      return true;
    case 'beep': {
      try {
        const ctx = new AudioContext();
        const t = ctx.currentTime;
        [0, 0.18].forEach((off) => {
          const osc = ctx.createOscillator(); const g = ctx.createGain();
          osc.type = 'sine'; osc.frequency.value = 880;
          g.gain.setValueAtTime(0.0001, t + off); g.gain.exponentialRampToValueAtTime(0.25, t + off + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.15);
          osc.connect(g).connect(ctx.destination); osc.start(t + off); osc.stop(t + off + 0.16);
        });
        setTimeout(() => ctx.close(), 600);
      } catch {}
      sendResponse({ ok: true }); return;
    }
    case 'ping':
      sendResponse({ ok: true, running: [...engines.keys()] }); return;
    // ---- Piper (local, free voice) ----
    case 'piper-say':
      piperSay(msg.text, msg.voiceId).then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
      return true;
    case 'piper-status':
      sendResponse(Object.assign({}, piperStatus, { ready: !!piperSession, voiceId: piperVoice })); return;
    case 'piper-voices':
      piperVoices(msg.refresh).then(sendResponse).catch((err) => sendResponse({ error: String(err.message || err), installed: [], all: [] }));
      return true;
    case 'piper-download':
      piperDownload(msg.voiceId).then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
      return true;
    case 'piper-remove':
      piperLib().then((p) => p.remove(msg.voiceId)).then(() => { if (piperVoice === msg.voiceId) { piperSession = null; piperVoice = null; } sendResponse({ ok: true }); }).catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
      return true;
  }
});

// ---------- Piper ----------
// piper-bundle.js = piper-tts-web + onnxruntime-web, bundled locally (no CDN:
// extensions may not load remote code). Voices come from Hugging Face on
// first use and are cached in the extension's private file system (OPFS).
let piperMod = null, piperSession = null, piperVoice = null;
const piperStatus = { phase: 'idle', loaded: 0, total: 0, error: null, voices: null };
async function piperLib() {
  if (!piperMod) piperMod = await import(chrome.runtime.getURL('piper/piper-bundle.js'));
  return piperMod;
}
const WASM_PATHS = () => ({ onnxWasm: chrome.runtime.getURL('piper/ort/'), piperData: chrome.runtime.getURL('piper/piper_phonemize.data'), piperWasm: chrome.runtime.getURL('piper/piper_phonemize.wasm') });
function progress(p) { if (p && p.total) { piperStatus.loaded = p.loaded; piperStatus.total = p.total; piperStatus.phase = /inference/i.test(p.url || '') ? 'synthesising' : 'downloading'; } }
async function piperEnsure(voiceId) {
  const lib = await piperLib();
  if (piperSession && piperVoice === voiceId) return piperSession;
  piperStatus.phase = 'loading'; piperStatus.error = null;
  if (lib.ort && lib.ort.env && lib.ort.env.wasm) { lib.ort.env.wasm.numThreads = 1; lib.ort.env.wasm.wasmPaths = WASM_PATHS().onnxWasm; }
  // the library keeps a singleton; create() re-points it at the new voice
  piperSession = await lib.TtsSession.create({ voiceId, progress, wasmPaths: WASM_PATHS(), logger: () => {} });
  piperVoice = voiceId;
  piperStatus.phase = 'ready';
  return piperSession;
}
async function piperSay(text, voiceId) {
  const id = voiceId || 'en_US-lessac-medium';
  const s = await piperEnsure(id);
  piperStatus.phase = 'synthesising';
  const t0 = Date.now();
  const wav = await s.predict(text);                 // Blob (audio/wav)
  const buf = new Uint8Array(await wav.arrayBuffer());
  let b = ''; for (let i = 0; i < buf.length; i += 0x8000) b += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  piperStatus.phase = 'ready';
  return { ok: true, b64: btoa(b), bytes: buf.length, provider: 'piper', voiceId: id, ms: Date.now() - t0, mime: 'audio/wav' };
}
async function piperVoices(refresh) {
  const lib = await piperLib();
  let installed = []; try { installed = await lib.stored(); } catch {}
  let all = piperStatus.voices;
  if (!all || refresh) {
    try { all = (await lib.voices()).map((v) => ({ id: v.key, name: v.name, language: v.language && (v.language.name_english || v.language.code), quality: v.quality, size: v.files ? Object.values(v.files).reduce((a, f) => a + (f.size_bytes || 0), 0) : 0 })); }
    catch (e) { all = null; piperStatus.error = 'voice list: ' + (e.message || e); }
    piperStatus.voices = all;
  }
  return { installed, all: all || [], error: piperStatus.error };
}
async function piperDownload(voiceId) {
  const lib = await piperLib();
  piperStatus.phase = 'downloading'; piperStatus.loaded = 0; piperStatus.total = 0; piperStatus.error = null;
  try {
    await lib.download(voiceId, progress);
    // the library resolves before the files are written to the browser's
    // storage (its write is not awaited): wait until the voice is listed
    piperStatus.phase = 'saving';
    for (let i = 0; i < 120; i++) { let have = []; try { have = await lib.stored(); } catch {} if (have.includes(voiceId)) break; await new Promise((r) => setTimeout(r, 250)); }
    piperStatus.phase = 'idle'; return { ok: true };
  } catch (e) { piperStatus.phase = 'idle'; piperStatus.error = String(e.message || e); return { ok: false, error: piperStatus.error }; }
}
