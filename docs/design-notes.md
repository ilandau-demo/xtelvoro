# XTelvoro — design notes (1.5.0, 2026-12-10)

Chrome/Edge MV3 extension for Nextiva Contact Center / Thrio. Started as the
"team presence only" sibling of Telvoro with the XSI engine swapped for Thrio;
1.x matches Telvoro's shape (dialer, call control, phrases, speak into the
call, texts, recent, updates, 8 accounts, Piper voice). Extension only — no
desktop app. The release zip is **flat** (manifest.json at the zip root).

**Extension ID is pinned**: `manifest.key` → `hejpcojgiaghgfdnfpckjfhinicgloml`.
The private key (`xtelvoro-signing-key.pem`) is kept outside the repository;
a Web Store upload strips `key` (`build.sh` does).

## Verified on live tenants (next.nextiva.io → uw1-1.prod.nextiva.io / *.thrio.io)
- Auth `GET <login server>/provider/token-with-authorities` (Basic) →
  `{location, clientLocation, token}`; then `Authorization: <token>` (no
  Bearer); `POST {location}/users/api/login {}` → merged user+session record
  (`_id`, `tenantId`, `settings.general.defaultCampaignId`,
  `personalInboxCampaignId`, `personalInboxNumber`, `authorities`…).
- Directory `GET /data/api/types/user?rows=500` (no live status); catalog
  `GET /data/api/types/status` (type codes); **live state
  `GET /data/api/types/session`** — row `_id` = user id, `status` = numeric
  code: 0 Available, 1 Logged in, 2 Logged out, 3 not-ready, 4 no answer,
  −1 Working, −2 Wrap-up, **−3 Busy (On Call)**; `statusStartedAt`. Users
  with no row = offline. `activeChannels` is channel *config*, not live calls.
- **Workitems `GET /users/api/workitems`** → `{objects:[…]}`: `workitemId`
  (= `callId` = `_id`), `channelType`, `type` (OutboundCall…),
  `state`/`actualState`, `ownedById`, `agentUsername`, `contact`,
  `displayName`, `fromAddress`, `originalToAddress`, `callerId`, `campaignId`,
  `deviceId`, `mute`, `record`, `actions`, `chatMessages`. Carries
  `currentUser` with SIP password / PIN / TURN token — stripped before display.
- Call control (HAR-confirmed): every request sends `deviceid:
  <workitem.deviceId>` and `nextiva-platform: next2`.
  `POST /users/api/calls/{callId}/hold`, `…/bridge` (resume),
  `GET /users/api/calls/muteme` / `DELETE` (unmute),
  `POST …/{callId}/usertransfer/{userId} {}`; warm transfer =
  `POST /users/api/users/{userId}/calls {campaignId, clientContext.transferContext
  {sourceWorkitemId, transferee{id:contactId}}}` → `{workitemId:"AG-…"}` then
  `POST /users/api/calls/warmtransfer {workitems:[source, AG]}`; conference =
  `POST /users/api/users/{userId}/calls {campaignId}` then
  `POST /users/api/calls/conferenceall {addMe:true, eventName:"Conference All",
  workitems:[AG, source]}`.
- From the docs, exercised against the mock but not yet confirmed live:
  `hangup`, `dtmf/{digits}`, `record` (POST/DELETE), `externaltransfer
  {number, campaignId}`, `queuetransfer/{queueId} {priority}`,
  `workitems/{id}/disposition {dispositionId}`, `POST /users/api/calls {to,
  campaignId, fromAddressOption}`, `POST /users/api/sms {to, campaignId,
  fromAddressOption, message}`, `GET /data/api/types/{campaign|queue|disposition|contact}`.
- SMS: agent texts belong to the **personal-inbox campaign**; new texts default
  to `personalInboxCampaignId` (Text tab has its own campaign + sender pickers),
  replies inside an SMS engagement use that workitem's `campaignId`.

## The two apps
`background.js` `APPS`: login host `*.nextiva.io` → **NEXT** (desktop
`next.nextiva.io`), `*.thrio.io` / `*.thrio.com` → **NCC** (desktop
`nextiva.thrio.io`, API `api.thrio.io`); any other login host (tests) → that
host's own origin. `appOf(account.authHost)` picks the desktop tab for
`voice-say` / `voice-stop` / `voice-state` (messages carry `account`; the panel
sends the selected engagement's account). Content scripts cover both apps'
hosts; `inject.js` hooks modern + legacy getUserMedia, `addTrack`,
`addStream`, `replaceTrack` (`state.hooks` says which fired).

## NCC wrap-up
`thrio.js`: `normState()` folds `STATE_IN_REVIEW` → `inreview`;
`WRAPUP_STATES` (inreview, wrapup, terminated, completed, …) are kept by
`refreshWorkitems` and summarised with `wrapup: true`, `ended`, `summary =
summaryOf(w)` → `{status: ready|pending|failed|none, text, path}` from any key
matching /summar/ two levels deep (status words: pending/progress/generating…
vs done/complete/ready…). `campaigns()` keeps `dispositions` (ids), `summary`
flag; `dispositions()` keeps `campaigns`, `media`. Snapshot `me.on_call` =
live engagements only, `me.wrapup` = count. `sidepanel.js`:
`dispositionsFor(w, refs)` (campaign list → dispositions naming the campaign →
media → all), `canDispose(w)` (ready/failed → ok; pending → wait, 2 min grace;
none → 20 s grace), `wrapupControls()` renders the select + Dispose, ⋯ has
"Dispose now". A hang-up's `gone` override is lifted when the workitem comes
back as wrap-up (`unlessWrapup`).

## What the NCC HAR showed (2026-12-07, mancity.thrio.io)
Disposition = `POST /users/api/workitems/{id}/disposition` with the **full
disposition object**: `{id: <dispositionId>, phoneNumber, callbackDate,
mediaType: <workitem.type>, queues: [], skills: [], useCallbackNumberOnly,
connectAgain, survey: {…}, summary: <text|null>}`; reply = the workitem with
`state: "dispositioned"`, `terminatedAt`, `timeEvents` (…`userterminated`).
No `deviceid` / `nextiva-platform` headers on NCC. The desktop also posts
`…/workitems/{id}/survey` (CRM form) and `…/contacts/{contactId}` before
dispositioning. The capture had no workitems polling and no socket frames, so
where the generated summary arrives is still unknown (probably the desktop's
WebSocket); `probeWrapup()` reads the single-workitem and history records as
a REST fallback. A capture that includes the socket (DevTools → Network,
Preserve log, reload the desktop, call, hang up, wait for the summary,
disposition) would settle it.

## Piper
`piper-bundle.js` is post-processed: `numThreads=navigator.hardwareConcurrency`
→ `numThreads=1` (the threaded onnxruntime build is not shipped; the offscreen
document is not cross-origin isolated). `piperDownload()` waits until
`stored()` lists the voice because the library's `download()` does not await
its storage write. Tests replace `HF_BASE` and the `huggingface.co` cache guard
in a copy of the bundle so a 557-byte stand-in voice (`tests/fixtures/`) is
served by the mock.

## Recent and contacts (1.2.3)
`recent[]` entries carry `campaign`, `account`, `contactId`; `dialNow({number,
campaign, account, name, contactId})` is the redial path and `textBack` the
one-shot text-back context consumed by `sendSms()`. `contactCache`
(storage.local, national digits → `{id, name, account}`) is filled by
`lookupContact()` (`contacts` search, match on phone digits), `openContact()`
(`contact-get`) and `addContactDialog()` (`contact-create`). `thrio.js`
`mapContact()` normalises search/get/create results; `send()` is the JSON
POST/PATCH helper.

## In-place updates (1.2.4)
`sidepanel.js`: the install folder is a `FileSystemDirectoryHandle` in
IndexedDB (`xtelvoro/handles/extDir`). *Update now* → `dir.requestPermission
({mode:'readwrite'})` first (the click is the gesture; `saveUpdateSource()`
only calls `chrome.permissions.request` when the host is not yet granted) →
`check-update` → `installInPlace(dir, info)`: `fetch(info.zip)` →
`unzipEntries(buf)` (EOCD + central directory, store/deflate via
`DecompressionStream('deflate-raw')`) → `installZipInto(dir, buf)` writes
every file, manifest.json last, refuses zips that are not flat or not named
XTelvoro → reads the manifest back → `chrome.runtime.reload()`. Fallback
without a folder / permission: `download-update` as before. Tested with the
real release zip into an OPFS directory handle.

## 1.3.0 additions
`thrio.js`: snapshot `statuses[]` (catalog entries with `presentToAgent !==
false`, kind 0/3), `supervisorWorkitems(userId)`, `history(rangeType, q)`.
`background.js`: `set_status*` and `sup_*` action templates; `textCheck()`
(new inbound text/chat → notification `xt-text:<account>:<workitem>` with a
Reply button → `session.pending`); context menus `xt-call` / `xt-text`
(`onMenu`) → `session.pending` + `chrome.sidePanel.open`; `commands`
(`onCommand`: toggle-mute / toggle-hold / hangup on the current account's live
voice engagement, then `shortcut-done` to the panel for the optimistic swap);
`pending-take`, `sup-workitems`, `history` routes. `sidepanel.js`:
`renderMeRow()` / `setMyStatus()` (tries set_status, set_status_alt,
set_status_alt2), *Supervise* fieldset in the person dialog, `takePending()`,
`loadServerHistory()` (Recent ☁).

## Scheduler (1.4.0, scripts + random mode 1.5.0)
`background.js`: `storage.local.schedules[]` (`id, name, enabled, account,
kind, numbers[], rotate, campaign, fromOption, message, hangupAfter,
disposition, script, scriptDelay, endAfterScript, connectWait, mode
(interval|random), start, every, count, end, jitter, total, minGap, plan[],
planIndex, runs, next, cursor, last, lastResult, note`), `planSchedules()`
(one `sched:<id>` alarm per enabled schedule; keeps a planned `next` so
jitter does not drift; a `next` more than a minute in the past → runs now;
random mode: `generatePlan()` draws `total` uniform times in [start, end],
sorts, pushes each to ≥ `minGap` after the previous, drops what falls past
`end`; `nextRunFor()` skips slots missed by > 15 min), `runSchedule(id, why)`
(busy check — `me.on_call` or a live workitem → `next = now + 20 s`, logged
"line busy"; dial / sms through the account's engine; `hangupAfter` →
`setTimeout` ≤ 25 s else `schedHang:` alarm; `finishScheduledCall()` hangs
up, waits 4 s, dispositions, marks `finishedRuns`), `runScript()`
(`parseScript()` → segments `{text}|{pause}|{tones}`; `waitConnected()` polls
`lastSnaps` for `connected` / a live state up to `connectWait` (45 s);
`voiceSay()` per segment then `waitVoiceDone(id)` — `voiceWaiters` resolved
by the tab's `xt-voice-done`; tones via the `dtmf` action; stops when the
workitem goes to wrap-up / disappears; `endAfterScript` → 800 ms →
`finishScheduledCall()`), `logRun()` → `storage.local.schedRuns` (300).
Messages `sched-plan`, `sched-run`. Snapshot workitems carry `connected`
(`connectedAt || answeredAt`).
`sidepanel.js`: `#schdlg` list / editor / run log; install page
(`install.html` + `installer.js`) because the side panel has no folder picker.

## Storage
- `local.accounts` = `[{id, label, enabled, authHost, username, password,
  hide[], transport, pollSec, statusField, sessionLogin, statusSource, ws,
  statusRules}]` (≤ 8); `local.currentAccount` = id the Team/Phone/Text tabs
  act on. A 1.1 `local.teamOnly` is migrated to `accounts[0]` (`a1`).
- `session.teams` = `{accountId: snapshot}`; `session.ccLog`.
- `local.teamPrefs` = `{view, compact, myName, fromOption, smsFromOption,
  presetSend, acct: {accountId: {campaign, smsCampaign}}}`; `teamWatch`,
  `teamFavs`, `teamGroups`, `smsPresets`, `sayPresets`, `recent`,
  `callActions` (overrides the built-in map), `updateUrl`, `updateInfo`,
  `voice` = `{provider: piper|openai|elevenlabs, piperVoice, openaiBase/Key/
  Model/Voice, elevenKey/Voice/Model, mode: duck|mix, monitor}`.

## Pieces
- `thrio.js`: `ThrioClient` (login/session, `getAll` offset paging, catalogs
  `campaigns/queuesList/dispositions/contactsSearch`, `callAction(actions,
  name, ctx)` template runner — placeholders `{location} {me} {workitem}
  {callId} {target} {number} {numberJson} {messageJson} {campaign}
  {fromOption} {contactId} {consult} {queue} {disposition} {digits}
  {priority} {deviceId} {workitemType} {targetName}`, POST→PUT fallback on
  404/405 unless `fallbackMethod:false`); `PresenceEngine` (poll every 3 s:
  sessions + workitems; directory every 60 s; `summariseWorkitem`; snapshot
  `me` = `{on_call, workitems[], default_campaign, inbox_campaign,
  inbox_number…}`; the logged-in user is hidden).
- `offscreen.js`: `engines: Map<accountId, PresenceEngine>`; every message
  carries `account`. Hosts Piper: `piper/piper-bundle.js` (esbuild of
  `@mintplex-labs/piper-tts-web` 1.0.5 + `onnxruntime-web` 1.18 +
  `@diffusionstudio/piper-wasm`, node built-ins shimmed), `wasmPaths` →
  vendored `piper_phonemize.wasm/.data` and `ort/*.wasm`; `TtsSession.create`
  with `numThreads = 1`; `predict(text)` → WAV → base64. Needs
  `content_security_policy.extension_pages: script-src 'self' 'wasm-unsafe-eval'`.
- `background.js`: `DEFAULT_ACTIONS` (the documented map), `migrateAccounts`
  / `syncEngine` (start/stop one engine per enabled account), `lastSnaps`,
  aggregated badge, alerts, ring beep; routes `get-team` → `{teams, current}`,
  `get-health` (`all:true` for every account), `call-action` / `refs` /
  `contacts` / `me-session` (with `account`), `piper-*`, `voice-*`,
  `check-update` / `download-update` / `update-now`. Updates: `updateUrl` →
  `latest.json {version, zip, notes}`, checked on demand and every 6 h,
  `chrome.downloads` then `chrome://extensions` (Chrome cannot replace an
  unpacked extension itself). Voice: `ttsFetch` → Piper (offscreen) or
  OpenAI-compatible `/audio/speech` or ElevenLabs → `chrome.tabs.sendMessage
  (desktopTab, {target:'voice-tab', type:'say', b64})`.
- Content scripts (next.nextiva.io, *.nextiva.io, *.thrio.io, *.thrio.com,
  all frames, document_start): `inject.js` (MAIN world) wraps
  `navigator.mediaDevices.getUserMedia` — mic → `micGain` →
  `MediaStreamDestination`, `ttsGain` → same destination (+ `monitorGain` →
  speakers when "let me hear it too"); the returned track is labelled
  "(XTelvoro)"; `say(b64)` decodes with `decodeAudioData`, ducks the mic in
  duck mode; posts `xt-voice-ready/state/started/done`. `voicebridge.js`
  (isolated world) relays `window.postMessage` ↔ `chrome.runtime`. The mic
  hooks when the desktop next opens it (place/answer a call) after the tab was
  loaded with XTelvoro installed.
- `sidepanel.js`: `accounts / current / teams`, `setCurrent(id)`,
  `allEngagements()` (every account's workitems tagged with `account`),
  `renderCallPanel()`, `callAction(name, target, w)` → `call-action` with
  `account: w.account`; refs cached per account (`refsBy`); setup form doubles
  as add/edit (`editingId`); ⚙ Accounts list; Piper voice UI (`piper-voices`,
  `piper-download` with `piper-status` polling, `piper-remove`); Updates
  (`update-now`).
- Tests: `tests/mock_thrio.js` (every endpoint above + `/__test/*` controls,
  a fake `/v1/audio/speech`, `/updates/latest.json`, a `/desktop` page that
  opens the microphone) and `tests/e2e.js` (Playwright `channel:'chromium'`,
  persistent context, `--load-extension`, fake media device; the test copy
  pre-grants the mock origin and lets both content scripts run on the mock
  desktop page). 23 scenarios (two mock tenants = two apps), ~1½ minutes, no network.

## Open / ideas
- Live confirmation of: SMS on the inbox campaign; dial, externaltransfer,
  queuetransfer, dtmf, record, disposition, hangup; the getUserMedia hook on
  the real desktop (WebRTC in-page; `all_frames:true` covers an iframe mic);
  Piper synthesis in the user's browser (voice download needs huggingface.co).
- Set own ACD status (`POST /users/api/status` — 405 on GET — body unknown).
- Transcript of what was said/heard (Telvoro has STT).
