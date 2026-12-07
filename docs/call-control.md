> **Status (XTelvoro 1.2.0):** this is the capture procedure used while the
> endpoints were being found. The action map now ships filled with the
> confirmed/documented requests (see `thrio-api.md` and `design-notes.md`);
> use this only if a tenant behaves differently.

# Call control — capturing the action endpoints (once, ~10 minutes)

The extension shows a call panel whenever your own session row says your
line is active, and offers Hold / Resume / Hang up / Complete plus Transfer,
Warm transfer and Conference on every contact. Each button sends the request
stored in **⚙ → Call control (action map)**. The map ships empty on purpose:
Thrio's call-action endpoints aren't public, and a guessed POST could drop a
live call. Fill it from the agent desktop like this.

## Capture
1. Open the Thrio agent desktop in Chrome, log in, press **F12** → **Network**.
2. Tick **Preserve log**, click the **Fetch/XHR** filter, then press the 🚫
   (clear) button so the list is empty.
3. Make or receive a test call. Then, one action at a time, do these in the
   desktop and watch which request appears right after each click:
   - **Hold**, then **Resume**
   - **Blind transfer** to a colleague (pick a user, not a number)
   - **Warm/consult transfer** to a colleague, then complete it
   - **Conference** a colleague in
   - **Hang up**, and **Complete** / wrap-up if the desktop has that step
4. For each one: right-click the request → **Copy** → **Copy as cURL (bash)**.
   Paste them all into a note. Replace the long `Authorization:` value with
   `TOKEN` before sending them to anyone.
5. Also click **⚙ → Call control → Show my session row** in the extension
   *while on the call* and copy that JSON. It tells us which field holds the
   workitem / channel id that the URLs use.

Send the cURLs + session row to me and I'll return the action-map JSON, or
fill it yourself:

## Action map format
```json
{
 "hold":       { "method": "POST", "path": "/workitems/api/.../{workitem}/hold", "body": "" },
 "resume":     { "method": "POST", "path": "...", "body": "" },
 "hangup":     { "method": "POST", "path": "...", "body": "" },
 "complete":   { "method": "POST", "path": "...", "body": "" },
 "transfer":   { "method": "POST", "path": "...", "body": "{\"userId\":\"{target}\"}" },
 "warm":       { "method": "POST", "path": "...", "body": "{\"userId\":\"{target}\"}" },
 "conference": { "method": "POST", "path": "...", "body": "{\"userId\":\"{target}\"}" }
}
```
- `path` can be a path (prefixed with the tenant `location`) or a full URL.
- Placeholders filled at click time: `{location}`, `{me}` (your user id),
  `{workitem}` (your `workingOn` / first active channel's workitem id),
  `{channel}` (first active channel id), `{target}` (the contact's user id),
  `{targetName}`, `{number}` (the contact's extension, if the directory has one).
- `body` is a string; JSON inside it is fine. Leave `""` for no body.
- The token header is added automatically; never paste a token into the map.

An action with an empty `path` just shows "not configured" — nothing is sent.
