import {
  $, el, svgIcon, shortWs, fmtSize, fmtTokens, getConfigOption, getThoughtOption,
  activeModelName, shortModelName, openSheet, closeSheet, openAnimatedLayer, closeAnimatedLayer,
  shouldReduceMotion, saveSettings, settings, state, PRESET_WORKSPACES, DEFAULT_CWD,
  LIGHT_THEMES, toast, fmtDuration, pickChineseSessionTitle
} from "./state.js";
import {
  fmtPct, fmtResetLocal, activeMaxTokens, renderConsoleQuota, formatQuotaSummaryChip,
  providerDisplayName
} from "./quota.js";
import { openArtifactInSidebar, openDiffInSidebar, openFileInSidebar, openSidebar } from "./sidebar.js";

const THEME_META_COLOR = {
  "morandi": "#EAE4DC",
  "nordic": "#EFF2F5",
  "liquid-glass": "#E8F0FA",
  "art-deco": "#071916",
  "graphite": "#111214",
  "oled-ink": "#000000",
  "warm-slate": "#161412",
  "alabaster": "#F4F5F7",
  "linen": "#F2EDE3",
};

const THEME_LABELS = {
  "morandi": "莫兰迪哑光",
  "nordic": "北欧冷冽极简",
  "liquid-glass": "苹果液态玻璃",
  "art-deco": "装饰艺术",
  "graphite": "阳极石墨",
  "oled-ink": "墨玉纯黑",
  "warm-slate": "焙石暖夜",
  "alabaster": "釉白瓷面",
  "linen": "宣纸素笺",
  "auto": "跟随系统",
};

const ACCENT_LABELS = {
  "champagne": "香槟鎏金",
  "mist-blue": "莫兰迪雾蓝",
  "cobalt": "冰晶蔚蓝",
  "verdigris": "松石铜绿",
  "brass": "琥珀暖金",
  "cinnabar": "朱砂信号",
  "iris": "鸢尾靛紫",
  "mono": "钛银墨黑",
};

const SETTINGS_CATS = {
  visual: { title: "外观与时间线", pane: "setPaneVisual" },
  model: { title: "模型与 Agent", pane: "setPaneModel" },
  workspace: { title: "项目与工作区", pane: "setPaneWorkspace" },
  extensions: { title: "扩展、权限与规则", pane: "setPaneExtensions" },
  notify: { title: "通知与保活", pane: "setPaneNotify" },
  system: { title: "服务与关于", pane: "setPaneSystem" },
};

const PROVIDER_ORDER = {
  "opencode-go": 10,
  "tencent-tokenhub": 20,
  "deepseek": 30,
  "opencode": 40,
  "anthropic": 50,
  "openai": 60,
  "google": 70,
};

const CTX_RING_C = 34.5575;
export const THOUGHT_ZH = { default: "默认", low: "低", medium: "中", high: "高", max: "极高", xhigh: "极高" };
export const MODE_ZH = { build: "Build 构建", plan: "Plan 规划", general: "通用", explore: "只读探索", default: "默认" };
let telemetryPopKind = null;

let actions = {
  setConfigOption: () => {},
  newSession: () => {},
  loadSession: () => {},
  deleteSession: () => {},
  fetchQuota: () => {},
  fetchWorkspaceEnv: () => {},
  insertCommandText: () => {},
  compactSession: () => {},
  reconnectWs: () => {},
  restartBridge: () => {},
  clearSessionCache: () => {},
};

export function setModalActions(next) {
  actions = Object.assign(actions, next || {});
}

export function applySettings() {
  let theme = settings.theme || "graphite";
  if (theme === "auto") {
    theme = window.matchMedia?.("(prefers-color-scheme: light)").matches ? "alabaster" : "graphite";
  }
  document.body.setAttribute("data-theme", theme);
  document.body.classList.toggle("theme-light", LIGHT_THEMES.has(theme));
  const tc = $("themeColor");
  if (tc) tc.content = THEME_META_COLOR[theme] || "#111214";

  document.body.classList.remove("font-small", "font-large");
  if (settings.font === "small") document.body.classList.add("font-small");
  else if (settings.font === "large") document.body.classList.add("font-large");

  document.body.classList.toggle("density-compact", settings.density === "compact");
  document.body.classList.toggle("code-wrap", settings.wrap !== false);
  document.body.classList.toggle("no-glass", settings.liquidGlass !== true);
  document.body.classList.toggle("no-motion", settings.motionEffects === false);
  document.body.setAttribute("data-accent", settings.accent || "cobalt");

  syncSettingsUI();
}

export function getAllWorkspaceChoices() {
  const seen = new Set();
  const list = [];
  const add = (p) => {
    const clean = String(p || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    list.push(clean);
  };
  if (settings.defaultCwd) add(settings.defaultCwd);
  (state.workspaces || []).forEach(add);
  (settings.customWorkspaces || []).forEach(add);
  PRESET_WORKSPACES.forEach(add);
  return list;
}

export function renderSettingsWorkspaces() {
  const box = $("cwdSeg");
  if (!box) return;
  box.innerHTML = "";
  const list = getAllWorkspaceChoices();
  list.forEach((w) => {
    const active = (settings.defaultCwd || DEFAULT_CWD) === w;
    const btn = el("button", active ? "active" : "", shortWs(w));
    btn.type = "button";
    btn.setAttribute("data-v", w);
    btn.title = w;
    box.appendChild(btn);
  });
}

export function syncSettingsUI() {
  const markSeg = (id, val) => {
    const box = $(id);
    if (!box) return;
    box.querySelectorAll("button[data-v]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-v") === val);
    });
  };
  markSeg("artThemeSeg", settings.theme || "graphite");
  markSeg("themeSeg", settings.theme || "graphite");
  if ($("vlpThemeBadge")) {
    $("vlpThemeBadge").textContent = THEME_LABELS[settings.theme || "graphite"] || "OpenCode";
  }
  markSeg("fontSeg", settings.font || "normal");
  markSeg("densitySeg", settings.density || "normal");
  markSeg("accentSeg", settings.accent || "cobalt");
  renderSettingsWorkspaces();
  markSeg("cwdSeg", settings.defaultCwd || DEFAULT_CWD);
  markSeg("defaultThoughtSeg", settings.defaultThoughtLevel || "");
  markSeg("defaultModeSeg", settings.defaultMode || "");
  markSeg("insertModeSeg", settings.insertMode || "direct");
  markSeg("enterSendSeg", settings.enterToSend || "auto");

  if ($("defaultModelSettingVal")) {
    $("defaultModelSettingVal").textContent = settings.defaultModel
      ? shortModelName(settings.defaultModelName || settings.defaultModel)
      : "跟随配置";
  }
  if ($("btnResetDefaultModel")) {
    $("btnResetDefaultModel").classList.toggle("hidden", !settings.defaultModel);
  }

  const markSwitch = (id, on) => {
    const b = $(id);
    if (!b) return;
    b.setAttribute("aria-checked", on ? "true" : "false");
    b.classList.toggle("on", !!on);
  };
  markSwitch("bootRestoreToggle", settings.bootRestore !== false);
  markSwitch("autoApproveToggle", settings.autoApprove !== false);
  markSwitch("hapticsToggle", Boolean(settings.haptics));
  markSwitch("wrapToggle", settings.wrap !== false);
  markSwitch("expandThinkingToggle", Boolean(settings.expandThinking));
  markSwitch("collapseToolsToggle", settings.autoCollapseTools !== false);
  markSwitch("liquidGlassToggle", settings.liquidGlass === true);
  markSwitch("motionEffectsToggle", settings.motionEffects !== false);
  markSwitch("notifyAndroidToggle", settings.notifyAndroid !== false);
  markSwitch("notifyWebToggle", Boolean(settings.notifyWeb));
  markSwitch("notifyOnlyHiddenToggle", settings.notifyOnlyHidden !== false);
  markSwitch("notifySoundToggle", settings.notifySound !== false);
  markSwitch("screenWakeLockToggle", Boolean(settings.screenWakeLock));
  markSeg("notifyMinSeg", String(settings.notifyMinSec ?? 10));
  if ($("sessNewLabel")) $("sessNewLabel").textContent = "新建对话";
  refreshSettingsSummary();
}

export function refreshSettingsSummary() {
  if ($("catSummaryVisual")) {
    const th = THEME_LABELS[settings.theme || "graphite"] || settings.theme;
    const ac = ACCENT_LABELS[settings.accent || "cobalt"] || settings.accent;
    $("catSummaryVisual").textContent = `${th} · ${ac}`;
  }
  if ($("catSummaryModel")) {
    const defM = settings.defaultModel ? shortModelName(settings.defaultModelName || settings.defaultModel) : "跟随配置";
    const defAgent = settings.defaultMode ? (MODE_ZH[settings.defaultMode] || settings.defaultMode) : "Build";
    const perm = settings.autoApprove !== false ? "自动放行" : "手动授权";
    $("catSummaryModel").textContent = `${defM} · ${defAgent} · ${perm}`;
  }
  if ($("catSummaryWorkspace")) {
    $("catSummaryWorkspace").textContent = `默认项目：${shortWs(settings.defaultCwd || DEFAULT_CWD)}`;
  }
  if ($("catSummaryExtensions")) {
    const e = state.env;
    if (e) {
      const mCnt = (e.mcpServers || []).length;
      const sCnt = (e.skills || []).length;
      const pCnt = (e.permissions || []).length;
      $("catSummaryExtensions").textContent = `${mCnt} MCP · ${sCnt} Skills · ${pCnt} 权限规则`;
    } else {
      $("catSummaryExtensions").textContent = "MCP Servers · Skills · AGENTS.md · 权限";
    }
  }
  if ($("catSummaryNotify")) {
    const channels = [];
    if (settings.notifyAndroid !== false) channels.push("Android 推送");
    if (settings.notifyWeb) channels.push("浏览器通知");
    $("catSummaryNotify").textContent = channels.length ? `已开启 ${channels.join(" + ")}` : "通知已关闭";
  }
  if ($("catSummarySystem")) {
    const ver = state.agentInfo?.version ? `v${state.agentInfo.version}` : (state.health?.version || "v2");
    $("catSummarySystem").textContent = state.health
      ? `OpenCode ${ver} · 运行 ${state.health.uptimeSec || 0}s`
      : "ACP 桥接状态 · Git · 版本信息";
  }
}

export function refreshHeader() {
  const cwd = state.sessionCwd || settings.defaultCwd || DEFAULT_CWD;
  const wsShort = shortWs(cwd);
  const gitBranch = state.env?.git?.isGit && state.env?.git?.branch ? state.env.git.branch : "";
  const isEmptyChat = state.messages.length === 0 && !state.loadingSession;
  document.body.classList.toggle("is-empty-chat", isEmptyChat);

  const firstUserText = (state.messages.find((m) => m.role === "user") || {}).text || "";
  const titleText = pickChineseSessionTitle(state.sessionTitle, firstUserText);
  const sessNameEl = $("sessName");
  if (sessNameEl) {
    sessNameEl.textContent = titleText;
    const showTitle = !isEmptyChat && titleText !== "新会话" && titleText !== "新对话";
    sessNameEl.classList.toggle("hidden", !showTitle);
  }

  const connDot = $("conn");
  if (connDot) {
    const running = Boolean(state.busy || state.bgWaiting || state.bgRunning);
    connDot.className = "status-dot" + (state.connected ? (running ? " busy" : " on") : " off");
    connDot.title = !state.connected ? "未连接" : running ? "运行中" : "OpenCode ACP 已连接";
  }

  const mOpt = getConfigOption("model");
  const tOpt = getThoughtOption();
  let mLabel = activeModelName();
  if (mOpt) {
    const found = (mOpt.options || []).find((o) => o.value === mOpt.currentValue);
    if (found) mLabel = found.name;
  }
  const tVal = tOpt?.currentValue || "";
  const tLabel = tVal && tVal !== "default" ? (THOUGHT_ZH[tVal] || tVal) : "";
  if ($("modelPillLabel")) {
    $("modelPillLabel").textContent = !state.connected
      ? "连接中…"
      : !mOpt
        ? "加载模型…"
        : (shortModelName(mLabel) + (tLabel ? " · " + tLabel : ""));
  }

  const greetEl = $("emptyGreeting");
  if (greetEl) {
    const hr = new Date().getHours();
    const hello = hr < 6 ? "夜深了" : hr < 12 ? "上午好" : hr < 18 ? "下午好" : "晚上好";
    greetEl.textContent = `${hello}，准备构建什么？`;
  }
  if ($("emptyMetaText")) {
    const ver = state.agentInfo?.version ? `v${state.agentInfo.version}` : (state.quota?.engine?.version || "v2");
    const qChip = formatQuotaSummaryChip(state.quota);
    const segs = [`OpenCode ${ver}`];
    if (qChip) segs.push(qChip);
    else segs.push(wsShort);
    $("emptyMetaText").textContent = segs.join(" · ");
  }
  if ($("emptyWsVal")) {
    $("emptyWsVal").textContent = gitBranch ? `${wsShort} (${gitBranch})` : wsShort;
  }
  if ($("emptyModeVal")) {
    const modeOpt = getConfigOption("mode");
    const mode = modeOpt?.currentValue || state.modes?.currentModeId || "build";
    $("emptyModeVal").textContent = MODE_ZH[mode] || modeOpt?.options?.find((o) => o.value === mode)?.name || "Build 构建";
  }
  if ($("emptyEffortVal")) {
    const curEff = tOpt?.currentValue || "default";
    $("emptyEffortVal").textContent = "思考: " + (THOUGHT_ZH[curEff] || curEff);
  }

  const verTag = state.agentInfo?.version ? `v${state.agentInfo.version}` : (state.quota?.engine?.version || "v2");
  if ($("drawerAccountName")) $("drawerAccountName").textContent = "OpenCode";
  if ($("drawerAvatarChar")) $("drawerAvatarChar").textContent = "O";
  if ($("drawerAccountTier")) $("drawerAccountTier").textContent = verTag;
  const drawerBadge = $("drawerQuotaBadge");
  if (drawerBadge) {
    const qChip = formatQuotaSummaryChip(state.quota);
    drawerBadge.textContent = qChip;
    drawerBadge.classList.toggle("hidden", !qChip);
  }

  if ($("asheetWsVal")) $("asheetWsVal").textContent = gitBranch ? `${wsShort} · ${gitBranch}` : wsShort;
  renderTelemetryBar();
  renderSettingsAccount();
  refreshSettingsSummary();
}

export function renderUsageStrip() {
  renderTelemetryBar();
}

function telemetryStats() {
  const u = state.usageStats || {};
  const live = state.telemetry || {};
  const t = (u.telemetry && Object.keys(u.telemetry).length ? u.telemetry : live) || {};
  const totals = u.totals || {};
  const messages = Array.isArray(state.messages) ? state.messages : [];
  let liveUserTurns = 0;
  let liveTools = 0;
  let liveToolMs = 0;
  messages.forEach((m) => {
    if (m?.role === "user") liveUserTurns += 1;
    const tools = Array.isArray(m?.tools) ? m.tools : [];
    liveTools += tools.length;
    tools.forEach((tool) => {
      const ms = Number(tool?.durationMs ?? tool?.elapsedMs ?? tool?.ms ?? 0);
      if (Number.isFinite(ms) && ms > 0) liveToolMs += ms;
    });
  });

  const inputTok = Number(totals.inputTokens) || 0;
  const cacheReadTok = Number(totals.cacheReadTokens) || 0;
  const cacheWriteTok = Number(totals.cacheWriteTokens) || 0;
  const outputTok = Number(totals.outputTokens) || 0;
  const totalTok = inputTok + cacheReadTok + outputTok;
  const ctxMax = Number(state.usage?.size) || activeMaxTokens();
  const ctxUsed = Number(u.contextLength) || Number(state.usage?.used) || 0;
  const ctxPct = ctxMax > 0 && ctxUsed > 0
    ? Math.max(1, Math.min(100, Math.round((ctxUsed / ctxMax) * 100))) : 0;
  const liveElapsedMs = live.liveFirstTokenMs ? Date.now() - live.liveFirstTokenMs : 0;
  let liveTps = 0;
  if (!t.tps && state.busy && !state.replaying && liveElapsedMs >= 1800 && live.liveOutputChars >= 80) {
    const est = Number(((live.liveOutputChars / 3.6) / (liveElapsedMs / 1000)).toFixed(1));
    if (est > 0 && est <= 400) liveTps = est;
  }

  return {
    steps: Number(u.steps) || 0,
    turns: Math.max(Number(t.turns) || 0, Number(live.localTurnCount) || 0, liveUserTurns),
    toolSteps: Math.max(Number(t.toolSteps) || 0, liveTools),
    modelMs: Number(t.llmMs) || 0,
    toolMs: Number(t.toolMs) || liveToolMs || 0,
    ttftAvgMs: Number(t.ttftAvgMs) || (live.liveTurnStartMs && live.liveFirstTokenMs && (live.liveFirstTokenMs - live.liveTurnStartMs) >= 100
      ? live.liveFirstTokenMs - live.liveTurnStartMs : null),
    tps: Number(t.tps) || liveTps || 0,
    inputTok,
    cacheReadTok,
    cacheWriteTok,
    outputTok,
    totalTok,
    costUsd: Number(totals.costUsd) || 0,
    hitRate: typeof totals.hitRate === "number" ? totals.hitRate : null,
    zeroCacheAlerts: Number(totals.zeroCacheAlerts) || 0,
    ctxUsed,
    ctxMax,
    ctxPct,
    last: u.last || null,
  };
}

export function renderTelemetryBar() {
  const bar = $("telemetryBar");
  if (!bar) return;
  const s = telemetryStats();
  bar.classList.toggle("hidden", !(state.messages.length > 0
    && (s.steps > 0 || s.totalTok > 0 || s.ctxUsed > 0 || s.turns > 0)));

  const statsBtn = $("telStatsBtn");
  if (statsBtn) {
    statsBtn.classList.toggle("hidden", !(s.turns > 0 || s.steps > 0));
    if ($("telStatsText")) {
      $("telStatsText").textContent = `${s.turns}轮 ${s.steps}步${s.tps ? ` · ${s.tps} tok/s` : ""}`;
    }
  }

  const usageBtn = $("telUsageBtn");
  if (usageBtn) {
    usageBtn.classList.toggle("hidden", s.totalTok <= 0);
    if ($("telUsageText")) {
      $("telUsageText").textContent = `${fmtTokens(s.totalTok)}`
        + (s.hitRate != null ? ` · 命中${Math.round(s.hitRate * 100)}%` : "");
    }
    if ($("telUsageAlert")) $("telUsageAlert").classList.add("hidden");
  }

  const ctxBtn = $("telCtxBtn");
  if (ctxBtn) {
    ctxBtn.classList.toggle("hidden", s.ctxUsed <= 0);
    if ($("telCtxText")) $("telCtxText").textContent = s.ctxPct + "%";
    const ring = $("telCtxRingFill");
    if (ring) {
      ring.style.strokeDasharray = `${(CTX_RING_C * s.ctxPct / 100).toFixed(4)} ${CTX_RING_C}`;
      ring.style.strokeDashoffset = "0";
      ring.style.stroke = s.ctxPct >= 90 ? "var(--err)" : s.ctxPct >= 75 ? "var(--warn)" : "";
    }
  }

  const comp = $("composer");
  if (comp) document.documentElement.style.setProperty("--composer-h", comp.offsetHeight + "px");

  const pop = $("telemetryPopover");
  if (telemetryPopKind && pop && !pop.classList.contains("hidden")) {
    renderTelemetryPopoverBody(telemetryPopKind, s);
  }
}

function telPopGrid(rows) {
  const dl = el("dl", "tel-pop-grid");
  rows.forEach(([key, value]) => {
    dl.appendChild(el("dt", null, key));
    dl.appendChild(el("dd", null, value == null || value === "" ? "—" : String(value)));
  });
  return dl;
}

function renderTelemetryPopoverBody(kind, s) {
  const headIcon = $("telemetryPopIcon");
  const headTitle = $("telemetryPopTitle");
  const headValue = $("telemetryPopValue");
  const body = $("telemetryPopBody");
  if (!body) return;
  if (headIcon) headIcon.innerHTML = svgIcon(kind === "stats" ? "gauge" : kind === "usage" ? "db" : "maximize", 15);
  body.innerHTML = "";

  if (kind === "stats") {
    const tOpt = getThoughtOption();
    const thought = tOpt ? (THOUGHT_ZH[tOpt.currentValue] || tOpt.currentValue) : "";
    const modeOpt = getConfigOption("mode");
    const modeLabel = modeOpt ? (MODE_ZH[modeOpt.currentValue] || modeOpt.currentValue) : "Build";
    if (headTitle) headTitle.textContent = "会话统计";
    if (headValue) headValue.textContent = `${s.turns} 轮 ${s.steps} 步`;
    body.appendChild(telPopGrid([
      ["当前模型", shortModelName(activeModelName())],
      ["Agent / 思考", `${modeLabel}${thought ? " · " + thought : ""}`],
      ["模型用时", s.modelMs > 0 ? fmtDuration(s.modelMs) : "—"],
      ["工具调用", s.toolSteps ? `${s.toolSteps} 次` : "—"],
      ["首 token 平均", s.ttftAvgMs != null && s.ttftAvgMs > 0 ? fmtDuration(s.ttftAvgMs) : "—"],
      ["输出速度", s.tps ? `${s.tps} tok/s` : "—"],
    ]));
    return;
  }

  if (kind === "usage") {
    if (headTitle) headTitle.textContent = "Token 用量";
    if (headValue) headValue.textContent = s.totalTok.toLocaleString() + " tok";
    body.appendChild(telPopGrid([
      ["缓存命中", s.hitRate != null ? fmtPct(s.hitRate) : "—"],
      ["未缓存输入", fmtTokens(s.inputTok)],
      ["缓存读取", fmtTokens(s.cacheReadTok)],
      ...(s.cacheWriteTok > 0 ? [["缓存写入", fmtTokens(s.cacheWriteTok)]] : []),
      ["输出（含思考）", fmtTokens(s.outputTok)],
      ["估算费用", s.costUsd > 0 ? `$${s.costUsd.toFixed(4)}` : "$0"],
    ]));
    const quotaBtn = el("button", "tel-pop-cta", "查看供应商与全局统计");
    quotaBtn.type = "button";
    quotaBtn.addEventListener("click", () => { closeTelemetryPopover(); openQuotaModal(); });
    body.appendChild(quotaBtn);
    return;
  }

  if (headTitle) headTitle.textContent = `上下文已用 ${s.ctxPct}%`;
  if (headValue) headValue.textContent = `~${fmtTokens(s.ctxUsed)} / ${fmtTokens(s.ctxMax)}`;
  const last = s.last || {};
  const cached = Number(last.cacheReadTokens) || 0;
  const fresh = Number(last.inputTokens) || 0;
  const justOut = Number(last.outputTokens) || 0;
  const total = cached + fresh + justOut;
  const bar = el("div", "ctx-bar");
  if (total > 0) {
    [
      ["ctx-seg tone-ok", cached],
      ["ctx-seg", fresh],
      ["ctx-seg tone-warn", justOut],
    ].forEach(([cls, value]) => {
      const seg = el("span", cls);
      seg.style.width = ((value / total) * 100) + "%";
      bar.appendChild(seg);
    });
  } else {
    const seg = el("span", "ctx-seg");
    seg.style.width = Math.max(4, s.ctxPct) + "%";
    bar.appendChild(seg);
  }
  body.appendChild(bar);
  const legend = el("div", "ctx-legend");
  if (total > 0) {
    legend.appendChild(el("span", null, `缓存上下文 ${fmtTokens(cached)}`));
    legend.appendChild(el("span", null, `新增输入 ${fmtTokens(fresh)}`));
    legend.appendChild(el("span", null, `本步输出 ${fmtTokens(justOut)}`));
  } else {
    legend.appendChild(el("span", null, `当前上下文约 ${fmtTokens(s.ctxUsed)} / ${fmtTokens(s.ctxMax)}`));
  }
  body.appendChild(legend);
  if (s.ctxUsed > 0) {
    const compactBtn = el("button", "tel-pop-cta", "压缩早期上下文 (/compact)");
    compactBtn.type = "button";
    compactBtn.addEventListener("click", () => { closeTelemetryPopover(); actions.compactSession(); });
    body.appendChild(compactBtn);
  }
}

function positionTelemetryPopover(anchorEl) {
  const pop = $("telemetryPopover");
  if (!pop) return;
  const compTop = $("composer")?.getBoundingClientRect().top ?? window.innerHeight;
  pop.style.top = "auto";
  pop.style.bottom = Math.max(88, window.innerHeight - compTop + 8) + "px";
  const w = pop.offsetWidth || 312;
  if (window.innerWidth <= 640) {
    pop.style.left = "50%";
    pop.style.transform = "translateX(-50%)";
    return;
  }
  pop.style.transform = "";
  const rect = anchorEl?.getBoundingClientRect?.();
  const center = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
  const left = Math.max(12, Math.min(window.innerWidth - w - 12, center - w / 2));
  pop.style.left = left + "px";
}

export function toggleTelemetryPopover(kind, anchorEl) {
  const pop = $("telemetryPopover");
  if (!pop) return;
  if (telemetryPopKind === kind && !pop.classList.contains("hidden")) {
    closeTelemetryPopover();
    return;
  }
  telemetryPopKind = ["stats", "usage", "ctx"].includes(kind) ? kind : "stats";
  renderTelemetryPopoverBody(telemetryPopKind, telemetryStats());
  pop.classList.remove("hidden");
  positionTelemetryPopover(anchorEl);
}

export function closeTelemetryPopover() {
  const pop = $("telemetryPopover");
  if (!pop) return;
  pop.classList.add("hidden");
  telemetryPopKind = null;
}

// ---------- Unified '+' Menu ----------
export function renderAttachMenu() {
  const modeSeg = $("asheetModeSeg");
  if (modeSeg) {
    modeSeg.innerHTML = "";
    const modeOpt = getConfigOption("mode");
    const mOpts = modeOpt?.options || [
      { value: "build", name: "Build 构建" },
      { value: "plan", name: "Plan 规划" },
    ];
    const curMode = modeOpt?.currentValue || state.modes?.currentModeId || "build";
    mOpts.forEach((opt) => {
      const active = opt.value === curMode;
      const b = el("button", "mode-pill" + (active ? " active" : ""), MODE_ZH[opt.value] || opt.name);
      b.type = "button";
      b.addEventListener("click", () => {
        actions.setConfigOption("mode", opt.value);
        closeAnimatedLayer($("attachSheet"), 220);
      });
      modeSeg.appendChild(b);
    });
  }

  if ($("asheetWsVal")) {
    $("asheetWsVal").textContent = shortWs(state.sessionCwd || settings.defaultCwd || DEFAULT_CWD);
  }

  const desc = $("asheetCompactDesc");
  if (desc) {
    const used = state.usage?.used || 0;
    const sz = state.usage?.size || activeMaxTokens();
    desc.textContent = used > 0
      ? `压缩早期对话释放上下文 · 已用 ${fmtTokens(used)} / ${fmtTokens(sz)}`
      : "压缩早期对话释放上下文空间";
  }
}

// ---------- Dynamic Collapsible Provider Model Selector Sheet ----------
function resolveModelBrand(val) {
  const low = String(val || "").toLowerCase();
  const slash = low.indexOf("/");
  const modelPart = slash >= 0 ? low.slice(slash + 1) : low;
  if (modelPart.includes("claude")) return { img: "claude" };
  if (modelPart.includes("gemini")) return { img: "gemini" };
  if (/(^|[/-])(gpt|o1|o3|o4|codex)/.test(modelPart)) return { sym: "b-openai" };
  if (modelPart.includes("deepseek")) return { img: "deepseek" };
  if (modelPart.includes("kimi") || modelPart.includes("moonshot")) return { sym: "b-kimi" };
  if (modelPart.includes("glm") || modelPart.includes("zhipu")) return { img: "chatglm" };
  if (modelPart.includes("qwen")) return { img: "qwen" };
  if (/(^|[/-])(hy3|hy4|hunyuan)/.test(modelPart)) return { img: "hunyuan" };
  if (modelPart.includes("grok")) return { sym: "b-grok" };
  if (modelPart.includes("minimax")) return { img: "minimax" };
  if (modelPart.includes("mimo") || modelPart.includes("xiaomi")) return { sym: "b-xiaomi" };
  if (/(^|[/-])step/.test(modelPart)) return { img: "stepfun" };
  if (modelPart.includes("mistral")) return { img: "mistral" };
  if (modelPart.includes("nemotron") || modelPart.includes("nvidia")) return { img: "nvidia" };
  if (modelPart.includes("longcat")) return { sym: "b-longcat" };
  if (modelPart.includes("llama") || modelPart.includes("meta")) return { img: "meta" };
  return { sym: "i-oc-mark", vb: "0 0 16 20" };
}

function resolveProviderBrand(pid) {
  const k = String(pid || "").toLowerCase();
  if (k === "opencode" || k === "opencode-go") return { sym: "i-oc-mark", vb: "0 0 16 20" };
  if (k.includes("tencent") || k.includes("tokenhub")) return { img: "tencentcloud" };
  if (k.includes("deepseek")) return { img: "deepseek" };
  if (k.includes("anthropic") || k.includes("claude")) return { img: "claude" };
  if (k.includes("openai")) return { sym: "b-openai" };
  if (k.includes("google") || k.includes("vertex") || k.includes("gemini")) return { img: "google" };
  if (k.includes("xai") || k.includes("grok")) return { sym: "b-xai" };
  if (k.includes("openrouter")) return { sym: "b-openrouter" };
  if (k.includes("mistral")) return { img: "mistral" };
  if (k.includes("nvidia")) return { img: "nvidia" };
  if (k.includes("zhipu") || k.includes("glm")) return { img: "zhipu" };
  if (k.includes("moonshot") || k.includes("kimi")) return { sym: "b-kimi" };
  if (k.includes("minimax")) return { img: "minimax" };
  if (k.includes("alibaba") || k.includes("qwen") || k.includes("dashscope")) return { img: "qwen" };
  if (k.includes("xiaomi") || k.includes("mimo")) return { sym: "b-xiaomi" };
  if (k.includes("stepfun")) return { img: "stepfun" };
  return { sym: "i-oc-mark", vb: "0 0 16 20" };
}

function buildBrandIcon(spec, size = 18) {
  if (spec?.img) {
    const img = document.createElement("img");
    img.className = "brand-svg";
    img.src = `/icons/brands/${spec.img}.svg`;
    img.alt = "";
    img.width = size;
    img.height = size;
    img.draggable = false;
    return img;
  }
  const wrap = document.createElement("span");
  wrap.className = "brand-sym";
  const vb = spec?.vb || "0 0 24 24";
  const w = vb === "0 0 16 20" ? Math.round(size * 0.8) : size;
  wrap.innerHTML = `<svg width="${w}" height="${size}" viewBox="${vb}" aria-hidden="true"><use href="#${spec?.sym || "i-oc-mark"}"/></svg>`;
  return wrap;
}

function inferModelMeta(opt) {
  const val = String(opt?.value || "");
  const slash = val.indexOf("/");
  const provider = slash >= 0 ? val.slice(0, slash) : "other";
  const low = val.toLowerCase();
  const brand = resolveModelBrand(val);
  const isFree = low.includes("-free") || low.includes("free");
  const isPreferred = Boolean(state.quota?.engine?.defaultModel && val === state.quota.engine.defaultModel);
  const badge = isPreferred ? "默认推荐" : (isFree ? "Free" : "");
  const order = isPreferred ? 1 : (isFree ? 30 : 20);
  return { provider, brand, badge, order };
}

function getCollapsedProviderSet(sortedProviders, activeProvider) {
  if (Array.isArray(settings.collapsedProviders)) {
    return new Set(settings.collapsedProviders);
  }
  // 首次默认：只展开当前模型所在提供商，其余自动折叠，避免长列表刷屏
  if (sortedProviders.length <= 1) return new Set();
  const keepOpen = activeProvider && sortedProviders.includes(activeProvider)
    ? activeProvider
    : sortedProviders[0];
  return new Set(sortedProviders.filter((p) => p !== keepOpen));
}

export function renderModelSheet() {
  const mOpt = getConfigOption("model");
  const tOpt = getThoughtOption();
  const isPick = state.modelSheetMode === "pickDefault";

  if ($("modelSheetTitle")) $("modelSheetTitle").textContent = isPick ? "选择默认模型" : "选择模型";
  if ($("modelSheetSub")) {
    $("modelSheetSub").textContent = "";
    $("modelSheetSub").classList.add("hidden");
  }

  const defBar = $("defaultModelBar");
  if (defBar) {
    const defName = settings.defaultModel ? shortModelName(settings.defaultModelName || settings.defaultModel) : "跟随 OpenCode 配置";
    const defT = settings.defaultThoughtLevel ? " · " + (THOUGHT_ZH[settings.defaultThoughtLevel] || settings.defaultThoughtLevel) : "";
    if ($("defaultModelText")) $("defaultModelText").textContent = `${defName}${defT}`;
    if ($("btnSetCurrentDefault")) $("btnSetCurrentDefault").classList.toggle("hidden", isPick || !mOpt?.currentValue);
    if ($("btnClearDefault")) $("btnClearDefault").classList.toggle("hidden", !settings.defaultModel && !settings.defaultThoughtLevel);
  }

  const levelTools = $("levelTools");
  const levelList = $("levelList");
  const tOpts = tOpt?.options || [];
  const showLevels = !isPick && tOpts.length > 0;
  if (levelList && levelTools) {
    levelList.innerHTML = "";
    levelTools.classList.toggle("hidden", !showLevels);
    if (showLevels) {
      const curT = tOpt.currentValue || "";
      const cfgId = tOpt.id || "effort";
      tOpts.forEach((opt) => {
        const b = el("button", "seg-btn" + (opt.value === curT ? " active" : ""), THOUGHT_ZH[opt.value] || opt.name);
        b.type = "button";
        b.addEventListener("click", () => actions.setConfigOption(cfgId, opt.value));
        levelList.appendChild(b);
      });
    }
  }
  if ($("modelHeroCard")) {
    const hideHero = isPick && !settings.defaultModel && !settings.defaultThoughtLevel;
    $("modelHeroCard").classList.toggle("hidden", hideHero);
  }

  const mList = mOpt?.options || [];
  const providerSet = new Set();
  const allEnriched = mList.map((opt) => {
    const meta = inferModelMeta(opt);
    providerSet.add(meta.provider);
    return { opt, meta };
  });
  const sortedProviders = Array.from(providerSet).sort((a, b) => {
    const oa = PROVIDER_ORDER[a] ?? 100;
    const ob = PROVIDER_ORDER[b] ?? 100;
    return oa !== ob ? oa - ob : a.localeCompare(b);
  });

  // 动态渲染 Provider 分组 Tabs
  const groupTabs = $("modelGroupTabs");
  if (groupTabs) {
    if (state.modelGroupFilter !== "all" && !providerSet.has(state.modelGroupFilter)) {
      state.modelGroupFilter = "all";
    }
    groupTabs.innerHTML = "";
    const tabItems = [{ key: "all", label: "全部" }, ...sortedProviders.map((p) => ({ key: p, label: providerDisplayName(p) }))];
    tabItems.forEach((t) => {
      const active = (state.modelGroupFilter || "all") === t.key;
      const b = el("button", "mg-tab" + (active ? " active" : ""), t.label);
      b.type = "button";
      b.setAttribute("data-mg", t.key);
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", active ? "true" : "false");
      groupTabs.appendChild(b);
    });
  }

  const q = ($("modelSearch")?.value || "").trim().toLowerCase();
  const groupFilter = state.modelGroupFilter || "all";
  if ($("modelSearchClear")) $("modelSearchClear").classList.toggle("hidden", !q);

  const curM = isPick ? (settings.defaultModel || "") : (mOpt ? mOpt.currentValue : "");
  const curProvider = curM.includes("/") ? curM.slice(0, curM.indexOf("/")) : "";
  const collapsedSet = getCollapsedProviderSet(sortedProviders, curProvider);

  const collapseAllBtn = $("modelCollapseAll");
  if (collapseAllBtn) {
    const showCollapseAll = groupFilter === "all" && sortedProviders.length > 1 && !q;
    collapseAllBtn.classList.toggle("hidden", !showCollapseAll);
    if (showCollapseAll) {
      const anyCollapsed = sortedProviders.some((p) => collapsedSet.has(p));
      collapseAllBtn.textContent = anyCollapsed ? "全部展开" : "全部折叠";
      collapseAllBtn.setAttribute("data-action", anyCollapsed ? "expand" : "collapse");
    }
  }

  const modelList = $("modelList");
  if (!modelList) return;
  modelList.innerHTML = "";

  const filtered = allEnriched.filter(({ opt, meta }) => {
    if (groupFilter !== "all" && meta.provider !== groupFilter) return false;
    if (!q) return true;
    return opt.name.toLowerCase().includes(q)
      || opt.value.toLowerCase().includes(q)
      || providerDisplayName(meta.provider).toLowerCase().includes(q);
  });
  if ($("modelCount")) $("modelCount").textContent = String(filtered.length);

  if (!filtered.length) {
    modelList.appendChild(el("div", "sess-empty", mList.length ? "无匹配模型" : "正在加载 OpenCode 模型列表…"));
    return;
  }

  const targetProviders = groupFilter === "all" ? sortedProviders : [groupFilter];
  targetProviders.forEach((pid) => {
    const items = filtered
      .filter((x) => x.meta.provider === pid)
      .sort((a, b) => a.meta.order - b.meta.order || a.opt.name.localeCompare(b.opt.name));
    if (!items.length) return;

    const isCollapsible = groupFilter === "all" && !q;
    const isCollapsed = isCollapsible && collapsedSet.has(pid);
    const hasActive = items.some((x) => x.opt.value === curM);

    const section = el("div", "model-provider-group" + (isCollapsed ? " is-collapsed" : ""));
    if (groupFilter === "all") {
      const headBtn = el("button", "model-group-toggle" + (isCollapsed ? " collapsed" : ""));
      headBtn.type = "button";
      headBtn.setAttribute("aria-expanded", isCollapsed ? "false" : "true");

      const left = el("span", "provider-head-left");
      const pIco = el("span", "provider-ico");
      pIco.setAttribute("aria-hidden", "true");
      pIco.appendChild(buildBrandIcon(resolveProviderBrand(pid), 15));
      left.appendChild(pIco);
      left.appendChild(el("span", "provider-name", providerDisplayName(pid)));
      if (hasActive) {
        const tag = el("span", "provider-active-pill", "当前");
        left.appendChild(tag);
      }
      headBtn.appendChild(left);

      const right = el("span", "provider-head-right");
      right.appendChild(el("span", "provider-count tnum", String(items.length)));
      if (isCollapsible) {
        const chev = el("span", "provider-chev");
        chev.setAttribute("aria-hidden", "true");
        chev.innerHTML = svgIcon("chev-down", 14);
        right.appendChild(chev);
      }
      headBtn.appendChild(right);

      if (isCollapsible) {
        headBtn.addEventListener("click", () => {
          const next = new Set(getCollapsedProviderSet(sortedProviders, curProvider));
          if (next.has(pid)) next.delete(pid);
          else next.add(pid);
          settings.collapsedProviders = Array.from(next);
          saveSettings();
          renderModelSheet();
        });
      }
      section.appendChild(headBtn);
    }

    if (!isCollapsed) {
      const wrap = el("div", "model-list");
      items.forEach(({ opt, meta }) => wrap.appendChild(buildModelCard(opt, meta, opt.value === curM, isPick)));
      section.appendChild(wrap);
    }
    modelList.appendChild(section);
  });
}

function buildModelCard(opt, meta, isActive, isPick = false) {
  const isDefault = Boolean(settings.defaultModel && settings.defaultModel === opt.value);
  const row = el("div", "model-item" + (isActive ? " active" : ""));
  row.setAttribute("role", "button");
  row.tabIndex = 0;

  const avatar = el("div", "model-avatar");
  avatar.setAttribute("aria-hidden", "true");
  avatar.appendChild(buildBrandIcon(meta.brand, 18));
  row.appendChild(avatar);

  const main = el("div", "model-item-main");
  const titleRow = el("div", "model-item-title-row");
  titleRow.appendChild(el("span", "model-item-name", shortModelName(opt.name)));
  if (isDefault) titleRow.appendChild(el("span", "m-badge def", "默认"));
  if (meta.badge) titleRow.appendChild(el("span", "m-badge" + (meta.badge === "默认推荐" ? " flagship" : ""), meta.badge));
  main.appendChild(titleRow);

  const specs = el("div", "model-item-specs tnum");
  specs.appendChild(el("span", null, opt.value));
  main.appendChild(specs);
  row.appendChild(main);

  const right = el("div", "model-item-right");
  if (!isPick) {
    const pin = el("button", "model-default-pin" + (isDefault ? " is-default" : ""));
    pin.type = "button";
    pin.title = isDefault ? "取消新会话默认" : "设为新会话默认模型";
    pin.setAttribute("aria-label", pin.title);
    pin.innerHTML = svgIcon(isDefault ? "star-fill" : "star", 14);
    pin.addEventListener("click", (e) => {
      e.stopPropagation();
      if (isDefault) {
        settings.defaultModel = "";
        settings.defaultModelName = "";
        toast("已取消固定默认模型");
      } else {
        settings.defaultModel = opt.value;
        settings.defaultModelName = opt.name;
        toast("已设默认模型：" + shortModelName(opt.name));
      }
      saveSettings();
      syncSettingsUI();
      renderModelSheet();
    });
    right.appendChild(pin);
  }
  const chk = el("span", "model-check-ring");
  chk.innerHTML = svgIcon("check", 12);
  right.appendChild(chk);
  row.appendChild(right);

  const choose = () => {
    if (isPick) {
      settings.defaultModel = opt.value;
      settings.defaultModelName = opt.name;
      saveSettings();
      syncSettingsUI();
      closeSheet($("sheet"));
      toast("新会话默认模型：" + shortModelName(opt.name));
    } else {
      actions.setConfigOption("model", opt.value);
      closeSheet($("sheet"));
    }
  };
  row.addEventListener("click", choose);
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); }
  });
  return row;
}

// ---------- Providers & Usage Console Modal ----------
export function openQuotaModal() {
  renderQuotaView();
  openSheet($("consoleSheet"));
  actions.fetchQuota(false);
}

export function renderQuotaView() {
  renderConsoleQuota({
    onOpenSystem: () => {
      closeSheet($("consoleSheet"));
      openSettings("system");
    },
    onCompact: () => {
      closeSheet($("consoleSheet"));
      actions.compactSession();
    },
  });
}

// ---------- Settings Navigation ----------
function replayViewEnter(node) {
  if (!node || shouldReduceMotion()) return;
  node.classList.remove("view-enter");
  void node.offsetWidth;
  node.classList.add("view-enter");
}

export function backToSettingsHome() {
  state.settingsTab = "home";
  $("settingsHome")?.classList.remove("hidden");
  $("settingsDetail")?.classList.add("hidden");
  $("settingsBack")?.classList.add("hidden");
  if ($("settingsTitle")) $("settingsTitle").textContent = "设置";
  Object.values(SETTINGS_CATS).forEach((c) => $(c.pane)?.classList.add("hidden"));
  const scroll = document.querySelector(".settings-scroll");
  if (scroll) scroll.scrollTop = 0;
  renderSettingsAccount();
  refreshSettingsSummary();
  replayViewEnter($("settingsHome"));
}

export function openSettingsCategory(cat) {
  const cfg = SETTINGS_CATS[cat];
  if (!cfg) {
    backToSettingsHome();
    return;
  }
  state.settingsTab = cat;
  $("settingsHome")?.classList.add("hidden");
  $("settingsDetail")?.classList.remove("hidden");
  $("settingsBack")?.classList.remove("hidden");
  if ($("settingsTitle")) $("settingsTitle").textContent = cfg.title;
  Object.entries(SETTINGS_CATS).forEach(([key, item]) => {
    $(item.pane)?.classList.toggle("hidden", key !== cat);
  });
  const scroll = document.querySelector(".settings-scroll");
  if (scroll) scroll.scrollTop = 0;
  replayViewEnter($("settingsDetail"));
  if (cat === "system") {
    renderSettingsSystem();
    actions.fetchWorkspaceEnv(true);
  } else if (cat === "extensions") {
    renderSettingsExtensions();
    actions.fetchWorkspaceEnv(true);
  }
}

export function openSettings(tabName) {
  renderSettingsAccount();
  refreshSettingsSummary();
  if (tabName && SETTINGS_CATS[tabName]) openSettingsCategory(tabName);
  else backToSettingsHome();
  openSheet($("appearance"));
}

export function switchSettingsTab(tab) {
  openSettingsCategory(tab);
}

export function renderSettingsAccount() {
  const eng = state.quota?.engine;
  const ver = state.agentInfo?.version ? `v${state.agentInfo.version}` : (eng?.version || "v2");
  if ($("setAccEmail")) $("setAccEmail").textContent = "OpenCode 本地工作台";
  if ($("setAccTier")) $("setAccTier").textContent = ver;
  if ($("setAccQuotaSummary")) {
    const defM = eng?.defaultModel ? shortModelName(eng.defaultModel) : shortModelName(activeModelName());
    const chip = formatQuotaSummaryChip(state.quota);
    $("setAccQuotaSummary").textContent = chip ? `${defM} · ${chip}` : `默认模型 ${defM}`;
  }
}

export function renderSettingsExtensions() {
  const box = $("settingsExtensionsBox");
  if (!box) return;
  box.innerHTML = "";
  const env = state.env;
  if (!env) {
    box.appendChild(el("div", "c-card c-sub", "正在读取 ~/.config/opencode/opencode.json 与扩展目录…"));
    return;
  }

  // 1. MCP Servers
  const mSec = el("section", "set-group");
  const mHead = el("div", "c-section-head");
  mHead.appendChild(el("span", null, "MCP Servers"));
  mHead.appendChild(el("span", "tnum", `${(env.mcpServers || []).length} 个`));
  mSec.appendChild(mHead);
  if (!env.mcpServers?.length) {
    mSec.appendChild(el("div", "c-card c-sub", "opencode.json 中暂未配置 MCP Server"));
  } else {
    env.mcpServers.forEach((mc) => {
      const row = el("div", "c-list-row");
      const main = el("div", "c-list-main");
      main.appendChild(el("div", "c-list-title", mc.name));
      if (mc.command) main.appendChild(el("div", "c-list-desc", mc.command));
      row.appendChild(main);
      row.appendChild(el("span", "c-tag", mc.disabled ? "已禁用" : (mc.type || "MCP")));
      mSec.appendChild(row);
    });
  }
  box.appendChild(mSec);

  // 2. Permissions 权限规则
  const pSec = el("section", "set-group");
  const pHead = el("div", "c-section-head");
  pHead.appendChild(el("span", null, "安全权限规则 (Permissions)"));
  pHead.appendChild(el("span", "tnum", `${(env.permissions || []).length} 条`));
  pSec.appendChild(pHead);
  if (!env.permissions?.length) {
    pSec.appendChild(el("div", "c-card c-sub", "当前使用 OpenCode 默认权限策略"));
  } else {
    env.permissions.forEach((pm) => {
      const row = el("div", "c-list-row");
      const main = el("div", "c-list-main");
      main.appendChild(el("div", "c-list-title", `${pm.action} · ${pm.resource}`));
      row.appendChild(main);
      const eff = String(pm.effect || "ask").toLowerCase();
      const cls = eff === "allow" ? "allow" : eff === "deny" ? "deny" : "ask";
      const lbl = eff === "allow" ? "允许" : eff === "deny" ? "拒绝" : "询问";
      row.appendChild(el("span", `perm-pill ${cls}`, lbl));
      pSec.appendChild(row);
    });
  }
  box.appendChild(pSec);

  // 3. Instructions / AGENTS.md 规则文件
  const rSec = el("section", "set-group");
  rSec.appendChild(el("div", "set-group-title", "规则与指令文件（点击在侧栏阅读）"));
  if (!env.rules?.length) {
    rSec.appendChild(el("div", "c-card c-sub", "当前未发现 AGENTS.md 或 instructions 文件"));
  } else {
    env.rules.forEach((ru) => {
      const row = el("button", "c-list-row");
      row.type = "button";
      const main = el("div", "c-list-main");
      main.appendChild(el("div", "c-list-title", ru.label));
      main.appendChild(el("div", "c-list-desc tnum", `${shortWs(ru.path)} · ${fmtSize(ru.size)}`));
      row.appendChild(main);
      row.appendChild(el("span", "c-tag", ru.scope === "global" ? "全局" : ru.scope === "instruction" ? "指令" : "项目"));
      row.addEventListener("click", () => openFileViewer(ru.label, ru.path));
      rSec.appendChild(row);
    });
  }
  box.appendChild(rSec);

  // 4. Skills
  const sSec = el("section", "set-group");
  const skills = env.skills || [];
  const sHead = el("div", "c-section-head");
  sHead.appendChild(el("span", null, "已加载 Skills（点击插入命令）"));
  sHead.appendChild(el("span", "tnum", skills.length + " 个"));
  sSec.appendChild(sHead);
  if (!skills.length) {
    sSec.appendChild(el("div", "c-card c-sub", "未发现已安装技能目录"));
  } else {
    skills.slice(0, 40).forEach((sk) => {
      const row = el("button", "c-list-row");
      row.type = "button";
      const main = el("div", "c-list-main");
      main.appendChild(el("div", "c-list-title", "/" + sk.name));
      if (sk.description) main.appendChild(el("div", "c-list-desc", sk.description));
      row.appendChild(main);
      row.appendChild(el("span", "c-tag", sk.scope === "workspace" ? "项目" : sk.scope === "opencode" ? "OpenCode" : "共享"));
      row.addEventListener("click", () => {
        closeSheet($("appearance"));
        actions.insertCommandText("/" + sk.name + " ");
      });
      sSec.appendChild(row);
    });
  }
  box.appendChild(sSec);
}

export function renderSettingsSystem() {
  const box = $("settingsSystemBox");
  if (!box) return;
  box.innerHTML = "";

  // 1. OpenCode ACP Bridge Health
  const h = state.health;
  const hSec = el("section", "set-group");
  hSec.appendChild(el("div", "set-group-title", "OpenCode ACP 桥接服务"));
  const hCard = el("div", "c-card");
  if (h) {
    const hRow = el("div", "c-account-row");
    const hLeft = el("div");
    hLeft.appendChild(el("div", "c-list-title", `桥接 pid=${h.pid || "—"} · opencode pid=${h.opencode?.pid || "—"}`));
    const notifText = h.notifyEnabled === false ? "通知已关" : (h.termuxNotifyAvailable === false ? "仅网页通知" : "Android通知就绪");
    hLeft.appendChild(el("div", "c-sub tnum", `运行 ${h.uptimeSec || 0}s · 活跃回合 ${h.activeTurns || 0} · WS ${h.clients || 0} · 重启 ${h.restarts || 0}`));
    hLeft.appendChild(el("div", "c-sub", `${h.wakelockNeeded ? "活跃态" : "空闲省电"} · ${notifText}`));
    hRow.appendChild(hLeft);
    hRow.appendChild(el("span", "c-tier-pill" + (h.opencode?.alive ? " paid" : ""), h.opencode?.alive ? "在线" : "离线"));
    hCard.appendChild(hRow);
  } else {
    hCard.appendChild(el("div", "c-sub", "暂未获取到 /health 状态"));
  }
  hSec.appendChild(hCard);
  box.appendChild(hSec);

  // 2. Maintenance Actions
  const actSec = el("section", "set-group");
  actSec.appendChild(el("div", "set-group-title", "维护与诊断"));

  const row1 = el("button", "c-list-row");
  row1.type = "button";
  row1.appendChild(el("div", "c-list-main")).appendChild(el("div", "c-list-title", "刷新供应商与本地数据库统计"));
  row1.appendChild(el("span", "c-tag", "刷新"));
  row1.addEventListener("click", () => { actions.fetchQuota(true); toast("已刷新 OpenCode 统计"); });
  actSec.appendChild(row1);

  const row2 = el("button", "c-list-row");
  row2.type = "button";
  row2.appendChild(el("div", "c-list-main")).appendChild(el("div", "c-list-title", "更新缓存并重连 WebSocket"));
  row2.appendChild(el("span", "c-tag", "重连"));
  row2.addEventListener("click", () => {
    if (navigator.serviceWorker) {
      navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.update()));
    }
    actions.reconnectWs();
    toast("已触发重连与缓存校验");
  });
  actSec.appendChild(row2);

  const row3 = el("button", "c-list-row");
  row3.type = "button";
  const r3Main = el("div", "c-list-main");
  r3Main.appendChild(el("div", "c-list-title", "重启 OpenCode ACP 桥接"));
  r3Main.appendChild(el("div", "c-list-desc", "重载 opencode.json 配置或恢复进程（断连约 3 秒）"));
  row3.appendChild(r3Main);
  row3.appendChild(el("span", "c-tag", "重启"));
  row3.addEventListener("click", () => actions.restartBridge());
  actSec.appendChild(row3);
  box.appendChild(actSec);

  // 3. OpenCode ACP Capabilities
  const aSec = el("section", "set-group");
  aSec.appendChild(el("div", "set-group-title", "OpenCode ACP 协议能力"));
  const aCard = el("div", "c-card");
  const info = state.agentInfo;
  aCard.appendChild(el("div", "c-list-title", info ? `${info.name} v${info.version || ""}` : "OpenCode ACP"));
  const caps = state.agentCapabilities || {};
  const capTags = [
    caps.loadSession ? "会话恢复" : null,
    caps.promptCapabilities?.image ? "多模态识图" : null,
    caps.promptCapabilities?.embeddedContext ? "内嵌上下文" : null,
    caps.sessionCapabilities?.delete ? "会话删除" : null,
    caps.sessionCapabilities?.fork ? "会话分支" : null,
  ].filter(Boolean);
  aCard.appendChild(el("div", "c-sub", capTags.length ? "已协商能力：" + capTags.join(" · ") : "等待 ACP 握手"));
  const maxTok = activeMaxTokens();
  const used = state.usage?.used || 0;
  aCard.appendChild(el("div", "c-sub tnum", `当前上下文上限：${fmtTokens(maxTok)}（已用 ${fmtTokens(used)}）`));
  aSec.appendChild(aCard);
  box.appendChild(aSec);

  // 4. Quick Workspace Switch & Git Diff
  const env = state.env;
  const wsSec = el("section", "set-group");
  wsSec.appendChild(el("div", "set-group-title", "当前项目与 Git 变更"));
  const wsCard = el("div", "c-card");
  const brStr = env?.git?.branch ? ` (${env.git.branch})` : "";
  wsCard.appendChild(el("div", "c-list-title", (state.sessionCwd || settings.defaultCwd) + brStr));
  wsCard.appendChild(el("div", "c-sub", "Session ID：" + (state.sessionId || "—")));
  const pills = el("div", "ws-pills");
  getAllWorkspaceChoices().slice(0, 10).forEach((w) => {
    const p = el("button", "ws-pill" + (w === state.sessionCwd ? " active" : ""), shortWs(w));
    p.type = "button";
    p.addEventListener("click", () => {
      settings.defaultCwd = w;
      saveSettings();
      syncSettingsUI();
      closeSheet($("appearance"));
      actions.newSession(w);
      toast("已在 " + shortWs(w) + " 新建对话");
    });
    pills.appendChild(p);
  });
  wsCard.appendChild(pills);
  wsSec.appendChild(wsCard);

  if (env?.git?.isGit) {
    const gFiles = env.git.files || [];
    if (!gFiles.length) {
      const cleanCard = el("div", "c-card c-sub", "Git 工作区干净，无未提交变更");
      cleanCard.style.marginTop = "8px";
      wsSec.appendChild(cleanCard);
    } else {
      gFiles.forEach((f) => {
        const r = el("button", "c-list-row");
        r.type = "button";
        r.style.marginTop = "6px";
        const m = el("div", "c-list-main");
        m.appendChild(el("div", "c-list-title", f.path));
        r.appendChild(m);
        r.appendChild(el("span", "c-tag", f.status));
        r.addEventListener("click", () => openDiffViewer(state.sessionCwd || settings.defaultCwd, f.path));
        wsSec.appendChild(r);
      });
    }
  }
  box.appendChild(wsSec);
}

// ---------- Viewers & Sidebar ----------
export function openArtifactViewer(sessionId, file) {
  closeSheet($("appearance"));
  closeSheet($("consoleSheet"));
  openArtifactInSidebar(sessionId, file);
}

export function openDiffViewer(cwd, file) {
  closeSheet($("appearance"));
  closeSheet($("consoleSheet"));
  openDiffInSidebar(cwd, file);
}

export function openFileViewer(title, filePath) {
  closeSheet($("appearance"));
  closeSheet($("consoleSheet"));
  openFileInSidebar(title, filePath);
}

export function openWorkspaceSidebar() {
  openSidebar("browse");
}

// ---------- Sessions Drawer & Slash Sheet ----------
export function renderSessionFilters() {
  const box = $("sessFilters");
  if (!box) return;
  box.innerHTML = "";
  const chips = [{ key: "all", label: "全部" }];
  (state.workspaces || PRESET_WORKSPACES).forEach((w) => chips.push({ key: w, label: shortWs(w) }));
  chips.forEach((c) => {
    const b = el("button", "filter-chip" + (state.filterWs === c.key ? " active" : ""), c.label);
    b.type = "button";
    b.setAttribute("data-w", c.key);
    box.appendChild(b);
  });
}

function sessionTimeBucket(updatedAt) {
  const ts = Date.parse(updatedAt || "");
  if (Number.isNaN(ts)) return "更早";
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= startToday) return "今天";
  if (ts >= startToday - 86400000) return "昨天";
  if (ts >= startToday - 6 * 86400000) return "近 7 天";
  return "更早";
}

export function renderSessionsDrawer() {
  const listEl = $("sessList");
  if (!listEl) return;
  const q = ($("sessSearch")?.value || "").trim().toLowerCase();
  const pinnedSet = new Set(settings.pinnedSessions || []);
  const filtered = state.sessions.filter((s) => {
    if (state.filterWs !== "all") {
      const cwds = Array.isArray(s.cwds) && s.cwds.length ? s.cwds : [s.cwd];
      if (!cwds.includes(state.filterWs)) return false;
    }
    if (q) {
      const hay = `${s.title || ""} ${s.preview || ""} ${s.cwd || ""} ${s.sessionId || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if ($("sessCount")) $("sessCount").textContent = " · " + filtered.length;
  listEl.innerHTML = "";
  if (!filtered.length) {
    listEl.appendChild(el("div", "sess-empty", "暂无匹配的会话"));
    return;
  }

  const buckets = new Map();
  const order = ["置顶", "今天", "昨天", "近 7 天", "更早"];
  order.forEach((k) => buckets.set(k, []));
  filtered.forEach((s) => {
    const key = pinnedSet.has(s.sessionId) ? "置顶" : sessionTimeBucket(s.updatedAt);
    buckets.get(key).push(s);
  });

  order.forEach((groupName) => {
    const items = buckets.get(groupName);
    if (!items || !items.length) return;
    listEl.appendChild(el("div", "sess-group-label", groupName));
    items.forEach((s) => {
      const title = pickChineseSessionTitle(s.displayTitle || s.title, s.preview);
      const wrap = el("div", "drawer-item-wrap");
      const item = el("button", "drawer-item-btn" + (s.sessionId === state.sessionId ? " active" : ""));
      item.type = "button";
      item.appendChild(el("div", "drawer-item-title", title || s.sessionId.slice(0, 10)));
      if (s.preview && s.preview !== title) item.appendChild(el("div", "drawer-item-preview", s.preview));
      const meta = el("div", "drawer-item-meta");
      if (s.busy) meta.appendChild(el("span", "drawer-busy-tag", "运行中"));
      meta.appendChild(el("span", "drawer-cwd-tag", shortWs(s.cwd)));
      if (s.stepCount) meta.appendChild(el("span", "tnum", s.stepCount + "步"));
      const timeStr = s.updatedAt ? (fmtResetLocal(s.updatedAt) || String(s.updatedAt).replace("T", " ").slice(5, 16)) : "";
      if (timeStr) meta.appendChild(el("span", "tnum", timeStr));
      item.appendChild(meta);
      item.addEventListener("click", () => {
        closeSheet($("sessions"));
        actions.loadSession(s.sessionId, s.cwd, title);
      });

      const isPinned = pinnedSet.has(s.sessionId);
      const pinBtn = el("button", "drawer-pin-btn" + (isPinned ? " pinned" : ""));
      pinBtn.type = "button";
      pinBtn.title = isPinned ? "取消置顶" : "置顶会话";
      pinBtn.setAttribute("aria-label", pinBtn.title);
      pinBtn.innerHTML = svgIcon(isPinned ? "star-fill" : "star", 13);
      pinBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const cur = new Set(settings.pinnedSessions || []);
        if (cur.has(s.sessionId)) cur.delete(s.sessionId);
        else cur.add(s.sessionId);
        settings.pinnedSessions = Array.from(cur);
        saveSettings();
        renderSessionsDrawer();
      });

      const delBtn = el("button", "drawer-del-btn");
      delBtn.type = "button";
      delBtn.title = "删除会话";
      delBtn.setAttribute("aria-label", "删除会话");
      delBtn.innerHTML = svgIcon("trash", 13);
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!window.confirm(`确定删除会话「${title || s.sessionId.slice(0, 10)}」吗？`)) return;
        actions.deleteSession(s.sessionId);
      });

      const acts = el("div", "drawer-item-acts");
      acts.appendChild(pinBtn);
      acts.appendChild(delBtn);
      wrap.appendChild(item);
      wrap.appendChild(acts);
      listEl.appendChild(wrap);
    });
  });
}

export function renderSlashSheet() {
  const list = $("slashList");
  const q = ($("slashSearch")?.value || "").trim().toLowerCase();
  list.innerHTML = "";
  const cmds = state.commands?.length ? state.commands : [
    { name: "init", description: "引导初始化项目 AGENTS.md" },
    { name: "review", description: "审查代码改动（默认检查未提交变更）" },
    { name: "goal", description: "持续执行直到达成目标 [pause|resume|clear]" },
    { name: "compact", description: "压缩当前会话上下文释放空间" },
  ];
  const filtered = cmds.filter((c) =>
    !q || String(c.name || "").toLowerCase().includes(q) || String(c.description || "").toLowerCase().includes(q)
  );
  if ($("slashSub")) $("slashSub").textContent = `共 ${cmds.length} 个命令 · 点击插入输入框`;
  filtered.forEach((c) => {
    const row = el("button", "slash-item");
    row.type = "button";
    row.appendChild(el("span", "slash-cmd", "/" + c.name));
    row.appendChild(el("span", "slash-desc", c.description || ""));
    row.addEventListener("click", () => {
      closeSheet($("slash"));
      if (c.name === "compact") actions.compactSession();
      else actions.insertCommandText("/" + c.name + " ");
    });
    list.appendChild(row);
  });
}

export function openImageViewer(src) {
  if (!src) return;
  $("imgViewerImg").src = src;
  $("imgViewerSave").href = src;
  openAnimatedLayer($("imgViewer"));
}
