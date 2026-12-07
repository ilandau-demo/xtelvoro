// screenshots.js — renders the Web Store screenshots (1280×800) from the real
// extension running against the mock tenant. Output: webstore/screenshot-*.png
//   node tests/screenshots.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const mock = require('./mock_thrio');
const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const m = await mock.start(0); const origin = m.origin;
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'xtelvoro-shot-ext-'));
  fs.cpSync(path.join(ROOT, 'extension'), ext, { recursive: true });
  const mf = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  mf.host_permissions = [origin + '/*', 'http://127.0.0.1/*'];
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(mf));
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'xtelvoro-shot-profile-')), {
    channel: 'chromium', headless: true, viewport: { width: 400, height: 760 }, deviceScaleFactor: 2,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const id = new URL(sw.url()).host;
  const ctl = (p, body, method = 'POST') => fetch(origin + '/__test/' + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  // two accounts straight into storage
  const page = await ctx.newPage(); page.on('dialog', (d) => d.accept());
  await page.goto(`chrome-extension://${id}/sidepanel.html`);
  await page.evaluate((o) => chrome.storage.local.set({
    accounts: [
      { id: 'a1', label: 'Sales demo', enabled: true, authHost: o, username: 'ian@demo.test', password: 'pw-ian', hide: [], transport: 'poll', pollSec: 2, sessionLogin: true },
      { id: 'a2', label: 'Support demo', enabled: true, authHost: o, username: 'bob@demo.test', password: 'pw-bob', hide: [], transport: 'poll', pollSec: 2, sessionLogin: true },
    ], currentAccount: 'a1', teamFavs: { 'u-carol': 1 }, teamGroups: { g1: { name: 'Escalations', members: ['u-dave', 'u-erin'] } }, teamPrefs: { view: 'status', myName: 'Ian' },
  }), origin);
  await page.reload();
  await ctl('status', { user: 'u-erin', code: 0 }); await ctl('status', { user: 'u-dave', code: 3 });
  await page.waitForFunction(() => document.querySelectorAll('#list .person').length >= 3, null, { timeout: 15000 });
  await sleep(500);
  await page.screenshot({ path: path.join(os.tmpdir(), 'xt-shot-team.png') });

  // on a call with two engagements + one on the other account
  await ctl('status', { user: 'u-ian', code: -3 }); await ctl('status', { user: 'u-bob', code: -3 });
  await ctl('workitem', { owner: 'u-ian', type: 'voice', name: 'Pat Customer', from: '+15550001111', contactId: 'ct-1' });
  await ctl('workitem', { owner: 'u-ian', type: 'sms', name: 'Sam Prospect', from: '+15550002222', messages: [{ textMsg: 'Hi, can you call me back this afternoon?', fromId: '+15550002222', createdAt: Date.now() - 120000 }] });
  await ctl('workitem', { owner: 'u-bob', type: 'voice', name: 'Taylor Account', from: '+15550003333' });
  await page.waitForFunction(() => document.querySelectorAll('#wiList .wi').length >= 3, null, { timeout: 15000 });
  await page.click('.tabs button[data-tab="phone"]');
  await page.fill('#sayText', 'Thanks for holding — I have your order details here.');
  await sleep(400);
  await page.screenshot({ path: path.join(os.tmpdir(), 'xt-shot-call.png') });
  await ctx.close(); m.server.close();

  // compose 1280×800 frames
  const browser = await chromium.launch();
  const icon = fs.readFileSync(path.join(ROOT, 'extension/icons/128.png')).toString('base64');
  for (const [name, file, title, lines] of [
    ['screenshot-1-team-1280x800.png', 'xt-shot-team.png', 'Live team presence from your own NCC login', ['Available · on a call · unavailable · offline, live from the ACD', 'Pinned people, custom groups, alert rules, call a teammate', 'Up to 8 accounts in one panel']],
    ['screenshot-2-call-1280x800.png', 'xt-shot-call.png', 'Your engagements, with call control', ['Hold, mute, transfer, warm transfer, conference, record, tones, wrap-up', 'Texts and calls across every account, tagged by account', 'Type it and the caller hears it — free Piper voice built in']],
  ]) {
    const img = fs.readFileSync(path.join(os.tmpdir(), file)).toString('base64');
    const html = `<!doctype html><html><body style="margin:0;width:1280px;height:800px;background:linear-gradient(135deg,#0f172a,#1e3a8a);font-family:Segoe UI,Inter,Arial,sans-serif;color:#fff;overflow:hidden">
      <div style="position:absolute;left:60px;top:60px;width:560px">
        <div style="display:flex;align-items:center;gap:16px"><img src="data:image/png;base64,${icon}" style="width:56px;height:56px;border-radius:12px"><div style="font-size:30px;font-weight:700">XTelvoro</div></div>
        <div style="font-size:36px;font-weight:700;line-height:1.15;margin-top:36px">${title}</div>
        <ul style="font-size:20px;line-height:1.5;margin-top:28px;padding-left:22px;color:#dbeafe">${lines.map((l) => `<li style="margin-bottom:10px">${l}</li>`).join('')}</ul>
        <div style="font-size:16px;color:#93c5fd;margin-top:40px">For Nextiva Contact Center (Thrio) · no desktop app</div>
      </div>
      <img src="data:image/png;base64,${img}" style="position:absolute;right:80px;top:40px;width:380px;height:722px;border-radius:14px;box-shadow:0 30px 60px rgba(0,0,0,.5);background:#fff">
    </body></html>`;
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    await p.setContent(html); await sleep(200);
    await p.screenshot({ path: path.join(ROOT, 'webstore', name) });
    await p.close();
    console.log('wrote webstore/' + name);
  }
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
