// thrio.js — presence engine for a Thrio / Nextiva contact-center tenant.
// Runs inside the offscreen document (see offscreen.js). Pure JS, no deps.
//
// CONFIRMED (public docs + live-verified third-party client):
//   GET  https://login.thrio.com/provider/token-with-authorities   (HTTP Basic)
//        -> { location: "https://<tenant>.thrio.io", token: "...", ... }
//   GET  {location}/data/api/types/user?start=N   Authorization: <token>  (no "Bearer")
//   GET  {location}/data/api/types/queue?start=N
//   403 = token invalid / no authority.
//
// NOT CONFIRMED (depends on the tenant; discover it with DevTools, see CAPTURE.md):
//   * which field on the user object carries live status, and its values
//   * the real-time transport (websocket / SSE / polling) the agent desktop uses
//
// Hence the engine has two transports:
//   "poll" — re-reads the user list every pollSec and diffs status fields.
//            Works today with only the confirmed endpoints.
//   "ws"   — connects to a websocket URL template you supply, logs every
//            frame (health().frames) so you can see the shape, and applies
//            a user-editable JSON-path mapping to turn frames into statuses.
//
// Normalised statuses (same vocabulary as the SIP Phone Team view):
//   available | ringing | dialing | on-call | on-hold | dnd | offline | unknown

(function (root) {
  'use strict';

  const DEFAULT_AUTH_HOST = 'https://nextiva.thrio.io';
  const AUTH_HOSTS = ['https://nextiva.thrio.io', 'https://next.nextiva.io'];
  const AUTH_PATH = '/provider/token-with-authorities';
  const USERS_PATH = '/data/api/types/user';
  const QUEUES_PATH = '/data/api/types/queue';
  const SESSION_PATH = '/users/api/login';
  const STATUS_CATALOG_PATH = '/data/api/types/status';
  const WORKITEMS_PATH = '/users/api/workitems';
  // Live ACD sessions: one record per user (_id = user id), with status (name),
  // statusId (-> catalog), voiceState, statusStartedAt, activeChannels…
  const SESSIONS_PATH = '/data/api/types/session';
  // Catalog "status" type codes seen on a real tenant.
  const KIND_STATE = { '2': 'offline', '1': 'available', '0': 'available', '3': 'dnd', '4': 'dnd', '-1': 'on-call', '-2': 'on-call', '-3': 'on-call', '-4': 'ringing', '-5': 'on-hold' };
  const CALL_STATES = new Set(['ringing', 'dialing', 'on-hold', 'on-call']);
  const CODE_LABEL = { '2': 'Logged out', '1': 'Logged in', '0': 'Available', '3': 'Unavailable', '4': 'No answer', '-1': 'Working', '-2': 'Wrap-up', '-3': 'On a call', '-4': 'Ringing', '-5': 'On hold' };
  // Paths to try on clientLocation (the realtime server named in the login reply).
  const CLIENT_SCAN = [
    '/', '/health', '/api', '/api/health', '/events', '/sse', '/stream', '/ws', '/websocket', '/stomp', '/sockjs/info',
    '/socket.io/?EIO=4&transport=polling', '/socket.io/?EIO=3&transport=polling', '/api/socket.io/?EIO=4&transport=polling',
    '/realtime', '/realtime/api', '/presence', '/status', '/users', '/api/users', '/api/status', '/api/presence', '/api/agents',
  ];
  // Paths worth knocking on when looking for live agent state (Check → scan).
  // 200 = exists and readable, 403 = exists but no authority, 404 = not there.
  const SCAN_PATHS = [
    '/users/api/users', '/users/api/users/status', '/users/api/status', '/users/api/me', '/users/api/user', '/users/api/users/me',
    '/users/api/users/presence', '/users/api/presence', '/users/api/agents', '/users/api/agents/status',
    '/data/api/types/userstatus', '/data/api/types/status', '/data/api/types/agentstatus', '/data/api/types/team', '/data/api/types/user/status',
    '/analytics/api/v1/types/users', '/analytics/api/v1/types/users/status', '/analytics/api/v1/types/agents', '/analytics/api/v1/types/agents/status',
    '/analytics/api/v1/realtime/users', '/analytics/api/v1/realtime/agents', '/analytics/api/v1/types/users/realtime', '/analytics/api/v1/dashboards',
    '/dashboards/api/v1/users', '/dashboards/api/users', '/dashboard/api/users', '/teams/api/users', '/teams/api/teams', '/teams/api/v1/users',
    '/workitems/api/v1/users/status', '/workitem/api/users', '/presence/api/users', '/acd/api/users', '/acd/api/agents',
    '/users/api/users/status/all', '/users/api/users/statuses', '/users/api/statuses', '/users/api/acd', '/users/api/acd/status', '/users/api/acd/users',
    '/users/api/directory', '/users/api/directory/users', '/users/api/company', '/users/api/company/users', '/users/api/team', '/users/api/teams',
    '/users/api/sessions', '/users/api/session', '/users/api/online', '/users/api/users/online', '/users/api/loggedin', '/users/api/agents/state',
    '/users/api/users/state', '/users/api/state', '/users/api/userstate', '/users/api/userstates', '/users/api/agentstates', '/users/api/realtime',
    '/users/api/events', '/users/api/subscribe', '/users/api/notifications', '/users/api/ping', '/users/api/version', '/users/api/info',
    '/workitems/api', '/workitems/api/v1', '/workitems/api/v1/users', '/workitems/api/v1/agents', '/workitems/api/users', '/workitems/api/active',
    '/dashboards/api/v1', '/dashboards/api/v1/realtime', '/dashboards/api/v1/agents', '/dashboards/api/realtime', '/dashboards/api/v1/users/status',
    '/analytics/api/v1/realtime', '/analytics/api/v1/realtime/agents/status', '/analytics/api/v1/types/agentstatus', '/analytics/api/v1/types/agents/state',
    '/analytics/api/v1/types/users/state', '/analytics/api/v1/types/realtime', '/analytics/api/v1/types/sessions', '/analytics/api/v1/types/workitems',
    '/data/api/types/agentstate', '/data/api/types/userstate', '/data/api/types/session', '/data/api/types/usersession', '/data/api/types/acdsession',
    '/data/api/types/presence', '/data/api/types/agent', '/data/api/types/login', '/data/api/types/userlogin', '/data/api/types/acdstatus',
  ];
  const PAGE_CAP = 60;            // safety: max pages per list
  const STALE_MS = 90_000;        // no successful update for 90 s => stale
  const FRAME_RING = 200;         // raw ws frames kept for capture

  // ---------- small utils ----------
  // Thrio objects carry names as localizations.name.<lang>.value, or plain name.
  function nameOf(o) {
    if (!o) return '';
    const l = o.localizations && o.localizations.name;
    if (l) { const en = l.en || l[Object.keys(l)[0]]; if (en && en.value) return en.value; }
    return o.name || o.description || o._id || '';
  }
  const MEDIA_ICON = { voice: '📞', call: '📞', phone: '📞', sms: '💬', chat: '💭', webchat: '💭', email: '✉️', social: '🌐', whatsapp: '🟢', video: '🎥' };
  // drop the giant/sensitive sub-objects before anything is shown or copied
  function stripWorkitem(w) {
    if (!w || typeof w !== 'object') return w;
    const o = Object.assign({}, w);
    for (const k of ['currentUser', 'sipVariables', 'connectionProperties', 'tenant', 'workflowStack', 'businessEvents', 'time', 'transcriptionMessages', 'chatMessages', 'conversation']) delete o[k];
    return o;
  }
  // Workitem states as Thrio writes them (STATE_IN_REVIEW, hold, terminated…) → one word.
  const normState = (s) => lower(s).replace(/^state[_-]?/, '').replace(/[-_\s]/g, '');
  const ACTIVE_STATES = new Set(['active', 'open', 'assigned', 'offered', 'ringing', 'hold', 'onhold', 'conference', 'connected', 'talking', 'dialing', 'alerting', 'inprogress']);
  // the call is over but the workitem is still mine: NCC waits here for the
  // AI summary, then the agent picks a disposition
  const WRAPUP_STATES = new Set(['inreview', 'review', 'wrapup', 'wrap', 'terminated', 'completed', 'ended', 'disposition', 'dispositioning', 'aftercall', 'acw', 'hangup', 'hungup', 'closed']);
  // Where NCC puts the call summary differs by tenant/version: look for any
  // key containing "summar" (two levels deep) and read its state.
  function summaryOf(w) {
    const found = [];
    const scan = (o, prefix, depth) => {
      if (!o || typeof o !== 'object' || depth > 2) return;
      for (const [k, v] of Object.entries(o)) {
        const path = prefix ? prefix + '.' + k : k;
        if (/summar/i.test(k)) found.push([path, v]);
        else if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2) scan(v, path, depth + 1);
      }
    };
    scan(w, '', 0);
    if (!found.length) return { status: 'none', text: null, path: null };
    // a status-like field wins ("summaryStatus": "IN_PROGRESS"), then any text
    const statusWord = (v) => {
      const t = lower(typeof v === 'object' && v ? (v.status ?? v.state ?? v.summaryStatus ?? '') : v);
      if (/pending|progress|process|generat|running|queued|wait|requested|started/.test(t)) return 'pending';
      if (/done|complete|ready|success|finish|available|generated/.test(t)) return 'ready';
      if (/fail|error|unavailable|skipped|none|disabled/.test(t)) return 'failed';
      return null;
    };
    let text = null, status = null, path = null;
    for (const [p, v] of found) {
      if (v == null || v === '') { if (!status) { status = 'pending'; path = path || p; } continue; }
      if (typeof v === 'boolean') { status = v ? 'ready' : 'pending'; path = p; continue; }
      if (typeof v === 'string') { const sw = /status|state/i.test(p) ? statusWord(v) : null; if (sw) { status = sw; path = p; } else if (v.trim()) { text = v; path = path || p; } continue; }
      if (typeof v === 'object') {
        const sw = statusWord(v); if (sw) { status = sw; path = p; }
        const t = v.text ?? v.summary ?? v.content ?? v.value ?? v.body ?? null; if (typeof t === 'string' && t.trim()) { text = t; path = path || p; }
      }
    }
    if (!status) status = text ? 'ready' : 'pending';
    if (status === 'ready' && !text) text = null;
    return { status, text: text ? String(text).slice(0, 200000) : null, path };   // HTML from the desktop's editor; keep it whole
  }
  function summariseWorkitem(w) {
    const c = w.contact || {};
    const type = lower(w.channelType || w.originalType || w.media || w.channel || 'unknown');
    const kind = String(w.type || '');
    const direction = /outbound/i.test(kind) ? 'outbound' : /inbound/i.test(kind) ? 'inbound' : (lower(w.direction) || null);
    const name = w.displayName || [c.firstName, c.lastName].filter(Boolean).join(' ') || (w.name && !/^\s*[A-Z ]+\s+[A-Z]{2}\s*$/.test(w.name) ? w.name : null) || null;
    const conn = Array.isArray(c.connections) ? c.connections : [];
    const primary = (conn.find((x) => x.type === 'primary') || conn[0] || {}).value || null;
    const remoteAddr = direction === 'outbound' ? (w.originalToAddress || (Array.isArray(w.toAddresses) && w.toAddresses[0]) || (w.connectionProperties && w.connectionProperties.to)) : (w.fromAddress || w.callerId || (w.connectionProperties && w.connectionProperties.from));
    const email = (Array.isArray(c.emails) && c.emails[0] && c.emails[0].value) || null;
    const started = w.assignedAt || w.dialedAt || w.createdAt || null;
    const actions = Array.isArray(w.actions) ? w.actions.map(lower) : null;
    const st = lower(w.actualState || w.state);
    const ns = normState(w.actualState || w.state);
    const wrapup = WRAPUP_STATES.has(ns) || !!w.inReview || !!w.wrapup;
    return {
      id: String(w.workitemId || w._id || w.id), call_id: String(w.callId || w.workitemId || w._id || w.id), type, icon: MEDIA_ICON[type] || '🔹', kind, state: st, direction,
      wrapup, ended: wrapup ? (w.terminatedAt || w.endedAt || w.hangupAt || w.completedAt || w.modifiedAt || null) : null, summary: wrapup ? summaryOf(w) : null,
      contact: name, number: remoteAddr || primary || null, email, from: w.fromAddress || null, to: w.originalToAddress || null, caller_id: w.callerId || null,
      remote: name || remoteAddr || primary || email || null,
      subject: w.subject || (w.data && w.data.subject) || null, campaign: w.campaignId || null, queue: w.queueId || null, contact_id: w.contactId || null,
      conversation_id: w.conversationId || null, location: w.name && /^\s*[A-Z ]+\s+[A-Z]{2}\s*$/.test(w.name) ? w.name.replace(/\s+/g, ' ').trim() : null,
      started, muted: !!(w.mute || (w.connectionProperties && w.connectionProperties.muted)), recording: !!w.record,
      on_hold: st === 'hold' || st === 'onhold' || !!(w.onHold || w.hold),
      actions,
      consult: /^AG-/.test(String(w.workitemId || w._id || '')) || /consult|transfer/i.test(String(w.type || '')),
      owner: w.ownedById || null, agent: w.agentUsername || null,
      messages: Array.isArray(w.chatMessages) ? w.chatMessages.slice(-60).map((m) => ({
        text: m.textMsg ?? m.text ?? m.message ?? m.body ?? (typeof m === 'string' ? m : ''), from: m.fromId ?? m.from ?? m.sender ?? '', at: m.createdAt ?? m.timestamp ?? m.date ?? null,
        mine: !!(m.type && /agent|user/i.test(String(m.type))) || (m.fromId && w.agentUsername && String(m.fromId) === String(w.agentUsername)) || m.direction === 'outbound',
      })) : [],
      device_id: w.deviceId || null, device_type: w.deviceType || null, tracking_id: w.userActiveCallTrackingId || null,
      connected: w.connectedAt || w.answeredAt || null,
    };
  }
  // one shape for a CRM contact wherever it comes from (search, get, create, a workitem's contact)
  const digits = (v) => String(v || '').replace(/\D/g, '');
  function mapContact(c) {
    if (!c || typeof c !== 'object') return null;
    const phones = [].concat(Array.isArray(c.connections) ? c.connections.map((x) => x && x.value) : [], c.phone ? [c.phone] : [], c.mobile ? [c.mobile] : [], Array.isArray(c.phones) ? c.phones : []).filter(Boolean).map(String);
    const seen = new Set(); const uniq = phones.filter((p) => { const d = digits(p); if (!d || seen.has(d)) return false; seen.add(d); return true; });
    return {
      id: String(c._id || c.id || c.contactId || ''), name: c.name || [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || uniq[0] || String(c._id || ''),
      firstName: c.firstName || '', lastName: c.lastName || '', email: c.email || (Array.isArray(c.emails) && c.emails[0] && c.emails[0].value) || '',
      phones: uniq, company: c.company || (c.expansions && c.expansions.accountId && c.expansions.accountId.name) || '', city: c.city || '', state: c.state || '', externalId: c.externalId || '',
      notes: c.notes && typeof c.notes === 'object' ? (c.notes.count ?? (Array.isArray(c.notes.objects) ? c.notes.objects.length : null)) : null, modifiedAt: c.modifiedAt || null,
    };
  }
  const now = () => Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
  const lower = (v) => (v == null ? '' : String(v)).toLowerCase();
  // ids out of a list of ids / objects / a single id; null when the field is absent
  const idList = (v) => v == null ? null : (Array.isArray(v) ? v : [v]).map((x) => x && typeof x === 'object' ? String(x._id ?? x.id ?? x.dispositionId ?? x.campaignId ?? '') : String(x)).filter(Boolean);
  // strip secrets (Azure ACS tokens, passwords) from anything we hand to the UI
  function redact(o) {
    if (!o || typeof o !== 'object') return o || null;
    return JSON.parse(JSON.stringify(o, (k, v) => (/token|password|secret|identity/i.test(k) ? '[redacted]' : v)));
  }

  // Default status-word → normalised state. Edited copies come from options.
  // Order matters: first match wins.
  const DEFAULT_STATUS_RULES = [
    { match: ['ringing', 'alerting', 'offered'], state: 'ringing' },
    { match: ['dialing', 'dialling', 'outbound-pending', 'preview'], state: 'dialing' },
    { match: ['hold', 'held'], state: 'on-hold' },
    { match: ['talking', 'on call', 'oncall', 'on-call', 'busy', 'connected', 'active', 'in call', 'incall', 'wrap', 'acw', 'after call', 'handling', 'workitem'], state: 'on-call' },
    { match: ['dnd', 'do not disturb', 'break', 'lunch', 'meeting', 'training', 'away', 'not available', 'unavailable', 'not ready', 'notready'], state: 'dnd' },
    { match: ['offline', 'logged out', 'loggedout', 'logout', 'disconnected', 'inactive'], state: 'offline' },
    { match: ['available', 'ready', 'idle', 'online', 'logged in', 'loggedin'], state: 'available' },
  ];

  function normaliseStatus(raw, rules) {
    const s = lower(raw).trim();
    if (!s) return 'unknown';
    for (const r of rules || DEFAULT_STATUS_RULES) {
      for (const m of r.match) if (s.includes(lower(m))) return r.state;
    }
    return 'unknown';
  }

  // Candidate field names for live status on a user record, most specific first.
  const STATUS_FIELDS = [
    'userStatus', 'agentStatus', 'presence', 'presenceStatus', 'acdStatus', 'acdState',
    'currentStatus', 'status', 'state', 'availability', 'statusName', 'stateName',
  ];
  const ACD_FIELDS = ['acdLoggedIn', 'loggedIn', 'loggedInAcd', 'isLoggedIn', 'online', 'connected'];
  const NAME_FIELDS = ['displayName', 'fullName', 'name', 'username', 'userName', 'login', 'email'];
  const DEPT_FIELDS = ['department', 'departmentName', 'team', 'teamName', 'group', 'groupName', 'site'];
  const EXT_FIELDS = ['extension', 'ext', 'phoneExtension', 'did', 'phoneNumber', 'phone'];

  // Dig a value out of an object: dotted path, or first of several candidates.
  function get(obj, path) {
    if (!obj || !path) return undefined;
    return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  }
  function pick(obj, fields) {
    for (const f of fields) {
      const v = get(obj, f);
      if (v != null && v !== '') return typeof v === 'object' && v.name != null ? v.name : v;
    }
    return undefined;
  }
  function pickFirstName(u) {
    const first = u.firstName || u.firstname || u.givenName;
    const last = u.lastName || u.lastname || u.familyName || u.surname;
    if (first || last) return [first, last].filter(Boolean).join(' ');
    return pick(u, NAME_FIELDS) || u._id || u.id || '?';
  }

  // Normalise a list response of unknown shape to an array + "more?" hint.
  function unwrapList(body) {
    if (Array.isArray(body)) return { items: body, next: null };
    if (body && typeof body === 'object') {
      for (const k of ['data', 'items', 'results', 'content', 'list', 'users', 'records', 'elements']) {
        if (Array.isArray(body[k])) return { items: body[k], next: body.next ?? body.nextPage ?? null, total: body.total ?? body.count };
      }
      const arrKey = Object.keys(body).find((k) => Array.isArray(body[k]));
      if (arrKey) return { items: body[arrKey], next: body.next ?? null, total: body.total };
    }
    return { items: [], next: null };
  }

  // ---------- HTTP client ----------
  class ThrioClient {
    constructor({ authHost, username, password, sessionLogin }) {
      this.authHost = (authHost || DEFAULT_AUTH_HOST).replace(/\/+$/, '');
      this.username = username;
      this.password = password;
      this.sessionLogin = sessionLogin;
      this.location = null;
      this.token = null;
      this.authorities = null;
      this.lastLogin = 0;
    }

    async login() {
      let r;
      try {
        r = await fetch(this.authHost + AUTH_PATH, {
          method: 'GET',
          headers: { Authorization: 'Basic ' + b64(this.username + ':' + this.password), Accept: 'application/json', 'Content-Type': 'application/json' },
          cache: 'no-store',
        });
      } catch (e) {
        throw new Error(`login: cannot reach ${this.authHost} (${e.message}). Usually a missing host permission — click Check and accept the prompt.`);
      }
      const text = await r.text();
      if (!r.ok) throw new Error(`login ${r.status}: ${text.slice(0, 200)}`);
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('login: non-JSON reply'); }
      if (!data.location || !data.token) throw new Error('login: reply has no location/token: ' + text.slice(0, 200));
      this.location = String(data.location).replace(/\/+$/, '');
      this.token = data.token;
      this.authorities = data.authorities || data.roles || null;
      this.me = data.user || data.username || data.userId || data.id || null;
      this.clientLocation = data.clientLocation ? String(data.clientLocation).replace(/\/+$/, '') : null;
      this.loginRaw = data;
      this.lastLogin = now();
      if (this.sessionLogin !== false) await this.createSession();
      return { location: this.location, clientLocation: this.clientLocation, authorities: this.authorities, raw: data, session: this.sessionResult };
    }

    // Docs: "{domain}/users/api/login — must be called after the AUTH call to
    // create a valid session for the user." Best effort: failure is recorded,
    // not fatal, because read-only data calls work without it.
    async createSession() {
      this.sessionResult = null;
      for (const init of [
        { method: 'POST', body: '{}' },
        { method: 'POST', body: JSON.stringify({ username: this.username, password: this.password }) },
        { method: 'GET' },
      ]) {
        try {
          const r = await fetch(this.location + SESSION_PATH, {
            ...init, headers: { Authorization: this.token, Accept: 'application/json', 'Content-Type': 'application/json' }, cache: 'no-store',
          });
          const t = await r.text();
          this.sessionResult = { method: init.method, status: r.status, body: t.slice(0, 300) };
          if (r.ok) {
            try { this.sessionData = JSON.parse(t); } catch {}
            if (this.sessionData && this.sessionData._id) { this.me = this.sessionData._id; this.meRecord = this.sessionData; this.tenantId = this.sessionData.tenantId || null; }
            return this.sessionResult;
          }
          if (r.status === 404) return this.sessionResult; // path doesn't exist on this tenant: stop trying
        } catch (e) { this.sessionResult = { method: init.method, error: String(e.message || e) }; }
      }
      return this.sessionResult;
    }

    // Call control. cfg.actions = { hold: {method, path, body}, resume, hangup,
    // transfer, warm, conference, complete }. Templates: {location} {me} {workitem}
    // {channel} {target} {targetUser} {number}. Captured from the agent desktop —
    // see CALLCONTROL.md. Nothing is sent for an action that isn't configured.
    async callAction(actions, name, ctx) {
      const a = actions && actions[name];
      if (!a || !a.path) return { ok: false, status: 0, error: `"${name}" is not configured (⚙ → Call control)` };
      const fill = (s) => String(s || '')
        .replace(/\{location\}/g, this.location || '').replace(/\{me\}/g, this.me || '')
        .replace(/\{workitem\}/g, ctx.workitem || '').replace(/\{callId\}/g, ctx.callId || ctx.workitem || '').replace(/\{workitemType\}/g, ctx.workitemType || '').replace(/\{channel\}/g, ctx.channel || '')
        .replace(/\{target\}/g, ctx.target || '').replace(/\{targetUser\}/g, ctx.target || '').replace(/\{number\}/g, ctx.number || '')
        .replace(/\{targetName\}/g, ctx.targetName || '').replace(/\{deviceId\}/g, ctx.deviceId || '')
        .replace(/\{campaign\}/g, ctx.campaign || '').replace(/\{contactId\}/g, ctx.contactId || '').replace(/\{consult\}/g, ctx.consult || '')
        .replace(/\{fromOption\}/g, String(ctx.fromOption || 1)).replace(/\{disposition\}/g, ctx.disposition || '').replace(/\{queue\}/g, ctx.queue || '')
        .replace(/\{digits\}/g, encodeURIComponent(ctx.digits || '')).replace(/\{priority\}/g, String(ctx.priority || 3))
        .replace(/\{messageJson\}/g, JSON.stringify(ctx.message || '')).replace(/\{numberJson\}/g, JSON.stringify(ctx.number || ''))
        .replace(/\{summaryJson\}/g, JSON.stringify(ctx.summary ?? null)).replace(/\{kind\}/g, ctx.kind || '')
        .replace(/\{status\}/g, ctx.status || '').replace(/\{statusName\}/g, ctx.statusName || '').replace(/\{statusCode\}/g, ctx.statusCode == null ? 'null' : String(ctx.statusCode)).replace(/\{statusJson\}/g, JSON.stringify(ctx.statusObj || { _id: ctx.status, name: ctx.statusName, status: ctx.statusCode == null ? undefined : Number(ctx.statusCode) }));
      const url = /^https?:/.test(a.path) ? fill(a.path) : this.location + fill(a.path);
      const init = { method: (a.method || 'POST').toUpperCase(), headers: { Authorization: this.token, Accept: 'application/json', 'nextiva-platform': 'next2' }, cache: 'no-store' };
      if (ctx.deviceId) init.headers.deviceid = ctx.deviceId;            // the desktop identifies the call's device this way (muteme etc.)
      for (const [k, v] of Object.entries(a.headers || {})) init.headers[k] = fill(v);
      if (!['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(init.method) && a.body != null && a.body !== '') init.body = typeof a.body === 'string' ? fill(a.body) : fill(JSON.stringify(a.body));
      if (init.body) init.headers['Content-Type'] = 'application/json';
      const attempt = async (method) => {
        const r = await fetch(url, Object.assign({}, init, { method }));
        const text = await r.text();
        if (r.status === 401 || r.status === 403) { this.token = null; }
        let json = null; try { json = JSON.parse(text); } catch {}
        return { ok: r.ok, status: r.status, method, url, sent: init.body || '', device: init.headers.deviceid || '', body: text.slice(0, 300), json };
      };
      try {
        let res = await attempt(init.method);
        if (!res.ok && (res.status === 404 || res.status === 405) && a.fallbackMethod !== false) {
          const alt = init.method === 'POST' ? 'PUT' : 'POST';
          const res2 = await attempt(alt);
          if (res2.ok || res2.status !== res.status) { res2.note = `${init.method} gave ${res.status}, retried as ${alt}`; res = res2; }
        }
        return res;
      } catch (e) { return { ok: false, status: 0, url, error: String(e.message || e) }; }
    }

    async rawGet(path, params) {
      const url = new URL(this.location + path);
      for (const [k, v] of Object.entries(params || {})) if (v != null) url.searchParams.set(k, v);
      const r = await fetch(url, { headers: { Authorization: this.token, Accept: 'application/json' }, cache: 'no-store' });
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch {}
      return { status: r.status, ok: r.ok, text: text.slice(0, 400), json, contentType: r.headers.get('content-type') };
    }

    async get(path, params, retry = true) {
      if (!this.token) await this.login();
      const url = new URL(this.location + path);
      for (const [k, v] of Object.entries(params || {})) if (v != null) url.searchParams.set(k, v);
      const r = await fetch(url, { headers: { Authorization: this.token, Accept: 'application/json' }, cache: 'no-store' });
      if (r.status === 401 || r.status === 403) {
        if (retry) { this.token = null; await this.login(); return this.get(path, params, false); }
        const t = await r.text();
        throw new Error(`${r.status} on ${path}: ${t.slice(0, 200)}`);
      }
      if (!r.ok) throw new Error(`${r.status} on ${path}`);
      return r.json();
    }

    // Walks `start` offset pagination until a page adds nothing new.
    async getAll(path, params) {
      const out = []; const seen = new Set(); let start = 0; let lastRaw = null;
      for (let page = 0; page < PAGE_CAP; page++) {
        const body = await this.get(path, { ...(params || {}), start });
        lastRaw = body;
        const { items, next, total } = unwrapList(body);
        let added = 0;
        for (const it of items) {
          const id = it && (it._id || it.id || it.userId || JSON.stringify(it));
          if (!seen.has(id)) { seen.add(id); out.push(it); added++; }
        }
        if (!items.length || !added) break;
        start += items.length;
        if (total != null && out.length >= total) break;
        if (next === false || next === null && page > 0 && items.length < 10) break;
      }
      return { items: out, lastRaw };
    }

    users() { return this.getAll(USERS_PATH, { rows: 500 }); }
    queues() { return this.getAll(QUEUES_PATH, { rows: 500 }); }
    // ACD status definitions: id -> {name, status, presentToAgent}
    async statusCatalog() {
      const { items } = await this.getAll(STATUS_CATALOG_PATH, { rows: 500 });
      const map = new Map();
      const byCode = new Map();
      for (const s of items) {
        const def = { id: String(s._id), name: s.name || s.description || s._id, kind: s.status, presentToAgent: s.presentToAgent, raw: s };
        map.set(String(s._id), def);
        if (s.statusId != null) map.set('sid:' + s.statusId, def);
        const code = s.status == null ? '0' : String(s.status);
        if (!byCode.has(code)) byCode.set(code, []);
        byCode.get(code).push(def);
      }
      map.byCode = byCode;
      return map;
    }

    // Reference lists for the Phone / Text tabs (documented under Objects / Queue).
    // campaigns may list their own dispositions (ids or objects); dispositions may list their campaigns
    async campaigns()    { const { items } = await this.getAll('/data/api/types/campaign', { rows: 500 }); return items.filter((c) => c && !c.deletedAt).map((c) => ({ id: String(c._id), name: nameOf(c), type: c.type || c.campaignType || '', dispositions: idList(c.dispositions ?? c.dispositionIds ?? c.dispositionList ?? (c.settings && (c.settings.dispositions ?? c.settings.dispositionIds)) ?? (c.wrapup && c.wrapup.dispositions)), summary: !!(c.summary ?? c.aiSummary ?? c.callSummary ?? (c.settings && (c.settings.summary ?? c.settings.aiSummary))) })); }
    async queuesList()   { const { items } = await this.getAll('/data/api/types/queue', { rows: 500 }); return items.filter((q) => q && !q.deletedAt).map((q) => ({ id: String(q._id), name: nameOf(q) })); }
    async dispositions() { const { items } = await this.getAll('/data/api/types/disposition', { rows: 500 }); return items.filter((d) => d && !d.deletedAt).map((d) => ({ id: String(d._id), name: nameOf(d), code: d.disposition ?? d.code ?? null, campaigns: idList(d.campaignIds ?? d.campaigns ?? d.campaignId ?? (d.settings && d.settings.campaigns)), media: d.mediaType ?? d.channelType ?? d.media ?? null })); }
    async contactsSearch(q) { const body = await this.get('/data/api/types/contact', { q: q || '*', rows: 30, start: 0 }); const { items } = unwrapList(body); return items.map(mapContact); }
    // supervisor view of a teammate's engagements (documented: Dashboards/User › Workitems)
    async supervisorWorkitems(userId) {
      const r = await this.rawGet(`/users/api/supervisor/users/${encodeURIComponent(userId)}/workitems`);
      if (!r.ok) throw new Error(`${r.status} on supervisor workitems`);
      const items = Array.isArray(r.json) ? r.json : (r.json && (r.json.objects || r.json.data || r.json.items)) || [];
      return items.filter((w) => w && typeof w === 'object').map(summariseWorkitem);
    }
    // today's (or a range's) finished workitems from the analytics store (documented: History › Search Workitems)
    async history(rangeType, q) {
      const { items } = await this.getAll('/analytics/api/v1/types/workitems/history', { rangeType: rangeType || 'today', q: q || '*', rows: 200 });
      return items.filter((w) => w && typeof w === 'object').map((w) => {
        const type = lower(w.channelType || w.mediaType || w.channel || (/sms|text/i.test(w.type) ? 'sms' : 'voice'));
        const kind = w.type || w.workitemType || '';
        const outbound = /out/i.test(kind) || lower(w.direction) === 'outbound';
        const c = w.contact || {};
        return {
          id: String(w.workitemId || w._id || w.id), type, kind, direction: outbound ? 'outbound' : 'inbound',
          number: String((outbound ? (w.toAddress || w.originalToAddress || w.to) : (w.fromAddress || w.callerId || w.from)) || w.phoneNumber || ''),
          name: w.displayName || [c.firstName, c.lastName].filter(Boolean).join(' ') || c.name || '',
          contact_id: w.contactId || c._id || null, campaign: w.campaignId || null, queue: w.queueId || null, agent: w.agentUsername || w.userId || null,
          at: w.createdAt || w.startedAt || w.assignedAt || w.modifiedAt || null, ended: w.terminatedAt || w.endedAt || null,
          duration: w.duration ?? (w.terminatedAt && (w.connectedAt || w.createdAt) ? Math.round((w.terminatedAt - (w.connectedAt || w.createdAt)) / 1000) : null),
          disposition: w.dispositionName || (w.disposition && (w.disposition.name || w.disposition)) || null, recording: w.recordingId || w.recordingUrl || null,
          summary: summaryOf(w).text || null,
        };
      });
    }
    // CRM contact by id, create (documented: CRM/Contact › Retrieve / Create)
    async contactGet(id) { const c = await this.get('/data/api/types/contact/' + encodeURIComponent(id)); return mapContact(c); }
    async contactCreate(fields) {
      const body = {};
      for (const k of ['name', 'firstName', 'lastName', 'phone', 'mobile', 'email', 'company', 'notes']) if (fields[k]) body[k] = fields[k];
      if (!body.name) body.name = [body.firstName, body.lastName].filter(Boolean).join(' ') || body.phone || body.email;
      const r = await this.send('POST', '/data/api/types/contact', body);
      return mapContact(r && typeof r === 'object' ? (r.object || r.data || r) : Object.assign({ _id: '' }, body));
    }
    // JSON request with the session token (POST/PATCH/DELETE on the data store)
    async send(method, path, body, retry = true) {
      if (!this.token) await this.login();
      const r = await fetch(this.location + path, { method, headers: { Authorization: this.token, Accept: 'application/json', 'Content-Type': 'application/json' }, body: body == null ? undefined : JSON.stringify(body), cache: 'no-store' });
      if ((r.status === 401 || r.status === 403) && retry) { this.token = null; await this.login(); return this.send(method, path, body, false); }
      const text = await r.text();
      if (!r.ok) throw new Error(`${r.status} on ${method} ${path}: ${text.slice(0, 200)}`);
      try { return JSON.parse(text); } catch { return text; }
    }

    // GET against an absolute URL (clientLocation etc.) with the token header.
    async rawGetUrl(url) {
      const r = await fetch(url, { headers: { Authorization: this.token, Accept: 'application/json, text/plain, */*' }, cache: 'no-store' });
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch {}
      return { status: r.status, ok: r.ok, text: text.slice(0, 400), json, contentType: r.headers.get('content-type') };
    }
  }


  // ---------- Presence engine ----------
  class PresenceEngine {
    /**
     * cfg = { authHost, username, password, hide:[], pollSec:10, transport:'poll'|'ws',
     *         ws:{ urlTemplate, subscribeFrame, idPath, statusPath, heartbeatFrame, heartbeatSec },
     *         statusField (override), statusRules (override) }
     */
    constructor(cfg, onChange) {
      this.cfg = Object.assign({ pollSec: 3, transport: 'poll', hide: [] }, cfg || {});
      this.onChange = onChange || (() => {});
      this.client = new ThrioClient(this.cfg);
      this.people = new Map();      // id -> person
      this.services = [];           // queues
      this.running = false;
      this.lastUpdate = 0;
      this.lastError = null;
      this.connected = false;
      this.reconnects = [];
      this.frames = [];             // raw ws frames (capture)
      this.rawSample = null;        // first raw user object (field discovery)
      this.detectedStatusField = null;
      this.ws = null;
      this._backoff = 2000;
      this._timers = [];
    }

    // --- lifecycle ---
    async start() {
      if (this.running) return;
      this.running = true;
      this._loop();
    }

    // Live engagements: GET {location}/users/api/workitems -> { total, objects:[workitem…], count }
    // Each workitem has _id/workitemId, channelType (voice/sms/…), type (OutboundCall/…),
    // state, ownedById / agentUsername, contact {firstName,lastName,emails,connections},
    // displayName, fromAddress/toAddresses, callerId, actions [hold, transfer, conference, terminated, voicemail].
    // NCC keeps a finished call as a workitem until it is dispositioned and
    // fills its summary later. The list may not carry that update, so for a
    // wrap-up workitem of mine the single-workitem and history records are read
    // as well (both documented) and any summary found there wins.
    async probeWrapup(id) {
      const out = { at: now() };
      for (const [key, path] of [['workitem', `/users/api/workitems/${encodeURIComponent(id)}`], ['history', `/analytics/api/types/workitems/${encodeURIComponent(id)}?rangeType=today`]]) {
        try {
          const r = await this.client.rawGet(path);
          const j = r.json && typeof r.json === 'object' ? (Array.isArray(r.json) ? r.json[0] : (r.json.objects ? r.json.objects[0] : r.json)) : null;
          out[key] = { status: r.status, keys: j ? Object.keys(j).filter((k) => /summar|state|dispos|wrap|review|transcri|note/i.test(k)).slice(0, 30) : null, summary: j ? summaryOf(j) : null, state: j ? (j.actualState || j.state || null) : null };
        } catch (e) { out[key] = { error: String(e.message || e) }; }
      }
      return out;
    }
    async refreshWorkitems() {
      let body;
      try { body = await this.client.get(WORKITEMS_PATH); }
      catch (e) { this.workitemsError = String(e.message || e); return; }
      this.workitemsError = null;
      const items = Array.isArray(body) ? body : (body && (body.objects || body.data || body.items)) || [];
      this.workitems = items;
      this.wrapupProbe = this.wrapupProbe || {};
      const mine = (id) => String(id) === String(this.client.me);
      for (const w of items) {
        if (!w || typeof w !== 'object') continue;
        const id = String(w.workitemId || w._id || w.id);
        const ns = normState(w.actualState || w.state);
        if (!(WRAPUP_STATES.has(ns) || w.inReview || w.wrapup) || !mine(w.ownedById || w.userId)) continue;
        if (summaryOf(w).status === 'ready') continue;
        const prev = this.wrapupProbe[id];
        if (!prev || now() - prev.at > 5000) this.wrapupProbe[id] = await this.probeWrapup(id);
      }
      for (const id of Object.keys(this.wrapupProbe)) if (!items.some((w) => String(w.workitemId || w._id || w.id) === id)) delete this.wrapupProbe[id];
      const byUsername = new Map([...this.people.values()].map((p) => [lower(p.username), p]));
      for (const p of this.people.values()) p.workitems = [];
      for (const w of items) {
        if (!w || typeof w !== 'object') continue;
        const ns = normState(w.actualState || w.state);
        // keep live engagements and wrap-up ones (the API only lists undispositioned workitems)
        if (ns && !ACTIVE_STATES.has(ns) && !WRAPUP_STATES.has(ns) && w.isOpen !== true && !w.inReview) continue;
        const p = (w.ownedById && this.people.get(String(w.ownedById))) || (w.userId && this.people.get(String(w.userId))) || byUsername.get(lower(w.agentUsername));
        if (!p) continue;
        const sw = summariseWorkitem(w);
        if (sw.wrapup) {
          const pr = this.wrapupProbe[sw.id];
          const found = pr && ['workitem', 'history'].map((k) => pr[k] && pr[k].summary).filter(Boolean);
          const ready = found && found.find((x) => x.status === 'ready');
          const pend = found && found.find((x) => x.status === 'pending');
          if (ready && (!sw.summary || sw.summary.status !== 'ready')) sw.summary = Object.assign({}, ready, { path: '(probe) ' + ready.path });
          else if (pend && (!sw.summary || sw.summary.status === 'none')) sw.summary = Object.assign({}, pend, { path: '(probe) ' + pend.path });
        }
        p.workitems.push(sw);
      }
      for (const p of this.people.values()) { p.workitems.sort((a, b) => (a.started || 0) - (b.started || 0)); p.workitem = p.workitems[0] || null; }
    }

    stop() {
      this.running = false;
      this.connected = false;
      this._timers.forEach(clearTimeout); this._timers = [];
      if (this.ws) { try { this.ws.close(); } catch {} this.ws = null; }
    }

    async _loop() {
      while (this.running) {
        try {
          await this.client.login();
          await this.refreshDirectory();
          this.connected = true; this.lastError = null; this._backoff = 2000;
          this._emit();
          if (this.cfg.transport === 'ws' && this.cfg.ws && this.cfg.ws.urlTemplate) {
            await this._runWebSocket();         // resolves when the socket closes
          } else {
            await this._runPolling();           // resolves only on stop()/error
          }
        } catch (e) {
          this.lastError = String(e.message || e);
          this.connected = false;
          this._emit();
        }
        if (!this.running) break;
        const jitter = Math.random() * 1000;
        this.reconnects.push({ at: now(), reason: this.lastError, wait: this._backoff });
        if (this.reconnects.length > 20) this.reconnects.shift();
        await sleep(this._backoff + jitter);
        this._backoff = Math.min(this._backoff * 2, 120_000);
      }
    }

    // --- directory ---
    async refreshDirectory() {
      const DIR_EVERY = Math.max(15, Number(this.cfg.directorySec) || 60) * 1000;
      if (this._dirAt && now() - this._dirAt < DIR_EVERY) {   // fast path: live state only
        if (this.cfg.transport !== 'ws') { await this.refreshStatusSource(); await this.refreshWorkitems(); }
        this.lastUpdate = now();
        return;
      }
      this._dirAt = now();
      if (!this.catalog) { try { this.catalog = await this.client.statusCatalog(); } catch { this.catalog = new Map(); } }
      const { items, lastRaw } = await this.client.users();
      if (!this.rawSample && items.length) this.rawSample = items[0];
      if (!this.detectedStatusField) this.detectedStatusField = this.cfg.statusField || this._detectStatusField(items);
      const hide = new Set((this.cfg.hide || []).map(lower));
      const seen = new Set();
      for (const u of items) {
        const id = String(u._id || u.id || u.userId || u.username || u.email);
        const name = pickFirstName(u);
        const uname = pick(u, ['username', 'userName', 'login', 'email']) || '';
        if (hide.has(lower(id)) || hide.has(lower(name)) || hide.has(lower(uname))) continue;
        seen.add(id);
        const prev = this.people.get(id) || { id, status: 'unknown', monitor: 'ok' };
        const p = Object.assign(prev, {
          id, name,
          username: uname,
          department: pick(u, DEPT_FIELDS) || '',
          extension: pick(u, EXT_FIELDS) || '',
          phone: String(pick(u, ['mobile', 'mobilePhone', 'cellPhone', 'telephony.address', 'phoneNumber', 'phone', 'did']) || ''),
          title: u.title || u.jobTitle || '',
          raw: u,
        });
        // Polling transport: status comes straight from the record.
        if (this.cfg.transport !== 'ws' && this.cfg.statusField) this._applyRecordStatus(p, u);
        this.people.set(id, p);
      }
      for (const id of [...this.people.keys()]) if (!seen.has(id)) this.people.delete(id);
      if (this.cfg.transport !== 'ws') { await this.refreshStatusSource(); await this.refreshWorkitems(); }
      this.lastUpdate = now();
    }

    // Live state. Default source: the ACD session store (found on the tenant,
    // see project doc). cfg.statusSource can point somewhere else.
    async refreshStatusSource() {
      const s = Object.assign({}, this.cfg.statusSource || {});
      const useDefault = !s.path;
      if (useDefault) Object.assign(s, { path: SESSIONS_PATH, idPath: '', statusPath: '' });
      let params = {};
      try { params = s.params ? JSON.parse(s.params) : {}; } catch {}
      const { items } = s.path.includes('/data/api/types/') ? await this.client.getAll(s.path, Object.assign({ rows: 500 }, params)) : unwrapList(await this.client.get(s.path, params));
      const rows = items;
      this.statusSourceSample = rows[0] || null;
      this.statusSourceRows = rows.length;
      const byUsername = new Map([...this.people.values()].map((p) => [lower(p.username), p]));
      const seen = new Map(); // person -> modifiedAt of the row we used
      let matched = 0;
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        if (row.deletedAt) continue;
        const id = s.idPath ? get(row, s.idPath) : (row.userId || row._id || row.id || get(row, 'user._id') || row.username || row.login);
        if (id == null) continue;
        const p = this.people.get(String(id)) || byUsername.get(lower(id));
        if (!p) continue;
        const stamp = row.modifiedAt || row.statusStartedAt || 0;
        if (seen.has(p) && seen.get(p) > stamp) continue;   // keep the newest row per person
        seen.set(p, stamp);
        matched++;
        const raw = s.statusPath ? get(row, s.statusPath) : (row.status ?? row.statusId ?? pick(row, STATUS_FIELDS));
        const rawVal = raw && typeof raw === 'object' ? (raw.name ?? raw.value ?? raw.status) : raw;
        let state = 'unknown', label = rawVal;
        const cat = this.catalog;
        let def = cat && (cat.get(String(row.statusId)) || cat.get('sid:' + row.statusId) || cat.get(String(rawVal)));
        if (def) {                                               // a catalog id → exact name + type code
          label = def.name;
          state = KIND_STATE[def.kind == null ? '0' : String(def.kind)] || normaliseStatus(def.name, this.cfg.statusRules);
        } else if (rawVal !== undefined && rawVal !== null && rawVal !== '' && !isNaN(Number(rawVal))) {   // bare type code (what the session store carries)
          const code = String(Number(rawVal));
          state = KIND_STATE[code] || (Number(code) < 0 ? 'on-call' : 'unknown');
          const names = cat && cat.byCode && cat.byCode.get(code);
          label = names && names.length === 1 ? names[0].name : CODE_LABEL[code] || ('Status ' + code);
          if (names && names.length > 1 && row.lastStatusSelected) label = row.lastStatusSelected;
        } else {
          state = normaliseStatus(rawVal, this.cfg.statusRules);
        }
        // a live call wins over the ACD status
        const vs = row.voiceState || row.callState || row.channelState;
        if (vs) { const v = normaliseStatus(typeof vs === 'object' ? (vs.state ?? vs.name) : vs, this.cfg.statusRules); if (CALL_STATES.has(v)) state = v; }
        else if (Array.isArray(row.activeChannels) && row.activeChannels.length && state !== 'offline') { state = state === 'available' ? 'on-call' : state; }
        if (row.inConference && state !== 'offline') state = 'on-call';
        if (state === 'unknown') {                                   // safety net for unmapped codes
          const words = normaliseStatus([label, row.lastStatusSelected, row.status && row.status.name].filter(Boolean).join(' '), this.cfg.statusRules);
          if (words !== 'unknown') state = words;
        }
        this._setStatus(p, state, label);
        p.status_code = (rawVal !== undefined && rawVal !== null && rawVal !== '' && !isNaN(Number(rawVal))) ? Number(rawVal) : (def && def.kind != null ? Number(def.kind) : null);
        p.session_row = row;
        if (row.statusStartedAt) p.last_update = row.statusStartedAt;
        p.voice_state = vs || null; p.active_channels = Array.isArray(row.activeChannels) ? row.activeChannels.length : 0;
        p.working_on = row.workingOn || null; p.queues = Array.isArray(row.queues) ? row.queues : [];
        if (String(p.id) === String(this.client.me) || lower(p.username) === lower(this.client.username)) this.meSession = row;
      }
      // people with no session row at all are offline (never logged into ACD)
      for (const p of this.people.values()) if (!seen.has(p)) this._setStatus(p, 'offline', p.raw_status && p.status === 'offline' ? p.raw_status : 'No session');
      this.statusSourceMatched = matched;
    }

    _detectStatusField(items) {
      const u = items.find((x) => x && typeof x === 'object');
      if (!u) return null;
      for (const f of STATUS_FIELDS) if (get(u, f) !== undefined) return f;
      // nested objects (e.g. u.presence.state)
      for (const k of Object.keys(u)) {
        const v = u[k];
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          for (const f of STATUS_FIELDS) if (v[f] !== undefined) return k + '.' + f;
        }
      }
      return null;
    }

    _applyRecordStatus(p, u) {
      const field = this.detectedStatusField;
      const rawStatus = field ? get(u, field) : undefined;
      const rawVal = rawStatus && typeof rawStatus === 'object' ? (rawStatus.name ?? rawStatus.value ?? rawStatus.status) : rawStatus;
      let state = normaliseStatus(rawVal, this.cfg.statusRules);
      const acd = pick(u, ACD_FIELDS);
      if (state === 'unknown' && acd !== undefined) state = acd ? 'available' : 'offline';
      if (acd === false && state === 'available') state = 'offline';
      this._setStatus(p, state, rawVal);
    }

    _setStatus(p, state, rawStatus) {
      if (rawStatus != null && this.catalog && typeof rawStatus === 'string' && /^[0-9a-f]{24}$/.test(rawStatus) && this.catalog.has(rawStatus)) {   // id -> name
        const def = this.catalog.get(String(rawStatus));
        rawStatus = def.name;
        if (state === 'unknown') state = normaliseStatus(def.kind || def.name, this.cfg.statusRules);
        if (state === 'unknown') state = normaliseStatus(def.name, this.cfg.statusRules);
      }
      const changed = p.status !== state || p.raw_status !== rawStatus;
      p.status = state; p.raw_status = rawStatus ?? null; p.stale = false;
      if (changed) p.last_update = now();
      return changed;
    }

    // --- transport: polling ---
    async _runPolling() {
      const period = Math.max(2, Number(this.cfg.pollSec) || 3) * 1000;
      let dirTick = 0;
      while (this.running) {
        await sleep(period);
        if (!this.running) return;
        try {
          await this.refreshDirectory();
          this.connected = true; this.lastError = null;
        } catch (e) {
          this.connected = false; this.lastError = String(e.message || e);
          this._emit();
          throw e;                               // back to _loop for backoff + re-login
        }
        this._emit();
        if (++dirTick % Math.round(900000 / period) === 0) this.client.token = null; // re-login ~every 15 min
      }
    }

    // --- transport: websocket (generic, mapping-driven) ---
    _runWebSocket() {
      return new Promise((resolve) => {
        const w = this.cfg.ws;
        const fill = (s) => String(s || '')
          .replace(/\{token\}/g, encodeURIComponent(this.client.token || ''))
          .replace(/\{rawtoken\}/g, this.client.token || '')
          .replace(/\{location\}/g, this.client.location || '')
          .replace(/\{wslocation\}/g, (this.client.location || '').replace(/^http/, 'ws'))
          .replace(/\{username\}/g, this.client.username || '')
          .replace(/\{me\}/g, this.client.me || '');
        const url = fill(w.urlTemplate);
        let ws;
        try { ws = new WebSocket(url, w.protocols ? String(w.protocols).split(',').map((s) => s.trim()).filter(Boolean) : undefined); }
        catch (e) { this.lastError = 'ws: ' + e.message; return resolve(); }
        this.ws = ws;
        let hb = null;
        ws.onopen = () => {
          this.connected = true; this.lastError = null; this._backoff = 2000;
          if (w.subscribeFrame) ws.send(fill(w.subscribeFrame));
          if (w.heartbeatFrame && Number(w.heartbeatSec) > 0) hb = setInterval(() => { try { ws.send(fill(w.heartbeatFrame)); } catch {} }, Number(w.heartbeatSec) * 1000);
          this._emit();
        };
        ws.onmessage = (ev) => {
          const data = typeof ev.data === 'string' ? ev.data : '[binary]';
          this.frames.push({ at: now(), data: data.slice(0, 2000) });
          if (this.frames.length > FRAME_RING) this.frames.shift();
          this._applyFrame(data);
        };
        ws.onerror = () => { this.lastError = 'ws error'; };
        ws.onclose = (ev) => {
          clearInterval(hb); this.ws = null; this.connected = false;
          this.lastError = `ws closed ${ev.code}${ev.reason ? ' ' + ev.reason : ''}`;
          for (const p of this.people.values()) p.stale = true;
          this._emit();
          resolve();
        };
        // directory refresh every 15 min while the socket lives
        const t = setInterval(() => { if (this.running && this.ws === ws) this.refreshDirectory().then(() => this._emit()).catch(() => {}); else clearInterval(t); }, 15 * 60_000);
        this._timers.push(t);
      });
    }

    _applyFrame(data) {
      const w = this.cfg.ws;
      let msg;
      // STOMP-ish: body after blank line; socket.io-ish: leading digits then JSON
      const m = data.match(/^\d+(\[.*\])$/s) || data.match(/\n\n([\s\S]*?)\u0000?$/);
      try { msg = JSON.parse(m ? m[1] : data); } catch { return; }
      if (Array.isArray(msg) && typeof msg[0] === 'string' && msg.length > 1) msg = msg[1]; // socket.io [event, payload]
      const list = Array.isArray(msg) ? msg : [msg];
      let changed = false;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const id = w.idPath ? get(item, w.idPath) : (item.userId || item._id || item.id || get(item, 'user._id') || get(item, 'user.id'));
        const raw = w.statusPath ? get(item, w.statusPath) : pick(item, STATUS_FIELDS);
        if (id == null || raw === undefined) continue;
        const p = this.people.get(String(id));
        if (!p) continue;
        const rawVal = raw && typeof raw === 'object' ? (raw.name ?? raw.value ?? raw.status) : raw;
        if (this._setStatus(p, normaliseStatus(rawVal, this.cfg.statusRules), rawVal)) changed = true;
      }
      if (changed) { this.lastUpdate = now(); this._emit(); }
    }

    // --- output ---
    isStale() { return this.lastUpdate > 0 && now() - this.lastUpdate > STALE_MS; }

    snapshot() {
      const stale = this.isStale() || !this.connected;
      const users = [...this.people.values()].map((p) => ({
        id: p.id, name: p.name, username: p.username, department: p.department, extension: p.extension, phone: p.phone || '', title: p.title,
        status: p.status || 'unknown', raw_status: p.raw_status ?? null, monitor: p.monitor || 'ok',
        stale: stale || !!p.stale, last_update: p.last_update || null, voice_state: p.voice_state || null, status_code: p.status_code ?? null, working_on: p.working_on || null, workitem: p.workitem || null, workitems: p.workitems || [], session_row: redact(p.session_row),
      })).sort((a, b) => a.name.localeCompare(b.name));
      const meRow = this.meSession || null;
      const meUser = users.find((u) => String(u.id) === String(this.client.me) || lower(u.username) === lower(this.client.username)) || null;
      const channels = meRow && Array.isArray(meRow.activeChannels) ? meRow.activeChannels : [];
      const workitem = meRow && (meRow.workingOn || meRow.workitemId || (channels[0] && (channels[0].workitemId || channels[0].id || channels[0]))) || null;
      const voiceChannel = meRow && meRow.activeChannels && !Array.isArray(meRow.activeChannels) && meRow.activeChannels.voice ? meRow.activeChannels.voice.channelId : null;
      const mePerson = meUser && this.people.get(String(meUser.id));
      const myWis = mePerson && Array.isArray(mePerson.workitems) ? mePerson.workitems : [];
      const feedWi = myWis[0] || null;
      const me = meUser ? Object.assign({}, meUser, {
        on_call: !!(meUser && (CALL_STATES.has(meUser.status) || myWis.some((w) => !w.wrapup))),
        wrapup: myWis.filter((w) => w.wrapup).length,
        workitems: myWis,
        channels, voice_channel: voiceChannel,
        workitem: feedWi ? feedWi.id : (workitem && typeof workitem === 'object' ? (workitem._id || workitem.id || null) : workitem),
        workitem_detail: feedWi,
        call_started: meRow && (meRow.callStartedAt || (CALL_STATES.has(meUser.status) ? meRow.statusStartedAt : null) || null),
        default_campaign: (this.client.meRecord && ((this.client.meRecord.settings && this.client.meRecord.settings.general && this.client.meRecord.settings.general.defaultCampaignId) || this.client.meRecord.personalInboxCampaignId)) || null,
        inbox_number: (this.client.meRecord && this.client.meRecord.personalInboxNumber) || null,
        inbox_campaign: (this.client.meRecord && this.client.meRecord.personalInboxCampaignId) || null,
        session: redact(meRow),
      }) : null;
      // statuses an agent can pick (catalog entries shown to agents: Available and the not-ready reasons)
      const seenSt = new Set();
      const statuses = this.catalog ? [...this.catalog.values()].filter((d) => d && d.id && !seenSt.has(d.id) && seenSt.add(d.id) && d.presentToAgent !== false && (d.kind == null || [0, 3].includes(Number(d.kind)))).map((d) => ({ id: d.id, name: d.name, kind: d.kind, raw: d.raw || null })) : [];
      return {
        statuses,
        users, me, services: this.services,
        connected: this.connected, stale, error: this.lastError,
        ringing: users.filter((u) => u.status === 'ringing').length,
        on_call: users.filter((u) => u.status === 'on-call' || u.status === 'on-hold' || u.status === 'dialing').length,
        transport: this.cfg.transport, location: this.client.location, last_update: this.lastUpdate, at: now(),
        workitems: { count: (this.workitems || []).length, error: this.workitemsError || null },
      };
    }

    health() {
      return {
        refs: this.refs || null,
        running: this.running, connected: this.connected, stale: this.isStale(), error: this.lastError,
        transport: this.cfg.transport, location: this.client.location, authorities: this.client.authorities,
        people: this.people.size, services: this.services.length, last_update: this.lastUpdate,
        status_field: this.detectedStatusField, reconnects: this.reconnects.slice(-10),
        session: this.client.sessionResult || null, login_reply_keys: this.client.loginRaw ? Object.keys(this.client.loginRaw) : null,
        workitems_error: this.workitemsError || null, wrapup_probe: this.wrapupProbe || null, active_workitems: (this.workitems || []).slice(0, 20).map((w) => redact(stripWorkitem(w))),
        raw_user_sample: this.rawSample, status_source_sample: this.statusSourceSample || null, status_source_rows: this.statusSourceRows || 0, status_source_matched: this.statusSourceMatched || 0, ws_frames: this.frames.slice(-50),
        distinct_raw_statuses: [...new Set([...this.people.values()].map((p) => p.raw_status).filter((v) => v != null))],
      };
    }

    _emit() { try { this.onChange(this.snapshot()); } catch {} }
  }

  // ---------- probe: what can this login do? ----------
  async function probe(cfg, { scan = true } = {}) {
    const c = new ThrioClient(cfg);
    const out = { ok: false, steps: [] };
    try {
      const l = await c.login();
      out.steps.push({ step: 'login', ok: true, location: l.location, authorities: l.authorities, reply_keys: Object.keys(l.raw), session: l.session });
    } catch (e) { out.steps.push({ step: 'login', ok: false, error: String(e.message || e) }); return out; }
    let users = [];
    try {
      const u = await c.users();
      users = u.items;
      const sample = users[0];
      const field = sample ? (new PresenceEngine(cfg))._detectStatusField(users) : null;
      const distinct = field ? [...new Set(users.map((x) => { const v = get(x, field); return v && typeof v === 'object' ? (v.name ?? v.value) : v; }).filter((v) => v != null))].slice(0, 20) : [];
      out.steps.push({ step: 'users', ok: true, count: users.length, status_field: field, distinct_statuses: distinct, sample_keys: sample ? Object.keys(sample) : [], sample });
    } catch (e) { out.steps.push({ step: 'users', ok: false, error: String(e.message || e) }); return out; }
    try { const q = await c.queues(); out.steps.push({ step: 'queues', ok: true, count: q.items.length }); }
    catch (e) { out.steps.push({ step: 'queues', ok: false, error: String(e.message || e) }); }
    try { const cat = await c.statusCatalog(); out.steps.push({ step: 'status_catalog', ok: true, count: cat.size, statuses: [...cat.values()].map((x) => `${x.name} (${x.kind || '?'}${x.presentToAgent === false ? ', hidden' : ''})`) }); }
    catch (e) { out.steps.push({ step: 'status_catalog', ok: false, error: String(e.message || e) }); }
    out.steps[0].clientLocation = c.clientLocation;
    out.steps[0].me = c.me;
    if (c.meRecord) out.steps[0].session_keys = Object.keys(c.meRecord);
    try {
      const path = (cfg.statusSource && cfg.statusSource.path) || SESSIONS_PATH;
      const { items } = await c.getAll(path, cfg.statusSource && cfg.statusSource.params ? JSON.parse(cfg.statusSource.params) : {});
      const ids = new Set(users.map((u) => String(u._id || u.id || u.userId)));
      const live = items.filter((r) => r && !r.deletedAt);
      const matched = live.filter((r) => ids.has(String(r._id || r.userId))).length;
      const statuses = {}; for (const r of live) { const c = String(r.status ?? r.statusId ?? '?'); const k = CODE_LABEL[c] ? `${c} ${CODE_LABEL[c]}` : c; statuses[k] = (statuses[k] || 0) + 1; }
      const voice = {}; for (const r of live) { const k = String(r.voiceState ?? '-'); voice[k] = (voice[k] || 0) + 1; }
      out.steps.push({ step: 'status_source', ok: true, path, rows: items.length, live: live.length, matched_users: matched, statuses, voice_states: voice, sample_keys: live[0] ? Object.keys(live[0]) : [], sample: live[0] || null });
    } catch (e) { out.steps.push({ step: 'status_source', ok: false, error: String(e.message || e) }); }
    if (scan) {
      const hits = [];
      await Promise.all(SCAN_PATHS.map(async (p) => {
        try {
          const r = await c.rawGet(p);
          if (r.status === 404) return;
          const entry = { path: p, status: r.status };
          if (r.ok && r.json) {
            const { items } = unwrapList(r.json);
            if (p.startsWith('/data/api/types/') && !items.length) return;   // generic store answers 200/empty for any type name
            const row = items[0] || r.json;
            entry.keys = row && typeof row === 'object' ? Object.keys(row).slice(0, 25) : [];
            entry.count = items.length;
            const f = STATUS_FIELDS.find((k) => row && row[k] !== undefined);
            if (f) entry.status_field = f;
          } else entry.body = r.text.slice(0, 120);
          hits.push(entry);
        } catch (e) { hits.push({ path: p, error: String(e.message || e).slice(0, 100) }); }
      }));
      hits.sort((a, b) => (a.status || 999) - (b.status || 999));
      out.steps.push({ step: 'scan', ok: true, hits });
      if (c.clientLocation) {
        const chits = [];
        await Promise.all(CLIENT_SCAN.map(async (p) => {
          try {
            const r = await c.rawGetUrl(c.clientLocation + p);
            if (r.status === 404) return;
            chits.push({ path: p, status: r.status, type: r.contentType, body: (r.json ? JSON.stringify(r.json) : r.text).slice(0, 160) });
          } catch (e) { chits.push({ path: p, error: String(e.message || e).slice(0, 120) }); }
        }));
        chits.sort((a, b) => (a.status || 999) - (b.status || 999));
        out.steps.push({ step: 'client_scan', ok: true, base: c.clientLocation, hits: chits });
      }
    }
    out.ok = true;
    return out;
  }

  root.Thrio = { ThrioClient, PresenceEngine, probe, normaliseStatus, DEFAULT_STATUS_RULES, DEFAULT_AUTH_HOST, AUTH_HOSTS, get, pick };
})(typeof self !== 'undefined' ? self : globalThis);
