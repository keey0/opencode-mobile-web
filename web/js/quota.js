import { $, el, fmtTokens, getConfigOption, activeModelId, state } from "./state.js";

export const PROVIDER_LABELS = {
  "opencode-go": "OpenCode Go",
  "tencent-tokenhub": "TokenHub",
  "opencode": "OpenCode",
  "deepseek": "DeepSeek",
  "anthropic": "Anthropic",
  "openai": "OpenAI",
  "google": "Google",
  "xai": "xAI",
  "openrouter": "OpenRouter",
};

export function providerDisplayName(pid) {
  const k = String(pid || "").toLowerCase();
  return PROVIDER_LABELS[k] || pid || "其他";
}

export function quotaTone(frac) {
  if (typeof frac !== "number" || Number.isNaN(frac)) return "";
  if (frac >= 0.5) return "tone-ok";
  if (frac >= 0.2) return "tone-warn";
  return "tone-err";
}

export function fmtPct(frac) {
  if (typeof frac !== "number" || Number.isNaN(frac)) return "—";
  return Math.max(0, Math.min(100, Math.round(frac * 100))) + "%";
}

export function fmtResetCountdown(iso) {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const diff = t - Date.now();
  if (diff <= 0) return "刚刚";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return mins + "m";
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + "h";
  return Math.floor(hrs / 24) + "d";
}

export function fmtResetLocal(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "今天 " + hh + ":" + mm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function formatQuotaSummaryChip(q) {
  if (!q || !q.ok) return "";
  const parts = [];
  const s = q.stats || {};
  if (s.totalSessions) parts.push(`${s.totalSessions} 会话`);
  if (typeof s.hitRate === "number") parts.push(`命中 ${fmtPct(s.hitRate)}`);
  if (s.costUsd > 0) parts.push(`$${s.costUsd.toFixed(3)}`);
  return parts.join(" · ");
}

export function findQuotaForModel(acpModelId) {
  const id = String(acpModelId || "").toLowerCase();
  if (!id) return null;
  const maxTokens = id.includes("gemini") ? 1000000
    : id.includes("deepseek-v4") || id.includes("deepseek/v4") || id.includes("deepseek-v3.2") ? 1000000
    : id.includes("kimi") ? 262144
    : id.includes("claude") ? 200000
    : id.includes("glm-5") || id.includes("glm-4.7") ? 200000
    : id.includes("deepseek") ? 128000
    : id.includes("glm") ? 128000
    : 200000;
  return { maxTokens };
}

export function activeMaxTokens() {
  if (state.usage && state.usage.size > 0) return state.usage.size;
  if (state.usageStats && state.usageStats.contextLimit > 0) return state.usageStats.contextLimit;
  const hit = findQuotaForModel(activeModelId());
  return hit?.maxTokens || 200000;
}

export function renderConsoleQuota(hooks = {}) {
  const box = $("consolePaneQuota");
  if (!box) return;
  box.innerHTML = "";
  const q = state.quota;
  if (!q) {
    box.appendChild(el("div", "c-card", "正在读取 OpenCode 供应商与本地用量统计…"));
    return;
  }

  // 1. OpenCode 实例状态卡
  const eng = q.engine || {};
  const accSec = el("section", "c-section");
  const accHead = el("div", "c-section-head");
  accHead.appendChild(el("span", null, "OpenCode 运行实例"));
  if (q.fetchedAt) accHead.appendChild(el("span", "tnum", "更新于 " + fmtResetLocal(q.fetchedAt)));
  accSec.appendChild(accHead);

  const accCard = el("div", "c-card");
  const accRow = el("div", "c-account-row");
  const accLeft = el("div");
  accLeft.appendChild(el("div", "c-email", `OpenCode ${eng.version || "v2"}`));
  const subItems = [
    `默认模型：${eng.defaultModel || "—"}`,
    `默认 Agent：${eng.defaultAgent || "build"}`,
    eng.service4096Up ? "后台服务(4096) 在线" : "仅 ACP 运行",
  ];
  accLeft.appendChild(el("div", "c-sub", subItems.join(" · ")));
  accRow.appendChild(accLeft);
  accRow.appendChild(el("span", "c-tier-pill" + (eng.acpAlive ? " paid" : ""), eng.acpAlive ? "ACP 在线" : "重连中"));
  accCard.appendChild(accRow);

  const featParts = [
    eng.autoCompact ? "自动压缩：开" : "自动压缩：关",
    eng.snapshots ? "文件快照：开" : "文件快照：关",
    `MCP：${eng.mcpCount || 0}`,
    `权限规则：${eng.permCount || 0}`,
  ];
  accCard.appendChild(el("div", "c-sub", featParts.join(" · ")));
  accSec.appendChild(accCard);
  box.appendChild(accSec);

  // 2. 全局会话与 Token 统计
  const st = q.stats || {};
  const statSec = el("section", "c-section");
  statSec.appendChild(el("div", "c-section-head", "近期全局用量（最近 500 步）"));
  const statCard = el("div", "c-card");
  const grid = el("div", "oc-stat-grid");
  const cells = [
    ["总会话 / 今日", `${st.totalSessions || 0} / +${st.todaySessions || 0}`],
    ["已收录项目", `${st.totalProjects || 0} 个`],
    ["缓存命中率", st.hitRate != null ? fmtPct(st.hitRate) : "—"],
    ["累计输入+缓存", fmtTokens((st.inputTokens || 0) + (st.cacheReadTokens || 0))],
    ["累计输出", fmtTokens(st.outputTokens || 0)],
    ["估算费用", st.costUsd > 0 ? `$${st.costUsd.toFixed(4)}` : "$0 (订阅/免费)"],
  ];
  cells.forEach(([k, v]) => {
    const cell = el("div", "oc-stat-cell");
    cell.appendChild(el("div", "oc-stat-k", k));
    cell.appendChild(el("div", "oc-stat-v tnum", v));
    grid.appendChild(cell);
  });
  statCard.appendChild(grid);
  statSec.appendChild(statCard);
  box.appendChild(statSec);

  // 3. 当前会话上下文用量
  const maxTok = activeMaxTokens();
  const usedTok = state.usage?.used || 0;
  const ctxSec = el("section", "c-section");
  const ctxHead = el("div", "c-section-head");
  ctxHead.appendChild(el("span", null, "当前会话上下文"));
  ctxHead.appendChild(el("span", "tnum", `${fmtTokens(usedTok)} / ${fmtTokens(maxTok)}`));
  ctxSec.appendChild(ctxHead);
  const ctxCard = el("div", "c-card");
  const ctxFrac = maxTok > 0 ? Math.max(0, 1 - usedTok / maxTok) : 1;
  const ctxBar = el("div", "qbar");
  const ctxFill = el("span", "tone-accent");
  ctxFill.style.width = Math.min(100, Math.round((usedTok / Math.max(1, maxTok)) * 100)) + "%";
  ctxBar.appendChild(ctxFill);
  ctxCard.appendChild(ctxBar);
  ctxCard.appendChild(el("div", "c-sub tnum", `剩余空间约 ${fmtPct(ctxFrac)} · 支持随时执行 /compact 压缩`));
  if (typeof hooks.onCompact === "function" && state.messages.length > 0 && !state.busy) {
    const cBtn = el("button", "c-inline-action", "立即压缩当前会话上下文 (/compact)");
    cBtn.type = "button";
    cBtn.addEventListener("click", hooks.onCompact);
    ctxCard.appendChild(cBtn);
  }
  ctxSec.appendChild(ctxCard);
  box.appendChild(ctxSec);

  // 4. 已接入供应商与模型分布
  const mOpt = getConfigOption("model");
  const allModels = mOpt?.options || [];
  const provCountMap = new Map();
  allModels.forEach((opt) => {
    const pid = String(opt.value || "").includes("/") ? String(opt.value).split("/")[0] : "other";
    provCountMap.set(pid, (provCountMap.get(pid) || 0) + 1);
  });

  const usageProvMap = new Map((q.providers || []).map((p) => [p.id, p]));
  const allPids = Array.from(new Set([...usageProvMap.keys(), ...provCountMap.keys()]));
  if (allPids.length) {
    const pSec = el("section", "c-section");
    const pHead = el("div", "c-section-head");
    pHead.appendChild(el("span", null, "已接入供应商 (Providers)"));
    pHead.appendChild(el("span", "tnum", `${allPids.length} 家 · ${allModels.length} 模型`));
    pSec.appendChild(pHead);

    allPids.forEach((pid) => {
      const pu = usageProvMap.get(pid);
      const cnt = provCountMap.get(pid) || 0;
      const row = el("div", "c-model-row");
      const info = el("div", "c-model-info");
      info.appendChild(el("div", "c-model-title", providerDisplayName(pid)));
      const subParts = [];
      if (cnt) subParts.push(`${cnt} 个可用模型`);
      if (pu?.calls) subParts.push(`近期 ${pu.calls} 步`);
      if (pu?.models?.length) subParts.push(pu.models.slice(0, 2).join(", "));
      info.appendChild(el("div", "c-model-sub tnum", subParts.join(" · ") || pid));
      row.appendChild(info);

      const stat = el("div", "c-model-stat");
      if (pu) {
        const tot = (pu.input || 0) + (pu.cacheRead || 0) + (pu.output || 0);
        stat.appendChild(el("div", "model-q-pct tnum", fmtTokens(tot)));
        const hr = (pu.input + pu.cacheRead) > 0 ? pu.cacheRead / (pu.input + pu.cacheRead) : null;
        if (hr != null) stat.appendChild(el("div", "c-model-sub tnum", "命中 " + fmtPct(hr)));
      } else {
        stat.appendChild(el("div", "c-model-sub tnum", "已就绪"));
      }
      row.appendChild(stat);
      pSec.appendChild(row);
    });
    box.appendChild(pSec);
  }
}
