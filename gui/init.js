"use strict";
/**
 * OpenCode 2.6 Psychoscript window half: a composer pill and popover for ACP agent sessions.
 *
 * - `antigravity-acp` sessions (opencode-antigravity-plugin): that plugin's GUI is a legacy Electron .cjs bundle 2.6
 *   no longer loads, so this brings it back over the plugin's own `antigravity-acp` RPC.
 * - `acp-*` sessions (opencode-acp-provider): status, context usage and mode switching over its `acp-provider` RPC.
 */
const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const PROVIDER_ID = "antigravity-acp";
const RPC_ID = "antigravity-acp";
const ACP_PROVIDER_PREFIX = "acp-";
const ACP_RPC_ID = "acp-provider";
const RETRY_AFTER_FAILURE_MS = 10_000;
const QUOTA_CACHE_MS = 90_000;
const FALLBACK_POLL_SECONDS = 15;

const MODES = [
  { id: "turbo", label: "Turbo", detail: "Skips every approval and the Auto sandbox." },
  { id: "auto", label: "Auto", detail: "Approves edits and shell commands automatically." },
  { id: "accept-edits", label: "Accept edits", detail: "Approves file edits; prompts before shell commands." },
  { id: "default", label: "Ask", detail: "Prompts before file edits and shell commands." },
  { id: "plan", label: "Plan", detail: "Creates a plan before executing changes." },
];
const MCP_MODES = [
  { id: "off", label: "Off", detail: "No OpenCode MCP servers attach to agy directly." },
  { id: "manual", label: "Manual", detail: "Only the servers checked below attach directly." },
  { id: "dedup", label: "Dedup", detail: "Attach servers agy does not already have." },
  { id: "all", label: "All", detail: "Attach every enabled OpenCode MCP server." },
];
const modeLabel = (id) => (MODES.find((m) => m.id === id) || MODES[1]).label;

function formatTokens(n) {
  if (!Number.isFinite(n)) return "?";
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(Math.round(n));
}

function contextPercent(usage) {
  if (!usage || !(usage.used > 0) || !(usage.size > 0)) return null;
  return Math.min(999, Math.round((usage.used / usage.size) * 1000) / 10);
}

function contextTone(usage) {
  const pct = contextPercent(usage);
  if (pct === null) return "ok";
  if (pct >= 90) return "critical";
  if (pct >= 70) return "low";
  return "ok";
}

function contextPillSegment(usage) {
  if (!usage || !(usage.used > 0)) return null;
  const pct = contextPercent(usage);
  return pct === null ? `${formatTokens(usage.used)} ctx` : `${formatTokens(usage.used)}/${formatTokens(usage.size)} (${Math.round(pct)}%)`;
}

function formatCountdown(resetAt) {
  if (!resetAt) return "";
  const ms = Date.parse(resetAt) - Date.now();
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "resetting";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `resets in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `resets in ${hours}h ${minutes % 60}m`;
  return `resets in ${Math.floor(hours / 24)}d ${hours % 24}h`;
}

const toneColor = (tone) =>
  tone === "critical" || tone === "danger" ? "status-danger" : tone === "low" || tone === "warning" ? "status-warning" : "status-success";

function bar(pct, tone) {
  const width = Math.max(0, Math.min(100, pct || 0));
  return ui.box({ w: "full", h: 6, radius: 3, fill: "surface-3" }, [
    width > 0 ? ui.box({ w: `${width}%`, h: 6, radius: 3, fill: toneColor(tone) }) : null,
  ]);
}

const sectionTitle = (text, extra) =>
  ui.row({ gap: 6, align: "center" }, [
    ui.text(text, { size: 12, weight: "semibold", color: "text-weak" }),
    ui.spacer(),
    extra || null,
  ]);

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Composer = ctx.GetService("Composer");
  const Toast = ctx.GetService("Toast");

  const states = new Map();
  const loading = new Set();
  const failedAt = new Map();
  const warmedAt = new Map();
  let quota = { result: null, at: 0, loading: false };
  let busyAction = null;
  let pill;

  const redraw = () => pill && pill.Refresh();

  async function rpc(method, input, directory, rpcId = RPC_ID) {
    const res = await Server.RpcAsync(rpcId, method, input || {}, directory ? { directory, timeout: 60 } : { timeout: 60 });
    if (!res.ok) throw new Error(res.error || res.text || `${method} failed (${res.status})`);
    // The RPC route answers `{ output }`.
    return res.json && typeof res.json === "object" && "output" in res.json ? res.json.output : res.json;
  }

  /** "agy" for opencode-antigravity-plugin, "acp" for opencode-acp-provider, else null. */
  function sessionKind(sessionId) {
    const routed = Sessions.Routed();
    let providerId;
    if (routed && routed.id === sessionId) {
      const model = Composer.Model();
      if (model) providerId = model.providerId;
    }
    if (providerId === undefined) providerId = Sessions.Get(sessionId)?.providerId;
    if (providerId === PROVIDER_ID) return "agy";
    if (typeof providerId === "string" && providerId.startsWith(ACP_PROVIDER_PREFIX)) return "acp";
    return null;
  }
  const isAgySession = (sessionId) => sessionKind(sessionId) === "agy";

  const acpStates = new Map();
  const acpLoading = new Set();
  const acpFailedAt = new Map();

  function applyAcpState(next) {
    if (!next || typeof next.sessionID !== "string") return;
    acpStates.set(next.sessionID, next);
    acpFailedAt.delete(next.sessionID);
    redraw();
  }

  async function fetchAcpState(sessionId, directory, force) {
    if (!sessionId || acpLoading.has(sessionId)) return;
    const failed = acpFailedAt.get(sessionId);
    if (!force && failed && Date.now() - failed < RETRY_AFTER_FAILURE_MS) return;
    acpLoading.add(sessionId);
    try {
      applyAcpState(await rpc("getState", { sessionID: sessionId }, directory, ACP_RPC_ID));
    } catch (error) {
      acpFailedAt.set(sessionId, Date.now());
      console.warn("[opencode-acp-gui] acp-provider getState failed", String(error));
    } finally {
      acpLoading.delete(sessionId);
    }
  }

  function applyState(next) {
    if (!next || typeof next.sessionID !== "string") return;
    states.set(next.sessionID, next);
    failedAt.delete(next.sessionID);
    redraw();
  }

  async function fetchState(sessionId, directory, force) {
    if (!sessionId || loading.has(sessionId)) return;
    const failed = failedAt.get(sessionId);
    if (!force && failed && Date.now() - failed < RETRY_AFTER_FAILURE_MS) return;
    loading.add(sessionId);
    try {
      applyState(await rpc("getState", { sessionID: sessionId }, directory));
    } catch (error) {
      failedAt.set(sessionId, Date.now());
      console.warn("[opencode-acp-gui] getState failed", String(error));
    } finally {
      loading.delete(sessionId);
    }
  }

  // Starting agy as soon as the model is picked keeps the first turn from waiting on process startup.
  async function warm(sessionId, directory) {
    const state = states.get(sessionId);
    if (!state || state.connected || state.starting || (state.cooldownUntil || 0) > Date.now()) return;
    const last = warmedAt.get(sessionId);
    if (last && Date.now() - last < RETRY_AFTER_FAILURE_MS) return;
    warmedAt.set(sessionId, Date.now());
    try {
      applyState(await rpc("warmSession", { sessionID: sessionId }, directory));
    } catch (error) {
      console.warn("[opencode-acp-gui] warmSession failed", String(error));
    }
  }

  async function fetchQuota(force) {
    if (quota.loading) return;
    if (!force && quota.result && Date.now() - quota.at < QUOTA_CACHE_MS) return;
    quota.loading = true;
    redraw();
    try {
      quota = { result: await rpc("getUsage", force ? { force: true } : {}), at: Date.now(), loading: false };
    } catch (error) {
      quota = { result: { ok: false, snapshot: null, error: String(error) }, at: Date.now(), loading: false };
    }
    redraw();
  }

  async function act(name, sessionId, directory, method, input, done, rpcId = RPC_ID) {
    if (busyAction) return;
    busyAction = name;
    redraw();
    try {
      const result = await rpc(method, input, directory, rpcId);
      if (result && typeof result.sessionID === "string") (rpcId === ACP_RPC_ID ? applyAcpState : applyState)(result);
      if (done) done(result);
    } catch (error) {
      Toast.Error("Antigravity ACP", String(error && error.message ? error.message : error));
    } finally {
      busyAction = null;
      redraw();
    }
  }

  Server.OnEvent(`rpc.${RPC_ID}.`).Connect((event) => {
    if (event && event.type === `rpc.${RPC_ID}.stateChanged`) applyState(event.data);
  });
  Server.OnEvent(`rpc.${ACP_RPC_ID}.`).Connect((event) => {
    if (event && event.type === `rpc.${ACP_RPC_ID}.stateChanged`) applyAcpState(event.data);
  });
  Sessions.RoutedChanged.Connect(redraw);
  Sessions.Changed.Connect(redraw);
  Composer.FocusChanged.Connect(redraw);

  // Events cover live changes; this only catches ones missed while the event stream was down.
  task.spawn(async () => {
    for (;;) {
      await task.wait(FALLBACK_POLL_SECONDS);
      const routed = Sessions.Routed();
      const kind = routed ? sessionKind(routed.id) : null;
      if (kind === "agy") await fetchState(routed.id, routed.directory, true);
      else if (kind === "acp") await fetchAcpState(routed.id, routed.directory, true);
    }
  });

  function pillView(props) {
    const state = states.get(props.sessionId);
    if (!state) {
      task.defer(() => fetchState(props.sessionId, props.directory));
      return { label: "ACP", icon: "brain", title: "Antigravity ACP" };
    }
    task.defer(() => warm(props.sessionId, props.directory));
    const mode = modeLabel(state.mode);
    const ctxSegment = contextPillSegment(state.contextUsage);
    const ctxTone = contextTone(state.contextUsage);
    /** @type {Tone} */
    const healthy = ctxTone === "critical" ? "danger" : ctxTone === "low" ? "warning" : "success";
    let label = `ACP · ${mode}`;
    /** @type {Tone | undefined} */
    let tone;
    if (state.busy) {
      label = `ACP · ${mode} · Running${ctxSegment ? ` · ${ctxSegment}` : ""}`;
      tone = healthy;
    } else if (state.starting) {
      label = `ACP · ${mode} · Starting...`;
    } else if (state.cooldownUntil && state.cooldownUntil > Date.now()) {
      label = "ACP · Cooldown";
      tone = "warning";
    } else if (state.lastError) {
      label = `ACP · ${mode} · Error`;
      tone = "danger";
    } else if (state.connected) {
      label = `ACP · ${mode} · ${ctxSegment || "Connected"}`;
      tone = healthy;
    }
    return { label, icon: "brain", tone, title: "Antigravity ACP" };
  }

  function choiceRow(options, current, onPick, disabled) {
    return ui.row({ gap: 4, wrap: true }, options.map((opt) =>
      ui.button({
        key: `choice-${opt.id}`,
        text: opt.label,
        size: "small",
        variant: opt.id === current ? "primary" : "outline",
        pressed: opt.id === current,
        help: opt.detail,
        disabled: disabled || undefined,
        loading: busyAction === `pick-${opt.id}` || undefined,
        onPress: () => { if (opt.id !== current) onPick(opt.id); },
      }),
    ));
  }

  function contextSection(state) {
    const usage = state.contextUsage;
    if (!usage || !(usage.used > 0)) return null;
    const pct = contextPercent(usage);
    const summary = pct === null
      ? `${formatTokens(usage.used)} tokens`
      : `${formatTokens(usage.used)} / ${formatTokens(usage.size)} · ${pct}%`;
    return ui.col({ gap: 4 }, [
      sectionTitle("Context window", ui.text(summary, { size: 12, color: "text-base", tabular: true })),
      pct === null ? null : bar(pct, contextTone(usage)),
    ]);
  }

  function mcpServerList(state, props) {
    const servers = state.availableMcpServers || [];
    if (state.mcpPassthroughMode !== "manual" || servers.length === 0) return null;
    const selected = new Set(state.passthroughMcpServers || []);
    return ui.col({ gap: 2 }, servers.map((server) => {
      const notes = [server.type];
      if (server.duplicateOf) notes.push(server.duplicateOf.disabledInAgy ? "disabled in agy" : "in agy");
      if (server.authRequired) notes.push("needs sign-in");
      return ui.checkbox({
        key: `mcp-${server.name}`,
        text: server.name,
        description: notes.join(" · "),
        checked: selected.has(server.name),
        disabled: server.disabled || !!busyAction || undefined,
        onChange: (event) => act("mcp-server", props.sessionId, props.directory, "setPassthroughMcp",
          { sessionID: props.sessionId, serverName: server.name, enabled: !!event.checked }),
      });
    }));
  }

  function quotaSection() {
    const result = quota.result;
    const refresh = ui.button({
      key: "quota-refresh",
      text: "Refresh",
      size: "small",
      variant: "ghost-muted",
      loading: quota.loading || undefined,
      onPress: () => fetchQuota(true),
    });
    const body = [];
    if (!result) {
      body.push(ui.text(quota.loading ? "Loading quota..." : "Quota not loaded", { size: 12, color: "text-weaker" }));
    } else if (!result.ok || !result.snapshot) {
      body.push(ui.text(result.error || "Quota unavailable", { size: 12, color: "status-danger", w: "full", truncate: true }));
    } else {
      const snapshot = result.snapshot;
      if (snapshot.planTier) body.push(ui.text(`Plan: ${snapshot.planTier}`, { size: 12, color: "text-weak" }));
      for (const group of snapshot.groups || []) {
        body.push(ui.text(group.name, { size: 12, weight: "medium", color: "text-base" }));
        if (group.description) body.push(ui.text(group.description, { size: 11, color: "text-weaker", w: "full", truncate: true }));
        for (const bucket of group.buckets || []) {
          const pct = bucket.remainingPercent;
          let value;
          if (bucket.disabled) value = "Disabled";
          else if (typeof pct === "number") value = `${Math.round(pct)}% left`;
          else if (typeof bucket.remainingAmount === "number") value = `${bucket.remainingAmount} remaining`;
          else value = "Unavailable";
          const tone = typeof pct === "number" ? (pct <= 10 ? "critical" : pct <= 20 ? "low" : "ok") : "ok";
          body.push(ui.col({ gap: 2 }, [
            ui.row({ gap: 6 }, [
              ui.text(bucket.window || bucket.name, { size: 11, color: "text-weak" }),
              ui.spacer(),
              ui.text([value, formatCountdown(bucket.resetAt)].filter(Boolean).join(" · "), {
                size: 11,
                color: tone === "ok" ? "text-base" : toneColor(tone),
                tabular: true,
              }),
            ]),
            typeof pct === "number" && !bucket.disabled ? bar(pct, tone) : null,
          ]));
        }
      }
    }
    return ui.col({ gap: 4 }, [sectionTitle("Quota", refresh), ...body]);
  }

  function renderMenu(view, props) {
    const state = states.get(props.sessionId);
    task.defer(() => fetchQuota(false));
    if (!state) {
      task.defer(() => fetchState(props.sessionId, props.directory));
      return ui.col({ pad: 8, gap: 6, w: "full" }, [ui.text("Loading Antigravity ACP state...", { size: 12, color: "text-weaker" })]);
    }
    const sid = props.sessionId;
    const dir = props.directory;
    const status = state.busy ? "Running" : state.starting ? "Starting..." : state.connected ? "Connected" : "Standby";
    const sections = [
      ui.row({ gap: 6, align: "center" }, [
        ui.text("Antigravity ACP", { size: 13, weight: "semibold", color: "text-strong" }),
        state.sandboxEnabled ? ui.badge({ text: "Sandbox" }) : null,
        ui.spacer(),
        ui.text(status, { size: 12, color: "text-weak" }),
      ]),
      state.lastError ? ui.text(state.lastError, { size: 11, color: "status-danger", w: "full", truncate: true }) : null,
      contextSection(state),
      ui.divider(),
      sectionTitle("Approval mode"),
      choiceRow(MODES, state.mode, (mode) => act(`pick-${mode}`, sid, dir, "setMode", { sessionID: sid, mode }), !!busyAction),
      sectionTitle("ACP mode", ui.text(state.codeModeEnabled ? `+ Code Mode (${state.relayedToolCount} tools)` : "Pure ACP", { size: 11, color: "text-weaker" })),
      choiceRow(
        [
          { id: "pure", label: "Pure ACP", detail: "No bridged Code Mode or OpenCode MCP tools." },
          { id: "code", label: "+ Code Mode", detail: "Attach OpenCode's Code Mode catalog through the oc relay." },
        ],
        state.codeModeEnabled ? "code" : "pure",
        (id) => act(`pick-${id}`, sid, dir, "setCodeMode", { sessionID: sid, codeModeEnabled: id === "code" }),
        !!busyAction,
      ),
      sectionTitle("MCP passthrough", ui.text(`${state.agyMcpCount} in agy`, { size: 11, color: "text-weaker" })),
      choiceRow(MCP_MODES, state.mcpPassthroughMode, (mode) =>
        act(`pick-${mode}`, sid, dir, "setMcpPassthroughMode", { sessionID: sid, mode }), !!busyAction),
      mcpServerList(state, props),
      ui.divider(),
      quotaSection(),
      ui.divider(),
      ui.row({ gap: 6 }, [
        ui.button({
          key: "reset",
          text: "Reset session",
          size: "small",
          variant: "outline",
          loading: busyAction === "reset" || undefined,
          disabled: (!!busyAction && busyAction !== "reset") || undefined,
          onPress: () => act("reset", sid, dir, "resetSession", { sessionID: sid }, () => Toast.Success("Antigravity ACP session reset")),
        }),
        ui.button({
          key: "reload",
          text: "Reload models",
          size: "small",
          variant: "outline",
          loading: busyAction === "reload" || undefined,
          disabled: (!!busyAction && busyAction !== "reload") || undefined,
          onPress: () => act("reload", sid, dir, "reloadModels", {}, (res) =>
            Toast.Success("Antigravity models refreshed", res && typeof res.modelCount === "number" ? `${res.modelCount} models` : undefined)),
        }),
      ]),
    ];
    return ui.col({ pad: 8, gap: 8, w: "full" }, sections);
  }

  const currentMode = (state) =>
    state.modes?.availableModes.find((mode) => mode.id === state.modes.currentModeId);

  function acpPillView(props) {
    const state = acpStates.get(props.sessionId);
    if (!state) {
      task.defer(() => fetchAcpState(props.sessionId, props.directory));
      return { label: "ACP", icon: "brain", title: "ACP agent" };
    }
    const contextUsage = state.context;
    const ctxSegment = contextPillSegment(contextUsage);
    const ctxTone = contextTone(contextUsage);
    /** @type {Tone} */
    const healthy = ctxTone === "critical" ? "danger" : ctxTone === "low" ? "warning" : "success";
    const parts = [state.agent || "ACP"];
    const mode = currentMode(state);
    if (mode) parts.push(mode.name);
    if (state.busy) parts.push("Running");
    if (ctxSegment) parts.push(ctxSegment);
    else if (!state.busy) parts.push(state.connected ? "Connected" : "Standby");
    return {
      label: parts.join(" · "),
      icon: "brain",
      tone: state.busy || state.connected ? healthy : undefined,
      title: `${state.agent || "ACP agent"} (ACP)`,
    };
  }

  function renderAcpMenu(props) {
    const state = acpStates.get(props.sessionId);
    if (!state) {
      task.defer(() => fetchAcpState(props.sessionId, props.directory));
      return ui.col({ pad: 8, gap: 6, w: "full" }, [ui.text("Loading ACP state...", { size: 12, color: "text-weaker" })]);
    }
    const sid = props.sessionId;
    const status = state.busy ? "Running" : state.connected ? "Connected" : "Standby";
    const modes = state.modes?.availableModes || [];
    return ui.col({ pad: 8, gap: 8, w: "full" }, [
      ui.row({ gap: 6, align: "center" }, [
        ui.text(state.agent || "ACP agent", { size: 13, weight: "semibold", color: "text-strong" }),
        ui.spacer(),
        ui.text(status, { size: 12, color: "text-weak" }),
      ]),
      contextSection({ contextUsage: state.context }),
      ui.divider(),
      sectionTitle("Mode", state.server ? ui.text(`/${state.server}:mode`, { size: 11, color: "text-weaker", mono: true }) : null),
      modes.length
        ? choiceRow(
          modes.map((mode) => ({ id: mode.id, label: mode.name, detail: mode.description })),
          state.modes.currentModeId,
          (mode) => act(`pick-${mode}`, sid, props.directory, "setMode", { sessionID: sid, mode }, undefined, ACP_RPC_ID),
          !!busyAction,
        )
        : ui.text("This agent reports no session modes.", { size: 12, color: "text-weaker" }),
    ]);
  }

  pill = ctx.AddComposerPill({
    id: "acp",
    order: 50,
    show: (props) => {
      const kind = sessionKind(props.sessionId);
      return kind === "agy" ? pillView(props) : kind === "acp" ? acpPillView(props) : null;
    },
    renderMenu: (view, props) => (sessionKind(props.sessionId) === "acp" ? renderAcpMenu(props) : renderMenu(view, props)),
  });

  const routedAgySession = () => {
    const routed = Sessions.Routed();
    return routed && isAgySession(routed.id) ? routed : null;
  };

  ctx.AddCommand({
    id: "reset-session",
    title: "Antigravity ACP: Reset Session",
    description: "Dispose and restart the Antigravity ACP session for this thread",
    keywords: "agy antigravity acp reset",
    hidden: () => !routedAgySession(),
    run: () => {
      const routed = routedAgySession();
      if (routed) act("reset", routed.id, routed.directory, "resetSession", { sessionID: routed.id }, () => Toast.Success("Antigravity ACP session reset"));
    },
  });

  ctx.AddCommand({
    id: "reload-models",
    title: "Antigravity ACP: Reload Models",
    description: "Discover Antigravity models and reasoning efforts again",
    keywords: "agy antigravity acp models reload",
    run: () => {
      const routed = Sessions.Routed();
      act("reload", routed ? routed.id : "", routed ? routed.directory : undefined, "reloadModels", {}, (res) =>
        Toast.Success("Antigravity models refreshed", res && typeof res.modelCount === "number" ? `${res.modelCount} models` : undefined));
    },
  });
});
