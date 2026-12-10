// mock_thrio.js — a small stand-in for a Nextiva Contact Center (Thrio) tenant,
// used by tests/e2e.js. No dependencies. Only the endpoints XTelvoro calls are
// implemented, with the shapes seen on a real tenant (see docs/thrio-api-reference.md).
//
//   node tests/mock_thrio.js [port]      → serves on http://127.0.0.1:<port>
//
// Test-control endpoints (no auth):
//   GET  /__test/state                    whole state
//   POST /__test/reset                    back to the fixture
//   POST /__test/status  {user, code}     set a user's ACD status code
//   POST /__test/workitem {owner, type, …} add a workitem for a user (voice|sms)
//   DELETE /__test/workitem/:id
//   GET  /__test/log                      every API request seen (method, path, headers, body)
//   POST /__test/latest  {version, zip, notes}
'use strict';
const http = require('http');
const fs = require('fs');
const nodePath = require('path');
const { URL } = require('url');

const USERS = {
  ian:   { _id: 'u-ian',   username: 'ian@demo.test',   password: 'pw-ian', firstName: 'Ian',   lastName: 'Landau', department: 'Sales',   extension: '1001', title: 'SE' },
  bob:   { _id: 'u-bob',   username: 'bob@demo.test',   password: 'pw-bob', firstName: 'Bob',   lastName: 'Baker',  department: 'Support', extension: '1002', mobile: '+15550101002' },
  carol: { _id: 'u-carol', username: 'carol@demo.test', password: 'pw-carol', firstName: 'Carol', lastName: 'Chen', department: 'Sales', extension: '1003' },
  dave:  { _id: 'u-dave',  username: 'dave@demo.test',  password: 'pw-dave', firstName: 'Dave',  lastName: 'Diaz',   department: 'Support', extension: '1004' },
  erin:  { _id: 'u-erin',  username: 'erin@demo.test',  password: 'pw-erin', firstName: 'Erin',  lastName: 'Evans',  department: 'Billing', extension: '1005' },
};
const CATALOG = [
  { _id: 's-avail', name: 'Available', status: 0, presentToAgent: true },
  { _id: 's-oncall', name: 'Busy (On Call)', status: -3, presentToAgent: false },
  { _id: 's-lunch', name: 'Lunch', status: 3, presentToAgent: true },
  { _id: 's-out', name: 'Logged out', status: 2, presentToAgent: false },
  { _id: 's-work', name: 'Working', status: -1, presentToAgent: false },
  { _id: 's-wrap', name: 'Wrap-up', status: -2, presentToAgent: false },
];
const CAMPAIGNS = [
  { _id: 'c-out', name: 'Outbound Sales', type: 'outbound', dispositions: ['d-ok', 'd-cb'], summary: true },   // campaign-specific dispositions, AI summary on
  { _id: 'c-inbox-ian', name: 'Ian personal inbox', type: 'personal' },
  { _id: 'c-inbox-bob', name: 'Bob personal inbox', type: 'personal' },
  { _id: 'c-sms', name: 'SMS campaign', type: 'sms' },
];
const QUEUES = [{ _id: 'q-sales', name: 'Sales queue' }, { _id: 'q-support', name: 'Support queue' }];
const DISPOSITIONS = [
  { _id: 'd-ok', name: 'Resolved', disposition: 1 }, { _id: 'd-cb', name: 'Callback', disposition: 2 },
  { _id: 'd-sms', name: 'Text handled', disposition: 3, campaignIds: ['c-sms'] }, { _id: 'd-other', name: 'Other campaign only', disposition: 4, campaignIds: ['c-other'] },
];
const CONTACTS = [
  { _id: 'ct-1', firstName: 'Pat', lastName: 'Customer', emails: [{ value: 'pat@example.com' }], connections: [{ type: 'primary', value: '+15550001111' }] },
  { _id: 'ct-2', firstName: 'Sam', lastName: 'Prospect', connections: [{ type: 'primary', value: '+15550002222' }] },
];

function fixture() {
  return {
    sessions: { 'u-ian': 0, 'u-bob': 0, 'u-carol': -3, 'u-dave': 3 },   // erin: no session row → offline
    sessionSince: {},
    workitems: [],                                                    // raw Thrio-shaped workitems
    latest: { version: '9.9.9', zip: 'XTelvoro-Browser-Extension-9.9.9.zip', notes: 'Test build' },
    wrapup: false,                                                    // true = NCC behaviour: hangup → wrap-up until dispositioned
    summaries: {},                                                    // workitemId -> generated summary (served by the single-workitem record only)
    contacts: CONTACTS.map((c) => JSON.parse(JSON.stringify(c))),      // CRM contacts (per tenant)
    ctSeq: 10,
    history: [],                                                      // analytics history records (finished workitems)
    supervising: null,                                                // { user, mode } while a supervisor listens/coaches/joins
    seq: 1,
  };
}
function instance(tag) {   // one tenant: its own state, request log and id space
let S = fixture();
const LOG = [];
const TAG = tag || '';

function tokenUser(tok) { const k = Object.keys(USERS).find((k) => tok === 'tok-' + k); return k ? USERS[k] : null; }
function json(res, code, body, extra) { res.writeHead(code, Object.assign({ 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, extra || {})); res.end(JSON.stringify(body)); }
function page(list, q) {
  const start = Number(q.get('start') || 0), rows = Number(q.get('rows') || 50);
  return { data: list.slice(start, start + rows), total: list.length, start, rows };
}
function dirUser(u) { const { password, ...rest } = u; return rest; }
function workitem(owner, type, o) {
  const id = o.id || ((type === 'voice' ? 'WI-' : 'SM-') + TAG + (S.seq++).toString().padStart(4, '0'));
  const w = Object.assign({
    _id: id, workitemId: id, callId: id, channelType: type, type: o.direction === 'outbound' ? 'OutboundCall' : 'InboundCall',
    state: 'active', actualState: 'active', ownedById: owner._id, agentUsername: owner.username,
    displayName: o.name || null, contact: o.contact || null, contactId: o.contactId || null,
    fromAddress: o.from || '+15550001111', originalToAddress: o.to || '+15551230000', callerId: o.from || '+15550001111',
    campaignId: o.campaignId || 'c-out', queueId: o.queueId || null, deviceId: 'dev-' + owner._id, deviceType: 'webrtc',
    mute: false, record: false, assignedAt: Date.now(), actions: ['hold', 'transfer', 'conference', 'terminated'],
    chatMessages: o.messages || [],
    currentUser: { sipPassword: 'SECRET', pin: '1234', turnToken: 'SECRET' },
  }, o.raw || {});
  S.workitems.push(w);
  return w;
}
function wi(id) { return S.workitems.find((w) => w.workitemId === id || w._id === id); }
function dropWi(id) { S.workitems = S.workitems.filter((w) => w.workitemId !== id); }
function tinyWav(seconds) {
  const rate = 8000, n = Math.round(rate * seconds), buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(i / rate * 2 * Math.PI * 440) * 12000), 44 + i * 2);
  return buf;
}
const DESKTOP_HTML = `<!doctype html><title>NCC desktop (mock)</title><body><h1>mock agent desktop</h1><pre id="st"></pre>
<script>
  // like the real desktop: opens the microphone when a call starts
  navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => { window.__micStream = s; document.getElementById('st').textContent = 'mic open'; }).catch((e) => { document.getElementById('st').textContent = 'mic error ' + e.message; });
</script>`;

const DESKTOP_NCC_HTML = `<!doctype html><title>NCC desktop (mock)</title><body><h1>mock NCC agent desktop</h1><pre id="st"></pre>
<script>
  // older softphone stack: callback getUserMedia, then the track goes into a peer connection
  navigator.getUserMedia({ audio: true }, (s) => {
    const pc = new RTCPeerConnection(); window.__pc = pc;
    for (const t of s.getAudioTracks()) pc.addTrack(t, s);
    document.getElementById('st').textContent = 'sender: ' + pc.getSenders()[0].track.label;
  }, (e) => { document.getElementById('st').textContent = 'mic error ' + e.message; });
</script>`;
function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const path = u.pathname;
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let j = null; try { j = body ? JSON.parse(body) : null; } catch {}
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' }); res.end(); return; }

    // ---- test control ----
    if (path.startsWith('/__test/')) {
      if (path === '/__test/state') return json(res, 200, S);
      if (path === '/__test/log') return json(res, 200, LOG);
      if (path === '/__test/reset') { S = fixture(); LOG.length = 0; return json(res, 200, { ok: true }); }
      if (path === '/__test/status') { S.sessions[j.user] = j.code; S.sessionSince[j.user] = Date.now(); return json(res, 200, { ok: true }); }
      if (path === '/__test/workitem' && req.method === 'POST') { const owner = Object.values(USERS).find((x) => x._id === j.owner || x.username === j.owner); const w = workitem(owner, j.type || 'voice', j); return json(res, 200, w); }
      if (path.startsWith('/__test/workitem/') && req.method === 'DELETE') { const id = path.split('/').pop(); const had = !!wi(id); dropWi(id); LOG.push({ method: 'DELETE', path, had, t: Date.now() }); return json(res, 200, { ok: true, had }); }
      if (path === '/__test/latest') { Object.assign(S.latest, j); return json(res, 200, S.latest); }
      if (path === '/__test/mirror') { S.mirror = j && j.version ? j : null; return json(res, 200, S.mirror); }
      if (path === '/__test/wrapup') { S.wrapup = !!j.on; return json(res, 200, { wrapup: S.wrapup }); }
      if (path === '/__test/history') { S.history = Array.isArray(j) ? j : []; return json(res, 200, { count: S.history.length }); }
      if (path === '/__test/summary') { const w = wi(j.id); if (!w) return json(res, 404, {}); S.summaries[j.id] = j.text ? { status: j.status || 'COMPLETED', text: j.text } : null; return json(res, 200, w); }
      return json(res, 404, { error: 'unknown test endpoint' });
    }
    // ---- public bits (no auth) ----
    if (path === '/desktop') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(DESKTOP_HTML); }
    // stand-in for Hugging Face: a tiny fake Piper voice (tests/fixtures) under any voice path
    if (path.startsWith('/hf/')) {
      LOG.push({ method: req.method, path });
      if (path.endsWith('/voices.json')) return json(res, 200, { 'en_US-lessac-medium': { key: 'en_US-lessac-medium', name: 'lessac', language: { code: 'en_US', name_english: 'English' }, quality: 'medium', files: { 'en/en_US/lessac/medium/en_US-lessac-medium.onnx': { size_bytes: 557 } } } });
      const f = path.endsWith('.onnx.json') ? 'fake-voice.onnx.json' : path.endsWith('.onnx') ? 'fake-voice.onnx' : null;
      if (!f) return json(res, 404, {});
      const buf = fs.readFileSync(nodePath.join(__dirname, 'fixtures', f));
      res.writeHead(200, { 'Content-Type': f.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*' }); return res.end(buf);
    }
    if (path === '/desktop-ncc') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(DESKTOP_NCC_HTML); }
    if (path === '/updates/latest.json') { LOG.push({ method: req.method, path }); return json(res, 200, S.latest); }
    if (path === '/updates/mirror.json') { LOG.push({ method: req.method, path, accept: req.headers.accept }); return json(res, 200, S.mirror || S.latest); }
    if (path.startsWith('/updates/') && path.endsWith('.zip')) {
      LOG.push({ method: req.method, path });
      if (S.latest.zipPath && fs.existsSync(S.latest.zipPath)) { const b = fs.readFileSync(S.latest.zipPath); res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': b.length, 'Access-Control-Allow-Origin': '*' }); return res.end(b); }
      res.writeHead(200, { 'Content-Type': 'application/zip' }); return res.end(Buffer.from('PK\u0005\u0006' + '\0'.repeat(18), 'binary'));
    }
    if (path === '/v1/audio/speech') { LOG.push({ method: req.method, path, body: j, auth: req.headers.authorization || '' }); res.writeHead(200, { 'Content-Type': 'audio/wav' }); return res.end(tinyWav(0.4)); }

    // ---- auth ----
    if (path === '/provider/token-with-authorities') {
      const b = /^Basic (.+)$/.exec(req.headers.authorization || '');
      const [user, pass] = b ? Buffer.from(b[1], 'base64').toString().split(':') : [];
      const k = Object.keys(USERS).find((k) => USERS[k].username === user && USERS[k].password === pass);
      LOG.push({ method: req.method, path, user });
      if (!k) return json(res, 401, { error: 'bad credentials' });
      const base = 'http://' + req.headers.host;
      return json(res, 200, { location: base, clientLocation: base, token: 'tok-' + k, authorities: ['ROLE_AGENT'], username: user });
    }
    const me = tokenUser(req.headers.authorization || '');
    LOG.push({ method: req.method, path, t: Date.now(), query: Object.fromEntries(u.searchParams), headers: { deviceid: req.headers.deviceid || null, 'nextiva-platform': req.headers['nextiva-platform'] || null }, body: j, user: me ? me._id : null });
    if (!me) return json(res, 401, { error: 'no session' });

    // ---- session / directory ----
    if (path === '/users/api/login') return json(res, 200, { _id: me._id, username: me.username, tenantId: 't-demo', settings: { general: { defaultCampaignId: 'c-out' } }, personalInboxCampaignId: 'c-inbox-' + me._id.slice(2), personalInboxNumber: '+1555999' + me.extension });
    if (path === '/data/api/types/user') return json(res, 200, page(Object.values(USERS).map(dirUser), u.searchParams));
    if (path === '/data/api/types/status') return json(res, 200, page(CATALOG, u.searchParams));
    if (path === '/data/api/types/session') return json(res, 200, page(Object.entries(S.sessions).map(([id, code]) => ({ _id: id, userId: id, status: code, statusStartedAt: S.sessionSince[id] || Date.now() - 600000, modifiedAt: Date.now() })), u.searchParams));
    let m;
    if (path === '/data/api/types/campaign') return json(res, 200, page(CAMPAIGNS, u.searchParams));
    if (path === '/data/api/types/queue') return json(res, 200, page(QUEUES, u.searchParams));
    if (path === '/data/api/types/disposition') return json(res, 200, page(DISPOSITIONS, u.searchParams));
    if (path === '/data/api/types/contact' && req.method === 'GET') {
      const q = (u.searchParams.get('q') || '*').toLowerCase(); const qd = q.replace(/\D/g, '');
      const phones = (c) => [].concat((c.connections || []).map((x) => x.value), c.phone ? [c.phone] : [], c.mobile ? [c.mobile] : []).map((p) => String(p).replace(/\D/g, ''));
      return json(res, 200, page(S.contacts.filter((c) => q === '*' || (c.firstName + ' ' + c.lastName).toLowerCase().includes(q) || (qd.length >= 7 && phones(c).some((p) => p.endsWith(qd)))), u.searchParams));
    }
    if (path === '/data/api/types/contact' && req.method === 'POST') {       // CRM/Contact › Create
      if (!j || !(j.firstName || j.lastName || j.name || j.phone)) return json(res, 400, { error: 'name or phone required' });
      const c = Object.assign({ _id: 'ct-' + (S.ctSeq++), objectType: 'contact', createdAt: Date.now(), modifiedAt: Date.now(), tenantId: 't-demo', name: j.name || [j.firstName, j.lastName].filter(Boolean).join(' ') }, j);
      if (c.phone) c.phone = String(c.phone).replace(/^\+/, '');            // the real tenant stores digits without "+"
      S.contacts.push(c); return json(res, 201, c);
    }
    if ((m = /^\/data\/api\/types\/contact\/([^/]+)$/.exec(path)) && req.method === 'GET') { const c = S.contacts.find((x) => x._id === m[1]); return c ? json(res, 200, Object.assign({ notes: { count: 2, objects: [] } }, c)) : json(res, 404, { error: 'not found' }); }
    if (path === '/users/api/workitems' && req.method === 'GET') { const mine = S.workitems.filter((w) => w.ownedById === me._id); LOG[LOG.length - 1].returned = mine.map((w) => w.workitemId); return json(res, 200, { total: mine.length, objects: mine, count: mine.length }); }

    // ---- my ACD status: the undocumented endpoint (405 on GET on the real tenant); accepts {statusId|_id} or /status/{id} ----
    if (path === '/users/api/status' && req.method === 'GET') return json(res, 405, { error: 'Method Not Allowed' });
    if ((path === '/users/api/status' && req.method === 'POST') || ((m = /^\/users\/api\/status\/([^/]+)$/.exec(path)) && (req.method === 'POST' || req.method === 'PUT'))) {
      if (path !== '/users/api/status') return json(res, 404, { error: 'not found' });                  // the real tenant has no /status/{id}
      if (j && j.status !== undefined && typeof j.status !== 'number') return json(res, 400, { error: 'status must be a number' });
      const sid = j && (j._id || j.statusId);
      const def = CATALOG.find((s) => s._id === sid); if (!def) return json(res, 400, { error: 'unknown status ' + sid });
      S.sessions[me._id] = def.status; S.sessionSince[me._id] = Date.now(); S.lastStatus = { user: me._id, statusId: sid, via: req.method + ' ' + path, body: j };
      return json(res, 200, { ok: true, status: def.status, statusId: sid });
    }
    // ---- supervisor (documented: Dashboards/User) ----
    if ((m = /^\/users\/api\/supervisor\/users\/([^/]+)\/(listen|coach|join|record)$/.exec(path)) && req.method === 'POST') { if (!Object.values(USERS).some((x) => x._id === m[1])) return json(res, 404, { error: 'no such user' }); S.supervising = { by: me._id, user: m[1], mode: m[2], at: Date.now() }; return json(res, 200, { ok: true }); }
    if (path === '/users/api/supervisor' && req.method === 'DELETE') { S.supervising = null; return json(res, 200, { ok: true }); }
    if ((m = /^\/users\/api\/supervisor\/users\/([^/]+)\/workitems$/.exec(path)) && req.method === 'GET') { const theirs = S.workitems.filter((w) => w.ownedById === m[1]); return json(res, 200, { total: theirs.length, objects: theirs, count: theirs.length }); }
    // ---- history (documented: History › Search Workitems) ----
    if (path === '/analytics/api/v1/types/workitems/history' && req.method === 'GET') return json(res, 200, page(S.history, u.searchParams));
    // ---- call control (shapes from the HAR captures) ----
    const dev = req.headers.deviceid;
    if (req.method === 'GET' && (m = /^\/users\/api\/workitems\/([^/]+)$/.exec(path))) { const w = wi(m[1]); if (!w) return json(res, 404, { error: 'not found' }); return json(res, 200, Object.assign({}, w, { summary: S.summaries[w.workitemId] || null })); }
    if (path === '/users/api/calls/muteme') {
      if (!dev) return json(res, 404, { error: 'no device' });                  // the real tenant answers 404 without deviceid
      for (const w of S.workitems) if (w.deviceId === dev) w.mute = req.method === 'GET';
      return json(res, 200, { ok: true });
    }
    if ((m = /^\/users\/api\/calls\/([^/]+)\/(hold|bridge|hangup|record|externaltransfer|queuetransfer\/([^/]+)|usertransfer\/([^/]+)|dtmf\/([^/]+))$/.exec(path))) {
      const w = wi(m[1]); if (!w) return json(res, 500, { error: 'workitem not found ' + m[1] });
      const op = m[2];
      if (req.method !== 'POST' && !(op === 'record' && req.method === 'DELETE')) return json(res, 405, { error: 'method' });
      if (op === 'hold') { w.state = 'hold'; w.actualState = 'hold'; }
      else if (op === 'bridge') { w.state = 'active'; w.actualState = 'active'; }
      else if (op === 'hangup') { if (S.wrapup) { w.state = 'terminated'; w.actualState = 'terminated'; w.terminatedAt = Date.now(); w.summary = null; w.actions = []; } else dropWi(w.workitemId); }
      else if (op === 'record') w.record = req.method === 'POST';
      else if (op === 'externaltransfer') { if (!j || !j.number) return json(res, 400, { error: 'number required' }); dropWi(w.workitemId); }
      else if (op.startsWith('queuetransfer/')) { w.ownedById = null; w.queueId = m[3]; }
      else if (op.startsWith('usertransfer/')) { const t = Object.values(USERS).find((x) => x._id === m[4]); if (!t) return json(res, 500, { error: 'no such user' }); w.ownedById = t._id; w.agentUsername = t.username; w.deviceId = 'dev-' + t._id; }
      else if (op.startsWith('dtmf/')) w.lastDtmf = decodeURIComponent(m[5]);
      return json(res, 200, { ok: true, workitemId: w.workitemId });
    }
    if ((m = /^\/users\/api\/workitems\/([^/]+)\/disposition$/.exec(path))) { const w = wi(m[1]); if (!w) return json(res, 500, { error: 'not found' }); const did = j && (j.id || j.dispositionId); if (!did) return json(res, 400, { error: 'disposition id required' }); w.disposition = did; w.state = 'dispositioned'; w.dispositionSummary = j.summary;
      const dn = DISPOSITIONS.find((d) => d._id === did); S.history.unshift(Object.assign({}, w, { dispositionName: dn ? dn.name : did, terminatedAt: w.terminatedAt || Date.now(), connectedAt: w.assignedAt }));
      dropWi(w.workitemId); return json(res, 200, Object.assign({}, w)); }
    if ((m = /^\/users\/api\/users\/([^/]+)\/calls$/.exec(path)) && req.method === 'POST') {       // consult call to a user → AG- workitem
      const t = Object.values(USERS).find((x) => x._id === m[1]); if (!t) return json(res, 500, { error: 'no such user' });
      const id = 'AG-' + TAG + (S.seq++); const w = workitem(me, 'voice', { id, direction: 'outbound', name: t.firstName + ' ' + t.lastName, to: t.extension, campaignId: j && j.campaignId, raw: { type: 'AgentCall', clientContext: j && j.clientContext } });
      return json(res, 200, { workitemId: w.workitemId });
    }
    if (path === '/users/api/calls' && req.method === 'POST') {                                      // dial a number (or consult a number)
      if (!j || !j.to || !j.campaignId) return json(res, 400, { error: 'to and campaignId required' });
      const consult = !!(j.clientContext && j.clientContext.transferContext);
      const w = workitem(me, 'voice', { id: consult ? 'AG-' + TAG + (S.seq++) : undefined, direction: 'outbound', to: j.to, campaignId: j.campaignId, raw: { fromAddressOption: j.fromAddressOption, clientContext: j.clientContext || null } });
      return json(res, 200, { workitemId: w.workitemId });
    }
    if (path === '/users/api/calls/warmtransfer' && req.method === 'POST') {
      const [src, ag] = (j && j.workitems) || []; const s = wi(src), a = wi(ag);
      if (!s || !a) return json(res, 500, { error: 'workitems missing' });
      const target = Object.values(USERS).find((x) => x.extension === a.originalToAddress) || null;
      dropWi(ag); if (target) { s.ownedById = target._id; s.agentUsername = target.username; } else dropWi(src);
      return json(res, 200, { ok: true });
    }
    if (path === '/users/api/calls/conferenceall' && req.method === 'POST') {
      const ids = (j && j.workitems) || []; if (ids.some((id) => !wi(id))) return json(res, 500, { error: 'workitems missing' });
      for (const id of ids) { const w = wi(id); w.state = 'conference'; w.actualState = 'conference'; }
      return json(res, 200, { ok: true });
    }
    if (path === '/users/api/sms' && req.method === 'POST') {
      if (!j || !j.to || !j.campaignId || !j.message) return json(res, 400, { error: 'to, campaignId and message required' });
      const open = S.workitems.find((w) => w.channelType === 'sms' && w.ownedById === me._id && (w.fromAddress === j.to || w.originalToAddress === j.to));
      if (open) { open.chatMessages.push({ textMsg: j.message, fromId: me.username, createdAt: Date.now(), type: 'agent' }); return json(res, 200, { workitemId: open.workitemId }); }
      const w = workitem(me, 'sms', { direction: 'outbound', to: j.to, campaignId: j.campaignId, messages: [{ textMsg: j.message, fromId: me.username, createdAt: Date.now(), type: 'agent' }] });
      return json(res, 200, { workitemId: w.workitemId });
    }
    json(res, 404, { error: 'not found: ' + req.method + ' ' + path });
  });
}

return handle;
}

let instances = 0;
function start(port) {
  return new Promise((resolve) => {
    const srv = http.createServer(instance(instances++ ? 'T' + instances + '-' : ''));
    srv.listen(port || 0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port, origin: 'http://127.0.0.1:' + srv.address().port, USERS }));
  });
}
module.exports = { start, USERS };
if (require.main === module) start(Number(process.argv[2]) || 8787).then((s) => console.log('mock Thrio on ' + s.origin));
