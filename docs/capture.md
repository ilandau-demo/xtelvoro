> **Status (XTelvoro 1.2.0):** this is the capture procedure used while the
> endpoints were being found. The action map now ships filled with the
> confirmed/documented requests (see `thrio-api.md` and `design-notes.md`);
> use this only if a tenant behaves differently.

# Finding the live-status source on your tenant (10 minutes, once)

The extension already works in **polling** mode using only the confirmed Thrio
endpoints. Two things still depend on your tenant and are worth a quick look:

1. **Which field on the user record carries live status.** `Check` prints the
   field it auto-detected and a sample record. If it says *NOT DETECTED*, find
   the field in the sample and type its dotted path into *Status field override*
   (e.g. `presence.state`).
2. **Whether the agent desktop pushes status over a socket.** If it does, the
   extension can switch from polling to real-time with no code change.

## Step 1 — see what the desktop uses
1. Log in to the Thrio / Nextiva agent web app in Chrome.
2. Open DevTools (F12) → **Network** tab → tick **Preserve log**.
3. Click the **WS** filter. Reload the page.
   - A row appears → it's a websocket. Click it → **Messages** sub-tab. Leave
     it open, then have a colleague change status; note the frame that arrives.
   - No row → click the **Fetch/XHR** filter instead and watch what repeats
     every few seconds while the status panel is open (that's the poll — copy
     its path and compare with `/data/api/types/user`; if it's a different
     path, tell me and I'll add it).
4. Also look at the first **Fetch/XHR** calls after login: you should see
   `token-with-authorities` and probably `/users/api/login`. If status only
   appears after `/users/api/login`, say so — the engine can call it after
   login.

## Step 2 — what to copy for websocket mode
From the WS row, note:
- **Request URL** (right-click → Copy → Copy URL). Replace the tenant host with
  `{wslocation}` and the token with `{token}` when pasting into the extension.
- **Sec-WebSocket-Protocol** request header, if any (→ *Sub-protocols*).
- The **first frame the browser sends** (green ↑ arrow), if any (→ *Subscribe
  frame*). STOMP looks like `CONNECT\naccept-version:1.2…`; socket.io looks
  like `40` or `42["subscribe",{…}]`.
- Any small frame repeated on a timer (→ *Heartbeat frame* + seconds).
- One **status-change frame** (red ↓ arrow). Find the user id and the status
  inside it; their JSON paths go into *Frame: user id path* / *status path*.

Switch *Transport* to **WebSocket**, fill those in, Save. The side panel footer
says `websocket · live` when frames flow. ⚙ → *Health / diagnostics* shows the
last 50 raw frames (`ws_frames`) so you can adjust the paths without reloading.

## Step 3 — status words
⚙ on the options page lists every raw status string seen on your tenant.
Map any that show as *Unknown* in the Status-mapping editor.

Paste the URL, the headers and one status frame back to me if you want the
defaults pre-filled for your tenant.
