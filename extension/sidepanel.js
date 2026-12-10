// sidepanel.js — XTelvoro side panel: accounts (up to 8), Team / Phone / Text /
// Recent tabs, call control, voice and updates.
const $ = (s) => document.querySelector(s);
const MAX_ACCOUNTS = 8;
const STATUS_LABEL = { available: 'Available', ringing: 'Ringing', dialing: 'Dialing', 'on-call': 'On a call', 'on-hold': 'On hold', dnd: 'Unavailable', offline: 'Offline', unknown: 'Unknown' };
const CHIPS = [['online', 'Online'], ['all', 'All'], ['available', 'Available'], ['on-call', 'On call'], ['dnd', 'Unavailable'], ['offline', 'Offline'], ['watched', '🔔']];
// accounts: storage.local.accounts (array) + currentAccount (id). teams: id -> snapshot
// (storage.session.teams). `snap` is always the current account's snapshot.
let accounts = [], current = null, teams = {}, editingId = null;
let snap = null, filter = sessionStorage.getItem('filter') || 'online', lastSig = '';
let watch = {}, favs = {}, groups = {}, prefs = { view: 'status', compact: false }, myUsername = '';
const isMe = (u) => !!snap && !!snap.me && u.id === snap.me.id || (myUsername && (u.username || '').toLowerCase() === myUsername);
const acctOf = (id) => accounts.find((a) => a.id === id) || null;
const acctLabel = (id) => { const a = acctOf(id); return a ? (a.label || (a.username || '').split('@')[0] || id) : id; };
// per-account preferences (campaigns differ per tenant)
function ap() { prefs.acct = prefs.acct || {}; return prefs.acct[current] = prefs.acct[current] || {}; }
function setCurrent(id) {
  current = id; snap = teams[id] || null; myUsername = ((acctOf(id) || {}).username || '').toLowerCase();
  refs = refsBy[id] || { campaigns: [], queues: [], dispositions: [] };
  lastSig = ''; lastWiSig = ''; lastThreadSig = '';
}
let collapsed = new Set(JSON.parse(sessionStorage.getItem('collapsed') || '[]'));

// ---------- storage helpers ----------
const getLocal = (k) => chrome.storage.local.get(k);
const setLocal = (o) => chrome.storage.local.set(o);

function cfgFromForm() {
  const transport = $('#transport').value;
  return {
    enabled: true,
    label: $('#acctLabel').value.trim() || $('#username').value.trim().split('@')[0],
    authHost: $('#authHost').value || 'https://nextiva.thrio.io',
    username: $('#username').value.trim(),
    password: $('#password').value,
    hide: $('#hide').value.split(',').map((s) => s.trim()).filter(Boolean),
    transport,
    pollSec: Number($('#pollSec').value) || 3,
    statusField: $('#statusField').value.trim() || null,
    sessionLogin: $('#sessionLogin').checked,
    statusSource: { path: $('#ssPath').value.trim(), params: $('#ssParams').value.trim(), idPath: $('#ssIdPath').value.trim(), statusPath: $('#ssStatusPath').value.trim() },
    ws: {
      urlTemplate: $('#wsUrl').value.trim(), protocols: $('#wsProtocols').value.trim(),
      subscribeFrame: $('#wsSubscribe').value, heartbeatFrame: $('#wsHeartbeat').value, heartbeatSec: Number($('#wsHeartbeatSec').value) || 0,
      idPath: $('#wsIdPath').value.trim(), statusPath: $('#wsStatusPath').value.trim(),
    },
  };
}

function formFromCfg(c) {
  if (!c) { $('#setupForm').reset(); $('#authHost').value = 'https://nextiva.thrio.io'; $('#pollSec').value = 3; $('#sessionLogin').checked = true; $('#wsFields').hidden = true; return; }
  $('#acctLabel').value = c.label || '';
  $('#authHost').value = c.authHost || 'https://nextiva.thrio.io';
  $('#username').value = c.username || '';
  $('#password').value = c.password || '';
  $('#hide').value = (c.hide || []).join(', ');
  $('#transport').value = c.transport || 'poll';
  $('#pollSec').value = c.pollSec || 3;
  $('#statusField').value = c.statusField || '';
  $('#sessionLogin').checked = c.sessionLogin !== false;
  const ss = c.statusSource || {};
  $('#ssPath').value = ss.path || ''; $('#ssParams').value = ss.params || ''; $('#ssIdPath').value = ss.idPath || ''; $('#ssStatusPath').value = ss.statusPath || '';
  const w = c.ws || {};
  $('#wsUrl').value = w.urlTemplate || ''; $('#wsProtocols').value = w.protocols || '';
  $('#wsSubscribe').value = w.subscribeFrame || ''; $('#wsHeartbeat').value = w.heartbeatFrame || ''; $('#wsHeartbeatSec').value = w.heartbeatSec || 0;
  $('#wsIdPath').value = w.idPath || ''; $('#wsStatusPath').value = w.statusPath || '';
  $('#wsFields').hidden = $('#transport').value !== 'ws';
}
$('#transport').addEventListener('change', () => { $('#wsFields').hidden = $('#transport').value !== 'ws'; });

// Host permission: chrome.permissions.request only works while the click's
// user activation is alive, so it is the FIRST thing in the handler — no
// await before it. The tenant data host (returned by login) isn't known yet,
// so we ask for the login host plus the Thrio tenant wildcards in one prompt.
function originOf(url) { try { return new URL(url).origin + '/*'; } catch { return null; } }
function hostOrigins(cfg) {
  const set = new Set(['https://*.thrio.io/*', 'https://*.thrio.com/*', 'https://*.nextiva.io/*']);
  const o = originOf(cfg.authHost); if (o) set.add(o);
  const ss = cfg.statusSource && cfg.statusSource.path; if (ss && /^https?:/.test(ss)) { const o2 = originOf(ss); if (o2) set.add(o2); }
  return [...set];
}
function requestHostsSync(cfg) { return chrome.permissions.request({ origins: hostOrigins(cfg) }); }

async function runCheck() {
  const cfg = cfgFromForm();
  const permPromise = requestHostsSync(cfg);             // must be first: user gesture
  const out = $('#checkOut'); out.hidden = false; out.textContent = 'Requesting host permission…';
  let okPerm = false;
  try { okPerm = await permPromise; } catch (e) { out.textContent = 'Permission request failed: ' + e.message; return null; }
  if (!okPerm) { out.textContent = 'Host permission declined — the extension cannot reach Thrio without it.'; return null; }
  out.textContent = 'Checking… (login, users, queues, then a scan of ~35 candidate status endpoints)';
  const res = await chrome.runtime.sendMessage({ type: 'probe', cfg }).catch((e) => ({ ok: false, steps: [{ step: 'probe', ok: false, error: String(e) }] }));
  renderProbe(res, out);
  lastDiag = res;
  $('#copyOut').hidden = false;
  return res;
}
let lastDiag = null;
$('#copyOut').addEventListener('click', () => {
  const redacted = JSON.parse(JSON.stringify(lastDiag || {}, (k, v) => (/password|token/i.test(k) ? '[redacted]' : v)));
  navigator.clipboard.writeText(JSON.stringify(redacted, null, 1)).then(() => showToast('Diagnostics copied (password/token redacted)'));
});

function renderProbe(res, out) {
  if (!res) { out.textContent = 'No reply from engine.'; return; }
  const lines = [];
  for (const s of res.steps) {
    if (s.step === 'login') {
      lines.push(s.ok ? `✓ login → ${s.location}\n  clientLocation: ${s.clientLocation || '(none)'}\n  me: ${s.me || '?'}\n  reply keys: ${(s.reply_keys || []).join(', ')}${s.session_keys ? '\n  session reply keys: ' + s.session_keys.join(', ') : ''}${s.authorities ? '\n  authorities: ' + JSON.stringify(s.authorities).slice(0, 300) : ''}` : `✗ login: ${s.error}`);
      if (s.ok && s.session) lines.push(`${s.session.status && s.session.status < 300 ? '✓' : '–'} session (${s.session.method} /users/api/login): ${s.session.status || s.session.error}${s.session.body ? ' ' + s.session.body.slice(0, 160) : ''}`);
    }
    if (s.step === 'users') lines.push(s.ok ? `✓ users: ${s.count}\n  status field: ${s.status_field ? s.status_field + '  values seen: ' + JSON.stringify(s.distinct_statuses) : 'NOT ON THE USER RECORD — look at the scan below / CAPTURE.md'}\n  fields on a user: ${s.sample_keys.join(', ')}` : `✗ users: ${s.error}`);
    if (s.step === 'queues') lines.push(s.ok ? `✓ queues: ${s.count}` : `– queues: ${s.error}`);
    if (s.step === 'status_catalog') lines.push(s.ok ? `✓ ACD status catalog: ${s.count}\n  ${s.statuses.join(' · ')}` : `– status catalog: ${s.error}`);
    if (s.step === 'client_scan') {
      lines.push(`\nScan of clientLocation ${s.base} (404s hidden):`);
      if (!s.hits.length) lines.push('  nothing but 404s');
      for (const h of s.hits) lines.push(`  ${h.status || 'ERR'} ${h.path}${h.type ? ' · ' + h.type : ''}${h.body ? '\n       ' + h.body : ''}${h.error ? ' · ' + h.error : ''}`);
    }
    if (s.step === 'status_source') lines.push(s.ok ? `✓ live sessions ${s.path}: ${s.rows} rows, ${s.live} live, ${s.matched_users} match a user\n  statuses: ${JSON.stringify(s.statuses)}\n  voiceState: ${JSON.stringify(s.voice_states)}\n  session keys: ${s.sample_keys.join(', ')}` : `✗ live sessions: ${s.error}`);
    if (s.step === 'probe') lines.push(`✗ ${s.error}`);
  }
  const scan = res.steps.find((s) => s.step === 'scan');
  if (scan) {
    lines.push('\nScan of candidate status endpoints (404s hidden; 403 = exists, no authority):');
    if (!scan.hits.length) lines.push('  nothing but 404s — the live state is probably on a path the desktop uses; see CAPTURE.md');
    for (const h of scan.hits) lines.push(`  ${h.status || 'ERR'} ${h.path}${h.count != null ? ' · ' + h.count + ' rows' : ''}${h.status_field ? ' · status field: ' + h.status_field : ''}${h.keys ? '\n       keys: ' + h.keys.join(', ') : ''}${h.body ? ' · ' + h.body : ''}${h.error ? ' · ' + h.error : ''}`);
  }
  const u = res.steps.find((s) => s.step === 'users' && s.ok);
  if (u) lines.push('\nSample user record:\n' + JSON.stringify(u.sample, null, 1).slice(0, 2500));
  out.textContent = lines.join('\n');
}

$('#checkBtn').addEventListener('click', () => { runCheck(); });
$('#setupForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const cfg = cfgFromForm();
  const permPromise = requestHostsSync(cfg);             // first: user gesture
  permPromise.then(async (ok) => {
    if (!ok) { showToast('Host permission declined'); return; }
    await saveAccountFromForm(cfg);
    showTeam();
  }).catch((e) => showToast('Permission request failed: ' + e.message));
});
async function saveAccountFromForm(cfg) {
  const { accounts: stored = [] } = await getLocal('accounts');
  accounts = Array.isArray(stored) ? stored : [];
  let id = editingId;
  if (id && accounts.some((a) => a.id === id)) {
    const i = accounts.findIndex((a) => a.id === id);
    accounts[i] = Object.assign({}, accounts[i], cfg, { id, enabled: accounts[i].enabled !== false });
  } else {
    if (accounts.length >= MAX_ACCOUNTS) { showToast(`Up to ${MAX_ACCOUNTS} accounts`); return; }
    id = 'a' + Date.now().toString(36);
    accounts.push(Object.assign({ id }, cfg));
  }
  editingId = null;
  await setLocal({ accounts, currentAccount: id });
  setCurrent(id);
  showToast(accounts.length > 1 ? `Account "${acctLabel(id)}" saved` : 'Saved — connecting…');
}
$('#setupCancel').addEventListener('click', () => { editingId = null; if (accounts.length) showTeam(); });

// ---------- views ----------
async function loadAccounts() {
  const { accounts: stored, currentAccount, teamOnly } = await getLocal(['accounts', 'currentAccount', 'teamOnly']);
  if (Array.isArray(stored)) accounts = stored;
  else if (teamOnly && teamOnly.username) {      // 1.1 → 1.2 migration (background does the same)
    accounts = [Object.assign({ id: 'a1', label: teamOnly.username.split('@')[0] }, teamOnly)];
    await setLocal({ accounts, currentAccount: 'a1' }); await chrome.storage.local.remove('teamOnly');
  } else accounts = [];
  const cur = currentAccount && accounts.some((a) => a.id === currentAccount) ? currentAccount : (accounts[0] ? accounts[0].id : null);
  setCurrent(cur);
}
async function init() {
  const { teamWatch = {}, teamFavs = {}, teamGroups = {}, teamPrefs = {}, voiceNotify = false, ringSound = false } = await getLocal(['teamWatch', 'teamFavs', 'teamGroups', 'teamPrefs', 'voiceNotify', 'ringSound']);
  watch = teamWatch; favs = teamFavs; groups = teamGroups; prefs = Object.assign(prefs, teamPrefs);
  await loadAccounts();
  if (!['status', 'name'].includes(prefs.view)) prefs.view = 'status';
  $('#myName').value = prefs.myName || '';
  $('#fromSel').value = String(prefs.fromOption || 1);
  $('#smsFromSel').value = String(prefs.smsFromOption || 1);
  $('#presetSend').checked = !!prefs.presetSend;
  $('#voiceNotify').checked = voiceNotify; $('#ringSound').checked = ringSound; $('#compact').checked = !!prefs.compact;
  $('#view').value = prefs.view;
  document.body.classList.toggle('compact', !!prefs.compact);
  if (accounts.length) showTeam(); else showSetup(null);
}
// showSetup(null) = add an account; showSetup(acct) = edit it
function showSetup(acct) {
  editingId = acct ? acct.id : null;
  $('#setupTitle').textContent = acct ? `Edit account · ${acctLabel(acct.id)}` : (accounts.length ? 'Add account' : 'XTelvoro');
  $('#setupCancel').hidden = !accounts.length;
  $('#checkOut').hidden = true; $('#copyOut').hidden = true;
  formFromCfg(acct);
  $('#setup').hidden = false; $('#team').hidden = true;
}
function showTeam() {
  $('#setup').hidden = true; $('#team').hidden = false;
  renderAcctBar();
  buildChips();
  showTab(tab);
  loadPresets(); loadSayPresets(); loadRecent();
  chrome.runtime.sendMessage({ type: 'get-team' }).then((r) => {
    if (!r) return;
    teams = r.teams || {};
    if (r.current && r.current !== current && acctOf(r.current)) setCurrent(r.current); else snap = teams[current] || null;
    render(true); loadRefs(); takePending();
  });
}
// ---------- account picker ----------
function acctState(id) {
  const a = acctOf(id); const s = teams[id];
  if (!a || a.enabled === false) return 'off';
  if (!s) return 'starting';
  return !s.connected ? 'reconnecting' : s.stale ? 'stale' : 'live';
}
function renderAcctBar() {
  const bar = $('#acctbar'); const sel = $('#acctSel');
  bar.hidden = accounts.length < 2;
  if (bar.hidden) return;
  sel.innerHTML = '';
  for (const a of accounts) {
    const s = teams[a.id]; const st = acctState(a.id);
    const o = document.createElement('option'); o.value = a.id;
    o.textContent = `${a.label || a.username}${st !== 'live' ? ' · ' + st : ''}${s && s.me && s.me.on_call ? ' · 📞 on a call' : ''}${s && s.ringing ? ' · 🔔' : ''}`;
    sel.appendChild(o);
  }
  sel.value = current || '';
}
$('#acctSel').addEventListener('change', async () => {
  const id = $('#acctSel').value; if (!id || id === current) return;
  await setLocal({ currentAccount: id });
  setCurrent(id); render(true); loadRefs(); if (tab === 'phone') syncDialHint();
  showToast(`Now using ${acctLabel(id)}`);
});

function chipDefs() {
  return CHIPS.concat(Object.entries(groups).sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, g]) => ['g:' + id, g.name]));
}
function buildChips() {
  const el = $('#chips'); el.innerHTML = '';
  if (!chipDefs().some(([k]) => k === filter)) filter = 'online';
  for (const [k, label] of chipDefs()) {
    const b = document.createElement('button'); b.className = 'chip' + (filter === k ? ' on' : '') + (k.startsWith('g:') ? ' g' : ''); b.dataset.k = k; b.textContent = label;
    b.addEventListener('click', () => { filter = k; sessionStorage.setItem('filter', k); buildChips(); render(true); });
    el.appendChild(b);
  }
}

function counts(users) {
  const c = { online: 0, all: users.length, available: 0, 'on-call': 0, dnd: 0, offline: 0, watched: Object.keys(watch).length };
  for (const u of users) {
    if (u.status !== 'offline') c.online++;
    if (u.status === 'available') c.available++;
    else if (['on-call', 'on-hold', 'dialing', 'ringing'].includes(u.status)) c['on-call']++;
    else if (u.status === 'dnd') c.dnd++;
    else if (u.status === 'offline') c.offline++;
  }
  for (const [id, g] of Object.entries(groups)) c['g:' + id] = g.members.filter((m) => users.some((u) => u.id === m)).length;
  return c;
}

const STATUS_ORDER = { ringing: 0, dialing: 1, 'on-call': 2, 'on-hold': 3, available: 4, dnd: 5, unknown: 6, offline: 7 };
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function hi(text, q) {
  if (!q) return esc(text);
  const i = String(text).toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length));
}
function since(ts) {
  if (!ts) return '';
  const m = Math.floor((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} m` : Math.floor(h / 24) + ' d';
}
function matches(u, q) {
  if (!q) return true;
  const l = q.toLowerCase();
  return u.name.toLowerCase().includes(l) || (u.username || '').toLowerCase().includes(l) || (u.department || '').toLowerCase().includes(l) || String(u.extension || '').includes(q) || (u.raw_status || '').toLowerCase().includes(l);
}
function passesFilter(u) {
  if (filter.startsWith('g:')) return !!(groups[filter.slice(2)] && groups[filter.slice(2)].members.includes(u.id));
  switch (filter) {
    case 'online': return u.status !== 'offline';
    case 'available': return u.status === 'available';
    case 'on-call': return ['on-call', 'on-hold', 'dialing', 'ringing'].includes(u.status);
    case 'dnd': return u.status === 'dnd';
    case 'offline': return u.status === 'offline';
    case 'watched': return !!watch[u.id];
    default: return true;
  }
}
function sortUsers(list) {
  return list.sort((a, b) => {
    if (prefs.view === 'status') { const d = (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9); if (d) return d; }
    return a.name.localeCompare(b.name);
  });
}
function sectionHeader(text, { custom = false, key = null, count = null } = {}) {
  const h = document.createElement('div');
  h.className = 'group' + (custom ? ' custom' : '') + (key && collapsed.has(key) ? ' collapsed' : '');
  if (custom) {
    h.innerHTML = `<span class="tw">▾</span><span>${esc(text)}</span><span class="cnt">${count ?? ''}</span>`;
    h.addEventListener('click', () => { if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key); sessionStorage.setItem('collapsed', JSON.stringify([...collapsed])); render(true); });
  } else h.textContent = text;
  return h;
}
function personRow(u, q) {
  const row = document.createElement('div'); row.className = 'person' + (u.stale ? ' stale' : '') + (favs[u.id] ? ' fav' : '');
  row.dataset.id = u.id;
  const dur = since(u.last_update);
  row.innerHTML = `<span class="dot ${esc(u.status)}" title="${esc(STATUS_LABEL[u.status])}"></span>
    <span class="name"><div>${hi(u.name, q)}${u.username && u.username.toLowerCase() === myUsername ? ' <span class="you">you</span>' : ''}</div><div class="sub">${esc([u.title, u.department, u.extension].filter(Boolean).join(' · '))}</div></span>
    <span class="st"><div>${esc(u.raw_status || STATUS_LABEL[u.status])}</div>${u.workitems && u.workitems.length ? `<div class="dur">${u.workitems.map((w) => (w.icon || '') + ' ' + esc(w.contact || w.number || w.email || w.remote || w.type)).join(' · ')}</div>` : (dur ? `<div class="dur">${esc(dur)}</div>` : '')}</span>
    <span class="xfer"><button data-act="transfer" title="Blind transfer: hand the call to this person">Xfer</button><button data-act="warm" title="Warm transfer: talk to them first, then hand over">Warm</button><button data-act="conference" title="Conference: add them to the call">Conf</button></span>
    <button class="callbtn" data-callu title="Call ${esc(u.name)}">📞</button>
    <button class="ic star ${favs[u.id] ? 'on' : ''}" title="${favs[u.id] ? 'Unpin from top' : 'Pin to top'}">${favs[u.id] ? '📌' : '📍'}<small>Pin</small></button>
    <button class="ic bell ${watch[u.id] ? 'on' : ''}" title="${watch[u.id] ? 'Alert rule set — tap to change' : 'Alert me when their status changes'}">${watch[u.id] ? '🔔' : '🔕'}<small>Alert</small></button>`;
  row.querySelector('.star').addEventListener('click', async (e) => { e.stopPropagation(); if (favs[u.id]) delete favs[u.id]; else favs[u.id] = 1; await setLocal({ teamFavs: favs }); render(true); });
  row.querySelector('.bell').addEventListener('click', (e) => { e.stopPropagation(); openDetails(u); });
  row.querySelector('[data-callu]').addEventListener('click', (e) => { e.stopPropagation(); callUser(u); });
  for (const b of row.querySelectorAll('.xfer button')) b.addEventListener('click', (e) => { e.stopPropagation(); callAction(b.dataset.act, u); });
  row.addEventListener('click', () => openDetails(u));
  return row;
}

// every active engagement across every account, tagged with its account id
function allEngagements() {
  const out = [];
  for (const id of accounts.map((a) => a.id)) {
    const s = teams[id]; const me0 = s && s.me; if (!me0 || !(me0.on_call || (me0.workitems && me0.workitems.length))) continue;
    const wis = me0.workitems && me0.workitems.length ? me0.workitems : (me0.workitem && me0.on_call ? [{ id: me0.workitem, type: 'voice', icon: '📞', remote: null }] : []);
    for (const w of wis) out.push(Object.assign({}, w, { account: id }));
  }
  return out;
}
function meOf(w) { const s = w && teams[w.account]; return s && s.me ? s.me : (snap && snap.me); }
function renderCallPanel() {
  const wis = allEngagements().map(applyOverride).filter(Boolean);
  const onCall = wis.length > 0 || Object.values(teams).some((s) => s && s.me && (s.me.on_call || s.me.wrapup));
  document.body.classList.toggle('oncall', onCall);
  $('#call').hidden = !onCall;
  if (onCall) renderEngagements(wis);
  else if (lastWiSig) { $('#wiList').innerHTML = ''; lastWiSig = ''; selectedWi = null; }
  return onCall;
}
function render(force) {
  renderAcctBar();
  const onCall = renderCallPanel();
  if (tab === 'text') renderText();
  for (const id of Object.keys(teams)) trackRecentFromWorkitems(teams[id] && teams[id].me, id);
  if (!snap) { $('#me').innerHTML = ''; $('#list').innerHTML = `<div class="group">${acctOf(current) && acctOf(current).enabled === false ? 'This account is disabled' : 'Connecting…'}</div>`; lastSig = ''; renderFoot(); return; }
  const q = $('#q').value.trim();
  const users = snap.users.filter((u) => !isMe(u));
  const c = counts(users);
  for (const b of document.querySelectorAll('.chip')) { const k = b.dataset.k; b.textContent = (chipDefs().find((x) => x[0] === k) || ['', ''])[1] + (k === 'watched' ? (c.watched ? ' ' + c.watched : '') : ' ' + (c[k] ?? 0)); }
  const shown = sortUsers(users.filter((u) => matches(u, q) && passesFilter(u)));
  const minute = Math.floor(Date.now() / 60000);
  const sig = JSON.stringify([q, filter, prefs, onCall, selectedWi, [...collapsed], Object.keys(groups).map((k) => [k, groups[k].name, groups[k].members]), minute, shown.map((u) => [u.id, u.status, u.raw_status, u.stale, !!watch[u.id], !!favs[u.id]])]);
  if (!force && sig === lastSig) { renderFoot(); return; }
  lastSig = sig;

  renderMeRow();
  const list = $('#list'); list.innerHTML = '';
  const inGroupView = filter.startsWith('g:');
  const pinned = shown.filter((u) => favs[u.id]);
  let rest = shown.filter((u) => !favs[u.id]);
  if (pinned.length) {
    list.appendChild(sectionHeader('★ Pinned'));
    for (const u of pinned) list.appendChild(personRow(u, q));
  }
  // custom groups as their own sections (not when already filtered to one group)
  if (!inGroupView) {
    const grouped = new Set();
    for (const [id, g] of Object.entries(groups).sort((x, y) => x[1].name.localeCompare(y[1].name))) {
      const members = rest.filter((u) => g.members.includes(u.id));
      if (!members.length) continue;
      members.forEach((u) => grouped.add(u.id));
      list.appendChild(sectionHeader(g.name, { custom: true, key: id, count: members.length }));
      if (!collapsed.has(id)) for (const u of members) list.appendChild(personRow(u, q));
    }
    rest = rest.filter((u) => !grouped.has(u.id));
    if (grouped.size && rest.length && prefs.view !== 'status') list.appendChild(sectionHeader('Everyone else'));
  }
  if (prefs.view === 'status') {
    const by = new Map();
    for (const u of rest) { const k = STATUS_LABEL[u.status]; if (!by.has(k)) by.set(k, []); by.get(k).push(u); }
    const order = Object.keys(STATUS_LABEL).sort((x, y) => (STATUS_ORDER[x] ?? 9) - (STATUS_ORDER[y] ?? 9)).map((k) => STATUS_LABEL[k]);
    for (const k of order) {
      if (!by.has(k)) continue;
      list.appendChild(sectionHeader(k));
      for (const u of by.get(k)) list.appendChild(personRow(u, q));
    }
  } else {
    for (const u of rest) list.appendChild(personRow(u, q));
  }
  if (!shown.length) list.innerHTML = `<div class="group">${filter === 'online' ? 'Nobody is online' : 'Nobody matches'}</div>`;

  renderFoot();
}

// ---- my own ACD status (current account) ----
let statusBusy = false;
function renderMeRow() {
  const el = $('#me'); const me0 = snap && snap.me; const sts = (snap && snap.statuses) || [];
  if (!me0) { el.innerHTML = ''; return; }
  const cur = me0.raw_status || STATUS_LABEL[me0.status] || me0.status;
  const curId = sts.find((s) => s.name === me0.raw_status) ? sts.find((s) => s.name === me0.raw_status).id : '';
  el.innerHTML = `<div class="merow"><span class="dot ${esc(me0.status)}"></span><span class="nm"><div>${esc(me0.name)}${accounts.length > 1 ? ' · ' + esc(acctLabel(current)) : ''}</div><div>${esc(cur)}${me0.last_update ? ' · ' + since(me0.last_update) : ''}${me0.on_call ? ' · on a call' : me0.wrapup ? ' · wrap-up' : ''}</div></span>${sts.length ? `<select id="meStatus" title="Set my status" ${statusBusy ? 'disabled' : ''}><option value="">${esc(curId ? 'Change status…' : 'Set status…')}</option>${sts.map((s) => `<option value="${esc(s.id)}" ${s.id === curId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>` : ''}</div>`;
  const sel = el.querySelector('#meStatus');
  if (sel) sel.addEventListener('change', () => { const s = sts.find((x) => x.id === sel.value); if (s) setMyStatus(s); });
}
// the body of /users/api/status is not documented: three shapes are tried until one is accepted
async function setMyStatus(s) {
  if (statusBusy) return; statusBusy = true; renderMeRow();
  let r = null;
  for (const name of ['set_status', 'set_status_alt', 'set_status_alt2']) {
    r = await runAction(name, { status: s.id, statusName: s.name, statusCode: s.kind, statusObj: s.raw || null }, `Status → ${s.name}${name !== 'set_status' ? ' (' + name + ')' : ''}`, current);
    if (r && r.ok) break;
  }
  statusBusy = false;
  if (r && r.ok) { showToast(`Status: ${s.name}`); if (snap && snap.me) { snap.me.raw_status = s.name; snap.me.status = Number(s.kind) === 0 ? 'available' : 'dnd'; } lastSig = ''; render(true); }
  else { showToast('Could not change status: ' + (r && (r.error || ('HTTP ' + r.status + (r.body ? ' · ' + r.body.slice(0, 80) : '')))) + ' — see ⚙ log'); renderMeRow(); }
}
function renderFoot() {
  const f = $('#foot');
  if (!snap) {
    const a = acctOf(current);
    f.textContent = accounts.length ? `${acctLabel(current)}: ${a && a.enabled === false ? 'disabled — enable it in ⚙ Accounts' : 'connecting…'}` : 'No accounts';
    f.parentElement.className = 'bad'; return;
  }
  const people = snap.users.filter((u) => !isMe(u));
  const nm = people.filter((u) => u.monitor !== 'ok').length;
  const state = !snap.connected ? 'reconnecting' : snap.stale ? 'stale' : 'live';
  const unknown = people.filter((u) => u.status === 'unknown').length;
  const parts = [state, `${people.length} people`, snap.transport === 'ws' ? 'websocket' : 'polling'];
  if (accounts.length > 1) parts.unshift(acctLabel(current));
  if (snap.last_update) parts.push('updated ' + new Date(snap.last_update).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  if (nm) parts.push(`${nm} not monitored`);
  if (people.length && unknown === people.length) parts.push('no live status on the user record — open ⚙ → Accounts → Edit → Check');
  if (snap.workitems) parts.push(snap.workitems.error ? 'workitems: ' + snap.workitems.error : `${snap.workitems.count} workitems`);
  if (snap.error) parts.push('error: ' + snap.error);
  f.textContent = parts.join(' · ');
  f.parentElement.className = state === 'live' ? '' : 'bad';
}

$('#q').addEventListener('input', () => render(true));
$('#q').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('#q').value = ''; render(true); }
  if (e.key === 'Enter') { const r = $('#list .person'); if (r) r.click(); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && tab === 'team' && document.activeElement !== $('#q') && !$('#team').hidden && !document.querySelector('dialog[open]')) { e.preventDefault(); $('#q').focus(); $('#q').select(); }
});
$('#view').addEventListener('change', async () => { prefs.view = $('#view').value; await setLocal({ teamPrefs: prefs }); render(true); });
$('#newGroupBtn').addEventListener('click', async () => {
  const name = prompt('Group name'); if (!name || !name.trim()) return;
  await createGroup(name.trim()); showToast(`Group "${name.trim()}" created — open a person and tick it`);
});
async function createGroup(name) {
  const id = 'g' + Date.now().toString(36);
  groups[id] = { name, members: [] };
  await setLocal({ teamGroups: groups });
  buildChips(); render(true);
  return id;
}
async function saveGroups() { await setLocal({ teamGroups: groups }); buildChips(); render(true); }
function renderGroupAdmin() {
  const el = $('#sdGroups');
  const ids = Object.keys(groups).sort((a, b) => groups[a].name.localeCompare(groups[b].name));
  if (!ids.length) { el.textContent = 'None yet — open a person and tick a group, or use ＋ Group.'; el.className = 'muted'; return; }
  el.className = ''; el.innerHTML = '';
  for (const id of ids) {
    const row = document.createElement('div'); row.className = 'sdg';
    row.innerHTML = `<span class="nm">${esc(groups[id].name)} <span class="muted">(${groups[id].members.length})</span></span><button type="button" data-a="rename">Rename</button><button type="button" data-a="del" class="danger">Delete</button>`;
    row.querySelector('[data-a=rename]').addEventListener('click', async () => { const n = prompt('Rename group', groups[id].name); if (n && n.trim()) { groups[id].name = n.trim(); await saveGroups(); renderGroupAdmin(); } });
    row.querySelector('[data-a=del]').addEventListener('click', async () => { if (confirm(`Delete group "${groups[id].name}"?`)) { delete groups[id]; await saveGroups(); renderGroupAdmin(); } });
    el.appendChild(row);
  }
}
$('#compact').addEventListener('change', async (e) => { prefs.compact = e.target.checked; document.body.classList.toggle('compact', prefs.compact); await setLocal({ teamPrefs: prefs }); });
$('#ringSound').addEventListener('change', (e) => setLocal({ ringSound: e.target.checked }));
$('#myName').addEventListener('change', async (e) => { prefs.myName = e.target.value.trim(); await setLocal({ teamPrefs: prefs }); });
$('#pollQuick').addEventListener('change', async (e) => {
  const { accounts: stored = [] } = await getLocal('accounts'); const sec = Number(e.target.value);
  for (const a of stored) a.pollSec = sec;             // one cadence for every account
  accounts = stored; await setLocal({ accounts }); showToast(`Polling every ${sec} s`);
});
$('#refresh').addEventListener('click', () => { chrome.runtime.sendMessage({ type: 'restart' }); showToast('Refreshing…'); });
setInterval(() => render(false), 30_000);   // keeps the "12 min" durations fresh

// ---------- details ----------
function openDetails(u) {
  const d = $('#pdlg');
  $('#pdName').textContent = u.name;
  const fields = [['Status', u.raw_status || STATUS_LABEL[u.status]], ['Status code', u.status_code ?? ''], ...((u.workitems || []).map((w, i) => ['Engagement ' + (i + 1), `${w.icon || ''} ${(w.type || '').toUpperCase()} ${w.contact || ''} ${w.number || w.email || w.remote || ''}`.trim()])), ['Username', u.username], ['Department', u.department], ['Title', u.title], ['Extension', u.extension],
    ['In this status', u.last_update ? since(u.last_update) + ' (since ' + new Date(u.last_update).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ')' : '']].filter(([, v]) => v);
  $('#pdFields').innerHTML = fields.map(([k, v]) => `<span class="k">${esc(k)}</span><span>${esc(v)}</span>`).join('');
  const full = snap.users.find((x) => x.id === u.id);
  $('#pdRaw').textContent = JSON.stringify({ person: Object.assign({}, full, { session_row: undefined }), session_row: full && full.session_row }, null, 1);
  const gl = $('#pdGroupList'); gl.innerHTML = '';
  const gids = Object.keys(groups).sort((a, b) => groups[a].name.localeCompare(groups[b].name));
  if (!gids.length) gl.innerHTML = '<small class="muted">No groups yet — type a name below.</small>';
  for (const id of gids) {
    const l = document.createElement('label');
    l.innerHTML = `<input type="checkbox" name="grp" value="${esc(id)}" ${groups[id].members.includes(u.id) ? 'checked' : ''}> ${esc(groups[id].name)}`;
    gl.appendChild(l);
  }
  $('#pdNewGroup').value = '';
  $('#pdAddGroup').onclick = async () => {
    const name = $('#pdNewGroup').value.trim(); if (!name) return;
    const id = await createGroup(name);
    groups[id].members.push(u.id); await saveGroups();
    openDetails(u);
  };
  const onCallNow = !!(snap.me && snap.me.on_call) && u.id !== (snap.me && snap.me.id);
  if (accounts.length > 1) $('#pdCall').title = `Uses your ${acctLabel(current)} call`;
  $('#pdCall').hidden = !onCallNow;
  for (const b of d.querySelectorAll('#pdCall button')) b.onclick = () => { d.close(); callAction(b.dataset.act, u); };
  // supervise: offered when the teammate is busy; their engagements come from the supervisor endpoint
  const busyNow = ['on-call', 'on-hold', 'dialing', 'ringing'].includes(u.status);
  $('#pdSup').hidden = !busyNow;
  if (busyNow) {
    $('#pdSupWis').textContent = 'Loading their engagements…';
    chrome.runtime.sendMessage({ type: 'sup-workitems', account: current, user: u.id }).then((r) => {
      if (!d.open) return;
      if (!r || !r.ok) { $('#pdSupWis').textContent = 'Their engagements: ' + ((r && r.error) || 'not available') + ' (supervisor rights?)'; return; }
      $('#pdSupWis').textContent = r.workitems.length ? r.workitems.map((w) => `${w.icon || ''} ${(w.type || '').toUpperCase()} ${w.contact || ''} ${w.number || w.email || ''}${w.on_hold ? ' (on hold)' : ''}${w.campaign ? '' : ''}`.trim()).join(' · ') : 'No active engagements reported';
    }).catch(() => {});
    for (const b of d.querySelectorAll('#pdSup button')) b.onclick = async () => {
      const name = b.dataset.sup;
      if (name !== 'sup_stop' && !confirm(`${b.textContent.trim()} ${u.name}'s call? Your line rings first.`)) return;
      const r = await runAction(name, { target: u.id, targetName: u.name }, `${b.textContent.trim()} ${u.name}`, current);
      showToast(r && r.ok ? `${b.textContent.trim()} ✓` : `${b.textContent.trim()} failed: ${r && r.error}`);
    };
  }
  const rule = watch[u.id] || { events: [], once: true, sound: true };
  for (const cb of d.querySelectorAll('input[name=ev]')) cb.checked = rule.events.includes(cb.value);
  d.querySelector('input[name=once]').checked = rule.once !== false;
  d.querySelector('input[name=sound]').checked = rule.sound !== false;
  d.returnValue = '';
  d.showModal();
  d.onclose = async () => {
    if (d.returnValue !== 'save') return;
    const wanted = new Set([...d.querySelectorAll('input[name=grp]:checked')].map((c) => c.value));
    let gchanged = false;
    for (const id of Object.keys(groups)) {
      const has = groups[id].members.includes(u.id);
      if (wanted.has(id) && !has) { groups[id].members.push(u.id); gchanged = true; }
      if (!wanted.has(id) && has) { groups[id].members = groups[id].members.filter((m) => m !== u.id); gchanged = true; }
    }
    if (gchanged) await saveGroups();
    const events = [...d.querySelectorAll('input[name=ev]:checked')].map((c) => c.value);
    if (events.length) watch[u.id] = { name: u.name, events, once: d.querySelector('input[name=once]').checked, sound: d.querySelector('input[name=sound]').checked };
    else delete watch[u.id];
    await setLocal({ teamWatch: watch });
    render(true);
    showToast(events.length ? `Watching ${u.name}` : `Stopped watching ${u.name}`);
  };
}

// ---------- tabs ----------
let tab = sessionStorage.getItem('tab') || 'team';
// a number from the right-click menu, or a text to reply to from a notification, handed over by the background
async function takePending() {
  const p = await chrome.runtime.sendMessage({ type: 'pending-take' }).catch(() => null);
  if (!p || Date.now() - (p.at || 0) > 120000) return;
  if (p.kind === 'call' && p.number) { showTab('phone'); $('#dialNum').value = p.number; syncDialHint(); dialNow({ number: p.number, account: current }); }
  else if (p.kind === 'text' && p.number) { showTab('text'); $('#smsTo').value = normNumber(p.number); $('#smsBody').focus(); }
  else if (p.kind === 'text' && p.workitem) { if (p.account && acctOf(p.account) && p.account !== current) { await setLocal({ currentAccount: p.account }); setCurrent(p.account); render(true); } selectedWi = p.workitem; showTab('text'); }
}
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'session' && ch.pending && ch.pending.newValue) takePending(); });
chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'shortcut-done' && m.ok) { const patch = { mute: { muted: true }, unmute: { muted: false }, hold: { on_hold: true }, resume: { on_hold: false } }[m.name]; if (patch && m.workitem) { setOverride(m.workitem, patch); lastWiSig = ''; renderCallPanel(); } if (m.name === 'hangup' && m.workitem) { setOverride(m.workitem, { gone: true, unlessWrapup: true }); lastWiSig = ''; renderCallPanel(); } } });
function showTab(name) {
  tab = name; sessionStorage.setItem('tab', name);
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.tab === name);
  for (const el of document.querySelectorAll('.tab')) el.hidden = el.dataset.tab !== name;
  document.body.classList.toggle('tones', false);
  if (name === 'text') { renderText(); loadRefs(); }
  if (name === 'recent') renderRecent();
  if (name === 'phone') { loadRefs(); syncDialHint(); }
}
for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));

// ---------- engagements ----------
let selectedWi = null, lastWiSig = '';
// optimistic state: applied the moment a toggle succeeds, dropped once the
// server agrees or after 45 s
const wiOverride = new Map();
function applyOverride(w) {
  const o = wiOverride.get(w.id);
  if (!o) return summaryEdits.has(w.id) ? Object.assign({}, w, { summary: Object.assign({}, w.summary || { status: 'ready', path: null }, { text: summaryEdits.get(w.id), status: 'ready', edited: true }) }) : w;
  // "gone" hides a card the moment an action ends it; a hang-up that turns into
  // a wrap-up card (NCC) must show again, a disposition must not
  if (o.gone) { if ((o.unlessWrapup && w.wrapup) || Date.now() - o.at > 45000) wiOverride.delete(w.id); else return null; }
  if (summaryEdits.has(w.id)) w = Object.assign({}, w, { summary: Object.assign({}, w.summary || { status: 'ready', path: null }, { text: summaryEdits.get(w.id), status: 'ready', edited: true }) });
  const fresh = Object.assign({}, w);
  let keep = false;
  for (const k of ['on_hold', 'muted', 'recording']) if (o[k] !== undefined) { if (w[k] === o[k] || Date.now() - o.at > 45000) delete o[k]; else { fresh[k] = o[k]; keep = true; } }
  if (!keep) wiOverride.delete(w.id);
  return fresh;
}
function setOverride(id, patch) { wiOverride.set(id, Object.assign(wiOverride.get(id) || {}, patch, { at: Date.now() })); }
function wiLabel(w) {
  const who = w.contact || w.number || w.email || w.remote || 'Unknown contact';
  const bits = w.wrapup
    ? ['WRAP-UP', w.type ? w.type.toUpperCase() : null, w.direction, w.contact && w.number ? w.number : null, summaryLabel(w), w.ended ? 'ended ' + since(w.ended) : null].filter(Boolean)
    : [w.consult ? 'CONSULT' : null, w.type ? w.type.toUpperCase() : null, w.direction, w.contact && w.number ? w.number : null, w.contact && w.email ? w.email : null, w.location, w.subject, w.on_hold ? 'ON HOLD' : null, w.muted ? 'muted' : null, w.recording ? 'rec' : null, w.started ? since(w.started) : null].filter(Boolean);
  return { who, meta: bits.join(' · ') };
}
// ---- wrap-up (NCC): the call is over, the summary service runs, then the
// agent picks a disposition from the campaign's list ----
const WRAPUP_GRACE_NONE_MS = 20_000;     // no summary field at all on the workitem → allow after this
const WRAPUP_GRACE_PENDING_MS = 75_000;  // summary still "pending" after this → allow, with a warning
const wiSeenAt = new Map();
function summaryLabel(w) {
  const st = w.summary ? w.summary.status : 'none';
  return st === 'ready' ? 'summary ready' : st === 'pending' ? 'summary generating…' : st === 'failed' ? 'summary failed' : 'no summary service';
}
function canDispose(w) {
  if (!w.wrapup) return { ok: true };
  if (!wiSeenAt.has(w.id)) wiSeenAt.set(w.id, Date.now());
  const since0 = Date.now() - Math.min(wiSeenAt.get(w.id), w.ended || Infinity);
  const st = w.summary ? w.summary.status : 'none';
  if (st === 'ready' || st === 'failed') return { ok: true };
  if (st === 'pending') return since0 > WRAPUP_GRACE_PENDING_MS ? { ok: true, note: 'summary still pending after 75 s — you can dispose anyway' } : { ok: false, note: `waiting for the summary service… (dispose anyway in ${Math.ceil((WRAPUP_GRACE_PENDING_MS - since0) / 1000)} s)` };
  return since0 > WRAPUP_GRACE_NONE_MS ? { ok: true, note: 'no summary field on this workitem' } : { ok: false, note: `waiting for the summary… (${Math.ceil((WRAPUP_GRACE_NONE_MS - since0) / 1000)} s)` };
}
function dispositionsFor(w, r) {
  const all = (r && r.dispositions) || [];
  const camp = ((r && r.campaigns) || []).find((c) => c.id === w.campaign);
  if (camp && camp.dispositions && camp.dispositions.length) { const set = new Set(camp.dispositions); const l = all.filter((d) => set.has(d.id)); if (l.length) return { list: l, how: 'campaign' }; }
  const byD = all.filter((d) => d.campaigns && d.campaigns.includes(w.campaign));
  if (byD.length) return { list: byD, how: 'campaign' };
  const byM = all.filter((d) => !d.media || String(d.media).toLowerCase() === w.type);
  return { list: byM.length ? byM : all, how: 'all' };
}
const chosenDispo = new Map();   // workitem id -> disposition picked in the card
async function disposeWi(w, dispositionId, name) {
  if (!dispositionId) { showToast('Pick a disposition'); return; }
  await callAction('disposition', { name: name || dispositionId, id: '', disposition: dispositionId, isNumber: true }, w);
}
function renderEngagements(wis) {
  if (!wis.find((w) => w.id === selectedWi)) selectedWi = wis[0] ? wis[0].id : null;
  for (const w of wis) if (w.wrapup && !refsBy[w.account]) loadRefs(false, w.account).then(() => { lastWiSig = ''; renderCallPanel(); });
  const sig = JSON.stringify([wis, selectedWi, accounts.length, Math.floor(Date.now() / 60000), wis.map((w) => [canDispose(w), chosenDispo.get(w.id) || '', !!refsBy[w.account]])]);
  const onCallAcct = accounts.find((a) => teams[a.id] && teams[a.id].me && teams[a.id].me.on_call);
  const live = wis.filter((w) => !w.wrapup).length, wrap = wis.length - live;
  $('#callTitle').textContent = wis.length > 1 ? `${wis.length} engagements${wrap ? ` · ${wrap} in wrap-up` : ''}` : (wis.length ? (wrap ? 'Wrap-up' : 'Active engagement') : 'On a call');
  $('#callState').textContent = wis.length ? '' : ((onCallAcct && teams[onCallAcct.id].me.raw_status) || '') + ' · no workitem yet' + (accounts.length > 1 && onCallAcct ? ` (${acctLabel(onCallAcct.id)})` : '');
  $('#callHint').hidden = wis.length < 2;
  if (sig === lastWiSig) return; lastWiSig = sig;
  const el = $('#wiList'); el.innerHTML = '';
  for (const w of wis) {
    const { who, meta } = wiLabel(w);
    const tag = accounts.length > 1 ? `<span class="acctTag" title="Account">${esc(acctLabel(w.account))}</span>` : '';
    const ctLink = w.contact_id ? `<span class="ct" data-ct title="Open contact">👤</span>` : (w.number && !w.consult ? `<span class="ct" data-ct-add title="Add to contacts">👤+</span>` : '');
    const d = document.createElement('div'); d.className = 'wi' + (w.id === selectedWi ? ' sel' : '') + (w.consult ? ' consult' : '') + (w.wrapup ? ' wrapup' : '');
    d.innerHTML = `<span class="radio"></span><span class="wicon" title="${esc(w.type || '')}">${w.icon || '🔹'}</span>
      <span class="wbody"><div class="who">${tag}${esc(who)}${ctLink}</div><div class="meta">${esc(meta)}${meta ? ' · ' : ''}#${esc(String(w.id).slice(-6))} · tap for details</div></span>
      <span class="wacts">${w.wrapup ? wrapupControls(w) : (w.type === 'voice' ? `<button data-act="${w.on_hold ? 'resume' : 'hold'}" class="${w.on_hold ? 'on' : ''}">${w.on_hold ? 'Resume' : 'Hold'}</button><button data-act="${w.muted ? 'unmute' : 'mute'}" class="${w.muted ? 'on' : ''}">${w.muted ? 'Unmute' : 'Mute'}</button>` : `<button data-text title="Open in Text">💬 Reply</button>`)}<button data-menu title="More">⋯</button>
        <span class="menu">${w.type === 'voice' && !w.wrapup ? `<button data-x="transfer">⇥ Transfer to number…</button><button data-x="transfer_queue">⇥ Transfer to queue…</button><button data-x="warm">⇆ Warm transfer to number…</button><button data-x="conference">⊕ Conference a number…</button><button data-x="${w.recording ? 'record_stop' : 'record'}">${w.recording ? '⏺ Stop recording' : '⏺ Record'}</button><button data-x="tones">🔢 Send tones (keypad)</button>` : ''}<button data-x="disposition">${w.wrapup ? '✔ Dispose now (skip the wait)…' : '✔ Wrap up / disposition…'}</button>${w.wrapup ? '' : '<button data-x="hangup" class="danger">⏹ End engagement</button>'}</span></span>`;
    const smb = d.querySelector('button[data-summary]'); if (smb) smb.addEventListener('click', (e) => { e.stopPropagation(); selectedWi = w.id; openSummary(w); });
    if (w.wrapup && w.summary && w.summary.status === 'ready' && !summaryToasted.has(w.id)) { summaryToasted.add(w.id); showToast(`Summary ready — ${wiLabel(w).who} (📝 on the card)`); }
    const dsel = d.querySelector('select[data-dispo]');
    if (dsel) {
      dsel.addEventListener('click', (e) => e.stopPropagation());
      dsel.addEventListener('change', (e) => { e.stopPropagation(); chosenDispo.set(w.id, dsel.value); selectedWi = w.id; lastWiSig = ''; renderCallPanel(); });
      d.querySelector('[data-dispose]').addEventListener('click', (e) => { e.stopPropagation(); selectedWi = w.id; disposeWi(w, dsel.value, dsel.options[dsel.selectedIndex] && dsel.options[dsel.selectedIndex].textContent); });
    }
    d.addEventListener('click', () => { selectedWi = w.id; renderCallPanel(); });
    d.querySelector('.wbody').addEventListener('click', (e) => { e.stopPropagation(); selectedWi = w.id; renderCallPanel(); openWorkitem(w); });
    const ctl1 = d.querySelector('[data-ct]'); if (ctl1) ctl1.addEventListener('click', (e) => { e.stopPropagation(); openContact(w.contact_id, w.account); });
    const ctl2 = d.querySelector('[data-ct-add]'); if (ctl2) ctl2.addEventListener('click', (e) => { e.stopPropagation(); addContactDialog({ phone: w.number, account: w.account, name: w.contact, email: w.email }); });
    for (const b of d.querySelectorAll('button[data-act]')) b.addEventListener('click', (e) => { e.stopPropagation(); selectedWi = w.id; callAction(b.dataset.act, null, w); });
    const menu = d.querySelector('.menu');
    d.querySelector('[data-menu]').addEventListener('click', (e) => { e.stopPropagation(); for (const m of document.querySelectorAll('.wi .menu.open')) if (m !== menu) m.classList.remove('open'); menu.classList.toggle('open'); });
    for (const b of menu.querySelectorAll('button')) b.addEventListener('click', (e) => {
      e.stopPropagation(); menu.classList.remove('open'); selectedWi = w.id;
      const x = b.dataset.x;
      if (x === 'hangup' || x === 'record' || x === 'record_stop') callAction(x, null, w);
      else if (x === 'transfer_queue') pickFromList('transfer_queue', w);
      else if (x === 'disposition') pickFromList('disposition', w);
      else if (x === 'tones') { showTab('phone'); showToast('Keypad now sends tones to this engagement'); }
      else askNumber(x, w);
    });
    const tb = d.querySelector('[data-text]');
    if (tb) tb.addEventListener('click', (e) => { e.stopPropagation(); selectedWi = w.id; showTab('text'); });
    el.appendChild(d);
  }
}

function wrapupControls(w) {
  const r = refsBy[w.account];
  const gate = canDispose(w);
  if (!r) return `<span class="small muted">loading dispositions…</span><button data-dispose disabled>Dispose</button><select data-dispo hidden></select>`;
  const { list, how } = dispositionsFor(w, r);
  const camp = (r.campaigns || []).find((c) => c.id === w.campaign);
  const chosen = chosenDispo.get(w.id) || '';
  const opts = `<option value="">${esc(how === 'campaign' ? `Disposition (${camp ? camp.name : 'campaign'})…` : 'Disposition…')}</option>` + list.map((d) => `<option value="${esc(d.id)}" ${d.id === chosen ? 'selected' : ''}>${esc(d.name)}${d.code != null ? ` (${esc(d.code)})` : ''}</option>`).join('');
  const sm = w.summary && w.summary.text ? `<button data-summary title="${esc(w.summary.edited ? 'Summary (edited) — view / edit' : 'View / edit the call summary')}">📝${w.summary.edited ? '*' : ''}</button>` : '';
  return `${sm}<select data-dispo title="${esc(how === 'campaign' ? 'Dispositions of this campaign' : 'All dispositions (the campaign lists none of its own)')}">${opts}</select><button data-dispose class="${gate.ok ? 'primary' : ''}" ${gate.ok && chosen ? '' : 'disabled'} title="${esc(gate.note || (chosen ? 'Dispose this engagement' : 'Pick a disposition first'))}">${gate.ok ? 'Dispose' : '⏳ Dispose'}</button>`;
}
document.addEventListener('click', () => { for (const m of document.querySelectorAll('.wi .menu.open')) m.classList.remove('open'); });
function askNumber(action, w) {
  const d = $('#xdlg');
  $('#xdTitle').textContent = ACTION_LABEL[action];
  $('#xdWho').textContent = `${(w.type || '').toUpperCase()} with ${w.contact || w.number || w.remote || 'unknown contact'}`;
  $('#xdNumber').value = '';
  d.returnValue = '';
  d.showModal();
  setTimeout(() => $('#xdNumber').focus(), 50);
  d.onclose = () => {
    if (d.returnValue !== 'go') return;
    const number = $('#xdNumber').value.trim();
    if (!number) { showToast('Enter a number'); return; }
    callAction(action, { name: number, id: '', extension: number, isNumber: true }, w);
  };
}

function openWorkitem(w) {
  const d = $('#wdlg');
  const { who } = wiLabel(w);
  $('#wdTitle').textContent = `${w.icon || ''} ${who}${accounts.length > 1 ? ' · ' + acctLabel(w.account) : ''}`;
  const fmt = (ts) => ts ? new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' (' + since(ts) + ')' : '';
  const rows = [
    ['Account', accounts.length > 1 ? acctLabel(w.account) : ''], ['Workitem ID', w.id, 'mono'], ['Channel', (w.type || '').toUpperCase()], ['Kind', w.kind], ['Direction', w.direction], ['State', w.state + (w.on_hold ? ' · on hold' : '') + (w.muted ? ' · muted' : '') + (w.recording ? ' · recording' : '')],
    ['Contact', w.contact], ['Number', w.number], ['Email', w.email], ['Caller ID', w.caller_id], ['From', w.from], ['To', w.to], ['Location', w.location], ['Subject', w.subject],
    ['Started', fmt(w.started)], ['Contact ID', w.contact_id, 'mono'], ['Conversation', w.conversation_id, 'mono'], ['Campaign', w.campaign, 'mono'], ['Queue', w.queue, 'mono'],
    ['Allowed actions', w.actions ? w.actions.join(', ') : ''], ['Owner', w.agent || w.owner], ['Device', w.device_id ? `${w.device_id} (${w.device_type || '?'})` : '', 'mono'],
    ['Wrap-up', w.wrapup ? `${summaryLabel(w)}${w.summary && w.summary.path ? ' (field ' + w.summary.path + ')' : ''}${w.summary && w.summary.edited ? ' · edited here' : ''} · ${canDispose(w).ok ? 'disposition allowed' : canDispose(w).note}` : ''], ['Summary', w.summary && w.summary.text ? summaryPreview(w.summary.text) : ''],
  ].filter(([, v]) => v);
  $('#wdSummary').hidden = !(w.summary && w.summary.text); $('#wdSummary').onclick = () => openSummary(w);
  $('#wdFields').innerHTML = rows.map(([k, v, cls]) => `<span class="k">${esc(k)}</span><span class="${cls || ''}">${esc(v)}</span>`).join('');
  $('#wdRaw').textContent = '';
  chrome.runtime.sendMessage({ type: 'get-health', account: w.account || current }).then((h) => {
    const raw = h && h.active_workitems && h.active_workitems.find((x) => String(x.workitemId || x._id || x.id) === String(w.id));
    $('#wdRaw').textContent = raw ? JSON.stringify(raw, null, 1) : JSON.stringify(w, null, 1);
    $('#wdCopyJson').onclick = () => navigator.clipboard.writeText(JSON.stringify(raw || w, null, 1)).then(() => showToast('Workitem JSON copied'));
  });
  $('#wdCopyId').onclick = () => navigator.clipboard.writeText(w.id).then(() => showToast('Workitem ID copied'));
  $('#wdCopyJson').onclick = () => navigator.clipboard.writeText(JSON.stringify(w, null, 1)).then(() => showToast('Workitem JSON copied'));
  d.showModal();
}

// ---------- pick a queue or a disposition ----------
const refsBy = {};                                   // accountId -> { campaigns, queues, dispositions }
let refs = { campaigns: [], queues: [], dispositions: [] };
async function loadRefs(force, id) {
  id = id || current; if (!id) return refs;
  if (!force && refsBy[id] && refsBy[id].loaded) { if (id === current) { refs = refsBy[id]; fillCampaigns(); } return refsBy[id]; }
  const r = await chrome.runtime.sendMessage({ type: 'refs', account: id }).catch(() => null);
  if (r) { refsBy[id] = Object.assign({ loaded: true }, r); if (id === current) { refs = refsBy[id]; fillCampaigns(); } }
  return refsBy[id] || refs;
}
async function pickFromList(action, w) {
  const refs = await loadRefs(false, w.account);
  const list = action === 'transfer_queue' ? refs.queues : dispositionsFor(w, refs).list;
  const d = $('#pickdlg');
  $('#pickTitle').textContent = action === 'transfer_queue' ? 'Transfer to queue' : 'Wrap up with disposition';
  $('#pickWho').textContent = `${(w.type || '').toUpperCase()} with ${w.contact || w.number || w.remote || 'unknown contact'}`;
  const sel = $('#pickSel'); sel.innerHTML = '';
  if (!list.length) { sel.innerHTML = `<option disabled>(none found${refs[(action === 'transfer_queue' ? 'queues' : 'dispositions') + '_error'] ? ': ' + refs[(action === 'transfer_queue' ? 'queues' : 'dispositions') + '_error'] : ''})</option>`; }
  for (const it of list) { const o = document.createElement('option'); o.value = it.id; o.textContent = it.name + (it.code != null ? ` (${it.code})` : ''); sel.appendChild(o); }
  d.returnValue = ''; d.showModal();
  d.onclose = () => {
    if (d.returnValue !== 'go' || !sel.value) return;
    const name = sel.options[sel.selectedIndex].textContent;
    const target = action === 'transfer_queue' ? { name, id: '', queue: sel.value, isNumber: true } : { name, id: '', disposition: sel.value, isNumber: true };
    callAction(action, target, w);
  };
}

// ---------- two-step flows (warm transfer / conference) ----------
// step 1 dials the target and returns a consult workitem (AG-…); step 2 completes.
let consult = null;   // { kind:'warm'|'conference', source, consultId, target, at }
function renderConsult() {
  const el = $('#consult');
  if (!consult) { el.hidden = true; return; }
  el.hidden = false;
  $('#consultText').textContent = `${consult.kind === 'warm' ? 'Warm transfer' : 'Conference'} — talking to ${consult.target}. ${consult.kind === 'warm' ? 'Complete to hand the call over, or cancel to return to the caller.' : 'Merge to bring everyone together.'}`;
  $('#consultGo').textContent = consult.kind === 'warm' ? 'Complete transfer' : 'Merge calls';
}
async function startConsult(kind, target, w) {
  const step1 = (kind === 'warm' ? 'consult_warm' : 'consult_conference') + (target.isNumber ? '_number' : '');
  const r = await runAction(step1, { target: target.id, targetName: target.name, number: target.isNumber ? normNumber(target.name) : '', fromOption: prefs.fromOption || 1, workitem: w.id, callId: w.call_id || w.id, campaign: w.campaign || ap().campaign || '', contactId: w.contact_id || '', deviceId: w.device_id || '' }, `${ACTION_LABEL[step1]} ${target.name}`, w.account);
  if (!r || !r.ok) return;
  const consultId = r.json && (r.json.workitemId || r.json.id);
  if (!consultId) { showToast('Dialled, but no consult workitem id came back'); return; }
  consult = { kind, source: w, consultId, target: target.name, at: Date.now() };
  renderConsult();
}
$('#consultGo').addEventListener('click', async () => {
  if (!consult) return;
  const step2 = consult.kind === 'warm' ? 'warm_complete' : 'conference_merge';
  const w = consult.source;
  const r = await runAction(step2, { workitem: w.id, callId: w.call_id || w.id, consult: consult.consultId, deviceId: w.device_id || '' }, ACTION_LABEL[step2], w.account);
  if (r && r.ok) { if (consult.kind === 'warm') setOverride(w.id, { gone: true }); consult = null; renderConsult(); lastWiSig = ''; render(true); }
});
$('#consultCancel').addEventListener('click', async () => {
  if (!consult) return;
  if (!confirm(`Hang up the consult call with ${consult.target}?`)) return;
  const r = await runAction('hangup', { workitem: consult.consultId, callId: consult.consultId, deviceId: consult.source.device_id || '' }, 'Cancel consult', consult.source.account);
  if (r && r.ok) { consult = null; renderConsult(); }
});
// raw runner used by the flows (logs like callAction does)
async function runAction(name, ctx, label, account) {
  const r = await chrome.runtime.sendMessage({ type: 'call-action', account: account || current, name, ctx }).catch((e) => ({ ok: false, error: String(e) }));
  logAction((accounts.length > 1 ? `[${acctLabel(account || current)}] ` : '') + (label || ACTION_LABEL[name] || name), r);
  showToast(`${label || name}: ${r && r.ok ? 'OK' : (r && (r.error || 'HTTP ' + r.status))}`);
  return r;
}
function logAction(label, r) {
  const line = `${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })} ${r && r.ok ? '✓' : '✗'} ${label}: ${r && r.ok ? 'OK' : (r && (r.error || 'HTTP ' + r.status))}${r && r.url ? '\n   ' + (r.method || '') + ' ' + r.url : ''}${r && r.device ? '\n   deviceid ' + r.device : ''}${r && r.sent ? '\n   body ' + r.sent.slice(0, 200) : ''}${r && r.note ? '\n   ' + r.note : ''}${r && r.body ? '\n   ← ' + r.body.slice(0, 200) : ''}`;
  ccLog.unshift(line); if (ccLog.length > 40) ccLog.pop();
  chrome.storage.session.set({ ccLog }).catch(() => {});
  const lg = $('#ccLog'); lg.hidden = false; lg.textContent = ccLog.join('\n');
}

// ---------- call control ----------
const ACTION_LABEL = { hold: 'Hold', resume: 'Resume', mute: 'Mute', unmute: 'Unmute', hangup: 'Hang up', dtmf: 'Tones', record: 'Record', record_stop: 'Stop recording', disposition: 'Disposition', transfer: 'Transfer', transfer_number: 'Transfer', transfer_queue: 'Transfer to queue', warm: 'Warm transfer', consult_warm: 'Warm transfer: calling', consult_warm_number: 'Warm transfer: calling', warm_complete: 'Complete warm transfer', conference: 'Conference', consult_conference: 'Conference: calling', consult_conference_number: 'Conference: calling', conference_merge: 'Merge conference', dial: 'Call', call_user: 'Call', sms: 'Text' };
async function callAction(name, target, wiGiven) {
  let wis = allEngagements();
  // a person from the list belongs to the current account's tenant → use that account's engagement
  if (target && !target.isNumber && !wiGiven) wis = wis.filter((x) => x.account === current);
  const w = wiGiven || wis.find((x) => x.id === selectedWi) || wis[0] || null;
  const me0 = meOf(w);
  if (!me0 || !me0.on_call) { showToast(target && !target.isNumber && accounts.length > 1 ? `${acctLabel(current)} is not on a call` : 'You are not on a call'); return; }
  if ((name === 'warm' || name === 'conference') && target && w) {
    if (consult) { showToast('Finish or cancel the current consult first'); return; }
    if (!target.isNumber && !confirm(`${ACTION_LABEL[name]}: call ${target.name} first, then ${name === 'warm' ? 'complete the transfer' : 'merge'}?`)) return;
    return startConsult(name, target, w);
  }
  const desc = w ? `${(w.type || '').toUpperCase()} with ${w.contact || w.number || w.email || w.remote || 'unknown contact'}` : 'the current call';
  if (name === 'hangup' && !confirm(`End ${desc}?`)) return;
  if (target && !target.isNumber && !confirm(`${ACTION_LABEL[name]} ${desc} → ${target.name}?`)) return;
  if (!w && !me0.workitem) showToast('No workitem for your login from /users/api/workitems yet');
  const ctx = { summary: (w && w.summary && w.summary.text) || null, kind: (w && w.kind) || '', campaign: (w && w.campaign) || ap().campaign || '', fromOption: prefs.fromOption || 1, priority: 3, deviceId: (w && w.device_id) || '', workitem: (w && w.id) || me0.workitem || '', callId: (w && w.call_id) || (w && w.id) || me0.workitem || '', workitemType: (w && w.type) || '', channel: me0.voice_channel || ((me0.channels || [])[0] && ((me0.channels[0].id || me0.channels[0]._id || me0.channels[0]))) || '', target: target ? target.id : '', targetName: target ? target.name : '', number: target ? normNumber(target.extension || (target.isNumber ? target.name : '')) : '', queue: (target && target.queue) || '', disposition: (target && target.disposition) || '' };
  const actionName = target && target.isNumber && name === 'transfer' ? 'transfer_number' : name;
  const account = (w && w.account) || current;
  const r = await chrome.runtime.sendMessage({ type: 'call-action', account, name: actionName, ctx }).catch((e) => ({ ok: false, error: String(e) }));
  logAction(`${accounts.length > 1 ? '[' + acctLabel(account) + '] ' : ''}${ACTION_LABEL[actionName] || actionName}${target ? ' → ' + target.name : ''}`, r);
  if (r && r.ok && w) {
    const patch = { hold: { on_hold: true }, resume: { on_hold: false }, mute: { muted: true }, unmute: { muted: false }, record: { recording: true }, record_stop: { recording: false } }[name];
    if (patch) { setOverride(w.id, patch); lastWiSig = ''; renderCallPanel(); }
    if (['hangup', 'transfer', 'transfer_number', 'transfer_queue', 'disposition'].includes(name)) { setOverride(w.id, { gone: true, unlessWrapup: name === 'hangup' }); lastWiSig = ''; renderCallPanel(); }
  }
  if (r && r.ok) showToast(`${ACTION_LABEL[name]}${target ? ' → ' + target.name : ''}: OK`);
  else showToast(`${ACTION_LABEL[name]} failed: ${r && (r.error || ('HTTP ' + r.status + ' ' + (r.body || '')))}`);
}

const ccLog = [];
chrome.storage.session.get('ccLog').then((r) => { if (r.ccLog) { ccLog.push(...r.ccLog); const lg = $('#ccLog'); if (ccLog.length) { lg.hidden = false; lg.textContent = ccLog.join('\n'); } } });
// one-time migration of entries that were guessed wrong in earlier builds
const CC_FIXES = {
  resume: { from: '/users/api/calls/{callId}/unhold', to: '/users/api/calls/{callId}/bridge' },
  mute:   { from: '/users/api/calls/{callId}/mute', to: '/users/api/calls/muteme', method: 'GET', fallbackMethod: false },
  mute2:  { key: 'mute', from: '/users/api/calls/muteme', fromMethod: 'POST', to: '/users/api/calls/muteme', method: 'GET', fallbackMethod: false },
  mute3:  { key: 'mute', from: '/users/api/calls/muteme', fromMethod: 'OPTIONS', to: '/users/api/calls/muteme', method: 'GET', fallbackMethod: false },
  transfer:   { from: '/users/api/calls/{callId}/transfer', to: '/users/api/calls/{callId}/usertransfer/{target}', body: '{}' },
  warm:       { from: '/users/api/calls/{callId}/transfer', to: '/users/api/calls/{callId}/userwarmtransfer/{target}', body: '{}' },
  conference: { from: '/users/api/calls/{callId}/conference', to: '/users/api/calls/{callId}/userconference/{target}', body: '{}' },
  unmute: { from: '/users/api/calls/{callId}/unmute', to: '/users/api/calls/muteme', method: 'DELETE', fallbackMethod: false },
  disposition: { from: '/users/api/workitems/{workitem}/disposition', fromBody: '{"dispositionId":"{disposition}"}', to: '/users/api/workitems/{workitem}/disposition', body: '{"dispositionId":"{disposition}","id":"{disposition}","mediaType":"{kind}","summary":{summaryJson}}' },
  set_status: { from: '/users/api/status', fromBody: '{"statusId":"{status}","_id":"{status}","status":"{status}"}', to: '/users/api/status', body: '{statusJson}' },
  set_status_alt: { from: '/users/api/status/{status}', to: '/users/api/status', method: 'POST', body: '{"statusId":"{status}","status":{statusCode}}' },
  set_status_alt2: { from: '/users/api/status/{status}', to: '/users/api/status', method: 'POST', body: '{"_id":"{status}","name":"{statusName}"}' },
};
(async () => {
  const { callActions } = await chrome.storage.local.get('callActions');
  if (!callActions) return;
  let changed = false;
  for (const [k0, f] of Object.entries(CC_FIXES)) { const k = f.key || k0; if (callActions[k] && callActions[k].path === f.from && (!f.fromMethod || (callActions[k].method || 'POST').toUpperCase() === f.fromMethod) && (!f.fromBody || callActions[k].body === f.fromBody)) { callActions[k].path = f.to; if (f.method) callActions[k].method = f.method; if (f.fallbackMethod !== undefined) callActions[k].fallbackMethod = f.fallbackMethod; if (f.body !== undefined) callActions[k].body = f.body; changed = true; } }
  for (const k of Object.keys(CC_SUGGESTED)) if (!callActions[k]) { callActions[k] = CC_SUGGESTED[k]; changed = true; }
  for (const k of ['warm_number', 'conference_number', 'complete', 'voicemail']) if (callActions[k]) { delete callActions[k]; changed = true; }
  if (callActions.transfer_number && /\/transfer\/\{number\}$/.test(callActions.transfer_number.path)) { callActions.transfer_number = CC_SUGGESTED.transfer_number; changed = true; }
  if (changed) await chrome.storage.local.set({ callActions });
})();
// Guessed from the confirmed GET /users/api/workitems base. Untested; a wrong
// path answers 404/405 and nothing happens. Edit paths/bodies freely.
const CC_SUGGESTED = {
  // confirmed on the tenant (HAR) or documented at api.thrio.com → Workitem
  hold:       { method: 'POST', path: '/users/api/calls/{callId}/hold', body: '{}' },
  resume:     { method: 'POST', path: '/users/api/calls/{callId}/bridge', body: '{}' },
  mute:       { method: 'GET', path: '/users/api/calls/muteme', body: '', fallbackMethod: false },
  unmute:     { method: 'DELETE', path: '/users/api/calls/muteme', body: '', fallbackMethod: false },
  hangup:     { method: 'POST', path: '/users/api/calls/{callId}/hangup', body: '{}' },
  dtmf:       { method: 'POST', path: '/users/api/calls/{callId}/dtmf/{digits}', body: '{}', fallbackMethod: false },
  record:     { method: 'POST', path: '/users/api/calls/{callId}/record', body: '{}', fallbackMethod: false },
  record_stop:{ method: 'DELETE', path: '/users/api/calls/{callId}/record', body: '', fallbackMethod: false },
  // body as the NCC desktop sends it (HAR): the disposition's id plus the summary text; dispositionId kept for the documented form
  disposition:{ method: 'POST', path: '/users/api/workitems/{workitem}/disposition', body: '{"dispositionId":"{disposition}","id":"{disposition}","mediaType":"{kind}","summary":{summaryJson}}', fallbackMethod: false },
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
  // my status + supervisor (mirrors background DEFAULT_ACTIONS)
  set_status:     { method: 'POST', path: '/users/api/status', body: '{statusJson}', fallbackMethod: false },
  set_status_alt: { method: 'POST', path: '/users/api/status', body: '{"statusId":"{status}","status":{statusCode}}', fallbackMethod: false },
  set_status_alt2:{ method: 'POST', path: '/users/api/status', body: '{"_id":"{status}","name":"{statusName}"}', fallbackMethod: false },
  sup_listen: { method: 'POST', path: '/users/api/supervisor/users/{target}/listen', body: '{}', fallbackMethod: false },
  sup_coach:  { method: 'POST', path: '/users/api/supervisor/users/{target}/coach', body: '{}', fallbackMethod: false },
  sup_join:   { method: 'POST', path: '/users/api/supervisor/users/{target}/join', body: '{}', fallbackMethod: false },
  sup_record: { method: 'POST', path: '/users/api/supervisor/users/{target}/record', body: '{}', fallbackMethod: false },
  sup_stop:   { method: 'DELETE', path: '/users/api/supervisor', body: '{}', fallbackMethod: false },
};
const CC_TEMPLATE = Object.fromEntries(Object.keys(CC_SUGGESTED).map((k) => [k, { method: 'POST', path: '', body: '' }]));
async function loadCc() {
  const { callActions } = await getLocal('callActions');
  $('#ccMap').value = JSON.stringify(callActions && Object.keys(callActions).length ? Object.assign({}, CC_TEMPLATE, callActions) : CC_SUGGESTED, null, 1);
}
$('#ccCopyLog').addEventListener('click', () => navigator.clipboard.writeText(ccLog.join('\n')).then(() => showToast('Log copied')));
$('#ccCopyFail').addEventListener('click', () => navigator.clipboard.writeText(ccLog.filter((l) => l.includes('✗')).join('\n') || '(no failures)').then(() => showToast('Failures copied')));
$('#ccClearLog').addEventListener('click', () => { ccLog.length = 0; chrome.storage.session.set({ ccLog: [] }); $('#ccLog').textContent = ''; $('#ccLog').hidden = true; });
$('#ccSuggest').addEventListener('click', () => { $('#ccMap').value = JSON.stringify(CC_SUGGESTED, null, 1); showToast('Suggested map loaded — review, then Save actions'); });
$('#ccSave').addEventListener('click', async () => {
  let m; try { m = JSON.parse($('#ccMap').value); } catch { showToast('Action map is not valid JSON'); return; }
  await setLocal({ callActions: m }); showToast('Call actions saved');
});
$('#ccMySession').addEventListener('click', async () => {
  const r = await chrome.runtime.sendMessage({ type: 'me-session', account: current });
  const out = $('#ccOut'); out.hidden = false; out.textContent = r ? JSON.stringify(r, null, 1) : 'No session row for your login yet.';
});

// ---------- updates ----------
function renderUpdate(info) {
  $('#upCurrent').textContent = 'Version ' + chrome.runtime.getManifest().version + '.';
  if (!info) { $('#upStatus').textContent = ''; $('#upBanner').hidden = true; return; }
  $('#upStatus').textContent = info.error ? (info.error === 'No update source set' ? 'No update source set.' : 'Check failed: ' + info.error) : (info.available ? '' : `Up to date (checked ${new Date(info.checked).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}).`);
  $('#upBanner').hidden = !info.available;
  if (info.available) {
    $('#upTitle').textContent = `XTelvoro ${info.latest} is available`; $('#upNotes').textContent = info.notes || ''; $('#upDownload').disabled = !info.zip;
    installDir().then((dir) => { $('#upInstall').textContent = dir ? 'Install now' : 'Install now (choose folder)'; $('#upHow').textContent = dir ? `Install now writes ${info.latest} into ${dir.name} and reloads XTelvoro.` : 'Install now asks for the folder XTelvoro is loaded from (Load unpacked), writes the update into it and reloads. Or Download zip and drag it onto the extensions page.'; });
  }
}
// Where releases are published (releases/latest.json in the XTelvoro repo). Used
// as the suggested source; "Update now" asks for the host the first time.
const DEFAULT_UPDATE_URL = 'https://raw.githubusercontent.com/ilandau-demo/xtelvoro/main/releases/latest.json';
async function loadUpdateUI() {
  const { updateUrl = '', updateInfo } = await getLocal(['updateUrl', 'updateInfo']);
  $('#updateUrl').value = updateUrl || DEFAULT_UPDATE_URL; renderUpdate(updateInfo); renderInstallDir();
}
// "Update now": saves the source (asking for its host the first time), checks it,
// and downloads the zip straight away when a newer version is published.
async function saveUpdateSource() {
  const url = $('#updateUrl').value.trim();
  if (url) {
    let ok = false, origin;
    try { origin = new URL(url).origin + '/*'; } catch (e) { showToast('Not a valid URL'); return false; }
    // a raw GitHub source is also read through api.github.com (the raw CDN caches for 5 min): ask for both at once
    const origins = [origin]; try { if (new URL(url).host === 'raw.githubusercontent.com') origins.push('https://api.github.com/*'); } catch {}
    ok = await chrome.permissions.contains({ origins }).catch(() => false);
    if (!ok) { try { ok = await chrome.permissions.request({ origins }); } catch (e) { ok = false; } }
    if (!ok) { showToast('Permission to the update host was declined'); return false; }
  }
  const { updateUrl: prev = '' } = await getLocal('updateUrl');
  if (prev !== url) { await setLocal({ updateUrl: url }); showToast(url ? 'Update source saved' : 'Update source cleared'); }
  return !!url;
}
// ---- in-place updates: XTelvoro rewrites the folder Chrome loads it from ----
// The folder handle (File System Access API) lives in IndexedDB; the click on
// "Update now" is the user gesture that re-grants write permission when needed.
async function renderInstallDir() {
  const dir = await installDir(); const el = $('#upFolderState');
  $('#upFolderForget').hidden = !dir;
  if (!dir) { el.textContent = 'not set — Update now downloads a zip; choose the folder XTelvoro is loaded from for one-click updates'; el.className = 'muted'; return; }
  const perm = await dir.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
  const mf = perm === 'granted' ? await readManifestIn(dir) : null;
  el.textContent = `${dir.name}${mf ? ` · XTelvoro ${mf.version} on disk` : perm !== 'granted' ? ' · access is re-confirmed on Update now' : ' · no manifest.json yet'}`; el.className = '';
}
// Chrome does not expose the folder picker (File System Access API) inside the
// side panel, only in a normal tab: install.html does the picking and the
// writing there. In a tab (tests) the panel can do it itself.
const fsHere = () => typeof window.showDirectoryPicker === 'function';
function openInstallPage(install) { chrome.tabs.create({ url: chrome.runtime.getURL('install.html' + (install ? '?install=1' : '')) }).catch(() => window.open(chrome.runtime.getURL('install.html'))); }
// asks for the folder Chrome loads XTelvoro from (must be called from a click); returns the handle or null
async function pickInstallDir() {
  if (!fsHere()) { openInstallPage(false); return null; }
  let dir;
  try { dir = await window.showDirectoryPicker({ id: 'xtelvoro-install', mode: 'readwrite' }); } catch (e) { if (e && e.name !== 'AbortError') showToast('Folder picker: ' + e.message); return null; }
  const chk = await checkInstallDir(dir);
  if (!chk.ok) { showToast(chk.error); return null; }
  await idbSet('extDir', dir); await renderInstallDir();
  showToast(chk.manifest ? `Install folder set (${chk.manifest.version} on disk)` : 'Install folder set (empty) — load it unpacked on the extensions page');
  return dir;
}
$('#upFolder').addEventListener('click', () => pickInstallDir());
$('#upPage').addEventListener('click', () => openInstallPage(false));
$('#upFolderForget').addEventListener('click', async () => { await idbSet('extDir', undefined); renderInstallDir(); });
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.installDirName && $('#sdlg').open) renderInstallDir(); });
// zip reader: central directory + DecompressionStream('deflate-raw'); enough for the release zips
async function installInPlace(dir, info) {
  const st = $('#upStatus');
  try {
    const mf = await installRelease(dir, info, (t) => { st.textContent = t; });
    st.textContent = `Installed ${mf.version} in ${dir.name} — reloading XTelvoro…`;
    logAction(`Update to ${mf.version}`, { ok: true, status: 200 });
    showToast(`XTelvoro ${mf.version} installed — reloading`);
    setTimeout(() => chrome.runtime.reload(), 1200);
    return true;
  } catch (e) {
    st.textContent = 'Install failed: ' + (e.message || e);
    logAction(`Update to ${info.latest}`, { ok: false, error: String(e.message || e) });
    showToast('Install failed: ' + (e.message || e) + ' — use Download zip instead');
    return false;
  }
}
$('#upNow').addEventListener('click', async () => {
  // the click is the gesture for both permissions; ask for the folder first (it may prompt)
  const dir = await installDir();
  if (dir && !fsHere()) {                      // side panel: no file-system access here → the install page does it
    if (!await saveUpdateSource()) return;
    $('#upStatus').textContent = 'Checking…';
    const info = await chrome.runtime.sendMessage({ type: 'check-update' }).catch((e) => ({ error: String(e) }));
    renderUpdate(info);
    if (!info || info.error) { showToast('Check failed: ' + (info && info.error)); return; }
    if (!info.available) { showToast('Up to date'); return; }
    openInstallPage(true); return;
  }
  let canWrite = false;
  if (dir) { try { canWrite = (await dir.requestPermission({ mode: 'readwrite' })) === 'granted'; } catch { canWrite = false; } }
  if (!await saveUpdateSource()) { renderUpdate(await chrome.runtime.sendMessage({ type: 'check-update' })); return; }
  $('#upStatus').textContent = 'Checking…'; $('#upNow').disabled = true;
  try {
    const info = await chrome.runtime.sendMessage({ type: 'check-update' }).catch((e) => ({ error: String(e) }));
    renderUpdate(info);
    if (!info || info.error) { showToast('Check failed: ' + (info && info.error)); return; }
    if (!info.available) { showToast('Up to date'); return; }
    if (dir && canWrite && info.zip) { await installInPlace(dir, info); return; }
    if (dir && !canWrite) showToast('No write access to the install folder — downloading the zip instead');
    else if (!dir) showToast(`${info.latest} downloads as a zip — use Install now (banner) to set the install folder for one-click updates`);
    const r = await chrome.runtime.sendMessage({ type: 'download-update' }).catch((e) => ({ ok: false, error: String(e) }));
    showToast(r && r.ok ? 'Downloaded — drop the zip onto the extensions page' : 'Download failed: ' + (r && r.error));
  } finally { $('#upNow').disabled = false; }
});
$('#upInstall').addEventListener('click', async () => {
  if (!fsHere()) { openInstallPage(true); return; }                   // side panel → the install page picks the folder and installs
  let dir = await installDir(); const { updateInfo } = await getLocal('updateInfo');
  if (!dir) { dir = await pickInstallDir(); if (!dir) return; }        // first time: pick the folder, then install
  let ok = false; try { ok = (await dir.requestPermission({ mode: 'readwrite' })) === 'granted'; } catch {}
  if (!ok) { showToast('No write access to the install folder'); return; }
  if (updateInfo && updateInfo.available && updateInfo.zip) { $('#upInstall').disabled = true; await installInPlace(dir, updateInfo); $('#upInstall').disabled = false; }
});
$('#upCheck').addEventListener('click', async () => {
  if (!await saveUpdateSource()) { renderUpdate(await chrome.runtime.sendMessage({ type: 'check-update' })); return; }
  $('#upStatus').textContent = 'Checking…'; const r = await chrome.runtime.sendMessage({ type: 'check-update' }); renderUpdate(r);
});
$('#upDownload').addEventListener('click', async () => {
  $('#upDownload').disabled = true; $('#upDownload').textContent = 'Downloading…';
  const r = await chrome.runtime.sendMessage({ type: 'download-update' });
  $('#upDownload').disabled = false; $('#upDownload').textContent = 'Download update';
  showToast(r && r.ok ? 'Downloaded — drop the zip onto the extensions page' : 'Download failed: ' + (r && r.error));
});

// ---------- settings ----------
$('#gear').addEventListener('click', async () => {
  const d = $('#sdlg');
  $('#sdInfo').textContent = snap ? `${accounts.length > 1 ? acctLabel(current) + ' · ' : ''}Tenant: ${snap.location || '?'} · ${snap.users.length} people · ${snap.transport}` : '';
  $('#pollQuick').value = String((acctOf(current) || {}).pollSec || 3);
  chrome.runtime.sendMessage({ type: 'get-health', all: true }).then((h) => { $('#sdHealth').textContent = JSON.stringify(h, null, 1); });
  renderAccounts(); renderGroupAdmin();
  loadCc(); loadUpdateUI(); loadVoiceUI();
  d.showModal();
});
$('#voiceNotify').addEventListener('change', (e) => setLocal({ voiceNotify: e.target.checked }));
$('#testNotify').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'test-notify' }));

// ---------- accounts (Settings) ----------
function renderAccounts() {
  const el = $('#sdAccounts'); el.innerHTML = '';
  if (!accounts.length) { el.innerHTML = '<div class="muted">No accounts yet.</div>'; }
  for (const a of accounts) {
    const s = teams[a.id]; const st = acctState(a.id);
    const row = document.createElement('div'); row.className = 'acct';
    row.innerHTML = `<span class="st ${st === 'live' ? 'live' : (st === 'off' || st === 'starting' ? '' : 'bad')}" title="${esc(st)}"></span>
      <span class="nm"><div>${esc(a.label || a.username)}${a.id === current ? ' <span class="you">current</span>' : ''}</div><div class="small muted">${esc(a.username)} · ${esc(String(a.authHost || '').replace(/^https?:\/\//, ''))} · ${esc(st)}${s && s.me && s.me.on_call ? ' · 📞 on a call' : ''}</div></span>
      <label title="Enabled"><input type="checkbox" data-a="en" ${a.enabled !== false ? 'checked' : ''}></label>
      ${a.id !== current ? '<button type="button" data-a="use">Use</button>' : ''}<button type="button" data-a="edit">Edit</button><button type="button" data-a="del" class="danger" title="Remove">✕</button>`;
    row.querySelector('[data-a=en]').addEventListener('change', async (e) => { a.enabled = e.target.checked; await setLocal({ accounts }); renderAccounts(); showToast(`${acctLabel(a.id)} ${a.enabled ? 'enabled' : 'disabled'}`); });
    const use = row.querySelector('[data-a=use]'); if (use) use.addEventListener('click', async () => { await setLocal({ currentAccount: a.id }); setCurrent(a.id); renderAccounts(); render(true); loadRefs(); });
    row.querySelector('[data-a=edit]').addEventListener('click', () => { $('#sdlg').close(); showSetup(a); });
    row.querySelector('[data-a=del]').addEventListener('click', async () => {
      if (!confirm(`Remove account "${acctLabel(a.id)}"?`)) return;
      accounts = accounts.filter((x) => x.id !== a.id); delete teams[a.id];
      const cur = current === a.id ? (accounts[0] ? accounts[0].id : null) : current;
      await setLocal({ accounts, currentAccount: cur });
      setCurrent(cur); renderAccounts();
      if (!accounts.length) { $('#sdlg').close(); showSetup(null); } else render(true);
    });
    el.appendChild(row);
  }
  $('#addAccount').disabled = accounts.length >= MAX_ACCOUNTS;
  $('#addAccount').title = accounts.length >= MAX_ACCOUNTS ? `Up to ${MAX_ACCOUNTS} accounts` : '';
}
$('#addAccount').addEventListener('click', () => { if (accounts.length >= MAX_ACCOUNTS) { showToast(`Up to ${MAX_ACCOUNTS} accounts`); return; } $('#sdlg').close(); showSetup(null); });

// ---------- live updates ----------
chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area === 'session' && ch.teams) { teams = ch.teams.newValue || {}; snap = teams[current] || null; render(); }
  if (area === 'local' && (ch.accounts || ch.currentAccount)) {
    await loadAccounts();
    if (!accounts.length) { showSetup(null); return; }
    if (!$('#team').hidden) { renderAcctBar(); render(true); }
    if ($('#sdlg').open) renderAccounts();
  }
  if (area === 'local' && ch.teamWatch) { watch = ch.teamWatch.newValue || {}; render(true); }
  if (area === 'local' && ch.teamGroups) { groups = ch.teamGroups.newValue || {}; buildChips(); render(true); }
});
chrome.storage.session.get('teams').then((r) => { if (r.teams && !snap) { teams = r.teams; snap = teams[current] || null; render(); } });

function showToast(text) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = text; $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

init();


// ====================================================================
// PHONE TAB — dialer, DTMF, call a teammate, contacts
// ====================================================================
function normNumber(v) {
  let s = String(v || '').trim().replace(/[^\d+*#]/g, '');
  if (/^\d{10}$/.test(s)) s = '+1' + s;
  else if (/^1\d{10}$/.test(s)) s = '+' + s;
  return s;
}
function selectedEngagement() {
  const wis = allEngagements();
  return wis.find((x) => x.id === selectedWi) || wis[0] || null;
}
function tonesMode() { const w = selectedEngagement(); return !!(w && w.type === 'voice' && !w.on_hold); }
function syncDialHint() {
  const t = tonesMode();
  document.body.classList.toggle('tones', t);
  $('#dialHint').textContent = t ? `Keypad sends tones to the call with ${selectedEngagement().contact || selectedEngagement().number || 'the caller'}. Type a number above to dial a new call instead.` : 'Keypad types a number. While a voice engagement is selected, the keypad sends touch tones to it.';
}
let toneBuf = '', toneTimer = null;
for (const b of document.querySelectorAll('.pad button')) b.addEventListener('click', () => {
  const d = b.dataset.d;
  if (tonesMode() && !$('#dialNum').value) {
    toneBuf += d; clearTimeout(toneTimer);
    toneTimer = setTimeout(flushTones, 350);
    return;
  }
  $('#dialNum').value += d; $('#dialNum').focus(); $('#dialNum').dispatchEvent(new Event('input'));
});
async function flushTones() {
  const w = selectedEngagement(); const digits = toneBuf; toneBuf = '';
  if (!w || !digits) return;
  await runAction('dtmf', { callId: w.call_id || w.id, workitem: w.id, digits, deviceId: w.device_id || '' }, `Tones ${digits}`, w.account);
}
$('#dialDel').addEventListener('click', () => { const i = $('#dialNum'); i.value = i.value.slice(0, -1); i.focus(); });
$('#dialNum').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!/\d{3,}/.test($('#dialNum').value) && firstHit('dial')) { firstHit('dial').click(); return; } dialNow(); } });
$('#dialNum').addEventListener('input', syncDialHint);

// ---- type-ahead: teammates (name / extension / number) and CRM contacts under the dialer and the Text "To" field ----
const hitState = { dial: { seq: 0 }, sms: { seq: 0 } };
const firstHit = (which) => document.querySelector(`#${which}Hits .contact [data-a="primary"]`);
const looksLikeNumber = (q) => /^[+\d][\d\s().-]*$/.test(q);
function teammateHits(q, mode) {
  if (!snap) return [];
  const ql = q.toLowerCase(), qd = q.replace(/\D/g, '');
  const out = [];
  for (const u of snap.users) {
    if (isMe(u)) continue;
    const ext = String(u.extension || ''), ph = String(u.phone || '');
    const byName = !looksLikeNumber(q) && (u.name.toLowerCase().includes(ql) || (u.username || '').toLowerCase().includes(ql));
    const byExt = qd.length >= 2 && ext.replace(/\D/g, '').startsWith(qd);
    const byPhone = qd.length >= 4 && ph.replace(/\D/g, '').includes(qd);
    if (!(byName || byExt || byPhone)) continue;
    const num = ph && ph.replace(/\D/g, '').length >= 7 ? ph : '';
    if (mode === 'text' && !num) continue;          // an extension cannot be texted
    out.push({ kind: 'user', u, name: u.name, sub: [ext ? 'ext ' + ext : '', num, u.department].filter(Boolean).join(' · '), number: num });
    if (out.length >= 6) break;
  }
  return out;
}
async function contactHits(q, which) {
  if (q.length < 3) return [];
  const list = await chrome.runtime.sendMessage({ type: 'contacts', account: current, q: looksLikeNumber(q) ? q.replace(/\D/g, '') : q }).catch(() => []);
  return (list || []).slice(0, 6).map((c) => ({ kind: 'contact', c, name: c.name, sub: [c.phones[0], c.company, c.email].filter(Boolean).join(' · '), number: c.phones[0] || '' }));
}
let hitTimer = null;
function attachHits(input, which, mode) {
  const box = $(`#${which}Hits`);
  const run = async () => {
    const q = input.value.trim(); const seq = ++hitState[which].seq;
    if (q.length < 2) { box.hidden = true; box.innerHTML = ''; return; }
    const people = teammateHits(q, mode);
    render(people, null);
    const contacts = await contactHits(q, which);
    if (seq !== hitState[which].seq) return;        // superseded by newer typing
    render(people, contacts.filter((h) => mode !== 'text' || h.number));
  };
  const render = (people, contacts) => {
    box.innerHTML = '';
    const rows = [...people, ...(contacts || [])];
    if (!rows.length && contacts !== null) { box.hidden = true; return; }
    if (!rows.length) { box.hidden = false; box.innerHTML = '<div class="hits-head">Searching contacts…</div>'; return; }
    for (const h of rows) {
      const d = document.createElement('div'); d.className = 'contact';
      const st = h.kind === 'user' ? `<span class="dot ${esc(h.u.status)}" title="${esc(h.u.status)}"></span>` : '<span class="ic">👤</span>';
      const primary = mode === 'text' ? '💬' : '📞';
      d.innerHTML = `${st}<span class="nm"><div>${esc(h.name)}</div><div>${esc(h.sub || (h.kind === 'user' ? 'teammate' : 'contact'))}</div></span><button type="button" data-a="primary" title="${mode === 'text' ? 'Text' : 'Call'}">${primary}</button>${mode !== 'text' && h.number ? `<button type="button" data-a="text" title="Text">💬</button>` : ''}`;
      const number = h.number;
      const pick = () => { input.value = number || (h.kind === 'user' ? (h.u.extension || '') : ''); box.hidden = true; if (which === 'dial') syncDialHint(); };
      d.querySelector('.nm > div:first-child').addEventListener('click', pick);
      d.querySelector('[data-a="primary"]').addEventListener('click', () => {
        box.hidden = true;
        if (mode === 'text') { $('#smsTo').value = normNumber(number); textBack = { number: normNumber(number), account: current, name: h.name, contactId: h.kind === 'contact' ? h.c.id : null }; $('#smsBody').focus(); return; }
        if (h.kind === 'user') { input.value = ''; callUser(h.u); }
        else { input.value = ''; dialNow({ number, account: current, name: h.name, contactId: h.c.id }); }
      });
      const t = d.querySelector('[data-a="text"]'); if (t) t.addEventListener('click', () => { box.hidden = true; $('#smsTo').value = normNumber(number); textBack = { number: normNumber(number), account: current, name: h.name, contactId: h.kind === 'contact' ? h.c.id : null }; showTab('text'); $('#smsBody').focus(); });
      box.appendChild(d);
    }
    box.hidden = false;
  };
  input.addEventListener('input', () => { clearTimeout(hitTimer); hitTimer = setTimeout(run, 180); });
  input.addEventListener('focus', () => { if (box.innerHTML && input.value.trim().length >= 2) box.hidden = false; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') box.hidden = true; });
}
attachHits($('#dialNum'), 'dial', 'call');
attachHits($('#smsTo'), 'sms', 'text');
$('#smsTo').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !/\d{3,}/.test($('#smsTo').value) && firstHit('sms')) { e.preventDefault(); firstHit('sms').click(); } });
$('#dialCall').addEventListener('click', dialNow);
$('#dialText').addEventListener('click', () => { $('#smsTo').value = normNumber($('#dialNum').value); showTab('text'); $('#smsBody').focus(); });
// dialNow() dials the keypad number on the chosen campaign; dialNow({number,
// campaign, account}) is a redial from Recent and reuses that call's campaign.
async function dialNow(opts) {
  opts = opts && opts.number ? opts : null;
  const raw = opts ? opts.number : $('#dialNum').value.trim();
  if (!raw) { const last = (recent.find((r) => r.kind === 'call') || {}).number; if (last) { $('#dialNum').value = last; } else { showToast('Enter a number'); } return; }
  const number = normNumber(raw);
  const account = (opts && opts.account && acctOf(opts.account)) ? opts.account : current;
  const me0 = teams[account] && teams[account].me;
  const campaign = (opts && opts.campaign) || ap().campaign || (me0 && me0.default_campaign) || '';
  if (!campaign) { showToast('Pick a campaign first (Phone tab)'); await loadRefs(true); return; }
  const r = await runAction('dial', { number, campaign, fromOption: prefs.fromOption || 1 }, `Call ${number}${opts && opts.campaign ? ' (same campaign)' : ''}`, account);
  if (r && r.ok) { addRecent({ kind: 'call', direction: 'outbound', number, name: (opts && opts.name) || '', contactId: (opts && opts.contactId) || null, campaign, account, workitem: r.json && (r.json.workitemId || r.json.id) }); if (!opts) $('#dialNum').value = ''; }
}
async function callUser(u) {
  if (!confirm(`Call ${u.name}? Thrio rings your line first, then theirs.`)) return;
  const r = await runAction('call_user', { target: u.id, targetName: u.name }, `Call ${u.name}`, current);
  if (r && r.ok) addRecent({ kind: 'call', direction: 'outbound', number: '', name: u.name, user: u.id });
}
function fillCampaigns() {
  fillSmsCampaigns();
  const sel = $('#campaignSel'); const cur = ap().campaign || (snap && snap.me && snap.me.default_campaign) || '';
  sel.innerHTML = '<option value="">Campaign…</option>' + (refs.campaigns || []).map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.type ? ' · ' + esc(c.type) : ''}</option>`).join('');
  if (cur && !(refs.campaigns || []).some((c) => c.id === cur)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(cur)}">(default) ${esc(cur)}</option>`);
  sel.value = cur;
  if (!ap().campaign && cur) { ap().campaign = cur; setLocal({ teamPrefs: prefs }); }
}
function fillSmsCampaigns() {
  const sel = $('#smsCampaignSel'); const cur = ap().smsCampaign || (snap && snap.me && (snap.me.inbox_campaign || snap.me.default_campaign)) || '';
  sel.innerHTML = '<option value="">Text campaign…</option>' + (refs.campaigns || []).map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.type ? ' · ' + esc(c.type) : ''}</option>`).join('');
  if (cur && !(refs.campaigns || []).some((c) => c.id === cur)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(cur)}">(personal inbox) ${esc(cur)}</option>`);
  sel.value = cur;
  if (!ap().smsCampaign && cur) { ap().smsCampaign = cur; setLocal({ teamPrefs: prefs }); }
}
$('#smsCampaignSel').addEventListener('change', async (e) => { ap().smsCampaign = e.target.value; await setLocal({ teamPrefs: prefs }); });
$('#smsFromSel').addEventListener('change', async (e) => { prefs.smsFromOption = Number(e.target.value); await setLocal({ teamPrefs: prefs }); });
$('#campaignSel').addEventListener('change', async (e) => { ap().campaign = e.target.value; await setLocal({ teamPrefs: prefs }); });
$('#fromSel').addEventListener('change', async (e) => { prefs.fromOption = Number(e.target.value); await setLocal({ teamPrefs: prefs }); });
async function searchContacts() {
  const q = $('#contactQ').value.trim(); const el = $('#contactList'); el.innerHTML = '<div class="muted small">Searching…</div>';
  const list = await chrome.runtime.sendMessage({ type: 'contacts', account: current, q }).catch(() => []);
  el.innerHTML = '';
  if (!list || !list.length) { el.innerHTML = '<div class="muted small">No contacts</div>'; return; }
  for (const c of list) {
    const d = document.createElement('div'); d.className = 'contact';
    d.innerHTML = `<span class="nm"><div>${esc(c.name)}</div><div>${esc([c.phones[0], c.email, c.company].filter(Boolean).join(' · '))}</div></span><button data-a="open" title="Open contact">👤</button>${c.phones[0] ? `<button data-a="call">📞</button><button data-a="text">💬</button>` : ''}`;
    const num = c.phones[0] || '';
    if (num) rememberContact(num, c, current);
    d.querySelector('[data-a=open]').addEventListener('click', () => openContact(c.id, current));
    d.querySelector('[data-a=call]') && d.querySelector('[data-a=call]').addEventListener('click', () => { dialNow({ number: num, account: current, name: c.name, contactId: c.id }); });
    d.querySelector('[data-a=text]') && d.querySelector('[data-a=text]').addEventListener('click', () => { $('#smsTo').value = normNumber(num); textBack = { number: normNumber(num), account: current, name: c.name, contactId: c.id }; showTab('text'); });
    el.appendChild(d);
  }
}
$('#contactGo').addEventListener('click', searchContacts);
// "＋ Add" on the Phone tab: a new CRM contact, prefilled from the dialer / search box
$('#contactAdd').addEventListener('click', () => {
  const q = $('#contactQ').value.trim(); const dialed = $('#dialNum').value.trim();
  const phone = /^[+\d][\d\s().-]{5,}$/.test(dialed) ? dialed : (/^[+\d][\d\s().-]{5,}$/.test(q) ? q : '');
  addContactDialog({ phone, account: current, name: phone ? '' : q, email: /@/.test(q) ? q : '' });
});

$('#contactQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchContacts(); } });

// ====================================================================
// SAY — text-to-speech into the call (via the NCC desktop tab's microphone)
// ====================================================================
const DEFAULT_SAY = [
  "Thanks for calling, how can I help you today?",
  "Can I put you on a brief hold while I check on that?",
  "Thanks for holding. I have that information for you now.",
  "Is there anything else I can help you with?",
  "Thank you for your time today. Goodbye.",
];
let sayPresets = DEFAULT_SAY.slice();
async function loadSayPresets() { const { sayPresets: p } = await getLocal('sayPresets'); if (Array.isArray(p)) sayPresets = p; renderSayPresets(); }
function renderSayPresets() {
  const el = $('#sayPresets'); el.innerHTML = '';
  for (const p of sayPresets) { const b = document.createElement('button'); b.type = 'button'; b.textContent = p; b.title = p; b.addEventListener('click', () => { $('#sayText').value = fillPreset(p); speakNow(); }); el.appendChild(b); }
  if (!sayPresets.length) el.innerHTML = '<span class="muted small">No phrases — tap Edit.</span>';
}
$('#sayEdit').addEventListener('click', () => {
  const d = $('#prdlg'); d.querySelector('h2').textContent = 'Phrases to say'; $('#prText').value = sayPresets.join('\n'); d.returnValue = ''; d.showModal();
  d.onclose = async () => { d.querySelector('h2').textContent = 'Quick texts'; if (d.returnValue !== 'save') return; sayPresets = $('#prText').value.split('\n').map((x) => x.trim()).filter(Boolean); await setLocal({ sayPresets }); renderSayPresets(); };
});
async function speakNow() {
  const text = $('#sayText').value.trim(); if (!text) { showToast('Type something to say'); return; }
  $('#sayState').textContent = 'synthesising…'; $('#sayState').className = 'small muted';
  const account = (selectedEngagement() || {}).account || current;
  const r = await chrome.runtime.sendMessage({ type: 'voice-say', text, account }).catch((e) => ({ ok: false, error: String(e) }));
  if (!r || !r.ok) { $('#sayState').textContent = r && r.error ? r.error : 'failed'; showToast('Speak failed: ' + (r && r.error)); return; }
  $('#sayState').textContent = r.hooked ? `speaking into the call (${r.app || 'desktop'} tab)` : `speaking — mic not hooked yet in the ${r.app || 'desktop'} tab (reload it, then answer/place a call)`; $('#sayState').className = 'small ' + (r.hooked ? 'on' : 'muted');
  addTranscript('said', text);
}
$('#sayGo').addEventListener('click', speakNow);
$('#sayText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); speakNow(); } });
$('#sayStop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'voice-stop', account: (selectedEngagement() || {}).account || current }));
$('#sayTest').addEventListener('click', async () => {
  const text = $('#sayText').value.trim() || 'This is a test of the XTelvoro voice.';
  $('#sayState').textContent = 'synthesising…';
  const r = await chrome.runtime.sendMessage({ type: 'voice-test', text }).catch((e) => ({ ok: false, error: String(e) }));
  if (!r || !r.ok) { $('#sayState').textContent = r && r.error; showToast('Voice test failed: ' + (r && r.error)); return; }
  const a = new Audio(`data:${r.mime || 'audio/mpeg'};base64,` + r.b64); a.play(); $('#sayState').textContent = `playing here (${Math.round(r.bytes / 1024)} KB, ${r.provider}${r.voiceId ? ' ' + r.voiceId : ''}${r.ms ? ', ' + (r.ms / 1000).toFixed(1) + ' s' : ''})`;
});
function addTranscript(kind, text) { /* kept for a later transcript view */ }
async function refreshVoiceHook() {
  const st = await chrome.runtime.sendMessage({ type: 'voice-state', account: current }).catch(() => null);
  const el = $('#voiceHook'); if (!el) return;
  if (!st) { el.textContent = 'Desktop tab: not detected.'; return; }
  const app = st.app || 'desktop', open = st.open || '';
  const others = (st.tabs || []).filter((t) => !st.tab || t.id !== st.tab.id).map((t) => `${t.app}${t.hooked ? ' (hooked)' : ''}`);
  el.textContent = (st.tab
    ? `${app} desktop tab (${open}): detected${st.tab.hooked ? `, microphone hooked (${st.tab.hooked}${st.tab.via ? ' via ' + st.tab.via : ''})` : ', microphone not hooked yet — it hooks when the desktop next opens the mic (place or answer a call)'}.`
    : `${app} desktop tab (${open}): not detected — open ${open} in this browser and reload it once.`)
    + (others.length ? ` Other desktop tabs seen: ${others.join(', ')}.` : '');
}
chrome.runtime.onMessage.addListener((m) => {
  if (m && m.type === 'voice-event') {
    const e = m.event;
    if (e.type === 'xt-voice-started') { $('#sayState').textContent = (e.hooked ? 'speaking into the call' : 'speaking — mic not hooked') + ` · ${Math.round(e.seconds)} s`; $('#sayState').className = 'small ' + (e.hooked ? 'on' : 'muted'); }
    if (e.type === 'xt-voice-done') { $('#sayState').textContent = e.error ? 'error: ' + e.error : 'done'; $('#sayState').className = 'small muted'; }
  }
});

// ---- voice settings ----
const PIPER_DEFAULT = 'en_US-lessac-medium';
const PIPER_ORIGIN = 'https://huggingface.co/*';
let piperVoiceWanted = PIPER_DEFAULT, piperPoll = null;
async function loadVoiceUI() {
  const { voice = {} } = await getLocal('voice');
  $('#vProvider').value = voice.provider || 'piper';
  piperVoiceWanted = voice.piperVoice || PIPER_DEFAULT;
  $('#vBase').value = voice.openaiBase || ''; $('#vKey').value = voice.openaiKey || ''; $('#vModel').value = voice.openaiModel || ''; $('#vVoice').value = voice.openaiVoice || '';
  $('#vEKey').value = voice.elevenKey || ''; $('#vEVoice').value = voice.elevenVoice || ''; $('#vEModel').value = voice.elevenModel || '';
  $('#vMode').value = voice.mode || 'duck'; $('#vMonitor').checked = !!voice.monitor;
  syncProviderFields(); refreshVoiceHook();
}
function syncProviderFields() {
  const p = $('#vProvider').value;
  $('#vPiper').hidden = p !== 'piper'; $('#vOpenai').hidden = p !== 'openai'; $('#vEleven').hidden = p !== 'elevenlabs';
  if (p === 'piper') loadPiperVoices(false);
}
$('#vProvider').addEventListener('change', syncProviderFields);
$('#vSave').addEventListener('click', async () => {
  const voice = { provider: $('#vProvider').value, piperVoice: $('#vPiperVoice').value || piperVoiceWanted || PIPER_DEFAULT, openaiBase: $('#vBase').value.trim(), openaiKey: $('#vKey').value.trim(), openaiModel: $('#vModel').value.trim(), openaiVoice: $('#vVoice').value.trim(), elevenKey: $('#vEKey').value.trim(), elevenVoice: $('#vEVoice').value.trim(), elevenModel: $('#vEModel').value.trim(), mode: $('#vMode').value, monitor: $('#vMonitor').checked };
  const origin = voice.provider === 'piper' ? PIPER_ORIGIN : voice.provider === 'elevenlabs' ? 'https://api.elevenlabs.io/*' : (() => { try { return new URL(voice.openaiBase || 'https://api.openai.com/v1').origin + '/*'; } catch { return null; } })();
  if (!origin) { showToast('API base is not a valid URL'); return; }
  const ok = await chrome.permissions.request({ origins: [origin] }).catch(() => false);
  if (!ok) { showToast(voice.provider === 'piper' ? 'Permission to huggingface.co (voice downloads) was declined' : 'Permission to the voice provider was declined'); return; }
  await setLocal({ voice }); showToast('Voice saved');
});
// ---- Piper (free, local) voices ----
const fmtMB = (b) => b ? (b / 1048576).toFixed(0) + ' MB' : '';
async function loadPiperVoices(refresh) {
  const sel = $('#vPiperVoice'); const st = $('#vPiperState');
  st.textContent = 'loading voice list…';
  const r = await chrome.runtime.sendMessage({ type: 'piper-voices', refresh: !!refresh }).catch((e) => ({ error: String(e), installed: [], all: [] }));
  const installed = new Set(r.installed || []);
  const all = (r.all || []).slice().sort((a, b) => (installed.has(b.id) - installed.has(a.id)) || String(a.language || '').localeCompare(String(b.language || '')) || a.id.localeCompare(b.id));
  if (!all.length && !installed.size) all.push({ id: PIPER_DEFAULT, name: 'lessac', language: 'English (US)', quality: 'medium' });
  for (const id of installed) if (!all.some((v) => v.id === id)) all.unshift({ id, name: id, installed: true });
  sel.innerHTML = '';
  for (const v of all) { const o = document.createElement('option'); o.value = v.id; o.textContent = `${installed.has(v.id) ? '✓ ' : ''}${v.id}${v.language ? ' · ' + v.language : ''}${v.quality ? ' · ' + v.quality : ''}${v.size ? ' · ' + fmtMB(v.size) : ''}`; sel.appendChild(o); }
  sel.value = all.some((v) => v.id === piperVoiceWanted) ? piperVoiceWanted : (all[0] ? all[0].id : '');
  st.textContent = r.error ? `voice list: ${r.error} (tap ↻ after granting huggingface.co)` : `${installed.size} installed`;
  syncPiperButtons(installed);
}
function syncPiperButtons(installed) {
  const id = $('#vPiperVoice').value; const has = installed && installed.has(id);
  $('#vPiperGet').textContent = has ? 'Installed' : 'Download voice'; $('#vPiperGet').disabled = !!has; $('#vPiperDel').disabled = !has;
}
$('#vPiperVoice').addEventListener('change', () => { piperVoiceWanted = $('#vPiperVoice').value; chrome.runtime.sendMessage({ type: 'piper-voices' }).then((r) => syncPiperButtons(new Set((r && r.installed) || []))).catch(() => {}); });
$('#vPiperRefresh').addEventListener('click', () => { const p = chrome.permissions.request({ origins: [PIPER_ORIGIN] }); p.then((ok) => { if (ok) loadPiperVoices(true); else showToast('Permission to huggingface.co was declined'); }).catch(() => loadPiperVoices(true)); });
$('#vPiperGet').addEventListener('click', () => {
  const p = chrome.permissions.request({ origins: [PIPER_ORIGIN] });          // first: user gesture
  const id = $('#vPiperVoice').value || PIPER_DEFAULT;
  p.then(async (ok) => {
    if (!ok) { showToast('Permission to huggingface.co was declined'); return; }
    $('#vPiperGet').disabled = true; $('#vPiperState').textContent = 'downloading…';
    clearInterval(piperPoll);
    piperPoll = setInterval(async () => { const s = await chrome.runtime.sendMessage({ type: 'piper-status' }).catch(() => null); if (s && s.total) $('#vPiperState').textContent = `downloading ${fmtMB(s.loaded)} / ${fmtMB(s.total)}`; }, 500);
    const r = await chrome.runtime.sendMessage({ type: 'piper-download', voiceId: id }).catch((e) => ({ ok: false, error: String(e) }));
    clearInterval(piperPoll);
    $('#vPiperGet').disabled = false;
    if (!r || !r.ok) { $('#vPiperState').textContent = 'download failed: ' + (r && r.error); showToast('Voice download failed: ' + (r && r.error)); return; }
    showToast(`Voice ${id} installed`); piperVoiceWanted = id; loadPiperVoices(false);
  }).catch((e) => showToast('Permission request failed: ' + e.message));
});
$('#vPiperDel').addEventListener('click', async () => {
  const id = $('#vPiperVoice').value; if (!id || !confirm(`Remove the downloaded voice ${id}?`)) return;
  const r = await chrome.runtime.sendMessage({ type: 'piper-remove', voiceId: id }).catch((e) => ({ ok: false, error: String(e) }));
  showToast(r && r.ok ? `Removed ${id}` : 'Remove failed: ' + (r && r.error)); loadPiperVoices(false);
});

// ====================================================================
// TEXT TAB — SMS compose with quick texts
// ====================================================================
const DEFAULT_PRESETS = [
  "Hi {name}, this is {me}. Is now a good time to talk?",
  "Thanks for your time today — let me know if you have any questions.",
  "I'm running a few minutes late, be with you shortly.",
  "You can reach me directly at {number}.",
  "Sorry I missed you. When's a good time to call back?",
];
let presets = DEFAULT_PRESETS.slice();
async function loadPresets() { const { smsPresets } = await getLocal('smsPresets'); if (Array.isArray(smsPresets)) presets = smsPresets; renderPresets(); }
function fillPreset(p) {
  const w = textEngagement();
  const name = (w && w.contact ? w.contact.split(' ')[0] : '') || '';
  return p.replace(/\{name\}/g, name).replace(/\{me\}/g, prefs.myName || (snap && snap.me && snap.me.name ? snap.me.name.split(' ')[0] : '')).replace(/\{number\}/g, (snap && snap.me && snap.me.inbox_number) || '');
}
function renderPresets() {
  const el = $('#presets'); el.innerHTML = '';
  for (const p of presets) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = p; b.title = p;
    b.addEventListener('click', () => { $('#smsBody').value = fillPreset(p); updateCount(); if ($('#presetSend').checked) sendSms(); else $('#smsBody').focus(); });
    el.appendChild(b);
  }
  if (!presets.length) el.innerHTML = '<span class="muted small">No quick texts — tap Edit.</span>';
}
$('#presetEdit').addEventListener('click', () => {
  const d = $('#prdlg'); $('#prText').value = presets.join('\n'); d.returnValue = ''; d.showModal();
  d.onclose = async () => { if (d.returnValue !== 'save') return; presets = $('#prText').value.split('\n').map((x) => x.trim()).filter(Boolean); await setLocal({ smsPresets: presets }); renderPresets(); };
});
$('#presetSend').addEventListener('change', async (e) => { prefs.presetSend = e.target.checked; await setLocal({ teamPrefs: prefs }); });
function updateCount() { const n = $('#smsBody').value.length; $('#smsCount').textContent = `${n} · ${Math.max(1, Math.ceil(n / 160))} segment${n > 160 ? 's' : ''}`; }
$('#smsBody').addEventListener('input', updateCount);
$('#smsBody').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendSms(); } });
$('#smsSend').addEventListener('click', sendSms);
function textEngagement() {
  const wis = allEngagements();
  return wis.find((x) => x.id === selectedWi && x.type !== 'voice') || wis.find((x) => ['sms', 'chat', 'whatsapp', 'social'].includes(x.type)) || null;
}
let lastThreadSig = '';
function renderText() {
  const w = textEngagement();
  if (w && !$('#smsTo').value) $('#smsTo').value = normNumber(w.number || '');
  const el = $('#thread');
  const sig = JSON.stringify(w ? [w.id, w.messages] : null);
  if (sig === lastThreadSig) return; lastThreadSig = sig;
  el.innerHTML = '';
  if (!w) { el.innerHTML = '<div class="muted small">No text engagement selected. Enter a number below to start a new conversation.</div>'; return; }
  el.insertAdjacentHTML('beforeend', `<div class="who">${w.icon || '💬'} ${esc((w.type || '').toUpperCase())} with ${esc(w.contact || w.number || 'unknown')}${w.number && w.contact ? ' · ' + esc(w.number) : ''}</div>`);
  if (!w.messages || !w.messages.length) el.insertAdjacentHTML('beforeend', '<div class="muted small">No messages on this workitem yet.</div>');
  for (const m of w.messages || []) {
    const d = document.createElement('div'); d.className = 'msg' + (m.mine ? ' mine' : '');
    d.textContent = m.text || ''; const ts = document.createElement('span'); ts.className = 'ts'; ts.textContent = [m.from, m.at ? new Date(m.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''].filter(Boolean).join(' · '); d.appendChild(ts);
    el.appendChild(d);
  }
  el.scrollTop = el.scrollHeight;
}
async function sendSms() {
  const to = normNumber($('#smsTo').value); const message = $('#smsBody').value.trim();
  if (!to) { showToast('Enter a number to text'); return; }
  if (!message) { showToast('Type a message'); return; }
  const w = textEngagement();
  // reply inside an SMS engagement → that workitem's campaign; text-back from Recent → that text's campaign; new text → the personal-inbox campaign
  const back = textBack && textBack.number === to ? textBack : null;
  const campaign = (w && w.campaign) || (back && back.campaign) || ap().smsCampaign || (snap && snap.me && (snap.me.inbox_campaign || snap.me.default_campaign)) || '';
  if (!campaign) { showToast('Pick a text campaign first'); await loadRefs(true); return; }
  const account = (w && w.account) || (back && back.account && acctOf(back.account) ? back.account : current);
  const r = await runAction('sms', { number: to, message, campaign, fromOption: prefs.smsFromOption || 1 }, `Text ${to}${back ? ' (same campaign)' : ''}`, account);
  if (r && r.ok) { addRecent({ kind: 'sms', direction: 'outbound', number: to, name: (w && w.contact) || (back && back.name) || '', contactId: (w && w.contact_id) || (back && back.contactId) || null, campaign, account, text: message }); $('#smsBody').value = ''; updateCount(); textBack = null; }
}
let textBack = null;   // { number, campaign, account, name, contactId } set by Recent's 💬

// ====================================================================
// RECENT TAB
// ====================================================================
let recent = [];
const seenWi = new Set();
async function loadRecent() { const { recent: r } = await getLocal('recent'); if (Array.isArray(r)) recent = r; await loadContactCache(); }
async function addRecent(e) {
  recent.unshift(Object.assign({ at: Date.now() }, e)); if (recent.length > 200) recent.length = 200;
  await setLocal({ recent }); if (tab === 'recent') renderRecent();
}
function trackRecentFromWorkitems(me0, account) {
  if (!me0 || !me0.workitems) return;
  for (const w of me0.workitems) {
    if (seenWi.has(w.id) || w.consult) continue;
    seenWi.add(w.id);
    if (recent.some((r) => r.workitem === w.id)) continue;
    addRecent({ kind: w.type === 'voice' ? 'call' : 'sms', direction: w.direction || 'inbound', number: w.number || '', name: w.contact || '', contactId: w.contact_id || null, campaign: w.campaign || null, workitem: w.id, channel: w.type, account: account || current });
  }
}
// ---- call summary: HTML from the desktop's editor, shown rendered and editable ----
const summaryEdits = new Map();     // workitem id -> edited HTML (sent with the disposition)
const summaryToasted = new Set();
const isHtml = (t) => /<\/?[a-z][\s\S]*>/i.test(String(t || ''));
function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  for (const el of doc.querySelectorAll('script,style,iframe,frame,object,embed,link,meta,form,input,button,textarea,select,template,base')) el.remove();
  for (const el of doc.body.querySelectorAll('*')) for (const a of [...el.attributes]) { const n = a.name.toLowerCase(); if (n.startsWith('on') || n === 'srcdoc' || ((n === 'href' || n === 'src' || n === 'xlink:href' || n === 'action') && /^\s*(javascript|data|vbscript):/i.test(a.value))) el.removeAttribute(a.name); }
  return doc.body.innerHTML;
}
const textToHtml = (t) => String(t || '').split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
function summaryHtml(text) { return isHtml(text) ? sanitizeHtml(text) : textToHtml(text); }
function summaryPreview(text) { const d = document.createElement('div'); d.innerHTML = summaryHtml(text); const t = d.textContent.replace(/\s+/g, ' ').trim(); return t.length > 180 ? t.slice(0, 177) + '…' : t; }
let smCurrent = null;    // { w, original }
function smMode(editing) {
  $('#smBar').hidden = !editing; $('#smEdit').hidden = editing; $('#smSave').hidden = !editing; $('#smCancel').hidden = !editing;
  $('#smView').contentEditable = editing ? 'true' : 'false';
  if (!editing) { $('#smSrc').hidden = true; $('#smView').hidden = false; }
}
function openSummary(w) {
  const d = $('#smdlg'); smCurrent = { w, original: w.summary && w.summary.text || '' };
  $('#smTitle').textContent = `Summary · ${wiLabel(w).who}`;
  $('#smView').innerHTML = summaryHtml(smCurrent.original);
  $('#smNote').textContent = `${w.summary && w.summary.edited ? 'Edited here — this version is sent with the disposition.' : 'As generated by the Contact Center' + (w.summary && w.summary.path ? ' (' + w.summary.path + ')' : '') + '. Edit to change what is sent with the disposition.'}`;
  smMode(false);
  if (!d.open) d.showModal();
}
$('#smEdit').addEventListener('click', () => { smMode(true); $('#smView').focus(); });
$('#smCancel').addEventListener('click', () => { $('#smView').innerHTML = summaryHtml(smCurrent ? smCurrent.original : ''); smMode(false); });
$('#smSave').addEventListener('click', () => {
  if (!smCurrent) return;
  if (!$('#smSrc').hidden) $('#smView').innerHTML = sanitizeHtml($('#smSrc').value);
  const html = sanitizeHtml($('#smView').innerHTML);
  summaryEdits.set(smCurrent.w.id, html);
  smCurrent.w.summary = Object.assign({}, smCurrent.w.summary || {}, { text: html, status: 'ready', edited: true }); smCurrent.original = html;
  $('#smNote').textContent = 'Edited here — this version is sent with the disposition.';
  smMode(false); lastWiSig = ''; renderCallPanel(); showToast('Summary saved');
});
$('#smSource').addEventListener('click', () => {
  const src = $('#smSrc'), view = $('#smView');
  if (src.hidden) { src.value = view.innerHTML; src.hidden = false; view.hidden = true; }
  else { view.innerHTML = sanitizeHtml(src.value); src.hidden = true; view.hidden = false; }
});
for (const b of document.querySelectorAll('#smBar button[data-cmd]')) b.addEventListener('mousedown', (e) => { e.preventDefault(); if (!$('#smSrc').hidden) return; document.execCommand(b.dataset.cmd, false, b.dataset.arg || null); $('#smView').focus(); });
$('#smCopyText').addEventListener('click', () => navigator.clipboard.writeText($('#smView').textContent.trim()).then(() => showToast('Summary text copied')));
$('#smCopyHtml').addEventListener('click', () => navigator.clipboard.writeText($('#smView').innerHTML).then(() => showToast('Summary HTML copied')));

// ---- scheduled calls / texts (run by the background on alarms) ----
let schedules = [];
const fmtWhen = (t) => t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const toLocalInput = (t) => { if (!t) return ''; const d = new Date(t); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
async function openSchedules() {
  const d = $('#schdlg');
  $('#schAccount').innerHTML = accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.label || a.username)}</option>`).join('');
  $('#schAccount').value = current || (accounts[0] && accounts[0].id) || '';
  $('#schEditor').hidden = true;
  await renderSchedules(); renderSchedLog();
  if (!d.open) d.showModal();
}
async function renderSchedules() {
  const r = await chrome.runtime.sendMessage({ type: 'sched-plan' }).catch(() => null);
  schedules = Array.isArray(r) ? r : ((await getLocal('schedules')).schedules || []);
  const el = $('#schList'); el.innerHTML = schedules.length ? '' : '<div class="muted small">No schedules yet.</div>';
  for (const s of schedules) {
    const row = document.createElement('div'); row.className = 'sch';
    const plan = s.mode === 'random' ? `random, ${s.total || 0} in ${fmtWhen(s.start ? Date.parse(s.start) : 0)}–${s.end ? new Date(s.end).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '?'}` : (s.every ? `every ${s.every} min` : 'once');
    const cap = s.mode === 'random' ? ` · ${s.runs || 0}/${(s.plan || []).length || s.total || 0} done` : (s.count ? ` · ${s.runs || 0}/${s.count} runs` : (s.runs ? ` · ${s.runs} runs` : ''));
    const scr = s.kind !== 'sms' && String(s.script || '').trim() ? ` · 🗣 script${s.endAfterScript ? ' → end' : ''}` : '';
    row.innerHTML = `<label title="Enabled"><input type="checkbox" data-a="en" ${s.enabled ? 'checked' : ''}></label><span class="nm"><div>${esc(s.name || '(unnamed)')} <span class="muted">· ${s.kind === 'sms' ? '💬 text' : '📞 call'}${scr}${accounts.length > 1 ? ' · ' + esc(acctLabel(s.account)) : ''}</span></div><div>${esc((s.numbers || []).length)} number${(s.numbers || []).length === 1 ? '' : 's'} · ${esc(plan)}${cap}${s.enabled && s.next ? ' · next ' + fmtWhen(s.next) : s.note ? ' · ' + esc(s.note) : ''}${s.lastResult ? ' · last ' + esc(s.lastResult) : ''}</div></span><button type="button" data-a="run" title="Run one now">▶</button><button type="button" data-a="edit">Edit</button><button type="button" data-a="del" class="danger" title="Delete">✕</button>`;
    row.querySelector('[data-a=en]').addEventListener('change', async (e) => { s.enabled = e.target.checked; s.next = null; if (s.enabled) { s.note = ''; if (s.count && s.runs >= s.count) s.runs = 0; } await setLocal({ schedules }); await renderSchedules(); });
    row.querySelector('[data-a=run]').addEventListener('click', async () => { const r = await chrome.runtime.sendMessage({ type: 'sched-run', id: s.id }).catch((e) => ({ ok: false, error: String(e) })); showToast(r && r.ok ? `${s.kind === 'sms' ? 'Texted' : 'Called'} ${r.number}` : 'Run failed: ' + (r && r.error)); await renderSchedules(); renderSchedLog(); });
    row.querySelector('[data-a=edit]').addEventListener('click', () => editSchedule(s));
    row.querySelector('[data-a=del]').addEventListener('click', async () => { if (!confirm(`Delete schedule "${s.name}"?`)) return; schedules = schedules.filter((x) => x.id !== s.id); await setLocal({ schedules }); await renderSchedules(); });
    el.appendChild(row);
  }
}
async function editSchedule(s) {
  s = s || { id: 's' + Date.now().toString(36), name: '', enabled: true, account: $('#schAccount').value || current, kind: 'call', numbers: [], rotate: true, campaign: '', fromOption: 1, message: '', script: '', scriptDelay: 2, endAfterScript: true, hangupAfter: 0, disposition: '', mode: 'interval', start: '', every: 0, count: 0, end: '', jitter: 0, total: 100, minGap: 30, runs: 0 };
  $('#schEditorTitle').textContent = s.name ? `Edit · ${s.name}` : 'New schedule';
  $('#schId').value = s.id; $('#schName').value = s.name; $('#schAccount').value = s.account || current; $('#schKind').value = s.kind;
  $('#schNumbers').value = (s.numbers || []).join('\n'); $('#schFrom').value = String(s.fromOption || 1); $('#schMessage').value = s.message || '';
  $('#schHang').value = s.hangupAfter || 0; $('#schStart').value = toLocalInput(s.start ? Date.parse(s.start) : Date.now() + 60000); $('#schEvery').value = s.every || 0; $('#schCount').value = s.count || 0; $('#schEnd').value = s.end ? toLocalInput(Date.parse(s.end)) : ''; $('#schJitter').value = s.jitter || 0;
  $('#schScript').value = s.script || ''; $('#schScriptDelay').value = s.scriptDelay == null ? 2 : s.scriptDelay; $('#schEndAfter').checked = s.endAfterScript !== false;
  $('#schMode').value = s.mode || 'interval'; $('#schTotal').value = s.total || 100; $('#schGap').value = s.minGap || 30; syncSchedMode();
  await fillSchedRefs(s.account || current, s.campaign, s.disposition);
  syncSchedKind();
  $('#schEditor').hidden = false; $('#schEditor').open = true; $('#schName').focus();
}
async function fillSchedRefs(accountId, campaign, dispo) {
  const r = await loadRefs(false, accountId);
  $('#schCampaign').innerHTML = '<option value="">Default (account\'s campaign / inbox)</option>' + (r.campaigns || []).map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.type ? ' · ' + esc(c.type) : ''}</option>`).join('');
  $('#schCampaign').value = campaign || '';
  $('#schDispo').innerHTML = '<option value="">none</option>' + (r.dispositions || []).map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
  $('#schDispo').value = dispo || '';
}
function syncSchedKind() { const sms = $('#schKind').value === 'sms'; $('#schMsgRow').hidden = !sms; $('#schCallRow').hidden = sms; $('#schScriptBox').hidden = sms; }
function syncSchedMode() { const rnd = $('#schMode').value === 'random'; $('#schRandomRow').hidden = !rnd; $('#schIntervalRow').hidden = rnd; if (rnd && !$('#schEnd').value) $('#schEnd').value = toLocalInput(Date.now() + 3600000 + 60000); }
$('#schKind').addEventListener('change', syncSchedKind);
$('#schMode').addEventListener('change', syncSchedMode);
$('#schAccount').addEventListener('change', () => fillSchedRefs($('#schAccount').value, $('#schCampaign').value, $('#schDispo').value));
$('#schNew').addEventListener('click', () => editSchedule(null));
$('#schCancel').addEventListener('click', () => { $('#schEditor').hidden = true; });
$('#schRefresh').addEventListener('click', () => { renderSchedules(); renderSchedLog(); });
$('#schSave').addEventListener('click', async () => {
  const id = $('#schId').value; const numbers = $('#schNumbers').value.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).map(normNumber);
  if (!numbers.length) { showToast('Add at least one number'); return; }
  const prev = schedules.find((x) => x.id === id) || {};
  const s = Object.assign({}, prev, {
    id, name: $('#schName').value.trim() || `${$('#schKind').value === 'sms' ? 'Texts' : 'Calls'} to ${numbers[0]}`, enabled: prev.enabled !== false, account: $('#schAccount').value, kind: $('#schKind').value, numbers, rotate: true,
    campaign: $('#schCampaign').value, fromOption: Number($('#schFrom').value) || 1, message: $('#schMessage').value, hangupAfter: Number($('#schHang').value) || 0, disposition: $('#schDispo').value,
    script: $('#schScript').value, scriptDelay: Number($('#schScriptDelay').value) || 0, endAfterScript: $('#schEndAfter').checked,
    mode: $('#schMode').value, total: Number($('#schTotal').value) || 1, minGap: Number($('#schGap').value) || 30,
    start: $('#schStart').value ? new Date($('#schStart').value).toISOString() : '', every: Number($('#schEvery').value) || 0, count: Number($('#schCount').value) || 0, end: $('#schEnd').value ? new Date($('#schEnd').value).toISOString() : '', jitter: Number($('#schJitter').value) || 0,
    runs: prev.runs || 0, note: '', next: null, plan: null, planIndex: 0,
  });
  if (s.kind === 'sms' && !s.message.trim()) { showToast('Enter the text message'); return; }
  if (s.mode === 'random' && (!s.start || !s.end || Date.parse(s.end) <= Date.parse(s.start))) { showToast('Random timing needs a Start and a later End'); return; }
  if (s.mode === 'random') s.runs = 0;                      // a new plan starts counting afresh
  schedules = schedules.some((x) => x.id === id) ? schedules.map((x) => x.id === id ? s : x) : schedules.concat([s]);
  await setLocal({ schedules }); $('#schEditor').hidden = true; await renderSchedules(); showToast('Schedule saved');
});
async function renderSchedLog() {
  const { schedRuns = [] } = await getLocal('schedRuns');
  $('#schLog').textContent = schedRuns.slice(0, 60).map((r) => `${new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })} ${r.ok ? '✓' : '✗'} ${r.name || r.schedule || ''} · ${r.kind}${r.number ? ' ' + r.number : ''}${r.workitem ? ' · ' + r.workitem : ''}${r.note ? ' · ' + r.note : ''}${r.error ? ' · ' + r.error : ''}`).join('\n') || '(no runs yet)';
}
$('#schLogCopy').addEventListener('click', () => navigator.clipboard.writeText($('#schLog').textContent).then(() => showToast('Run log copied')));
$('#schLogClear').addEventListener('click', async () => { await setLocal({ schedRuns: [] }); renderSchedLog(); });
$('#dialSched').addEventListener('click', openSchedules);
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && (ch.schedRuns || ch.schedules) && $('#schdlg').open) { if (ch.schedRuns) renderSchedLog(); if (ch.schedules && $('#schEditor').hidden) renderSchedules(); } });

// ---- CRM contacts for Recent ----
// contactCache: number digits -> { id, name, account, at } (storage.local), so a
// number seen once is named everywhere without another lookup.
let contactCache = {};
const numKey = (n) => { const d = String(n || '').replace(/\D/g, ''); return d.length === 11 && d.startsWith('1') ? d.slice(1) : d; };
async function loadContactCache() { const { contactCache: c } = await getLocal('contactCache'); if (c && typeof c === 'object') contactCache = c; }
function cachedContact(number) { const c = contactCache[numKey(number)]; return c && c.id ? c : null; }
async function rememberContact(number, c, account) {
  const k = numKey(number); if (!k) return;
  contactCache[k] = { id: c.id, name: c.name, account: account || current, at: Date.now() };
  for (const p of c.phones || []) if (numKey(p) && numKey(p) !== k) contactCache[numKey(p)] = contactCache[k];
  await setLocal({ contactCache });
}
const lookups = new Map();
// finds the CRM contact for a number on the given account (search by the national digits, as the desktop does)
async function lookupContact(number, account) {
  const k = numKey(number); if (!k || k.length < 7) return null;
  const key = (account || current) + ':' + k;
  if (lookups.has(key)) return lookups.get(key);
  const p = (async () => {
    const list = await chrome.runtime.sendMessage({ type: 'contacts', account: account || current, q: k }).catch(() => []);
    const hit = (list || []).find((c) => (c.phones || []).some((ph) => numKey(ph) === k)) || null;
    if (hit) await rememberContact(number, hit, account); else contactCache[k] = { id: null, at: Date.now() };
    return hit;
  })();
  lookups.set(key, p); p.finally(() => setTimeout(() => lookups.delete(key), 60_000));
  return p;
}
function renderRecent() {
  const el = $('#recentList'); el.innerHTML = '';
  if (!recent.length) { el.innerHTML = '<div class="group">Nothing yet</div>'; return; }
  let lastDay = '', pending = 0;
  for (const r of recent) {
    const day = new Date(r.at).toLocaleDateString();
    if (day !== lastDay) { lastDay = day; el.appendChild(sectionHeader(day)); }
    const d = document.createElement('div'); d.className = 'recent';
    const ic = r.kind === 'sms' ? '💬' : (r.direction === 'inbound' ? '📥' : '📤');
    const srv = r.server ? '<span class="ic cloud" title="From the server\'s history">☁</span>' : '';
    const known = r.contactId ? { id: r.contactId, name: r.name } : cachedContact(r.number);
    const name = r.name || (known && known.name) || '';
    const rf = r.account && refsBy[r.account] || refs; const camp = r.campaign && (rf.campaigns || []).find((c) => c.id === r.campaign);
    d.innerHTML = `<span class="ic">${ic}</span><span class="nm"><div>${esc(name || r.number || '?')}</div><div>${srv}${esc([accounts.length > 1 && r.account ? acctLabel(r.account) : '', name && r.number ? r.number : '', r.direction, r.channel && r.channel !== 'voice' ? r.channel : '', camp ? camp.name : '', r.duration ? Math.floor(r.duration / 60) + ':' + String(r.duration % 60).padStart(2, '0') : '', r.disposition || '', r.text ? '“' + r.text.slice(0, 40) + '”' : '', new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(' · '))}</div></span>${r.number ? `<button data-a="contact" class="${known ? 'known' : ''}" title="${known ? 'Open contact ' + esc(known.name) : 'Add to contacts'}">👤</button><button data-a="call" title="${camp ? 'Call back on ' + esc(camp.name) : 'Call back'}">📞</button><button data-a="text" title="Text back">💬</button>` : (r.user ? `<button data-a="user">📞</button>` : '')}`;
    const call = d.querySelector('[data-a=call]'); if (call) call.addEventListener('click', () => { showTab('phone'); dialNow({ number: r.number, campaign: r.kind === 'call' ? r.campaign : null, account: r.account, name, contactId: (known && known.id) || null }); });
    const text = d.querySelector('[data-a=text]'); if (text) text.addEventListener('click', () => { $('#smsTo').value = normNumber(r.number); textBack = { number: normNumber(r.number), campaign: r.kind === 'sms' ? r.campaign : null, account: r.account, name, contactId: (known && known.id) || null }; showTab('text'); $('#smsBody').focus(); });
    const ct = d.querySelector('[data-a=contact]'); if (ct) ct.addEventListener('click', () => { if (known && known.id) openContact(known.id, r.account); else addContactDialog({ phone: r.number, account: r.account, name: r.name }); });
    const usr = d.querySelector('[data-a=user]'); if (usr) usr.addEventListener('click', () => { const u = snap && snap.users.find((x) => x.id === r.user); if (u) callUser(u); });
    el.appendChild(d);
    // unknown number: ask the CRM once (per account), re-render when something comes back
    if (!name && r.number && !r.contactId && !(numKey(r.number) in contactCache) && pending < 6) { pending++; lookupContact(r.number, r.account).then((c) => { if (c && tab === 'recent') renderRecent(); }); }
  }
}
async function openContact(id, account) {
  const d = $('#cdlg');
  $('#cdTitle').textContent = 'Contact'; $('#cdFields').innerHTML = '<span class="k">Loading…</span><span></span>'; $('#cdActions').innerHTML = '';
  d.showModal();
  const r = await chrome.runtime.sendMessage({ type: 'contact-get', id, account: account || current }).catch((e) => ({ ok: false, error: String(e) }));
  if (!r || !r.ok || !r.contact) { $('#cdFields').innerHTML = `<span class="k">Error</span><span>${esc((r && r.error) || 'not found')}</span>`; return; }
  const c = r.contact; await rememberContact(c.phones[0] || '', c, account);
  $('#cdTitle').textContent = c.name;
  const rows = [['Phone', c.phones.join(' · ')], ['Email', c.email], ['Company', c.company], ['Location', [c.city, c.state].filter(Boolean).join(', ')], ['External ID', c.externalId], ['Notes', c.notes != null ? String(c.notes) : ''], ['Contact ID', c.id], ...(accounts.length > 1 ? [['Account', acctLabel(account || current)]] : [])].filter(([, v]) => v);
  $('#cdFields').innerHTML = rows.map(([k, v]) => `<span class="k">${esc(k)}</span><span>${esc(v)}</span>`).join('');
  const acts = $('#cdActions'); acts.innerHTML = '';
  for (const ph of c.phones.slice(0, 3)) {
    const b1 = document.createElement('button'); b1.type = 'button'; b1.textContent = `📞 ${ph}`; b1.addEventListener('click', () => { d.close(); showTab('phone'); dialNow({ number: ph, account, name: c.name, contactId: c.id }); });
    const b2 = document.createElement('button'); b2.type = 'button'; b2.textContent = `💬 ${ph}`; b2.addEventListener('click', () => { d.close(); $('#smsTo').value = normNumber(ph); textBack = { number: normNumber(ph), account, name: c.name, contactId: c.id }; showTab('text'); });
    acts.appendChild(b1); acts.appendChild(b2);
  }
  const cp = document.createElement('button'); cp.type = 'button'; cp.textContent = 'Copy ID'; cp.addEventListener('click', () => navigator.clipboard.writeText(c.id).then(() => showToast('Contact ID copied'))); acts.appendChild(cp);
}
function addContactDialog({ phone, account, name, email }) {
  const d = $('#cadlg');
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  $('#caFirst').value = parts[0] || ''; $('#caLast').value = parts.slice(1).join(' '); $('#caPhone').value = normNumber(phone || ''); $('#caEmail').value = email || ''; $('#caCompany').value = '';
  d.returnValue = ''; d.showModal(); setTimeout(() => $('#caFirst').focus(), 50);
  d.onclose = async () => {
    if (d.returnValue !== 'save') return;
    const fields = { firstName: $('#caFirst').value.trim(), lastName: $('#caLast').value.trim(), phone: normNumber($('#caPhone').value), email: $('#caEmail').value.trim(), company: $('#caCompany').value.trim() };
    if (!fields.firstName && !fields.lastName && !fields.phone) { showToast('Enter a name or a number'); return; }
    const r = await chrome.runtime.sendMessage({ type: 'contact-create', fields, account: account || current }).catch((e) => ({ ok: false, error: String(e) }));
    if (!r || !r.ok) { showToast('Could not add the contact: ' + (r && r.error)); logAction(`Add contact ${fields.phone}`, { ok: false, error: r && r.error }); return; }
    const c = r.contact; await rememberContact(fields.phone, Object.assign({ phones: [fields.phone] }, c), account);
    for (const x of recent) if (numKey(x.number) === numKey(fields.phone)) { x.name = c.name; x.contactId = c.id; }
    await setLocal({ recent });
    showToast(`Added ${c.name}`); if (tab === 'recent') renderRecent();
    if (tab === 'phone') { $('#contactQ').value = c.name; searchContacts(); }
  };
}
$('#recentClear').addEventListener('click', async () => { if (confirm('Clear recent?')) { recent = []; await setLocal({ recent: [] }); renderRecent(); } });
// today's calls/texts from the Contact Center's history store, merged into Recent (marked ☁)
async function loadServerHistory(range) {
  const b = $('#recentHistory'); b.disabled = true; const old = b.textContent; b.textContent = 'Loading…';
  try {
    const r = await chrome.runtime.sendMessage({ type: 'history', account: current, range: range || 'today' }).catch((e) => ({ ok: false, error: String(e) }));
    if (!r || !r.ok) { showToast('History: ' + (r && r.error)); logAction('Load history', { ok: false, error: r && r.error }); return; }
    let added = 0;
    for (const h of r.items) {
      if (!h.id || recent.some((x) => x.workitem === h.id)) continue;
      recent.push({ kind: h.type === 'voice' ? 'call' : 'sms', direction: h.direction, number: h.number, name: h.name, contactId: h.contact_id, campaign: h.campaign, workitem: h.id, channel: h.type, account: current, at: h.at || Date.now(), duration: h.duration, disposition: h.disposition, server: true });
      added++;
    }
    recent.sort((a, b) => (b.at || 0) - (a.at || 0)); recent = recent.slice(0, 300);
    await setLocal({ recent }); renderRecent();
    showToast(added ? `${added} from the server` : 'Nothing new on the server');
  } finally { b.disabled = false; b.textContent = old; }
}
$('#recentHistory').addEventListener('click', () => loadServerHistory('today'));
