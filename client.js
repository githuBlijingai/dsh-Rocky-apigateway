// DSH API 网关 —— Client 端（磐石网关 · 会话通道管理）
// 左下角图标（sidebar.footer.action）+ 设置页（settings.section）
window.__ModuleLoader__.load({
	id: "rocky-gateway",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");

		const CTL = "/api/dsh/_gw";
		const BIZ = "/api/dsh";
		const h = react.createElement;

		// ---------- 样式（注入一次，用 class 代替内联，方便统一色调与 hover） ----------
		const STYLE_ID = "rocky-gateway-style";
		const CSS = `
.rg {
  --rg-line: rgba(128,128,140,0.22);
  --rg-line-2: rgba(128,128,140,0.42);
  --rg-fill: rgba(128,128,140,0.07);
  --rg-fill-2: rgba(128,128,140,0.13);
  --rg-ink: inherit;
  --rg-muted: rgba(150,152,162,0.95);
  --rg-accent: #5b9cf6;
  --rg-ok: #4fc47a;
  --rg-warn: #d9a62e;
  --rg-danger: #ee7f66;
  color: var(--rg-ink);
  font-size: 13px;
  line-height: 1.55;
}
.rg * { box-sizing: border-box; }
.rg-hero {
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  padding: 14px 16px; margin-bottom: 14px;
  border: 1px solid var(--rg-line); border-radius: 12px;
  background: linear-gradient(135deg, rgba(91,156,246,0.10), rgba(128,128,140,0.04));
}
.rg-hero-main { flex: 1 1 220px; min-width: 200px; }
.rg-hero-title { font-size: 15px; font-weight: 650; letter-spacing: .2px; }
.rg-hero-sub { font-size: 12px; color: var(--rg-muted); margin-top: 2px; }
.rg-hero-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rg-stats { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
.rg-stat {
  flex: 1 1 110px; min-width: 100px;
  padding: 9px 12px; border-radius: 10px;
  border: 1px solid var(--rg-line); background: var(--rg-fill);
}
.rg-stat-k { font-size: 11px; color: var(--rg-muted); letter-spacing: .3px; }
.rg-stat-v { font-size: 15px; font-weight: 650; margin-top: 2px; }
.rg-card {
  border: 1px solid var(--rg-line); border-radius: 12px;
  margin-bottom: 12px; overflow: hidden; background: var(--rg-fill);
}
.rg-card-h {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 11px 14px; border-bottom: 1px solid var(--rg-line);
  background: rgba(128,128,140,0.05);
}
.rg-card-t { font-size: 13px; font-weight: 650; }
.rg-card-hint { font-size: 11.5px; color: var(--rg-muted); flex: 1 1 160px; }
.rg-card-b { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.rg-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.rg-pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 3px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
  border: 1px solid var(--rg-line-2); color: var(--rg-muted);
  background: transparent; white-space: nowrap;
}
.rg-pill .dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.rg-pill.ok { color: var(--rg-ok); border-color: rgba(79,196,122,0.5); background: rgba(79,196,122,0.10); }
.rg-pill.warn { color: var(--rg-warn); border-color: rgba(217,166,46,0.5); background: rgba(217,166,46,0.10); }
.rg-pill.off { color: var(--rg-muted); }
.rg-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 5px 12px; border-radius: 8px; cursor: pointer; font-size: 12.5px;
  border: 1px solid var(--rg-line-2); background: var(--rg-fill-2); color: var(--rg-ink);
  transition: background .15s ease, border-color .15s ease, transform .05s ease;
  font-family: inherit; white-space: nowrap;
}
.rg-btn:hover { background: rgba(128,128,140,0.22); border-color: rgba(128,128,140,0.55); }
.rg-btn:active { transform: translateY(1px); }
.rg-btn:disabled { opacity: .5; cursor: not-allowed; }
.rg-btn.primary { color: #fff; background: #3f7fd6; border-color: #3f7fd6; }
.rg-btn.primary:hover { background: #4b8be3; border-color: #4b8be3; }
.rg-btn.ok { color: #fff; background: #2f9a5c; border-color: #2f9a5c; }
.rg-btn.ok:hover { background: #35a865; border-color: #35a865; }
.rg-btn.warn { color: #3a2a05; background: #d9a62e; border-color: #d9a62e; }
.rg-btn.warn:hover { background: #e5b23d; border-color: #e5b23d; }
.rg-btn.danger { color: #fff; background: #c9563f; border-color: #c9563f; }
.rg-btn.danger:hover { background: #d76148; border-color: #d76148; }
.rg-btn.ghost { background: transparent; }
.rg-btn.sm { padding: 3px 9px; font-size: 11.5px; border-radius: 7px; }
.rg-input, .rg-textarea, .rg-select {
  width: 100%; padding: 7px 10px; border-radius: 8px; font-size: 12.5px;
  border: 1px solid var(--rg-line-2); background: rgba(128,128,140,0.10);
  color: var(--rg-ink); font-family: inherit; outline: none;
  transition: border-color .15s ease, background .15s ease;
}
.rg-input:focus, .rg-textarea:focus, .rg-select:focus {
  border-color: var(--rg-accent); background: rgba(91,156,246,0.08);
}
.rg-textarea { resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.6; }
.rg-select { width: auto; min-width: 140px; cursor: pointer; }
.rg-label { font-size: 11.5px; color: var(--rg-muted); margin-bottom: -4px; }
.rg-note { font-size: 11.5px; color: var(--rg-muted); }
.rg-note.warn { color: var(--rg-warn); }
.rg-note.bad { color: var(--rg-danger); }
.rg-pre {
  margin: 0; padding: 10px 12px; border-radius: 9px;
  border: 1px solid var(--rg-line); background: rgba(0,0,0,0.16);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px; line-height: 1.65; white-space: pre-wrap; word-break: break-all;
  max-height: 300px; overflow: auto;
}
.rg-pre.accent { border-color: rgba(91,156,246,0.35); background: rgba(91,156,246,0.07); }
.rg-pre.warn { border-color: rgba(217,166,46,0.4); background: rgba(217,166,46,0.07); }
.rg-code-inline {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px;
  color: var(--rg-accent); word-break: break-all;
}
.rg-list { display: flex; flex-direction: column; gap: 9px; }
.rg-ch {
  border: 1px solid var(--rg-line); border-radius: 10px; padding: 11px 13px;
  background: rgba(128,128,140,0.05); display: flex; flex-direction: column; gap: 7px;
}
.rg-ch-h { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.rg-ch-name { font-size: 13px; font-weight: 650; }
.rg-ch-meta { font-size: 11.5px; color: var(--rg-muted); }
.rg-empty {
  padding: 18px 14px; text-align: center; border: 1px dashed var(--rg-line-2);
  border-radius: 10px; color: var(--rg-muted); font-size: 12.5px;
}
.rg-applied {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 10px; border-radius: 999px; font-size: 11.5px;
  background: rgba(79,196,122,0.12); border: 1px solid rgba(79,196,122,0.45); color: var(--rg-ok);
}
.rg-divider { border: none; border-top: 1px solid var(--rg-line); margin: 4px 0; }
.rg-icon-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 30px; height: 30px; border-radius: 8px; cursor: pointer;
  border: 1px solid var(--rg-line-2); background: transparent; color: var(--rg-muted);
  transition: all .15s ease;
}
.rg-icon-btn:hover { background: var(--rg-fill-2); color: var(--rg-ink); }
.rg-icon-btn.on { color: var(--rg-ok); border-color: rgba(79,196,122,0.55); background: rgba(79,196,122,0.12); box-shadow: 0 0 0 3px rgba(79,196,122,0.08); }
`;
		function ensureStyles() {
			try {
				if (typeof document === "undefined") return;
				if (document.getElementById(STYLE_ID)) return;
				const tag = document.createElement("style");
				tag.id = STYLE_ID;
				tag.textContent = CSS;
				(document.head || document.documentElement).appendChild(tag);
			} catch (e) {}
		}
		ensureStyles();

		// ---------- 共享组件 ----------
		function Btn(props) {
			const kind = props.kind || "";
			const cls = "rg-btn" + (kind ? " " + kind : "") + (props.sm ? " sm" : "");
			return h("button", { type: "button", className: cls, onClick: props.onClick, disabled: props.disabled, title: props.title }, props.children);
		}
		function Card(props) {
			return h("section", { className: "rg-card" }, [
				h("div", { className: "rg-card-h", key: "h" }, [
					h("span", { className: "rg-card-t", key: "t" }, props.title),
					props.hint ? h("span", { className: "rg-card-hint", key: "i" }, props.hint) : null,
					props.actions ? h("div", { className: "rg-row", key: "a" }, props.actions) : null,
				]),
				h("div", { className: "rg-card-b", key: "b" }, props.children),
			]);
		}
		function Pill(props) {
			const cls = "rg-pill " + (props.tone || "off");
			return h("span", { className: cls }, [h("span", { className: "dot", key: "d" }), h("span", { key: "t" }, props.children)]);
		}
		function Field(props) {
			return h("div", { className: "rg-row" }, [
				props.label ? h("div", { className: "rg-label", key: "l", style: { flexBasis: "100%" } }, props.label) : null,
				props.children,
			]);
		}
		function Pre(props) {
			return h("pre", { className: "rg-pre" + (props.tone ? " " + props.tone : "") }, props.text);
		}

		// 管理 token 不再由 status 下发，放浏览器本地；首次从配置文件里抄一次
		let cachedToken = null;
		try { cachedToken = window.localStorage.getItem("rocky-gateway-admin-token") || null; } catch (e) {}
		function setCachedToken(t) {
			cachedToken = t || null;
			try {
				if (t) window.localStorage.setItem("rocky-gateway-admin-token", t);
				else window.localStorage.removeItem("rocky-gateway-admin-token");
			} catch (e) {}
		}

		async function call(path, method, body, token) {
			const headers = { "Content-Type": "application/json" };
			const tk = token || cachedToken;
			if (tk) headers["x-api-key"] = tk;
			const res = await fetch(path, {
				method: method || "GET",
				headers,
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			const data = await res.json().catch(() => ({}));
			if (res.status === 401) throw new Error("需要管理 Token：见配置文件 gateway-config.json（权限 0600）");
			if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
			return data;
		}

		const ctl = (path, method, body) => call(CTL + path, method, body);
		const biz = (path, method, body) => call(BIZ + path, method, body);

		function useGatewayStatus() {
			const [status, setStatus] = react.useState(null);
			const refresh = react.useCallback(() => {
				ctl("/status").then((s) => setStatus(s)).catch((e) => console.error("[rocky-gateway] status:", e.message));
			}, []);
			react.useEffect(() => {
				refresh();
				const iv = setInterval(refresh, 5000);
				return () => clearInterval(iv);
			}, [refresh]);
			return [status, refresh];
		}

		const copyText = (text) => {
			try { navigator.clipboard.writeText(text); return true; } catch (e) { return false; }
		};

		// ---- 左下角图标 ----
		function GatewayIcon() {
			const [status, refresh] = useGatewayStatus();
			const enabled = !!(status && status.enabled);
			const onClick = async () => {
				try {
					await ctl("/toggle", "POST", {});
					refresh();
				} catch (e) {
					console.error("[rocky-gateway] toggle:", e.message);
				}
			};
			return h("button", {
				type: "button",
				onClick,
				title: enabled ? "磐石网关已启用 - 点击停用" : "磐石网关已停用 - 点击启用",
				className: "rg-icon-btn" + (enabled ? " on" : ""),
			}, enabled ? "\u25c6" : "\u25c7");
		}

		// ---- 通道管理 ----
		function ChannelManager({ relayBase, tokenFile: tokenFileProp, mcpToken: mcpTokenProp }) {
			const [channels, setChannels] = react.useState([]);
			const [targets, setTargets] = react.useState({ bots: [], groups: [] });
			const [error, setError] = react.useState(null);
			const [formType, setFormType] = react.useState("bot");
			const [formTarget, setFormTarget] = react.useState("");
			const [formName, setFormName] = react.useState("");
			const [copied, setCopied] = react.useState("");
			const [help, setHelp] = react.useState(false);

			const load = react.useCallback(() => {
				biz("/channels").then(setChannels).catch((e) => setError(e.message));
			}, []);
			react.useEffect(() => {
				load();
				biz("/targets").then(setTargets).catch((e) => setError(e.message));
			}, [load]);

			const options = formType === "bot" ? targets.bots : targets.groups;

			const create = async () => {
				setError(null);
				if (!formTarget) { setError("先选一个目标"); return; }
				try {
					await biz("/channels", "POST", { type: formType, target: formTarget, name: formName });
					setFormName("");
					load();
				} catch (e) { setError(e.message); }
			};
			const rotate = async (id) => {
				try { await biz("/channels/" + id + "/rotate", "POST", {}); load(); } catch (e) { setError(e.message); }
			};
			const del = async (id) => {
				try { await biz("/channels/" + id, "DELETE"); load(); } catch (e) { setError(e.message); }
			};
			const copy = (text, tag) => {
				if (copyText(text)) { setCopied(tag); setTimeout(() => setCopied(""), 1500); }
				else setError("复制失败，请手动选择文本");
			};

			const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:37901";
			const apiBase = relayBase || (origin + "/api/dsh");
			const endpointOf = (c) => apiBase + "/ch/" + c.id + "/messages";

			const tokenFile = tokenFileProp || "$DSH_HOME/.dsh-api/gateway-config.json";
			const mcpToken = mcpTokenProp || "mcp-…";
			const helpSections = [
				{
					title: "四类凭证，各管一段",
					rows: [
						"管理 Token（dsh-admin-…）",
						"  只管网关本身：启停服务、用户/工作区、建删通道、换通道或 MCP Token、",
						"  改白名单、开关对外监听、下载手册。接口不再下发，从 " + tokenFile + " 读取（0600）。",
						"  它不对应任何会话，不能用它跟 Chief 聊天。",
						"",
						"用户 apiKey（dsh-…）",
						"  业务身份：提交/查询/取消自己的任务、读写记忆、列模型、看 Bot 与通道列表。",
						"  列表里的通道 token 是遮蔽的（tokenMasked），不能建删通道。",
						"",
						"通道 Token（chk-…）",
						"  只属于一条通道：收发该通道消息、读该通道历史；换 Token 立即作废旧值。",
						"",
						"MCP Token（mcp-…）",
						"  给其他 agent 用，等同管理员权限；泄露就点上面的「换 Token」。",
					],
				},
				{
					title: "通道：收发与历史",
					rows: [
						"# 发一条消息（Bot 通道注入真实对话，群聊通道作为用户发言）",
						"curl -X POST '" + origin + "/api/dsh/ch/<通道id>/messages' \\",
						"  -H 'x-api-key: <通道token>' -H 'Content-Type: application/json' \\",
						"  -d '{\"text\":\"你好\"}'",
						"",
						"# 读取新消息，since 为毫秒时间戳",
						"curl -G '" + origin + "/api/dsh/ch/<通道id>/messages' \\",
						"  -H 'x-api-key: <通道token>' --data-urlencode 'since=0'",
						"",
						"# 读取完整历史，limit 默认 100，最大 500",
						"curl -G '" + origin + "/api/dsh/ch/<通道id>/history' \\",
						"  -H 'x-api-key: <通道token>' --data-urlencode 'limit=50'",
						"",
						"群聊回复按发送人记录在 who 字段；停用业务端点后所有通道一起失效。",
					],
				},
				{
					title: "MCP：给其他 agent 的统一入口",
					rows: [
						"地址：http://<本机或对外地址>/api/dsh/mcp   鉴权：请求头 x-api-key: " + mcpToken,
						"凭证只能走请求头，URL 里带 token 会被拒（401）。",
						"",
						"传输（同一个地址都支持）：",
						"  · POST 普通 JSON —— 客户端配置 type: \"http\"",
						"  · POST + Accept: text/event-stream —— 流式回包",
						"  · GET + Accept: text/event-stream —— 旧版 HTTP+SSE，先收 endpoint 事件",
						"",
						"客户端配置：",
						'{"mcpServers":{"rocky-gateway":{"type":"http","url":"' + origin + '/api/dsh/mcp","headers":{"x-api-key":"' + mcpToken + '"}}}}',
						"",
						"12 个工具：list_chats、list_channels、channel_info、send_message、read_messages、",
						"read_history、create_channel、create_bot、create_group、notify_bot、bot_replies、history_by_session。",
						"轮换 MCP Token 会关闭所有 SSE 流并让旧 sessionId 立即失效。",
					],
				},
				{
					title: "对外监听",
					rows: [
						"默认关闭，重启后不会自动恢复，需要每次手动开启。",
						"只转发「安全与白名单」里列出的路径，其余一律 403；/_gw 管理接口永远不对外。",
						"地址会自动切换：开了对外监听后，通道 URL 与 MCP 地址都会显示为对外地址。",
						"明文 HTTP 会带着 token 走网络，跨网段务必在前面加 TLS 反代（nginx / Caddy / 隧道）。",
					],
				},
				{
					title: "限制与常见错误",
					rows: [
						"· 请求体上限 1 MiB，超了返回 413",
						"· 工作区路径必须落在 workspaceRoot 内，越界返回 400",
						"· CORS 只回显同源或白名单里的 Origin",
						"· 401 → 管理 Token 没填或不对，去 " + tokenFile + " 取",
						"· 改了插件源码不生效 → 运行的是安装副本，要重装 + 同步 dist/rocky-gateway + 重启",
						"· 日志出现 duplicate route → 旧实例路由没卸载，关闭再开启插件，仍不行就重启",
					],
				},
			];

			const cards = channels.map((c) => h("div", { key: c.id, className: "rg-ch" }, [
				h("div", { className: "rg-ch-h", key: "h" }, [
					h("span", { className: "rg-ch-name", key: "n" }, c.name),
					h("span", { className: "rg-ch-meta", key: "m" }, (c.type === "group" ? "群聊" : "Bot") + " · " + c.targetName),
				]),
				h("div", { key: "u" }, h("span", { className: "rg-code-inline" }, endpointOf(c))),
				h("div", { key: "t" }, h("span", { className: "rg-note" }, "Token："), h("span", { className: "rg-code-inline" }, c.token || "（仅管理员可见）")),
				h("div", { className: "rg-row", key: "a" }, [
					h(Btn, { key: "c", sm: true, onClick: () => copy(endpointOf(c) + "\n" + c.token, c.id + "u") }, copied === c.id + "u" ? "已复制" : "复制 URL"),
					h(Btn, { key: "t", sm: true, onClick: () => copy(c.token, c.id + "t") }, copied === c.id + "t" ? "已复制" : "复制 Token"),
					h(Btn, { key: "r", sm: true, kind: "warn", onClick: () => rotate(c.id) }, "换 Token"),
					h(Btn, { key: "d", sm: true, kind: "danger", onClick: () => del(c.id) }, "删除"),
				]),
			]));

			return h(Card, {
				title: "会话通道",
				hint: relayBase ? "地址已切换为对外地址" : "每条通道一套 URL + Token",
				actions: [h(Btn, { key: "h", sm: true, kind: "ghost", onClick: () => setHelp(!help) }, help ? "收起说明" : "使用说明")],
			}, [
				relayBase ? h("div", { className: "rg-applied", key: "rb" }, "对外地址：" + relayBase) : null,
				h("div", { className: "rg-row", key: "form" }, [
					h("select", {
						key: "ty", className: "rg-select", value: formType,
						onChange: (e) => { setFormType(e.target.value); setFormTarget(""); },
					}, [
						h("option", { key: "b", value: "bot" }, "Bot"),
						h("option", { key: "g", value: "group" }, "群聊"),
					]),
					h("select", {
						key: "ta", className: "rg-select", value: formTarget,
						onChange: (e) => setFormTarget(e.target.value),
					}, [
						h("option", { key: "", value: "" }, "选择目标…"),
						...options.map((it) => h("option", { key: it.id, value: it.name }, it.name)),
					]),
					h("input", {
						key: "n", className: "rg-input", value: formName, placeholder: "通道名称（可选）",
						onChange: (e) => setFormName(e.target.value), style: { width: "170px" },
					}),
					h(Btn, { key: "c", kind: "ok", onClick: create }, "+ 新建通道"),
				]),
				error ? h("div", { className: "rg-note bad", key: "err" }, error) : null,
				channels.length === 0
					? h("div", { className: "rg-empty", key: "empty" }, "还没有通道。选一个 Bot 或群聊，点「新建通道」。")
					: h("div", { className: "rg-list", key: "list" }, cards),
				help ? h("div", { key: "help", className: "rg-list" }, helpSections.map((sec, i) => h("div", { key: "hs" + i, className: "rg-ch" }, [
					h("div", { className: "rg-ch-name", key: "t", style: { fontSize: "12.5px" } }, sec.title),
					h(Pre, { key: "b", text: sec.rows.join("\n") }),
				]))) : null,
			]);
		}

		// ---- 设置页 ----
		function GatewaySettings() {
			const [status, refresh] = useGatewayStatus();
			const [token, setToken] = react.useState("");
			const [saved, setSaved] = react.useState(false);
			const [error, setError] = react.useState(null);
			const [configView, setConfigView] = react.useState(null);
			const [docState, setDocState] = react.useState("");
			const [pub, setPub] = react.useState(null);
			const [pubPort, setPubPort] = react.useState(8787);
			const [mcpInfo, setMcpInfo] = react.useState(null);
			const [mcpCopied, setMcpCopied] = react.useState("");
			const [sec, setSec] = react.useState(null);
			const [corsText, setCorsText] = react.useState("");
			const [allowText, setAllowText] = react.useState("");
			const [newTokenView, setNewTokenView] = react.useState("");
			const [secSaved, setSecSaved] = react.useState(false);

			react.useEffect(() => {
				if (cachedToken) setToken(cachedToken);
			}, []);

			const loadPub = react.useCallback(() => {
				ctl("/public").then((p) => {
					setPub(p);
					if (p && p.port) setPubPort(p.port);
				}).catch(() => {});
			}, []);
			react.useEffect(() => { loadPub() }, [loadPub]);
			react.useEffect(() => {
				if (status && status.public) {
					setPub((prev) => prev || status.public);
					if (status.public.port) setPubPort((prev) => prev || status.public.port);
				}
			}, [status && status.public]);

			const loadSecurity = react.useCallback(() => {
				ctl("/security").then((s) => {
					setSec(s);
					setCorsText((s.corsOrigins || []).join("\n"));
					setAllowText((s.relayAllow || []).join("\n"));
				}).catch(() => {});
			}, []);
			react.useEffect(() => { loadSecurity() }, [loadSecurity]);

			const loadMcp = react.useCallback(() => {
				ctl("/mcp").then(setMcpInfo).catch(() => {});
			}, []);
			react.useEffect(() => { loadMcp() }, [loadMcp]);
			react.useEffect(() => {
				if (status && status.mcp) setMcpInfo((prev) => prev || { enabled: status.mcp.enabled, tools: status.mcp.tools, url: "", token: "" });
			}, [status && status.mcp]);

			const toggleMcp = async () => {
				setError(null);
				try {
					const r = await ctl("/mcp", "POST", { enabled: !(mcpInfo && mcpInfo.enabled) });
					setMcpInfo(r);
				} catch (e) { setError("MCP: " + e.message); }
			};
			const rotateMcp = async () => {
				try {
					const r = await ctl("/mcp", "POST", { enabled: !!(mcpInfo && mcpInfo.enabled), rotate: true });
					setMcpInfo(r);
				} catch (e) { setError("MCP: " + e.message); }
			};
			const copyMcp = (text, tag) => {
				if (copyText(text)) { setMcpCopied(tag); setTimeout(() => setMcpCopied(""), 1500); }
			};

			const togglePub = async () => {
				setError(null);
				try {
					const p = await ctl("/public", "POST", { enabled: !(pub && pub.enabled), port: Number(pubPort) || 8787 });
					setPub(p);
				} catch (e) { setError("对外监听: " + e.message); }
			};

			const enabled = !!(status && status.enabled);

			const splitLines = (text) => text.split("\n").map((x) => x.trim()).filter(Boolean);
			const saveSecurity = async () => {
				setError(null);
				try {
					const r = await ctl("/security", "POST", {
						corsOrigins: splitLines(corsText),
						relayAllow: splitLines(allowText),
					});
					setSec(r);
					setCorsText((r.corsOrigins || []).join("\n"));
					setAllowText((r.relayAllow || []).join("\n"));
					setSecSaved(true); setTimeout(() => setSecSaved(false), 2000);
					refresh();
				} catch (e) { setError("白名单: " + e.message); }
			};
			const resetAllow = async () => {
				setError(null);
				try {
					const r = await ctl("/security", "POST", { relayAllow: (sec && sec.defaultRelayAllow) || [] });
					setAllowText((r.relayAllow || []).join("\n"));
					setSec(r);
				} catch (e) { setError("白名单: " + e.message); }
			};
			const generateToken = async () => {
				setError(null);
				try {
					const bytes = new Uint8Array(24);
					window.crypto.getRandomValues(bytes);
					let bin = "";
					for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
					const fresh = "dsh-admin-" + window.btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
					await ctl("/setToken", "POST", { token: fresh });
					setCachedToken(fresh);
					setToken(fresh);
					setNewTokenView(fresh);
					refresh();
				} catch (e) { setError("换 Token: " + e.message); }
			};
			const saveToken = async () => {
				setError(null);
				setCachedToken(token.trim());
				setSaved(true); refresh();
				setTimeout(() => setSaved(false), 2000);
			};
			const rotateToken = async () => {
				setError(null);
				try {
					await ctl("/setToken", "POST", { token: token.trim() });
					setCachedToken(token.trim());
					refresh();
				} catch (e) { setError(e.message); }
			};
			const openConfig = async () => {
				if (configView) { setConfigView(null); return; }
				try {
					const r = await ctl("/config");
					setConfigView(r);
				} catch (e) { setError(e.message); }
			};
			const downloadDoc = async () => {
				setError(null);
				try {
					setDocState("下载中…");
					const res = await fetch(CTL + "/doc", { headers: cachedToken ? { "x-api-key": cachedToken } : {} });
					if (!res.ok) throw new Error("HTTP " + res.status);
					const blob = await res.blob();
					const url = URL.createObjectURL(blob);
					const a = document.createElement("a");
					a.href = url;
					a.download = "rocky-gateway-manual.md";
					document.body.appendChild(a);
					a.click();
					document.body.removeChild(a);
					URL.revokeObjectURL(url);
					setDocState("已下载");
					setTimeout(() => setDocState(""), 2000);
				} catch (e) { setDocState(""); setError("下载失败: " + e.message); }
			};
			const toggle = async () => {
				setError(null);
				try {
					await ctl("/toggle", "POST", {});
					refresh();
				} catch (e) { setError(e.message); }
			};

			const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:37901";
			const publicBase = pub && pub.enabled && pub.addresses && pub.addresses.length
				? pub.addresses[0].replace(/\/api\/dsh$/, "")
				: null;
			const mcpUrl = publicBase ? publicBase + "/api/dsh/mcp" : ((mcpInfo && mcpInfo.url) || origin + "/api/dsh/mcp");

			return h("div", { className: "rg" }, [
				// 头部
				h("div", { className: "rg-hero", key: "hero" }, [
					h("div", { className: "rg-hero-main", key: "m" }, [
						h("div", { className: "rg-hero-title", key: "t" }, "磐石网关"),
						h("div", { className: "rg-hero-sub", key: "s" }, "Rocky Gateway · 会话通道 / 开放接口 / MCP"),
					]),
					h("div", { className: "rg-hero-actions", key: "a" }, [
						h(Pill, { key: "p", tone: enabled ? "ok" : "off" }, enabled ? "服务已启用" : "服务已停用"),
						h(Btn, { key: "b", kind: enabled ? "danger" : "ok", onClick: toggle }, enabled ? "停用服务" : "启用服务"),
					]),
				]),
				error ? h("div", { className: "rg-note bad", key: "err", style: { marginBottom: "10px" } }, error) : null,

				// 概览
				h("div", { className: "rg-stats", key: "stats" }, [
					h("div", { className: "rg-stat", key: "u" }, [h("div", { className: "rg-stat-k", key: "k" }, "用户"), h("div", { className: "rg-stat-v", key: "v" }, String(status ? status.users : "-"))]),
					h("div", { className: "rg-stat", key: "w" }, [h("div", { className: "rg-stat-k", key: "k" }, "工作区"), h("div", { className: "rg-stat-v", key: "v" }, String(status ? status.workspaces : "-"))]),
					h("div", { className: "rg-stat", key: "r" }, [h("div", { className: "rg-stat-k", key: "k" }, "对外监听"), h("div", { className: "rg-stat-v", key: "v" }, pub && pub.enabled ? "0.0.0.0:" + pub.port : "仅本机")]),
					h("div", { className: "rg-stat", key: "m" }, [h("div", { className: "rg-stat-k", key: "k" }, "MCP"), h("div", { className: "rg-stat-v", key: "v" }, mcpInfo && mcpInfo.enabled ? (mcpInfo.tools ? mcpInfo.tools.length : 0) + " 个工具" : "未开启")]),
				]),

				// 管理 token
				h(Card, { key: "token", title: "管理 Token", hint: "网关本身的管理凭证，不对应任何会话" }, [
					h("div", { className: "rg-row", key: "row" }, [
						h("input", {
							key: "i", type: "password", value: token, className: "rg-input",
							onChange: (e) => setToken(e.target.value), placeholder: "dsh-admin-…",
							style: { flex: "1 1 240px" },
						}),
						h(Btn, { key: "s", kind: "primary", onClick: saveToken }, saved ? "已保存" : "保存到浏览器"),
						h(Btn, { key: "r", onClick: rotateToken }, "设为服务端 Token"),
						h(Btn, { key: "g", kind: "warn", onClick: generateToken }, "生成并启用新 Token"),
					]),
					status && status.tokenFile ? h("div", { className: "rg-note", key: "f" }, "Token 文件：" + status.tokenFile + "（权限 0600，接口不再下发）") : null,
					status && status.adminAuthed === false ? h("div", { className: "rg-note warn", key: "w" }, "当前未认证：通道、白名单、MCP 等操作需要上面的管理 Token") : null,
					newTokenView ? h(Pre, { key: "nv", tone: "warn", text: "新 Token（已保存到浏览器，请另存；不会再显示）\n\n" + newTokenView }) : null,
				]),

				// 白名单
				h(Card, { key: "sec", title: "安全与白名单", hint: "改完立即生效并写入配置文件" }, [
					h("div", { className: "rg-label", key: "l1" }, "CORS 白名单 · 每行一个 Origin，留空 = 只允许同源"),
					h("textarea", {
						key: "cors", className: "rg-textarea", rows: 3, value: corsText,
						onChange: (e) => setCorsText(e.target.value),
						placeholder: "https://ops.example.com",
					}),
					h("div", { className: "rg-label", key: "l2" }, "对外监听放行路径 · 每行一个，必须以 /api/dsh/ 开头，/_gw 永远不放行"),
					h("textarea", {
						key: "allow", className: "rg-textarea", rows: 5, value: allowText,
						onChange: (e) => setAllowText(e.target.value),
						placeholder: "/api/dsh/ch/",
					}),
					h("div", { className: "rg-row", key: "btns" }, [
						h(Btn, { key: "s", kind: "primary", onClick: saveSecurity }, secSaved ? "已保存" : "保存白名单"),
						h(Btn, { key: "d", onClick: resetAllow }, "恢复默认放行"),
					]),
				]),

				// 对外监听
				h(Card, { key: "pub", title: "对外监听", hint: "中继到本机 DSH，默认关闭，重启不自动恢复" }, [
					h("div", { className: "rg-row", key: "row" }, [
						h("span", { className: "rg-label", key: "l", style: { margin: 0 } }, "端口"),
						h("input", {
							key: "p", type: "number", min: 1, max: 65535, value: pubPort, className: "rg-input",
							onChange: (e) => setPubPort(e.target.value), style: { width: "96px" },
						}),
						h(Btn, { key: "t", kind: pub && pub.enabled ? "danger" : "ok", onClick: togglePub }, pub && pub.enabled ? "关闭对外" : "开启对外"),
						h(Pill, { key: "s", tone: pub && pub.enabled ? "ok" : "off" }, pub && pub.enabled ? "0.0.0.0:" + pub.port + " 已监听" : "仅本机"),
					]),
					pub && pub.enabled ? h(Pre, {
						key: "info", tone: "warn",
						text: [
							"外部机器可用地址：",
							...(pub.addresses && pub.addresses.length ? pub.addresses.map((a) => "  " + a) : ["  （未检测到非回环网卡地址）"]),
							"",
							"只转发白名单路径，其余 403；/_gw 管理接口永不对外。",
							"命中次数：" + (pub.hits || 0),
							"⚠ 明文 HTTP 传 token，跨网段请加 TLS 反代与 IP 白名单。",
						].join("\n"),
					}) : null,
				]),

				// MCP
				h(Card, { key: "mcp", title: "MCP 服务", hint: "给其他 agent 连的统一入口（JSON-RPC / SSE）" }, [
					h("div", { className: "rg-row", key: "row" }, [
						h(Btn, { key: "t", kind: mcpInfo && mcpInfo.enabled ? "danger" : "ok", onClick: toggleMcp }, mcpInfo && mcpInfo.enabled ? "关闭 MCP" : "开启 MCP"),
						mcpInfo && mcpInfo.enabled ? h(Btn, { key: "r", kind: "warn", onClick: rotateMcp }, "换 Token") : null,
						h(Pill, { key: "s", tone: mcpInfo && mcpInfo.enabled ? "ok" : "off" }, mcpInfo && mcpInfo.enabled ? "已开启（" + (mcpInfo.tools ? mcpInfo.tools.length : 0) + " 个工具）" : "未开启"),
					]),
					mcpInfo && mcpInfo.enabled ? h("div", { className: "rg-row", key: "addr" }, [
						h("span", { className: "rg-code-inline", key: "u", style: { flex: "1 1 260px" } }, mcpUrl),
						h(Btn, { key: "c", sm: true, onClick: () => copyMcp(mcpUrl, "url") }, mcpCopied === "url" ? "已复制" : "复制地址"),
						mcpInfo.token ? h(Btn, { key: "t", sm: true, onClick: () => copyMcp(mcpInfo.token, "tok") }, mcpCopied === "tok" ? "已复制" : "复制 Token") : null,
					]) : null,
					mcpInfo && mcpInfo.enabled ? h(Pre, {
						key: "info", tone: "accent",
						text: [
							"Token：" + (mcpInfo.token || "（未认证，见管理 Token）"),
							"鉴权：请求头 x-api-key 或 Authorization: Bearer <token>",
							"",
							"工具：" + (mcpInfo.tools || []).join(", "),
							"",
							"客户端配置：",
							'{"type":"http","url":"' + mcpUrl + '","headers":{"x-api-key":"<token>"}}',
							"",
							"流式回包：请求头加 Accept: text/event-stream；旧版客户端可用 type: \"sse\"。",
						].join("\n"),
					}) : null,
				]),

				// 工具
				h(Card, { key: "tools", title: "配置与文档", hint: "脱敏展示，令牌不通过接口返回" }, [
					h("div", { className: "rg-row", key: "row" }, [
						h(Btn, { key: "c", kind: "warn", onClick: openConfig }, configView ? "收起配置文件" : "打开配置文件"),
						h(Btn, { key: "d", kind: "primary", onClick: downloadDoc }, docState || "下载使用说明"),
					]),
					configView ? h(Pre, { key: "cfg", text: "路径：" + configView.path + "\n\n" + JSON.stringify(configView.config, null, 2) }) : null,
					h("div", { className: "rg-note", key: "ep" },
						"控制端点 " + origin + "/api/dsh/_gw · 业务端点 " + origin + "/api/dsh"),
				]),

				h("hr", { className: "rg-divider", key: "hr" }),
				h(ChannelManager, {
					key: "channels",
					relayBase: publicBase,
					tokenFile: status && status.tokenFile,
					mcpToken: mcpInfo && mcpInfo.token,
				}),
			]);
		}

		function apply(ctx) {
			const slots = ctx.get("slots");
			if (slots === undefined) return;
			slots.inject("sidebar.footer.action", () => slots.register(
				{ name: "sidebar.footer.action", id: "rocky-gateway", order: 20, label: "磐石" },
				(props) => h(GatewayIcon, { wide: props.wide })
			));
			slots.inject("settings.section", () => slots.register(
				{ name: "settings.section", id: "rocky-gateway", order: 50, label: "磐石网关" },
				(props) => h(GatewaySettings, { close: props.close })
			));
		}

		exports.apply = apply;
		return module.exports;
	}
});
