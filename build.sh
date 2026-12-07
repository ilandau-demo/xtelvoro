#!/usr/bin/env bash
# build.sh <version> — packages XTelvoro.
#   releases/<v>/XTelvoro-Browser-Extension-<v>.zip   flat zip (manifest.json at the root) for chrome://extensions
#   webstore/xtelvoro-extension-<v>-webstore.zip       the same with the "key" field stripped, for the Chrome Web Store
#   releases/latest.json                               what the extension's Updates panel reads
# Sets the version in extension/manifest.json first. Needs python3 and zip.
set -euo pipefail
cd "$(dirname "$0")"
V="${1:?usage: build.sh <version>}"
python3 - "$V" <<'PY'
import json, sys
p = 'extension/manifest.json'; m = json.load(open(p)); m['version'] = sys.argv[1]
json.dump(m, open(p, 'w'), indent=2); open(p, 'a').write('\n')
PY
mkdir -p "releases/$V" build
rm -f "releases/$V/XTelvoro-Browser-Extension-$V.zip" "webstore/xtelvoro-extension-$V-webstore.zip"
( cd extension && zip -qr "../releases/$V/XTelvoro-Browser-Extension-$V.zip" . -x '.*' -x '*/.*' )
rm -rf build/store && cp -r extension build/store
python3 - <<'PY'
import json
p = 'build/store/manifest.json'; m = json.load(open(p)); m.pop('key', None)
json.dump(m, open(p, 'w'), indent=2); open(p, 'a').write('\n')
PY
( cd build/store && zip -qr "../../webstore/xtelvoro-extension-$V-webstore.zip" . -x '.*' -x '*/.*' )
# notes = the changelog heading's tail ("## 1.2.0 — 2026-12-07 — XTelvoro: accounts, …")
NOTES="$(grep -m1 "^## $V " CHANGELOG.md | sed -E 's/^## [^—]+— [^—]+— //') — details in CHANGELOG.md"
python3 - "$V" "$NOTES" <<'PY'
import json, sys
v, notes = sys.argv[1], sys.argv[2].strip()
json.dump({'version': v, 'zip': f'https://raw.githubusercontent.com/ilandau-demo/xtelvoro/main/releases/{v}/XTelvoro-Browser-Extension-{v}.zip', 'notes': notes}, open('releases/latest.json', 'w'), indent=2)
open('releases/latest.json', 'a').write('\n')
PY
ls -l "releases/$V" "webstore/xtelvoro-extension-$V-webstore.zip"
echo "latest.json -> $V"
