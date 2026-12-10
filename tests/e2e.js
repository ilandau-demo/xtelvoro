// e2e.js — end-to-end tests for XTelvoro against the mock tenant (tests/mock_thrio.js).
// Loads the real extension into Chromium with Playwright, drives the side panel
// page and checks what reached the (mock) Thrio API.
//
//   node tests/e2e.js            (needs the bundled Playwright + Chromium; no network)
//
// The extension is copied to a temp dir first: the copy pre-grants the mock's
// origin (Chrome's permission prompt cannot be clicked from a test) and lets the
// voice content script run on the mock's /desktop page. Nothing else changes.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const mock = require('./mock_thrio');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'extension');
const results = [];
let page, context, origin, origin2, extId, sw;   // origin2: a second tenant/app for account B
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, { timeout = 10000, every = 200, what = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    let v; try { v = await fn(); } catch (e) { v = null; }
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error('timeout waiting for ' + (typeof what === 'function' ? await what() : what));
    await sleep(every);
  }
}
const expect = (cond, msg) => { if (!cond) throw new Error('expected ' + msg); };
async function log(base) { return (await fetch((base || origin) + '/__test/log')).json(); }
async function ctl(p, body, method = 'POST', base) { return (await fetch((base || origin) + '/__test/' + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json(); }
async function logSince(n, base) { return (await log(base)).slice(n); }
const schRow = (page, name) => page.$$eval('#schList .sch', (els, name) => { const e = els.find((x) => x.textContent.includes(name)); return e ? e.textContent : null; }, name);
const schClick = (page, name, act) => page.$$eval('#schList .sch', (els, [name, act]) => { const e = els.find((x) => x.textContent.includes(name)); if (!e) throw new Error('no row ' + name); e.querySelector(`[data-a="${act}"]`).click(); }, [name, act]);
const find = (lines, pred) => lines.find(pred);
const send = (msg) => page.evaluate((m) => chrome.runtime.sendMessage(m), msg);
const local = (k) => page.evaluate((k) => chrome.storage.local.get(k), k);

async function test(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t0 }); console.log(`  ✓ ${name} (${Date.now() - t0} ms)`); }
  catch (e) { results.push({ name, ok: false, ms: Date.now() - t0, error: String(e.stack || e) }); console.log(`  ✗ ${name}\n      ${String(e.message || e).split('\n')[0]}`); }
}

function prepareExtension(mockOrigin, mockOrigin2) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xtelvoro-ext-'));
  fs.cpSync(SRC, dir, { recursive: true });
  const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  mf.host_permissions = [mockOrigin + '/*', mockOrigin2 + '/*', 'http://127.0.0.1/*', 'https://*.thrio.io/*', 'https://*.thrio.com/*', 'https://*.nextiva.io/*', 'https://huggingface.co/*'];
  for (const cs of mf.content_scripts) cs.matches.push('http://127.0.0.1/*');   // inject.js (MAIN world) and voicebridge.js
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(mf, null, 1));
  // Piper voices come from Hugging Face; the test copy fetches them from the mock instead
  const bp = path.join(dir, 'piper', 'piper-bundle.js');
  const bundle = fs.readFileSync(bp, 'utf8');
  if (!bundle.includes('https://huggingface.co/diffusionstudio/piper-voices/resolve/main')) throw new Error('piper bundle: HF_BASE not found');
  // …and its storage cache only accepts huggingface URLs, so widen that guard too
  fs.writeFileSync(bp, bundle.split('https://huggingface.co/diffusionstudio/piper-voices/resolve/main').join(mockOrigin + '/hf').split('.match("https://huggingface.co")').join('.match("http")'));
  return dir;
}

async function openPanel() {
  const p = await context.newPage();
  p.setDefaultTimeout(8000);
  p.on('dialog', (d) => d.accept());
  p.on('pageerror', (e) => { console.log('   [panel error]', String(e.message || e).split('\n')[0]); });
  await p.goto(`chrome-extension://${extId}/sidepanel.html`);
  await p.evaluate(() => { window.addEventListener('error', (e) => { window.__lastErr = String(e.message); }); window.addEventListener('unhandledrejection', (e) => { window.__lastErr = 'rejection: ' + String(e.reason && (e.reason.stack || e.reason)); }); });
  return p;
}
async function addAccountViaForm(p, { label, user, pass, poll = 2, host }) {
  host = host || origin;
  await p.evaluate((o) => { const s = document.querySelector('#authHost'); if (![...s.options].some((x) => x.value === o)) { const opt = document.createElement('option'); opt.value = o; opt.textContent = o; s.appendChild(opt); } }, host);
  await p.selectOption('#authHost', host);
  await p.fill('#acctLabel', label); await p.fill('#username', user); await p.fill('#password', pass);
  await p.evaluate((v) => { document.querySelector('#advanced').open = true; document.querySelector('#pollSec').value = v; }, String(poll));
  await p.click('#saveBtn');
  await waitFor(() => p.$eval('#team', (el) => !el.hidden), { what: 'team view' });
}
async function clearIan() {
  // a consult banner can still be closing when the previous step's reply lands
  const consultOpen = await waitFor(() => page.$eval('#consult', (e) => e.hidden ? 'closed' : null), { timeout: 2500 }).then(() => false).catch(() => true);
  if (consultOpen) await page.click('#consultCancel').catch(() => {});
  for (const w of (await ctl('state', null, 'GET')).workitems.filter((w) => w.ownedById === 'u-ian')) await ctl('workitem/' + w.workitemId, null, 'DELETE');
  await waitFor(async () => !(await wis()).length, { what: 'engagements cleared', timeout: 12000 });
}
const rows = () => page.$$eval('#list .person', (els) => els.map((e) => ({ id: e.dataset.id, name: e.querySelector('.name div').textContent, dot: e.querySelector('.dot').className.replace('dot ', ''), st: e.querySelector('.st div').textContent })));
const wis = () => page.$$eval('#call:not([hidden]) #wiList .wi', (els) => els.map((e) => ({ who: e.querySelector('.who').textContent, meta: e.querySelector('.meta').textContent, tag: (e.querySelector('.acctTag') || {}).textContent || '', acts: [...e.querySelectorAll('button[data-act]')].map((b) => b.textContent), icon: e.querySelector('.wicon').textContent })));

async function main() {
  const m = await mock.start(0); origin = m.origin;
  const m2 = await mock.start(0); origin2 = m2.origin;
  const ext = prepareExtension(origin, origin2);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'xtelvoro-profile-'));
  context = await chromium.launchPersistentContext(userData, {
    channel: 'chromium', headless: true, acceptDownloads: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  extId = new URL(sw.url()).host;
  console.log(`mock tenants ${origin} + ${origin2} · extension ${extId}`);
  page = await openPanel();

  await test('product is XTelvoro everywhere the user can see it', async () => {
    const mf = await send({ type: 'ping' }).catch(() => null); // no such message in background; ignore
    const name = await page.evaluate(() => chrome.runtime.getManifest().name);
    expect(name === 'XTelvoro', 'manifest name XTelvoro, got ' + name);
    expect((await page.title()) === 'XTelvoro', 'page title');
    const html = await page.content();
    expect(!/xbert/i.test(html), 'no old product name in the panel');
    expect(!/xbert/i.test(fs.readFileSync(path.join(SRC, 'sidepanel.js'), 'utf8')), 'no old product name in sidepanel.js');
  });

  await test('setup: first account saves, people appear with live ACD status, I am hidden, Online is the default chip', async () => {
    expect(await page.$eval('#setup', (el) => !el.hidden), 'setup form shown first');
    expect(await page.$eval('#setupCancel', (el) => el.hidden), 'no Cancel on the very first account');
    await addAccountViaForm(page, { label: 'Demo A', user: 'ian@demo.test', pass: 'pw-ian' });
    const r = await waitFor(async () => { const r = await rows(); return r.length >= 3 ? r : null; }, { what: 'people' });
    expect(!r.some((x) => x.id === 'u-ian'), 'logged-in user hidden');
    expect(r.find((x) => x.id === 'u-carol').dot === 'on-call', 'Carol on a call (code -3)');
    expect(r.find((x) => x.id === 'u-bob').dot === 'available', 'Bob available');
    expect(r.find((x) => x.id === 'u-dave').dot === 'dnd', 'Dave unavailable (code 3)');
    expect(!r.some((x) => x.id === 'u-erin'), 'Erin (no session) hidden by the Online chip');
    const chips = await page.$$eval('#chips .chip', (els) => els.map((e) => [e.dataset.k, e.classList.contains('on')]));
    expect(chips[0][0] === 'online' && chips[0][1], 'Online is first and selected');
    expect(await page.$eval('#acctbar', (el) => el.hidden), 'no account picker with a single account');
    await page.click('#chips .chip[data-k="all"]');
    expect((await rows()).find((x) => x.id === 'u-erin').dot === 'offline', 'Erin offline under All');
    await page.click('#chips .chip[data-k="online"]');
  });

  await test('presence follows a status change within one poll', async () => {
    await ctl('status', { user: 'u-dave', code: 0 });
    await waitFor(async () => (await rows()).find((x) => x.id === 'u-dave' && x.dot === 'available'), { what: 'Dave available' });
    await ctl('status', { user: 'u-dave', code: -3 });
    await waitFor(async () => (await rows()).find((x) => x.id === 'u-dave' && x.dot === 'on-call'), { what: 'Dave on call' });
  });

  let wiA;
  await test('active voice engagement: call panel with contact + type; Hold/Resume and Mute/Unmute swap at once and hit the right endpoints', async () => {
    await ctl('status', { user: 'u-ian', code: -3 });
    wiA = await ctl('workitem', { owner: 'u-ian', type: 'voice', name: 'Pat Customer', from: '+15550001111', contactId: 'ct-1' });
    const w = await waitFor(async () => { const w = await wis(); return w.length ? w : null; }, { what: 'engagement card' });
    expect(w[0].who.includes('Pat Customer'), 'contact name shown');
    expect(/VOICE/.test(w[0].meta) && w[0].meta.includes('+15550001111'), 'type and number shown: ' + w[0].meta);
    expect(w[0].icon === '📞', 'voice icon');
    expect(w[0].acts.join() === 'Hold,Mute', 'Hold + Mute buttons, got ' + w[0].acts);
    let n = (await log()).length;
    await page.click('#wiList .wi button[data-act="hold"]');
    await waitFor(async () => (await wis())[0].acts[0] === 'Resume', { timeout: 1500, every: 50, what: 'Resume swap right after the reply' });
    let l = await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/calls/${wiA.workitemId}/hold`), { what: 'hold request' });
    expect(l.method === 'POST' && l.headers.deviceid === 'dev-u-ian' && l.headers['nextiva-platform'] === 'next2', 'hold POST with deviceid + nextiva-platform');
    n = (await log()).length;
    await page.click('#wiList .wi button[data-act="resume"]');
    await waitFor(async () => (await wis())[0].acts[0] === 'Hold', { timeout: 1500, every: 50, what: 'Hold swap' });
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/calls/${wiA.workitemId}/bridge`), { what: 'bridge request' });
    expect(l.method === 'POST', 'resume = POST bridge');
    n = (await log()).length;
    await page.click('#wiList .wi button[data-act="mute"]');
    await waitFor(async () => (await wis())[0].acts[1] === 'Unmute', { timeout: 1500, every: 50, what: 'Unmute swap' });
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls/muteme' && x.method === 'GET'), { what: 'muteme GET' });
    expect(l.headers.deviceid === 'dev-u-ian', 'muteme carries deviceid');
    n = (await log()).length;
    await page.click('#wiList .wi button[data-act="unmute"]');
    await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls/muteme' && x.method === 'DELETE'), { what: 'muteme DELETE' });
  });

  await test('tapping the engagement shows its details including the workitem id, with secrets stripped', async () => {
    await page.click('#wiList .wi .wbody');
    await waitFor(() => page.$eval('#wdlg', (d) => d.open), { what: 'details dialog' });
    const txt = await page.$eval('#wdFields', (e) => e.textContent);
    expect(txt.includes(wiA.workitemId), 'workitem id in details');
    expect(txt.includes('VOICE') && txt.includes('Pat Customer'), 'channel + contact in details');
    const raw = await waitFor(() => page.$eval('#wdRaw', (e) => e.textContent.length > 20 ? e.textContent : null), { what: 'raw json' });
    expect(!/SECRET|sipPassword/.test(raw), 'no SIP secrets in the raw workitem');
    await page.evaluate(() => document.querySelector('#wdlg').close());
  });

  await test('blind transfer to a teammate → POST usertransfer/{userId} with {}', async () => {
    const n = (await log()).length;
    await page.click('#list .person[data-id="u-bob"] button[data-act="transfer"]');
    const l = await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/calls/${wiA.workitemId}/usertransfer/u-bob`), { what: 'usertransfer' });
    expect(l.method === 'POST' && JSON.stringify(l.body) === '{}', 'POST with empty JSON body');
    expect(/✓.*Transfer → Bob Baker/.test(await page.$eval('#ccLog', (e) => e.textContent)), 'success logged');
  });

  let wiB;
  await test('warm transfer to a number: consult call (AG-) then warmtransfer [source, consult]', async () => {
    wiB = await ctl('workitem', { owner: 'u-ian', type: 'voice', name: 'Pat Customer', from: '+15550001111', contactId: 'ct-1' });
    await waitFor(async () => { const w = await wis(); return w.length === 1 && w[0].meta.includes('#' + wiB.workitemId.slice(-6)); }, { what: 'only the new engagement (transferred one gone)' });
    await page.click('#wiList .wi [data-menu]');
    await page.click('#wiList .wi .menu button[data-x="warm"]');
    await waitFor(() => page.$eval('#xdlg', (d) => d.open), { what: 'number dialog' });
    await page.fill('#xdNumber', '5550009999');
    const n = (await log()).length;
    await page.click('#xdGo');
    const l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'consult dial' });
    expect(l.body.to === '+15550009999' && l.body.campaignId === 'c-out', 'dials the number on the call\'s campaign');
    expect(l.body.clientContext && l.body.clientContext.transferContext.sourceWorkitemId === wiB.workitemId && l.body.clientContext.transferContext.transferee.id === 'ct-1', 'transferContext carries source workitem + contact: ' + JSON.stringify(l.body));
    await waitFor(() => page.$eval('#consult', (e) => !e.hidden), { what: 'consult banner' });
    expect((await page.$eval('#consultGo', (e) => e.textContent)) === 'Complete transfer', 'Complete transfer button');
    const n2 = (await log()).length;
    await page.click('#consultGo');
    const l2 = await waitFor(async () => find(await logSince(n2), (x) => x.path === '/users/api/calls/warmtransfer'), { what: 'warmtransfer' });
    expect(l2.body.workitems[0] === wiB.workitemId && /^AG-/.test(l2.body.workitems[1]), 'workitems [source, AG-consult]: ' + JSON.stringify(l2.body));
  });

  await test('conference a number: consult call then conferenceall {addMe, workitems:[consult, source]}', async () => {
    await clearIan();
    wiB = await ctl('workitem', { owner: 'u-ian', type: 'voice', name: 'Pat Customer', from: '+15550001111' });
    await waitFor(async () => { const w = await wis(); return w.length === 1 && w[0].meta.includes('#' + wiB.workitemId.slice(-6)); }, { what: 'engagement' });
    await page.click('#wiList .wi [data-menu]');
    await page.click('#wiList .wi .menu button[data-x="conference"]');
    await page.fill('#xdNumber', '5550008888');
    const n = (await log()).length;
    await page.click('#xdGo');
    await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST' && x.body.to === '+15550008888'), { what: 'consult dial' });
    await waitFor(() => page.$eval('#consultGo', (e) => e.textContent === 'Merge calls'), { what: 'Merge calls' });
    const n2 = (await log()).length;
    await page.click('#consultGo');
    const l2 = await waitFor(async () => find(await logSince(n2), (x) => x.path === '/users/api/calls/conferenceall'), { what: 'conferenceall' });
    const consultId = (await ctl('state', null, 'GET')).workitems.find((w) => w.originalToAddress === '+15550008888').workitemId;
    expect(l2.body.addMe === true && l2.body.workitems[0] === consultId && l2.body.workitems[1] === wiB.workitemId, 'conferenceall body [consult, source]: ' + JSON.stringify(l2.body));
    await clearIan();
  });

  await test('text: SMS engagement shows contact + thread; replying uses that workitem\'s campaign; a new text uses the personal inbox', async () => {
    const sms = await ctl('workitem', { owner: 'u-ian', type: 'sms', name: 'Sam Prospect', from: '+15550002222', campaignId: 'c-sms', messages: [{ textMsg: 'Hi, is this the sales team?', fromId: '+15550002222', createdAt: Date.now() - 60000 }] });
    const w = await waitFor(async () => { const w = await wis(); return w.find((x) => x.icon === '💬') ? w : null; }, { what: 'sms engagement' });
    expect(w.find((x) => x.icon === '💬').who.includes('Sam Prospect') && /SMS/.test(w.find((x) => x.icon === '💬').meta), 'sms card shows type + contact');
    await page.click('#wiList .wi button[data-text]');
    await waitFor(() => page.$eval('#thread', (e) => e.textContent.includes('is this the sales team')), { what: 'thread' });
    expect((await page.$eval('#smsTo', (e) => e.value)) === '+15550002222', 'number prefilled');
    await page.fill('#smsBody', 'Yes it is — how can I help?');
    let n = (await log()).length;
    await page.click('#smsSend');
    let l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/sms'), { what: 'sms request' });
    expect(l.body.to === '+15550002222' && l.body.message === 'Yes it is — how can I help?' && l.body.campaignId === 'c-sms', 'reply on the engagement campaign: ' + JSON.stringify(l.body));
    await waitFor(() => page.$eval('#thread', (e) => e.textContent.includes('how can I help')), { what: 'reply appears in the thread' });
    await clearIan();
    await page.fill('#smsTo', '5550004444'); await page.fill('#smsBody', 'New conversation');
    n = (await log()).length;
    await page.click('#smsSend');
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/sms' && x.body.to === '+15550004444'), { what: 'new sms' });
    expect(l.body.campaignId === 'c-inbox-ian', 'new text goes out on the personal inbox campaign, got ' + l.body.campaignId);
    await clearIan();
  });

  await test('quick texts are customisable presets', async () => {
    await page.click('#presetEdit');
    await page.fill('#prText', 'Custom one {me}\nCustom two');
    await page.click('#prdlg button[value="save"]');
    const b = await waitFor(() => page.$$eval('#presets button', (els) => els.length === 2 ? els.map((e) => e.textContent) : null), { what: 'presets' });
    expect(b[1] === 'Custom two', 'preset saved');
    await page.click('#presets button:nth-child(2)');
    expect((await page.$eval('#smsBody', (e) => e.value)) === 'Custom two', 'preset fills the box');
  });

  await test('dialer: POST /users/api/calls with the number and the default campaign', async () => {
    await page.click('.tabs button[data-tab="phone"]');
    await page.fill('#dialNum', '5550003333');
    const n = (await log()).length;
    await page.click('#dialCall');
    const l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'dial' });
    expect(l.body.to === '+15550003333' && l.body.campaignId === 'c-out' && l.body.fromAddressOption === 1, 'dial body: ' + JSON.stringify(l.body));
    await clearIan();
    await ctl('status', { user: 'u-ian', code: 0 });
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('NCC wrap-up: after hang-up the card waits for the summary, lists the campaign\'s dispositions, then disposes', async () => {
    await ctl('wrapup', { on: true });
    await ctl('status', { user: 'u-ian', code: -3 });
    const w = await ctl('workitem', { owner: 'u-ian', type: 'voice', name: 'Pat Customer', from: '+15550001111', campaignId: 'c-out' });
    await waitFor(async () => (await wis()).some((x) => x.meta.includes('#' + w.workitemId.slice(-6))), { what: 'engagement' });
    await page.click('#wiList .wi [data-menu]');
    await page.click('#wiList .wi .menu button[data-x="hangup"]');
    const card = await waitFor(async () => { const l = await wis(); return l.find((x) => /WRAP-UP/.test(x.meta)) || null; }, { what: 'wrap-up card' });
    expect(/summary generating/.test(card.meta), 'summary pending shown: ' + card.meta);
    const gate = () => page.$eval('#wiList .wi.wrapup button[data-dispose]', (b) => ({ disabled: b.disabled, text: b.textContent, title: b.title }));
    expect((await gate()).disabled && /waiting/.test((await gate()).title), 'Dispose disabled while the summary runs');
    const opts = await waitFor(() => page.$$eval('#wiList .wi.wrapup select[data-dispo] option', (os) => os.length > 1 ? os.map((o) => o.textContent) : null), { what: 'disposition options' });
    expect(opts[0].includes('Outbound Sales') && opts.some((o) => o.startsWith('Resolved')) && opts.some((o) => o.startsWith('Callback')), 'campaign dispositions: ' + opts);
    expect(!opts.some((o) => /Text handled|Other campaign/.test(o)), 'other campaigns\' dispositions hidden');
    await page.selectOption('#wiList .wi.wrapup select[data-dispo]', 'd-ok');
    expect((await gate()).disabled, 'still gated after picking (summary pending)');
    // the summary arrives as HTML from the desktop's editor (with something that must not run)
    await ctl('summary', { id: w.workitemId, text: '<div style="background:#1f3a5f;color:#fff;padding:8px"><h3 style="margin:0">Interaction overview</h3></div><ul><li>Customer asked about pricing; sent the quote.</li><li>Follow-up Friday</li></ul><script>window.__pwned=1</script><p onclick="alert(1)">Plain summary</p>' });
    await waitFor(async () => !(await gate()).disabled, { what: 'Dispose enabled once the summary is done' });
    expect(/summary ready/.test((await wis()).find((x) => /WRAP-UP/.test(x.meta)).meta), 'summary ready shown');
    await page.click('#wiList .wi.wrapup .wbody');
    await waitFor(() => page.$eval('#wdlg', (d) => d.open), { what: 'details' });
    const det = await page.$eval('#wdFields', (e) => e.textContent);
    expect(det.includes('Customer asked about pricing') && !det.includes('<li>') && det.includes('summary ready') && det.includes('(probe)'), 'summary (as text preview) found through the single-workitem record: ' + det.slice(det.indexOf('Wrap-up'), det.indexOf('Wrap-up') + 160));
    await page.evaluate(() => document.querySelector('#wdlg').close());
    // 📝 on the card: rendered HTML, scripts/handlers stripped; edit → saved version travels with the disposition
    await page.click('#wiList .wi.wrapup button[data-summary]');
    await waitFor(() => page.$eval('#smdlg', (d) => d.open), { what: 'summary dialog' });
    const view = await page.$eval('#smView', (e) => ({ h3: e.querySelectorAll('h3').length, li: e.querySelectorAll('li').length, script: e.querySelectorAll('script').length, onclick: !!e.querySelector('[onclick]'), bg: e.querySelector('div') && e.querySelector('div').style.background }));
    expect(view.h3 === 1 && view.li === 2 && view.script === 0 && !view.onclick && /1f3a5f|31, 58, 95/.test(view.bg || ''), 'rendered with styles, sanitised: ' + JSON.stringify(view));
    expect(!(await page.evaluate(() => window.__pwned)), 'no script executed');
    await page.click('#smEdit');
    expect((await page.$eval('#smView', (e) => e.contentEditable)) === 'true', 'editor on');
    await page.evaluate(() => { const v = document.querySelector('#smView'); v.innerHTML += '<p><b>Edited by test</b></p>'; });
    await page.click('#smSave');
    await waitFor(() => page.$eval('#smNote', (e) => /Edited here/.test(e.textContent)), { what: 'saved note' });
    await page.evaluate(() => document.querySelector('#smdlg').close());
    expect((await page.$eval('#wiList .wi.wrapup button[data-summary]', (b) => b.textContent)) === '📝*', 'card marks the edited summary');
    const n = (await log()).length;
    expect((await page.$eval('#wiList .wi.wrapup select[data-dispo]', (s) => s.value)) === 'd-ok', 'choice kept across re-renders');
    await page.click('#wiList .wi.wrapup button[data-dispose]');
    const l = await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/workitems/${w.workitemId}/disposition`), { what: 'disposition request' });
    expect(l.method === 'POST' && l.body.dispositionId === 'd-ok' && l.body.id === 'd-ok' && l.body.mediaType === 'InboundCall' && /pricing/.test(l.body.summary) && /Edited by test/.test(l.body.summary) && !/<script/.test(l.body.summary), 'POST disposition like the NCC desktop (id, mediaType, edited HTML summary) + dispositionId: ' + JSON.stringify(l.body).slice(0, 300));
    await waitFor(async () => !(await wis()).length, { what: 'card gone' });
    await ctl('wrapup', { on: false }); await ctl('status', { user: 'u-ian', code: 0 });
  });

  await test('NCC-style desktop (legacy getUserMedia + RTCPeerConnection.addTrack) is hooked too', async () => {
    const desk = await context.newPage();
    await desk.goto(origin + '/desktop-ncc');
    await waitFor(() => desk.$eval('#st', (e) => /\(XTelvoro\)$/.test(e.textContent) ? e.textContent : null), { what: 'peer connection sends the mixed track' });
    const st = await desk.evaluate(() => ({ hooked: window.__xtelvoroVoice.hooked, hooks: window.__xtelvoroVoice.hooks }));
    expect(st.hooked >= 1 && st.hooks.includes('getUserMedia'), 'hooked via the legacy path: ' + JSON.stringify(st));
    await desk.close();
  });

  await test('recent: numbers resolve to CRM contacts, 👤 opens or adds a contact, redial and text-back reuse the call\'s campaign', async () => {
    // an inbound call with no contact on the workitem, from a number the CRM knows (Sam Prospect), on a specific campaign
    await ctl('status', { user: 'u-ian', code: -3 });
    const w1 = await ctl('workitem', { owner: 'u-ian', type: 'voice', from: '+15550002222', campaignId: 'c-sms' });
    const w2 = await ctl('workitem', { owner: 'u-ian', type: 'sms', from: '+15550004444', campaignId: 'c-inbox-ian', messages: [{ textMsg: 'hi', fromId: '+15550004444', createdAt: Date.now() }] });
    await waitFor(async () => (await wis()).length === 2, { what: 'two engagements' });
    await ctl('workitem/' + w1.workitemId, null, 'DELETE'); await ctl('workitem/' + w2.workitemId, null, 'DELETE'); await ctl('status', { user: 'u-ian', code: 0 });
    await waitFor(async () => !(await wis()).length, { what: 'cleared' });
    await page.click('.tabs button[data-tab="recent"]');
    const rows = () => page.$$eval('#recentList .recent', (els) => els.map((e) => ({ name: e.querySelector('.nm div').textContent, sub: e.querySelector('.nm div:last-child').textContent, known: e.querySelector('[data-a="contact"]').classList.contains('known'), call: e.querySelector('[data-a="call"]').title })));
    // the known number is named after one CRM lookup; the unknown one keeps its number
    const r = await waitFor(async () => { const r = await rows(); return r.some((x) => x.name === 'Sam Prospect' && x.known && /SMS campaign/.test(x.sub)) ? r : null; }, { what: 'CRM name resolved · rows: ' + JSON.stringify(await rows()) });
    const sam = r.find((x) => x.name === 'Sam Prospect' && x.known && /SMS campaign/.test(x.sub)), unk = r.find((x) => x.name === '+15550004444');
    expect(sam && sam.known && /SMS campaign/.test(sam.sub) && /\+15550002222/.test(sam.sub), 'named, linked, campaign shown: ' + JSON.stringify(sam));
    expect(unk && !unk.known, 'unknown number stays a number: ' + JSON.stringify(unk));
    expect(/Call back on SMS campaign/.test(sam.call), 'redial tooltip names the campaign');
    // redial → POST /users/api/calls on that call's campaign, not the Phone tab default
    let n = (await log()).length;
    await page.click(`#recentList .recent:has(.nm div:text-is("Sam Prospect")) [data-a="call"]`);
    let l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'redial' });
    expect(l.body.to === '+15550002222' && l.body.campaignId === 'c-sms', 'redial on the original campaign: ' + JSON.stringify(l.body));
    await clearIan();
    // 👤 on the known row opens the contact with its phones
    await page.click('.tabs button[data-tab="recent"]');
    await page.click(`#recentList .recent:has(.nm div:text-is("Sam Prospect")) [data-a="contact"]`);
    await waitFor(() => page.$eval('#cdTitle', (e) => e.textContent === 'Sam Prospect'), { what: 'contact dialog' });
    expect(/\+15550002222/.test(await page.$eval('#cdFields', (e) => e.textContent)), 'contact phone shown');
    await page.evaluate(() => document.querySelector('#cdlg').close());
    // 👤 on the unknown row → add contact → POST /data/api/types/contact → row renamed
    await page.click(`#recentList .recent:has(.nm div:text-is("+15550004444")) [data-a="contact"]`);
    await waitFor(() => page.$eval('#cadlg', (d) => d.open), { what: 'add dialog' });
    expect((await page.$eval('#caPhone', (e) => e.value)) === '+15550004444', 'phone prefilled');
    await page.fill('#caFirst', 'Nora'); await page.fill('#caLast', 'Newcomer');
    n = (await log()).length;
    await page.click('#caSave');
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/data/api/types/contact' && x.method === 'POST'), { what: 'contact create' });
    expect(l.body.firstName === 'Nora' && l.body.lastName === 'Newcomer' && l.body.phone === '+15550004444', 'create body: ' + JSON.stringify(l.body));
    await waitFor(async () => (await rows()).some((x) => x.name === 'Nora Newcomer' && x.known), { what: 'row renamed after adding' });
    expect((await ctl('state', null, 'GET')).contacts.some((c) => c.firstName === 'Nora'), 'contact exists in the CRM');
    // text-back from Recent uses that text's campaign (the personal inbox here)
    n = (await log()).length;
    await page.click(`#recentList .recent:has(.nm div:text-is("Nora Newcomer")) [data-a="text"]`);
    await waitFor(() => page.$eval('#smsTo', (e) => e.value === '+15550004444'), { what: 'text tab prefilled' });
    await page.fill('#smsBody', 'Hi Nora'); await page.click('#smsSend');
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/sms'), { what: 'text-back' });
    expect(l.body.campaignId === 'c-inbox-ian' && l.body.to === '+15550004444', 'text-back campaign: ' + JSON.stringify(l.body));
    await clearIan();
    // Phone tab: ＋ Add opens the same dialog prefilled from the dialer; search results open the contact
    await page.click('.tabs button[data-tab="phone"]');
    await page.fill('#dialNum', '5550007000');
    await page.click('#contactAdd');
    await waitFor(() => page.$eval('#cadlg', (d) => d.open), { what: 'add dialog from Phone tab' });
    expect((await page.$eval('#caPhone', (e) => e.value)) === '+15550007000', 'dialer number prefilled');
    await page.fill('#caFirst', 'Phil'); await page.fill('#caLast', 'Phone');
    n = (await log()).length;
    await page.click('#caSave');
    await waitFor(async () => find(await logSince(n), (x) => x.path === '/data/api/types/contact' && x.method === 'POST' && x.body.firstName === 'Phil'), { what: 'contact created from Phone tab' });
    await waitFor(() => page.$$eval('#contactList .contact', (els) => els.some((e) => /Phil Phone/.test(e.textContent))), { what: 'new contact listed in the search results' });
    await page.click('#contactList .contact [data-a="open"]');
    await waitFor(() => page.$eval('#cdTitle', (e) => e.textContent === 'Phil Phone'), { what: 'contact opened from the search list' });
    await page.evaluate(() => document.querySelector('#cdlg').close());
    await page.fill('#dialNum', '');
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('dialer type-ahead: extension, name or number finds teammates and CRM contacts; call or text from the list; same in the Text "To" field', async () => {
    await page.click('.tabs button[data-tab="phone"]');
    const hits = (which) => page.$$eval(`#${which}Hits .contact`, (els) => els.map((e) => ({ name: e.querySelector('.nm div').textContent, sub: e.querySelector('.nm div:last-child').textContent, acts: [...e.querySelectorAll('button')].map((b) => b.dataset.a) })));
    // extension digits → teammates whose extension starts with them (Ian himself hidden)
    await page.fill('#dialNum', '100');
    let h = await waitFor(async () => { const h = await hits('dial'); return h.length >= 3 ? h : null; }, { what: 'teammates by extension' });
    expect(h.every((x) => /ext 100\d/.test(x.sub)) && !h.some((x) => x.name === 'Ian Landau') && h.some((x) => x.name === 'Bob Baker'), 'extension matches: ' + JSON.stringify(h));
    // a name → the teammate, then CRM contacts
    await page.fill('#dialNum', 'Pat');
    h = await waitFor(async () => { const h = await hits('dial'); return h.some((x) => x.name === 'Pat Customer') ? h : null; }, { what: 'CRM contact by name' });
    expect(h.find((x) => x.name === 'Pat Customer').sub.includes('+15550001111') && h.find((x) => x.name === 'Pat Customer').acts.includes('text'), 'contact row with number and text button');
    // 📞 on a contact dials it (campaign default), remembers the contact on Recent
    let n = (await log()).length;
    await page.click(`#dialHits .contact:has(.nm div:text-is("Pat Customer")) [data-a="primary"]`);
    let l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'call from the list' });
    expect(l.body.to === '+15550001111' && l.body.campaignId === 'c-out', 'dialed the contact: ' + JSON.stringify(l.body));
    expect((await page.$eval('#dialNum', (e) => e.value)) === '' && await page.$eval('#dialHits', (e) => e.hidden), 'dialer cleared, list closed');
    await clearIan();
    await page.click('.tabs button[data-tab="phone"]');
    // 📞 on a teammate uses the user-call API
    await page.fill('#dialNum', 'Bob');
    await waitFor(async () => (await hits('dial')).some((x) => x.name === 'Bob Baker'), { what: 'teammate by name' });
    n = (await log()).length;
    await page.click(`#dialHits .contact:has(.nm div:text-is("Bob Baker")) [data-a="primary"]`);
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/users/u-bob/calls'), { what: 'call teammate' });
    expect(l.method === 'POST', 'teammate called through users/{id}/calls');
    await clearIan();
    // Text tab: the To field finds contacts (and teammates with a mobile), 💬 fills the number
    await page.click('.tabs button[data-tab="text"]');
    await page.fill('#smsTo', 'Sam');
    h = await waitFor(async () => { const h = await hits('sms'); return h.some((x) => x.name === 'Sam Prospect') ? h : null; }, { what: 'To-field contact hit' });
    await page.click(`#smsHits .contact:has(.nm div:text-is("Sam Prospect")) [data-a="primary"]`);
    expect((await page.$eval('#smsTo', (e) => e.value)) === '+15550002222', 'To filled from the contact');
    await page.fill('#smsTo', 'Bob');
    h = await waitFor(async () => { const h = await hits('sms'); return h.some((x) => x.name === 'Bob Baker') ? h : null; }, { what: 'teammate with a mobile in text mode' });
    expect(h.some((x) => x.name === 'Bob Baker' && /\+15550101002/.test(x.sub)) && !h.some((x) => x.name === 'Carol Chen'), 'only textable teammates listed: ' + JSON.stringify(h));
    await page.fill('#smsTo', '');
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('my status: the Team tab shows my own status with a picker; choosing one hits /users/api/status and presence follows', async () => {
    await page.click('.tabs button[data-tab="team"]');
    const row = await waitFor(() => page.$eval('#me .merow', (e) => ({ text: e.textContent, opts: [...e.querySelectorAll('#meStatus option')].map((o) => o.textContent) })), { what: 'me row' });
    expect(/Ian Landau/.test(row.text) && /Available/.test(row.text), 'shows me and my status: ' + row.text);
    expect(row.opts.includes('Available') && row.opts.includes('Lunch') && !row.opts.some((o) => /On Call|Logged out|Wrap/.test(o)), 'agent-selectable statuses only: ' + row.opts);
    const n = (await log()).length;
    await page.selectOption('#me #meStatus', 's-lunch');
    const l = await waitFor(async () => find(await logSince(n), (x) => /^\/users\/api\/status/.test(x.path) && x.method !== 'GET'), { what: 'status request' });
    expect(l.method === 'POST' && l.path === '/users/api/status' && l.body._id === 's-lunch' && l.body.status === 3 && l.body.name === 'Lunch', 'POST /users/api/status with the catalogue\'s status document: ' + JSON.stringify(l.body));
    await waitFor(() => page.$eval('#me .merow', (e) => /Lunch/.test(e.textContent) && e.querySelector('.dot.dnd')), { what: 'me row shows Lunch (code 3) from the session' });
    expect(/Status → Lunch/.test(await page.$eval('#ccLog', (e) => e.textContent)), 'logged');
    await page.selectOption('#me #meStatus', 's-avail');
    await waitFor(() => page.$eval('#me .merow', (e) => /Available/.test(e.textContent)), { what: 'back to Available' });
  });

  await test('supervise: a busy teammate\'s dialog shows their engagements and Listen / Whisper / Barge / Stop hit the supervisor endpoints', async () => {
    const wc = await ctl('workitem', { owner: 'u-carol', type: 'voice', name: 'Carol Caller', from: '+15550003030' });
    await page.click('#list .person[data-id="u-carol"] .name');
    await waitFor(() => page.$eval('#pdlg', (d) => d.open), { what: 'person dialog' });
    expect(await page.$eval('#pdSup', (e) => !e.hidden), 'Supervise section for a teammate on a call');
    await waitFor(() => page.$eval('#pdSupWis', (e) => /Carol Caller/.test(e.textContent)), { what: 'their engagement from supervisor/users/{id}/workitems' });
    let n = (await log()).length;
    await page.click('#pdSup button[data-sup="sup_listen"]');
    let l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/supervisor/users/u-carol/listen'), { what: 'listen' });
    expect(l.method === 'POST', 'POST listen');
    expect((await ctl('state', null, 'GET')).supervising.mode === 'listen', 'tenant now supervising');
    n = (await log()).length;
    await page.click('#pdSup button[data-sup="sup_stop"]');
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/supervisor' && x.method === 'DELETE'), { what: 'stop' });
    await page.evaluate(() => document.querySelector('#pdlg').close());
    await ctl('workitem/' + wc.workitemId, null, 'DELETE');
    // not offered for someone who is free
    await page.click('#list .person[data-id="u-bob"] .name');
    await waitFor(() => page.$eval('#pdlg', (d) => d.open), { what: 'dialog' });
    expect(await page.$eval('#pdSup', (e) => e.hidden), 'no Supervise for an available teammate');
    await page.evaluate(() => document.querySelector('#pdlg').close());
  });

  await test('right-click "Call … with XTelvoro" dials the selected number; keyboard shortcuts mute/hold the live call', async () => {
    let n = (await log()).length;
    await sw.evaluate(() => onMenu({ menuItemId: 'xt-call', selectionText: 'Call me at (555) 000-9090 today' }, { windowId: 1 }));
    let l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'dial from the context menu' });
    expect(l.body.to === '+15550009090', 'dialed the selected number: ' + JSON.stringify(l.body));
    await clearIan();
    await sw.evaluate(() => onMenu({ menuItemId: 'xt-text', selectionText: '555-000-8080' }, { windowId: 1 }));
    await waitFor(() => page.$eval('#smsTo', (e) => e.value === '+15550008080') , { what: 'text prefilled from the context menu' });
    await page.fill('#smsTo', '');
    // shortcuts act on the current account's live voice engagement
    await ctl('status', { user: 'u-ian', code: -3 });
    const w = await ctl('workitem', { owner: 'u-ian', type: 'voice', name: 'Pat Customer', from: '+15550001111' });
    await waitFor(async () => (await wis()).length === 1, { what: 'engagement' });
    n = (await log()).length;
    await sw.evaluate(() => onCommand('toggle-mute'));
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls/muteme' && x.method === 'GET'), { what: 'mute via shortcut' });
    expect(l.headers.deviceid === 'dev-u-ian', 'with the device id');
    await waitFor(async () => (await wis())[0].acts.includes('Unmute'), { what: 'card swapped to Unmute' });
    n = (await log()).length;
    await sw.evaluate(() => onCommand('toggle-hold'));
    await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/calls/${w.workitemId}/hold`), { what: 'hold via shortcut' });
    await clearIan(); await ctl('status', { user: 'u-ian', code: 0 });
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('a new inbound text raises a notification with Reply; Reply opens that conversation in the Text tab', async () => {
    await sw.evaluate(() => { globalThis.__notes = []; const orig = chrome.notifications.create.bind(chrome.notifications); globalThis.__origCreate = orig; chrome.notifications.create = (id, opts, cb) => { globalThis.__notes.push({ id, opts }); if (cb) cb(id); return Promise.resolve(id); }; });
    const sms = await ctl('workitem', { owner: 'u-ian', type: 'sms', name: 'Sam Prospect', from: '+15550002222', messages: [{ textMsg: 'Can you call me back?', fromId: '+15550002222', createdAt: Date.now() }] });
    const note = await waitFor(() => sw.evaluate(() => (globalThis.__notes || []).find((x) => /^xt-text:/.test(x.id)) || null), { what: 'text notification' });
    expect(/Text from Sam Prospect/.test(note.opts.title) && /call me back/.test(note.opts.message) && note.opts.buttons[0].title.includes('Reply'), 'notification content: ' + JSON.stringify(note.opts));
    await sw.evaluate(() => { chrome.notifications.create = globalThis.__origCreate; });
    // what the Reply button does: the pending hand-off → the panel opens that conversation
    const acc = (await local('currentAccount')).currentAccount;
    await page.evaluate((p) => chrome.storage.session.set({ pending: p }), { kind: 'text', account: acc, workitem: sms.workitemId, at: Date.now() });
    await waitFor(() => page.$eval('.tab[data-tab="text"]', (e) => !e.hidden) , { what: 'Text tab opened' });
    await waitFor(() => page.$eval('#thread', (e) => /call me back/.test(e.textContent)), { what: 'that conversation shown' });
    await clearIan();
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('Recent can load today\'s calls and texts from the server\'s history (☁), with duration and disposition', async () => {
    await ctl('history', [
      { workitemId: 'H-1', channelType: 'voice', type: 'InboundCall', fromAddress: '+15550004545', contact: { firstName: 'Hank', lastName: 'History' }, campaignId: 'c-out', createdAt: Date.now() - 3600000, connectedAt: Date.now() - 3600000, terminatedAt: Date.now() - 3600000 + 125000, dispositionName: 'Resolved' },
      { workitemId: 'H-2', channelType: 'sms', type: 'OutboundSms', toAddress: '+15550006767', campaignId: 'c-inbox-ian', createdAt: Date.now() - 7200000 },
    ]);
    await page.click('.tabs button[data-tab="recent"]');
    const n = (await log()).length;
    await page.click('#recentHistory');
    const l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/analytics/api/v1/types/workitems/history'), { what: 'history request' });
    expect(l.query.rangeType === 'today' && l.query.q === '*', 'rangeType=today&q=*: ' + JSON.stringify(l.query));
    const rows = await waitFor(() => page.$$eval('#recentList .recent', (els) => { const r = els.map((e) => ({ name: e.querySelector('.nm div').textContent, sub: e.querySelector('.nm div:last-child').textContent, cloud: !!e.querySelector('.ic.cloud') })); return r.some((x) => x.name === 'Hank History') ? r : null; }), { what: 'server rows' });
    const h = rows.find((x) => x.name === 'Hank History');
    expect(h.cloud && /2:05/.test(h.sub) && /Resolved/.test(h.sub) && /Outbound Sales/.test(h.sub), 'history row with duration, disposition, campaign: ' + JSON.stringify(h));
    expect(rows.some((x) => x.name === '+15550006767' && x.cloud), 'outbound text from history');
    await page.click('#recentHistory');
    await waitFor(() => page.$$eval('#recentList .recent', (els) => els.filter((e) => /Hank History/.test(e.textContent)).length === 1), { what: 'no duplicates on reload' });
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('scheduled calls: a schedule dials the next number on its campaign, hangs up after N s, dispositions, logs, and plans the next run', async () => {
    await ctl('wrapup', { on: true });                       // NCC-style: the hang-up leaves a wrap-up workitem to disposition
    await page.click('.tabs button[data-tab="phone"]');
    await page.click('#dialSched');
    await waitFor(() => page.$eval('#schdlg', (d) => d.open), { what: 'schedules dialog' });
    await page.click('#schNew');
    await page.fill('#schName', 'Load test');
    await page.fill('#schNumbers', '5550001001\n5550001002');
    await waitFor(() => page.$$eval('#schCampaign option', (o) => o.length > 1), { what: 'campaigns for the account' });
    await page.selectOption('#schCampaign', 'c-out');
    await page.fill('#schHang', '2');
    await page.selectOption('#schDispo', 'd-cb');
    await page.fill('#schEvery', '5'); await page.fill('#schCount', '3');
    await page.click('#schSave');
    const row = await waitFor(() => page.$eval('#schList .sch', (e) => /Load test/.test(e.textContent) ? e.textContent : null), { what: 'schedule listed' });
    expect(/2 numbers · every 5 min · 0\/3 runs · next/.test(row), 'plan summary: ' + row);
    const alarm = await sw.evaluate(async () => { const { schedules } = await chrome.storage.local.get('schedules'); return chrome.alarms.get('sched:' + schedules[0].id); });
    expect(alarm && alarm.scheduledTime > Date.now() - 5000, 'alarm planned: ' + JSON.stringify(alarm));
    // run one now
    let n = (await log()).length;
    await page.click('#schList .sch [data-a="run"]');
    let l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'scheduled dial' });
    expect(l.body.to === '+15550001001' && l.body.campaignId === 'c-out', 'first number on the chosen campaign: ' + JSON.stringify(l.body));
    const wi = (await ctl('state', null, 'GET')).workitems.find((w) => w.originalToAddress === '+15550001001');
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/calls/${wi.workitemId}/hangup`), { what: 'hang-up after 2 s', timeout: 15000 });
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/workitems/${wi.workitemId}/disposition`), { what: 'disposition after the hang-up', timeout: 15000 });
    expect(l.body.dispositionId === 'd-cb', 'dispositioned as Callback');
    await waitFor(() => page.$eval('#schLog', (e) => /✓ Load test · call \+15550001001/.test(e.textContent) && /✓ Load test · hangup/.test(e.textContent) && /✓ Load test · disposition/.test(e.textContent)), { what: 'run log' });
    await waitFor(() => page.$eval('#schList .sch', (e) => /1\/3 runs/.test(e.textContent) && /last ok/.test(e.textContent)), { what: 'run counted' });
    // second run rotates to the next number; after the cap the schedule switches itself off
    n = (await log()).length;
    await page.click('#schList .sch [data-a="run"]');
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'second dial' });
    expect(l.body.to === '+15550001002', 'rotated to the second number');
    await page.click('#schList .sch [data-a="run"]');
    await waitFor(() => page.$eval('#schList .sch', (e) => /3\/3 runs/.test(e.textContent) && /finished/.test(e.textContent) && !e.querySelector('[data-a="en"]').checked), { what: 'finished after the cap', timeout: 15000 });
    await page.evaluate(() => document.querySelector('#schdlg').close());
    await waitFor(async () => !(await ctl('state', null, 'GET')).workitems.some((w) => w.ownedById === 'u-ian' && /active|terminated/.test(w.state)) || true, { what: 'x' });
    await ctl('wrapup', { on: false });
    for (const w of (await ctl('state', null, 'GET')).workitems.filter((w) => w.ownedById === 'u-ian')) await ctl('workitem/' + w.workitemId, null, 'DELETE');
    await ctl('status', { user: 'u-ian', code: 0 });
    await waitFor(async () => !(await wis()).length, { what: 'cleared', timeout: 15000 });
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('failures are logged and copyable', async () => {
    const r = await send({ type: 'call-action', name: 'hold', ctx: { callId: 'WI-nope', workitem: 'WI-nope', deviceId: 'dev-u-ian' } });
    expect(r && r.ok === false && r.status === 500, 'failed action reports status: ' + JSON.stringify(r));
    await page.click('#gear');
    await waitFor(() => page.$eval('#sdlg', (d) => d.open), { what: 'settings' });
    const t = await page.$eval('#ccLog', (e) => e.textContent);
    expect(/✓/.test(t), 'log has successes');
    expect(await page.$eval('#ccCopyFail', (b) => !b.disabled), 'Copy failures available');
    await page.evaluate(() => document.querySelector('#sdlg').close());
  });

  await test('Piper is the default voice; its voice list and phonemizer work without the network', async () => {
    await page.click('#gear'); await waitFor(() => page.$eval('#sdlg', (d) => d.open), { what: 'settings' });
    expect((await page.$eval('#vProvider', (e) => e.value)) === 'piper', 'provider defaults to piper');
    expect(await page.$eval('#vPiper', (e) => !e.hidden) && await page.$eval('#vOpenai', (e) => e.hidden), 'Piper fields shown, others hidden');
    const opts = await waitFor(() => page.$$eval('#vPiperVoice option', (els) => els.length >= 1 ? els.map((e) => e.value) : null), { what: 'voice list' });
    expect(opts.includes('en_US-lessac-medium'), 'default voice listed');
    expect((await page.$eval('#vPiperVoice', (e) => e.value)) === 'en_US-lessac-medium', 'default voice selected');
    const st = await send({ type: 'piper-status' });
    expect(st && st.phase === 'idle' && st.ready === false, 'piper idle until first use: ' + JSON.stringify(st));
    const ids = await page.evaluate(async () => {
      const lib = await import(chrome.runtime.getURL('piper/piper-bundle.js'));
      return new Promise(async (resolve, reject) => {
        const mod = await lib.createPiperPhonemize({ print: (d) => resolve(JSON.parse(d).phoneme_ids), printErr: (m) => reject(new Error(m)), locateFile: (u) => u.endsWith('.wasm') ? chrome.runtime.getURL('piper/piper_phonemize.wasm') : u.endsWith('.data') ? chrome.runtime.getURL('piper/piper_phonemize.data') : u });
        mod.callMain(['-l', 'en-us', '--input', JSON.stringify([{ text: 'Hello from XTelvoro' }]), '--espeak_data', '/espeak-ng-data']);
      });
    });
    expect(Array.isArray(ids) && ids.length > 10, 'phonemizer produced ids: ' + (ids && ids.length));
    const ortOk = await page.evaluate(async () => { const m = await WebAssembly.compileStreaming(fetch(chrome.runtime.getURL('piper/ort/ort-wasm-simd.wasm'))); return !!m; });
    expect(ortOk, 'onnxruntime wasm compiles under the extension CSP');
    await page.evaluate(() => document.querySelector('#sdlg').close());
  });

  await test('Piper synthesis end to end: voice download → phonemizer → onnxruntime (wasm) → WAV, played by 🔈 Test', async () => {
    // ⚙ → Voice → Download voice (the mock stands in for Hugging Face)
    await page.click('#gear'); await waitFor(() => page.$eval('#sdlg', (d) => d.open), { what: 'settings' });
    await waitFor(() => page.$$eval('#vPiperVoice option', (els) => els.length > 0), { what: 'voice list' });
    await page.selectOption('#vPiperVoice', 'en_US-lessac-medium');
    const n = (await log()).length;
    await page.click('#vPiperGet');
    await waitFor(async () => find(await logSince(n), (x) => x.path.endsWith('en_US-lessac-medium.onnx')), { what: 'model download' });
    await waitFor(() => page.$eval('#vPiperGet', (b) => b.textContent === 'Installed'), { what: 'voice installed · state: ' + await page.$eval('#vPiperState', (e) => e.textContent) + ' · status: ' + JSON.stringify(await send({ type: 'piper-status' })) + ' · voices: ' + JSON.stringify(await send({ type: 'piper-voices' })) });
    const stored = await send({ type: 'piper-voices' });
    expect(stored.installed.includes('en_US-lessac-medium'), 'stored in OPFS: ' + JSON.stringify(stored.installed));
    await page.click('#vSave');
    await page.evaluate(() => document.querySelector('#sdlg').close());
    // 🔈 Test → voice-test → piper-say in the offscreen document
    await page.click('.tabs button[data-tab="phone"]');
    await page.fill('#sayText', 'Hello from XTelvoro');
    const r = await send({ type: 'voice-test', text: 'Hello from XTelvoro' });
    expect(r && r.ok, 'piper synthesised: ' + JSON.stringify(r && (r.error || { bytes: r.bytes, provider: r.provider, mime: r.mime })));
    expect(r.provider === 'piper' && r.mime === 'audio/wav' && r.bytes > 1000, 'WAV from the wasm runtime: ' + r.bytes + ' bytes');
    const st = await send({ type: 'piper-status' });
    expect(st.ready === true && st.voiceId === 'en_US-lessac-medium', 'session ready: ' + JSON.stringify(st));
    await page.click('#sayTest');
    await waitFor(() => page.$eval('#sayState', (e) => /playing here .*piper/.test(e.textContent)), { what: 'test playback state' });
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('voice: speaks into the call through the agent desktop tab (OpenAI-compatible provider against the mock)', async () => {
    const desk = await context.newPage();
    await desk.goto(origin + '/desktop');
    await waitFor(() => desk.$eval('#st', (e) => e.textContent === 'mic open'), { what: 'mock desktop mic' });
    await waitFor(() => desk.evaluate(() => window.__xtelvoroVoice && window.__xtelvoroVoice.hooked >= 1), { what: 'mic hooked by inject.js' });
    await page.click('#gear'); await waitFor(() => page.$eval('#sdlg', (d) => d.open), { what: 'settings' });
    await page.selectOption('#vProvider', 'openai');
    await page.fill('#vBase', origin + '/v1'); await page.fill('#vKey', 'test-key');
    await page.click('#vSave');
    await waitFor(async () => ((await local('voice')).voice || {}).provider === 'openai', { what: 'voice saved' });
    await page.evaluate(() => document.querySelector('#sdlg').close());
    await page.click('.tabs button[data-tab="phone"]');
    await page.fill('#sayText', 'Hello from the test');
    const n = (await log()).length;
    await page.click('#sayGo');
    const l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/v1/audio/speech'), { what: 'tts request · state: ' + await page.$eval('#sayState', (e) => e.textContent) + ' · voice-state: ' + JSON.stringify(await send({ type: 'voice-state' })) });
    expect(l.body.input === 'Hello from the test' && l.auth === 'Bearer test-key', 'tts body/auth');
    await waitFor(() => page.$eval('#sayState', (e) => /speaking into the call|done/.test(e.textContent)), { what: 'speaking state' });
    // the say box has customisable phrase buttons too
    expect((await page.$$('#sayPresets button')).length >= 3, 'phrase buttons');
    await desk.close();
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('scheduled call with a TTS script: waits for the connect, speaks each segment into the desktop tab, sends tones, ends the call when the script finishes', async () => {
    const desk = await context.newPage();
    await desk.goto(origin + '/desktop');
    await waitFor(() => desk.evaluate(() => window.__xtelvoroVoice && window.__xtelvoroVoice.hooked >= 1), { what: 'mic hooked by inject.js' });
    await page.click('.tabs button[data-tab="phone"]');
    await page.click('#dialSched');
    await waitFor(() => page.$eval('#schdlg', (d) => d.open), { what: 'schedules dialog' });
    await page.click('#schNew');
    expect(await page.$eval('#schScriptBox', (e) => !e.hidden), 'script box shown for calls');
    await page.selectOption('#schKind', 'sms');
    expect(await page.$eval('#schScriptBox', (e) => e.hidden), 'script box hidden for texts');
    await page.selectOption('#schKind', 'call');
    await page.fill('#schName', 'Script test');
    await page.fill('#schNumbers', '5550002001');
    await waitFor(() => page.$$eval('#schCampaign option', (o) => o.length > 1), { what: 'campaigns' });
    await page.selectOption('#schCampaign', 'c-out');
    await page.fill('#schScript', 'Hello, this is a test call to {number}.\n\n[pause 1]\n\n[tones 12]\n\nGoodbye at {time}.');
    await page.fill('#schScriptDelay', '0');
    expect(await page.$eval('#schEndAfter', (e) => e.checked), 'end-after-script is on by default');
    await page.fill('#schHang', '0');
    await page.click('#schSave');
    const row = await waitFor(() => schRow(page, 'Script test'), { what: 'schedule listed' });
    expect(/🗣 script → end/.test(row), 'summary shows the script and end-after: ' + row);
    const n = (await log()).length;
    await schClick(page, 'Script test', 'run');
    let l = await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'scheduled dial' });
    expect(l.body.to === '+15550002001', 'dialed the number');
    const wi = (await ctl('state', null, 'GET')).workitems.find((w) => w.originalToAddress === '+15550002001');
    const speech = await waitFor(async () => { const a = (await logSince(n)).filter((x) => x.path === '/v1/audio/speech'); return a.length >= 2 ? a : null; }, { what: async () => 'two spoken segments · run log: ' + await page.$eval('#schLog', (e) => e.textContent.split('\n').slice(0, 6).join(' | ')) + ' · voice-state: ' + JSON.stringify(await send({ type: 'voice-state' })), timeout: 30000 });
    expect(speech[0].body.input === 'Hello, this is a test call to +15550002001.', 'first segment with {number} filled: ' + speech[0].body.input);
    expect(/^Goodbye at \d+:\d\d/.test(speech[1].body.input), 'second segment with {time} filled: ' + speech[1].body.input);
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/calls/${wi.workitemId}/dtmf/12`), { what: 'tones sent' });
    expect(l.headers.deviceid === 'dev-u-ian', 'tones sent with the device id');
    l = await waitFor(async () => find(await logSince(n), (x) => x.path === `/users/api/calls/${wi.workitemId}/hangup`), { what: 'hang-up when the script ends', timeout: 20000 });
    const after = (await logSince(n)).filter((x) => x.path === '/v1/audio/speech' || /dtmf|hangup/.test(x.path)).map((x) => x.path.replace(/^.*\//, ''));
    expect(after.join(',') === 'speech,12,speech,hangup', 'speak → tones → speak → hang up, in order: ' + after.join(','));
    await waitFor(() => page.$eval('#schLog', (e) => /✓ Script test · connect/.test(e.textContent) && /✓ Script test · script .* 2 segments spoken/.test(e.textContent) && /✓ Script test · hangup/.test(e.textContent) ? true : null), { what: async () => 'run log · ' + await page.$eval('#schLog', (e) => e.textContent.split('\n').slice(0, 5).join(' | ')) });
    expect((await desk.evaluate(() => window.__xtelvoroVoice.plays)) === 2, 'desktop tab played both segments');
    await schClick(page, 'Script test', 'del');
    await waitFor(() => page.$eval('#schList', (e) => !/Script test/.test(e.textContent)), { what: 'schedule deleted' });
    await desk.close();
    await waitFor(async () => !(await wis()).length, { what: 'line clear', timeout: 15000 });
  });

  await test('random timeframe mode: N calls planned at random moments inside the window, at least the minimum gap apart', async () => {
    await page.click('#schNew');
    await page.fill('#schName', 'Random burst');
    await page.fill('#schNumbers', '5550003001, 5550003002');
    await waitFor(() => page.$$eval('#schCampaign option', (o) => o.length > 1), { what: 'campaigns' });
    await page.selectOption('#schCampaign', 'c-out');
    await page.fill('#schScript', '');
    await page.selectOption('#schMode', 'random');
    expect(await page.$eval('#schRandomRow', (e) => !e.hidden) && await page.$eval('#schIntervalRow', (e) => e.hidden), 'random row swaps in for the interval row');
    const toLocal = (t) => { const d = new Date(t); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
    const start = Date.now() + 120000, end = start + 3600000;
    await page.fill('#schStart', toLocal(start)); await page.fill('#schEnd', toLocal(end));
    await page.fill('#schTotal', '100'); await page.fill('#schGap', '30');
    await page.click('#schSave');
    const row = await waitFor(() => schRow(page, 'Random burst'), { what: 'schedule listed' });
    expect(/random, 100 in .* · 0\/\d+ done · next/.test(row), 'random summary: ' + row);
    const st = await sw.evaluate(async () => { const { schedules } = await chrome.storage.local.get('schedules'); const s = schedules.find((x) => x.name === 'Random burst'); return { plan: s.plan, next: s.next, alarm: await chrome.alarms.get('sched:' + s.id) }; });
    const plan = st.plan || [];
    expect(plan.length >= 90 && plan.length <= 100, 'about 100 slots planned (gap-limited): ' + plan.length);
    expect(plan.every((t, i) => !i || t >= plan[i - 1] + 30000), 'slots at least 30 s apart');
    expect(plan[0] >= start - 60000 && plan[plan.length - 1] <= end + 60000, 'slots inside the window');
    const spread = plan[plan.length - 1] - plan[0];
    expect(spread > 20 * 60000, 'slots spread across the hour, not bunched: ' + Math.round(spread / 60000) + ' min');
    expect(st.next === plan[0] && st.alarm && Math.abs(st.alarm.scheduledTime - plan[0]) < 1000, 'first alarm at the first slot');
    // a manual run does not use up a planned slot
    const n = (await log()).length;
    await schClick(page, 'Random burst', 'run');
    await waitFor(async () => find(await logSince(n), (x) => x.path === '/users/api/calls' && x.method === 'POST'), { what: 'manual run dials' });
    const st2 = await sw.evaluate(async () => { const { schedules } = await chrome.storage.local.get('schedules'); const s = schedules.find((x) => x.name === 'Random burst'); return { planIndex: s.planIndex || 0, next: s.next, runs: s.runs }; });
    expect(st2.planIndex === 0 && st2.next === plan[0] && st2.runs === 1, 'plan untouched by the manual run: ' + JSON.stringify(st2));
    await schClick(page, 'Random burst', 'del');
    await waitFor(() => page.$eval('#schList', (e) => !/Random burst/.test(e.textContent)), { what: 'schedule deleted' });
    await page.evaluate(() => document.querySelector('#schdlg').close());
    for (const w of (await ctl('state', null, 'GET')).workitems.filter((w) => w.ownedById === 'u-ian')) await ctl('workitem/' + w.workitemId, null, 'DELETE');
    await waitFor(async () => !(await wis()).length, { what: 'cleared', timeout: 15000 });
    await page.click('.tabs button[data-tab="team"]');
  });

  await test('second account: picker appears, the list follows the selected account, engagements from both are shown and controlled with the right login', async () => {
    await page.click('#gear'); await waitFor(() => page.$eval('#sdlg', (d) => d.open), { what: 'settings' });
    expect((await page.$$('#sdAccounts .acct')).length === 1, 'one account listed');
    await page.click('#addAccount');
    await waitFor(() => page.$eval('#setup', (e) => !e.hidden), { what: 'setup form' });
    expect((await page.$eval('#setupTitle', (e) => e.textContent)) === 'Add account', 'Add account title');
    expect(await page.$eval('#setupCancel', (e) => !e.hidden), 'Cancel available');
    await addAccountViaForm(page, { label: 'Demo B', user: 'bob@demo.test', pass: 'pw-bob', host: origin2 });
    await waitFor(() => page.$eval('#acctbar', (e) => !e.hidden), { what: 'account picker' });
    const opts = await page.$$eval('#acctSel option', (els) => els.map((e) => e.textContent));
    expect(opts.length === 2 && opts[0].startsWith('Demo A') && opts[1].startsWith('Demo B'), 'two accounts in the picker: ' + opts);
    const acc = await local(['accounts', 'currentAccount']);
    expect(acc.accounts.length === 2 && acc.currentAccount === acc.accounts[1].id, 'new account is current');
    const rb = await waitFor(async () => { const r = await rows(); return r.length >= 3 && !r.some((x) => x.id === 'u-bob') ? r : null; }, { what: 'Bob\'s view (Bob hidden)' });
    expect(rb.some((x) => x.id === 'u-ian'), 'Ian visible from Bob\'s account');
    await page.selectOption('#acctSel', acc.accounts[0].id);
    await waitFor(async () => { const r = await rows(); return r.length >= 3 && !r.some((x) => x.id === 'u-ian') && r.some((x) => x.id === 'u-bob'); }, { what: 'back to Ian\'s view' });
    // an engagement on Bob's login shows up while Ian is selected, tagged with the account
    await ctl('status', { user: 'u-bob', code: -3 }, 'POST', origin2);
    const wb = await ctl('workitem', { owner: 'u-bob', type: 'voice', name: 'Bob Caller', from: '+15550007777' }, 'POST', origin2);
    const w = await waitFor(async () => { const w = await wis(); return w.find((x) => x.who.includes('Bob Caller')) ? w : null; }, { what: 'Bob\'s engagement' });
    expect(w.find((x) => x.who.includes('Bob Caller')).tag === 'Demo B', 'account tag on the card');
    const n = (await log(origin2)).length;
    await page.click('#wiList .wi button[data-act="hold"]');
    const l = await waitFor(async () => find(await logSince(n, origin2), (x) => x.path === `/users/api/calls/${wb.workitemId}/hold`), { what: 'hold on Bob\'s call (second tenant)' });
    expect(l.user === 'u-bob' && l.headers.deviceid === 'dev-u-bob', 'hold sent with Bob\'s token and device');
    await waitFor(() => page.$eval('#ccLog', (e) => /\[Demo B\] Hold/.test(e.textContent) ? true : null), { what: 'log line naming the account · log: ' + (await page.$eval('#ccLog', (e) => e.textContent.split('\n')[0])) });
    await ctl('workitem/' + wb.workitemId, null, 'DELETE', origin2); await ctl('status', { user: 'u-bob', code: 0 }, 'POST', origin2);
  });

  await test('two apps: speech goes to the desktop tab of the app the engagement\'s account logs in to', async () => {
    const deskA = await context.newPage(); await deskA.goto(origin + '/desktop');
    const deskB = await context.newPage(); await deskB.goto(origin2 + '/desktop');
    for (const d of [deskA, deskB]) await waitFor(() => d.evaluate(() => window.__xtelvoroVoice && window.__xtelvoroVoice.hooked >= 1), { what: 'mic hooked' });
    await ctl('status', { user: 'u-ian', code: -3 }); await ctl('status', { user: 'u-bob', code: -3 }, 'POST', origin2);
    const wa = await ctl('workitem', { owner: 'u-ian', type: 'voice', name: 'A Caller', from: '+15550001001' });
    const wb = await ctl('workitem', { owner: 'u-bob', type: 'voice', name: 'B Caller', from: '+15550002002' }, 'POST', origin2);
    await waitFor(async () => (await wis()).length === 2, { what: 'both engagements' });
    const plays = () => Promise.all([deskA, deskB].map((d) => d.evaluate(() => window.__xtelvoroVoice.plays)));
    // select B's card, speak → B's app tab
    await page.click(`#wiList .wi:has(.meta:text-matches("#${wb.workitemId.slice(-6)}")) .wicon`);
    await page.click('.tabs button[data-tab="phone"]');
    await page.fill('#sayText', 'Hello B'); await page.click('#sayGo');
    await waitFor(async () => (await plays())[1] === 1, { what: 'B\'s desktop played' });
    expect((await plays())[0] === 0, 'A\'s desktop silent');
    expect(/speaking into the call/.test(await page.$eval('#sayState', (e) => e.textContent)), 'state line');
    // select A's card, speak → A's app tab
    await page.click(`#wiList .wi:has(.meta:text-matches("#${wa.workitemId.slice(-6)}")) .wicon`);
    await page.fill('#sayText', 'Hello A'); await page.click('#sayGo');
    await waitFor(async () => (await plays())[0] === 1, { what: 'A\'s desktop played' });
    expect((await plays())[1] === 1, 'B\'s desktop not played again');
    // the hook status in settings names the app of the current account
    await page.click('#gear'); await waitFor(() => page.$eval('#sdlg', (d) => d.open), { what: 'settings' });
    const hook = await waitFor(() => page.$eval('#voiceHook', (e) => /detected/.test(e.textContent) ? e.textContent : null), { what: 'hook line' });
    expect(/microphone hooked/.test(hook) && /Other desktop tabs seen/.test(hook), 'per-app hook status: ' + hook);
    await page.evaluate(() => document.querySelector('#sdlg').close());
    await page.click('.tabs button[data-tab="team"]');
    await deskA.close(); await deskB.close();
    await ctl('workitem/' + wa.workitemId, null, 'DELETE'); await ctl('workitem/' + wb.workitemId, null, 'DELETE', origin2);
    await ctl('status', { user: 'u-ian', code: 0 }); await ctl('status', { user: 'u-bob', code: 0 }, 'POST', origin2);
    await waitFor(async () => !(await wis()).length, { what: async () => 'cleared · cards: ' + JSON.stringify(await wis()) + ' · engine: ' + JSON.stringify(Object.fromEntries(Object.entries((await send({ type: 'get-team' })).teams).map(([k, v]) => [k, { on_call: v.me && v.me.on_call, wis: v.me && v.me.workitems.map((x) => x.id), age: Date.now() - v.at }]))) + ' · session: ' + JSON.stringify(await page.evaluate(async () => { const r = await chrome.storage.session.get('teams'); return Object.fromEntries(Object.entries(r.teams || {}).map(([k, v]) => [k, { wis: v.me && v.me.workitems.map((x) => x.id), age: Date.now() - v.at }])); })) + ' · err: ' + JSON.stringify(await page.evaluate(() => window.__lastErr || null)) + ' · health: ' + JSON.stringify(Object.fromEntries(Object.entries(await send({ type: 'get-health', all: true })).map(([k, v]) => [k, { running: v.running, upd: Date.now() - v.last_update, raw: (v.active_workitems || []).map((x) => x.workitemId), rec: (v.reconnects || []).length, err: v.error, werr: v.workitems_error }]))) + ' · ids: ' + wa.workitemId + '/' + wb.workitemId + ' · mock1: ' + JSON.stringify((await ctl('state', null, 'GET')).workitems.map((w) => w.workitemId)) + ' · mock2: ' + JSON.stringify((await ctl('state', null, 'GET', origin2)).workitems.map((w) => w.workitemId)) + ' · log1 tail: ' + JSON.stringify((await log()).slice(-12).map((x) => (x.t ? new Date(x.t).toISOString().slice(14, 23) + ' ' : '') + x.method + ' ' + x.path + ' ' + (x.user || '') + ' ' + JSON.stringify(x.returned ?? x.had ?? ''))) + ' · log2 tail: ' + JSON.stringify((await log(origin2)).slice(-4).map((x) => x.method + ' ' + x.path + ' ' + (x.user || '') + ' ' + JSON.stringify(x.returned || ''))), timeout: 15000 });
  });

  await test('accounts settings: disable stops that login; remove deletes it and hides the picker', async () => {
    await page.click('#gear'); await waitFor(() => page.$eval('#sdlg', (d) => d.open), { what: 'settings' });
    const n0 = (await page.$$('#sdAccounts .acct')).length; expect(n0 === 2, 'two accounts listed');
    await page.click('#sdAccounts .acct:nth-child(2) input[data-a="en"]');
    await waitFor(async () => { const h = await send({ type: 'get-health', all: true }); const ids = Object.keys(h || {}); return ids.length === 1; }, { what: 'one engine left' });
    await waitFor(() => page.$eval('#sdAccounts .acct:nth-child(2) .small', (e) => /off/.test(e.textContent)), { what: 'row shows off' });
    await page.click('#sdAccounts .acct:nth-child(2) button[data-a="del"]');
    await waitFor(() => page.$$eval('#sdAccounts .acct', (els) => els.length === 1), { what: 'one account' });
    await page.evaluate(() => document.querySelector('#sdlg').close());
    await waitFor(() => page.$eval('#acctbar', (e) => e.hidden), { what: 'picker hidden' });
    expect((await local('accounts')).accounts.length === 1, 'account removed from storage');
  });

  await test('up to 8 accounts: the ninth is refused', async () => {
    const { accounts } = await local('accounts');
    const many = accounts.concat(Array.from({ length: 7 }, (_, i) => Object.assign({}, accounts[0], { id: 'x' + i, label: 'X' + i, enabled: false })));
    await page.evaluate((a) => chrome.storage.local.set({ accounts: a }), many);
    await page.click('#gear'); await waitFor(() => page.$$eval('#sdAccounts .acct', (els) => els.length === 8), { what: '8 accounts' });
    expect(await page.$eval('#addAccount', (b) => b.disabled), 'Add account disabled at 8');
    await page.evaluate(() => document.querySelector('#sdlg').close());
    await page.evaluate((a) => chrome.storage.local.set({ accounts: a }), accounts);
    await waitFor(async () => (await local('accounts')).accounts.length === 1, { what: 'restored' });
  });

  await test('updates: "Update now" saves the source, checks it and downloads the newer build', async () => {
    await page.click('#gear'); await waitFor(() => page.$eval('#sdlg', (d) => d.open), { what: 'settings' });
    expect((await page.$eval('#upNow', (e) => e.textContent)) === 'Update now', 'button is "Update now"');
    expect(!(await page.$('#upSave')), 'old Save source button gone');
    await page.fill('#updateUrl', origin + '/updates/latest.json');
    const n = (await log()).length;
    await page.click('#upNow');
    await waitFor(async () => find(await logSince(n), (x) => x.path === '/updates/latest.json'), { what: 'latest.json fetched' });
    await waitFor(() => page.$eval('#upTitle', (e) => e.textContent === 'XTelvoro 9.9.9 is available'), { what: 'banner' });
    await waitFor(async () => find(await logSince(n), (x) => x.path === '/updates/XTelvoro-Browser-Extension-9.9.9.zip'), { what: 'zip downloaded', timeout: 20000 });
    expect((await local('updateUrl')).updateUrl === origin + '/updates/latest.json', 'source persisted');
    await page.evaluate(() => document.querySelector('#sdlg').close());
    for (const p of context.pages()) if (p.url().startsWith('chrome://extensions')) await p.close();
  });

  await test('in-place update: the release zip is unpacked into the install folder (OPFS stand-in), manifest last and read back', async () => {
    const rel = path.join(ROOT, 'releases');
    const zips = fs.readdirSync(rel, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => fs.readdirSync(path.join(rel, d.name)).filter((f) => /^XTelvoro-Browser-Extension-.*\.zip$/.test(f)).map((f) => path.join(rel, d.name, f)));
    expect(zips.length > 0, 'a built release zip under releases/');
    const zipPath = zips.sort().pop();
    await ctl('latest', { zipPath });
    const r = await page.evaluate(async (url) => {
      const buf = await (await fetch(url)).arrayBuffer();
      const root = await navigator.storage.getDirectory(); const dir = await root.getDirectoryHandle('xt-install-test', { create: true });
      const seen = []; const mf = await installZipInto(dir, buf, (n, t, name) => seen.push(name));
      const back = JSON.parse(await (await (await dir.getFileHandle('manifest.json')).getFile()).text());
      const piper = await dir.getDirectoryHandle('piper');
      const bundle = await (await piper.getFileHandle('piper-bundle.js')).getFile();
      const ort = await (await (await piper.getDirectoryHandle('ort')).getFileHandle('ort-wasm-simd.wasm')).getFile();
      const bg = await (await (await dir.getFileHandle('background.js')).getFile()).text();
      return { v: mf.version, backV: back.version, name: back.name, files: seen.length, last: seen[seen.length - 1], bundle: bundle.size, ort: ort.size, bgOk: bg.includes('XTelvoro'), bytes: buf.byteLength };
    }, origin + '/updates/XTelvoro-Browser-Extension-9.9.9.zip');
    expect(r.bytes > 10_000_000, 'real release zip served: ' + r.bytes);
    expect(r.name === 'XTelvoro' && r.backV === r.v, 'manifest written and read back: ' + JSON.stringify(r));
    expect(r.last === 'manifest.json' && r.files > 20, 'manifest.json written last of ' + r.files);
    expect(r.bundle > 300_000 && r.ort > 10_000_000 && r.bgOk, 'binary and text files intact: ' + JSON.stringify(r));
    // a zip that is not XTelvoro, or not flat, is refused before anything is written
    const bad = await page.evaluate(async () => { const root = await navigator.storage.getDirectory(); const dir = await root.getDirectoryHandle('xt-bad', { create: true }); try { await installZipInto(dir, new Uint8Array([80, 75, 5, 6, ...new Array(18).fill(0)]).buffer); return 'accepted'; } catch (e) { return e.message; } });
    expect(/manifest\.json/.test(bad), 'empty zip refused: ' + bad);
  });

  await test('update check: a stale CDN copy is outrun by the mirror (GitHub API for raw sources); the newer version wins', async () => {
    // the source says 9.9.9 (cached), the mirror already has 9.9.10
    await ctl('mirror', { version: '9.9.10', zip: 'XTelvoro-Browser-Extension-9.9.10.zip', notes: 'fresh' });
    await page.evaluate((m) => chrome.storage.local.set({ updateMirror: m }), origin + '/updates/mirror.json');
    const info = await send({ type: 'check-update' });
    expect(info && info.latest === '9.9.10' && info.source === 'mirror' && info.available, 'mirror version used: ' + JSON.stringify(info));
    // mirror older or broken → source wins, no error surfaced
    await ctl('mirror', { version: '0.0.1' });
    const info2 = await send({ type: 'check-update' });
    expect(info2.latest === '9.9.9' && info2.source === 'source', 'older mirror ignored: ' + JSON.stringify(info2));
    await page.evaluate(() => chrome.storage.local.set({ updateMirror: 'http://127.0.0.1:1/nowhere.json' }));
    const info3 = await send({ type: 'check-update' });
    expect(info3.latest === '9.9.9' && !info3.error && info3.mirrorError, 'unreachable mirror ignored: ' + JSON.stringify(info3));
    await page.evaluate(() => chrome.storage.local.remove('updateMirror'));
    // the raw GitHub mapping itself
    const m = await sw.evaluate(() => updateMirrorFor('https://raw.githubusercontent.com/ilandau-demo/xtelvoro/main/releases/latest.json'));
    expect(m && m.url === 'https://api.github.com/repos/ilandau-demo/xtelvoro/contents/releases/latest.json?ref=main' && m.origin === 'https://api.github.com/*', 'raw → API mapping: ' + JSON.stringify(m));
    expect((await sw.evaluate(() => updateMirrorFor('https://example.com/latest.json'))) === null, 'no mirror for other hosts');
  });

  await test('install page (a tab): has the folder picker API, shows the latest version and installs into a chosen folder', async () => {
    const ip = await context.newPage();
    await ip.goto(`chrome-extension://${extId}/install.html?install=1`);
    expect(await ip.evaluate(() => typeof window.showDirectoryPicker === 'function'), 'folder picker available in a tab');
    await waitFor(() => ip.$eval('#latestVer', (e) => e.textContent === '9.9.9'), { what: 'latest version shown after the auto-check' });
    expect(/choose the folder first/.test(await ip.$eval('#install', (b) => b.textContent)), 'install disabled until a folder is chosen');
    // stand in for the picker with an OPFS folder, as the page would store it
    await ip.evaluate(async () => { const root = await navigator.storage.getDirectory(); const d = await root.getDirectoryHandle('xt-page-install', { create: true }); await idbSet('extDir', d); await chrome.storage.local.set({ installDirName: 'xt-page-install:' + Date.now() }); });
    await ip.reload();
    await waitFor(() => ip.$eval('#dirName', (e) => e.textContent === 'xt-page-install'), { what: 'folder remembered' });
    await waitFor(() => ip.$eval('#install', (b) => !b.disabled && /Install 9\.9\.9 into xt-page-install/.test(b.textContent)), { what: 'install enabled' });
    await ip.evaluate(() => { chrome.runtime.reload = () => { window.__reloaded = true; }; });
    await ip.click('#install');
    await waitFor(() => ip.$eval('#progress', (e) => /Installed .* into xt-page-install/.test(e.textContent) ? e.textContent : null), { what: 'installed from the page', timeout: 30000 });
    await waitFor(() => ip.evaluate(() => window.__reloaded === true), { what: 'extension reload requested' });
    const v = await ip.evaluate(async () => { const root = await navigator.storage.getDirectory(); const d = await root.getDirectoryHandle('xt-page-install'); return JSON.parse(await (await (await d.getFileHandle('manifest.json')).getFile()).text()).version; });
    expect(/^\d+\.\d+\.\d+$/.test(v), 'manifest written: ' + v);
    await ip.evaluate(() => idbSet('extDir', undefined));
    await ip.close();
  });

  await test('options page loads with the status rules and the statuses seen on the tenant', async () => {
    const op = await context.newPage();
    await op.goto(`chrome-extension://${extId}/options.html`);
    expect((await op.title()).startsWith('XTelvoro'), 'options title');
    const rules = JSON.parse(await op.$eval('#rules', (e) => e.value));
    expect(Array.isArray(rules) && rules.length > 3, 'rules editor filled');
    await waitFor(() => op.$eval('#seen', (e) => /Available/.test(e.textContent)), { what: 'statuses seen' });
    await op.close();
  });

  await test('badge/title name the product and the live state', async () => {
    const title = await sw.evaluate(() => chrome.action.getTitle({}));
    expect(/^XTelvoro/.test(title) && /people/.test(title), 'action title: ' + title);
  });

  await context.close();
  m.server.close(); m2.server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  for (const f of failed) console.log(`\nFAILED: ${f.name}\n${f.error}`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
