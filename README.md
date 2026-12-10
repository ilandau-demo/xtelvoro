# XTelvoro — team presence, calls and texts for Nextiva Contact Center (Thrio), in the browser's side panel

XTelvoro is a Chrome/Edge extension. It signs in with your own Nextiva Contact
Center (NCC / Thrio) user login and puts a live team board, your active
engagements with call control, a dialer, texting and "speak into the call"
into the side panel. No desktop app, no server of its own: the extension talks
only to the NCC API your login already uses.

It is the Contact Center sibling of [Telvoro](https://github.com/ilandau-demo/sip-phone)
(the BroadWorks/SIP one) and follows the same shape: up to **8 accounts**, the
free **Piper** voice by default, quick texts and phrases, in-app updates.

## Get started (3 minutes)

1. Download the latest `XTelvoro-Browser-Extension-<version>.zip` from
   [`releases/`](releases/) (open the newest version folder, click the zip,
   then **Download**).
2. Open `chrome://extensions` (Edge: `edge://extensions`), switch on
   **Developer mode** (top right) and drag the zip onto the page. Pin
   **XTelvoro** from the extensions menu.
3. Click the XTelvoro icon. Enter an **account name** (anything — it labels
   the account), pick the **login server** (`https://nextiva.thrio.io` or
   `https://next.nextiva.io`), your NCC **username** and **password**, and
   click **Save & start**. Accept the one-time prompt that lets the extension
   reach the Thrio/Nextiva hosts.

The Team tab fills with your tenant's users and their live ACD status. Add more
accounts under **⚙ → Accounts → ＋ Add account** (up to 8); a picker above the
tabs switches between them.

## What it does

**Team** — your own row first, with a picker to **set your status**; then
everyone on the tenant with their live status (Available, On a
call, Unavailable, Offline…). Filter chips (Online first, by default), search
as you type, status or name view, pinned people, custom groups, alert rules
("tell me when Carol is free", optional spoken alert), 📞 call a teammate,
and while you are on a call: **Xfer / Warm / Conf** on any person. Open a
teammate who is on a call to **supervise**: see their engagements and Listen /
Whisper / Barge / Record / Stop (supervisor rights required).

**Engagements** — every active workitem on every account appears above the
tabs with its channel (voice, SMS, chat…) and contact. Voice: **Hold / Resume**,
**Mute / Unmute** (the buttons swap the moment the request succeeds), and ⋯ for
transfer to a number or a queue, warm transfer or conference with a number
(two-step: the consult call, then *Complete transfer* / *Merge calls*),
record, keypad tones, wrap-up/disposition, end. Tap a card for the full
details, including the workitem ID. On NCC a finished call stays as a
**Wrap-up** card: pick one of the campaign's dispositions and **Dispose** —
the button waits until the call-summary service has finished, and 📝 opens the
generated summary rendered as the desktop shows it, with a built-in editor —
what you save is what the disposition sends.

**Phone** — dialer that searches as you type: an extension, number or name
lists matching teammates (with live status) and CRM contacts, each with 📞 /
💬; campaign and caller-ID pickers; the keypad sends
touch tones while a voice engagement is selected. **Say into the call**: type a
phrase (or tap one of your preset phrases) and the caller hears it spoken —
Contacts: search the CRM, 👤 open a contact, **＋ Add** a new one (prefilled
from the dialer). XTelvoro mixes the speech into the microphone of your agent desktop tab — the
NEXT app (next.nextiva.io) or the NCC app (nextiva.thrio.io), whichever the
account logs in to.
The default voice is **Piper**, free and running inside the browser; an
OpenAI-compatible or ElevenLabs voice can be chosen instead.

**⏱ Scheduled calls & texts** (Phone tab) — numbers, campaign, caller ID,
hang up after N seconds and disposition, a **TTS script** spoken into the
call once it connects (blank line = next sentence, `[pause 3]`,
`[tones 123#]`, `{number}` `{time}` `{date}`) with *End the call when the
script finishes*, and the timing: a fixed interval (start / every N minutes /
cap / end / jitter) or **random within a timeframe** (e.g. 100 calls between
2 and 3 pm, at least 30 s apart). Runs in the background while Chrome is open,
with a run log; a busy line retries the slot 20 s later. For generating
activity in a test tenant — keep the agent desktop tab open for scripts.

**Text** — the thread of the selected SMS engagement, reply or start a new
text (new texts go out on your personal-inbox campaign), customisable quick
texts with `{name}`, `{me}` and `{number}` placeholders.

**Anywhere in Chrome** — select a phone number on a page and right-click:
*Call "…" with XTelvoro* / *Text "…" with XTelvoro*. Shortcuts: Alt+Shift+X
opens the panel, Alt+Shift+M mute/unmute, Alt+Shift+H hold/resume. Incoming
texts and chats raise a notification with a *Reply in XTelvoro* button.

**Recent** — calls and texts seen on any account (plus ☁ today's history from
the server on request), named from the CRM
(numbers are looked up in your Contact Center's contacts); 👤 opens the
contact or adds one for an unknown number; 📞 / 💬 call or text back **on the
same campaign the original call or text used**.

**⚙ Settings** — accounts (enable, edit, remove, choose the current one),
refresh interval, custom groups, voice provider and Piper voices (download /
remove), **Updates** (*Update now* checks the release source and downloads a
newer zip), the call-action map, a copyable log of every call-control request
(and a *Copy failures* button), health/diagnostics.

## Publishing an update — upload one file

1. Open [`releases/`](https://github.com/ilandau-demo/xtelvoro/tree/main/releases)
   on GitHub → **Add file → Upload files** → drop the new
   `XTelvoro-Browser-Extension-<version>.zip` → **Commit changes**.
2. Done. The **Publish update** action (`.github/workflows/publish-update.yml`)
   runs within a minute: it checks the zip (flat, named XTelvoro, pinned key
   present), moves it to `releases/<version>/`, rewrites
   [`releases/latest.json`](releases/latest.json), updates the *Latest* line
   and builds the key-stripped Web Store package in `webstore/`. Every
   installed XTelvoro sees the new version at its next check (every 6 hours)
   or on **⚙ → Updates → Update now**.

The zip is the one `./build.sh <version>` produces (or the one delivered to
you with a build); its `manifest.json` version is what gets published, so
bump it for every upload — a zip whose version is already published is
refused. A heading `## <version> — <date> — <summary>` in `CHANGELOG.md`
becomes the release note shown in the update banner. If something is wrong
with the file the action fails and GitHub emails you; nothing is published.

## Updating (what people see)

**One click:** unzip XTelvoro into a folder you keep (say `C:\XTelvoro`), load
it with *Load unpacked* on `chrome://extensions`, then in **⚙ → Updates →
Choose install folder…** pick that folder once. From then on **Update now**
writes each new version into the folder and reloads the extension — no
download, no drag-and-drop. (Chrome asks once per browser session to confirm
write access to the folder.)

**Without an install folder: ⚙ → Updates → Update now.** The source is pre-filled with this repository's
[`releases/latest.json`](releases/latest.json); the first click asks for
permission to that host. When a newer version exists the zip is downloaded and
`chrome://extensions` opens: drag the zip onto it. The extension ID is pinned,
so accounts, groups, phrases and quick texts are kept. XTelvoro also checks
every 6 hours and shows a notification once per new version.

(The update source must be reachable without signing in — a public repository
or any https URL serving `latest.json` `{"version","zip","notes"}`.)

## Privacy

Your NCC logins stay in the browser's extension storage on your device and
are used only to sign in to the server you chose. The extension contacts no
other server, loads no remote code and has no analytics. Piper voices are
downloaded from Hugging Face on first use. Full policy:
[`docs/privacy-policy.md`](docs/privacy-policy.md).

## Repository layout

| Path | Contents |
|---|---|
| [`extension/`](extension/) | The extension source (what the zip contains) |
| [`releases/`](releases/) | Install zips per version + `latest.json` for in-app updates |
| [`docs/`](docs/) | Design notes, the Thrio API calls used, capture procedures, privacy policy |
| [`webstore/`](webstore/) | Chrome Web Store listing text, steps and the store package (ID stripped) |
| [`tests/`](tests/) | End-to-end tests: the real extension in Chromium against a mock tenant |
| [`build.sh`](build.sh) | Builds the release zip (and locally the store zip + `latest.json`) |
| [`.github/`](.github/) | *Publish update* action: upload a zip to `releases/`, it does the rest |

## Development

```
node tests/e2e.js      # 20 scenarios: presence, call control, transfers, SMS, dialer, voice, accounts, updates
./build.sh 1.2.0       # releases/1.2.0/XTelvoro-Browser-Extension-1.2.0.zip, webstore/…-webstore.zip, releases/latest.json
```

The tests need the bundled Playwright + Chromium (`require('playwright')`) and
no network: the mock tenant (`tests/mock_thrio.js`) implements every endpoint
the extension calls with the shapes seen on real tenants.

The private signing key (`xtelvoro-signing-key.pem`) is **not** in this
repository and must never be: `manifest.json` carries only the public key.
The Web Store package strips the `key` field.

See [`CHANGELOG.md`](CHANGELOG.md) for what changed in each version.
