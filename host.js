// DSH API 网关 —— Host 端（正式插件，随 DSH 启动常驻）
// 设计：
//  - 控制端点 /api/dsh/_gw/* 始终监听（默认开启），供 Client UI 查询/开关/配 token
//  - 业务端点 /api/dsh/* 默认关闭，通过控制端点手动启用
//  - 状态/用户/工作区持久化在 $DSH_HOME/.dsh-api/
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { join, dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, request as httpProxyRequest } from 'node:http'
import { networkInterfaces } from 'node:os'
import { Buffer } from 'node:buffer'

// 版本号从 package.json 读，改名/升版本只改一处
const PLUGIN_VERSION = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    return pkg.version || '0.0.0'
  } catch {
    return '0.0.0'
  }
})()

// 诊断标记目录：优先 $DSH_HOME，其次 ~/.dsh（发布版不硬编码本机路径）
const DIAG_DIR = process.env.DSH_HOME || join(process.env.HOME || process.env.USERPROFILE || '.', '.dsh')
function diagFile(name) { return join(DIAG_DIR, name) }

// 加载标记：模块被 import 时立即写入（用于诊断 loader 是否加载了本插件）
try {
  writeFileSync(diagFile('gateway-loaded-marker.txt'), 'loaded at ' + new Date().toISOString(), 'utf8')
} catch {}

export const name = 'rocky-gateway'
export const inject = ['webServer']

const CTL_PREFIX = '/api/dsh/_gw'
const BIZ_PREFIX = '/api/dsh'
const STATE_DIR = '.dsh-api'

// 不设默认管理 token：首次启动随机生成，写进 0600 的配置文件。
let adminToken = ''
const MAX_BODY_BYTES = 1024 * 1024
const CORS_ORIGINS = new Set()
let workspaceRoot = ''
let bizEnabled = false
let bizDisposer = null
let stateDir = null
let lastCtx = null

const users = new Map()
const workspaces = new Map()
const hosts = new Map()
const sessions = new Map()
const pending = new Map()

// ---------- 对外监听（只转发 /api/dsh/*，其他路径一律拒绝） ----------
const publicRelay = { enabled: false, port: 8787, server: null, hits: 0, lastHitAt: 0, startedAt: 0 }

// ---------- MCP 服务（HTTP JSON-RPC，给其他 agent 连接） ----------
const mcp = {
  enabled: false,
  token: '',
  server: null,
  requests: 0,
  lastAt: 0,
  streams: new Set(),      // 正在推送的 SSE 流（POST 与 GET）
  sessions: new Map(),     // 会话 id -> { key, createdAt, lastAt }，旧版 HTTP+SSE 客户端用
  sseRequests: 0,          // 用 SSE 回包的请求数
  lastSseAt: 0,
}

// ---------- Bot 会话桥（双向通信） ----------
const bridgeReplies = new Map()   // sessionId -> [{id, ts, text, replyTo}]
const bridgePending = new Map()   // sessionId -> { notifyId, active, buf[], at }

// ---------- 多通道：每个 Bot / 群聊一条独立 URL + token ----------
const channels = new Map() // id -> { id, name, type, targetId, targetName, token, createdAt, log[] }

// ---------- 持久化 ----------
function stateFile(name) { return join(stateDir, name) }

function readJsonFile(name) {
  try {
    const f = stateFile(name)
    if (!existsSync(f)) return undefined
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch { return undefined }
}

function writeJsonFile(name, value) {
  try {
    const file = stateFile(name)
    writeFileSync(file, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
    try { chmodSync(file, 0o600) } catch {}
  } catch (err) {
    console.error(`[rocky-gateway] write failed ${name}: ${err?.message ?? err}`)
  }
}

function persistUsers() { writeJsonFile('users.json', [...users.values()]) }
function persistWorkspaces() { writeJsonFile('workspaces.json', [...workspaces.values()]) }
function persistConfig() {
  writeJsonFile('gateway-config.json', {
    adminToken,
    enabled: bizEnabled,
    publicRelay: { enabled: publicRelay.enabled, port: publicRelay.port },
    mcp: { enabled: mcp.enabled, token: mcp.token },
    corsOrigins: [...CORS_ORIGINS],
    relayAllow,
    workspaceRoot,
  })
}

function restore() {
  const su = readJsonFile('users.json')
  if (Array.isArray(su)) for (const u of su) if (u && u.apiKey) users.set(u.apiKey, u)
  const sw = readJsonFile('workspaces.json')
  if (Array.isArray(sw)) for (const w of sw) if (w && w.id) workspaces.set(w.id, w)
  const cfg = readJsonFile('gateway-config.json')
  if (cfg && cfg.mcp) {
    mcp.enabled = cfg.mcp.enabled === true
    if (typeof cfg.mcp.token === 'string') mcp.token = cfg.mcp.token
  }
  if (cfg && cfg.publicRelay) {
    publicRelay.enabled = cfg.publicRelay.enabled === true
    if (Number.isInteger(cfg.publicRelay.port) && cfg.publicRelay.port > 0) publicRelay.port = cfg.publicRelay.port
  }
  if (cfg) {
    if (typeof cfg.adminToken === 'string' && cfg.adminToken) adminToken = cfg.adminToken
    bizEnabled = !!cfg.enabled
    if (Array.isArray(cfg.corsOrigins)) for (const o of cfg.corsOrigins) if (typeof o === 'string' && o) CORS_ORIGINS.add(o)
    if (Array.isArray(cfg.relayAllow) && cfg.relayAllow.length > 0) {
      const sameAsLegacy = cfg.relayAllow.length === LEGACY_DEFAULT_RELAY_ALLOW.length &&
        cfg.relayAllow.every((v) => LEGACY_DEFAULT_RELAY_ALLOW.includes(v))
      if (sameAsLegacy) {
        // 老版本存下来的默认列表：升级成新默认（补上 chats / targets）
        relayAllow = [...DEFAULT_RELAY_ALLOW]
        persistConfig()
      } else {
        try { relayAllow = normalizeRelayAllow(cfg.relayAllow) } catch { relayAllow = [...DEFAULT_RELAY_ALLOW] }
      }
    }
    if (typeof cfg.workspaceRoot === 'string' && cfg.workspaceRoot) workspaceRoot = cfg.workspaceRoot
  }
  if (!workspaceRoot) workspaceRoot = process.cwd()
  if (!adminToken) { adminToken = newAdminToken(); persistConfig() }
  // 历史文件可能还是 644，统一收紧到 0600
  for (const name of ['gateway-config.json', 'users.json', 'workspaces.json', 'channels.json']) {
    try { chmodSync(stateFile(name), 0o600) } catch {}
  }
}

// ---------- 工具 ----------
function httpError(statusCode, message) { const e = new Error(message); e.statusCode = statusCode; return e }

// 所有令牌用 CSPRNG 生成，不再用 Math.random
// CORS：默认不开放跨域，只回显同源或显式白名单里的 Origin
function applyCors(req, res) {
  const origin = req && req.headers ? req.headers.origin : null
  if (!origin) return
  let allowed = CORS_ORIGINS.has(origin)
  if (!allowed) {
    try { allowed = new URL(origin).host === (req.headers.host || '') } catch {}
  }
  if (!allowed) return
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key, Authorization, Mcp-Session-Id, MCP-Protocol-Version')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id')
}

function randomToken(bytes) { return randomBytes(bytes).toString('base64url') }
function newAdminToken() { return 'dsh-admin-' + randomToken(24) }
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ba = Buffer.from(a), bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  try { return timingSafeEqual(ba, bb) } catch { return false }
}

function parsePath(url) {
  const q = url.indexOf('?')
  const pathname = q === -1 ? url : url.slice(0, q)
  const query = q === -1 ? '' : url.slice(q + 1)
  const params = {}
  for (const part of query.split('&')) {
    if (!part) continue
    const eq = part.indexOf('=')
    const k = eq === -1 ? part : part.slice(0, eq)
    const v = eq === -1 ? '' : part.slice(eq + 1)
    let dk = k, dv = v
    try { dk = decodeURIComponent(k) } catch {}
    try { dv = decodeURIComponent(v) } catch {}
    params[dk] = dv
  }
  return { pathname, params }
}

function readBody(req, limit) {
  const max = Number.isInteger(limit) ? limit : MAX_BODY_BYTES
  return new Promise((resolve, reject) => {
    let body = ''
    let size = 0
    let done = false
    req.setEncoding('utf8')
    req.on('data', (c) => {
      if (done) return
      size += Buffer.byteLength(c)
      if (size > max) {
        done = true
        // 不直接断连接：先拒绝并排空剩余数据，让调用方能收到正常的 413 响应
        try { req.resume() } catch {}
        reject(httpError(413, 'request body too large (limit ' + max + ' bytes)'))
        return
      }
      body += c
    })
    req.on('end', () => { if (!done) { done = true; resolve(body) } })
    req.on('error', (err) => { if (!done) { done = true; reject(err) } })
  })
}

async function readJson(req) {
  const body = await readBody(req)
  if (!body.trim()) return {}
  try { return JSON.parse(body) } catch { throw httpError(400, 'invalid JSON body') }
}

function blocksToText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
}

function randId(prefix) { return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) }
function apiKey() { return 'dsh-' + randomToken(18) }
function makeMessageId() { return 'msg-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) }
function memKey(u, w) { return u + ':' + w }
function memSessionId(u, w) { return 'mem-' + u + '-' + w }

function donorModel(agents) {
  if (!agents) return { options: {}, presetId: undefined }
  const roots = agents.roots()
  const donor = roots.length > 0 ? roots[0] : (agents.list().length > 0 ? agents.list()[0] : undefined)
  if (!donor) return { options: {}, presetId: undefined }
  const o = donor.options || {}
  const options = {}
  if (o.provider !== undefined) options.provider = o.provider
  if (o.model !== undefined) options.model = o.model
  if (o.maxTokens !== undefined) options.maxTokens = o.maxTokens
  let presetId
  try {
    const presets = donor.ctx.get('agentPresets')
    if (presets !== undefined) presetId = presets.composedPreset(donor.ctx)
  } catch {}
  return { options, presetId }
}

// 从 task 请求体提取可选的模型选择参数（provider/model 必须成对，maxTokens 为正整数）
function buildAgentOptions(args) {
  const options = {}
  const hasProvider = typeof args.provider === 'string' && args.provider.trim().length > 0
  const hasModel = typeof args.model === 'string' && args.model.trim().length > 0
  if (hasProvider || hasModel) {
    if (!hasProvider || !hasModel) throw httpError(400, 'provider and model must be provided together')
    options.provider = args.provider.trim()
    options.model = args.model.trim()
  }
  if (args.maxTokens !== undefined) {
    if (!Number.isSafeInteger(args.maxTokens) || args.maxTokens <= 0) throw httpError(400, 'maxTokens must be a positive safe integer')
    options.maxTokens = args.maxTokens
  }
  return options
}

// 校验并规范化 task 请求中的图片上传（base64 + mediaType 白名单），
// 交给 DSH 附件服务持久化，返回 { type: 'image', attachment: ref } 消息块
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

function decodeCanonicalBase64(data) {
  if (typeof data !== 'string' || data.length === 0) throw httpError(400, 'image data must be a non-empty base64 string')
  let decoded
  try {
    decoded = Buffer.from(data, 'base64')
  } catch {
    throw httpError(400, 'image data is not valid base64')
  }
  // 校验 canonical base64（与 DSH attachment 服务的规则一致，提前给出 400 而非平台 500）
  if (decoded.length === 0 || decoded.toString('base64') !== data) throw httpError(400, 'image data is not canonical base64')
  return new Uint8Array(decoded)
}

async function buildImageBlocks(ctx, images) {
  if (!Array.isArray(images) || images.length === 0) return []
  const attachments = ctx.get('attachments')
  if (!attachments || typeof attachments.saveImages !== 'function') throw httpError(503, 'attachments service unavailable')
  const inputs = images.map((img) => {
    if (!img || typeof img !== 'object') throw httpError(400, 'each image must be an object { data, mediaType, name? }')
    const mediaType = typeof img.mediaType === 'string' ? img.mediaType : null
    if (!mediaType || !IMAGE_MEDIA_TYPES.has(mediaType)) throw httpError(400, 'unsupported image mediaType: ' + mediaType + ' (allowed: image/png, image/jpeg, image/webp, image/gif)')
    const input = {
      data: decodeCanonicalBase64(img.data),
      mediaType,
    }
    if (typeof img.name === 'string' && img.name.trim().length > 0) input.name = img.name.trim()
    return input
  })
  let refs
  try {
    refs = await attachments.saveImages(inputs)
  } catch (err) {
    if (err && typeof err.code === 'string') {
      const msg = err.message || String(err)
      throw httpError(400, 'image admission failed: ' + msg)
    }
    throw err
  }
  return refs.map((ref) => ({ type: 'image', attachment: ref }))
}

// 读取一个 agent 当前实际使用的 provider/model（优先 session requestContext，其次 agent.options）
function currentAgentModel(agent) {
  try {
    const sc = agent.session && agent.session.requestContext && agent.session.requestContext()
    if (sc && sc.provider && sc.model) return { provider: sc.provider, model: sc.model }
  } catch {}
  const o = agent.options || {}
  if (o.provider && o.model) return { provider: o.provider, model: o.model }
  return undefined
}

// 列出所有已注册 provider 及其模型目录（来自 ctx.llm 服务）
async function listModelsForGateway(ctx) {
  const llm = ctx.get('llm')
  if (!llm) throw httpError(503, 'llm service unavailable')
  const providers = typeof llm.listProviders === 'function' ? llm.listProviders() : []
  const out = []
  for (const p of providers) {
    const entry = { id: p.id, name: p.name, models: [] }
    if (typeof llm.listModels === 'function') {
      try {
        const models = await llm.listModels(p.id)
        entry.models = models.map((m) => ({
          id: m.id,
          name: m.name,
          ...(m.description !== undefined ? { description: m.description } : {}),
        }))
      } catch (err) {
        entry.error = err && err.message ? err.message : String(err)
      }
    }
    out.push(entry)
  }
  return { providers: out }
}

// ---------- 原生工作区 attach ----------
async function attachToNative(ctx, workspace, sessionId) {
  const registry = ctx.get('workspaceRegistry')
  if (!registry || !workspace.nativeId) return
  try {
    const entity = registry.get(workspace.nativeId)
    if (entity && entity.attachSession) await entity.attachSession(sessionId)
  } catch (err) {
    console.error(`[rocky-gateway] attach failed ${workspace.id}/${sessionId}: ${err?.message ?? err}`)
  }
}

async function ensureHost(ctx, workspace) {
  const existing = hosts.get(workspace.id)
  if (existing) return existing
  const agents = ctx.get('agents')
  if (!agents) throw httpError(503, 'agents service unavailable')
  const live = agents.get(workspace.hostSessionId)
  if (live) { hosts.set(workspace.id, live); await attachToNative(ctx, workspace, workspace.hostSessionId); return live }
  try {
    const handle = await agents.resume({ resumeSessionId: workspace.hostSessionId })
    hosts.set(workspace.id, handle.agent); await attachToNative(ctx, workspace, workspace.hostSessionId); return handle.agent
  } catch {}
  const model = donorModel(agents)
  const handle = await agents.create({
    sessionId: workspace.hostSessionId,
    meta: { cwd: workspace.path },
    agentOptions: model.options,
    setup: async (agentCtx) => {
      const presets = agentCtx.get('agentPresets')
      if (presets !== undefined) {
        if (model.presetId !== undefined) await presets.mount(agentCtx, model.presetId)
        else await presets.mount(agentCtx)
      }
    },
  })
  hosts.set(workspace.id, handle.agent); await attachToNative(ctx, workspace, workspace.hostSessionId); return handle.agent
}

async function ensureUserSession(ctx, workspace, userId, requestedOptions) {
  const key = memKey(userId, workspace.id)
  const sid = memSessionId(userId, workspace.id)
  const existing = sessions.get(key)
  if (existing) return existing
  const agents = ctx.get('agents')
  if (!agents) throw httpError(503, 'agents service unavailable')
  const live = agents.get(sid)
  if (live) { sessions.set(key, live); await attachToNative(ctx, workspace, sid); return live }
  try {
    const handle = await agents.resume({ resumeSessionId: sid })
    sessions.set(key, handle.agent); await attachToNative(ctx, workspace, sid); return handle.agent
  } catch {}
  const model = donorModel(agents)
  const options = { ...model.options, ...(requestedOptions || {}) }
  const handle = await agents.create({
    sessionId: sid,
    meta: { cwd: workspace.path },
    agentOptions: options,
    setup: async (agentCtx) => {
      const presets = agentCtx.get('agentPresets')
      if (presets !== undefined) {
        if (model.presetId !== undefined) await presets.mount(agentCtx, model.presetId)
        else await presets.mount(agentCtx)
      }
    },
  })
  sessions.set(key, handle.agent); await attachToNative(ctx, workspace, sid); return handle.agent
}

async function sessionLastSeq(ctx, sessionId) {
  const sessionQuery = ctx.get('sessionQuery')
  if (!sessionQuery) return 0
  try {
    const snap = await sessionQuery.readSession(sessionId)
    return snap.events.length > 0 ? snap.events[snap.events.length - 1].seq : 0
  } catch { return 0 }
}

// ---------- 业务处理器 ----------
async function submitTask(ctx, userId, workspaceId, args) {
  const workspace = workspaces.get(workspaceId)
  if (!workspace) throw httpError(404, 'workspace not found')
  const prompt = typeof args.prompt === 'string' && args.prompt.trim().length > 0 ? args.prompt : null
  if (!prompt) throw httpError(400, 'prompt is required')
  const requested = buildAgentOptions(args)
  await ensureHost(ctx, workspace)
  const agent = await ensureUserSession(ctx, workspace, userId, requested)
  // 会话已存在且请求了不同模型 → 明确报错（模型在会话创建时固化）
  if (requested.provider && requested.model) {
    const current = currentAgentModel(agent)
    if (current && (current.provider !== requested.provider || current.model !== requested.model)) {
      throw httpError(409, 'model mismatch: this persistent session already runs ' + current.provider + '/' + current.model + '; use a different workspace or clear memory (DELETE /api/dsh/memory) to change model')
    }
  }
  const imageBlocks = await buildImageBlocks(ctx, args.images)
  const lastSeq = await sessionLastSeq(ctx, agent.session.id)
  const content = [{ type: 'text', text: prompt }, ...imageBlocks]
  const message = { id: makeMessageId(), role: 'user', content, source: { kind: 'user' } }
  agent.followup(message)
  const taskId = randId('task')
  pending.set(taskId, { userId, workspaceId, sessionId: agent.session.id, lastSeq, submittedAt: Date.now() })
  const modelInfo = requested.provider ? { provider: requested.provider, model: requested.model } : currentAgentModel(agent)
  return { taskId, sessionId: agent.session.id, workspaceId, userId, ...(modelInfo ? { model: modelInfo } : {}) }
}

function findPendingByUser(userId, taskId) {
  const rec = pending.get(taskId)
  return rec && rec.userId === userId ? rec : undefined
}

async function getTask(ctx, userId, taskId) {
  const rec = pending.get(taskId) || findPendingByUser(userId, taskId)
  if (!rec || rec.userId !== userId) throw httpError(404, 'task not found')
  const sessionQuery = ctx.get('sessionQuery')
  const agents = ctx.get('agents')
  let output = ''
  let messages = []
  let running = true
  if (sessionQuery) {
    try {
      const snap = await sessionQuery.readSession(rec.sessionId)
      for (const ev of snap.events) {
        if ((ev.type === 'user/message' || ev.type === 'assistant/message') && ev.seq > rec.lastSeq) {
          const role = ev.type === 'user/message' ? 'user' : 'assistant'
          const text = role === 'user' ? blocksToText(ev.data.content) : blocksToText(ev.data.message.content)
          messages.push({ role, seq: ev.seq, text })
          if (role === 'assistant' && text) output = text
        }
      }
      let open = 0
      for (const ev of snap.events) {
        if (ev.type === 'turn/start') open += 1
        else if (ev.type === 'turn/end') open = Math.max(0, open - 1)
      }
      const live = agents ? agents.get(rec.sessionId) : undefined
      running = open > 0 || (live !== undefined && live.status === 'running')
    } catch { throw httpError(404, 'task session not found') }
  }
  return { taskId, status: running ? 'running' : 'done', output, messages, sessionId: rec.sessionId, workspaceId: rec.workspaceId, submittedAt: rec.submittedAt }
}

function cancelTask(taskId, userId) {
  const rec = pending.get(taskId)
  if (!rec) throw httpError(404, 'task not found')
  // 只能取消自己提交的任务
  if (rec.userId !== userId) throw httpError(404, 'task not found')
  pending.delete(taskId)
  return { taskId, cancelled: true }
}

async function getMemory(ctx, user, workspaceId) {
  const workspace = workspaces.get(workspaceId)
  if (!workspace) throw httpError(404, 'workspace not found')
  const sid = memSessionId(user.id, workspaceId)
  const sessionQuery = ctx.get('sessionQuery')
  const messages = []
  if (sessionQuery) {
    try {
      const snap = await sessionQuery.readSession(sid)
      for (const ev of snap.events) {
        if (ev.type === 'user/message') messages.push({ role: 'user', seq: ev.seq, text: blocksToText(ev.data.content) })
        else if (ev.type === 'assistant/message') messages.push({ role: 'assistant', seq: ev.seq, text: blocksToText(ev.data.message.content) })
      }
    } catch {}
  }
  return { userId: user.id, workspaceId, sessionId: sid, messages }
}

function clearMemory(user, workspaceId) {
  const key = memKey(user.id, workspaceId)
  sessions.delete(key); pending.clear()
  return { userId: user.id, workspaceId, cleared: true, note: 'session reference dropped; history remains in DSH persistence' }
}

function createUser(args) {
  const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'user-' + users.size
  const id = randId('u'); const key = apiKey()
  const user = { id, name, apiKey: key, createdAt: Date.now() }
  users.set(key, user); persistUsers()
  return { id, name, apiKey: key, createdAt: user.createdAt }
}

function deleteUser(userId) {
  for (const [key, u] of users) {
    if (u.id === userId) { users.delete(key); persistUsers(); return { deleted: true, id: userId } }
  }
  throw httpError(404, 'user not found')
}

async function createWorkspace(ctx, args) {
  const raw = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : null
  if (!raw) throw httpError(400, 'path is required')
  const root = resolve(workspaceRoot || process.cwd())
  const path = resolve(raw)
  if (path !== root && !path.startsWith(root + sep)) throw httpError(400, 'path escapes workspace root: ' + root)
  const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : path
  const id = randId('ws'); const hostSessionId = 'host-' + id
  let nativeId
  const registry = ctx.get('workspaceRegistry')
  if (registry) {
    try {
      const native = await registry.create(path, name); nativeId = native.id
    } catch (err) { throw httpError(400, 'workspace path invalid or already claimed: ' + (err?.message ?? err)) }
  } else {
    console.warn('[rocky-gateway] workspaceRegistry unavailable; workspace not visible in GUI')
  }
  const workspace = { id, name, path, hostSessionId, nativeId, createdAt: Date.now() }
  workspaces.set(id, workspace); await persistWorkspaces()
  try {
    await ensureHost(ctx, workspace)
  } catch (err) {
    workspaces.delete(id); await persistWorkspaces()
    if (registry && nativeId) { try { await registry.delete(nativeId) } catch {} }
    throw httpError(400, 'workspace path invalid or host agent creation failed: ' + (err?.message ?? err))
  }
  return { id, name, path, hostSessionId, nativeId, createdAt: workspace.createdAt }
}

async function deleteWorkspace(ctx, workspaceId) {
  const workspace = workspaces.get(workspaceId)
  if (!workspace) throw httpError(404, 'workspace not found')
  const registry = ctx.get('workspaceRegistry')
  if (registry && workspace.nativeId) { try { await registry.delete(workspace.nativeId) } catch {} }
  hosts.delete(workspaceId)
  for (const [k, v] of sessions) if (k.endsWith(':' + workspaceId)) sessions.delete(k)
  for (const [k, v] of pending) if (v.workspaceId === workspaceId) pending.delete(k)
  workspaces.delete(workspaceId); await persistWorkspaces()
  return { deleted: true, id: workspaceId }
}

function listWorkspaces() {
  return [...workspaces.values()].map((w) => ({ id: w.id, name: w.name, path: w.path, hostSessionId: w.hostSessionId, nativeId: w.nativeId || null, createdAt: w.createdAt }))
}

function authKey(req) {
  const headers = req.headers || {}
  return headers['x-api-key'] || (typeof headers.authorization === 'string' && headers.authorization.startsWith('Bearer ') ? headers.authorization.slice(7) : null)
}

function requireAdmin(req) {
  const key = authKey(req)
  if (!key || !safeEqual(key, adminToken)) throw httpError(401, 'admin key required')
  return 'admin'
}

function requireUser(req) {
  const key = authKey(req)
  if (!key) throw httpError(401, 'api key required')
  const user = users.get(key)
  if (!user) throw httpError(401, 'invalid api key')
  return user
}

function requireAnyUser(req) {
  const key = authKey(req)
  if (key && safeEqual(key, adminToken)) return { id: 'admin', name: 'admin' }
  const user = key ? users.get(key) : undefined
  if (!user) throw httpError(401, 'api key or admin token required')
  return user
}

// ---------- 对外监听 ----------
function relayTarget() {
  const url = process.env.DSH_WEB_URL || 'http://127.0.0.1:37901'
  try {
    const u = new URL(url)
    return { host: u.hostname, port: Number(u.port || 80) }
  } catch {
    return { host: '127.0.0.1', port: 37901 }
  }
}

function stopPublicRelay() {
  if (publicRelay.server) {
    try { publicRelay.server.close() } catch {}
    publicRelay.server = null
  }
  publicRelay.enabled = false
}

// 对外中继只放行明确列出的业务路径：管理接口 /_gw 永远不出去。
// 列表可在设置页修改（POST /_gw/security），但 /_gw 无论怎么配都会被强制排除。
const DEFAULT_RELAY_ALLOW = ['/api/dsh/ch/', '/api/dsh/history', '/api/dsh/mcp', '/api/dsh/bots', '/api/dsh/channels', '/api/dsh/chats', '/api/dsh/targets', '/api/dsh/health']
let relayAllow = [...DEFAULT_RELAY_ALLOW]
// 1.0.6 之前的内置默认值；只用来做一次性迁移，用户改过的不动
const LEGACY_DEFAULT_RELAY_ALLOW = ['/api/dsh/ch/', '/api/dsh/history', '/api/dsh/mcp', '/api/dsh/bots', '/api/dsh/channels', '/api/dsh/health']

function normalizeRelayAllow(list) {
  if (!Array.isArray(list)) throw httpError(400, 'relayAllow must be an array of paths')
  const out = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    let p = raw.trim()
    if (!p) continue
    if (!p.startsWith('/api/dsh/')) throw httpError(400, 'relay path must start with /api/dsh/: ' + p)
    if (/[*?]/.test(p)) throw httpError(400, 'wildcards are not allowed in relay paths: ' + p)
    if (p === '/api/dsh/_gw' || p.startsWith('/api/dsh/_gw/')) continue // 管理接口永远排除
    if (p.includes('..')) throw httpError(400, 'invalid relay path: ' + p)
    if (!out.includes(p)) out.push(p)
  }
  if (out.length === 0) throw httpError(400, 'relayAllow cannot be empty')
  return out
}

function relayPathAllowed(pathname) {
  if (pathname === '/api/dsh/_gw' || pathname.startsWith('/api/dsh/_gw/')) return false
  return relayAllow.some((allow) => pathname === allow || pathname.startsWith(allow.endsWith('/') ? allow : allow + '/'))
}

function startPublicRelay(port) {
  stopPublicRelay()
  const target = relayTarget()
  const server = createServer((req, res) => {
    const path = req.url || '/'
    const pathname = path.split('?')[0]
    if (!relayPathAllowed(pathname)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'path not exposed by the public relay', allow: relayAllow }))
      return
    }
    publicRelay.hits += 1
    publicRelay.lastHitAt = Date.now()
    const originalHost = req.headers.host || ''
    const headers = { ...req.headers, host: target.host + ':' + target.port }
    if (originalHost) { headers['x-forwarded-host'] = originalHost; if (!headers['x-forwarded-proto']) headers['x-forwarded-proto'] = 'http' }
    if (!headers['x-forwarded-for'] && req.socket && req.socket.remoteAddress) headers['x-forwarded-for'] = req.socket.remoteAddress
    const upstream = httpProxyRequest({ host: target.host, port: target.port, method: req.method, path, headers }, (up) => {
      res.writeHead(up.statusCode || 502, up.headers)
      up.pipe(res)
    })
    upstream.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'relay upstream failed: ' + (err && err.message ? err.message : err) }))
      } else {
        res.end()
      }
    })
    req.pipe(upstream)
  })
  server.on('error', (err) => {
    publicRelay.server = null
    publicRelay.enabled = false
    persistConfig()
    console.error('[rocky-gateway] public relay failed: ' + (err && err.message ? err.message : err))
  })
  server.listen(port, '0.0.0.0', () => {
    publicRelay.server = server
    publicRelay.enabled = true
    publicRelay.port = port
    publicRelay.startedAt = Date.now()
    persistConfig()
    console.log('[rocky-gateway] public relay listening on 0.0.0.0:' + port + ' -> ' + target.host + ':' + target.port)
  })
}

function publicRelayStatus() {
  return {
    enabled: publicRelay.enabled,
    port: publicRelay.port,
    addresses: publicRelay.enabled ? (listLocalIpv4().map((ip) => 'http://' + ip + ':' + publicRelay.port + '/api/dsh')) : [],
    hits: publicRelay.hits,
    lastHitAt: publicRelay.lastHitAt || null,
    startedAt: publicRelay.startedAt || null,
    scope: 'only /api/dsh/*',
  }
}

function listLocalIpv4() {
  try {
    return Object.values(networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n.address)
  } catch {
    return []
  }
}

// ---------- MCP 服务 ----------
const MCP_PATH = '/api/dsh/mcp'

function mcpTools() {
  const tool = (name, description, inputSchema) => ({ name, description, inputSchema })
  const empty = { type: 'object', properties: {} }
  const channelId = { type: 'string', description: '通道 id（ch-…）' }
  return [
    tool('list_chats', '列出所有 Bot 与群聊，以及它们已有的通道 id、名称、endpoint（不含 token）', empty),
    tool('list_channels', '列出全部通道（管理员视角，含 token）', empty),
    tool('channel_info', '查看某条通道的目标与基本信息', { type: 'object', properties: { channelId }, required: ['channelId'] }),
    tool('send_message', '往某条通道发一条消息（Bot 会话或群聊）', {
      type: 'object',
      properties: { channelId, text: { type: 'string' }, from: { type: 'string', description: '来源标注，可选' } },
      required: ['channelId', 'text'],
    }),
    tool('read_messages', '读取通道的新消息（since 为毫秒时间戳，只取更新的）', {
      type: 'object',
      properties: { channelId, since: { type: 'number' } },
      required: ['channelId'],
    }),
    tool('read_history', '读取通道所属会话的完整历史（跨重启保留）', {
      type: 'object',
      properties: { channelId, limit: { type: 'number', description: '默认 100，最大 500' }, since: { type: 'number' } },
      required: ['channelId'],
    }),
    tool('create_channel', '给现有 Bot 或群聊建一条通道', {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['bot', 'group'] },
        target: { type: 'string', description: 'Bot 或群聊的名字 / session id' },
        name: { type: 'string' },
      },
      required: ['type', 'target'],
    }),
    tool('create_bot', '创建一个 Bot（由团队主 Bot 执行，成功后自动建通道）', {
      type: 'object',
      properties: {
        name: { type: 'string' }, role: { type: 'string' }, instructions: { type: 'string' },
        channelName: { type: 'string' }, channel: { type: 'boolean' },
      },
      required: ['name'],
    }),
    tool('create_group', '创建一个群聊（由团队主 Bot 执行，成功后自动建通道）', {
      type: 'object',
      properties: {
        name: { type: 'string' }, members: { type: 'array', items: { type: 'string' } },
        admin: { type: 'string' }, channelName: { type: 'string' }, channel: { type: 'boolean' },
      },
      required: ['name', 'members'],
    }),
    tool('notify_bot', '直接给某个 Bot 注入一条消息（不等待回复）', {
      type: 'object',
      properties: { bot: { type: 'string' }, text: { type: 'string' }, from: { type: 'string' } },
      required: ['bot', 'text'],
    }),
    tool('bot_replies', '读取某个 Bot 被注入轮次的回复', {
      type: 'object',
      properties: { bot: { type: 'string' }, since: { type: 'number' } },
      required: ['bot'],
    }),
    tool('history_by_session', '按 Bot 名字或 session id 读历史（不需要通道）', {
      type: 'object',
      properties: { session: { type: 'string' }, limit: { type: 'number' } },
      required: ['session'],
    }),
  ]
}

const MCP_SSE_KEEPALIVE_MS = 25000
const MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000

function mcpAcceptSse(req) {
  return /text\/event-stream/i.test(String((req && req.headers && req.headers.accept) || ''))
}

function mcpNewSessionId() {
  return 'sess-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

function mcpRegisterSession(key) {
  const now = Date.now()
  for (const [k, v] of mcp.sessions) if (now - v.lastAt > MCP_SESSION_TTL_MS) mcp.sessions.delete(k)
  const sid = mcpNewSessionId()
  mcp.sessions.set(sid, { key: key || '', createdAt: now, lastAt: now })
  return sid
}

// 返回本次请求实际用于认证的凭证标识，供建立会话用
// 凭证只能走请求头：URL 参数会进日志/历史，不再接受。
function mcpAuth(req, url) {
  const q = url && url.searchParams
  const key = authKey(req)
  if (key) {
    if (mcp.token && safeEqual(key, mcp.token)) return key
    if (safeEqual(key, adminToken)) return key
    throw httpError(401, 'invalid MCP token')
  }
  // 旧版 HTTP+SSE 客户端只在 GET 上带凭证：用服务端下发的 sessionId 续认证
  const sid = q ? q.get('sessionId') : null
  const sess = sid ? mcp.sessions.get(sid) : null
  if (sess) {
    if (Date.now() - sess.lastAt <= MCP_SESSION_TTL_MS) {
      sess.lastAt = Date.now()
      return sess.key || 'session:' + sid
    }
    mcp.sessions.delete(sid)
  }
  throw httpError(401, 'MCP token required (header x-api-key or Authorization: Bearer)')
}

async function mcpToolCall(ctx, name, args, origin) {
  const a = args || {}
  switch (name) {
    case 'list_chats': {
      const chats = listChats(origin)
      return {
        bots: chats.bots.map((b) => ({ name: b.name, id: b.id, role: b.role, channel: b.channel ? { id: b.channel.id, name: b.channel.name, endpoint: b.channel.endpoint } : null })),
        groups: chats.groups.map((g) => ({ name: g.name, id: g.id, members: g.members, channel: g.channel ? { id: g.channel.id, name: g.channel.name, endpoint: g.channel.endpoint } : null })),
      }
    }
    case 'list_channels': return { channels: listChannels(origin) }
    case 'channel_info': {
      const c = channels.get(a.channelId)
      if (!c) throw httpError(404, 'channel not found')
      return { channel: channelPublic(c, origin), target: c.targetName, type: c.type }
    }
    case 'send_message': {
      const c = channels.get(a.channelId)
      if (!c) throw httpError(404, 'channel not found')
      return channelSend(ctx, c, { text: a.text, from: a.from })
    }
    case 'read_messages': {
      const c = channels.get(a.channelId)
      if (!c) throw httpError(404, 'channel not found')
      return channelMessages(c, Number(a.since || 0))
    }
    case 'read_history': {
      const c = channels.get(a.channelId)
      if (!c) throw httpError(404, 'channel not found')
      const limit = Math.min(Math.max(Number(a.limit || 100), 1), 500)
      return channelHistory(ctx, c, Number(a.since || 0), limit)
    }
    case 'create_channel': return createChannel({ type: a.type, target: a.target, name: a.name })
    case 'create_bot': return createBotViaAgent(ctx, a)
    case 'create_group': return createGroupViaAgent(ctx, a)
    case 'notify_bot': return notifyBot(ctx, { bot: a.bot, text: a.text, from: a.from })
    case 'bot_replies': return listReplies(a.bot, a.since)
    case 'history_by_session': {
      const target = resolveBotSession(a.session)
      const limit = Math.min(Math.max(Number(a.limit || 100), 1), 500)
      return { sessionId: target.id, name: target.name, messages: await readBotHistory(ctx, target.id, 0, limit) }
    }
    default: throw httpError(400, 'unknown tool: ' + name)
  }
}

const MCP_CORS_HEADERS = 'Content-Type, x-api-key, Authorization, Mcp-Session-Id, MCP-Protocol-Version'

function mcpRespond(res, payload, status, extraHeaders) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Access-Control-Allow-Headers', MCP_CORS_HEADERS)
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id')
  if (extraHeaders) for (const k of Object.keys(extraHeaders)) res.setHeader(k, extraHeaders[k])
  res.writeHead(status || 200)
  res.end(JSON.stringify(payload))
}

// ---------- SSE：一条流式的 MCP 传输 ----------
function mcpSseStart(res, extraHeaders) {
  const headers = Object.assign({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  }, extraHeaders || {})
  res.writeHead(200, headers)
  if (typeof res.flushHeaders === 'function') { try { res.flushHeaders() } catch {} }
}

function mcpSseEvent(res, event, data) {
  try {
    const lines = String(data).split('\n').map((line) => 'data: ' + line).join('\n')
    res.write('event: ' + event + '\n' + lines + '\n\n')
    return true
  } catch { return false }
}

function mcpSseComment(res, text) {
  try { res.write(': ' + text + '\n\n'); return true } catch { return false }
}

function mcpSseClose(stream) {
  if (!stream || stream.closed) return
  stream.closed = true
  if (stream.timer) clearInterval(stream.timer)
  mcp.streams.delete(stream)
  try { stream.res.end() } catch {}
}

function mcpOpenSseStream(req, res) {
  const stream = { res, req, closed: false, timer: null, openedAt: Date.now() }
  stream.timer = setInterval(() => {
    if (!mcpSseComment(res, 'keepalive')) mcpSseClose(stream)
  }, MCP_SSE_KEEPALIVE_MS)
  if (typeof stream.timer.unref === 'function') stream.timer.unref()
  mcp.streams.add(stream)
  req.on('close', () => mcpSseClose(stream))
  res.on('close', () => mcpSseClose(stream))
  return stream
}

async function mcpHandler(ctx, req, res) {
  const url = new URL(req.url || '/', 'http://localhost')
  applyCors(req, res)
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', MCP_CORS_HEADERS)
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id')
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  let key
  try {
    key = mcpAuth(req, url)
  } catch (err) {
    mcpRespond(res, { error: err.message }, err.statusCode || 401)
    return
  }
  mcp.requests += 1
  mcp.lastAt = Date.now()

  // GET：服务端到客户端的事件流。旧版 HTTP+SSE 客户端先在这里拿到 endpoint，
  // 新版 Streamable HTTP 客户端把它当通知流，只收心跳注释即可。
  if (req.method === 'GET') {
    if (!mcpAcceptSse(req)) {
      mcpRespond(res, { error: 'this MCP endpoint streams over SSE; retry with Accept: text/event-stream' }, 405)
      return
    }
    const asked = url.searchParams.get('sessionId')
    const sid = asked && mcp.sessions.has(asked) ? asked : mcpRegisterSession(key)
    const sess = mcp.sessions.get(sid)
    if (sess) sess.lastAt = Date.now()
    const legacy = !req.headers['mcp-protocol-version'] && !req.headers['mcp-session-id']
    mcpSseStart(res, { 'Mcp-Session-Id': sid })
    if (legacy) mcpSseEvent(res, 'endpoint', MCP_PATH + '?sessionId=' + encodeURIComponent(sid))
    else mcpSseComment(res, 'rocky-gateway mcp stream open')
    mcpOpenSseStream(req, res)
    return
  }

  // DELETE：客户端主动结束会话
  if (req.method === 'DELETE') {
    const sid = req.headers['mcp-session-id'] || url.searchParams.get('sessionId')
    if (sid) mcp.sessions.delete(sid)
    res.writeHead(200); res.end()
    return
  }

  if (req.method !== 'POST') { mcpRespond(res, { error: 'method not allowed' }, 405); return }
  let body
  try { body = await readJson(req) } catch (err) { mcpRespond(res, { error: 'invalid JSON' }, 400); return }

  const wantsSse = mcpAcceptSse(req)
  let sid = req.headers['mcp-session-id'] || url.searchParams.get('sessionId') || null
  if (sid && !mcp.sessions.has(sid)) mcp.sessions.set(sid, { key, createdAt: Date.now(), lastAt: Date.now() })
  if (sid && mcp.sessions.has(sid)) mcp.sessions.get(sid).lastAt = Date.now()

  const requests = Array.isArray(body) ? body : [body]
  const responses = []
  for (const rpc of requests) {
    const id = rpc && rpc.id
    try {
      if (!rpc || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
        if (id !== undefined) responses.push({ jsonrpc: '2.0', id, error: { code: -32600, message: 'invalid request' } })
        continue
      }
      const params = rpc.params || {}
      if (rpc.method === 'initialize') {
        if (!sid) sid = mcpRegisterSession(key)
        responses.push({
          jsonrpc: '2.0', id,
          result: {
            protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'rocky-gateway', version: PLUGIN_VERSION },
            instructions: '磐石网关：操作 DSH 上的 Bot 会话、群聊、通道与历史。先用 list_chats 看有哪些目标，再用 send_message / read_messages 或 read_history。',
          },
        })
      } else if (rpc.method === 'notifications/initialized' || rpc.method === 'notifications/cancelled') {
        if (id !== undefined) responses.push({ jsonrpc: '2.0', id, result: {} })
      } else if (rpc.method === 'ping') {
        responses.push({ jsonrpc: '2.0', id, result: {} })
      } else if (rpc.method === 'tools/list') {
        responses.push({ jsonrpc: '2.0', id, result: { tools: mcpTools() } })
      } else if (rpc.method === 'tools/call') {
        const name = params.name
        try {
          const origin = (req.headers['x-forwarded-proto'] || 'http') + '://' + (req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1')
          const data = await mcpToolCall(ctx, name, params.arguments, origin)
          responses.push({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError: false } })
        } catch (err) {
          responses.push({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ERROR: ' + (err && err.message ? err.message : String(err)) }], isError: true } })
        }
      } else if (rpc.method === 'prompts/list' || rpc.method === 'resources/list') {
        responses.push({ jsonrpc: '2.0', id, result: {} })
      } else {
        if (id !== undefined) responses.push({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + rpc.method } })
      }
    } catch (err) {
      if (id !== undefined) responses.push({ jsonrpc: '2.0', id, error: { code: -32603, message: err && err.message ? err.message : String(err) } })
    }
  }

  const extra = sid ? { 'Mcp-Session-Id': sid } : null
  if (responses.length === 0) {
    if (extra) res.writeHead(202, extra); else res.writeHead(202)
    res.end()
    return
  }
  const payload = Array.isArray(body) ? responses : responses[0]
  // 客户端明确要事件流，就按 SSE 回一条 message 事件再收尾；
  // 没带 Accept 的按普通 JSON 回包，两种都符合 MCP 规范。
  if (wantsSse) {
    mcp.sseRequests += 1
    mcp.lastSseAt = Date.now()
    mcpSseStart(res, extra)
    mcpSseEvent(res, 'message', JSON.stringify(payload))
    try { res.end() } catch {}
    return
  }
  mcpRespond(res, payload, 200, extra)
}

function mcpPublicStatus(origin) {
  const base = origin || 'http://127.0.0.1:37901'
  return {
    enabled: mcp.enabled,
    url: base + MCP_PATH,
    token: mcp.token,
    requests: mcp.requests,
    lastAt: mcp.lastAt || null,
    tools: mcpTools().map((t) => t.name),
    transports: {
      json: true,
      sse: true,
      streamable: true,
      legacySse: true,
      note: 'POST 带 Accept: text/event-stream 回 SSE；GET 开事件流，旧版客户端收到 endpoint 事件',
    },
    sse: { requests: mcp.sseRequests, lastAt: mcp.lastSseAt || null, streams: mcp.streams.size, sessions: mcp.sessions.size },
  }
}

// 热重载时模块实例会换新的，ctx 也可能不是同一个对象，所以把 MCP 路由的 disposer
// 记在 globalThis 上：新实例启动前先把所有旧注册撤掉，避免旧处理器继续抢答。
const MCP_DISPOSER_KEY = Symbol.for('rocky-gateway.mcp.disposers')
function mcpDisposerSet() {
  if (!globalThis[MCP_DISPOSER_KEY]) globalThis[MCP_DISPOSER_KEY] = new Set()
  return globalThis[MCP_DISPOSER_KEY]
}

function disposeStaleMcpRoutes() {
  const set = mcpDisposerSet()
  for (const dispose of Array.from(set)) {
    try { dispose() } catch {}
    set.delete(dispose)
  }
  // 兼容早期版本只写在 ctx 上的那一个
  if (lastCtx && typeof lastCtx.__rockyMcpDisposer === 'function') {
    try { lastCtx.__rockyMcpDisposer() } catch {}
    lastCtx.__rockyMcpDisposer = undefined
  }
}

function startMcp(ctx) {
  if (mcp.server) return
  const webServer = ctx.get('webServer')
  if (!webServer) throw httpError(503, 'webServer unavailable')
  if (!mcp.token) mcp.token = 'mcp-' + randomToken(24)
  disposeStaleMcpRoutes()
  // 用「精确路径」注册：DSH 的路由匹配是 exact 优先、再按最长前缀，
  // 而重复的 (kind,path) 会直接抛错。若旧实例还占着 /api/dsh/mcp 的前缀路由，
  // exact 注册既能成功又能盖住它，省掉一次整进程重启。
  const handler = (req, res) => mcpHandler(ctx, req, res)
  let disposer
  try {
    disposer = webServer.register({ kind: 'exact', path: MCP_PATH, handler })
  } catch (exactErr) {
    try {
      disposer = webServer.register({ kind: 'prefix', path: MCP_PATH, handler })
    } catch (prefixErr) {
      console.error('[rocky-gateway] mcp route register failed: exact=' + (exactErr && exactErr.message) + '; prefix=' + (prefixErr && prefixErr.message))
      throw prefixErr
    }
  }
  mcp.server = disposer
  mcpDisposerSet().add(mcp.server)
  ctx.__rockyMcpDisposer = mcp.server
  mcp.enabled = true
}

function stopMcp() {
  disposeStaleMcpRoutes()
  if (mcp.server) {
    try { mcp.server() } catch {}
    mcpDisposerSet().delete(mcp.server)
    mcp.server = null
  }
  // 收掉所有在推的 SSE 流，否则热重载后旧流会悬空
  for (const stream of Array.from(mcp.streams)) mcpSseClose(stream)
  mcp.streams.clear()
  mcp.sessions.clear()
  mcp.enabled = false
}

function sendJson(res, status, payload) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key, Authorization')
  res.writeHead(status)
  res.end(JSON.stringify(payload))
}

// ---------- Bot 会话桥（双向通信） ----------
// 注入：sessionController.prompt -> 直接把用户消息放进目标 Bot 的会话，不需要外部中继 Bot
// 回传：监听 session/event，收集被注入消息所触发那一轮的 assistant/message 文本
function dshHomeCandidates() {
  const home = process.env.HOME || process.env.USERPROFILE || '.'
  const list = []
  if (process.env.DSH_HOME) list.push(process.env.DSH_HOME)
  list.push(join(home, '.ds-bot'), join(home, '.dsh'))
  return [...new Set(list)]
}

// Bot/群聊的团队数据在 ds-bot 的 DSH_HOME/bot 下；不同安装可能把 DSH_HOME 放在
// ~/.ds-bot 或 ~/.dsh，按候选目录找，找不到再用第一个。
function botStatePath() {
  const candidates = dshHomeCandidates()
  for (const home of candidates) {
    const file = join(home, 'bot', 'state.json')
    if (existsSync(file)) return file
  }
  return join(candidates[0], 'bot', 'state.json')
}

function readBots() {
  try {
    const raw = JSON.parse(readFileSync(botStatePath(), 'utf8'))
    const bots = raw && raw.bots ? raw.bots : {}
    return Object.entries(bots).map(([id, b]) => ({ id, name: (b && b.name) || '', role: (b && b.role) || '' }))
  } catch {
    return []
  }
}

function resolveBotSession(target) {
  if (typeof target !== 'string' || !target) throw httpError(400, 'bot is required (bot name or session id)')
  const bots = readBots()
  const hit = bots.find((b) => b.id === target) || bots.find((b) => b.name === target)
  if (hit) return hit
  if (target.startsWith('session-')) return { id: target, name: target, role: '' }
  throw httpError(404, 'bot not found: ' + target)
}

function textOfBlocks(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

function bindBridgeListener(ctx) {
  try {
    ctx.on('session/event', (session, event) => {
      const sid = session && session.id
      if (!sid) return
      const p = bridgePending.get(sid)
      if (!p) return
      if (Date.now() - p.at > 15 * 60 * 1000) { bridgePending.delete(sid); return }
      const type = event && event.type
      if (type === 'user/message') {
        const rpcId = event.data && event.data.source ? event.data.source.rpcId : undefined
        // 注入消息一到位就开始攒这一轮的助手输出。紧跟其后的 runtime-context 等
        // 系统消息也会带 user/message 事件，不能因为「不是我们的 rpcId」就清掉待回复状态。
        if (rpcId === p.notifyId) p.active = true
        return
      }
      if (type === 'assistant/message' && p.active) {
        const text = textOfBlocks(event.data && event.data.message ? event.data.message.content : undefined)
        if (text) p.buf.push(text)
        return
      }
      if (type === 'turn/end' && p.active) {
        const text = p.buf.join('\n\n').trim()
        if (text) {
          const list = bridgeReplies.get(sid) || []
          list.push({ id: 'rep-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8), ts: Date.now(), text, replyTo: p.notifyId })
          while (list.length > 200) list.shift()
          bridgeReplies.set(sid, list)
          for (const ch of channels.values()) {
            if (ch.type === 'bot' && ch.targetId === sid) pushChannelLog(ch, { id: 'rep-' + Date.now().toString(36), ts: Date.now(), from: 'bot', text })
          }
        }
        bridgePending.delete(sid)
      }
    })
    console.log('[rocky-gateway] bot bridge listener bound')
  } catch (err) {
    console.error('[rocky-gateway] bot bridge listener failed: ' + (err && err.message ? err.message : err))
  }
}

// ---------- 多通道 ----------
function channelsFile() { return stateFile('channels.json') }

function persistChannels() {
  try {
    const arr = [...channels.values()].map((c) => ({ id: c.id, name: c.name, type: c.type, targetId: c.targetId, targetName: c.targetName, token: c.token, createdAt: c.createdAt }))
    // 覆盖前留一份上一次的副本，误删/写空时可回滚。
    const file = channelsFile()
    try {
      if (existsSync(file)) writeFileSync(file + '.bak', readFileSync(file))
    } catch {}
    writeFileSync(file, JSON.stringify(arr, null, 2), 'utf8')
  } catch (err) {
    console.error('[rocky-gateway] persist channels failed: ' + (err && err.message ? err.message : err))
  }
}

function restoreChannels() {
  let raw = readJsonPath(channelsFile())
  if (!Array.isArray(raw) || raw.length === 0) {
    const backup = readJsonPath(channelsFile() + '.bak')
    if (Array.isArray(backup) && backup.length > 0) {
      console.warn('[rocky-gateway] channels.json empty or invalid, restored from .bak (' + backup.length + ' channels)')
      raw = backup
    }
  }
  if (!Array.isArray(raw)) return
  for (const c of raw) {
    if (!c || typeof c.id !== 'string' || typeof c.token !== 'string') continue
    channels.set(c.id, { ...c, log: [] })
  }
}

function readJsonPath(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}

function readRooms() {
  const raw = readJsonPath(botStatePath())
  const rooms = raw && raw.rooms ? raw.rooms : {}
  return Object.values(rooms).map((r) => ({ id: r.id, name: r.name || r.id, admin: r.admin, members: r.members || [], mode: r.mode }))
}

function listTargets() {
  const bots = readBots().map((b) => ({ kind: 'bot', name: b.name, id: b.id, role: b.role }))
  const groups = readRooms().map((r) => ({ kind: 'group', name: r.name, id: r.id, mode: r.mode, members: (r.members || []).length }))
  return { bots, groups, targets: [...bots, ...groups] }
}

function newChannelId() { return 'ch-' + Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 6) }
function newChannelToken() { return 'chk-' + randomToken(24) }

function resolveChannelTarget(type, target) {
  if (type === 'bot') {
    const bots = readBots()
    const hit = bots.find((b) => b.id === target) || bots.find((b) => b.name === target)
    if (!hit) throw httpError(404, 'bot target not found: ' + target)
    return { targetId: hit.id, targetName: hit.name }
  }
  if (type === 'group') {
    const rooms = readRooms()
    const hit = rooms.find((r) => r.id === target) || rooms.find((r) => r.name === target)
    if (!hit) throw httpError(404, 'group target not found: ' + target)
    return { targetId: hit.id, targetName: hit.name }
  }
  throw httpError(400, 'type must be bot or group')
}

function createChannel(args, origin) {
  const type = args && args.type
  const name = args && typeof args.name === 'string' ? args.name.trim() : ''
  const resolved = resolveChannelTarget(type, args && args.target)
  const channel = {
    id: newChannelId(),
    name: name || resolved.targetName,
    type,
    targetId: resolved.targetId,
    targetName: resolved.targetName,
    token: newChannelToken(),
    createdAt: Date.now(),
    log: [],
  }
  channels.set(channel.id, channel)
  persistChannels()
  return channelPublic(channel, origin)
}

function channelPublic(c, origin, opts) {
  const includeToken = !opts || opts.includeToken !== false
  const path = '/api/dsh/ch/' + c.id + '/messages'
  const out = { id: c.id, name: c.name, type: c.type, targetId: c.targetId, targetName: c.targetName, createdAt: c.createdAt, path, ...(origin ? { endpoint: origin + path } : {}) }
  if (includeToken) out.token = c.token
  else out.tokenMasked = true
  return out
}

function listChannels(origin, includeToken) { return [...channels.values()].map((c) => channelPublic(c, origin, { includeToken })) }

function deleteChannel(id) {
  if (!channels.has(id)) throw httpError(404, 'channel not found')
  channels.delete(id)
  persistChannels()
  // 用户主动删除后把备份也对齐到当前状态，避免重启时被 .bak 复活。
  try { writeFileSync(channelsFile() + '.bak', readFileSync(channelsFile())) } catch {}
  return { deleted: true, id }
}

function rotateChannelToken(id, origin) {
  const c = channels.get(id)
  if (!c) throw httpError(404, 'channel not found')
  c.token = newChannelToken()
  persistChannels()
  return channelPublic(c, origin)
}

function requireChannel(req, id) {
  const c = channels.get(id)
  if (!c) throw httpError(404, 'channel not found')
  const key = authKey(req)
  if (key !== c.token) throw httpError(401, 'channel token required')
  return c
}

function groupLedgerPath(roomId) {
  const candidates = dshHomeCandidates()
  for (const home of candidates) {
    const file = join(home, 'bot', 'ledger', 'group-' + roomId + '.jsonl')
    if (existsSync(file)) return file
  }
  return join(candidates[0], 'bot', 'ledger', 'group-' + roomId + '.jsonl')
}

function readGroupMessages(channel, since) {
  const file = groupLedgerPath(channel.targetId)
  let lines = []
  try { lines = readFileSync(file, 'utf8').split('\n') } catch { lines = [] }
  const out = []
  for (const line of lines) {
    if (!line.trim()) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (rec.who === undefined || typeof rec.text !== 'string') continue
    const ts = Number(rec.time || 0)
    if (ts <= since) continue
    out.push({
      id: 'gm-' + (rec.seq !== undefined ? rec.seq : ts),
      ts,
      from: rec.who === 'User' ? 'user' : 'bot',
      who: rec.who,
      text: rec.text,
    })
  }
  return out
}

function channelOfTarget(type, targetId, origin) {
  for (const c of channels.values()) {
    if (c.type === type && c.targetId === targetId) return channelPublic(c, origin)
  }
  return null
}

function findChannelsByTarget(type, target, origin, includeToken) {
  if (type !== 'bot' && type !== 'group') throw httpError(400, 'type must be bot or group')
  const resolved = resolveChannelTarget(type, target)
  const matched = [...channels.values()]
    .filter((c) => c.type === type && c.targetId === resolved.targetId)
    .map((c) => channelPublic(c, origin, { includeToken }))
  return { type, targetName: resolved.targetName, targetId: resolved.targetId, channels: matched }
}

// 外部前端自助绑定用：一次拿到所有 Bot 与群聊，以及它们已有的通道（含 token）。
function listChats(origin) {
  const bots = readBots()
  const groups = readRooms()
  const nameOf = (id) => {
    const hit = bots.find((b) => b.id === id)
    return hit ? hit.name : id
  }
  return {
    bots: bots.map((b) => ({
      kind: 'bot', name: b.name, id: b.id, role: b.role,
      channel: channelOfTarget('bot', b.id, origin),
    })),
    groups: groups.map((g) => ({
      kind: 'group', name: g.name, id: g.id, mode: g.mode,
      members: (g.members || []).map(nameOf),
      channel: channelOfTarget('group', g.id, origin),
    })),
  }
}

function pushChannelLog(channel, entry) {
  channel.log.push(entry)
  while (channel.log.length > 500) channel.log.shift()
}

async function channelSend(ctx, channel, args) {
  const text = args && typeof args.text === 'string' ? args.text.trim() : ''
  if (!text) throw httpError(400, 'text is required')
  const sc = ctx.get('sessionController')
  if (!sc || typeof sc.prompt !== 'function') throw httpError(503, 'sessionController unavailable')
  const requestId = 'chm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  const from = args && typeof args.from === 'string' && args.from.trim() ? args.from.trim() : ''
  const body = from ? '[' + from + ' 的消息]\n' + text : text
  if (channel.type === 'group') {
    await sc.prompt({ sessionId: channel.targetId, requestId, mode: 'queue', content: [{ type: 'text', text: body }] }, new AbortController().signal)
    return { ok: true, id: requestId, channel: channel.id, sessionId: channel.targetId }
  }
  const target = resolveBotSession(channel.targetId)
  bridgePending.set(target.id, { notifyId: requestId, active: false, buf: [], at: Date.now() })
  pushChannelLog(channel, { id: requestId, ts: Date.now(), from: 'user', text })
  try {
    await sc.prompt({ sessionId: target.id, requestId, mode: 'queue', content: [{ type: 'text', text: body }] }, new AbortController().signal)
  } catch (err) {
    bridgePending.delete(target.id)
    throw httpError(500, 'prompt failed: ' + (err && err.message ? err.message : err))
  }
  return { ok: true, id: requestId, channel: channel.id, sessionId: target.id }
}

// 读取 Bot 会话的历史：直接读 DSH 会话存储，跨重启保留。
// 只取用户真正说的话和助手文本，跳过 runtime-context / skill-catalog 等系统注入。
async function readBotHistory(ctx, sessionId, since, limit) {
  const sessionQuery = ctx.get('sessionQuery')
  if (!sessionQuery || typeof sessionQuery.readSession !== 'function') throw httpError(503, 'sessionQuery unavailable')
  let snap
  try {
    snap = await sessionQuery.readSession(sessionId)
  } catch (err) {
    throw httpError(404, 'session not found: ' + sessionId)
  }
  const out = []
  for (const ev of snap.events || []) {
    const ts = Number(ev.time || 0)
    if (since && ts <= since) continue
    if (ev.type === 'user/message') {
      const source = ev.data && ev.data.source ? ev.data.source : {}
      const kind = typeof source.kind === 'string' ? source.kind : ''
      if (kind !== 'user' && kind !== '') continue // 跳过 runtime-context 等系统消息
      const text = blocksToText(ev.data && ev.data.content)
      if (!text) continue
      out.push({ id: 'h-' + ev.seq, ts, seq: ev.seq, from: 'user', who: 'User', text })
    } else if (ev.type === 'assistant/message') {
      const text = blocksToText(ev.data && ev.data.message ? ev.data.message.content : undefined)
      if (!text) continue
      out.push({ id: 'h-' + ev.seq, ts, seq: ev.seq, from: 'bot', who: 'assistant', text })
    }
  }
  const capped = limit > 0 ? out.slice(-limit) : out
  return capped
}

async function channelHistory(ctx, channel, since, limit) {
  if (channel.type === 'group') {
    const all = readGroupMessages(channel, since)
    return { channel: channel.id, type: 'group', messages: limit > 0 ? all.slice(-limit) : all }
  }
  const bot = resolveBotSession(channel.targetId)
  const messages = await readBotHistory(ctx, bot.id, since, limit)
  for (const m of messages) if (m.from === 'bot') m.who = bot.name
  return { channel: channel.id, type: 'bot', messages }
}

// 团队主 Bot 的会话：创建 Bot / 群聊这类操作由它用团队工具执行。
function mainBotRef() {
  const raw = readJsonPath(botStatePath()) || {}
  const bots = raw.bots || {}
  const ids = Array.isArray(raw.mainBotIds) ? raw.mainBotIds : []
  for (const id of ids) if (bots[id]) return { id, name: bots[id].name }
  const first = Object.entries(bots)[0]
  if (first) return { id: first[0], name: first[1].name }
  return undefined
}

function findBotByName(name) {
  return readBots().find((b) => b.name === name)
}

function findRoomByName(name) {
  return readRooms().find((r) => r.name === name)
}

async function waitFor(readFn, predicate, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const hit = readFn().find(predicate)
    if (hit) return hit
    await new Promise((r) => setTimeout(r, 800))
  }
  return undefined
}

// 创建 Bot：把结构化参数转成一条给主 Bot 的明确指令，等它执行完，再从团队状态里确认结果。
async function createBotViaAgent(ctx, args, origin) {
  const name = args && typeof args.name === 'string' ? args.name.trim() : ''
  if (!name) throw httpError(400, 'name is required')
  const role = args && typeof args.role === 'string' && args.role.trim() ? args.role.trim() : '执行'
  const instructions = args && typeof args.instructions === 'string' && args.instructions.trim()
    ? args.instructions.trim()
    : '按用户要求完成分配到的任务，中文回复，简洁。'
  const main = mainBotRef()
  if (!main) throw httpError(503, 'team main bot unavailable')
  const waitSeconds = Math.min(Math.max(Number((args && args.waitSeconds) || 90), 10), 180)
  const text = '请用 create_bot 创建一个 Bot，参数如下：\n'
    + '- 名字：' + name + '\n'
    + '- 角色标签（2-4 个字）：' + role + '\n'
    + '- 职责说明：' + instructions + '\n'
    + '创建完成后只回复一行：CREATED ' + name
  const cmd = await notifyAndWait(ctx, { bot: main.name, text, waitSeconds })
  const created = await waitFor(readBots, (b) => b.name === name, Math.max(waitSeconds * 1000 - (cmd.waitedMs || 0), 5000))
  if (!created) return { ok: false, stage: 'create', agentReply: cmd.reply, note: '主 Bot 未在等待时间内创建出同名 Bot' }
  let channel = null
  if (args.channel !== false) {
    channel = createChannel({ type: 'bot', target: created.name, name: (args.channelName || created.name + ' 接口') }, origin)
  }
  return { ok: true, bot: { name: created.name, id: created.id, role: created.role }, channel }
}

async function createGroupViaAgent(ctx, args, origin) {
  const name = args && typeof args.name === 'string' ? args.name.trim() : ''
  if (!name) throw httpError(400, 'name is required')
  const members = Array.isArray(args.members) ? args.members.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim()) : []
  if (members.length === 0) throw httpError(400, 'members is required (bot names)')
  const main = mainBotRef()
  if (!main) throw httpError(503, 'team main bot unavailable')
  const waitSeconds = Math.min(Math.max(Number((args && args.waitSeconds) || 90), 10), 180)
  const text = '请用 create_group 创建一个群聊，参数如下：\n'
    + '- 名称：' + name + '\n'
    + '- 成员：' + members.join('、') + '\n'
    + (args.admin ? '- 管理员：' + args.admin + '\n' : '')
    + '创建完成后只回复一行：CREATED ' + name
  const cmd = await notifyAndWait(ctx, { bot: main.name, text, waitSeconds })
  const created = await waitFor(readRooms, (r) => r.name === name, Math.max(waitSeconds * 1000 - (cmd.waitedMs || 0), 5000))
  if (!created) return { ok: false, stage: 'create', agentReply: cmd.reply, note: '主 Bot 未在等待时间内创建出同名群聊' }
  let channel = null
  if (args.channel !== false) {
    channel = createChannel({ type: 'group', target: created.name, name: (args.channelName || created.name + ' 接口') }, origin)
  }
  return { ok: true, group: { name: created.name, id: created.id, members: created.members }, channel }
}

// 指令模式：给 Bot 发一条消息并等它这一轮回复，方便外部系统做「创建 Bot/群聊」这类
// 需要 Bot 团队工具的事（插件本身没有创建 Bot/群聊的权限）。
async function notifyAndWait(ctx, args) {
  const target = resolveBotSession(args && (args.bot || args.session))
  const text = args && typeof args.text === 'string' ? args.text.trim() : ''
  if (!text) throw httpError(400, 'text is required')
  const waitMs = Math.min(Math.max(Number((args && args.waitSeconds) || 60), 5), 180) * 1000
  const sc = ctx.get('sessionController')
  if (!sc || typeof sc.prompt !== 'function') throw httpError(503, 'sessionController unavailable')
  const requestId = 'cmd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  const startedAt = Date.now()
  bridgePending.set(target.id, { notifyId: requestId, active: false, buf: [], at: startedAt })
  try {
    await sc.prompt({ sessionId: target.id, requestId, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
  } catch (err) {
    bridgePending.delete(target.id)
    throw httpError(500, 'prompt failed: ' + (err && err.message ? err.message : err))
  }
  while (Date.now() - startedAt < waitMs) {
    const list = bridgeReplies.get(target.id) || []
    const hit = list.find((r) => r.replyTo === requestId)
    if (hit) return { ok: true, bot: target.name, sessionId: target.id, commandId: requestId, waitedMs: Date.now() - startedAt, reply: hit.text }
    await new Promise((r) => setTimeout(r, 500))
  }
  return { ok: false, bot: target.name, sessionId: target.id, commandId: requestId, waitedMs: Date.now() - startedAt, reply: null, note: '超过等待时间还没回复；它仍可能在处理，稍后用 /replies 按 bot 取' }
}

function channelMessages(channel, since) {
  if (channel.type === 'group') return { channel: channel.id, type: 'group', messages: readGroupMessages(channel, since) }
  const entries = channel.log.filter((e) => e.ts > since).map((e) => ({ id: e.id, ts: e.ts, from: e.from, who: e.from === 'user' ? 'User' : channel.targetName, text: e.text }))
  return { channel: channel.id, type: 'bot', messages: entries }
}

async function notifyBot(ctx, args) {
  const target = resolveBotSession(args && args.bot)
  const text = args && typeof args.text === 'string' ? args.text.trim() : ''
  if (!text) throw httpError(400, 'text is required')
  const sc = ctx.get('sessionController')
  if (!sc || typeof sc.prompt !== 'function') throw httpError(503, 'sessionController unavailable')
  const notifyId = 'ntf-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  const from = args && typeof args.from === 'string' && args.from.trim() ? args.from.trim() : ''
  const body = from ? '[' + from + ' 的消息]\n' + text : text
  bridgePending.set(target.id, { notifyId, active: false, buf: [], at: Date.now() })
  try {
    await sc.prompt({ sessionId: target.id, requestId: notifyId, content: [{ type: 'text', text: body }] }, new AbortController().signal)
  } catch (err) {
    bridgePending.delete(target.id)
    throw httpError(500, 'prompt failed: ' + (err && err.message ? err.message : err))
  }
  return { ok: true, bot: target.name, sessionId: target.id, notifyId }
}

function listReplies(target, since) {
  const bot = resolveBotSession(target)
  const list = bridgeReplies.get(bot.id) || []
  const sinceTs = Number(since || 0)
  return { bot: bot.name, sessionId: bot.id, replies: list.filter((r) => r.ts > sinceTs) }
}

function listBots() {
  return readBots().map((b) => ({ name: b.name, id: b.id, role: b.role }))
}

// ---------- 业务路由 ----------
function buildHandler(ctx) {
  return async (req, res) => {
    try {
      applyCors(req, res)
      if (req.method === 'OPTIONS') { sendJson(res, 204, {}); return }
      const { pathname, params } = parsePath(req.url || '/')
      const rest = pathname.startsWith(BIZ_PREFIX) ? pathname.slice(BIZ_PREFIX.length) : pathname
      const segments = rest.split('/').filter(Boolean)
      if (segments.length === 0) { sendJson(res, 200, { name: 'rocky-gateway', version: PLUGIN_VERSION, enabled: true }); return }
      let payload
      const origin = (req.headers['x-forwarded-proto'] || 'http') + '://' + (req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1')
      if (segments[0] === 'targets') {
        requireAnyUser(req)
        if (req.method !== 'GET' || segments.length !== 1) throw httpError(404, 'targets endpoint not found')
        payload = listTargets()
      } else if (segments[0] === 'chats') {
        requireAnyUser(req)
        if (req.method !== 'GET' || segments.length !== 1) throw httpError(404, 'chats endpoint not found')
        payload = listChats(origin)
      } else if (segments[0] === 'channels') {
        if (req.method === 'GET' && segments.length === 2 && segments[1] === 'by-target') {
          const who = requireAnyUser(req)
          payload = findChannelsByTarget(params.type, params.target, origin, who.id === 'admin')
        } else if (req.method === 'GET' && segments.length === 1) {
          const who = requireAnyUser(req)
          payload = listChannels(origin, who.id === 'admin')
        } else {
          requireAdmin(req)
          if (req.method === 'POST' && segments.length === 1) payload = createChannel(await readJson(req), origin)
          else if (req.method === 'DELETE' && segments.length === 2) payload = deleteChannel(segments[1])
          else if (req.method === 'POST' && segments.length === 3 && segments[2] === 'rotate') payload = rotateChannelToken(segments[1], origin)
          else throw httpError(404, 'channels endpoint not found')
        }
      } else if (segments[0] === 'agents' && segments.length === 2 && segments[1] === 'command') {
        requireAdmin(req)
        if (req.method !== 'POST') throw httpError(404, 'agents/command endpoint not found')
        payload = await notifyAndWait(ctx, await readJson(req))
      } else if (segments[0] === 'agents' && segments.length === 2 && segments[1] === 'create-bot') {
        requireAdmin(req)
        if (req.method !== 'POST') throw httpError(404, 'agents/create-bot endpoint not found')
        payload = await createBotViaAgent(ctx, await readJson(req), origin)
      } else if (segments[0] === 'agents' && segments.length === 2 && segments[1] === 'create-group') {
        requireAdmin(req)
        if (req.method !== 'POST') throw httpError(404, 'agents/create-group endpoint not found')
        payload = await createGroupViaAgent(ctx, await readJson(req), origin)
      } else if (segments[0] === 'history') {
        requireAdmin(req)
        if (req.method !== 'GET' || segments.length !== 1) throw httpError(404, 'history endpoint not found')
        const sessionRef = params.session
        if (!sessionRef) throw httpError(400, 'session query param required')
        const limit = Math.min(Math.max(Number(params.limit || 100), 1), 500)
        const target = resolveBotSession(sessionRef)
        payload = { sessionId: target.id, name: target.name, messages: await readBotHistory(ctx, target.id, Number(params.since || 0), limit) }
      } else if (segments[0] === 'ch' && segments.length >= 2) {
        const channelId = segments[1]
        if (segments.length === 3 && segments[2] === 'messages') {
          const channel = requireChannel(req, channelId)
          if (req.method === 'POST') payload = await channelSend(ctx, channel, await readJson(req))
          else if (req.method === 'GET') payload = channelMessages(channel, Number(params.since || 0))
          else throw httpError(404, 'channel messages endpoint not found')
        } else if (segments.length === 3 && segments[2] === 'history' && req.method === 'GET') {
          const channel = requireChannel(req, channelId)
          const limit = Math.min(Math.max(Number(params.limit || 100), 1), 500)
          payload = await channelHistory(ctx, channel, Number(params.since || 0), limit)
        } else if (segments.length === 2 && req.method === 'GET') {
          const channel = requireChannel(req, channelId)
          payload = { channel: channelPublic(channel, origin), target: channel.targetName, type: channel.type }
        } else throw httpError(404, 'channel endpoint not found')
      } else if (segments[0] === 'bots') {
        requireAnyUser(req)
        if (req.method !== 'GET' || segments.length !== 1) throw httpError(404, 'bots endpoint not found')
        payload = listBots()
      } else if (segments[0] === 'notify') {
        requireAnyUser(req)
        if (req.method !== 'POST' || segments.length !== 1) throw httpError(404, 'notify endpoint not found')
        payload = await notifyBot(ctx, await readJson(req))
      } else if (segments[0] === 'replies') {
        requireAnyUser(req)
        if (req.method !== 'GET' || segments.length !== 1) throw httpError(404, 'replies endpoint not found')
        payload = listReplies(params.bot, params.since)
      } else if (segments[0] === 'health') {
        const subagents = ctx.get('subagents')
        payload = { ok: true, providers: subagents ? subagents.list() : [], users: users.size, workspaces: workspaces.size }
      } else if (segments[0] === 'models') {
        requireUser(req)
        if (req.method === 'GET' && segments.length === 1) payload = await listModelsForGateway(ctx)
        else throw httpError(404, 'models endpoint not found')
      } else if (segments[0] === 'users') {
        requireAdmin(req)
        if (req.method === 'POST' && segments.length === 1) payload = createUser(await readJson(req))
        else if (req.method === 'GET' && segments.length === 1) payload = [...users.values()].map((u) => ({ id: u.id, name: u.name, apiKey: u.apiKey, createdAt: u.createdAt }))
        else if (req.method === 'DELETE' && segments.length === 2) payload = deleteUser(segments[1])
        else throw httpError(404, 'users endpoint not found')
      } else if (segments[0] === 'workspaces') {
        requireAdmin(req)
        if (req.method === 'POST' && segments.length === 1) payload = await createWorkspace(ctx, await readJson(req))
        else if (req.method === 'GET' && segments.length === 1) payload = listWorkspaces()
        else if (req.method === 'DELETE' && segments.length === 2) payload = await deleteWorkspace(ctx, segments[1])
        else throw httpError(404, 'workspaces endpoint not found')
      } else if (segments[0] === 'task') {
        const user = requireUser(req)
        if (req.method === 'POST' && segments.length === 1) {
          const args = await readJson(req)
          if (typeof args.workspaceId !== 'string' || !args.workspaceId) throw httpError(400, 'workspaceId is required')
          payload = await submitTask(ctx, user.id, args.workspaceId, args)
        } else if (req.method === 'GET' && segments.length === 2) payload = await getTask(ctx, user.id, segments[1])
        else if (req.method === 'POST' && segments.length === 3 && segments[2] === 'cancel') payload = cancelTask(segments[1], user.id)
        else throw httpError(404, 'task endpoint not found')
      } else if (segments[0] === 'memory') {
        const user = requireUser(req)
        if (req.method === 'GET' && segments.length === 1) {
          const workspaceId = params.workspace || params.workspaceId
          if (!workspaceId) throw httpError(400, 'workspace query param required')
          payload = await getMemory(ctx, user, workspaceId)
        } else if (req.method === 'DELETE' && segments.length === 1) {
          const workspaceId = params.workspace || params.workspaceId
          if (!workspaceId) throw httpError(400, 'workspace query param required')
          payload = clearMemory(user, workspaceId)
        } else throw httpError(404, 'memory endpoint not found')
      } else throw httpError(404, 'unknown endpoint')
      sendJson(res, 200, payload)
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500
      sendJson(res, status, { error: err && err.message ? err.message : String(err) })
    }
  }
}

// ---------- 控制端点（始终监听） ----------
function buildControlHandler(ctx) {
  return async (req, res) => {
    try {
      applyCors(req, res)
      if (req.method === 'OPTIONS') { sendJson(res, 204, {}); return }
      const { pathname } = parsePath(req.url || '/')
      const rest = pathname.startsWith(CTL_PREFIX) ? pathname.slice(CTL_PREFIX.length) : pathname
      const segments = rest.split('/').filter(Boolean)
      if (segments.length === 0) {
        sendJson(res, 200, { name: 'rocky-gateway', version: PLUGIN_VERSION, enabled: bizEnabled })
        return
      }
      const op = segments[0]
      if (op === 'status') {
        if (req.method !== 'GET') throw httpError(405, 'method not allowed')
        // 未认证只给非敏感摘要；任何令牌都不出现在响应里
        const key = authKey(req)
        const isAdmin = !!key && safeEqual(key, adminToken)
        const summary = {
          enabled: bizEnabled,
          adminAuthed: isAdmin,
          users: users.size,
          workspaces: workspaces.size,
          public: publicRelayStatus(),
          mcp: { enabled: mcp.enabled, tools: mcpTools().map((t) => t.name) },
          tokenFile: stateFile('gateway-config.json'),
          workspaceRoot,
          relayAllow,
        }
        sendJson(res, 200, summary)
        return
      }
      if (op === 'doc') {
        if (req.method !== 'GET') throw httpError(405, 'method not allowed')
        let markdown = ''
        try {
          const dir = dirname(fileURLToPath(import.meta.url))
          markdown = readFileSync(join(dir, 'docs', 'manual.md'), 'utf8')
        } catch (err) {
          throw httpError(500, 'doc unavailable: ' + (err && err.message ? err.message : err))
        }
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8')
        res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent('rocky-gateway-manual.md'))
        res.writeHead(200)
        res.end(markdown)
        return
      }
      // 以下操作需 admin token
      requireAdmin(req)
      if (op === 'toggle') {
        if (req.method !== 'POST') throw httpError(405, 'method not allowed')
        if (bizEnabled) {
          if (bizDisposer) { try { bizDisposer() } catch {} bizDisposer = null }
          bizEnabled = false; persistConfig()
          console.log('[rocky-gateway] business API disabled')
        } else {
          const webServer = ctx.get('webServer')
          if (!webServer) throw httpError(503, 'webServer unavailable')
          bizDisposer = webServer.register({ kind: 'prefix', path: BIZ_PREFIX, handler: buildHandler(ctx) })
          bizEnabled = true; persistConfig()
          console.log('[rocky-gateway] business API enabled: ' + BIZ_PREFIX)
        }
        sendJson(res, 200, { enabled: bizEnabled })
        return
      }
      if (op === 'mcp') {
        if (req.method === 'GET') { sendJson(res, 200, mcpPublicStatus()); return }
        if (req.method !== 'POST') throw httpError(405, 'method not allowed')
        const args = await readJson(req)
        if (args && args.rotate === true) {
          mcp.token = 'mcp-' + randomToken(24)
          // 轮换后旧会话立即失效
          for (const stream of Array.from(mcp.streams)) mcpSseClose(stream)
          mcp.sessions.clear()
        }
        if (args && args.enabled === true) startMcp(ctx)
        else stopMcp()
        persistConfig()
        sendJson(res, 200, mcpPublicStatus())
        return
      }
      if (op === 'public') {
        if (req.method === 'GET') { sendJson(res, 200, publicRelayStatus()); return }
        if (req.method !== 'POST') throw httpError(405, 'method not allowed')
        const args = await readJson(req)
        if (args && args.enabled === true) {
          const port = Number.isInteger(args.port) ? args.port : publicRelay.port
          if (!(port > 0 && port < 65536)) throw httpError(400, 'invalid port')
          startPublicRelay(port)
          await new Promise((r) => setTimeout(r, 120))
        } else {
          stopPublicRelay()
          persistConfig()
        }
        sendJson(res, 200, publicRelayStatus())
        return
      }
      if (op === 'config') {
        if (req.method !== 'GET') throw httpError(405, 'method not allowed')
        sendJson(res, 200, {
          path: stateFile('gateway-config.json'),
          config: {
            adminToken: '***', enabled: bizEnabled,
            publicRelay: { enabled: publicRelay.enabled, port: publicRelay.port },
            mcp: { enabled: mcp.enabled, token: '***' },
            corsOrigins: [...CORS_ORIGINS], workspaceRoot,
          },
          note: '令牌不通过接口返回，请直接读配置文件（权限 0600）',
        })
        return
      }
      if (op === 'security') {
        if (req.method === 'GET') {
          sendJson(res, 200, { corsOrigins: [...CORS_ORIGINS], relayAllow, defaultRelayAllow: DEFAULT_RELAY_ALLOW })
          return
        }
        if (req.method !== 'POST') throw httpError(405, 'method not allowed')
        const args = await readJson(req)
        if (args && args.corsOrigins !== undefined) {
          if (!Array.isArray(args.corsOrigins)) throw httpError(400, 'corsOrigins must be an array')
          const next = new Set()
          for (const o of args.corsOrigins) {
            if (typeof o !== 'string' || !o.trim()) continue
            const v = o.trim()
            if (v === '*') throw httpError(400, 'wildcard CORS origin is not allowed')
            let ok = false
            try { const u = new URL(v); ok = u.protocol === 'http:' || u.protocol === 'https:' } catch {}
            if (!ok) throw httpError(400, 'invalid CORS origin: ' + v)
            next.add(v)
          }
          CORS_ORIGINS.clear()
          for (const v of next) CORS_ORIGINS.add(v)
        }
        if (args && args.relayAllow !== undefined) relayAllow = normalizeRelayAllow(args.relayAllow)
        persistConfig()
        sendJson(res, 200, { ok: true, corsOrigins: [...CORS_ORIGINS], relayAllow })
        return
      }
      if (op === 'setToken') {
        if (req.method !== 'POST') throw httpError(405, 'method not allowed')
        const args = await readJson(req)
        const token = args && typeof args.token === 'string' && args.token.trim() ? args.token.trim() : null
        if (!token) throw httpError(400, 'token required')
        adminToken = token; persistConfig()
        sendJson(res, 200, { ok: true, tokenSet: true })
        return
      }
      throw httpError(404, 'unknown control op')
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500
      sendJson(res, status, { error: err && err.message ? err.message : String(err) })
    }
  }
}

export function apply(ctx) {
  try {
    lastCtx = ctx
    const home = process.env.DSH_HOME || join(process.env.HOME || process.env.USERPROFILE || '.', '.dsh')
    stateDir = join(home, STATE_DIR)
    try { mkdirSync(stateDir, { recursive: true }) } catch {}
    restore()
    restoreChannels()
    // 对外监听不随重启自动恢复：暴露端口必须每次显式开启
    publicRelay.enabled = false
    bindBridgeListener(ctx)
    if (mcp.enabled) {
      try { startMcp(ctx) } catch (err) { console.error('[rocky-gateway] mcp restore failed: ' + (err && err.message ? err.message : err)) }
    }

    const webServer = ctx.get('webServer')
    if (!webServer) {
      writeFileSync(diagFile('gateway-error.txt'), 'apply: webServer unavailable\n', 'utf8')
      console.error('[rocky-gateway] webServer unavailable; control endpoint not registered')
      return
    }
    // 控制端点始终监听（默认开启）
    const ctlDisposer = webServer.register({ kind: 'prefix', path: CTL_PREFIX, handler: buildControlHandler(ctx) })
    console.log('[rocky-gateway] control endpoint ready: ' + CTL_PREFIX)
    writeFileSync(diagFile('gateway-error.txt'), 'apply: control registered OK\n', 'utf8')

    // 业务端点默认关闭；若上次启用过则恢复
    if (bizEnabled) {
      try {
        bizDisposer = webServer.register({ kind: 'prefix', path: BIZ_PREFIX, handler: buildHandler(ctx) })
        console.log('[rocky-gateway] business API restored: ' + BIZ_PREFIX)
      } catch (err) {
        bizEnabled = false; persistConfig()
        console.error('[rocky-gateway] restore enable failed: ' + (err?.message ?? err))
      }
    } else {
      console.log('[rocky-gateway] loaded (business API disabled by default; enable via control endpoint)')
    }

    ctx.effect(() => () => {
      try { ctlDisposer() } catch {}
      if (bizDisposer) { try { bizDisposer() } catch {} }
      // 卸载插件时必须撤掉 MCP 与对外中继，否则热重载后旧路由会继续抢答新代码
      try { stopMcp() } catch {}
      stopPublicRelay()
      pending.clear()
    })
  } catch (err) {
    try {
      writeFileSync(diagFile('gateway-error.txt'),
        'apply THREW: ' + (err?.stack || err?.message || String(err)) + '\n', 'utf8')
    } catch {}
    console.error('[rocky-gateway] apply error:', err)
    throw err
  }
}

export { lastCtx }
