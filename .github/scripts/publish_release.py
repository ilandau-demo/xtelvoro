#!/usr/bin/env python3
"""publish_release.py — turns an uploaded extension zip into a published update.

Run by .github/workflows/publish-update.yml after a zip lands anywhere under
releases/. It
  1. finds every XTelvoro-*.zip under releases/, reads the manifest.json inside
     each and picks the highest version;
  2. checks the zip is usable (flat: manifest.json at the root; name XTelvoro;
     the pinned "key" present so the extension ID stays the same);
  3. moves it to releases/<v>/XTelvoro-Browser-Extension-<v>.zip if it was
     uploaded elsewhere (releases/ root, a wrong folder, a different name);
  4. writes releases/latest.json {version, zip, notes} — notes come from the
     CHANGELOG.md heading for that version when there is one;
  5. updates the "Latest:" line in releases/README.md;
  6. builds webstore/xtelvoro-extension-<v>-webstore.zip (same files, "key"
     stripped) and removes older store zips.
Anything wrong → non-zero exit with a plain message, and nothing is published.
Can also be run locally: python3 .github/scripts/publish_release.py
"""
import io
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
RAW = 'https://raw.githubusercontent.com/ilandau-demo/xtelvoro/main'
EXPECTED_ID_KEY_PREFIX = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA'   # every RSA public key starts like this


def fail(msg):
    print('::error::' + msg)
    sys.exit(1)


def vtuple(v):
    return tuple(int(x) for x in re.findall(r'\d+', v))


def read_manifest(path):
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            if 'manifest.json' not in names:
                inner = [n for n in names if n.endswith('/manifest.json')]
                hint = f' (found it inside "{inner[0].rsplit("/", 1)[0]}/": zip the files, not the folder)' if inner else ''
                fail(f'{path}: manifest.json is not at the root of the zip{hint}')
            return json.loads(z.read('manifest.json').decode('utf-8')), names
    except zipfile.BadZipFile:
        fail(f'{path}: not a zip file')


def git(*args):
    return subprocess.run(['git', *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def main():
    os.chdir(ROOT)
    candidates = []
    for dirpath, _dirs, files in os.walk('releases'):
        for f in files:
            if f.lower().endswith('.zip'):
                p = os.path.join(dirpath, f)
                m, names = read_manifest(p)
                candidates.append((vtuple(m.get('version', '0')), p, m, names))
    if not candidates:
        fail('no zip found under releases/')
    candidates.sort()
    ver_t, path, m, names = candidates[-1]
    v = m.get('version', '')
    if not re.fullmatch(r'\d+(\.\d+){1,3}', v):
        fail(f'{path}: manifest version "{v}" is not a dotted number')
    if m.get('name') != 'XTelvoro':
        fail(f'{path}: manifest name is "{m.get("name")}", expected "XTelvoro"')
    if not str(m.get('key', '')).startswith(EXPECTED_ID_KEY_PREFIX):
        fail(f'{path}: manifest has no pinned "key" — this zip would install as a different extension and lose everyone\'s settings. Use build.sh or add the key back.')
    for must in ('background.js', 'sidepanel.html', 'thrio.js', 'offscreen.js'):
        if must not in names:
            fail(f'{path}: {must} missing from the zip')
    # already published and in place?
    target = f'releases/{v}/XTelvoro-Browser-Extension-{v}.zip'
    latest_path = 'releases/latest.json'
    current = json.load(open(latest_path)).get('version', '0') if os.path.exists(latest_path) else '0'
    if os.path.normpath(path) != os.path.normpath(target):
        if os.path.exists(target):
            fail(f'{target} already exists; bump the version in manifest.json before uploading a new build')
        os.makedirs(os.path.dirname(target), exist_ok=True)
        tracked = subprocess.run(['git', 'ls-files', '--error-unmatch', path], cwd=ROOT, capture_output=True).returncode == 0
        if tracked:
            git('mv', path, target)
        else:
            shutil.move(path, target)
        print(f'moved {path} -> {target}')
        # a stray empty folder left behind
        d = os.path.dirname(path)
        if d != 'releases' and os.path.isdir(d) and not os.listdir(d):
            os.rmdir(d)
    if vtuple(v) < vtuple(current):
        fail(f'newest zip is {v} but latest.json already says {current}')

    # release notes from CHANGELOG.md ("## 1.2.1 — 2026-12-10 — what changed")
    notes = f'XTelvoro {v}'
    if os.path.exists('CHANGELOG.md'):
        for line in open('CHANGELOG.md', encoding='utf-8'):
            mm = re.match(rf'^##\s+{re.escape(v)}\b(.*)$', line.strip())
            if mm:
                tail = re.sub(r'^\s*[—-]+\s*\S+\s*[—-]+\s*', '', mm.group(1)).strip()   # drop the date
                notes = (tail or notes) + ' — details in CHANGELOG.md'
                break
    latest = {'version': v, 'zip': f'{RAW}/{target}', 'notes': notes}
    with open(latest_path, 'w', encoding='utf-8') as f:
        json.dump(latest, f, indent=2); f.write('\n')
    print('latest.json ->', json.dumps(latest))

    # releases/README.md "Latest:" line
    rp = 'releases/README.md'
    if os.path.exists(rp):
        s = open(rp, encoding='utf-8').read()
        s2 = re.sub(r'\*\*Latest: [^*]+\*\* → \[`[^`]+`\]\([^)]+\)', f'**Latest: {v}** → [`{v}/`]({v}/)', s)
        if s2 != s:
            open(rp, 'w', encoding='utf-8').write(s2)

    # Web Store package: same files, "key" stripped
    os.makedirs('webstore', exist_ok=True)
    store = f'webstore/xtelvoro-extension-{v}-webstore.zip'
    if os.path.exists(store):
        print(f'{store} already built')
    else:
      with zipfile.ZipFile(target) as src, zipfile.ZipFile(store, 'w', zipfile.ZIP_DEFLATED) as dst:
          for info in src.infolist():
              data = src.read(info.filename)
              if info.filename == 'manifest.json':
                  mm = json.loads(data.decode('utf-8')); mm.pop('key', None)
                  data = (json.dumps(mm, indent=2) + '\n').encode('utf-8')
              dst.writestr(info, data)
    for f in os.listdir('webstore'):
        if re.fullmatch(r'xtelvoro-extension-.*-webstore\.zip', f) and f != os.path.basename(store):
            os.remove(os.path.join('webstore', f))
            subprocess.run(['git', 'rm', '-q', '--cached', '--ignore-unmatch', os.path.join('webstore', f)], cwd=ROOT)
    for doc in ('webstore/STEPS.md', 'webstore/LISTING.txt'):
        if os.path.exists(doc):
            s = open(doc, encoding='utf-8').read()
            s2 = re.sub(r'xtelvoro-extension-\d+(?:\.\d+)+-webstore\.zip', os.path.basename(store), s)
            s2 = re.sub(r'(extension )\d+(?:\.\d+)+', rf'\g<1>{v}', s2, count=1)
            if s2 != s:
                open(doc, 'w', encoding='utf-8').write(s2)
    print(f'published {v}: {target}, {store}')
    with open(os.environ.get('GITHUB_OUTPUT', os.devnull), 'a') as f:
        f.write(f'version={v}\n')


if __name__ == '__main__':
    main()
