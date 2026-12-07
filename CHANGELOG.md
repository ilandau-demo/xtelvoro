# Changelog

## 1.2.0 — 2026-12-07 — XTelvoro: accounts, Piper voice, Update now
- **Renamed to XTelvoro.** Same extension ID (`hejpcojgiaghgfdnfpckjfhinicgloml`),
  so dropping the new zip onto `chrome://extensions` keeps every setting.
  Messages, badge, notifications, tab labels and the microphone label all say
  XTelvoro now.
- **Up to 8 accounts**, like Telvoro's 8 lines. ⚙ → Accounts lists them with a
  live dot, enable/disable, Edit, Remove and ＋ Add account; the setup form has
  an *Account name*. With more than one account a picker appears above the
  tabs: the Team, Phone and Text tabs act on the selected account (campaign
  choices are remembered per account), while the engagement cards show
  **every** account's active workitems, tagged with the account name, and each
  Hold / transfer / text goes out with that account's login. The toolbar badge
  and its tooltip aggregate all accounts. An existing single login migrates
  automatically.
- **Piper is the default voice** — the same free, local text-to-speech Telvoro
  uses. `piper-tts-web` + `onnxruntime-web` are bundled inside the extension
  (no remote code); voices (20–70 MB) download from Hugging Face on first use
  and stay in the browser. ⚙ → Voice lists the voices (installed ones first),
  with Download / Remove / refresh and a progress line; default
  `en_US-lessac-medium`. OpenAI-compatible and ElevenLabs remain as options.
  🔈 Test plays the generated audio locally and shows the provider, voice and
  synthesis time.
- **Updates: "Update now."** The old *Save source* button is gone. *Update
  now* saves the source (asking for its host the first time), checks it and,
  when a newer version is published, downloads the zip and opens
  `chrome://extensions` straight away; *Check only* just checks. The source
  is pre-filled with this repository's `releases/latest.json`.
- Options page: the status-word mapping now applies to every account; "raw
  statuses seen" merges all tenants.
- After a transfer, hang-up or wrap-up the card disappears at once instead of
  on the next poll (the fix for a stale card being used as the source of a
  warm transfer).
- Tests rebuilt: `tests/e2e.js` + `tests/mock_thrio.js`, 20 scenarios
  including two accounts, aggregated engagements, account removal, the
  8-account cap, Piper's phonemizer and ONNX runtime loading under the
  extension CSP, and the Update-now flow.
- Repository created, modelled on Telvoro's (`releases/`, `webstore/`,
  `docs/`, `tests/`, `build.sh`).

## 1.1.0 — 2026-12-04 — dialer, texts, speak into the call, updates
- Phone tab: dialer with campaign / caller-ID pickers, keypad tones into the
  selected engagement, call a teammate, contact search.
- Text tab: SMS thread of the selected engagement, reply / new text (new
  texts use the personal-inbox campaign), quick texts with placeholders.
- Say into the call: text-to-speech (OpenAI-compatible or ElevenLabs) mixed
  into the NCC agent desktop's microphone via a content script; phrase
  buttons.
- Recent tab. Updates from a `latest.json` source with download + banner +
  notification. 46 end-to-end checks.

## 1.0.x — 2026-12-01 … 12-03 — call control
- Engagement cards from `GET /users/api/workitems` (type, contact, workitem
  ID on tap), Hold / Resume (`hold` / `bridge`), Mute / Unmute (`muteme` GET /
  DELETE with the workitem's `deviceid` and `nextiva-platform: next2`),
  transfer to a user (`usertransfer/{userId}`), two-step warm transfer and
  conference (consult call → `warmtransfer` / `conferenceall`), optimistic
  button swaps, a copyable failure log, the editable action map.
- Presence from the ACD session store (`/data/api/types/session` status
  codes; −3 = Busy (On Call)); Online filter first; Status / Name views;
  custom groups; queue list removed; logged-in user hidden.

## 0.1.0 — 2026-11-28 — first build
- Extension-only team presence for Nextiva Contact Center: username +
  password + login-server dropdown (`https://nextiva.thrio.io`,
  `https://next.nextiva.io`), directory + live status, alert rules, badge.
