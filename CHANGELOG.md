# Changelog

## 1.5.0 — 2026-12-10 — TTS scripts and random timeframes for scheduled calls
- **TTS script on a scheduled call.** The schedule editor has a script box:
  once the call connects, XTelvoro speaks it into the call through your agent
  desktop tab, the same way as *Speak into the call*. A blank line starts the
  next sentence, `[pause 3]` waits, `[tones 123#]` sends keypad tones, and
  `{number}`, `{time}` and `{date}` are filled in. *Wait N s after connect
  before speaking* (default 2), and **End the call when the script finishes**
  (on by default) hangs up — and dispositions, if one is chosen — right after
  the last sentence. *Hang up after N s* still works as a safety limit; a call
  the far end ends mid-script stops the script. The run log gains *connect*
  and *script* lines ("2 segments spoken", or why it stopped).
- **Random timeframe.** *Timing → Random within a timeframe*: a Start, an
  End, how many calls to place between them (e.g. 100 in an hour) and the
  minimum gap between two. The moments are drawn at random across the window
  once, and the list shows `0/100 done · next …`. A slot missed by more than
  15 minutes (Chrome was closed) is skipped rather than fired late.
- A scheduled call that finds your line busy (a previous scheduled call still
  running, or a real one) retries that slot 20 s later instead of stacking a
  second call; ▶ *Run one now* in random mode does not use up a planned slot.
- Tests: 37 scenarios.

## 1.4.0 — 2026-12-10 — scheduled calls and texts
- **⏱ on the Phone tab → Scheduled calls & texts.** A schedule names the
  account, call or text, a list of numbers (rotated through), the campaign
  and caller ID, a text message (with `{number}`), *hang up after N seconds*
  and *then disposition …* for calls, a start time, *every N minutes* (or
  once), a cap on runs, an end time and random jitter. Schedules run from the
  background on Chrome alarms while Chrome is open — the side panel can be
  closed — and switch themselves off when done; a missed slot (Chrome was
  closed) runs as soon as it starts again. ▶ runs one now. A run log shows
  every dial / text / hang-up / disposition with the workitem id and any
  error. Meant for filling a test tenant with activity: the calls go out
  through your login like any outbound call (your line rings first).
- Tests: 35 scenarios.

## 1.3.1 — 2026-12-10 — install page; status change fixed
- **Install folder & updates now live on a page that opens in a tab**
  (⚙ → Updates → *Choose install folder…* / *Install now* / *Open the install
  page*). Chrome does not expose the folder picker inside the side panel,
  which produced "This browser has no folder picker". The page picks the
  folder, checks for updates, installs in place and reloads the extension.
- **Status change** sent a wrong body (`HTTP 400`): the tenant's
  `/users/api/status` takes the status document from the catalogue (the
  desktop posts whole objects), and `/status/{id}` does not exist. XTelvoro
  now posts the catalogue entry, with two smaller shapes as fallbacks, and
  the toast/log show the server's own error text if all fail.
- The suggested action map includes the status and supervisor actions.

## 1.3.0 — 2026-12-10 — status control, supervisor tools, click-to-call, shortcuts, text alerts, server history
- **Set your own status.** The Team tab starts with your own row (name,
  status, how long) and a picker of the agent-selectable statuses from the
  tenant's catalogue (Available and the not-ready reasons). Picking one posts
  it to the tenant; presence follows on the next poll. The exact body of
  `/users/api/status` is not documented, so three shapes are tried in turn
  (`{statusId}` body, `PUT /status/{id}`, `POST /status/{id}`) and each
  attempt is logged — send the ⚙ log line if your tenant refuses all three.
- **Supervise a teammate.** Open someone who is on a call: a *Supervise*
  section lists their engagements (supervisor view) and offers 👂 Listen,
  🗣 Whisper (coach), ⤵ Barge (join), ⏺ Record and ⏹ Stop — the documented
  supervisor endpoints; needs supervisor rights on the tenant.
- **Right-click a phone number on any web page** → *Call "…" with XTelvoro*
  dials it (on your campaign), *Text "…" with XTelvoro* opens the Text tab
  with the number. The side panel opens by itself.
- **Keyboard shortcuts**: Alt+Shift+X opens XTelvoro, Alt+Shift+M mutes /
  unmutes, Alt+Shift+H holds / resumes the current account's live call; an
  "End call" command exists with no default key. Change them at
  `chrome://extensions/shortcuts`.
- **Incoming texts and chats notify you** with the first message and a
  *Reply in XTelvoro* button that opens that conversation.
- **Recent ☁ Load today from the server** pulls today's calls and texts from
  the Contact Center's history (duration, disposition, campaign) — useful on
  a fresh machine or after a restart; entries are marked ☁ and de-duplicated.
- Tests: 33 scenarios.

## 1.2.9 — 2026-12-07 — call summary viewer and editor
- **The NCC call summary is shown the way the desktop renders it.** The
  summary arrives as HTML from the desktop's editor; 📝 on the wrap-up card
  (and *Open summary* in the engagement details) opens it rendered — headings,
  lists, colours — in a viewer. **✎ Edit** turns it into a built-in rich-text
  editor (bold, italic, underline, lists, heading, clear, HTML source view);
  **Save** keeps your version and that is what goes out with the disposition,
  like editing it in the desktop. Copy as text or as HTML. A toast says when
  the summary is ready. Scripts, frames and event handlers in the HTML are
  stripped before display; nothing is loaded from outside the extension.
- Summaries are no longer cut at 2,000 characters.
- The details dialog shows a one-line text preview instead of raw markup.

## 1.2.8 — 2026-12-07 — dial or text by name, extension or number
- **Type-ahead in the dialer and in the Text "To" field.** As you type an
  extension, a number or a name, matching **teammates** (name, extension,
  mobile, with their live status dot) and **CRM contacts** (name, phone,
  company) appear underneath. 📞 calls straight from the list — a teammate
  through the user-call API, a contact on your campaign — and 💬 starts a text
  (contacts, and teammates who have a mobile; extensions can't be texted).
  Tapping a name just fills the field. Enter on a name picks the first match;
  Esc closes the list. Keypad presses search too.
- Teammate records now carry a phone/mobile when the directory has one.

## 1.2.7 — 2026-12-07 — Install now sets up the install folder itself
- With no install folder set, the update banner's **Install now (choose
  folder)** opens the folder picker, remembers the folder and installs in one
  go; *Update now* says why it downloaded a zip instead. The *Install folder*
  line explains what it is for.

## 1.2.6 — 2026-12-07 — update check outruns GitHub's CDN
- `raw.githubusercontent.com` caches `latest.json` for 5 minutes and ignores
  cache-busting, so right after a release *Update now* could say "Up to date".
  For a raw GitHub source the checker now also reads the file through the
  GitHub API (not CDN-cached) and uses whichever copy is newer; the first
  *Update now* asks once for api.github.com alongside the raw host.

## 1.2.5 — 2026-12-07 — add contacts from the Phone tab
- Phone tab → **Contacts** (now open by default) has **＋ Add**: a new CRM
  contact, prefilled with the number in the dialer (or the search text). Search
  results get 👤 to open the contact; calling or texting from a result keeps
  the contact on the Recent entry. (👤 on Recent rows and 👤+ on engagement
  cards remain the other two ways in.)

## 1.2.4 — 2026-12-07 — one-click updates in place
- **Update now updates the extension itself.** Choose the folder you loaded
  XTelvoro from (⚙ → Updates → *Choose install folder…*, once). From then on
  *Update now* downloads the release, writes it into that folder (manifest
  last, so a half-written update never has the new manifest) and reloads the
  extension — no zip download, no drag-and-drop, settings kept. Chrome asks
  once per session to confirm write access to the folder. Without an install
  folder the old flow (Download zip → drag onto the extensions page) remains,
  and the update banner offers *Install now* / *Download zip* accordingly.
- Zip reading happens in the extension (central directory +
  `DecompressionStream`), nothing new is loaded from anywhere.
- Tests: 26 scenarios (installer verified against the real release zip into
  an OPFS stand-in folder).

## 1.2.3 — 2026-12-07 — Recent knows your contacts; redial on the same campaign
- **Recent ↔ CRM contacts.** Numbers in Recent are looked up in the Contact
  Center's CRM (by the national digits, as the desktop searches) and shown by
  name; a 👤 on each row opens the contact (phones, email, company, location,
  external ID, note count, with call/text buttons) or, for an unknown number,
  **adds a contact** (first/last name, phone, email, company →
  `POST /data/api/types/contact`). Engagement cards get the same 👤 / 👤+.
  Lookups are cached locally so a number is named everywhere after one hit.
- **Redial reuses the call's campaign.** Every Recent entry remembers the
  campaign of the call or text; 📞 dials back on that campaign (the tooltip
  names it) and 💬 texts back on the original text's campaign, instead of the
  Phone/Text tab defaults. Calls placed from a contact remember the contact.
- Tests: 25 scenarios (Recent name resolution, add contact, campaign-true
  redial and text-back).

## 1.2.2 — 2026-12-07 — Piper works, NCC disposition like the desktop
- **Piper voice fixed.** "Speak failed: no available backend found … Failed
  to fetch" came from the bundled Piper library overriding the onnxruntime
  thread count with the PC's core count, which made onnxruntime look for its
  *threaded* wasm build (not shipped). The bundle is now pinned to the
  single-threaded runtime. Also worked around the library reporting a voice
  download as done before the files were written (the voice showed as not
  installed right after downloading). Synthesis is now exercised end to end
  in the tests with a stand-in voice (phonemizer → onnxruntime → WAV → 🔈 Test).
- **NCC disposition request matches the agent desktop** (from your HAR): the
  body carries the disposition's `id`, the workitem's `mediaType` and the
  `summary` text, alongside the documented `dispositionId`.
- **Summary lookup widened.** NCC lists a finished call with `summary: null`
  and the list may never carry the generated text, so for a wrap-up workitem
  the single-workitem record (`/users/api/workitems/{id}`) and the history
  record (`/analytics/api/types/workitems/{id}`) are read as well; a summary
  found there unlocks *Dispose*. ⚙ → Health shows what those answered
  (`wrapup_probe`). The "still pending" fallback is now 75 s (was 2 min) and
  the button's tooltip counts it down.
- When the last engagement ends, the old cards are dropped from the (hidden)
  panel instead of lingering until the next call.

## 1.2.1 — 2026-12-07 — NEXT and NCC apps, NCC wrap-up
- **Two agent desktops.** An account that logs in at `next.nextiva.io` uses
  the **NEXT** app, one at `nextiva.thrio.io` the **NCC** app (its API at
  `api.thrio.io`). "Say into the call" now sends the speech to the desktop tab
  of the app the engagement's account belongs to, and the error/status lines
  name that app ("open nextiva.thrio.io…"). ⚙ → Voice shows, per app, whether
  the desktop tab is seen and whether its microphone is hooked (and how).
- **Microphone hook works on either stack.** Besides
  `navigator.mediaDevices.getUserMedia`, XTelvoro now hooks the legacy
  callback `getUserMedia`, `RTCPeerConnection.addTrack` / `addStream` and
  `RTCRtpSender.replaceTrack`, so whichever way the desktop hands the mic to
  WebRTC, the call gets mic + speech. (If an NCC agent's phone is a desk phone
  or the Connect desktop app rather than the browser, there is no browser mic
  to speak into — the panel says so.)
- **NCC wrap-up with dispositions.** After a call ends the engagement stays as
  a *Wrap-up* card instead of vanishing. It lists the dispositions of the
  workitem's **campaign** (from the campaign's own disposition list, or the
  dispositions that name the campaign; all of them when neither exists) and
  the **Dispose** button waits for the summary service: it stays disabled
  while the workitem reports the summary as pending, enables once it is
  done (or failed), and the summary text appears in the card details. If the
  workitem has no summary field at all the button enables after 20 s; if the
  summary is still pending after 2 min it enables with a warning. ⋯ keeps a
  "Dispose now (skip the wait)" escape hatch. Summary detection reads any
  workitem field containing "summar" (e.g. `summaryStatus`, `summary.status`,
  `aiSummary`); the details dialog shows which field was used — tell me if
  your tenant names it differently.
- Tests: 23 scenarios (two tenants/apps, NCC-style desktop, wrap-up flow).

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
