// DSH API 网关 —— Client 端（fork：通道管理 + 使用说明）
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

		const S = {
			muted: { color: "rgba(150,150,160,0.9)", fontSize: "12px" },
			mono: { fontFamily: "monospace", fontSize: "12px" },
			btn: (color) => ({
				padding: "4px 10px",
				borderRadius: "6px",
				border: "1px solid " + color,
				background: "transparent",
				color: color,
				cursor: "pointer",
				fontSize: "12px",
				marginRight: "6px",
			}),
			card: {
				border: "1px solid rgba(128,128,128,0.25)",
				borderRadius: "8px",
				padding: "10px 12px",
				marginBottom: "8px",
				background: "rgba(128,128,128,0.05)",
			},
			input: {
				width: "100%",
				boxSizing: "border-box",
				padding: "5px 8px",
				borderRadius: "6px",
				border: "1px solid rgba(128,128,128,0.4)",
				background: "rgba(128,128,128,0.08)",
				color: "inherit",
				fontSize: "13px",
				fontFamily: "monospace",
			},
		};

		// ---- 左下角图标 ----
		function GatewayIcon(props) {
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
			const title = enabled ? "磐石网关已启用 - 点击停用" : "磐石网关已停用 - 点击启用";
			return react.createElement("button", {
				onClick, title,
				style: {
					display: "flex", alignItems: "center", justifyContent: "center",
					width: "28px", height: "28px", borderRadius: "6px",
					border: "1px solid " + (enabled ? "rgba(80,200,120,0.6)" : "rgba(128,128,128,0.35)"),
					background: enabled ? "rgba(80,200,120,0.15)" : "transparent",
					color: enabled ? "#4fc47a" : "rgba(160,160,160,0.8)",
					cursor: "pointer", fontSize: "14px", lineHeight: "1",
				},
			}, enabled ? "\u2714" : "\u2716");
		}

		// ---- 通道管理 ----
		function ChannelManager({ relayBase }) {
			const [channels, setChannels] = react.useState([]);
			const [targets, setTargets] = react.useState({ bots: [], groups: [] });
			const [error, setError] = react.useState(null);
			const [formType, setFormType] = react.useState("bot");
			const [formTarget, setFormTarget] = react.useState("");
			const [formName, setFormName] = react.useState("");
			const [copied, setCopied] = react.useState("");
			const [help, setHelp] = react.useState(false);

			const ensureToken = react.useCallback(async () => {}, []);
			const load = react.useCallback(() => {
				ensureToken()
					.then(() => biz("/channels"))
					.then(setChannels)
					.catch((e) => setError(e.message));
			}, [ensureToken]);
			react.useEffect(() => {
				load();
				ensureToken()
					.then(() => biz("/targets"))
					.then(setTargets)
					.catch((e) => setError(e.message));
			}, [load, ensureToken]);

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
				try {
					navigator.clipboard.writeText(text);
					setCopied(tag);
					setTimeout(() => setCopied(""), 1500);
				} catch (e) { setError("复制失败，请手动选择文本"); }
			};

			const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:37901";
			const apiBase = relayBase || (origin + "/api/dsh")
			const endpointOf = (c) => apiBase + "/ch/" + c.id + "/messages"

			const row = (children, mb) => react.createElement("div", { style: { marginBottom: (mb || 10) + "px" } }, children);
			const label = (t) => react.createElement("div", { style: Object.assign({ marginBottom: "4px" }, S.muted) }, t);

			const select = (value, onChange, items, placeholder) => react.createElement("select", {
				value,
				onChange: (e) => onChange(e.target.value),
				style: Object.assign({}, S.input, { padding: "6px 8px" }),
			}, [
				react.createElement("option", { key: "", value: "" }, placeholder || "请选择…"),
				...items.map((it) => react.createElement("option", { key: it.id, value: it.name }, it.name + (it.kind === "group" ? "（群聊）" : ""))),
			]);

			const channelCards = channels.map((c) => react.createElement("div", { key: c.id, style: S.card }, [
				react.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline" } }, [
					react.createElement("div", { style: { fontSize: "13px", fontWeight: 600 } }, c.name),
					react.createElement("div", { style: S.muted }, (c.type === "group" ? "群聊" : "Bot") + " → " + c.targetName),
				]),
				row(react.createElement("div", { style: Object.assign({}, S.mono, { wordBreak: "break-all", color: "rgba(120,170,240,0.95)" }) }, endpointOf(c))),
				row(react.createElement("div", { style: Object.assign({}, S.mono, { wordBreak: "break-all" }) }, "Token: " + c.token)),
				react.createElement("div", null, [
					react.createElement("button", { key: "c", style: S.btn("#6ca4f0"), onClick: () => copy(endpointOf(c) + "\n" + c.token, c.id + "u") }, copied === c.id + "u" ? "已复制" : "复制 URL"),
					react.createElement("button", { key: "t", style: S.btn("#6ca4f0"), onClick: () => copy(c.token, c.id + "t") }, copied === c.id + "t" ? "已复制" : "复制 Token"),
					react.createElement("button", { key: "r", style: S.btn("#c9a227"), onClick: () => rotate(c.id) }, "换 Token"),
					react.createElement("button", { key: "d", style: S.btn("#f08a6a"), onClick: () => del(c.id) }, "删除"),
				]),
			]));

			const helpBlock = help ? react.createElement("div", {
				style: {
					marginTop: "6px", padding: "10px 12px", borderRadius: "8px",
					background: "rgba(128,128,128,0.06)", border: "1px solid rgba(128,128,128,0.2)",
					fontSize: "12px", lineHeight: "1.7", whiteSpace: "pre-wrap",
					fontFamily: "monospace",
				},
			}, [
				"【三类凭证，别混用】\n磐石网关 Rocky Gateway",
				"",
				"1) 管理 Token（admin token）",
				"   管的是「网关」本身：启停服务、管用户和工作区、建删通道、换通道 Token、",
				"   下载说明、查看配置。它不对应任何会话，所以不能用它去「和 Chief 聊天」。",
				"   想和 Chief 对话：先给 Chief 建一条 Bot 通道，再用通道 URL + 通道 Token。",
				"",
				"2) 用户 apiKey",
				"   业务系统身份：提交任务、读写记忆、列模型、看会话总览和通道列表（含 token）。",
				"   不能建、删通道，也不能换 token。",
				"",
				"3) 通道 Token（chk-…）",
				"   只属于一条通道，只能收发这条通道的消息，不能管理别的通道。",
				"   泄露影响面最小，随时可以点「换 Token」作废旧值。",
				"",
				"【发一条消息（POST）】",
				"curl -X POST '" + origin + "/api/dsh/ch/<通道id>/messages' \\",
				"  -H 'x-api-key: <通道token>' -H 'Content-Type: application/json' \\",
				"  -d '{\"text\":\"你好\"}'",
				"",
				"【读取消息（GET），since 是毫秒时间戳】",
				"curl -G '" + origin + "/api/dsh/ch/<通道id>/messages' \\",
				"  -H 'x-api-key: <通道token>' --data-urlencode 'since=0'",
				"",
				"【读取历史（GET），limit 默认 100，最大 500】",
				"curl -G '" + origin + "/api/dsh/ch/<通道id>/history' \\",
				"  -H 'x-api-key: <通道token>' --data-urlencode 'limit=50'",
				"",
				"【返回结构】",
				"{\"channel\":\"ch-xxx\",\"type\":\"bot|group\",\"messages\":[",
				"  {\"id\":\"...\",\"ts\":1794986498737,\"from\":\"user|bot\",\"who\":\"网关桥\",\"text\":\"...\"}",
				"]}",
				"",
				"【说明】",
				"· Bot 通道：消息直接注入该 Bot 的对话，Bot 的回复会出现在 messages 里",
				"· 群聊通道：消息作为用户发言发到群里，成员回复按发送人记录（who 字段）",
				"· 每个通道独立 token，泄露只影响这一条通道，可随时换 Token",
				"· 停用业务端点后所有通道一起失效",
			].join("\n")) : null;

			return react.createElement("div", null, [
				row(react.createElement("div", { key: "h", style: { fontSize: "14px", fontWeight: 600 } }, "会话通道")),
				relayBase ? row(react.createElement("div", { style: { fontSize: "12px", color: "#c9a227" } }, "以下地址已切换为对外地址：" + relayBase)) : null,
				row(react.createElement("div", { style: Object.assign({ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }) }, [
					react.createElement("select", {
						key: "type", value: formType,
						onChange: (e) => { setFormType(e.target.value); setFormTarget(""); },
						style: Object.assign({}, S.input, { width: "90px", padding: "6px 8px" }),
					}, [
						react.createElement("option", { key: "b", value: "bot" }, "Bot"),
						react.createElement("option", { key: "g", value: "group" }, "群聊"),
					]),
					react.createElement("div", { key: "t", style: { minWidth: "150px", flex: "0 0 auto" } },
						select(formTarget, setFormTarget, options.map((o) => Object.assign({}, o, { kind: formType })), "选择目标…")),
					react.createElement("input", {
						key: "n", value: formName, placeholder: "通道名称（可选）",
						onChange: (e) => setFormName(e.target.value),
						style: Object.assign({}, S.input, { width: "160px", fontFamily: "inherit" }),
					}),
					react.createElement("button", { key: "c", style: S.btn("#4fc47a"), onClick: create }, "+ 新建通道"),
				])),
				error ? row(react.createElement("div", { style: { color: "#f08a6a", fontSize: "12px" } }, error), 8) : null,
				channels.length === 0
					? row(react.createElement("div", { style: S.muted }, "还没有通道。选一个 Bot 或群聊，点「新建通道」。"))
					: react.createElement("div", null, channelCards),
				row(react.createElement("button", { style: S.btn("#6ca4f0"), onClick: () => setHelp(!help) }, help ? "收起使用说明" : "使用说明"), 4),
				helpBlock,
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
			// 未认证时用公开摘要兜底显示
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
				try { navigator.clipboard.writeText(text); setMcpCopied(tag); setTimeout(() => setMcpCopied(""), 1500); } catch (e) {}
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

			const row = (children, mb) => react.createElement("div", { style: { marginBottom: (mb || 14) + "px" } }, children);
			const label = (text) => react.createElement("div", { style: Object.assign({ marginBottom: "4px" }, S.muted) }, text);

			return react.createElement("div", null, [
				row(react.createElement("div", { style: { fontSize: "14px", fontWeight: 600, marginBottom: "6px" } }, "磐石网关")),
				row(react.createElement("div", null, [
					react.createElement("span", { style: { color: enabled ? "#4fc47a" : "rgba(160,160,160,0.8)", fontWeight: 600, fontSize: "13px" } },
						enabled ? "\u2705 已启用" : "\u26aa 已停用"),
					react.createElement("span", { style: Object.assign({ marginLeft: "10px" }, S.muted) },
						"用户数: " + (status ? status.users : "-") + "  工作区数: " + (status ? status.workspaces : "-")),
				])),
				row(react.createElement("div", null, [
					react.createElement("button", {
						onClick: toggle,
						style: Object.assign({}, S.btn(enabled ? "#f08a6a" : "#4fc47a"), { padding: "5px 14px", fontSize: "13px" }),
					}, enabled ? "停用服务" : "启用服务"),
					error ? react.createElement("span", { style: { color: "#f08a6a", fontSize: "12px" } }, error) : null,
				])),
				row(react.createElement("div", null, [
					label("管理 Token（不再由接口下发，从配置文件里抄一次；请求头 x-api-key 或 Authorization: Bearer）"),
					react.createElement("input", {
						type: "password", value: token,
						onChange: (e) => setToken(e.target.value),
						placeholder: "dsh-admin-…",
						style: S.input,
					}),
					react.createElement("button", {
						onClick: saveToken,
						style: Object.assign({}, S.btn("#6ca4f0"), { marginTop: "8px", padding: "5px 14px", fontSize: "13px" }),
					}, saved ? "已保存" : "保存到浏览器"),
					react.createElement("button", {
						onClick: rotateToken,
						style: Object.assign({}, S.btn("#c9a227"), { marginTop: "8px", marginLeft: "8px", padding: "5px 14px", fontSize: "13px" }),
					}, "设为服务端 Token"),
					status && status.tokenFile ? react.createElement("div", {
						style: Object.assign({ marginTop: "6px", fontSize: "12px" }, S.muted),
					}, "Token 文件：" + status.tokenFile + "（权限 0600）") : null,
					status && status.adminAuthed === false ? react.createElement("div", {
						style: { marginTop: "4px", fontSize: "12px", color: "#f0a06a" },
					}, "未认证：开关、通道、MCP 等操作需要上面的管理 Token") : null,
				])),
				row(react.createElement("div", null, [
					label("更换管理 Token（随机生成并写入服务端，只显示这一次）"),
					react.createElement("button", {
						onClick: generateToken,
						style: Object.assign({}, S.btn("#c9a227"), { padding: "5px 14px", fontSize: "13px" }),
					}, "生成并启用新 Token"),
					newTokenView ? react.createElement("div", {
						style: {
							marginTop: "8px", padding: "8px 10px", borderRadius: "8px", fontFamily: "monospace", fontSize: "12px",
							background: "rgba(200,160,40,0.10)", border: "1px solid rgba(200,160,40,0.45)", wordBreak: "break-all", whiteSpace: "pre-wrap",
						},
					}, "新 Token（已保存到浏览器，请另存）：\n" + newTokenView) : null,
				])),
				row(react.createElement("div", null, [
					label("CORS 白名单（每行一个 Origin，如 https://ops.example.com；留空=只允许同源）"),
					react.createElement("textarea", {
						value: corsText,
						onChange: (e) => setCorsText(e.target.value),
						rows: 3,
						placeholder: "https://ops.example.com",
						style: Object.assign({}, S.input, { minHeight: "64px", resize: "vertical" }),
					}),
				])),
				row(react.createElement("div", null, [
					label("对外监听放行路径（每行一个，必须以 /api/dsh/ 开头；/_gw 永远不放行）"),
					react.createElement("textarea", {
						value: allowText,
						onChange: (e) => setAllowText(e.target.value),
						rows: 5,
						placeholder: "/api/dsh/ch/",
						style: Object.assign({}, S.input, { minHeight: "96px", resize: "vertical", fontFamily: "monospace", fontSize: "12px" }),
					}),
					react.createElement("button", {
						onClick: saveSecurity,
						style: Object.assign({}, S.btn("#6ca4f0"), { marginTop: "8px", padding: "5px 14px", fontSize: "13px" }),
					}, secSaved ? "已保存" : "保存白名单"),
					react.createElement("button", {
						onClick: resetAllow,
						style: Object.assign({}, S.btn("#9a9a9a"), { marginTop: "8px", marginLeft: "8px", padding: "5px 14px", fontSize: "13px" }),
					}, "恢复默认放行"),
				])),
				row(react.createElement("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } }, [
					react.createElement("span", { key: "l", style: Object.assign({}, S.muted, { fontSize: "13px" }) }, "对外监听"),
					react.createElement("input", {
						key: "p", type: "number", min: 1, max: 65535, value: pubPort,
						onChange: (e) => setPubPort(e.target.value),
						style: Object.assign({}, S.input, { width: "90px", padding: "4px 8px", fontFamily: "inherit" }),
					}),
					react.createElement("button", {
						key: "t", onClick: togglePub,
						style: Object.assign({}, S.btn(pub && pub.enabled ? "#f08a6a" : "#4fc47a"), { padding: "5px 14px", fontSize: "13px" }),
					}, pub && pub.enabled ? "关闭对外" : "开启对外"),
					react.createElement("span", {
						key: "s",
						style: { fontSize: "12px", color: pub && pub.enabled ? "#4fc47a" : "rgba(160,160,160,0.8)" },
					}, pub && pub.enabled ? "● 0.0.0.0:" + pub.port + " 已监听" : "○ 仅本机"),
				])),
				pub && pub.enabled ? row(react.createElement("div", {
					style: {
						padding: "8px 10px", borderRadius: "8px", fontFamily: "monospace", fontSize: "12px",
						background: "rgba(240,180,90,0.08)", border: "1px solid rgba(240,180,90,0.35)",
						wordBreak: "break-all", whiteSpace: "pre-wrap",
					},
				}, [
					"外部机器可用地址：",
					...(pub.addresses && pub.addresses.length ? pub.addresses.map((a) => "  " + a) : ["  （未检测到非回环网卡地址）"]),
					"",
					"只转发 /api/dsh/*，其他路径一律 403；需要 token 才能调用。",
					"命中次数：" + (pub.hits || 0),
					"⚠ 明文 HTTP 传 token，跨网段建议再加 TLS 反代与 IP 白名单。",
				].join("\n"))) : null,
				row(react.createElement("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } }, [
					react.createElement("span", { key: "l", style: Object.assign({}, S.muted, { fontSize: "13px" }) }, "MCP 服务"),
					react.createElement("button", {
						key: "t", onClick: toggleMcp,
						style: Object.assign({}, S.btn(mcpInfo && mcpInfo.enabled ? "#f08a6a" : "#4fc47a"), { padding: "5px 14px", fontSize: "13px" }),
					}, mcpInfo && mcpInfo.enabled ? "关闭 MCP" : "开启 MCP"),
					mcpInfo && mcpInfo.enabled ? react.createElement("button", {
						key: "r", onClick: rotateMcp,
						style: Object.assign({}, S.btn("#c9a227"), { padding: "5px 10px", fontSize: "12px" }),
					}, "换 Token") : null,
					react.createElement("span", {
						key: "s",
						style: { fontSize: "12px", color: mcpInfo && mcpInfo.enabled ? "#4fc47a" : "rgba(160,160,160,0.8)" },
					}, mcpInfo && mcpInfo.enabled ? "● 已开启（" + (mcpInfo.tools ? mcpInfo.tools.length : 0) + " 个工具）" : "○ 未开启"),
				])),
				mcpInfo && mcpInfo.enabled ? row(react.createElement("div", {
					style: {
						padding: "8px 10px", borderRadius: "8px", fontFamily: "monospace", fontSize: "12px",
						background: "rgba(110,170,240,0.08)", border: "1px solid rgba(110,170,240,0.35)",
						wordBreak: "break-all", whiteSpace: "pre-wrap",
					},
				}, [
					"地址：" + (pub && pub.enabled && pub.addresses && pub.addresses.length
						? pub.addresses[0].replace(/\/api\/dsh$/, "") + "/api/dsh/mcp"
						: mcpInfo.url),
					"Token：" + mcpInfo.token,
					"鉴权：请求头 x-api-key 或 Authorization: Bearer <token>",
					"传输：POST 回 JSON（默认）或 SSE（带 Accept: text/event-stream）；GET 开事件流，兼容旧版 HTTP+SSE",
					"",
					"工具：" + (mcpInfo.tools || []).join(", "),
					"",
					"用法示例（POST JSON-RPC）：",
					'curl -X POST <地址> -H "x-api-key: <token>" -H "Content-Type: application/json" \\',
					'  -d \'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_chats","arguments":{}}}\'',
					"",
					"流式回包示例（加一行 Accept 即可）：",
					'curl -N -X POST <地址> -H "x-api-key: <token>" -H "Accept: text/event-stream" \\',
					'  -H "Content-Type: application/json" \\',
					'  -d \'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\'',
					"",
					"客户端配置（Claude Desktop / 任意 MCP 客户端）：",
					'{"type":"http","url":"<地址>","headers":{"x-api-key":"<token>"}}',
				].join("\n"))) : null,
				row(react.createElement("div", null, [
					react.createElement("button", {
						key: "cfg", onClick: openConfig,
						style: Object.assign({}, S.btn("#c9a227"), { padding: "5px 14px", fontSize: "13px" }),
					}, configView ? "收起配置文件" : "打开配置文件"),
					react.createElement("button", {
						key: "doc", onClick: downloadDoc,
						style: Object.assign({}, S.btn("#6ca4f0"), { padding: "5px 14px", fontSize: "13px" }),
					}, docState || "下载使用说明"),
				])),
				configView ? row(react.createElement("div", {
					style: {
						padding: "10px 12px", borderRadius: "8px",
						background: "rgba(128,128,128,0.06)", border: "1px solid rgba(128,128,128,0.2)",
						fontFamily: "monospace", fontSize: "12px", whiteSpace: "pre-wrap", wordBreak: "break-all",
					},
				}, [
					"路径：" + configView.path,
					"",
					JSON.stringify(configView.config, null, 2),
				].join("\n"))) : null,
				row(react.createElement("div", { style: Object.assign({ lineHeight: "1.6" }, S.muted) },
					"控制端点: " + origin + "/api/dsh/_gw · 业务端点: " + origin + "/api/dsh；启用后可用 /task、/channels、/ch/<通道>/messages 等。")),
				react.createElement("hr", { style: { border: "none", borderTop: "1px solid rgba(128,128,128,0.2)", margin: "16px 0" } }),
				react.createElement(ChannelManager, { relayBase: pub && pub.enabled && pub.addresses && pub.addresses.length ? pub.addresses[0] : null }),
			]);
		}

		const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:37901";

		function apply(ctx) {
			const slots = ctx.get("slots");
			if (slots === undefined) return;
			slots.inject("sidebar.footer.action", () => slots.register(
				{ name: "sidebar.footer.action", id: "rocky-gateway", order: 20, label: "磐石" },
				(props) => react.createElement(GatewayIcon, { wide: props.wide })
			));
			slots.inject("settings.section", () => slots.register(
				{ name: "settings.section", id: "rocky-gateway", order: 50, label: "磐石网关" },
				(props) => react.createElement(GatewaySettings, { close: props.close })
			));
		}

		exports.apply = apply;
		return module.exports;
	}
});
