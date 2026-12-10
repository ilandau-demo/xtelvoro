// install.js — the install page (a normal tab): pick the install folder, install a release in place.
const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
let dir = null, info = null;

async function refresh() {
  dir = await installDir();
  $('#curVer').textContent = chrome.runtime.getManifest().version;
  $('#forget').hidden = !dir;
  if (!dir) { $('#dirName').textContent = 'not set'; $('#dirInfo').textContent = ''; }
  else {
    const perm = await dir.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
    const mf = perm === 'granted' ? await readManifestIn(dir) : null;
    $('#dirName').textContent = dir.name;
    $('#dirInfo').textContent = mf ? `· XTelvoro ${mf.version} on disk` : perm !== 'granted' ? '· access is confirmed when you install' : '· no manifest.json in it yet';
  }
  const { updateInfo } = await chrome.storage.local.get('updateInfo'); info = updateInfo || null;
  $('#latestVer').textContent = info && info.latest ? info.latest : '?';
  $('#latestNote').textContent = info ? (info.error ? info.error : info.available ? (info.notes || '') : 'up to date') : 'not checked yet';
  const can = !!(dir && info && info.available && info.zip);
  $('#install').disabled = !can;
  $('#install').textContent = can ? `Install ${info.latest} into ${dir.name}` : (dir ? 'Install (nothing newer)' : 'Install (choose the folder first)');
  $('#download').disabled = !(info && info.available);
}
$('#pick').addEventListener('click', async () => {
  if (typeof window.showDirectoryPicker !== 'function') { $('#progress').innerHTML = '<span class="bad">This browser has no folder picker.</span>'; return; }
  let h;
  try { h = await window.showDirectoryPicker({ id: 'xtelvoro-install', mode: 'readwrite' }); } catch (e) { if (e && e.name !== 'AbortError') $('#progress').textContent = 'Folder picker: ' + e.message; return; }
  const chk = await checkInstallDir(h);
  if (!chk.ok) { $('#progress').innerHTML = '<span class="bad">' + chk.error + '</span>'; return; }
  await idbSet('extDir', h);
  await chrome.storage.local.set({ installDirName: h.name + ':' + Date.now() });     // nudges the side panel to re-read
  $('#progress').innerHTML = `<span class="ok">Install folder set${chk.manifest ? ` (XTelvoro ${chk.manifest.version} on disk)` : ' (empty — load it unpacked on chrome://extensions)'}.</span>`;
  await refresh();
});
$('#forget').addEventListener('click', async () => { await idbSet('extDir', undefined); await chrome.storage.local.set({ installDirName: '' }); $('#progress').textContent = ''; refresh(); });
$('#check').addEventListener('click', async () => {
  $('#progress').textContent = 'Checking…';
  const r = await chrome.runtime.sendMessage({ type: 'check-update' }).catch((e) => ({ error: String(e) }));
  $('#progress').textContent = r && r.error ? 'Check failed: ' + r.error : (r && r.available ? `${r.latest} is available.` : 'Up to date.');
  await refresh();
});
$('#download').addEventListener('click', async () => { const r = await chrome.runtime.sendMessage({ type: 'download-update' }).catch((e) => ({ ok: false, error: String(e) })); $('#progress').textContent = r && r.ok ? 'Downloaded — drop the zip onto chrome://extensions.' : 'Download failed: ' + (r && r.error); });
$('#install').addEventListener('click', async () => {
  if (!dir || !info || !info.available) return;
  let ok = false; try { ok = (await dir.requestPermission({ mode: 'readwrite' })) === 'granted'; } catch (e) { $('#progress').textContent = 'Permission: ' + e.message; }
  if (!ok) { $('#progress').innerHTML = '<span class="bad">Chrome did not allow writing to the folder — click Install again and choose Allow.</span>'; return; }
  $('#install').disabled = true;
  try {
    const mf = await installRelease(dir, info, (t) => { $('#progress').textContent = t; });
    $('#progress').innerHTML = `<span class="ok">Installed ${mf.version} into ${dir.name}. Reloading XTelvoro — reopen the side panel.</span>`;
    setTimeout(() => chrome.runtime.reload(), 1500);
  } catch (e) {
    $('#progress').innerHTML = '<span class="bad">Install failed: ' + (e.message || e) + ' — use "Download zip instead".</span>';
    $('#install').disabled = false;
  }
});
refresh().then(async () => {
  if (params.get('install') === '1') { await $('#check').click(); if (!dir) $('#pick').focus(); else $('#install').focus(); }
});
