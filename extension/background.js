// background.js — service worker. Starts the offscreen engine whenever the
// extension is enabled, keeps the badge, evaluates "notify me" rules.
const OFFSCREEN_URL = 'offscreen.html';
// Default call-control map (hold path confirmed by the user; siblings inferred). Saved maps override.
const DEFAULT_ACTIONS = {
  // confirmed on the tenant (HAR) or documented at api.thrio.com → Workitem
  hold:       { method: 'POST', path: '/users/api/calls/{callId}/hold', body: '{}' },
  resume:     { method: 'POST', path: '/users/api/calls/{callId}/bridge', body: '{}' },
  mute:       { method: 'GET', path: '/users/api/calls/muteme', body: '', fallbackMethod: false },
  unmute:     { method: 'DELETE', path: '/users/api/calls/muteme', body: '', fallbackMethod: false },
  hangup:     { method: 'POST', path: '/users/api/calls/{callId}/hangup', body: '{}' },
  dtmf:       { method: 'POST', path: '/users/api/calls/{callId}/dtmf/{digits}', body: '{}', fallbackMethod: false },
  record:     { method: 'POST', path: '/users/api/calls/{callId}/record', body: '{}', fallbackMethod: false },
  record_stop:{ method: 'DELETE', path: '/users/api/calls/{callId}/record', body: '', fallbackMethod: false },
  disposition:{ method: 'POST', path: '/users/api/workitems/{workitem}/disposition', body: '{"dispositionId":"{disposition}","id":"{disposition}","mediaType":"{kind}","summary":{summaryJson}}', fallbackMethod: false },
  // my own ACD status: POST /users/api/status exists (405 on GET, 400 on a wrong body; /status/{id} is 404). The
  // desktop posts whole objects (seen for dispositions), so the catalogue's status document goes first; then two smaller shapes
  set_status:     { method: 'POST', path: '/users/api/status', body: '{statusJson}', fallbackMethod: false },
  set_status_alt: { method: 'POST', path: '/users/api/status', body: '{"statusId":"{status}","status":{statusCode}}', fallbackMethod: false },
  set_status_alt2:{ method: 'POST', path: '/users/api/status', body: '{"_id":"{status}","name":"{statusName}"}', fallbackMethod: false },
  // supervisor (documented: Dashboards/User): listen / whisper-coach / barge-join a teammate's calls, stop
  sup_listen: { method: 'POST', path: '/users/api/supervisor/users/{target}/listen', body: '{}', fallbackMethod: false },
  sup_coach:  { method: 'POST', path: '/users/api/supervisor/users/{target}/coach', body: '{}', fallbackMethod: false },
  sup_join:   { method: 'POST', path: '/users/api/supervisor/users/{target}/join', body: '{}', fallbackMethod: false },
  sup_record: { method: 'POST', path: '/users/api/supervisor/users/{target}/record', body: '{}', fallbackMethod: false },
  sup_stop:   { method: 'DELETE', path: '/users/api/supervisor', body: '{}', fallbackMethod: false },
  transfer:          { method: 'POST', path: '/users/api/calls/{callId}/usertransfer/{target}', body: '{}' },
  transfer_number:   { method: 'POST', path: '/users/api/calls/{callId}/externaltransfer', body: '{"number":{numberJson},"campaignId":"{campaign}"}', fallbackMethod: false },
  transfer_queue:    { method: 'POST', path: '/users/api/calls/{callId}/queuetransfer/{queue}', body: '{"priority":{priority}}', fallbackMethod: false },
  consult_warm:      { method: 'POST', path: '/users/api/users/{target}/calls', body: '{"campaignId":"{campaign}","clientContext":{"transferContext":{"sourceWorkitemId":"{workitem}","transferee":{"id":"{contactId}"}}}}', fallbackMethod: false },
  consult_warm_number:{ method: 'POST', path: '/users/api/calls', body: '{"to":{numberJson},"campaignId":"{campaign}","fromAddressOption":{fromOption},"clientContext":{"transferContext":{"sourceWorkitemId":"{workitem}","transferee":{"id":"{contactId}"}}}}', fallbackMethod: false },
  warm_complete:     { method: 'POST', path: '/users/api/calls/warmtransfer', body: '{"workitems":["{workitem}","{consult}"]}', fallbackMethod: false },
  consult_conference:{ method: 'POST', path: '/users/api/users/{target}/calls', body: '{"campaignId":"{campaign}"}', fallbackMethod: false },
  consult_conference_number:{ method: 'POST', path: '/users/api/calls', body: '{"to":{numberJson},"campaignId":"{campaign}","fromAddressOption":{fromOption}}', fallbackMethod: false },
  conference_merge:  { method: 'POST', path: '/users/api/calls/conferenceall', body: '{"addMe":true,"eventName":"Conference All","workitems":["{consult}","{workitem}"]}', fallbackMethod: false },
  dial:       { method: 'POST', path: '/users/api/calls', body: '{"to":{numberJson},"campaignId":"{campaign}","fromAddressOption":{fromOption}}', fallbackMethod: false },
  call_user:  { method: 'POST', path: '/users/api/users/{target}/calls', body: '{}', fallbackMethod: false },
  sms:        { method: 'POST', path: '/users/api/sms', body: '{"to":{numberJson},"campaignId":"{campaign}","fromAddressOption":{fromOption},"message":{messageJson}}', fallbackMethod: false },
};
const MAX_ACCOUNTS = 8;
const lastSnaps = {};                 // accountId -> snapshot
let lastNotify = new Map();           // `${userId}|${event}` -> ts
const MIN_GAP_MS = 20_000;

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onInstalled.addListener(() => { migrateAccounts().then(syncEngine); });
chrome.runtime.onStartup.addListener(() => { migrateAccounts().then(syncEngine); });
chrome.alarms.create('keepalive', { periodInMinutes: 1 });
chrome.alarms.create('update-check', { periodInMinutes: 360, delayInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'keepalive') syncEngine();
  if (a.name === 'update-check') checkForUpdate(false);
  if (a.name.startsWith('sched:')) runSchedule(a.name.slice(6), 'alarm');
  if (a.name.startsWith('schedHang:')) finishScheduledCall(a.name.slice(10));
});
chrome.runtime.onInstalled.addListener(() => planSchedules());
chrome.runtime.onStartup.addListener(() => planSchedules());

// ---- scheduled calls / texts: generate activity in a test tenant while the panel is closed ----
// storage.local.schedules = [{ id, name, enabled, account, kind: call|sms, numbers[], rotate, campaign, fromOption,
//   message, hangupAfter (s), disposition, start (ISO), every (min, 0 = once), count (0 = no cap), end (ISO), jitter (min),
//   runs, next, cursor, last }]; storage.local.schedRuns = the last 300 runs.
const SCHED_MAX_RUNS = 300;
async function getSchedules() { const { schedules = [] } = await chrome.storage.local.get('schedules'); return Array.isArray(schedules) ? schedules : []; }
async function saveSchedules(list) { await chrome.storage.local.set({ schedules: list }); }
// random mode: N runs at random times inside [start, end], at least minGap seconds apart, planned once
function generatePlan(s) {
  const start = s.start ? Date.parse(s.start) : Date.now(), end = s.end ? Date.parse(s.end) : start + 3600000;
  const n = Math.max(1, Math.min(5000, Number(s.total) || 1)), gap = Math.max(5, Number(s.minGap) || 30) * 1000;
  const times = Array.from({ length: n }, () => start + Math.random() * Math.max(0, end - start)).sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) if (times[i] < times[i - 1] + gap) times[i] = times[i - 1] + gap;
  return times.filter((t) => t <= end);
}
function nextRunFor(s, from) {
  if (!s.enabled) return null;
  if (s.mode === 'random') {
    if (!Array.isArray(s.plan) || !s.plan.length) { s.plan = generatePlan(s); s.planIndex = 0; }
    const end = s.end ? Date.parse(s.end) : Infinity;
    let i = s.planIndex || 0;
    while (i < s.plan.length && s.plan[i] < from - 15 * 60000) i++;       // slots missed by more than 15 min are dropped
    s.planIndex = i;
    if (i >= s.plan.length || s.plan[i] > end) return null;
    return Math.max(s.plan[i], from);
  }
  const start = s.start ? Date.parse(s.start) : from;
  const every = Math.max(0, Number(s.every) || 0) * 60000;
  const end = s.end ? Date.parse(s.end) : Infinity;
  if (s.count && s.runs >= s.count) return null;
  let t;
  if (!s.runs) t = Math.max(start, from);                               // first run: at start (or now if start has passed)
  else if (!every) return null;                                         // one-off, already ran
  else { t = Math.max((s.last || start) + every, from); }
  if (s.jitter) t += Math.floor(Math.random() * Number(s.jitter) * 60000);
  if (t > end) return null;
  return t;
}
async function planSchedules() {
  const list = await getSchedules(); const now = Date.now(); let changed = false;
  const alarms = await chrome.alarms.getAll();
  for (const a of alarms) if (a.name.startsWith('sched:') && !list.some((s) => s.enabled && 'sched:' + s.id === a.name)) chrome.alarms.clear(a.name);
  for (const s of list) {
    // keep a planned time (it may carry jitter); recompute when missing, disabled, or long past (missed while Chrome was closed → runs now)
    let next = s.enabled ? (s.next || null) : null;
    if (s.enabled && (next == null || next < now - (s.mode === 'random' ? 15 * 60000 : 60000))) next = nextRunFor(s, now);
    if (next !== (s.next || null)) { s.next = next; changed = true; }
    if (s.enabled && next == null && s.runs) { s.enabled = false; s.note = 'finished'; changed = true; }
    if (next != null) chrome.alarms.create('sched:' + s.id, { when: next }); else chrome.alarms.clear('sched:' + s.id);
  }
  if (changed) await saveSchedules(list);
  return list;
}
async function logRun(entry) {
  const { schedRuns = [] } = await chrome.storage.local.get('schedRuns');
  schedRuns.unshift(Object.assign({ at: Date.now() }, entry)); if (schedRuns.length > SCHED_MAX_RUNS) schedRuns.length = SCHED_MAX_RUNS;
  await chrome.storage.local.set({ schedRuns });
}
async function actionsMap() { const { callActions } = await chrome.storage.local.get('callActions'); return (callActions && Object.keys(callActions).length) ? callActions : DEFAULT_ACTIONS; }
const pendingHangups = new Map();      // runId -> { account, workitem, disposition, scheduleName }
async function runSchedule(id, why) {
  const list = await getSchedules(); const s = list.find((x) => x.id === id);
  if (!s) return { ok: false, error: 'schedule not found' };
  const numbers = (s.numbers || []).filter(Boolean);
  if (!numbers.length) { await logRun({ schedule: s.id, name: s.name, kind: s.kind, ok: false, error: 'no numbers' }); return { ok: false, error: 'no numbers' }; }
  const account = s.account; const snap = lastSnaps[account]; const me = snap && snap.me;
  // my line is busy (a scheduled call still running, or a real one): try this slot again in 20 s instead of stacking calls
  if (s.kind !== 'sms' && s.waitIfBusy !== false && why !== 'manual' && me && (me.on_call || (me.workitems || []).some((w) => !w.wrapup))) {
    s.next = Date.now() + 20000; s.lastResult = 'busy — retrying'; await saveSchedules(list.map((x) => x.id === s.id ? s : x));
    await logRun({ schedule: s.id, name: s.name, kind: s.kind, ok: true, note: 'line busy, slot retried in 20 s', why });
    chrome.alarms.create('sched:' + s.id, { when: s.next }); return { ok: false, error: 'busy, retrying' };
  }
  const i = s.rotate === false ? 0 : (s.cursor || 0) % numbers.length;
  const number = numbers[i];
  s.cursor = (i + 1) % numbers.length; s.runs = (s.runs || 0) + 1; s.last = Date.now(); s.next = null;
  if (s.mode === 'random' && why !== 'manual') s.planIndex = (s.planIndex || 0) + 1;   // a manual run does not use up a planned slot
  const campaign = s.campaign || (me && (s.kind === 'sms' ? (me.inbox_campaign || me.default_campaign) : me.default_campaign)) || '';
  const ctx = { number, campaign, fromOption: Number(s.fromOption) || 1, message: s.message || '' };
  const r = await sendOffscreen({ type: 'call-action', account, actions: await actionsMap(), name: s.kind === 'sms' ? 'sms' : 'dial', ctx }).catch((e) => ({ ok: false, error: String(e) }));
  const wi = r && r.json && (r.json.workitemId || r.json.id || r.json._id) || null;
  const runId = s.id + ':' + s.runs;
  s.lastResult = r && r.ok ? 'ok' : ('failed: ' + ((r && (r.error || 'HTTP ' + r.status)) || '?'));
  await logRun({ run: runId, schedule: s.id, name: s.name, kind: s.kind, number, campaign, ok: !!(r && r.ok), status: r && r.status, error: r && !r.ok ? (r.error || 'HTTP ' + r.status + (r.body ? ' ' + String(r.body).slice(0, 120) : '')) : null, workitem: wi, why });
  await saveSchedules(list.map((x) => x.id === s.id ? s : x));
  const script = s.kind !== 'sms' && String(s.script || '').trim();
  if (r && r.ok && s.kind !== 'sms' && wi && (Number(s.hangupAfter) > 0 || s.disposition || (script && s.endAfterScript))) {
    pendingHangups.set(runId, { account, workitem: wi, disposition: s.disposition || '', name: s.name, hangup: Number(s.hangupAfter) > 0 || !!(script && s.endAfterScript) });
    await chrome.storage.session.set({ ['hang:' + runId]: pendingHangups.get(runId) });
    if (Number(s.hangupAfter) > 0) {
      const secs = Math.max(1, Number(s.hangupAfter));
      if (secs <= 25) setTimeout(() => finishScheduledCall(runId), secs * 1000); else chrome.alarms.create('schedHang:' + runId, { when: Date.now() + secs * 1000 });
    }
  }
  if (r && r.ok && wi && script) runScript(runId, s, wi, account, number).catch((e) => logRun({ run: runId, name: s.name, kind: 'script', ok: false, error: String(e.message || e) }));
  await planSchedules();
  return { ok: !!(r && r.ok), number, workitem: wi, error: r && !r.ok ? (r.error || 'HTTP ' + r.status) : null };
}
// ---- TTS script for a scheduled call: spoken into the call once it connects ----
// Blank line = next sentence (short pause); [pause N] waits N s; [tones 123#] sends keypad tones;
// {number} {name} {time} {date} are filled in. Needs the agent desktop tab open with the mic hooked.
function parseScript(text, vars) {
  const filled = String(text || '').replace(/\{(number|name|time|date)\}/g, (_, k) => vars[k] || '');
  return filled.split(/\n\s*\n/).map((seg) => seg.trim()).filter(Boolean).map((seg) => {
    let m;
    if ((m = /^\[pause\s+(\d+(?:\.\d+)?)\]$/i.exec(seg))) return { pause: Number(m[1]) };
    if ((m = /^\[tones?\s+([0-9#*wW]+)\]$/i.exec(seg))) return { tones: m[1] };
    return { text: seg.replace(/\s*\n\s*/g, ' ') };
  });
}
const LIVE_STATES = /active|connect|talk|bridged|answered|inprogress/i;
const myWorkitem = (account, wi) => { const me = lastSnaps[account] && lastSnaps[account].me; return (me && (me.workitems || []).find((x) => x.id === wi || x.call_id === wi)) || null; };
async function waitConnected(account, wi, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const w = myWorkitem(account, wi);
    if (w && w.wrapup) return 'ended';
    if (w && (w.connected || LIVE_STATES.test(w.state || '') || (w.on_hold === false && !/ring|dial|offer|alert|init|queue/i.test(w.state || '')))) return 'connected';
    await new Promise((r) => setTimeout(r, 500));
  }
  return 'timeout';
}
const finishedRuns = new Set();        // runIds whose call was already ended (safety hang-up fired, or the far end hung up)
async function runScript(runId, s, wi, account, number) {
  const segs = parseScript(s.script, { number, name: '', time: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), date: new Date().toLocaleDateString() });
  const state = await waitConnected(account, wi, Math.max(10, Number(s.connectWait) || 45) * 1000);
  await logRun({ run: runId, name: s.name, kind: 'connect', workitem: wi, ok: state === 'connected', error: state === 'connected' ? null : 'call not connected (' + state + ')' });
  if (state !== 'connected') { if (s.endAfterScript) await finishScheduledCall(runId); return; }
  await new Promise((r) => setTimeout(r, Math.max(0, s.scriptDelay == null || s.scriptDelay === '' ? 2 : Number(s.scriptDelay)) * 1000));
  const actions = await actionsMap(); let spoken = 0, failed = null;
  const dev = (myWorkitem(account, wi) || {}).device_id || '';
  for (const seg of segs) {
    const w = myWorkitem(account, wi);
    if (finishedRuns.has(runId) || !w || w.wrapup) { failed = 'call ended before the script finished'; break; }
    if (seg.pause) { await new Promise((r) => setTimeout(r, seg.pause * 1000)); continue; }
    if (seg.tones) { const r = await sendOffscreen({ type: 'call-action', account, actions, name: 'dtmf', ctx: { workitem: wi, callId: wi, digits: seg.tones, deviceId: dev } }).catch((e) => ({ ok: false, error: String(e) })); if (!r || !r.ok) { failed = 'tones ' + seg.tones + ': ' + (r && (r.error || 'HTTP ' + r.status)); break; } continue; }
    const r = await voiceSay({ text: seg.text, account });
    if (!r || !r.ok) { failed = r && r.error || 'speak failed'; break; }
    const done = await waitVoiceDone(r.id, 90000);
    if (done.error) { failed = 'playback: ' + done.error; break; }
    spoken++;
    await new Promise((r) => setTimeout(r, 400));
  }
  await logRun({ run: runId, name: s.name, kind: 'script', workitem: wi, ok: !failed, error: failed, note: `${spoken} segment${spoken === 1 ? '' : 's'} spoken` });
  if (s.endAfterScript) { await new Promise((r) => setTimeout(r, 800)); await finishScheduledCall(runId); }
}
async function finishScheduledCall(runId) {
  let p = pendingHangups.get(runId);
  if (!p) { const got = await chrome.storage.session.get('hang:' + runId); p = got['hang:' + runId]; }
  if (!p) return;
  pendingHangups.delete(runId); chrome.storage.session.remove('hang:' + runId); finishedRuns.add(runId);
  const actions = await actionsMap();
  const ctx = { workitem: p.workitem, callId: p.workitem, deviceId: (lastSnaps[p.account] && lastSnaps[p.account].me && (lastSnaps[p.account].me.workitems || []).find((w) => w.id === p.workitem) || {}).device_id || '' };
  if (p.hangup) {
    const r = await sendOffscreen({ type: 'call-action', account: p.account, actions, name: 'hangup', ctx }).catch((e) => ({ ok: false, error: String(e) }));
    await logRun({ run: runId, name: p.name, kind: 'hangup', workitem: p.workitem, ok: !!(r && r.ok), status: r && r.status, error: r && !r.ok ? (r.error || 'HTTP ' + r.status) : null });
  }
  if (p.disposition) {
    const wait = p.hangup ? 4000 : 0;                                   // NCC needs a moment after hang-up before a disposition is accepted
    await new Promise((res) => setTimeout(res, wait));
    const r = await sendOffscreen({ type: 'call-action', account: p.account, actions, name: 'disposition', ctx: Object.assign({}, ctx, { disposition: p.disposition, summary: null, kind: '' }) }).catch((e) => ({ ok: false, error: String(e) }));
    await logRun({ run: runId, name: p.name, kind: 'disposition', workitem: p.workitem, ok: !!(r && r.ok), status: r && r.status, error: r && !r.ok ? (r.error || 'HTTP ' + r.status) : null });
  }
}

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

let creating = null;
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['DOM_PARSER', 'AUDIO_PLAYBACK'],
      justification: 'Keeps the contact-center presence connections alive while the service worker sleeps and runs the local voice.',
    }).catch((e) => { if (!/single offscreen/i.test(String(e))) throw e; }).finally(() => { creating = null; });
  }
  await creating;
}

async function sendOffscreen(msg) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
}

// ---- accounts (up to MAX_ACCOUNTS, like Telvoro's lines) ----
// storage.local.accounts = [{ id, label, enabled, authHost, username, password, hide, pollSec, … }]
// storage.local.currentAccount = id of the account the Team / Phone / Text tabs act on
async function migrateAccounts() {
  const { accounts, teamOnly } = await chrome.storage.local.get(['accounts', 'teamOnly']);
  if (Array.isArray(accounts)) return accounts;
  if (teamOnly && teamOnly.username) {
    const a = Object.assign({ id: 'a1', label: teamOnly.username.split('@')[0] }, teamOnly);
    await chrome.storage.local.set({ accounts: [a], currentAccount: 'a1' });
    await chrome.storage.local.remove('teamOnly');
    return [a];
  }
  return [];
}
async function getAccounts() { const { accounts } = await chrome.storage.local.get('accounts'); return Array.isArray(accounts) ? accounts : migrateAccounts(); }
async function currentAccountId() {
  const { currentAccount } = await chrome.storage.local.get('currentAccount');
  const accounts = await getAccounts();
  if (currentAccount && accounts.some((a) => a.id === currentAccount)) return currentAccount;
  return accounts[0] ? accounts[0].id : null;
}

// Start/stop engines to match the stored accounts.
async function syncEngine() {
  const accounts = (await getAccounts()).filter((a) => a.enabled && a.username && a.password).slice(0, MAX_ACCOUNTS);
  if (!accounts.length) {
    if (await hasOffscreen()) { await sendOffscreen({ type: 'team-stop' }).catch(() => {}); }
    for (const k of Object.keys(lastSnaps)) delete lastSnaps[k];
    chrome.storage.session.set({ teams: {} }).catch(() => {});
    setBadge();
    return;
  }
  const ping = await sendOffscreen({ type: 'ping' }).catch(() => null);
  const running = new Set((ping && ping.running) || []);
  for (const a of accounts) if (!running.has(a.id)) await sendOffscreen({ type: 'team-start', account: a.id, cfg: a }).catch(() => {});
  for (const id of running) if (!accounts.some((a) => a.id === id)) { await sendOffscreen({ type: 'team-stop', account: id }).catch(() => {}); delete lastSnaps[id]; }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.accounts || changes.teamOnly)) {
    // accounts changed: restart every engine with the new config
    sendOffscreen({ type: 'team-stop' }).catch(() => {}).finally(() => { for (const k of Object.keys(lastSnaps)) delete lastSnaps[k]; syncEngine(); });
  }
});

async function withAccount(msg) { return msg.account || await currentAccountId(); }

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === 'team' && msg.snap) {
    const id = msg.account || 'a1';
    const prev = lastSnaps[id];
    lastSnaps[id] = msg.snap;
    chrome.storage.session.set({ teams: lastSnaps }).catch(() => {});
    setBadge();
    judgeTransitions(prev, msg.snap);
    textCheck(prev, msg.snap, id);
    ringCheck(prev, msg.snap);
    return;
  }
  if (msg.type === 'get-team') { currentAccountId().then((cur) => sendResponse({ teams: lastSnaps, current: cur })); return true; }
  if (msg.type === 'get-health') { withAccount(msg).then((account) => sendOffscreen({ type: 'team-health', account: msg.all ? undefined : account })).then(sendResponse).catch(() => sendResponse(null)); return true; }
  if (msg.type === 'probe') { sendOffscreen({ type: 'team-probe', cfg: msg.cfg }).then(sendResponse).catch((e) => sendResponse({ ok: false, steps: [{ step: 'probe', ok: false, error: String(e) }] })); return true; }
  if (msg.type === 'call-action') {
    (async () => {
      const { callActions } = await chrome.storage.local.get('callActions');
      const account = await withAccount(msg);
      return sendOffscreen({ type: 'call-action', account, actions: (callActions && Object.keys(callActions).length) ? callActions : DEFAULT_ACTIONS, name: msg.name, ctx: msg.ctx });
    })().then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'refs') { withAccount(msg).then((account) => sendOffscreen({ type: 'refs', account })).then(sendResponse).catch(() => sendResponse(null)); return true; }
  if (msg.type === 'contacts') { withAccount(msg).then((account) => sendOffscreen({ type: 'contacts', account, q: msg.q })).then(sendResponse).catch(() => sendResponse([])); return true; }
  if (msg.type === 'sup-workitems' || msg.type === 'history') { withAccount(msg).then((account) => sendOffscreen(Object.assign({}, msg, { account }))).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e.message || e) })); return true; }
  if (msg.type === 'sched-plan') { planSchedules().then(sendResponse); return true; }
  if (msg.type === 'sched-run') { runSchedule(msg.id, 'manual').then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e) })); return true; }
  if (msg.type === 'pending-take') { chrome.storage.session.get('pending').then(({ pending }) => { chrome.storage.session.remove('pending'); sendResponse(pending || null); }); return true; }
  if (msg.type === 'contact-get' || msg.type === 'contact-create') { withAccount(msg).then((account) => sendOffscreen(Object.assign({}, msg, { account }))).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e.message || e) })); return true; }
  if (msg.type === 'me-session') { withAccount(msg).then((account) => sendOffscreen({ type: 'me-session', account })).then(sendResponse).catch(() => sendResponse(null)); return true; }
  if (msg.from === 'voice-tab') { voiceTabEvent(msg, _sender); return; }
  if (msg.type === 'voice-state') { withAccount(msg).then((id) => accountApp(id)).then((app) => sendResponse(voiceState(app))).catch(() => sendResponse(voiceState())); return true; }
  if (msg.type === 'voice-say') { voiceSay(msg).then(sendResponse); return true; }
  if (msg.type === 'voice-stop') { voiceStop(msg).then(sendResponse); return true; }
  if (msg.type === 'voice-test') { ttsFetch(msg.text).then((r) => sendResponse(r)).catch((e) => sendResponse({ ok: false, error: String(e.message || e) })); return true; }
  if (msg.type === 'piper-status' || msg.type === 'piper-voices' || msg.type === 'piper-download' || msg.type === 'piper-remove') { sendOffscreen(msg).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e.message || e) })); return true; }
  if (msg.type === 'check-update') { checkForUpdate(true).then(sendResponse); return true; }
  if (msg.type === 'download-update') { downloadUpdate().then(sendResponse); return true; }
  if (msg.type === 'update-now') { updateNow().then(sendResponse); return true; }
  if (msg.type === 'restart') { sendOffscreen({ type: 'team-stop' }).catch(() => {}).finally(() => syncEngine().then(() => sendResponse({ ok: true }))); return true; }
  if (msg.type === 'test-notify') { notify('XTelvoro', 'Notifications are working.', true); sendResponse({ ok: true }); return; }
});

// Badge: aggregated over every account.
function setBadge() {
  const snaps = Object.values(lastSnaps);
  if (!snaps.length) { chrome.action.setBadgeText({ text: updateDot ? '↑' : '' }); chrome.action.setBadgeBackgroundColor({ color: '#16a34a' }); chrome.action.setTitle({ title: 'XTelvoro' + (updateDot ? ' · update available' : '') }); return; }
  const ringing = snaps.reduce((n, s) => n + (s.ringing || 0), 0);
  const onCall = snaps.reduce((n, s) => n + (s.on_call || 0), 0);
  const bad = snaps.filter((s) => !s.connected || s.stale).length;
  const people = snaps.reduce((n, s) => n + (s.users ? s.users.length : 0), 0);
  let text = '', color = '#4b5563';
  if (bad === snaps.length) { text = '!'; color = '#b45309'; }
  else if (ringing > 0) { text = 'RING'; color = '#dc2626'; }
  else if (onCall > 0) { text = String(onCall); color = '#2563eb'; }
  else if (updateDot) { text = '↑'; color = '#16a34a'; }
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setTitle({ title: `XTelvoro · ${snaps.length > 1 ? snaps.length + ' accounts · ' : ''}${people} people · ${bad ? (bad === snaps.length ? 'reconnecting' : bad + ' reconnecting') : 'live'}${updateDot ? ' · update available' : ''}` });
}

// ---- availability notifications ----
// rules: { [userId]: { name, events: ['available','after-call','busy','dnd','offline'], once, sound } }
async function judgeTransitions(prev, snap) {
  if (!prev || !snap.connected || snap.stale) return;
  const { teamWatch = {}, voiceNotify = false } = await chrome.storage.local.get(['teamWatch', 'voiceNotify']);
  const ids = Object.keys(teamWatch);
  if (!ids.length) return;
  const before = new Map(prev.users.map((u) => [u.id, u.status]));
  let dirty = false;
  for (const u of snap.users) {
    const rule = teamWatch[u.id];
    if (!rule) continue;
    const was = before.get(u.id);
    if (was === undefined || was === u.status) continue;
    const fired = [];
    const busy = (s) => ['on-call', 'on-hold', 'dialing', 'ringing'].includes(s);
    if (rule.events.includes('available') && u.status === 'available' && was !== 'available') fired.push('available');
    if (rule.events.includes('after-call') && busy(was) && !busy(u.status)) fired.push('after-call');
    if (rule.events.includes('busy') && busy(u.status) && !busy(was)) fired.push('busy');
    if (rule.events.includes('dnd') && u.status === 'dnd' && was !== 'dnd') fired.push('dnd');
    if (rule.events.includes('offline') && u.status === 'offline' && was !== 'offline') fired.push('offline');
    for (const ev of fired) {
      const key = `${u.id}|${ev}`;
      const last = lastNotify.get(key) || 0;
      if (Date.now() - last < MIN_GAP_MS) continue;
      lastNotify.set(key, Date.now());
      const text = {
        'available': `${u.name} is now available`,
        'after-call': `${u.name} finished their call`,
        'busy': `${u.name} is now on a call`,
        'dnd': `${u.name} is now ${u.raw_status || 'unavailable'}`,
        'offline': `${u.name} went offline`,
      }[ev];
      notify('XTelvoro', text, rule.sound !== false);
      if (voiceNotify) chrome.tts.speak(text, { rate: 1.0 });
      if (rule.once !== false) { delete teamWatch[u.id]; dirty = true; break; }
    }
  }
  if (dirty) await chrome.storage.local.set({ teamWatch });
}

let lastRing = 0;
async function ringCheck(prev, snap) {
  if (!prev || !snap.connected || snap.stale) return;
  if (snap.ringing <= (prev.ringing || 0)) return;
  const { ringSound = false } = await chrome.storage.local.get('ringSound');
  if (!ringSound || Date.now() - lastRing < 3000) return;
  lastRing = Date.now();
  sendOffscreen({ type: 'beep' }).catch(() => {});
}

function notify(title, message, sound) {
  chrome.notifications.create('', { type: 'basic', iconUrl: 'icons/128.png', title, message, silent: !sound, priority: 1 });
}

// ---- a new inbound text / chat → notification with a Reply button ----
const TEXT_TYPES = new Set(['sms', 'chat', 'whatsapp', 'social', 'email']);
const textNotified = new Set();
async function textCheck(prev, snap, accountId) {
  if (!snap || !snap.me || !snap.connected || snap.stale) return;
  const before = new Set(((prev && prev.me && prev.me.workitems) || []).map((w) => w.id));
  for (const w of snap.me.workitems || []) {
    if (!TEXT_TYPES.has(w.type) || w.wrapup || w.direction === 'outbound' || before.has(w.id) || textNotified.has(w.id)) continue;
    textNotified.add(w.id);
    if (!prev) continue;                                     // first snapshot after a (re)start: nothing is "new"
    const last = (w.messages || []).slice(-1)[0];
    const body = last && last.text ? String(last.text).slice(0, 180) : (w.subject || '');
    chrome.notifications.create('xt-text:' + accountId + ':' + w.id, { type: 'basic', iconUrl: 'icons/128.png', title: `${w.type === 'sms' ? 'Text' : w.type} from ${w.contact || w.number || w.email || 'unknown'}`, message: body || 'New message', priority: 2, buttons: [{ title: 'Reply in XTelvoro' }] }, () => void chrome.runtime.lastError);
  }
}
chrome.notifications.onButtonClicked.addListener((id) => {
  const m = /^xt-text:([^:]+):(.+)$/.exec(id); if (!m) return;
  chrome.storage.session.set({ pending: { kind: 'text', account: m[1], workitem: m[2], at: Date.now() } });
  chrome.notifications.clear(id);
  chrome.windows.getLastFocused().then((w) => chrome.sidePanel.open({ windowId: w.id })).catch(() => {});
});

// ---- right-click a phone number on any page → Call / Text with XTelvoro ----
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'xt-call', title: 'Call "%s" with XTelvoro', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'xt-text', title: 'Text "%s" with XTelvoro', contexts: ['selection'] });
  });
});
function numberFromSelection(sel) {
  const s = String(sel || '').trim(); const digits = s.replace(/[^\d+]/g, '');
  if (digits.replace(/\D/g, '').length < 3 || digits.replace(/\D/g, '').length > 15) return null;
  return digits;
}
async function onMenu(info, tab) {
  const number = numberFromSelection(info.selectionText);
  if (!number) { notify('XTelvoro', `"${String(info.selectionText || '').slice(0, 40)}" does not look like a phone number`, false); return; }
  await chrome.storage.session.set({ pending: { kind: info.menuItemId === 'xt-text' ? 'text' : 'call', number, at: Date.now() } });
  if (tab && tab.windowId != null) await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
}
chrome.contextMenus.onClicked.addListener(onMenu);

// ---- keyboard shortcuts (chrome://extensions/shortcuts): act on the current account's live voice engagement ----
async function onCommand(command) {
  const id = await currentAccountId(); const snap = lastSnaps[id]; const me = snap && snap.me;
  const w = me && (me.workitems || []).find((x) => x.type === 'voice' && !x.wrapup && !x.consult);
  if (!w) { notify('XTelvoro', 'No active call for the shortcut', false); return; }
  const name = command === 'toggle-mute' ? (w.muted ? 'unmute' : 'mute') : command === 'toggle-hold' ? (w.on_hold ? 'resume' : 'hold') : command === 'hangup' ? 'hangup' : null;
  if (!name) return;
  const { callActions } = await chrome.storage.local.get('callActions');
  const r = await sendOffscreen({ type: 'call-action', account: id, actions: (callActions && Object.keys(callActions).length) ? callActions : DEFAULT_ACTIONS, name, ctx: { workitem: w.id, callId: w.call_id || w.id, deviceId: w.device_id || '', campaign: w.campaign || '' } }).catch((e) => ({ ok: false, error: String(e) }));
  notify('XTelvoro', `${name[0].toUpperCase() + name.slice(1)} ${r && r.ok ? '✓' : '✗ ' + (r && r.error)}`, false);
  chrome.runtime.sendMessage({ type: 'shortcut-done', name, account: id, ok: !!(r && r.ok), workitem: w.id }).catch(() => {});
}
chrome.commands.onCommand.addListener(onCommand);

// ---- updates: like Telvoro's latest.json source. Chrome cannot replace an
// unpacked extension by itself, so we check, download the zip and open the
// extensions page for the drop; a Web Store copy updates on its own.
function cmpVer(a, b) { const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number); for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; } return 0; }
// raw.githubusercontent.com is cached at the edge for 5 minutes and ignores
// cache-busting query strings, so a just-published latest.json can look stale.
// For a raw GitHub source the same file is also read through the GitHub API
// (not CDN-cached; 60 requests/hour unauthenticated) and the newer copy wins.
function updateMirrorFor(updateUrl) {
  try {
    const u = new URL(updateUrl);
    if (u.host !== 'raw.githubusercontent.com') return null;
    const [owner, repo, branch, ...rest] = u.pathname.replace(/^\/+/, '').split('/');
    if (!owner || !repo || !branch || !rest.length) return null;
    return { url: `https://api.github.com/repos/${owner}/${repo}/contents/${rest.join('/')}?ref=${encodeURIComponent(branch)}`, origin: 'https://api.github.com/*', headers: { Accept: 'application/vnd.github.raw+json' } };
  } catch { return null; }
}
async function fetchLatest(url, headers) {
  const r = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store', headers: Object.assign({ Accept: 'application/json' }, headers || {}) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const version = String(j.version || '').trim();
  if (!version) throw new Error('latest.json has no "version"');
  return { version, notes: j.notes || j.changelog || '', zip: j.zip || j.url || j.extension || null };
}
async function checkForUpdate(manual) {
  const { updateUrl, updateMirror } = await chrome.storage.local.get(['updateUrl', 'updateMirror']);
  const current = chrome.runtime.getManifest().version;
  const result = { current, checked: Date.now(), url: updateUrl || null };
  if (!updateUrl) { result.error = 'No update source set'; await chrome.storage.local.set({ updateInfo: result }); return result; }
  try {
    let best = await fetchLatest(updateUrl);
    result.source = 'source';
    const mirror = updateMirror ? { url: updateMirror, origin: null, headers: {} } : updateMirrorFor(updateUrl);
    if (mirror) {
      try {
        if (!mirror.origin || await chrome.permissions.contains({ origins: [mirror.origin] })) {
          const m = await fetchLatest(mirror.url, mirror.headers);
          if (cmpVer(m.version, best.version) > 0) { best = m; result.source = 'mirror'; }
        }
      } catch (e) { result.mirrorError = String(e.message || e); }
    }
    const latest = best.version;
    result.latest = latest; result.notes = best.notes; result.zip = best.zip;
    result.available = cmpVer(latest, current) > 0;
    if (result.available && !manual) {
      const { notifiedVersion } = await chrome.storage.local.get('notifiedVersion');
      if (notifiedVersion !== latest) {
        chrome.notifications.create('xtelvoro-update', { type: 'basic', iconUrl: 'icons/128.png', title: 'XTelvoro ' + latest + ' is available', message: 'Open the side panel → ⚙ → Updates to download it.', priority: 1 });
        await chrome.storage.local.set({ notifiedVersion: latest });
      }
    }
  } catch (e) { result.error = String(e.message || e); }
  await chrome.storage.local.set({ updateInfo: result });
  setBadgeUpdateDot(result.available);
  return result;
}
let updateDot = false;
function setBadgeUpdateDot(on) { updateDot = !!on; setBadge(); }
async function downloadUpdate() {
  const { updateInfo } = await chrome.storage.local.get('updateInfo');
  if (!updateInfo || !updateInfo.zip) return { ok: false, error: 'No download link in latest.json ("zip")' };
  const zipUrl = new URL(updateInfo.zip, updateInfo.url || undefined).href;
  try {
    const id = await chrome.downloads.download({ url: zipUrl, filename: `XTelvoro-Browser-Extension-${updateInfo.latest}.zip`, conflictAction: 'uniquify' });
    const done = await new Promise((res) => {
      const t = setTimeout(() => res({ state: 'timeout' }), 120000);
      const h = (d) => { if (d.id === id && d.state && d.state.current !== 'in_progress') { clearTimeout(t); chrome.downloads.onChanged.removeListener(h); res({ state: d.state.current }); } };
      chrome.downloads.onChanged.addListener(h);
    });
    if (done.state !== 'complete') return { ok: false, error: 'download ' + done.state };
    await chrome.tabs.create({ url: 'chrome://extensions/' });
    return { ok: true, id };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}


// "Update now": check, and when a newer version exists download it straight away.
async function updateNow() {
  const info = await checkForUpdate(true);
  if (info.error) return { ok: false, info, error: info.error };
  if (!info.available) return { ok: true, info, upToDate: true };
  const dl = await downloadUpdate();
  return Object.assign({ info }, dl);
}

// ---- voice: text-to-speech into the NCC desktop's microphone track ----
const voiceTabs = new Map();   // tabId -> { hooked, at, url }
function voiceTabEvent(m, sender) {
  if (!sender.tab) return;
  const cur = voiceTabs.get(sender.tab.id) || {};
  voiceTabs.set(sender.tab.id, Object.assign(cur, { at: Date.now(), url: sender.tab.url || cur.url, hooked: m.hooked != null ? m.hooked : cur.hooked || 0, via: m.via || cur.via || null }));
  if (m.type === 'xt-voice-started' || m.type === 'xt-voice-done') chrome.runtime.sendMessage({ type: 'voice-event', event: m }).catch(() => {});
  if (m.type === 'xt-voice-done' && m.id && voiceWaiters.has(m.id)) { voiceWaiters.get(m.id)(m); voiceWaiters.delete(m.id); }
}
const voiceWaiters = new Map();   // say id -> resolve(doneEvent): lets the scheduler wait for playback to finish
function waitVoiceDone(id, ms) { return new Promise((res) => { const t = setTimeout(() => { voiceWaiters.delete(id); res({ timeout: true }); }, ms); voiceWaiters.set(id, (ev) => { clearTimeout(t); res(ev); }); }); }
// ---- which agent desktop an account uses ----
// next.nextiva.io login → the NEXT app (next.nextiva.io); nextiva.thrio.io
// login → the NCC app (nextiva.thrio.io, its API at api.thrio.io). Any other
// login host (tests, other tenants) → that host's own origin.
const APPS = {
  NEXT: { name: 'NEXT', open: 'next.nextiva.io', patterns: ['https://next.nextiva.io/*', 'https://*.nextiva.io/*'], test: (h) => /(^|\.)nextiva\.io$/.test(h) },
  NCC:  { name: 'NCC', open: 'nextiva.thrio.io', patterns: ['https://*.thrio.io/*', 'https://*.thrio.com/*'], test: (h) => /(^|\.)thrio\.(io|com)$/.test(h) },
};
function appOf(authHost) {
  let host = ''; try { host = new URL(authHost || '').host; } catch {}
  for (const a of Object.values(APPS)) if (a.test(host)) return a;
  let origin = ''; try { origin = new URL(authHost).origin; } catch {}
  return { name: host || 'desktop', open: host, patterns: origin ? [origin + '/*'] : [], test: (h) => h === host };
}
function urlApp(url) { let h = ''; try { h = new URL(url || '').host; } catch {} for (const a of Object.values(APPS)) if (a.test(h)) return a.name; return h || 'other'; }
async function accountApp(accountId) {
  const accounts = await getAccounts();
  const a = accounts.find((x) => x.id === accountId) || null;
  return appOf(a ? a.authHost : '');
}
function matchesApp(url, app) { let h = ''; try { h = new URL(url || '').host; } catch {} return !!h && app.test(h); }
function voiceState(app) {
  const tabs = [...voiceTabs.entries()].map(([id, v]) => ({ id, hooked: v.hooked, url: v.url, app: urlApp(v.url), via: v.via || null }));
  const pool = app ? tabs.filter((t) => matchesApp(t.url, app)) : tabs;
  const best = pool.sort((a, b) => (b.hooked || 0) - (a.hooked || 0) || (b.at || 0) - (a.at || 0))[0] || null;
  return { tabs, tab: best, app: app ? app.name : null, open: app ? app.open : null };
}
async function findVoiceTab(app) {
  const s = voiceState(app);
  if (s.tab) { try { await chrome.tabs.get(s.tab.id); return s.tab.id; } catch { voiceTabs.delete(s.tab.id); } }
  if (!app.patterns.length) return null;
  const tabs = await chrome.tabs.query({ url: app.patterns }).catch(() => []);
  return tabs.length ? tabs[0].id : null;
}
async function ttsFetch(text) {
  const { voice = {} } = await chrome.storage.local.get('voice');
  const provider = voice.provider || 'piper';
  if (!text || !text.trim()) throw new Error('nothing to say');
  if (provider === 'piper') {
    const r = await sendOffscreen({ type: 'piper-say', text, voiceId: voice.piperVoice || 'en_US-lessac-medium' });
    if (!r || !r.ok) throw new Error((r && r.error) || 'Piper failed');
    return r;
  }
  let url, init;
  if (provider === 'openai') {
    if (!voice.openaiKey) throw new Error('No API key — set it in ⚙ → Voice');
    const base = (voice.openaiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
    url = base + '/audio/speech';
    init = { method: 'POST', headers: { Authorization: 'Bearer ' + voice.openaiKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: voice.openaiModel || 'gpt-4o-mini-tts', voice: voice.openaiVoice || 'alloy', input: text, response_format: 'mp3', speed: Number(voice.speed) || 1 }) };
  } else if (provider === 'elevenlabs') {
    if (!voice.elevenKey) throw new Error('No ElevenLabs key — set it in ⚙ → Voice');
    url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice.elevenVoice || '21m00Tcm4TlvDq8ikWAM')}?output_format=mp3_44100_64`;
    init = { method: 'POST', headers: { 'xi-api-key': voice.elevenKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' }, body: JSON.stringify({ text, model_id: voice.elevenModel || 'eleven_turbo_v2_5' }) };
  } else throw new Error('Unknown voice provider ' + provider);
  const r = await fetch(url, init);
  if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error(`TTS ${r.status}: ${t.slice(0, 200)}`); }
  const buf = new Uint8Array(await r.arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return { ok: true, b64: btoa(s), bytes: buf.length, provider };
}
async function voiceSay(msg) {
  try {
    const app = await accountApp(await withAccount(msg));
    const tabId = await findVoiceTab(app);
    if (!tabId) return { ok: false, error: `No ${app.name} agent desktop tab found — open ${app.open} in this browser (reload it once after installing XTelvoro)`, app: app.name };
    const { voice = {} } = await chrome.storage.local.get('voice');
    const tts = await ttsFetch(msg.text);
    const id = 'say' + Date.now();
    const r = await chrome.tabs.sendMessage(tabId, { target: 'voice-tab', type: 'say', b64: tts.b64, id, mode: voice.mode || 'duck', monitor: !!voice.monitor }).catch((e) => ({ error: String(e.message || e) }));
    if (!r || r.error) return { ok: false, error: 'Desktop tab did not answer' + (r && r.error ? ': ' + r.error + ' (reload that tab)' : '') };
    const st = voiceTabs.get(tabId) || {};
    return { ok: true, id, bytes: tts.bytes, hooked: st.hooked || 0, tabId, app: app.name };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}
async function voiceStop(msg) {
  const tabId = await findVoiceTab(await accountApp(await withAccount(msg || {}))); if (!tabId) return { ok: false };
  await chrome.tabs.sendMessage(tabId, { target: 'voice-tab', type: 'stop' }).catch(() => {});
  return { ok: true };
}
