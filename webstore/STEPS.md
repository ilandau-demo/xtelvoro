# Publishing XTelvoro to the Chrome Web Store

Everything referenced here is in this folder (`webstore/`) of the
[xtelvoro](https://github.com/ilandau-demo/xtelvoro) repository.

| File | Use |
|---|---|
| `xtelvoro-extension-1.2.7-webstore.zip` | the package you upload (`build.sh` makes it: same build, `key` stripped) |
| `screenshot-1-team-1280x800.png`, `screenshot-2-call-1280x800.png` | listing screenshots |
| `LISTING.txt` | text to paste into the store forms |
| `privacy-policy.md` | the privacy policy (published at the URL in step 1) |

## 1. Privacy policy URL (once)
The store needs a page anyone can open without signing in. Repository
**https://github.com/ilandau-demo/xtelvoro-privacy** holds the policy as its
README; the repository must be **public** (Settings → Danger zone → Change
visibility → Public). The URL to give the store is:

    https://github.com/ilandau-demo/xtelvoro-privacy

## 2. Developer account (once)
Same account as Telvoro: https://chrome.google.com/webstore/devconsole.

## 3. Upload and fill in the listing (about 15 minutes)
1. **+ New item** → upload `xtelvoro-extension-1.2.7-webstore.zip`.
2. **Store listing** tab (copy from `LISTING.txt`): Name, Summary,
   Description; category *Productivity → Communication*; language
   *English (US)*; upload the two screenshots.
3. **Privacy** tab (copy from `LISTING.txt`): single purpose; one
   justification per permission; *remote code: No*; data usage — tick
   *Authentication information* and *Personal communications*, certify the
   three "not used for…" boxes; privacy policy URL from step 1.
4. **Distribution** tab: visibility **Unlisted**; leave the rest.
5. **Submit for review.** Expect an email in 1–3 business days.

Note: the store assigns its own extension ID (the package has no `key`), so a
store install is a *different* extension from the zip install and starts with
empty settings. People who already use the zip can keep it: the zip updates
through **⚙ → Updates**.

## Updating the extension later
```
./build.sh <new version>     # bumps the manifest, rebuilds both zips and latest.json
```
Upload the new `webstore/xtelvoro-extension-<v>-webstore.zip` under
**Package → Upload new package**, then Submit.
