# 磐石网关 Rocky Gateway 接口文档

DSH 业务系统 HTTP API 网关对外接口的完整参考。对接开发请以本文档为准。

- 基础路径：由 DSH 的 `webServer` 挂载，默认前缀 `/api/dsh`
- 数据格式：请求/响应均为 JSON（`Content-Type: application/json`）
- 鉴权：控制端点用 **admin token**，业务端点用 **用户 apiKey**；通过请求头传递（二选一）：
  - `x-api-key: <token>`
  - `Authorization: Bearer <token>`
- 跨域：响应头已启用 CORS（`Access-Control-Allow-Origin: *`），浏览器可直接调用

## 目录

- [1. 鉴权与通用说明](#1-鉴权与通用说明)
- [2. 控制端点（始终在线）](#2-控制端点始终在线)
- [3. 业务端点（默认关闭）](#3-业务端点默认关闭)
- [3.6 模型列表](#36-模型列表)
- [4. 错误格式](#4-错误格式)
- [5. 快速开始（对接示例）](#5-快速开始对接示例)
- [6. Bot 会话桥](#6-bot-会话桥)
- [7. 多通道](#7-多通道)
- [8. 内置文档与配置](#8-内置文档与配置)

---

## 1. 鉴权与通用说明

| 角色 | 凭证 | 获取方式 | 权限 |
|---|---|---|---|
| admin | admin token | 1.0.2 起随机生成，见 `$DSH_HOME/.dsh-api/gateway-config.json`（0600）；可用 `setToken` 或设置页更换 | 启停服务、管用户/工作区、建删通道、换通道 token、看文档配置 |
| user | apiKey | 创建用户时返回 | 提交任务、查询任务、读写记忆、看会话总览与通道 |
| channel | 通道 token（`chk-…`） | 建通道时返回，可随时 `/channels/:id/rotate` 轮换 | 只收发该通道的消息 |

> ⚠️ admin token 管的是网关本身，**不是某个会话的对话凭证**。要和某个 Bot 或群聊对话，请用该会话的通道（URL + 通道 token）。

> ⚠️ `GET /api/dsh/_gw/status` 会返回当前 `adminToken`，请勿暴露给不可信方。

---

## 2. 控制端点（始终在线）

网关启动即注册，**无需启用业务端点**即可访问。

### 2.1 网关信息

`GET /api/dsh/_gw`

免鉴权。返回：

```json
{ "name": "rocky-gateway", "version": "1.0.0", "enabled": false }
```

### 2.2 查询状态

`GET /api/dsh/_gw/status`

免鉴权，只返回非敏感摘要；**任何令牌都不出现在响应里**。带 admin token 请求时 `adminAuthed` 为 `true`。

```json
{
  "enabled": false,
  "adminAuthed": false,
  "users": 3,
  "workspaces": 2,
  "public": { "enabled": false, "port": 8787, "addresses": [] },
  "mcp": { "enabled": true, "tools": ["list_chats", "…"] },
  "tokenFile": "/home/…/.dsh-api/gateway-config.json",
  "workspaceRoot": "/home/…/DS Bot"
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| enabled | boolean | 业务端点是否已启用 |
| adminAuthed | boolean | 请求头里的 token 是否被接受 |
| users / workspaces | number | 已注册用户数 / 工作区数 |
| public | object | 对外监听状态（地址、命中数） |
| mcp | object | MCP 是否开启、工具名 |
| tokenFile | string | 管理 token 所在文件（权限 0600），需自行读取 |
| workspaceRoot | string | 工作区路径允许的根目录 |

### 2.3 启停业务端点

`POST /api/dsh/_gw/toggle`

需 admin token。无请求体。每次调用切换一次状态。返回：

```json
{ "enabled": true }
```

### 2.4 修改 admin token

`POST /api/dsh/_gw/setToken`

需 admin token。请求体：

```json
{ "token": "my-new-admin-token" }
```

返回：

```json
{ "ok": true, "tokenSet": true }
```

新 token 不会回显；调用方自己输入了什么就是什么。

### 2.5 白名单配置

`GET /api/dsh/_gw/security`（admin）：

```json
{
  "corsOrigins": ["https://ops.example.com"],
  "relayAllow": ["/api/dsh/ch/", "/api/dsh/mcp"],
  "defaultRelayAllow": ["/api/dsh/ch/", "/api/dsh/history", "/api/dsh/mcp", "/api/dsh/bots", "/api/dsh/channels", "/api/dsh/chats", "/api/dsh/targets", "/api/dsh/health"]
}
```

`POST /api/dsh/_gw/security`（admin）：

```bash
curl -X POST -H "x-api-key: <adminToken>" -H 'Content-Type: application/json' \
  -d '{"corsOrigins":["https://ops.example.com"],"relayAllow":["/api/dsh/ch/","/api/dsh/mcp"]}' \
  http://127.0.0.1:37901/api/dsh/_gw/security
```

- `corsOrigins`：每项必须是 `http(s)://host[:port]`，`*` 会被拒；留空表示只允许同源
- `relayAllow`：必须以 `/api/dsh/` 开头；通配符会被拒；`/_gw` 条目会被自动剔除
- 两处都能在设置页「安全与白名单」面板里改，改完立即生效并持久化

### 2.6 对外监听（0.0.0.0 中继）

DSH 自身拒绝绑定 wildcard 地址，插件用内建中继实现等效效果：在 `0.0.0.0:<port>` 监听，只转发**白名单**路径，其余返回 403：

`/api/dsh/ch/`、`/api/dsh/history`、`/api/dsh/mcp`、`/api/dsh/bots`、`/api/dsh/channels`、`/api/dsh/chats`、`/api/dsh/targets`、`/api/dsh/health`。

管理接口 `/api/dsh/_gw/*` **永远不对外**。

`GET /api/dsh/_gw/public`（admin token）：

```json
{
  "enabled": true,
  "port": 8787,
  "addresses": ["http://192.168.1.20:8787/api/dsh"],
  "hits": 12,
  "lastHitAt": 1795050578619,
  "scope": "only /api/dsh/*"
}
```

`POST /api/dsh/_gw/public`（admin token）：

```bash
curl -X POST -H "x-api-key: <adminToken>" -H 'Content-Type: application/json' \
  -d '{"enabled":true,"port":8787}' http://127.0.0.1:37901/api/dsh/_gw/public
```

- 端口持久化在 `gateway-config.json`，但**重启后不会自动恢复**，必须每次显式开启
- `addresses` 列出本机非回环 IPv4，直接给其他机器用
- 只放行上面的白名单路径，DSH 界面、用户/工作区/任务接口都不对外
- 明文 HTTP，token 会在网络上传输；跨网段必须用 TLS 反代（nginx/Caddy/隧道）+ IP 白名单
- **地址自动切换**：中继会透传 `x-forwarded-host`，所以通过对外端口调用 `GET /channels`、`GET /ch/<id>` 时，返回的 `endpoint` 是对外地址；本机调用仍是本机地址。外部前端直接取 `endpoint` 即可
- 通道定义写在 `channels.json`，每次覆盖前保留 `.bak`；文件为空或损坏时启动会自动从备份回滚

---

## 3. 业务端点（默认关闭）

通过 `POST /api/dsh/_gw/toggle` 启用后可用。**admin 端点需 admin token，user 端点需用户 apiKey**。

### 3.1 健康检查

`GET /api/dsh/health`

免鉴权。返回：

```json
{ "ok": true, "providers": ["spawn"], "users": 3, "workspaces": 2 }
```

### 3.2 用户管理（admin）

**创建用户**

`POST /api/dsh/users`

请求体：

```json
{ "name": "业务系统A" }
```

返回（`apiKey` 仅此一次返回，务必保存）：

```json
{ "id": "u-xxx", "name": "业务系统A", "apiKey": "dsh-xxxxxxxxxxxx", "createdAt": 1787547881667 }
```

**用户列表**

`GET /api/dsh/users`

返回：

```json
[ { "id": "u-xxx", "name": "业务系统A", "apiKey": "dsh-xxx", "createdAt": 1787547881667 } ]
```

**删除用户**

`DELETE /api/dsh/users/:id`

返回：

```json
{ "deleted": true, "id": "u-xxx" }
```

### 3.3 工作区管理（admin）

**创建工作区**

`POST /api/dsh/workspaces`

请求体（`path` 必填，指向 DSH 可访问的本地目录）：

```json
{ "path": "D:/projects/my-app", "name": "我的项目" }
```

返回：

```json
{ "id": "ws-xxx", "name": "我的项目", "path": "D:/projects/my-app", "hostSessionId": "host-ws-xxx", "nativeId": "xxx", "createdAt": 1787547881667 }
```

**工作区列表**

`GET /api/dsh/workspaces`

**删除工作区**

`DELETE /api/dsh/workspaces/:id`

### 3.4 任务提交（user）

**提交任务**

`POST /api/dsh/task`

请求体（`workspaceId` 与 `prompt` 必填；`provider`/`model`/`maxTokens`/`images` 可选）：

```json
{
  "workspaceId": "ws-xxx",
  "prompt": "请帮我分析一下项目里的 TODO 列表",
  "provider": "deepseek",
  "model": "deepseek-chat",
  "maxTokens": 4096,
  "images": [
    { "data": "<base64>", "mediaType": "image/png", "name": "截图.png" }
  ]
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| workspaceId | string | ✅ | 目标工作区 id |
| prompt | string | ✅ | 任务指令 |
| provider | string | 可选 | 指定 provider（与 model 成对） |
| model | string | 可选 | 指定模型（与 provider 成对） |
| maxTokens | number | 可选 | 输出 token 上限（正整数） |
| images | array | 可选 | base64 图片数组，每项 `{ data, mediaType, name? }` |

`images` 说明：

- `data`：图片的 base64 内容（canonical base64）
- `mediaType`：仅支持 `image/png` / `image/jpeg` / `image/webp` / `image/gif`（DSH 平台白名单）
- `name`：可选，原始文件名
- 数量与总大小受 DSH 平台配置限制（默认单条消息 20 张、总量 200MB），超限返回 400
- 图片会随消息一起交给模型（需要模型支持视觉输入）

返回：

```json
{ "taskId": "task-xxx", "sessionId": "mem-u-xxx-ws-xxx", "workspaceId": "ws-xxx", "userId": "u-xxx" }
```

**查询任务**

`GET /api/dsh/task/:taskId`

返回：

```json
{
  "taskId": "task-xxx",
  "status": "running",          // running | done
  "output": "分析结果文本...",
  "messages": [
    { "role": "user", "seq": 5, "text": "..." },
    { "role": "assistant", "seq": 6, "text": "..." }
  ],
  "sessionId": "mem-u-xxx-ws-xxx",
  "workspaceId": "ws-xxx",
  "submittedAt": 1787547881667
}
```

**取消任务**

`POST /api/dsh/task/:taskId/cancel`

返回：

```json
{ "taskId": "task-xxx", "cancelled": true }
```

### 3.5 记忆读写（user）

**读取记忆**

`GET /api/dsh/memory?workspace=<workspaceId>`

返回该 (用户 × 工作区) 持久会话的历史消息：

```json
{
  "userId": "u-xxx",
  "workspaceId": "ws-xxx",
  "sessionId": "mem-u-xxx-ws-xxx",
  "messages": [
    { "role": "user", "seq": 1, "text": "..." },
    { "role": "assistant", "seq": 2, "text": "..." }
  ]
}
```

**清空记忆**

`DELETE /api/dsh/memory?workspace=<workspaceId>`

返回：

```json
{ "userId": "u-xxx", "workspaceId": "ws-xxx", "cleared": true }
```

### 3.6 模型列表（user）

获取当前 DSH 已注册的全部 provider 及其可用模型目录，供业务系统做模型选择下拉。

`GET /api/dsh/models`

需用户 apiKey。返回：

```json
{
  "providers": [
    {
      "id": "deepseek",
      "name": "DeepSeek",
      "models": [
        { "id": "deepseek-chat", "name": "DeepSeek Chat", "description": "fast" },
        { "id": "deepseek-reasoner", "name": "DeepSeek Reasoner" }
      ]
    },
    {
      "id": "openai",
      "name": "OpenAI",
      "models": [
        { "id": "gpt-4o", "name": "GPT-4o" }
      ]
    }
  ]
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| providers | array | 已注册的 provider 列表 |
| providers[].id | string | provider 标识（提交任务时用） |
| providers[].name | string | provider 显示名 |
| providers[].models | array | 该 provider 的模型目录 |
| providers[].models[].id | string | 模型 id（提交任务时用） |
| providers[].models[].name | string | 模型显示名 |
| providers[].models[].description | string | 可选，模型描述 |
| providers[].error | string | 可选，该 provider 模型列举失败时的原因 |

> 个别 provider 列举失败不会影响整体返回（该 provider 带 `error` 字段，`models` 为空）。

---

## 4. 错误格式

所有非 2xx 响应统一为：

```json
{ "error": "<message>" }
```

| 状态码 | 含义 |
|---|---|
| 400 | 参数错误（缺少必填字段 / 非法 JSON） |
| 401 | 未授权（缺少 token / token 无效） |
| 404 | 资源不存在 / 未知端点 |
| 405 | 方法不允许 |
| 500 | 内部错误 |

---

## 5. 快速开始（对接示例）

### 步骤 1：启用业务端点

```bash
curl -X POST http://<dsh-host>/api/dsh/_gw/toggle \
  -H "x-api-key: <adminToken>"
```

### 步骤 2：创建用户（拿到 apiKey）

```bash
curl -X POST http://<dsh-host>/api/dsh/users \
  -H "x-api-key: <adminToken>" \
  -H "Content-Type: application/json" \
  -d '{ "name": "my-biz" }'
# → { "id": "u-xxx", "apiKey": "dsh-xxx", ... }
```

### 步骤 3：创建工作区

```bash
curl -X POST http://<dsh-host>/api/dsh/workspaces \
  -H "x-api-key: <adminToken>" \
  -H "Content-Type: application/json" \
  -d '{ "path": "D:/projects/my-app", "name": "我的项目" }'
# → { "id": "ws-xxx", ... }
```

### 步骤 4：提交任务（用用户 apiKey）

```bash
curl -X POST http://<dsh-host>/api/dsh/task \
  -H "x-api-key: dsh-xxx" \
  -H "Content-Type: application/json" \
  -d '{ "workspaceId": "ws-xxx", "prompt": "请分析这个项目" }'
# → { "taskId": "task-xxx", ... }
```

### 步骤 5：轮询任务结果

```bash
curl http://<dsh-host>/api/dsh/task/task-xxx \
  -H "x-api-key: dsh-xxx"
# status 变为 "done" 时，output 即最终结果
```

---

## 6. Bot 会话桥

让外部系统直接和某个 Bot 的**真实对话**交互：消息注入进去，回复取出来。

### 6.1 Bot 列表

`GET /api/dsh/bots`

鉴权：admin token 或用户 apiKey。返回：

```json
[
  { "name": "主bot", "id": "session-db44...", "role": "指挥" },
  { "name": "网关桥", "id": "session-2fac...", "role": "桥接" }
]
```

### 6.2 注入消息

`POST /api/dsh/notify`

请求体：

```json
{ "bot": "主bot", "from": "客户终端", "text": "帮我看看今天的任务" }
```

| 字段 | 必填 | 说明 |
|---|---|---|
| bot | ✅ | Bot 名字，或直接给 `session-…` 会话 id |
| text | ✅ | 消息正文 |
| from | ❌ | 来源标注，会以 `[<from> 的消息]` 前缀出现在对话里 |

返回：

```json
{ "ok": true, "bot": "主bot", "sessionId": "session-…", "notifyId": "ntf-…" }
```

### 6.3 读取回复

`GET /api/dsh/replies?bot=<名字>&since=<毫秒时间戳>`

```bash
curl -G http://<host>/api/dsh/replies \
  -H "x-api-key: <admin 或用户 token>" \
  --data-urlencode "bot=主bot" --data-urlencode "since=0"
```

返回：

```json
{
  "bot": "主bot",
  "sessionId": "session-…",
  "replies": [
    { "id": "rep-…", "ts": 1794985379997, "text": "回复内容", "replyTo": "ntf-…" }
  ]
}
```

说明：

- 只收集 **由 notify 注入触发的那一轮** 的助手输出，Bot 与别人的正常对话不会被采集
- 回复在那一轮 `turn/end` 时入库
- 同一个 Bot 同时只保留一条待回复的注入
- 15 分钟内没跑完的那一轮，回复会丢弃

---

## 7. 多通道

### 7.1 概念

一条通道 = 一个会话目标（Bot 或群聊）+ 独立 URL + 独立 token。适合把不同会话分别开放给不同业务方。

### 7.2 可选目标

`GET /api/dsh/targets`

```json
{
  "bots":   [ { "kind": "bot", "name": "主bot", "id": "session-…", "role": "指挥" } ],
  "groups": [ { "kind": "group", "name": "接口测试群", "id": "session-…", "mode": "admin", "members": 2 } ],
  "targets": [ … ]
}
```

### 7.3 会话总览（外部前端自助绑定用）

`GET /api/dsh/chats`

鉴权：admin token 或用户 apiKey。一次返回所有 Bot 与群聊，以及它们**已有的通道**（含 id、token、endpoint），外部前端据此直接绑定。

```json
{
  "bots": [
    { "kind": "bot", "name": "主bot", "id": "session-…", "role": "指挥",
      "channel": { "id": "ch-xxx", "token": "chk-…", "endpoint": "http://…/api/dsh/ch/ch-xxx/messages", "…": "…" } },
    { "kind": "bot", "name": "Chief", "id": "session-…", "role": "Chief of Staff", "channel": null }
  ],
  "groups": [
    { "kind": "group", "name": "接口测试群", "id": "session-…", "mode": "admin",
      "members": ["主bot", "网关桥"], "channel": { "id": "ch-xxx", "token": "chk-…" } }
  ]
}
```

`channel` 为 `null` 表示该会话还没有通道；前端可提示用户到设置页创建，或用 admin token 调 `POST /channels`。

### 7.4 按目标查通道

`GET /api/dsh/channels/by-target?type=bot&target=主bot`

鉴权：admin token 或用户 apiKey。`target` 可传名字或 id。返回：

```json
{ "type": "bot", "targetName": "主bot", "targetId": "session-…", "channels": [ { "id": "ch-xxx", "token": "chk-…" } ] }
```

没有通道时 `channels` 为空数组。

### 7.5 通道管理

**列表**（admin token 或用户 apiKey 均可读；建/删/换 token 需 admin token）

`GET /api/dsh/channels`

```json
[
  {
    "id": "ch-lsnajx96ad",
    "name": "指挥接口",
    "type": "bot",
    "targetId": "session-…",
    "targetName": "主bot",
    "token": "chk-…",
    "createdAt": 1794986550573,
    "path": "/api/dsh/ch/ch-lsnajx96ad/messages",
    "endpoint": "http://127.0.0.1:37901/api/dsh/ch/ch-lsnajx96ad/messages"
  }
]
```

**创建**

`POST /api/dsh/channels`

```json
{ "type": "bot", "target": "主bot", "name": "指挥接口" }
```

`type` 取 `bot` 或 `group`；`target` 可以是名字或 id。

**删除**：`DELETE /api/dsh/channels/<id>`

**换 Token**：`POST /api/dsh/channels/<id>/rotate`，旧 token 立即失效。

### 7.6 通道收发消息（通道 token）

**发消息**

`POST /api/dsh/ch/<通道id>/messages`

```bash
curl -X POST 'http://<host>/api/dsh/ch/ch-xxx/messages' \
  -H 'x-api-key: chk-xxx' -H 'Content-Type: application/json' \
  -d '{"text":"你好","from":"客户终端"}'
```

返回 `{ "ok": true, "id": "chm-…", "channel": "ch-…", "sessionId": "session-…" }`

**读消息**

`GET /api/dsh/ch/<通道id>/messages?since=<毫秒时间戳>`

```json
{
  "channel": "ch-xxx",
  "type": "bot",
  "messages": [
    { "id": "chm-…", "ts": 1794986498737, "from": "user", "who": "User", "text": "你好" },
    { "id": "rep-…", "ts": 1794986499935, "from": "bot", "who": "主bot", "text": "回复内容" }
  ]
}
```

| 字段 | 说明 |
|---|---|
| ts | 毫秒时间戳，下次轮询把它当 `since` 传回 |
| from | `user` 或 `bot` |
| who | 具体发言人；群聊通道里是成员名 |

**通道信息**：`GET /api/dsh/ch/<通道id>`（通道 token）

### 7.7 Bot 通道与群聊通道的差异

| | Bot 通道 | 群聊通道 |
|---|---|---|
| 注入 | `sessionController.prompt` 进该 Bot 会话 | 注入群聊会话，由群聊调度分发 |
| 回复来源 | `session/event` 监听助手输出 | 读 `$DSH_HOME/bot/ledger/group-<群id>.jsonl` |
| 历史 | 内存日志，重启清空 | ledger 文件，持久 |
| 多人回复 | 单轮单回复 | 一轮多个成员依次回复，均记录 `who` |

---

## 8. 内置文档与配置

### 8.1 下载使用说明

`GET /api/dsh/_gw/doc`

鉴权：admin token。返回 Markdown 文本，带 `Content-Disposition: attachment`，浏览器会直接下载 `磐石网关使用说明.md`。

```bash
curl -OJ -H "x-api-key: <adminToken>" http://<host>/api/dsh/_gw/doc
```

设置页也有「下载使用说明」按钮。

### 8.2 查看配置文件

`GET /api/dsh/_gw/config`

鉴权：admin token。返回：

```json
{ "path": "/home/<user>/.ds-bot/.dsh-api/gateway-config.json", "config": { "adminToken": "…", "enabled": true } }
```

### 8.3 界面入口

设置页 →「DSH API 网关」：

- 状态与启用/停用
- 管理 Token 的查看与修改
- 会话通道：新建 / 复制 URL / 复制 Token / 换 Token / 删除
- 使用说明展开面板
- 「打开配置文件」「下载使用说明」

> 客户端 JS 更新后需要刷新一次页面。

### 7.8 读取历史记录

**通道所属会话的历史（通道 token）**

`GET /api/dsh/ch/<通道id>/history?since=<毫秒>&limit=<条数>`

```bash
curl -G 'http://<host>/api/dsh/ch/ch-xxx/history' \
  -H 'x-api-key: chk-xxx' \
  --data-urlencode 'limit=50'
```

- `limit` 默认 100，最大 500，取的是**最新的 N 条**
- `since` 可选，过滤掉更早的消息
- Bot 通道：直接读 DSH 会话存储，**跨重启保留**，包含通道创建之前的对话
- 群聊通道：读 group ledger，同样是完整历史

返回：

```json
{
  "channel": "ch-xxx",
  "type": "bot",
  "messages": [
    { "id": "h-372", "seq": 372, "ts": 1794985811589, "from": "user", "who": "User", "text": "…" },
    { "id": "h-375", "seq": 375, "ts": 1794985812901, "from": "bot", "who": "网关桥", "text": "…" }
  ]
}
```

系统注入的消息（runtime context、skill catalog 之类）会被过滤掉，只留真人说的话和助手回复。

**任意 Bot 会话的历史（admin token）**

`GET /api/dsh/history?session=<Bot 名字或 session id>&limit=50`

```bash
curl -G 'http://<host>/api/dsh/history' \
  -H 'x-api-key: <adminToken>' \
  --data-urlencode 'session=网关桥' --data-urlencode 'limit=20'
```

适合还没建通道、但想先看某个 Bot 历史的情况。

---

## 9. 创建 Bot 与群聊

插件本身没有创建 Bot/群聊的权限，创建动作由 DS Bot 团队的主 Bot 用团队工具执行。这三个接口把「下发指令 → 等待 → 确认结果」封装好了。

### 9.1 通用指令

`POST /api/dsh/agents/command`（admin token）

```json
{ "bot": "主bot", "text": "把「数据分析」的角色标签改成 分析", "waitSeconds": 60 }
```

返回：

```json
{ "ok": true, "bot": "主bot", "commandId": "cmd-…", "waitedMs": 8200, "reply": "已修改" }
```

超时返回 `ok:false`，仍可用 `GET /replies` 取后续回复。

### 9.2 创建 Bot

`POST /api/dsh/agents/create-bot`（admin token）

```json
{
  "name": "数据分析",
  "role": "分析",
  "instructions": "负责看数据、出结论，中文回复",
  "channelName": "数据分析接口",
  "channel": true,
  "waitSeconds": 90
}
```

返回：

```json
{
  "ok": true,
  "bot": { "name": "数据分析", "id": "session-…", "role": "分析" },
  "channel": { "id": "ch-…", "token": "chk-…", "endpoint": "…" }
}
```

- `channel` 默认 `true`：创建成功后自动建通道；传 `false` 跳过
- `waitSeconds` 范围 10～180，默认 90
- 成功与否以团队状态里能否查到同名 Bot 为准，不看主 Bot 的措辞

### 9.3 创建群聊

`POST /api/dsh/agents/create-group`（admin token）

```json
{
  "name": "数据分析组",
  "members": ["数据分析", "网关桥"],
  "admin": "数据分析",
  "channelName": "数据分析组接口",
  "waitSeconds": 120
}
```

`members` 必须是已存在的 Bot 名字；返回 `group` + `channel`。

### 9.4 限制

1. 主 Bot 必须在线且空闲，忙时会排队或超时
2. `ok:false` 不代表一定失败，稍后 `GET /chats` 确认
3. 重名会被主 Bot 拒绝或改名，建议先查重

---

## 10. MCP 服务

插件内置一个 MCP（Model Context Protocol）服务器，其他 agent 接上后可以直接操作 Bot、群聊、通道和历史，不用自己拼 HTTP 调用。

### 10.1 开关与信息

`GET /api/dsh/_gw/mcp`（admin token）：

```json
{
  "enabled": true,
  "url": "http://127.0.0.1:37901/api/dsh/mcp",
  "token": "mcp-…",
  "requests": 12,
  "lastAt": 1795050578619,
  "tools": ["list_chats", "list_channels", "..."]
}
```

`POST /api/dsh/_gw/mcp`（admin token）开关或换 token：

```bash
curl -X POST -H "x-api-key: <adminToken>" -H 'Content-Type: application/json' \
  -d '{"enabled":true}' http://127.0.0.1:37901/api/dsh/_gw/mcp

# 只换 token
curl -X POST -H "x-api-key: <adminToken>" -H 'Content-Type: application/json' \
  -d '{"enabled":true,"rotate":true}' http://127.0.0.1:37901/api/dsh/_gw/mcp
```

- 开关状态与 token 持久化在 `gateway-config.json`，重启后按配置恢复；轮换 token 会关闭所有 SSE 流并清空会话
- 开启对外监听时，MCP 也走对外地址：`http://<IP>:8787/api/dsh/mcp`

### 10.2 协议与传输

- JSON-RPC 2.0，**POST** 到 `/api/dsh/mcp`
- 支持：`initialize`（回 `Mcp-Session-Id`）、`notifications/initialized`、`notifications/cancelled`、`ping`、`tools/list`、`tools/call`
- 鉴权：请求头 `x-api-key: <MCP token>` 或 `Authorization: Bearer <MCP token>`；admin token 也可

传输有三种，同一个端点全兼容：

| 客户端类型 | 做法 | 回包 |
|---|---|---|
| 只发 POST 的简单客户端 | 直接 POST，不带 `Accept` | 普通 `application/json` |
| 新版 Streamable HTTP | POST 带 `Accept: text/event-stream` | SSE，一条 `event: message` 后收尾 |
| 旧版 HTTP+SSE（2024-11-05） | 先 GET 拿 `event: endpoint`，再往该地址 POST | GET 常驻事件流 + POST 普通回包 |

- GET 必须带 `Accept: text/event-stream`，否则 405
- GET 事件流：旧版客户端收到 `event: endpoint`（数据形如 `/api/dsh/mcp?sessionId=sess-…`）；新版客户端只收到 `: keepalive` 注释心跳，每 25 秒一次
- 会话 id 在响应的 `Mcp-Session-Id` 头里下发；旧客户端只在 GET 上带凭证时，POST 可用 `?sessionId=` 续认证（24 小时有效，`DELETE` 可主动结束）
- 关闭 MCP 或插件热重载时，所有在推的 SSE 流会被主动收掉

```bash
curl -X POST 'http://127.0.0.1:37901/api/dsh/mcp' \
  -H 'x-api-key: <MCP token>' -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_chats","arguments":{}}}'
```

```bash
# 要事件流回包：加一行 Accept
curl -N -X POST 'http://127.0.0.1:37901/api/dsh/mcp' \
  -H 'x-api-key: <MCP token>' -H 'Accept: text/event-stream' -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# 旧版 HTTP+SSE：先开流，拿到 endpoint 再 POST
curl -N 'http://127.0.0.1:37901/api/dsh/mcp' \
  -H 'x-api-key: <MCP token>' -H 'Accept: text/event-stream'
# event: endpoint
# data: /api/dsh/mcp?sessionId=sess-…
```

### 10.3 工具清单

| 工具 | 作用 |
|---|---|
| `list_chats` | 所有 Bot 与群聊，含通道 id、endpoint |
| `list_channels` | 全部通道（含 token） |
| `channel_info` | 单条通道的目标与信息 |
| `send_message` | 往通道发消息 |
| `read_messages` | 读通道新消息（`since`） |
| `read_history` | 读通道所属会话的完整历史 |
| `create_channel` | 给现有 Bot/群聊建通道 |
| `create_bot` | 创建 Bot（主 Bot 执行，可自动建通道） |
| `create_group` | 创建群聊（主 Bot 执行，可自动建通道） |
| `notify_bot` | 直接注入消息给 Bot（不等回复） |
| `bot_replies` | 读 Bot 被注入轮次的回复 |
| `history_by_session` | 按 Bot 名字/session 读历史 |

### 10.4 客户端配置示例

```json
{
  "mcpServers": {
    "rocky-gateway": {
      "type": "http",
      "url": "http://127.0.0.1:37901/api/dsh/mcp",
      "headers": { "x-api-key": "mcp-…" }
    }
  }
}
```

不同客户端的字段名可能是 `transport: "http"` / `streamable-http`，按客户端文档调整即可。

要求旧版 HTTP+SSE 的客户端（把传输写成 `sse`）也能直接用同一个地址：

```json
{
  "mcpServers": {
    "rocky-gateway": {
      "type": "sse",
      "url": "http://127.0.0.1:37901/api/dsh/mcp",
      "headers": { "x-api-key": "mcp-…" }
    }
  }
}
```

两者的区别：`http` / `streamable-http` 走 POST，服务端按 `Accept` 决定回 JSON 还是 SSE；`sse` 先 GET 建立事件流，从 `endpoint` 事件拿 POST 地址。

