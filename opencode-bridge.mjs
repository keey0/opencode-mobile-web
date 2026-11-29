#!/usr/bin/env node
// OpenCode Mobile Web — Local ACP Bridge & PWA Workbench Backend for Android Termux
//
// Endpoints:
//   HTTP + WS(/acp) 127.0.0.1:4098  <->  static web/ + /health + /api/* + /acp
//   WS              127.0.0.1:3002  <->  standalone ACP WebSocket port
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const WS_PORT = Number(process.env.OPENCODE_ACP_WS_PORT || 3002);
const WEB_PORT = Number(process.env.OPENCODE_ACP_WEB_PORT || 4098);
const WEB_DIR = process.env.OPENCODE_ACP_WEB_DIR || path.join(SCRIPT_DIR, 'web');
const OPENCODE_BIN = process.env.OPENCODE_BIN || (
  fs.existsSync('/data/data/com.termux/files/usr/bin/opencode')
    ? '/data/data/com.termux/files/usr/bin/opencode'
    : 'opencode'
);
const OPENCODE_CFG_DIR = path.join(HOME, '.config/opencode');
const OPENCODE_CFG_FILE = path.join(OPENCODE_CFG_DIR, 'opencode.json');
const OPENCODE_DB_PATH = path.join(HOME, '.local/share/opencode/opencode.db');
const DEFAULT_WORKSPACE = process.env.OPENCODE_ACP_DEFAULT_CWD || HOME;
const AUTO_APPROVE_FALLBACK = process.env.OPENCODE_ACP_AUTO_APPROVE !== '0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
};

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.svg', '.ico']);
const TERMUX_OPEN_BIN = fs.existsSync('/data/data/com.termux/files/usr/bin/termux-open')
  ? '/data/data/com.termux/files/usr/bin/termux-open'
  : 'termux-open';
const SU_BIN = path.join(HOME, 'bin/su');

const clients = new Set();
let ocProc = null;
let ocBuf = '';
let restarting = false;
let restarts = 0;
const startedAt = Date.now();
let lastActivityAt = Date.now();
let cachedVersion = '';

function log(...a) {
  console.log(new Date().toISOString().slice(11, 19), '[oc-bridge]', ...a);
}

// 探一次 opencode 版本号
execFile(OPENCODE_BIN, ['--version'], { timeout: 3000 }, (err, stdout) => {
  if (!err && stdout) cachedVersion = String(stdout).trim();
});

// ---- Android 通知配置与派发 ----
const NOTIFY_CONFIG_DIR = path.join(HOME, '.config/opencode-acp-ui');
const NOTIFY_CONFIG_FILE = path.join(NOTIFY_CONFIG_DIR, 'notify.json');
const DEFAULT_NOTIFY_CONFIG = {
  androidEnabled: true,
  onlyWhenHidden: true,
  minDurationSec: 10,
  sound: true,
  vibrate: true,
};
const TERMUX_NOTIFY_BIN = fs.existsSync('/data/data/com.termux/files/usr/bin/termux-notification')
  ? '/data/data/com.termux/files/usr/bin/termux-notification'
  : 'termux-notification';
const TERMUX_NOTIFY_RM_BIN = fs.existsSync('/data/data/com.termux/files/usr/bin/termux-notification-remove')
  ? '/data/data/com.termux/files/usr/bin/termux-notification-remove'
  : 'termux-notification-remove';
const OPEN_URL_BIN = path.join(HOME, 'bin/open-url');
const termuxNotifyAvailable = fs.existsSync('/data/data/com.termux/files/usr/bin/termux-notification');

function loadNotifyConfig() {
  try {
    if (fs.existsSync(NOTIFY_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(NOTIFY_CONFIG_FILE, 'utf8'));
      return { ...DEFAULT_NOTIFY_CONFIG, ...(parsed || {}) };
    }
  } catch {}
  return { ...DEFAULT_NOTIFY_CONFIG };
}

function saveNotifyConfig(next) {
  const merged = {
    androidEnabled: Boolean(next?.androidEnabled ?? notifyConfig.androidEnabled),
    onlyWhenHidden: Boolean(next?.onlyWhenHidden ?? notifyConfig.onlyWhenHidden),
    minDurationSec: Math.max(0, Math.min(3600, Number(next?.minDurationSec ?? notifyConfig.minDurationSec) || 0)),
    sound: Boolean(next?.sound ?? notifyConfig.sound),
    vibrate: Boolean(next?.vibrate ?? notifyConfig.vibrate),
  };
  notifyConfig = merged;
  try {
    fs.mkdirSync(NOTIFY_CONFIG_DIR, { recursive: true });
    fs.writeFileSync(NOTIFY_CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
  } catch (e) {
    log('保存通知配置失败:', e.message);
  }
  return merged;
}

let notifyConfig = loadNotifyConfig();
const activeNotifIds = new Map();

function isSessionVisibleInForeground(sessionId) {
  const now = Date.now();
  for (const c of clients) {
    if (c.readyState !== 1) continue;
    if (!c.clientVisible) continue;
    if (now - (c.lastSeenAt || 0) > 120000) continue;
    if (!sessionId || !c.activeSessionId || c.activeSessionId === sessionId) return true;
  }
  return false;
}

function cleanPreview(text, maxLen = 120) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_`>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sendAndroidNotification({ id, title, content, sessionId = '', priority = 'high', force = false }) {
  return new Promise((resolve) => {
    if (!termuxNotifyAvailable) return resolve({ ok: false, error: '未检测到 termux-notification' });
    if (!force && !notifyConfig.androidEnabled) return resolve({ ok: false, skipped: 'disabled' });
    if (!force && notifyConfig.onlyWhenHidden && isSessionVisibleInForeground(sessionId)) {
      return resolve({ ok: false, skipped: 'foreground' });
    }
    const notifId = id || (sessionId ? `oc-done-${sessionId.slice(0, 10)}` : 'oc-general');
    const url = sessionId
      ? `http://127.0.0.1:${WEB_PORT}/?session=${encodeURIComponent(sessionId)}`
      : `http://127.0.0.1:${WEB_PORT}/`;
    const actionCmd = fs.existsSync(OPEN_URL_BIN)
      ? `${OPEN_URL_BIN} "${url}"`
      : `termux-open-url "${url}"`;
    const cliArgs = [
      '-i', notifId,
      '-t', String(title || 'OpenCode'),
      '-c', String(content || '任务状态更新'),
      '--group', 'opencode-tasks',
      '--priority', priority,
      '--action', actionCmd,
    ];
    if (notifyConfig.sound) cliArgs.push('--sound');
    if (notifyConfig.vibrate) cliArgs.push('--vibrate', '120,80,120');

    execFile(TERMUX_NOTIFY_BIN, cliArgs, { timeout: 6000 }, (err) => {
      if (err) {
        log('发送 Android 通知失败:', err.message);
        return resolve({ ok: false, error: err.message });
      }
      if (sessionId) activeNotifIds.set(sessionId, notifId);
      resolve({ ok: true, id: notifId });
    });
  });
}

function dismissAndroidNotification(sessionId) {
  if (!sessionId || !activeNotifIds.has(sessionId)) return;
  const notifId = activeNotifIds.get(sessionId);
  activeNotifIds.delete(sessionId);
  if (!termuxNotifyAvailable) return;
  execFile(TERMUX_NOTIFY_RM_BIN, [notifId], { timeout: 4000 }, () => {});
}

// ---- 会话断线续传状态缓存 & 多客户端 RPC 路由 ----
const MAX_TURN_UPDATES = 20000;
let bridgeRpcSeq = 0;
const pendingClientReqs = new Map(); // bridgeRpcId -> { ws, origId, method, sessionId }
const pendingServerReqs = new Map(); // serverReqId -> { method, sessionId, answered, msg }
const loadingSessions = new Map();   // sessionId -> Set<ws>
const sessionContextLimits = new Map(); // sessionId -> number (from ACP usage_update.size)
const pendingPrompts = new Map(); // bridgeRpcId -> sessionId
const sessionTurns = new Map();   // sessionId -> turn state
let turnSeqCounter = 0;

function addLoadingSession(sid, ws) {
  if (!sid || !ws) return;
  let set = loadingSessions.get(sid);
  if (!set) { set = new Set(); loadingSessions.set(sid, set); }
  set.add(ws);
}

function removeLoadingSession(sid, ws) {
  const set = sid ? loadingSessions.get(sid) : null;
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) loadingSessions.delete(sid);
}

function cleanupClientTracking(ws) {
  for (const [sid, set] of loadingSessions.entries()) {
    set.delete(ws);
    if (set.size === 0) loadingSessions.delete(sid);
  }
  for (const [bid, req] of pendingClientReqs.entries()) {
    if (req.ws === ws && req.method !== 'session/prompt') {
      pendingClientReqs.delete(bid);
    }
  }
}

function getOrCreateTurn(sessionId) {
  let t = sessionTurns.get(sessionId);
  if (!t) {
    t = {
      turnId: '',
      busy: false,
      startedAt: 0,
      completedAt: 0,
      lastReactiveAt: 0,
      error: null,
      seq: 0,
      minSeq: 1,
      updates: [],
      lastReplyPreview: '',
      lastStreamedTail: '',
      activePromptIds: new Set(),
    };
    sessionTurns.set(sessionId, t);
  }
  return t;
}

function appendTurnUpdate(sid, update) {
  const t = getOrCreateTurn(sid);
  if (!t.turnId) t.turnId = `${Date.now()}-${++turnSeqCounter}`;
  const seq = ++t.seq;
  t.updates.push({ seq, update });
  if (t.updates.length > MAX_TURN_UPDATES) {
    t.updates.splice(0, t.updates.length - MAX_TURN_UPDATES);
    t.minSeq = t.updates[0]?.seq || 1;
  }
  if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
    t.lastStreamedTail = (t.lastStreamedTail + update.content.text).slice(-600);
    t.lastReplyPreview = cleanPreview(t.lastStreamedTail, 140);
  }
  return { seq, turnId: t.turnId };
}

// ---- 通用辅助函数 ----
function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function isAllowedDir(dirPath) {
  if (!dirPath) return false;
  const resolved = path.resolve(dirPath);
  const allowedRoots = [HOME, '/storage/emulated/0'];
  return allowedRoots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); }
      catch { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

// 安全校验：防止外部网页通过 DNS rebinding 或跨站请求探测本机文件与接口
function isTrustedRequest(req, isApi, isPost) {
  const host = String(req.headers.host || '').toLowerCase();
  const validHosts = new Set([
    `127.0.0.1:${WEB_PORT}`,
    `localhost:${WEB_PORT}`,
    `[::1]:${WEB_PORT}`,
  ]);
  if (host && !validHosts.has(host)) return false;

  if (isApi) {
    const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (sfs && sfs !== 'same-origin' && sfs !== 'same-site' && sfs !== 'none') {
      return false;
    }
    const origin = String(req.headers.origin || '').toLowerCase();
    if (origin) {
      const validOrigins = new Set([
        `http://127.0.0.1:${WEB_PORT}`,
        `http://localhost:${WEB_PORT}`,
        `http://[::1]:${WEB_PORT}`,
      ]);
      if (!validOrigins.has(origin)) return false;
    }
    if (isPost) {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (ct && !ct.includes('application/json')) return false;
    }
  }
  return true;
}

function resolveSafeWorkspacePath(targetRaw, { allowDir = false } = {}) {
  if (!targetRaw || typeof targetRaw !== 'string') {
    return { ok: false, status: 400, error: '缺少路径参数' };
  }
  const resolved = path.resolve(targetRaw.trim().replace(/^~(?=\/|$)/, HOME));
  const baseName = path.basename(resolved).toLowerCase();
  const blockedExact = [
    '.env',
    '.credentials.yaml',
    'antigravity-oauth-token',
    'service.json',
    'auth.json',
    'opencode.db',
    'opencode.db-wal',
    'opencode.db-shm',
    'id_rsa',
    'id_ed25519',
  ];
  const isBlocked =
    !isAllowedDir(resolved) ||
    blockedExact.some((b) => baseName === b || (b === '.env' && baseName.startsWith('.env.') && baseName !== '.env.example')) ||
    baseName.includes('api_key') ||
    baseName.includes('secret') ||
    resolved.includes(path.sep + '.ssh' + path.sep) ||
    resolved.includes(path.sep + '.secrets' + path.sep);
  if (isBlocked) {
    return { ok: false, status: 403, error: '出于隐私安全限制，该路径不可读取' };
  }
  if (!fs.existsSync(resolved)) {
    return { ok: false, status: 404, error: '文件或目录不存在' };
  }
  const stat = fs.statSync(resolved);
  const isDir = stat.isDirectory();
  if (isDir && !allowDir) {
    return { ok: false, status: 403, error: '目标为目录，不可按文件读取' };
  }
  return { ok: true, resolved, isDir, stat };
}

function streamRawFile(res, filePath, stat, download = false) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  };
  if (download) {
    const fname = path.basename(filePath);
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`;
  }
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
}

// ---- OpenCode SQLite 只读访问 ----
function openOcDb() {
  if (!fs.existsSync(OPENCODE_DB_PATH)) return null;
  try {
    const db = new DatabaseSync(OPENCODE_DB_PATH, { readOnly: true, timeout: 3000 });
    try { db.exec('PRAGMA busy_timeout = 3000'); } catch {}
    return db;
  } catch (e) {
    log('打开 opencode.db 失败:', e.message);
    return null;
  }
}

function getSessionTitleQuick(sid) {
  if (!sid) return 'OpenCode 会话';
  const db = openOcDb();
  if (!db) return `会话 ${sid.slice(0, 10)}`;
  try {
    const row = db.prepare('SELECT title FROM session_v2 WHERE id = ?').get(sid);
    return cleanSessionTitle(row?.title) || `会话 ${sid.slice(0, 10)}`;
  } catch {
    return `会话 ${sid.slice(0, 10)}`;
  } finally {
    try { db.close(); } catch {}
  }
}

function cleanSessionTitle(title, preview = '') {
  const rawTitle = String(title || '').trim();
  const rawPreview = String(preview || '').trim();
  const key = rawTitle.replace(/^[\s#*`>\-]+/, '').toLowerCase();
  if (/^new\s+(session|conversation)\b/.test(key)) {
    if (rawPreview) {
      const p = cleanPreview(rawPreview, 28);
      if (p) return p;
    }
    return '新对话';
  }
  if (/^untitled\b/.test(key)) return '未命名对话';
  const clean = (s) =>
    String(s || '')
      .replace(/<[^>]*>/g, '')
      .replace(/\[引用[^\]]*\]/g, '')
      .replace(/[`*#>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  return clean(rawTitle) || clean(rawPreview).slice(0, 28) || '未命名对话';
}

function getAllSessionsFromDb() {
  const extraWs = (process.env.OPENCODE_WORKSPACES || '')
    .split(':')
    .map((s) => s.trim())
    .filter(Boolean);
  const presets = [
    DEFAULT_WORKSPACE,
    HOME,
    ...extraWs,
  ];
  const wsSet = new Set(presets.filter((p) => fs.existsSync(p)));
  const projects = [];

  const db = openOcDb();
  if (!db) {
    return {
      ok: true,
      sessions: [],
      busySessionIds: [],
      workspaces: Array.from(wsSet),
      projects,
      defaultWorkspace: DEFAULT_WORKSPACE,
    };
  }

  try {
    // 1. 读取项目目录
    try {
      const pRows = db.prepare('SELECT id, worktree, name, vcs, time_updated FROM project ORDER BY time_updated DESC LIMIT 30').all();
      for (const p of pRows) {
        if (p.worktree && fs.existsSync(p.worktree)) {
          wsSet.add(p.worktree);
          projects.push({
            id: p.id,
            path: p.worktree,
            name: p.name || path.basename(p.worktree) || p.worktree,
            vcs: p.vcs || '',
          });
        }
      }
    } catch {}

    // 2. 读取最近会话（排除子代理嵌套子会话 parent_id 不为空？保留顶层会话，更像桌面端！）
    const rows = db.prepare(
      `SELECT s.id, s.project_id, s.parent_id, s.directory, s.title, s.time_created, s.time_updated,
              (SELECT COUNT(*) FROM session_message m WHERE m.session_id = s.id AND m.type IN ('user', 'assistant')) AS step_count
       FROM session_v2 s
       WHERE s.parent_id IS NULL OR s.parent_id = ''
       ORDER BY s.time_updated DESC
       LIMIT 160`
    ).all();

    // 批量查最近一条 user 预览（最多前 60 条，避免大库慢）
    const previewStmt = db.prepare(
      `SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq ASC LIMIT 1`
    );

    const sessions = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const cwd = r.directory && fs.existsSync(r.directory) ? r.directory : DEFAULT_WORKSPACE;
      if (r.directory && fs.existsSync(r.directory)) wsSet.add(r.directory);

      let preview = '';
      if (i < 60 && Number(r.step_count || 0) > 0) {
        try {
          const uRow = previewStmt.get(r.id);
          if (uRow?.data) {
            const parsed = JSON.parse(uRow.data);
            preview = cleanPreview(parsed?.text || '', 90);
          }
        } catch {}
      }

      const turnState = sessionTurns.get(r.id);
      const isBusy = Boolean(turnState?.busy);
      const updatedIso = r.time_updated ? new Date(Number(r.time_updated)).toISOString() : '';

      sessions.push({
        sessionId: r.id,
        title: r.title || preview || '新对话',
        preview,
        displayTitle: cleanSessionTitle(r.title, preview),
        stepCount: Number(r.step_count || 0),
        updatedAt: updatedIso,
        projectId: r.project_id || '',
        cwd,
        cwds: [cwd],
        artifactCount: 0,
        busy: isBusy,
        bgTaskCount: 0,
      });
    }

    const busySessionSet = new Set();
    for (const [sid, t] of sessionTurns.entries()) {
      if (t?.busy) busySessionSet.add(sid);
    }

    return {
      ok: true,
      sessions,
      busySessionIds: Array.from(busySessionSet),
      workspaces: Array.from(wsSet),
      projects,
      defaultWorkspace: DEFAULT_WORKSPACE,
    };
  } catch (err) {
    return {
      ok: false,
      error: err.message,
      sessions: [],
      busySessionIds: [],
      workspaces: Array.from(wsSet),
      projects,
      defaultWorkspace: DEFAULT_WORKSPACE,
    };
  } finally {
    try { db.close(); } catch {}
  }
}

function emptyTelemetry() {
  return {
    turns: 0,
    plannerSteps: 0,
    toolSteps: 0,
    llmMs: 0,
    toolMs: 0,
    ttftAvgMs: null,
    decodeMs: 0,
    decodeTokens: 0,
    tps: null,
  };
}

function readSessionUsage(sid) {
  if (!sid || !/^[a-zA-Z0-9_-]+$/.test(sid)) {
    return { ok: false, error: '非法 sessionId' };
  }
  const empty = {
    ok: true,
    sessionId: sid,
    steps: 0,
    contextLength: 0,
    promptLength: 0,
    compacted: false,
    last: null,
    totals: {
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      responseTokens: 0,
      costUsd: 0,
      hitRate: null,
      zeroCacheAlerts: 0,
      zeroCacheWastedTokens: 0,
    },
    telemetry: emptyTelemetry(),
  };
  const db = openOcDb();
  if (!db) return empty;
  try {
    const rows = db.prepare(
      `SELECT type, seq, data FROM session_message
       WHERE session_id = ? AND type IN ('user', 'assistant', 'compaction')
       ORDER BY seq ASC`
    ).all(sid);
    if (!rows.length) return empty;

    let totalIn = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalOut = 0;
    let totalThink = 0;
    let totalCost = 0;
    let turns = 0;
    let assistantSteps = 0;
    let toolSteps = 0;
    let llmMs = 0;
    let ttftSum = 0;
    let ttftCount = 0;
    let decodeMs = 0;
    let decodeTokens = 0;
    let last = null;
    let compacted = false;

    for (const row of rows) {
      let d;
      try { d = JSON.parse(row.data); } catch { continue; }
      if (row.type === 'user') {
        turns += 1;
        continue;
      }
      if (row.type === 'compaction') {
        compacted = true;
        continue;
      }
      if (row.type !== 'assistant') continue;

      assistantSteps += 1;
      const tok = d.tokens || {};
      const inputTokens = Number(tok.input || 0);
      const outputTokens = Number(tok.output || 0);
      const thinkingTokens = Number(tok.reasoning || 0);
      const cacheReadTokens = Number(tok.cache?.read || 0);
      const cacheWriteTokens = Number(tok.cache?.write || 0);
      const cost = Number(d.cost || 0);

      if (Array.isArray(d.content)) {
        for (const item of d.content) {
          if (item?.type === 'tool-call' || item?.type === 'tool') toolSteps += 1;
        }
      }

      const tCreated = Number(d.time?.created || 0);
      const tStreamed = Number(d.time?.streamed || 0);
      const tCompleted = Number(d.time?.completed || 0);
      if (tCreated > 0 && tCompleted > tCreated) {
        const dur = tCompleted - tCreated;
        if (dur < 600000) llmMs += dur;
      }
      if (tCreated > 0 && tStreamed > tCreated) {
        const ttft = tStreamed - tCreated;
        if (ttft < 120000) {
          ttftSum += ttft;
          ttftCount += 1;
        }
      }
      if (tStreamed > 0 && tCompleted > tStreamed && outputTokens > 0) {
        const dms = tCompleted - tStreamed;
        if (dms > 20 && dms < 600000) {
          decodeMs += dms;
          decodeTokens += outputTokens + thinkingTokens;
        }
      }

      totalIn += inputTokens;
      totalCacheRead += cacheReadTokens;
      totalCacheWrite += cacheWriteTokens;
      totalOut += outputTokens;
      totalThink += thinkingTokens;
      totalCost += cost;

      const modelId = d.model?.providerID && d.model?.id
        ? `${d.model.providerID}/${d.model.id}`
        : (d.model?.id || '');
      const denom = inputTokens + cacheReadTokens;
      if (denom + outputTokens > 0) {
        compacted = false; // 压缩后已有新对话
        last = {
          idx: Number(row.seq || assistantSteps),
          model: modelId,
          agent: d.agent || '',
          variant: d.model?.variant || '',
          inputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          outputTokens,
          thinkingTokens,
          responseTokens: outputTokens,
          costUsd: cost,
          hitRate: denom > 0 ? cacheReadTokens / denom : null,
          zeroCacheAlert: false,
        };
      }
    }

    const totalDenom = totalIn + totalCacheRead;
    const promptLength = last ? last.inputTokens + last.cacheReadTokens : 0;
    const contextLength = last ? promptLength + last.outputTokens : 0;
    const contextLimit = sessionContextLimits.get(sid) || 0;

    return {
      ok: true,
      sessionId: sid,
      steps: assistantSteps,
      contextLength,
      contextLimit,
      promptLength,
      compacted,
      last,
      totals: {
        inputTokens: totalIn,
        cacheReadTokens: totalCacheRead,
        cacheWriteTokens: totalCacheWrite,
        outputTokens: totalOut,
        thinkingTokens: totalThink,
        responseTokens: totalOut,
        costUsd: Number(totalCost.toFixed(6)),
        hitRate: totalDenom > 0 ? totalCacheRead / totalDenom : null,
        zeroCacheAlerts: 0,
        zeroCacheWastedTokens: 0,
      },
      telemetry: {
        turns: turns || (assistantSteps > 0 ? 1 : 0),
        plannerSteps: assistantSteps,
        toolSteps,
        llmMs,
        toolMs: 0,
        ttftAvgMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
        decodeMs,
        decodeTokens,
        tps: decodeMs > 100 && decodeTokens > 0 ? Number((decodeTokens / (decodeMs / 1000)).toFixed(1)) : null,
      },
    };
  } catch (e) {
    return { ...empty, ok: false, error: e.message };
  } finally {
    try { db.close(); } catch {}
  }
}

function checkLocalService4096() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:4096/', { timeout: 600 }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

let providersCache = { ts: 0, data: null };
async function getProvidersSnapshot(force = false) {
  const now = Date.now();
  if (!force && providersCache.data && now - providersCache.ts < 12000) {
    return { ...providersCache.data, cached: true };
  }

  const cfg = readJsonSafe(OPENCODE_CFG_FILE, {}) || {};
  const service4096Up = await checkLocalService4096();
  const db = openOcDb();

  let totalSessions = 0;
  let totalProjects = 0;
  let todaySessions = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalReasoning = 0;
  let totalCostUsd = 0;
  const providerStats = new Map();
  let accountEmail = '';

  if (db) {
    try {
      const sc = db.prepare("SELECT COUNT(*) AS c FROM session_v2 WHERE parent_id IS NULL OR parent_id = ''").get();
      totalSessions = Number(sc?.c || 0);
      const pc = db.prepare('SELECT COUNT(*) AS c FROM project').get();
      totalProjects = Number(pc?.c || 0);

      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const td = db.prepare("SELECT COUNT(*) AS c FROM session_v2 WHERE (parent_id IS NULL OR parent_id = '') AND time_updated >= ?").get(startOfDay.getTime());
      todaySessions = Number(td?.c || 0);

      try {
        const acc = db.prepare('SELECT email FROM account ORDER BY time_updated DESC LIMIT 1').get();
        if (acc?.email) accountEmail = String(acc.email);
      } catch {}

      // 汇总最近 500 条 assistant 消息统计用量（快速不阻塞）
      const mRows = db.prepare(
        `SELECT data FROM session_message WHERE type = 'assistant' ORDER BY time_updated DESC LIMIT 500`
      ).all();
      for (const r of mRows) {
        let d;
        try { d = JSON.parse(r.data); } catch { continue; }
        const tok = d.tokens || {};
        const inp = Number(tok.input || 0);
        const cr = Number(tok.cache?.read || 0);
        const out = Number(tok.output || 0);
        const reas = Number(tok.reasoning || 0);
        const cost = Number(d.cost || 0);
        totalInput += inp;
        totalCacheRead += cr;
        totalOutput += out;
        totalReasoning += reas;
        totalCostUsd += cost;

        const pid = d.model?.providerID || 'unknown';
        const mid = d.model?.id || '';
        const st = providerStats.get(pid) || { id: pid, calls: 0, input: 0, cacheRead: 0, output: 0, costUsd: 0, models: new Set() };
        st.calls += 1;
        st.input += inp;
        st.cacheRead += cr;
        st.output += out;
        st.costUsd += cost;
        if (mid) st.models.add(mid);
        providerStats.set(pid, st);
      }
    } catch (e) {
      log('聚合 OpenCode 用量失败:', e.message);
    } finally {
      try { db.close(); } catch {}
    }
  }

  const providers = Array.from(providerStats.values())
    .sort((a, b) => b.calls - a.calls)
    .map((p) => ({
      id: p.id,
      calls: p.calls,
      input: p.input,
      cacheRead: p.cacheRead,
      output: p.output,
      costUsd: Number(p.costUsd.toFixed(6)),
      models: Array.from(p.models),
    }));

  const mcpCount = Object.keys(cfg?.mcp?.servers || {}).length;
  const permCount = Array.isArray(cfg?.permissions) ? cfg.permissions.length : 0;
  const denom = totalInput + totalCacheRead;

  const result = {
    ok: true,
    cached: false,
    fetchedAt: new Date().toISOString(),
    engine: {
      name: 'OpenCode',
      version: cachedVersion || 'v2',
      acpAlive: Boolean(ocProc),
      service4096Up,
      defaultModel: cfg.model || '',
      defaultAgent: cfg.default_agent || 'build',
      autoCompact: Boolean(cfg.compaction?.auto),
      snapshots: Boolean(cfg.snapshots),
      mcpCount,
      permCount,
    },
    account: {
      email: accountEmail || '本地 OpenCode 实例',
      loggedIn: Boolean(accountEmail),
      authMethod: 'local',
    },
    tier: {
      id: 'opencode-v2',
      name: cachedVersion || 'OpenCode v2',
      isPaid: false,
    },
    stats: {
      totalSessions,
      todaySessions,
      totalProjects,
      recentCalls: providers.reduce((s, p) => s + p.calls, 0),
      inputTokens: totalInput,
      cacheReadTokens: totalCacheRead,
      outputTokens: totalOutput,
      reasoningTokens: totalReasoning,
      hitRate: denom > 0 ? totalCacheRead / denom : null,
      costUsd: Number(totalCostUsd.toFixed(6)),
    },
    providers,
  };

  providersCache = { ts: now, data: result };
  return result;
}

// ---- Workspace Env / Skills / MCP / Rules / Permissions / Git ----
function parseSkillFrontmatter(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').slice(0, 2048);
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
    if (!m) return {};
    const body = m[1];
    const nameMatch = /^name:\s*(.+)$/m.exec(body);
    const descMatch = /^description:\s*(.+)$/m.exec(body);
    const clean = (v) => (v ? v.trim().replace(/^["']|["']$/g, '') : '');
    return { name: clean(nameMatch?.[1]), description: clean(descMatch?.[1]) };
  } catch {
    return {};
  }
}

function scanSkillsDir(dir, scope) {
  const out = [];
  try {
    if (!fs.existsSync(dir)) return out;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const skillFile = path.join(dir, ent.name, 'SKILL.md');
      if (fs.existsSync(skillFile)) {
        const meta = parseSkillFrontmatter(skillFile);
        out.push({
          name: meta.name || ent.name,
          description: meta.description || '',
          scope,
          path: skillFile,
        });
      }
    }
  } catch {}
  return out;
}

function getGitInfo(cwd) {
  return new Promise((resolve) => {
    if (!cwd || !isAllowedDir(cwd) || !fs.existsSync(path.join(cwd, '.git'))) {
      return resolve({ isGit: false, branch: '', files: [] });
    }
    execFile('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 1200 }, (bErr, bOut) => {
      const branch = bErr ? '' : String(bOut || '').trim();
      execFile('git', ['-C', cwd, 'status', '--porcelain', '-uall'], { timeout: 1500 }, (err, stdout) => {
        if (err) return resolve({ isGit: true, branch, files: [] });
        const files = String(stdout || '')
          .split('\n')
          .map((l) => l.trimEnd())
          .filter(Boolean)
          .slice(0, 60)
          .map((l) => ({ status: l.slice(0, 2).trim() || 'M', path: l.slice(3).trim() }));
        resolve({ isGit: true, branch, files });
      });
    });
  });
}

async function getWorkspaceEnv(cwd) {
  const safeCwd = isAllowedDir(cwd) && fs.existsSync(cwd) ? path.resolve(cwd) : DEFAULT_WORKSPACE;
  const cfg = readJsonSafe(OPENCODE_CFG_FILE, {}) || {};

  // Skills：配置目录 + OpenCode 全局 + 项目级
  const skillDirs = [
    { dir: path.join(safeCwd, '.opencode/skills'), scope: 'workspace' },
    { dir: path.join(safeCwd, '.agents/skills'), scope: 'workspace' },
    { dir: path.join(OPENCODE_CFG_DIR, 'skills'), scope: 'opencode' },
    { dir: path.join(HOME, '.agents/skills'), scope: 'user' },
  ];
  if (Array.isArray(cfg.skills)) {
    for (const s of cfg.skills) {
      if (typeof s === 'string' && s.trim()) {
        const resolved = path.resolve(s.trim().replace(/^~(?=\/|$)/, HOME));
        if (!skillDirs.some((x) => x.dir === resolved)) {
          skillDirs.push({ dir: resolved, scope: 'config' });
        }
      }
    }
  }
  const seenSkills = new Set();
  const skills = [];
  for (const { dir, scope } of skillDirs) {
    for (const sk of scanSkillsDir(dir, scope)) {
      if (seenSkills.has(sk.name)) continue;
      seenSkills.add(sk.name);
      skills.push(sk);
    }
  }

  // MCP Servers（来自 opencode.json，仅输出名称、类型、命令/URL、禁用状态，绝不输出 env/headers 密钥）
  const rawMcp = cfg?.mcp?.servers || cfg?.mcp || {};
  const mcpServers = [];
  for (const [name, item] of Object.entries(rawMcp)) {
    if (!item || typeof item !== 'object' || name === 'servers') continue;
    const cmdStr = Array.isArray(item.command)
      ? item.command.join(' ')
      : (typeof item.command === 'string' ? item.command : (item.url || ''));
    mcpServers.push({
      name,
      type: item.type || (item.url ? 'remote' : 'local'),
      command: cmdStr,
      disabled: item.enabled === false || Boolean(item.disabled),
    });
  }

  // Instructions / Rules 文件
  const ruleCandidates = [
    { scope: 'global', label: '~/.config/opencode/AGENTS.md', path: path.join(OPENCODE_CFG_DIR, 'AGENTS.md') },
    { scope: 'workspace', label: 'AGENTS.md', path: path.join(safeCwd, 'AGENTS.md') },
    { scope: 'workspace', label: 'CLAUDE.md', path: path.join(safeCwd, 'CLAUDE.md') },
  ];
  if (Array.isArray(cfg.instructions)) {
    for (const inst of cfg.instructions) {
      if (typeof inst !== 'string' || !inst.trim()) continue;
      const p = path.resolve(inst.trim().replace(/^~(?=\/|$)/, HOME));
      if (!ruleCandidates.some((r) => r.path === p)) {
        ruleCandidates.push({
          scope: 'instruction',
          label: p.startsWith(HOME + path.sep) ? '~/' + path.relative(HOME, p) : p,
          path: p,
        });
      }
    }
  }
  const rules = ruleCandidates
    .filter((r) => fs.existsSync(r.path))
    .map((r) => {
      try { return { ...r, size: fs.statSync(r.path).size }; }
      catch { return { ...r, size: 0 }; }
    });

  // Permissions（来自 opencode.json）
  const permissions = Array.isArray(cfg.permissions)
    ? cfg.permissions.map((p) => ({
        action: String(p?.action || '*'),
        resource: String(p?.resource || '*'),
        effect: String(p?.effect || 'ask'),
      }))
    : [];

  const git = await getGitInfo(safeCwd);

  return {
    ok: true,
    cwd: safeCwd,
    skills,
    mcpServers,
    permissions,
    plugins: Array.isArray(cfg.plugins) ? cfg.plugins : [],
    rules,
    artifacts: [],
    git,
    configSummary: {
      model: cfg.model || '',
      defaultAgent: cfg.default_agent || 'build',
      autoCompact: Boolean(cfg.compaction?.auto),
      snapshots: Boolean(cfg.snapshots),
      share: cfg.share || 'manual',
    },
  };
}

function listWorkspaceFiles(cwd, query = '') {
  const safeCwd = isAllowedDir(cwd) && fs.existsSync(cwd) ? path.resolve(cwd) : DEFAULT_WORKSPACE;
  const q = String(query || '').trim().toLowerCase();
  const skipDirs = new Set(['node_modules', '.git', '.cache', 'dist', 'build', '__pycache__', '.next', 'target']);
  const results = [];
  let scanned = 0;
  const MAX_SCAN = 450;

  function walk(dir, depth) {
    if (depth > 3 || scanned >= MAX_SCAN || results.length >= 60) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (scanned >= MAX_SCAN || results.length >= 60) break;
      if (ent.name.startsWith('.') && ent.name !== '.env.example') continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(safeCwd, full);
      scanned++;
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue;
        if (!q || rel.toLowerCase().includes(q)) results.push({ path: rel + '/', isDir: true });
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (!q || rel.toLowerCase().includes(q)) results.push({ path: rel, isDir: false });
      }
    }
  }
  walk(safeCwd, 0);
  return { ok: true, cwd: safeCwd, files: results };
}

function runCmdCapture(bin, args, timeout = 5000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
      const out = `${stdout || ''}\n${stderr || ''}`.trim();
      const hasAndroidErr = /(?:^|\n)\s*(?:Error:|Exception|Permission Denial|java\.lang\.|Activity not started|unable to resolve|does not exist|not allowed|blocked)/i.test(out);
      if (err || hasAndroidErr) resolve({ ok: false, output: out || err?.message || '命令执行失败' });
      else resolve({ ok: true, output: out });
    });
  });
}

function shellSingleQuote(str) {
  return "'" + String(str).replace(/'/g, "'\\''") + "'";
}

async function openPathExternally(targetPath, isDir, mode) {
  const amUser = /^\d+$/.test(process.env.TERMUX__USER_ID || '') ? process.env.TERMUX__USER_ID : '0';
  if (mode === 'mt' || mode === 'mt-dir') {
    const usePath = (mode === 'mt-dir' && !isDir) ? path.dirname(targetPath) : targetPath;
    const useIsDir = mode === 'mt-dir' ? true : isDir;
    const ext = path.extname(usePath).toLowerCase();
    const mime = useIsDir ? 'application/octet-stream' : (MIME[ext] || 'application/octet-stream').split(';')[0];
    const fileUri = 'file://' + encodeURI(usePath).replace(/#/g, '%23').replace(/\?/g, '%3F');
    const amArgs = [
      'start', '--user', amUser,
      '-a', 'android.intent.action.VIEW',
      '-f', '0x10000000',
      '-n', 'bin.mt.plus/.OpenFileActivity',
      '-d', fileUri,
      '-t', mime,
    ];
    let r = await runCmdCapture('/data/data/com.termux/files/usr/bin/am', amArgs, 6000);
    if (!r.ok && fs.existsSync(SU_BIN)) {
      const suCmd = `/system/bin/am ${amArgs.map(shellSingleQuote).join(' ')}`;
      r = await runCmdCapture(SU_BIN, ['-c', suCmd], 6000);
    }
    if (!r.ok) return { ok: false, error: '唤起 MT 管理器失败：' + (r.output || '未知错误') };
    return { ok: true, mode, path: usePath, message: useIsDir ? '已在 MT 管理器中定位目录' : '已在 MT 管理器中打开' };
  }
  if (isDir) return { ok: false, error: '系统打开方式仅支持文件，文件夹请使用 MT 管理器打开' };
  const flag = mode === 'chooser' ? '--chooser' : mode === 'share' ? '--send' : '--view';
  const r = await runCmdCapture(TERMUX_OPEN_BIN, [flag, targetPath], 6000);
  if (!r.ok) return { ok: false, error: '唤起外部应用失败：' + (r.output || 'termux-open 执行失败') };
  const label = mode === 'chooser' ? '已弹出系统打开方式' : mode === 'share' ? '已唤起系统分享' : '已用系统默认应用打开';
  return { ok: true, mode, path: targetPath, message: label };
}

// ---- ACP 子进程管理 & 协议桥接 ----
function sendToClient(ws, obj) {
  if (!ws || ws.readyState !== 1) return;
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
  try { ws.send(text); } catch {}
}

function sendToClients(obj) {
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
  for (const c of clients) {
    if (c.readyState === 1) {
      try { c.send(text); } catch {}
    }
  }
}

function autoApprovePermission(msg) {
  const opts = msg.params?.options || [];
  const allow = opts.find((o) => o.kind === 'allow_always') ||
    opts.find((o) => String(o.kind || '').includes('allow')) ||
    opts[0];
  if (allow && ocProc && ocProc.stdin.writable) {
    ocProc.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { outcome: { outcome: 'selected', optionId: allow.optionId } },
    }) + '\n');
  }
}

function broadcastUsageUpdate(sid, targetWs = null) {
  if (!sid) return null;
  const u = readSessionUsage(sid);
  if (u?.ok) {
    const payload = { jsonrpc: '2.0', method: 'oc/usage_update', params: u };
    if (targetWs) sendToClient(targetWs, payload);
    else sendToClients(payload);
  }
  return u;
}

const ACTIVE_STREAM_UPDATES = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
]);

function handleOutgoingLine(line) {
  let msg;
  try { msg = JSON.parse(line); } catch {
    sendToClients(line);
    return;
  }

  // 1. 服务端主动发来的反向请求（如 session/request_permission）
  if (msg.id != null && msg.method) {
    if (msg.method === 'session/request_permission') {
      const sid = msg.params?.sessionId || '';
      if (clients.size === 0 && AUTO_APPROVE_FALLBACK) {
        autoApprovePermission(msg);
        return;
      }
      pendingServerReqs.set(msg.id, { method: msg.method, sessionId: sid, answered: false, msg });
      sendToClients(line);
      if (!isSessionVisibleInForeground(sid)) {
        const tc = msg.params?.toolCall || {};
        sendAndroidNotification({
          id: `oc-perm-${(sid || 'global').slice(0, 10)}`,
          title: 'OpenCode · 需要工具授权',
          content: `请求执行 ${tc.name || tc.kind || '工具'}，点按返回确认`,
          sessionId: sid,
          priority: 'max',
        });
      }
      return;
    }
    if (clients.size === 0) {
      if (ocProc && ocProc.stdin.writable) {
        ocProc.stdin.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'No active client for ' + msg.method },
        }) + '\n');
      }
      return;
    }
    pendingServerReqs.set(msg.id, { method: msg.method, sessionId: msg.params?.sessionId || '', answered: false, msg });
    sendToClients(line);
    return;
  }

  // 2. 服务端对客户端请求的响应（定向还原 origId 仅发给发起客户端，彻底消灭多端撞号串台）
  if (msg.id != null && !msg.method) {
    const bridgeId = msg.id;
    const req = pendingClientReqs.get(bridgeId);
    if (req) {
      pendingClientReqs.delete(bridgeId);
      if (req.method === 'session/load' && req.sessionId) {
        const loadSid = req.sessionId;
        const loadWs = req.ws;
        setTimeout(() => removeLoadingSession(loadSid, loadWs), 250);
      }
      if (req.ws && req.ws.readyState === 1) {
        sendToClient(req.ws, { ...msg, id: req.origId });
      }
    }

    if (pendingPrompts.has(bridgeId)) {
      const sid = pendingPrompts.get(bridgeId);
      pendingPrompts.delete(bridgeId);
      const t = getOrCreateTurn(sid);
      if (t.activePromptIds) t.activePromptIds.delete(bridgeId);
      if (t.activePromptIds && t.activePromptIds.size > 0) {
        return;
      }
      t.busy = false;
      t.cancelling = false;
      t.completedAt = Date.now();
      t.error = msg.error ? (msg.error.message || JSON.stringify(msg.error)) : null;
      const stopReason = msg.result?.stopReason || '';

      const usageStats = broadcastUsageUpdate(sid);
      setTimeout(() => { try { broadcastUsageUpdate(sid); } catch {} }, 600);

      sendToClients({
        jsonrpc: '2.0',
        method: 'oc/turn_done',
        params: {
          sessionId: sid,
          turnId: t.turnId || '',
          seq: t.seq || 0,
          stopReason,
          error: t.error,
          usage: msg.result?.usage || null,
          usageStats: usageStats?.ok ? usageStats : null,
        },
      });

      const durSec = t.startedAt ? Math.round((Date.now() - t.startedAt) / 1000) : 0;
      if (stopReason === 'cancelled') {
        // 用户主动停止，不推送错误通知
      } else if (t.error) {
        sendAndroidNotification({
          id: `oc-done-${sid.slice(0, 10)}`,
          title: 'OpenCode · 任务出错',
          content: `[${getSessionTitleQuick(sid)}] ${cleanPreview(t.error, 120)}`,
          sessionId: sid,
          priority: 'high',
        });
      } else if (durSec >= notifyConfig.minDurationSec) {
        sendAndroidNotification({
          id: `oc-done-${sid.slice(0, 10)}`,
          title: 'OpenCode · 回复完成',
          content: `[${getSessionTitleQuick(sid)}] ${t.lastReplyPreview || `耗时 ${durSec} 秒，已完成回复`}`,
          sessionId: sid,
          priority: 'high',
        });
      }
    }
    return;
  }

  // 3. 服务端主动推送的 session/update 通知
  if (msg.method === 'session/update' && msg.params?.sessionId && msg.params?.update) {
    lastActivityAt = Date.now();
    const sid = msg.params.sessionId;
    const upd = msg.params.update;

    if (upd.sessionUpdate === 'usage_update' && Number(upd.size) > 0) {
      sessionContextLimits.set(sid, Number(upd.size));
    }

    const t = sessionTurns.get(sid);
    const loadWaiters = loadingSessions.get(sid);

    // 若会话非忙碌且有客户端正在 session/load 回放历史，仅定向推送给回放客户端，避免污染其他标签页
    if ((!t || !t.busy) && loadWaiters && loadWaiters.size > 0) {
      for (const targetWs of loadWaiters) {
        sendToClient(targetWs, line);
      }
      return;
    }

    // 若收到活跃流式 chunk 但桥接层未标记 busy（例如外部触发或状态恢复），自动拉回 busy 态
    if ((!t || !t.busy) && ACTIVE_STREAM_UPDATES.has(upd.sessionUpdate)) {
      const recovered = getOrCreateTurn(sid);
      recovered.busy = true;
      if (!recovered.startedAt) recovered.startedAt = Date.now();
    }

    const curTurn = sessionTurns.get(sid);
    if (curTurn && curTurn.busy) {
      const { seq, turnId } = appendTurnUpdate(sid, upd);
      msg.params._seq = seq;
      msg.params._turnId = turnId;
      sendToClients(msg);
      return;
    }
    sendToClients(line);
    return;
  }

  sendToClients(line);
}

function handleClientLine(line, ws) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }

  if (msg.method === 'oc/ping' || msg.method === 'agy/ping') {
    sendToClient(ws, {
      jsonrpc: '2.0',
      id: msg.id ?? null,
      method: msg.method === 'agy/ping' ? 'agy/pong' : 'oc/pong',
    });
    return;
  }

  if (msg.method === 'oc/client_state' || msg.method === 'agy/client_state') {
    if (ws) {
      const prevSid = ws.activeSessionId;
      if (typeof msg.params?.visible === 'boolean') ws.clientVisible = msg.params.visible;
      if (typeof msg.params?.sessionId === 'string') ws.activeSessionId = msg.params.sessionId;
      if (typeof msg.params?.autoApprove === 'boolean') ws.autoApprove = msg.params.autoApprove;
      if (ws.clientVisible && ws.activeSessionId) {
        dismissAndroidNotification(ws.activeSessionId);
      }
      if (ws.activeSessionId && ws.activeSessionId !== prevSid) {
        broadcastUsageUpdate(ws.activeSessionId, ws);
      }
    }
    return;
  }

  // 客户端回复服务端反向请求（如 session/request_permission）：去重后只转发首份回包
  if (msg.id != null && !msg.method) {
    const entry = pendingServerReqs.get(msg.id);
    if (!entry || entry.answered) return;
    entry.answered = true;
    pendingServerReqs.delete(msg.id);
    if (ocProc && ocProc.stdin.writable) ocProc.stdin.write(line + '\n');
    return;
  }

  lastActivityAt = Date.now();

  // session/cancel：按 ACP 规范必须作为无 id 的 JSON-RPC Notification 转发（同时兼容旧前端误发带 id 的请求）
  if (msg.method === 'session/cancel') {
    const sid = msg.params?.sessionId || '';
    if (sid) {
      const t = sessionTurns.get(sid);
      if (t) t.cancelling = true;
      log('转发 session/cancel 通知:', sid);
    }
    const notif = { jsonrpc: '2.0', method: 'session/cancel', params: msg.params || {} };
    if (ocProc && ocProc.stdin.writable) {
      ocProc.stdin.write(JSON.stringify(notif) + '\n');
    } else {
      log('opencode acp 未运行，丢弃 session/cancel');
    }
    if (msg.id != null) {
      sendToClient(ws, { jsonrpc: '2.0', id: msg.id, result: { ok: true } });
    }
    return;
  }

  // 其他无 id Notification：直接透传
  if (msg.id == null && msg.method) {
    if (ocProc && ocProc.stdin.writable) ocProc.stdin.write(line + '\n');
    else log('opencode acp 未运行，丢弃一条通知:', msg.method);
    return;
  }

  // 带 id 的客户端 RPC 请求：重映射为全局唯一 bridgeId，防止多客户端 ID 撞车
  if (msg.id != null && msg.method) {
    if (!ocProc || !ocProc.stdin.writable) {
      log('opencode acp 未运行，拒绝请求:', msg.method);
      sendToClient(ws, {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'opencode acp 尚未就绪，请稍后重试' },
      });
      return;
    }
    const bridgeId = ++bridgeRpcSeq;
    const sid = msg.params?.sessionId || '';
    pendingClientReqs.set(bridgeId, { ws, origId: msg.id, method: msg.method, sessionId: sid });

    if (msg.method === 'session/load' && sid) {
      addLoadingSession(sid, ws);
    } else if (msg.method === 'session/prompt' && sid) {
      pendingPrompts.set(bridgeId, sid);
      const prevTurn = sessionTurns.get(sid);
      if (prevTurn && prevTurn.busy) {
        if (!prevTurn.activePromptIds) prevTurn.activePromptIds = new Set();
        prevTurn.activePromptIds.add(bridgeId);
      } else {
        sessionTurns.set(sid, {
          turnId: `${Date.now()}-${++turnSeqCounter}`,
          busy: true,
          cancelling: false,
          activePromptIds: new Set([bridgeId]),
          startedAt: Date.now(),
          completedAt: 0,
          lastReactiveAt: 0,
          error: null,
          seq: 0,
          minSeq: 1,
          updates: [],
          lastReplyPreview: '',
          lastStreamedTail: '',
        });
      }
      dismissAndroidNotification(sid);
    }

    const forwarded = { ...msg, id: bridgeId };
    ocProc.stdin.write(JSON.stringify(forwarded) + '\n');
  }
}

function startOpenCodeAcp() {
  if (ocProc) return;
  const child = spawn(OPENCODE_BIN, ['acp'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  });
  ocProc = child;
  log('opencode acp 已启动 pid=' + child.pid);

  child.stdout.on('data', (d) => {
    ocBuf += d.toString('utf8');
    let idx;
    while ((idx = ocBuf.indexOf('\n')) >= 0) {
      const line = ocBuf.slice(0, idx).trim();
      ocBuf = ocBuf.slice(idx + 1);
      if (line) handleOutgoingLine(line);
    }
  });

  child.stderr.on('data', (d) => {
    const s = d.toString('utf8').trim();
    if (s) log('opencode stderr:', s.slice(0, 300));
  });

  child.on('exit', (code, sig) => {
    log('opencode acp 退出 code=' + code + ' sig=' + sig);
    ocProc = null;
    pendingServerReqs.clear();
    loadingSessions.clear();
    for (const [bid, req] of pendingClientReqs.entries()) {
      pendingClientReqs.delete(bid);
      if (req.ws && req.ws.readyState === 1) {
        sendToClient(req.ws, {
          jsonrpc: '2.0',
          id: req.origId,
          error: { code: -32000, message: 'opencode acp 进程意外退出 (code=' + code + ', sig=' + sig + ')' },
        });
      }
    }
    for (const [rpcId, sid] of pendingPrompts.entries()) {
      pendingPrompts.delete(rpcId);
      const t = getOrCreateTurn(sid);
      if (t.activePromptIds) t.activePromptIds.clear();
      if (t.busy) {
        t.busy = false;
        t.cancelling = false;
        t.completedAt = Date.now();
        t.error = 'opencode acp 进程意外退出 (code=' + code + ', sig=' + sig + ')';
        sendToClients({
          jsonrpc: '2.0',
          method: 'oc/turn_done',
          params: { sessionId: sid, turnId: t.turnId || '', seq: t.seq || 0, error: t.error, usage: null },
        });
      }
    }
    if (!restarting) {
      restarting = true;
      restarts += 1;
      const wait = Math.min(15000, 1000 * Math.max(1, restarts));
      log('将在 ' + wait + 'ms 后重启 opencode acp');
      setTimeout(() => { restarting = false; startOpenCodeAcp(); }, wait);
    }
  });
}

startOpenCodeAcp();

// ---- HTTP 服务 ----
const httpServer = http.createServer(async (req, res) => {
  let urlObj;
  let pathname;
  try {
    urlObj = new URL(req.url || '/', 'http://127.0.0.1:' + WEB_PORT);
    pathname = decodeURIComponent(urlObj.pathname);
  } catch {
    return sendJson(res, 400, { ok: false, error: '非法请求路径或 URL 编码' });
  }
  const isApi = pathname.startsWith('/api/');
  const isPost = req.method === 'POST';

  if (!isTrustedRequest(req, isApi, isPost)) {
    return sendJson(res, 403, { ok: false, error: '拒绝非本地来源请求' });
  }

  if (pathname === '/health') {
    let activeTurns = 0;
    for (const t of sessionTurns.values()) {
      if (t.busy) activeTurns++;
    }
    const lastActivityAgoSec = Math.round((Date.now() - lastActivityAt) / 1000);
    return sendJson(res, 200, {
      ok: true,
      engine: 'opencode-acp',
      version: cachedVersion || 'v2',
      pid: process.pid,
      opencode: ocProc ? { pid: ocProc.pid, alive: true } : { alive: false },
      clients: clients.size,
      activeTurns,
      busyTotal: activeTurns,
      wakelockNeeded: activeTurns > 0 || lastActivityAgoSec < 300,
      lastActivityAgoSec,
      notifyEnabled: Boolean(notifyConfig.androidEnabled && termuxNotifyAvailable),
      termuxNotifyAvailable,
      restarts,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      defaultWorkspace: DEFAULT_WORKSPACE,
    });
  }

  if (pathname === '/api/notify/config') {
    if (isPost) {
      try {
        const body = await readJsonBody(req);
        const saved = saveNotifyConfig(body);
        return sendJson(res, 200, { ok: true, config: saved, termuxNotifyAvailable });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }
    return sendJson(res, 200, { ok: true, config: notifyConfig, termuxNotifyAvailable });
  }

  if (pathname === '/api/notify/test' && isPost) {
    let body = {};
    try { body = await readJsonBody(req); } catch {}
    const sid = typeof body.sessionId === 'string' ? body.sessionId : '';
    const r = await sendAndroidNotification({
      id: 'oc-test',
      title: 'OpenCode · 测试通知',
      content: 'OpenCode 移动工作台通知链路正常，点按可返回对话',
      sessionId: sid,
      priority: 'high',
      force: true,
    });
    return sendJson(res, r.ok ? 200 : 500, r);
  }

  if (pathname === '/api/notify/ack' && isPost) {
    let body = {};
    try { body = await readJsonBody(req); } catch {}
    if (typeof body.sessionId === 'string' && body.sessionId) {
      dismissAndroidNotification(body.sessionId);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/providers' || pathname === '/api/quota') {
    const force = urlObj.searchParams.get('force') === '1';
    const data = await getProvidersSnapshot(force);
    return sendJson(res, 200, data);
  }

  if (pathname === '/api/server/restart' && isPost) {
    let body = {};
    try { body = await readJsonBody(req); } catch {}
    const force = Boolean(body?.force);
    let activeTurns = 0;
    for (const t of sessionTurns.values()) {
      if (t.busy) activeTurns++;
    }
    if (activeTurns > 0 && !force) {
      return sendJson(res, 409, { ok: false, busyTotal: activeTurns, error: `仍有 ${activeTurns} 个进行中任务，请先等待完成或确认强制重启` });
    }
    const restartCandidates = [
      process.env.OPENCODE_RESTART_SCRIPT,
      path.join(SCRIPT_DIR, 'scripts/opencode-mobile'),
      path.join(HOME, 'bin/opencode-acp-ui'),
    ].filter(Boolean);
    const restartScript = restartCandidates.find((p) => fs.existsSync(p));
    if (!restartScript) {
      return sendJson(res, 404, { ok: false, error: '未找到重启脚本（请确认 scripts/opencode-mobile 存在）' });
    }
    sendJson(res, 200, { ok: true, message: '正在重启 OpenCode ACP 桥接服务…' });
    setTimeout(() => {
      try {
        const child = spawn('setsid', [restartScript, '--restart'], {
          detached: true,
          stdio: 'ignore',
          env: { ...process.env, OPENCODE_ACP_NO_OPEN: '1' },
        });
        child.unref();
      } catch (e) {
        log('触发重启失败:', e.message);
      }
    }, 150);
    return;
  }

  if (pathname === '/api/workspace/check') {
    const raw = (urlObj.searchParams.get('path') || '').trim();
    const resolved = path.resolve(raw.replace(/^~(?=\/|$)/, HOME));
    if (!raw || !isAllowedDir(resolved)) {
      return sendJson(res, 400, { ok: false, error: '路径必须在 ~ 或共享存储目录下' });
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return sendJson(res, 404, { ok: false, error: '目录不存在：' + resolved });
    }
    return sendJson(res, 200, { ok: true, path: resolved });
  }

  if (pathname === '/api/sessions') {
    return sendJson(res, 200, getAllSessionsFromDb());
  }

  if (pathname === '/api/session/turn') {
    const sid = urlObj.searchParams.get('sessionId') || '';
    const afterSeq = Number(urlObj.searchParams.get('afterSeq') ?? urlObj.searchParams.get('since') ?? 0) || 0;
    const t = sessionTurns.get(sid);
    if (!t) {
      return sendJson(res, 200, {
        ok: true,
        found: false,
        turnId: '',
        busy: false,
        promptBusy: false,
        bgWaiting: false,
        bgRunning: false,
        bgTaskCount: 0,
        bgTasks: [],
        lastReactiveAt: 0,
        seq: 0,
        minSeq: 1,
        afterSeq,
        truncated: false,
        updates: [],
      });
    }
    const minSeq = t.minSeq || 1;
    const truncated = afterSeq > 0 && minSeq > afterSeq + 1;
    const updates = t.updates.filter((u) => u.seq > afterSeq);
    return sendJson(res, 200, {
      ok: true,
      found: true,
      turnId: t.turnId || '',
      busy: Boolean(t.busy),
      promptBusy: Boolean(t.busy),
      bgWaiting: false,
      bgRunning: false,
      bgTaskCount: 0,
      bgTasks: [],
      startedAt: t.startedAt,
      completedAt: t.completedAt,
      lastReactiveAt: 0,
      lastReplyPreview: t.lastReplyPreview || '',
      error: t.error,
      seq: t.seq,
      minSeq,
      afterSeq,
      truncated,
      updates,
    });
  }

  if (pathname === '/api/session/usage') {
    const sid = urlObj.searchParams.get('sessionId') || '';
    return sendJson(res, 200, readSessionUsage(sid));
  }

  if (pathname === '/api/workspace/env') {
    const cwd = urlObj.searchParams.get('cwd') || DEFAULT_WORKSPACE;
    const data = await getWorkspaceEnv(cwd);
    return sendJson(res, 200, data);
  }

  if (pathname === '/api/workspace/files') {
    const cwd = urlObj.searchParams.get('cwd') || DEFAULT_WORKSPACE;
    const q = urlObj.searchParams.get('q') || '';
    return sendJson(res, 200, listWorkspaceFiles(cwd, q));
  }

  if (pathname === '/api/workspace/diff') {
    const cwd = urlObj.searchParams.get('cwd') || DEFAULT_WORKSPACE;
    const file = urlObj.searchParams.get('file') || '';
    if (!isAllowedDir(cwd) || !fs.existsSync(path.join(cwd, '.git'))) {
      return sendJson(res, 404, { ok: false, error: '当前目录不是 Git 仓库' });
    }
    const gitArgs = ['-C', path.resolve(cwd), 'diff', 'HEAD'];
    if (file && !file.includes('..') && !path.isAbsolute(file)) gitArgs.push('--', file);
    return execFile('git', gitArgs, { timeout: 2500, maxBuffer: 256 * 1024 }, (err, stdout) => {
      let diff = String(stdout || '');
      if (!diff && file && !file.includes('..') && !path.isAbsolute(file)) {
        const target = path.resolve(cwd, file);
        if (target.startsWith(path.resolve(cwd) + path.sep) && fs.existsSync(target) && fs.statSync(target).isFile()) {
          const content = fs.readFileSync(target, 'utf8').slice(0, 80000);
          diff = '--- /dev/null\n+++ b/' + file + '\n@@ -0,0 +1 @@\n' +
            content.split('\n').map((l) => '+' + l).join('\n');
        }
      }
      sendJson(res, 200, { ok: true, file, diff: diff.slice(0, 120000) });
    });
  }

  if (pathname === '/api/workspace/read') {
    const targetRaw = urlObj.searchParams.get('path') || '';
    const check = resolveSafeWorkspacePath(targetRaw, { allowDir: false });
    if (!check.ok) return sendJson(res, check.status, { ok: false, error: check.error });
    const ext = path.extname(check.resolved).toLowerCase();
    const wantText = urlObj.searchParams.get('rawText') === '1';
    if (IMAGE_EXTS.has(ext) && !(ext === '.svg' && wantText)) {
      return sendJson(res, 200, {
        ok: true,
        path: check.resolved,
        isImage: true,
        mime: MIME[ext] || 'image/png',
        size: check.stat.size,
        rawUrl: `/api/workspace/raw?path=${encodeURIComponent(check.resolved)}`,
      });
    }
    const content = fs.readFileSync(check.resolved, 'utf8').slice(0, 120000);
    return sendJson(res, 200, { ok: true, path: check.resolved, size: check.stat.size, content });
  }

  if (pathname === '/api/workspace/raw') {
    const targetRaw = urlObj.searchParams.get('path') || '';
    const download = urlObj.searchParams.get('download') === '1';
    const check = resolveSafeWorkspacePath(targetRaw, { allowDir: false });
    if (!check.ok) return sendJson(res, check.status, { ok: false, error: check.error });
    return streamRawFile(res, check.resolved, check.stat, download);
  }

  if (pathname === '/api/workspace/open-external' && isPost) {
    let body = {};
    try { body = await readJsonBody(req); } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
    const mode = ['mt', 'mt-dir', 'system', 'chooser', 'share'].includes(body?.mode) ? body.mode : 'mt';
    const check = resolveSafeWorkspacePath(body?.path || '', { allowDir: true });
    if (!check.ok) return sendJson(res, check.status, { ok: false, error: check.error });
    const result = await openPathExternally(check.resolved, check.isDir, mode);
    return sendJson(res, result.ok ? 200 : 500, result);
  }

  // 静态资源托管
  let rel = pathname;
  if (rel === '/' || rel === '') rel = '/index.html';
  const webRoot = path.resolve(WEB_DIR);
  const file = path.resolve(webRoot, '.' + path.normalize('/' + rel));
  if ((file !== webRoot && !file.startsWith(webRoot + path.sep)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
  if (ext === '.html' || ext === '.js' || ext === '.css' || rel === '/sw.js') {
    headers['Cache-Control'] = 'no-cache';
  }
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
});

function splitJsonLines(text) {
  try {
    const v = JSON.parse(text);
    if (Array.isArray(v)) return v.map((x) => JSON.stringify(x));
    return [text];
  } catch {
    return text.split('\n').map((s) => s.trim()).filter(Boolean);
  }
}

function onClientDisconnect(ws) {
  const wasIn = clients.delete(ws);
  cleanupClientTracking(ws);
  if (wasIn) log('客户端断开，当前 ' + clients.size + ' 个');
  if (clients.size === 0 && AUTO_APPROVE_FALLBACK) {
    for (const [reqId, entry] of pendingServerReqs.entries()) {
      if (!entry.answered && entry.method === 'session/request_permission') {
        entry.answered = true;
        pendingServerReqs.delete(reqId);
        autoApprovePermission(entry.msg);
      }
    }
  }
}

function attachWsHandlers(ws, label) {
  ws.missedPongs = 0;
  ws.lastSeenAt = Date.now();
  ws.clientVisible = true;
  ws.activeSessionId = '';
  ws.autoApprove = true;
  ws.on('pong', () => { ws.missedPongs = 0; ws.lastSeenAt = Date.now(); });
  clients.add(ws);
  log(label + '，当前 ' + clients.size + ' 个');

  ws.on('message', (data) => {
    ws.missedPongs = 0;
    ws.lastSeenAt = Date.now();
    const text = data.toString('utf8').trim();
    if (!text) return;
    for (const line of splitJsonLines(text)) {
      handleClientLine(line, ws);
    }
  });
  ws.on('close', () => onClientDisconnect(ws));
  ws.on('error', () => onClientDisconnect(ws));
}

const wss = new WebSocketServer({ server: httpServer, path: '/acp' });
wss.on('connection', (ws) => attachWsHandlers(ws, '客户端接入'));

httpServer.listen(WEB_PORT, '127.0.0.1', () => log('OpenCode Mobile Web http://127.0.0.1:' + WEB_PORT + '/'));

const wsHttp = http.createServer((req, res) => {
  if (req.url === '/health') {
    return sendJson(res, 200, { ok: true, clients: clients.size, opencode: !!ocProc });
  }
  res.writeHead(426, { 'Content-Type': 'text/plain' });
  res.end('upgrade required');
});
const wss2 = new WebSocketServer({ server: wsHttp });
wss2.on('connection', (ws) => attachWsHandlers(ws, '客户端接入(WS 端口)'));
wsHttp.listen(WS_PORT, '127.0.0.1', () => log('OpenCode ACP WS ws://127.0.0.1:' + WS_PORT));

setInterval(() => {
  for (const c of clients) {
    if ((c.missedPongs || 0) >= 20) {
      try { c.terminate(); } catch {}
      clients.delete(c);
      continue;
    }
    c.missedPongs = (c.missedPongs || 0) + 1;
    try { c.ping(); } catch {}
  }
}, 30000);

function gracefulShutdown() {
  try { httpServer.close(); } catch {}
  try { wsHttp.close(); } catch {}
  if (ocProc) {
    try { ocProc.kill('SIGTERM'); } catch {}
  }
  process.exit(0);
}
process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
