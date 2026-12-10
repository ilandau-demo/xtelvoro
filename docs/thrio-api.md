# Thrio (NCC) API calls XTelvoro uses

`{{domain}}` = the `location` returned by Authentication. Every call after
authentication sends `Authorization: <token>` (no `Bearer`). Call-control
calls additionally send `deviceid: <workitem.deviceId>` and
`nextiva-platform: next2`, as the agent desktop does. The public catalogue
(195 requests) is at https://api.thrio.com/ (Postman documenter); the subset
below is what the extension needs, in the shapes seen on real tenants.

## Authentication
| Call | Notes |
|---|---|
| `GET <login server>/provider/token-with-authorities` (HTTP Basic) | login server = `https://nextiva.thrio.io` or `https://next.nextiva.io`; reply `{location, clientLocation, token, authorities…}` |
| `POST {{domain}}/users/api/login` `{}` | creates the user session; reply is the merged user + session record (`_id`, `tenantId`, `settings.general.defaultCampaignId`, `personalInboxCampaignId`, `personalInboxNumber`) |
| `GET /users/api/session` | the session (line state, agent status) — documented, not needed by the extension |
| `POST /users/api/logout` | not used (the token is simply dropped) |

## Presence
| Call | Notes |
|---|---|
| `GET /data/api/types/user?rows=500&start=N` | directory (`_id`, `username`, `firstName`, `lastName`, `department`, `extension`, `title`…); no live status |
| `GET /data/api/types/status?rows=500` | ACD status catalogue: `{_id, name, status (type code), presentToAgent}` |
| `GET /data/api/types/session?rows=500` | **live state**: one row per logged-in user, `_id` = user id, `status` = type code (0 Available · 1 Logged in · 2 Logged out · 3 not ready · 4 no answer · −1 Working · −2 Wrap-up · −3 Busy (On Call) · −4 Ringing · −5 On hold), `statusStartedAt`, `lastStatusSelected`, `voiceState`, `inConference`. No row = offline |

## Workitems (engagements)
| Call | Notes |
|---|---|
| `GET /users/api/workitems` | `{total, objects:[…], count}` — all of my undispositioned workitems: `workitemId` = `callId` = `_id`, `channelType` (voice/sms/chat…), `type` (InboundCall/OutboundCall/AgentCall…), `state`/`actualState`, `ownedById`, `agentUsername`, `contact {firstName,lastName,emails,connections}`, `displayName`, `fromAddress`, `originalToAddress`, `callerId`, `campaignId`, `queueId`, `deviceId`, `mute`, `record`, `actions[]`, `chatMessages[]`, `clientContext`; also `currentUser` (SIP password / PIN / TURN token — never shown) |
| `POST /users/api/workitems/{{workitemId}}/disposition` — documented body `{"dispositionId"}`; the NCC desktop sends `{"id": dispositionId, "mediaType", "summary", "survey", …}` (XTelvoro sends both forms) | wrap-up; the workitem leaves the active list. On NCC a finished call stays listed (state `STATE_IN_REVIEW` / terminated) until dispositioned; the call summary the service writes onto the workitem is read from any `*summar*` field (`summaryStatus`, `summary {status,text}`, `aiSummary`…) |

## Call control (confirmed from the agent desktop unless marked *doc*)
| Action | Call |
|---|---|
| Hold | `POST /users/api/calls/{{callId}}/hold` `{}` |
| Resume | `POST /users/api/calls/{{callId}}/bridge` `{}` |
| Mute / Unmute (my line) | `GET /users/api/calls/muteme` / `DELETE /users/api/calls/muteme` — 404 without `deviceid` |
| Hang up | `POST /users/api/calls/{{callId}}/hangup` `{}` *doc* |
| Touch tones | `POST /users/api/calls/{{callId}}/dtmf/{{digits}}` `{}` *doc* (0-9 # *, `w` = ½ s pause) |
| Record / stop | `POST` / `DELETE /users/api/calls/{{callId}}/record` *doc* |
| Blind transfer to a user | `POST /users/api/calls/{{callId}}/usertransfer/{{userId}}` `{}` |
| Blind transfer to a number | `POST /users/api/calls/{{callId}}/externaltransfer` `{"number":"+1…","campaignId"}` *doc* |
| Transfer to a queue | `POST /users/api/calls/{{callId}}/queuetransfer/{{queueId}}` `{"priority":1-5}` *doc* |
| Warm transfer, step 1 (consult a user) | `POST /users/api/users/{{userId}}/calls` `{"campaignId","clientContext":{"transferContext":{"sourceWorkitemId","transferee":{"id":contactId}}}}` → `{workitemId:"AG-…"}` |
| Warm transfer, step 1 (consult a number) | `POST /users/api/calls` `{"to","campaignId","fromAddressOption","clientContext":{"transferContext":{…}}}` |
| Warm transfer, step 2 | `POST /users/api/calls/warmtransfer` `{"workitems":[source, consult]}` |
| Conference, step 1 | `POST /users/api/users/{{userId}}/calls` `{"campaignId"}` (or `POST /users/api/calls` for a number) |
| Conference, step 2 | `POST /users/api/calls/conferenceall` `{"addMe":true,"eventName":"Conference All","workitems":[consult, source]}` |
| Dial | `POST /users/api/calls` `{"to":"+1…","campaignId","fromAddressOption":1-4}` *doc* (1 campaign DID · 2 user DID · 3 state DID · 4 private DID) |
| Call a user | `POST /users/api/users/{{userId}}/calls` `{}` *doc* — rings my line first, then theirs |
| SMS | `POST /users/api/sms` `{"to","campaignId","fromAddressOption","message"}` *doc* — agent texts use the personal-inbox campaign |

## My status, supervisor, history
| Call | Notes |
|---|---|
| `POST /users/api/status` `{"statusId"}` · `PUT`/`POST /users/api/status/{{statusId}}` | set my ACD status — endpoint exists (405 on GET) but the body is not documented; XTelvoro tries these three shapes in order |
| `POST /users/api/supervisor/users/{{userId}}/listen` · `…/coach` · `…/join` · `…/record` · `DELETE /users/api/supervisor` | Listen / Whisper / Barge / Record / Stop (documented: Dashboards/User) |
| `GET /users/api/supervisor/users/{{userId}}/workitems` | a teammate's active engagements (supervisor view) |
| `GET /analytics/api/v1/types/workitems/history?rangeType=today&q=*` | finished workitems (Recent ☁); fields mapped defensively (`channelType`, `type`, `fromAddress`/`toAddress`, `contact`, `campaignId`, `createdAt`, `terminatedAt`, `dispositionName`) |

## Reference lists
| Call | Used for |
|---|---|
| `GET /data/api/types/campaign?rows=500` | campaign pickers (Phone / Text) |
| `GET /data/api/types/queue?rows=500` | transfer to queue |
| `GET /data/api/types/disposition?rows=500` | wrap-up (a campaign's own list via `campaign.dispositions`, or `disposition.campaignIds`) |
| `GET /data/api/types/contact?q=…&rows=30` | contact search (Phone tab) and Recent's number → name lookup (`q` = national digits, as the desktop searches) |
| `GET /data/api/types/contact/{{contactId}}` | 👤 open contact (phones, email, company, `notes.count`…) |
| `POST /data/api/types/contact` `{"name","firstName","lastName","phone","email","company"}` | 👤+ add contact |

All `/data/api/types/*` lists are `{data:[…], total}` with `start`/`rows`
paging; the client walks `start` until a page adds nothing.

## Documented but unused (for later)
`POST /users/api/calls/{{callId}}/voicemail`, `…/reserveagent/{{queueId}}`
(warm transfer to a queue), `POST /users/api/calls/conference` /
`DELETE` (enter / leave my conference room), `POST /users/api/calls/connectme`
(test my line), `…/reset`, `POST /users/api/workitems/{{id}}/working`,
`…/dnc`, `…/contacts/{{contactId}}`, supervisor calls under
`/users/api/supervisor/…` (listen, coach, join, record, terminate, logout,
an agent's workitems), `GET /analytics/api/v1/types/workitems/history`,
`GET /analytics/api/v1/types/recording`, `POST /acd/api/availability`
(real-time queue data), TEAMS presence subscription `POST /users/api/teams/subscribe`.
