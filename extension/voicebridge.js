// voicebridge.js — isolated-world content script on the NCC agent desktop.
// Relays extension messages to inject.js (MAIN world) and its replies back.
window.addEventListener('message', (ev) => {
  const m = ev.data; if (ev.source !== window || !m || !m.__xt) return;
  chrome.runtime.sendMessage(Object.assign({ from: 'voice-tab' }, m)).catch(() => {});
});
chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (!msg || msg.target !== 'voice-tab') return;
  window.postMessage(Object.assign({ __xtCmd: 1 }, msg), '*');
  sendResponse({ ok: true });
});
window.postMessage({ __xtCmd: 1, type: 'state' }, '*');
