# XTelvoro — extension source

This folder is the unpacked extension (what ships in
`releases/<version>/XTelvoro-Browser-Extension-<version>.zip`). Load it with
**chrome://extensions → Developer mode → Load unpacked**, or drop the zip onto
that page.

| File | Role |
|---|---|
| `manifest.json` | MV3 manifest. `key` pins the extension ID (`hejpcojgiaghgfdnfpckjfhinicgloml`) so updates keep settings. |
| `background.js` | Service worker: accounts → engines, badge, alerts, call-action routing, updates, voice (TTS) routing. |
| `offscreen.html/.js` | Offscreen document: one `PresenceEngine` per account (polling survives the worker sleeping) and the local Piper voice. |
| `thrio.js` | Thrio/NCC client + presence engine (login, directory, live sessions, workitems, call-action template runner). |
| `sidepanel.html/.css/.js` | The side panel: Team · Phone · Text · Recent, engagement cards, settings. |
| `options.html/.js` | Options page: status-word mapping shared by every account. |
| `inject.js`, `voicebridge.js` | Content scripts on the NCC agent desktop: mix synthesised speech into the microphone track. |
| `piper/` | Piper TTS (piper-tts-web + onnxruntime-web, bundled locally; voices download from Hugging Face on first use). `LICENSES.txt` lists the licences. |
| `icons/` | Toolbar / store icons. |

Developer notes live in `../docs/`; tests in `../tests/`
(`node tests/e2e.js` runs the extension in Chromium against a mock tenant).
