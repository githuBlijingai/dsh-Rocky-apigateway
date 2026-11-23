# 磐石网关 · Rocky Gateway

> 为 DSH 提供 Bot 与群聊的 HTTP 通道：消息注入真实会话、回复可被外部取回、每个会话一条独立 URL 和 Token。
> 附带管理界面与内置文档。
>
> - 系统级安装：`dsh plugin --profile ds-bot add "file:/home/lijinghai/DS Bot/rocky-gateway"`
> - 版本：1.0.3
> - 手册：`docs/manual.md`（英文；设置页「下载使用说明」下载同一份），API 细节见 `docs/api.md`

---

## 功能

| 能力 | 说明 |
|---|---|
| Bot 会话桥 | `POST /notify` 直接把一条消息注入指定 Bot 的**真实对话**；`GET /replies` 取回它那一轮的回复 |
| 多通道 | 给任意 Bot 或群聊开一条通道，每条通道有自己的 **URL + token**，可随时轮换 |
| 群聊互通 | 通道消息作为用户发言发进群聊，群成员的回复按发送人记录，能区分谁说的 |
| 管理界面 | 设置页：会话通道增删换 token、贴入/轮换管理 token、编辑 CORS 与中继白名单、下载手册 |
| 内置文档 | 设置页可下载完整 Markdown 使用说明 |
| 对外监听 | 一键在 `0.0.0.0:<port>` 开中继，**只转发 `/api/dsh/*`**；开启后界面 URL 与 API 返回的 endpoint 自动切换为对外地址 |
| MCP 服务 | 一键开启 MCP（HTTP JSON-RPC + SSE），其他 agent 用 12 个工具直接操作 Bot、群聊、通道与历史 |
| 双向同步 | 注入进会话的消息和会话产生的回复是同一条对话，不是旁路复制 |

原有能力（任务提交、用户/工作区管理、记忆读写、模型列表）全部保留。

---

## 快速开始

### 1. 安装

```bash
# 项目根目录下执行；需要 pnpm
export PATH="/home/lijinghai/DS Bot/.bin:$PATH"    # 本机 pnpm shim
dsh plugin --profile ds-bot add "file:/home/lijinghai/DS Bot/rocky-gateway"
```

装完重启 DSH，或在插件管理器里把 `include:rocky-gateway` 关闭再开启（热重载，不重启也行）。

### 2. 取管理 token 并启用业务端点

1.0.2 起没有默认 token：首次启动随机生成，写入 `0600` 的配置文件。

```bash
ADMIN=$(python3 -c "import json;print(json.load(open('$HOME/.ds-bot/.dsh-api/gateway-config.json'))['adminToken'])")
curl -s -H "x-api-key: $ADMIN" http://127.0.0.1:37901/api/dsh/_gw/status
curl -X POST -H "x-api-key: $ADMIN" http://127.0.0.1:37901/api/dsh/_gw/toggle
```

未认证的 `GET /status` 只返回非敏感摘要；任何接口都不再下发 token。设置页需要粘贴一次 token，浏览器会记住。

### 3. 建一条通道

页面：设置 → DSH API 网关 → 会话通道 → 选 Bot/群聊 → 新建。

命令行：

```bash
curl -X POST -H "x-api-key: <adminToken>" -H 'Content-Type: application/json' \
  -d '{"type":"bot","target":"主bot","name":"指挥接口"}' \
  http://127.0.0.1:37901/api/dsh/channels
```

返回里拿 `id` 和 `token`。

### 4. 通过通道对话

```bash
# 发消息
curl -X POST 'http://127.0.0.1:37901/api/dsh/ch/<通道id>/messages' \
  -H 'x-api-key: <通道token>' -H 'Content-Type: application/json' \
  -d '{"text":"你好"}'

# 读消息（since 是毫秒时间戳）
curl -G 'http://127.0.0.1:37901/api/dsh/ch/<通道id>/messages' \
  -H 'x-api-key: <通道token>' --data-urlencode 'since=0'
```

---

## 端点总览

### 控制端点（常驻，admin）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/dsh/_gw` | 网关信息 |
| GET | `/api/dsh/_gw/status` | 非敏感摘要（免认证；`adminAuthed` 表示 token 是否被接受） |
| POST | `/api/dsh/_gw/toggle` | 启停业务端点（每次切换） |
| GET/POST | `/api/dsh/_gw/security` | 白名单（CORS Origin、中继放行路径，admin；设置页可改） |
| POST | `/api/dsh/_gw/setToken` | 修改 admin token（设置页可一键随机换新） |
| GET | `/api/dsh/_gw/doc` | 下载内置手册（`rocky-gateway-manual.md`） |
| GET | `/api/dsh/_gw/config` | 配置路径与脱敏内容（admin） |
| GET/POST | `/api/dsh/_gw/public` | 查看/开关对外监听（`{enabled,port}`；重启不自动恢复，只放行白名单路径） |
| GET/POST | `/api/dsh/_gw/mcp` | 查看/开关 MCP 服务（`{enabled,rotate}`） |
| POST | `/api/dsh/mcp` | MCP JSON-RPC 端点（回 JSON；带 `Accept: text/event-stream` 回 SSE） |
| GET | `/api/dsh/mcp` | MCP 事件流（旧版 HTTP+SSE 在此拿 `endpoint` 事件） |

### 业务端点（需启用）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/dsh/health` | 无 | 健康检查 |
| GET | `/api/dsh/models` | user | 模型列表 |
| POST/GET/DELETE | `/api/dsh/users` | admin | 用户管理 |
| POST/GET/DELETE | `/api/dsh/workspaces` | admin | 工作区管理 |
| POST/GET | `/api/dsh/task` | user | 任务提交/查询/取消（仅限自己的任务） |
| GET/DELETE | `/api/dsh/memory` | user | 记忆读写 |
| GET | `/api/dsh/bots` | user/admin | Bot 列表 |
| POST | `/api/dsh/notify` | user/admin | 注入消息到 Bot 会话 |
| GET | `/api/dsh/replies` | user/admin | 读取被注入轮次的回复 |
| GET | `/api/dsh/targets` | user/admin | 可选目标（Bot + 群聊） |
| GET | `/api/dsh/chats` | user/admin | 会话总览：Bot/群聊 + 它们已有的通道（含 id、token） |
| GET | `/api/dsh/channels/by-target` | user/admin | 按目标查通道：`?type=bot\|group&target=名字或id` |
| GET | `/api/dsh/channels` | user/admin | 通道列表（普通 key 拿到遮蔽后的 `tokenMasked`） |
| POST/DELETE | `/api/dsh/channels` | admin | 建通道 / 删通道 |
| POST | `/api/dsh/channels/:id/rotate` | admin | 轮换通道 token |
| POST/GET | `/api/dsh/ch/:id/messages` | 通道 token | 通道收发消息 |
| GET | `/api/dsh/ch/:id/history` | 通道 token | 通道所属会话的完整历史（`?since=&limit=`） |
| GET | `/api/dsh/history` | admin | 任意 Bot 会话历史（`?session=名字或id&limit=`） |
| POST | `/api/dsh/agents/command` | admin | 给 Bot 下发指令并等回复 |
| POST | `/api/dsh/agents/create-bot` | admin | 创建 Bot（可自动建通道） |
| POST | `/api/dsh/agents/create-group` | admin | 创建群聊（可自动建通道） |

完整请求/响应示例见 **[docs/api.md](docs/api.md)**；部署、安全模型、MCP 与排错见 **[docs/manual.md](docs/manual.md)**。

---

## 配置与状态

| 位置 | 内容 |
|---|---|
| `$DSH_HOME/.dsh-api/gateway-config.json` | adminToken、业务端点开关 |
| `$DSH_HOME/.dsh-api/users.json` | 用户与 apiKey |
| `$DSH_HOME/.dsh-api/workspaces.json` | 工作区 |
| `$DSH_HOME/.dsh-api/channels.json` | 通道定义（含 token） |

`$DSH_HOME` 在本机是 `~/.ds-bot`。

---

## 安全

- **admin token 管的是网关，不是会话**：它不能拿来「和某个 Bot 聊天」的业务凭证；对话请用通道 URL + 通道 token
- admin token 能管所有通道和用户，务必轮换默认值
- 通道 token 只能访问自己那条通道的会话，泄露只影响一条，可随时「换 Token」
- `GET /_gw/status` 明文返回 adminToken，别把它的响应透给前端
- 业务端点默认关闭，不用时可 `toggle` 停掉
- 对外监听是明文 HTTP，跨网段请加 TLS 反代和 IP 白名单；它只放行 `/api/dsh/*`，其余路径 403

## 协议

MIT
