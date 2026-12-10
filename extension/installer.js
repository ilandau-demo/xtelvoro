// installer.js — shared by the side panel and install.html: the install folder
// (a File System Access directory handle kept in IndexedDB), a zip reader and
// the in-place writer. Chrome only exposes the folder picker in a normal tab
// (not in the side panel), so install.html does the picking and the writing.
const IDB = { name: 'xtelvoro', store: 'handles' };
function idbOpen() { return new Promise((res, rej) => { const r = indexedDB.open(IDB.name, 1); r.onupgradeneeded = () => r.result.createObjectStore(IDB.store); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function idbGet(k) { const db = await idbOpen(); return new Promise((res, rej) => { const t = db.transaction(IDB.store).objectStore(IDB.store).get(k); t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error); }); }
async function idbSet(k, v) { const db = await idbOpen(); return new Promise((res, rej) => { const t = db.transaction(IDB.store, 'readwrite').objectStore(IDB.store); const q = v === undefined ? t.delete(k) : t.put(v, k); q.onsuccess = () => res(); q.onerror = () => rej(q.error); }); }
async function installDir() { try { return (await idbGet('extDir')) || null; } catch { return null; } }
async function readManifestIn(dir) { try { const f = await (await dir.getFileHandle('manifest.json')).getFile(); return JSON.parse(await f.text()); } catch { return null; } }
// checks a picked folder: must hold an XTelvoro manifest.json, or be empty
async function checkInstallDir(dir) {
  const mf = await readManifestIn(dir);
  let hasFiles = false; for await (const _ of dir.keys()) { hasFiles = true; break; }
  if (hasFiles && (!mf || mf.name !== 'XTelvoro')) return { ok: false, error: 'That folder does not hold XTelvoro (no XTelvoro manifest.json) — pick the folder you loaded unpacked' };
  return { ok: true, manifest: mf };
}
async function unzipEntries(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), td = new TextDecoder();
  let eocd = -1; for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const count = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true); const entries = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip');
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true), nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    const name = td.decode(u8.subarray(p + 46, p + 46 + nlen)); p += 46 + nlen + elen + clen;
    entries.push({ name, dir: name.endsWith('/'), method, csize, usize, lho });
  }
  const read = async (e) => {
    const start = e.lho + 30 + dv.getUint16(e.lho + 26, true) + dv.getUint16(e.lho + 28, true);
    const slice = buf.slice(start, start + e.csize);
    if (e.method === 0) return slice;
    if (e.method !== 8) throw new Error('unsupported zip compression ' + e.method);
    return new Response(new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  };
  return { entries, read };
}
// writes a release zip into a directory handle; manifest.json goes last so a
// half-written update never carries the new manifest. Returns the manifest.
async function installZipInto(dir, buf, progress) {
  const z = await unzipEntries(buf);
  const files = z.entries.filter((e) => !e.dir && !e.name.startsWith('__MACOSX/') && !e.name.split('/').some((s) => s === '..' || s === ''));
  const mfEntry = files.find((e) => e.name === 'manifest.json');
  if (!mfEntry) throw new Error('manifest.json is not at the root of the zip');
  const manifest = JSON.parse(new TextDecoder().decode(await z.read(mfEntry)));
  if (manifest.name !== 'XTelvoro') throw new Error('that zip is not XTelvoro');
  const order = files.filter((e) => e !== mfEntry).concat([mfEntry]);
  let n = 0;
  for (const e of order) {
    const parts = e.name.split('/'); let d = dir;
    for (const seg of parts.slice(0, -1)) d = await d.getDirectoryHandle(seg, { create: true });
    const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
    const w = await fh.createWritable(); await w.write(await z.read(e)); await w.close();
    n++; if (progress) progress(n, order.length, e.name);
  }
  return manifest;
}
// downloads a release and writes it into dir; reports progress; resolves to the new manifest
async function installRelease(dir, info, status) {
  status && status(`Downloading ${info.latest}…`);
  const zipUrl = new URL(info.zip, info.url || location.href).href;          // latest.json may name the zip relative to itself
  const r = await fetch(zipUrl, { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status + ' fetching ' + zipUrl);
  const buf = await r.arrayBuffer();
  const mf = await installZipInto(dir, buf, (n, total, name) => status && status(`Installing ${info.latest}: ${n}/${total} ${name.length > 28 ? '…' + name.slice(-26) : name}`));
  const back = await readManifestIn(dir);
  if (!back || back.version !== mf.version) throw new Error('could not read the new manifest back from ' + dir.name);
  return mf;
}
