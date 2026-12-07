# XTelvoro browser extension — privacy policy

_Last updated: 2026-12-07_

XTelvoro is a front end for a Nextiva Contact Center (Thrio) tenant. It
handles your data as follows.

**What it stores on your device**
- Your preferences (filters, pinned people, custom groups, alert rules, quick
  texts and phrases, voice settings) in the browser's extension storage.
- For each account you add (up to 8): the login server you chose and your own
  Contact Center username and password, in the browser's local extension
  storage on this device. They are used solely to sign in to that server and
  are never sent anywhere else. Removing an account, or the extension, deletes
  them.
- A short log of the call-control requests you triggered (for
  troubleshooting), in session storage; it is cleared when the browser closes.

**Where data goes**
- The extension connects directly to the Contact Center server you entered,
  to read your tenant's directory and live status, your own active
  engagements (calls, texts, chats), reference lists (campaigns, queues,
  dispositions, contacts) and to carry out the actions you click (hold,
  mute, transfer, conference, dial, send a text, wrap up).
- Speech: with the default **Piper** voice, text-to-speech runs inside the
  browser; the voice files are downloaded once from Hugging Face
  (huggingface.co) and cached in the browser. If you choose an
  OpenAI-compatible or ElevenLabs voice, the text you type to be spoken is
  sent to that provider with the API key you entered.
- Updates: when you set or use an update source, the extension fetches that
  `latest.json` and, on request, the release zip from it.
- The extension contacts no other server, loads no remote code, and includes
  no analytics or advertising.

**Microphone**
On the Contact Center agent-desktop page, XTelvoro mixes the speech you ask
it to say into the microphone stream the page already uses for your call.
It does not record, store or transmit microphone audio.

**Data we collect**
None. The developer has no server and receives no data from the extension.

**Contact**
Questions: open an issue at https://github.com/ilandau-demo/xtelvoro.
