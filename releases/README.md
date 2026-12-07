# Releases

**Latest: 1.2.8** → [`1.2.8/`](1.2.8/)

| File | Who needs it |
|---|---|
| `XTelvoro-Browser-Extension-<v>.zip` | Everyone: drag it onto `chrome://extensions` (Developer mode on). Flat zip, `manifest.json` at the root. |
| [`latest.json`](latest.json) | Read by the extension's **⚙ → Updates → Update now** (`{"version","zip","notes"}`) — pre-filled in the extension as `https://raw.githubusercontent.com/ilandau-demo/xtelvoro/main/releases/latest.json`. |

**To publish a new version:** upload the new zip into this folder on GitHub
(**Add file → Upload files → Commit**). The *Publish update* action moves it
into `<version>/`, rewrites `latest.json` and builds the store package — see
the repository README. Nothing else to edit.

The extension ID is pinned (`hejpcojgiaghgfdnfpckjfhinicgloml`), so a new zip
dropped over an old install keeps accounts, groups, phrases and quick texts.

The Chrome Web Store package (same build, `key` stripped) lives in
[`../webstore/`](../webstore/). Older folders are kept for roll-back; see
[`../CHANGELOG.md`](../CHANGELOG.md).
