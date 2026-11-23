# Rocky Gateway — Operations Manual

Version 1.0.6 · A DSH plugin that exposes Bots, group chats, channels and an MCP server over HTTP.

> This is the single manual for the plugin. It replaces the two earlier Chinese handbooks
> (usage manual and external-integration guide), which covered the same ground.

---

## 1. What it does

| Capability | Summary |
|---|---|
| Bot bridge | `POST /notify` injects a message into a Bot's **real conversation**; `GET /replies` returns that turn's answer |
| Channels | Every Bot or group chat can get a channel: its own **URL + token**, rotatable at any time |
| Group chat relay | A channel message is posted as a user turn; each member's reply is recorded with the sender |
| Settings UI | Settings → Rocky Gateway → channels panel: create, copy, rotate, delete, download manual |
| Public relay | Optional relay bound to `0.0.0.0:<port>`; **allow-listed business paths only**, off by default and not restored after a restart |
| MCP server | JSON-RPC 2.0 over HTTP with SSE support; 12 tools for chats, channels and history |
| Built-in API | Tasks, users, workspaces, memory and models are still available |

---

## 2. Security model

Four kinds of credentials, each with a different scope. They are never interchangeable.

| Credential | Format | Scope |
|---|---|---|
| Admin token | `dsh-admin-…` (32+ bytes, CSPRNG) | Manage the gateway: enable/disable, users, workspaces, channels, tokens, public relay, MCP |
| User API key | `dsh-…` | Submit tasks, read its own results, read channel list **with tokens masked** |
| Channel token | `chk-…` | Send/read messages and read history of **that channel only** |
| MCP token | `mcp-…` | Admin-equivalent access through the MCP endpoint |

Rules the plugin enforces:

- **No endpoint returns a token without authentication.** `GET /api/dsh/_gw/status` returns a
  non-secret summary only; `/config` masks secrets; `/setToken` does not echo the token back.
- The admin token is generated on first start with `crypto.randomBytes` and stored in
  `$DSH_HOME/.dsh-api/gateway-config.json` with mode `0600`. There is **no default token**.
- Token comparisons use `crypto.timingSafeEqual`.
- Channel listing shows `token` only to the admin; user keys receive `tokenMasked: true`.
- Request bodies are capped at 1 MiB (`413` beyond that).
- CORS is closed by default: `Access-Control-Allow-Origin` is echoed only for same-origin
  requests or origins listed in the CORS allow-list. There is no wildcard.
- Both allow-lists (CORS origins and public-relay paths) are edited in the settings UI
  (**Allow-lists** panel) or via `POST /api/dsh/_gw/security`; the relay always excludes `/_gw`.
- Workspace paths must stay inside `workspaceRoot` (default: the DSH working directory).
- Task cancellation is authorized against the submitting user.

### Where to get the admin token

```bash
# Linux / macOS
cat "$DSH_HOME/.dsh-api/gateway-config.json" | grep adminToken      # $DSH_HOME defaults to ~/.ds-bot
# Windows PowerShell
Get-Content "$env:DSH_HOME\.dsh-api\gateway-config.json"
```

The settings UI no longer receives the token. Paste it once into the **Admin Token** field;
the browser keeps it in `localStorage` under `rocky-gateway-admin-token`.

---

## 3. Install and upgrade

```bash
# pnpm must be available; on this machine:
export PATH="$HOME/DS Bot/.bin:$PATH"
dsh plugin --profile ds-bot add "file:/path/to/rocky-gateway"
```

Two copies matter in a running DSH desktop app:

1. `~/.ds-bot/profiles/ds-bot/node_modules/rocky-gateway` — the installed copy used by hot reload.
2. `<DSH working dir>/dist/rocky-gateway` — the snapshot the app loads at startup.

After editing plugin sources, reinstall **and** sync the snapshot, then toggle the plugin:

```bash
dsh plugin --profile ds-bot add "file:/path/to/rocky-gateway"
rsync -a --delete --exclude .git /path/to/rocky-gateway/ "/path/to/dist/rocky-gateway/"
# then: Plugin Manager → include:rocky-gateway off → on
```

Upgrading from 1.0.1 or earlier: the old default token `dsh-admin-2024` is gone. On first start
of 1.0.2 a random token is generated **only if the config file has none** — an existing token is
kept, so read it from the config file after upgrading.

---

## 4. Control API (`/api/dsh/_gw/*`)

All endpoints below require `x-api-key: <adminToken>` (or `Authorization: Bearer …`) unless marked
public.

| Method | Path | Purpose |
|---|---|---|
| GET | `/status` | Public, non-secret summary (`adminAuthed` tells you whether your token was accepted) |
| POST | `/toggle` | Enable/disable the business API |
| GET | `/mcp` | MCP state (token included; admin only) |
| POST | `/mcp` | `{enabled}` to start/stop, `{rotate:true}` to rotate the MCP token (invalidates sessions) |
| GET | `/public` | Public relay state |
| POST | `/public` | `{enabled:true, port}` or `{enabled:false}` |
| GET | `/config` | Config path and redacted values |
| GET/POST | `/security` | Read/update `corsOrigins` and `relayAllow` (admin) |
| POST | `/setToken` | Replace the admin token (`{"token":"…"}`); nothing is echoed |
| GET | `/doc` | Public; downloads this manual as Markdown |

```bash
ADMIN=$(jq -r .adminToken "$DSH_HOME/.dsh-api/gateway-config.json")
curl -s -H "x-api-key: $ADMIN" http://127.0.0.1:37901/api/dsh/_gw/status
```

---

## 5. Channels

A channel is one target (Bot or group chat) plus a URL and a token.

```bash
# create
curl -X POST -H "x-api-key: $ADMIN" -H 'Content-Type: application/json' \
  -d '{"type":"bot","target":"Chief","name":"chief"}' \
  http://127.0.0.1:37901/api/dsh/channels

# send
curl -X POST -H "x-api-key: chk-…" -H 'Content-Type: application/json' \
  -d '{"text":"hello"}' \
  http://127.0.0.1:37901/api/dsh/ch/<channelId>/messages

# read new messages / full history
curl -H "x-api-key: chk-…" "http://127.0.0.1:37901/api/dsh/ch/<channelId>/messages?since=0"
curl -H "x-api-key: chk-…" "http://127.0.0.1:37901/api/dsh/ch/<channelId>/history?limit=100"

# rotate the channel token (admin)
curl -X POST -H "x-api-key: $ADMIN" http://127.0.0.1:37901/api/dsh/channels/<channelId>/rotate
```

- Bot channels deliver into the live conversation; replies are collected per turn.
- Group channels post as a user turn; member replies are stored with the sender name.
- History reads the DSH session store (Bots) or the group ledger (groups), so it survives restarts.
- Channel records live in `channels.json` (mode `0600`, `.bak` kept); a corrupt file is rolled back.

---

## 6. MCP server

Endpoint: `POST /api/dsh/mcp` (JSON-RPC 2.0). Authentication is header-only:
`x-api-key: mcp-…` (or an admin token). **Tokens in the URL query are rejected.**

Three transports share the endpoint:

| Client | How it connects | Response |
|---|---|---|
| Simple POST client | plain POST, no `Accept` | `application/json` |
| Streamable HTTP | POST with `Accept: text/event-stream` | SSE, one `event: message`, then close |
| Legacy HTTP+SSE | GET with `Accept: text/event-stream` | long-lived stream; first event `endpoint` → POST there |

Details:

- `initialize` returns `Mcp-Session-Id`; clients should echo it back.
- Legacy clients receive `event: endpoint` with `/api/dsh/mcp?sessionId=…`; if the client only sent
  credentials on the GET, the POST can authenticate with that `sessionId` for 24 hours.
- `DELETE /api/dsh/mcp?sessionId=…` closes the session.
- Heartbeat comment every 25 s; disabling MCP or reloading the plugin closes every stream.
- Rotating the MCP token closes streams and clears sessions, so old `sessionId`s stop working.
- GET without `Accept: text/event-stream` returns `405`; missing credentials return `401`.

```json
{ "mcpServers": { "rocky-gateway": {
  "type": "http",
  "url": "http://127.0.0.1:37901/api/dsh/mcp",
  "headers": { "x-api-key": "mcp-…" }
} } }
```

Legacy clients can use the same URL with `"type": "sse"`.

### Tools (12)

`list_chats`, `list_channels`, `channel_info`, `send_message`, `read_messages`, `read_history`,
`create_channel`, `create_bot`, `create_group`, `notify_bot`, `bot_replies`, `history_by_session`.

`list_channels` returns channel tokens because the MCP token is admin-equivalent.

---

## 7. Public relay

The relay binds `0.0.0.0:<port>` and proxies to the local DSH web server.

- **Off by default, and it does not come back after a restart.** Enable it explicitly each time.
- Default allow-list (everything else is `403`):
  `/api/dsh/ch/`, `/api/dsh/history`, `/api/dsh/mcp`, `/api/dsh/bots`, `/api/dsh/channels`,
  `/api/dsh/chats`, `/api/dsh/targets`, `/api/dsh/health`. Edit it in the settings UI; entries must start with `/api/dsh/`, wildcards are
  rejected, and `/_gw` is always stripped.
- `/api/dsh/_gw/*` is never exposed. Admin endpoints stay local-only.
- Requests are forwarded with `X-Forwarded-Host/Proto/For`, so returned channel `endpoint`s use the
  public address automatically.

**The relay speaks plain HTTP.** For anything beyond a trusted LAN, terminate TLS in front of it
(nginx, Caddy, a tunnel) and keep the admin token out of that path. Channel and MCP tokens are still
required per request; treat them as bearer secrets.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Edits to the plugin seem ignored | The app loads the `dist/rocky-gateway` snapshot; reinstall + sync `dist` + toggle the plugin |
| `duplicate … route` in the log | Two plugin instances registered the same route; turn the plugin off, then on; restart DSH if it persists |
| MCP still answers like an old build | A stale prefix route is still registered; 1.0.2 registers the exact path so matching prefers the new handler. A full process restart clears the old one |
| `401 admin key required` | The admin token is in the config file; paste it into the UI or send it as `x-api-key` |
| `413` | Request body over 1 MiB |
| `path escapes workspace root` | Workspace paths must stay under `workspaceRoot` |
| `bot not found` | Check the exact name with `GET /api/dsh/bots` |
| Injected message, empty `/replies` | The bridge listener was not bound; toggle the plugin |
| 400 with invalid JSON | Non-ASCII query values must be URL-encoded |

---

## 9. Data and files

| File | Content | Mode |
|---|---|---|
| `gateway-config.json` | Admin token, flags, relay port, MCP token, CORS list, workspace root | `0600` |
| `users.json` | Users and API keys | `0600` |
| `workspaces.json` | Workspace records | `0600` |
| `channels.json` (+ `.bak`) | Channels and channel tokens | `0600` |
| `~/.ds-bot/bot/state.json` | Bot name → session id (read-only for the plugin) | — |
| `~/.ds-bot/bot/ledger/group-*.jsonl` | Group chat history | — |

`$DSH_HOME` defaults to `~/.ds-bot`.

---

## 10. Changelog

- **1.0.6** — `/api/dsh/chats` and `/api/dsh/targets` added to the default relay allow-list so
  browser clients (e.g. jcssznzs workbench) work through the public relay.
- **1.0.5** — In-UI usage guide rewritten into five sections (credentials, channels, MCP, relay,
  limits/troubleshooting); the help panel now matches the 1.0.2+ security model.
- **1.0.4** — Settings page redesigned: card layout, status pills, stat tiles, grouped sections,
  unified form controls and injected stylesheet (no build step).
- **1.0.3** — Allow-lists and admin token are editable in the settings UI:
  `GET/POST /api/dsh/_gw/security` for `corsOrigins` + `relayAllow`, plus a “generate and apply a new
  admin token” button that shows the token once.
- **1.0.2** — Security release: random admin token (no default), no token in unauthenticated
  responses, constant-time token checks, CORS allow-list, 1 MiB body cap, channel tokens masked for
  user keys, task-cancel ownership check, MCP without URL tokens, MCP token rotation clears
  sessions, workspace path confinement, `0600` credential files, relay allow-list and no auto
  restore, fixed `stopMcp()` being called when the relay was disabled. Docs consolidated into this
  English manual.
- **1.0.1** — MCP SSE (Streamable HTTP + legacy HTTP+SSE), exact-path route registration.
- **1.0.0** — First packaged release with channels, management UI and built-in docs.
