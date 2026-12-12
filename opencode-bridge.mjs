#!/usr/bin/env node
// OpenCode Mobile Web：轻量静态托管 + 透明反代（零第三方依赖，纯内置模块）
// 静态：OCM_DIST_DIR -> http://OCM_HOST:OCM_PORT
// 反代：/api, /api/*, /auth, /auth/*, /openapi.json -> 上游 OpenCode 服务
// 安全红线：绝不打印 password / Authorization；autoAuth 仅在回环地址生效。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';
import { createThinkTranslator } from '/data/data/com.termux/files/home/agent-ui/think-translator.mjs';

const VERSION = 'v2.2.5';

const HOST = process.env.OCM_HOST || '127.0.0.1';
const PORT = Number.parseInt(process.env.OCM_PORT || '4100', 10);
const DIST_DIR = path.resolve(
  process.env.OCM_DIST_DIR || path.join(import.meta.dirname, 'web'),
);
const SERVICE_JSON = path.resolve(
  process.env.OCM_SERVICE_JSON || '/data/data/com.termux/files/home/.local/state/opencode/service.json',
);
const UPSTREAM_OVERRIDE = process.env.OCM_UPSTREAM || '';
const AUTO_AUTH_RAW = process.env.OCM_AUTO_AUTH ?? '1';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const IS_LOOPBACK = LOOPBACK_HOSTS.has(HOST);

// 安全红线：非回环绑定强制关闭自动注入
const AUTO_AUTH_REQUESTED = !['0', 'false', 'no', 'off'].includes(String(AUTO_AUTH_RAW).toLowerCase());
const AUTO_AUTH = AUTO_AUTH_REQUESTED && IS_LOOPBACK;

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.htm', '.svg', '.json', '.map', '.webmanifest', '.txt']);
const NO_CACHE_FILES = new Set(['index.html', 'sw.js', 'registerSW.js']);

function log(...args) {
  // 注意：调用方只允许传入不含敏感值的字段
  console.log(new Date().toISOString(), ...args);
}

const translator = createThinkTranslator({
  log: (...args) => log('[translate]', ...args),
});
const TRANSLATE_BODY_LIMIT = 256 * 1024;

async function handleTranslateRoute(req, res, pathname) {
  if (pathname === '/_ocm/translate/config') {
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req, 8 * 1024);
        const saved = translator.saveConfig(body);
        return sendJson(res, 200, { ok: true, config: saved, status: translator.getStatus() });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message || 'bad_request' });
      }
    }
    return sendJson(res, 200, { ok: true, config: translator.getConfig(), status: translator.getStatus() });
  }

  if (pathname === '/_ocm/translate/think' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, TRANSLATE_BODY_LIMIT);
      const r = await translator.translateSingle({
        text: body?.text || '',
        kind: body?.kind === 'tool' ? 'tool' : 'think',
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : 'ocm',
        live: Boolean(body?.live),
        cacheOnly: Boolean(body?.cacheOnly),
        priority: Number(body?.priority ?? (body?.kind === 'tool' ? 4 : 30)) || 20,
        broadcastOnDone: false,
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message || 'bad_request' });
    }
  }

  if (pathname === '/_ocm/translate/pause' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 8 * 1024).catch(() => ({}));
      const r = translator.cancelQueued({
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '',
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message || 'bad_request' });
    }
  }

  if (pathname === '/_ocm/translate/stream' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req, TRANSLATE_BODY_LIMIT);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message || 'bad_request' });
    }
    const ac = new AbortController();
    const abortOnDisconnect = () => {
      if (!res.writableEnded && !ac.signal.aborted) ac.abort();
    };
    res.on('close', abortOnDisconnect);
    if (res.destroyed || req.socket?.destroyed) abortOnDisconnect();
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const emit = (obj) => {
      if (res.writableEnded || res.destroyed) return;
      try { res.write(JSON.stringify(obj) + '\n'); } catch {}
    };
    try {
      const r = await translator.streamTranslateSegment({
        text: body?.text || '',
        contextZh: typeof body?.contextZh === 'string' ? body.contextZh : '',
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : 'ocm',
        signal: ac.signal,
        onDelta: (delta) => emit({ delta }),
      });
      emit({ done: true, ...r });
    } catch (e) {
      emit({ done: true, ok: false, error: e.message || 'stream_error' });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return;
  }

  if (pathname === '/_ocm/translate/cache-put' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, TRANSLATE_BODY_LIMIT);
      const r = translator.saveFinalizedTranslation({
        kind: body?.kind === 'tool' ? 'tool' : 'think',
        text: body?.text || '',
        translation: body?.translation || '',
        latencyMs: Number(body?.latencyMs || 0),
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId : 'ocm',
        broadcastOnDone: false,
      });
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message || 'bad_request' });
    }
  }

  return sendJson(res, 404, { ok: false, error: 'not_found' });
}

/* ---------------- 上游解析与鉴权 ---------------- */

function readServiceJson() {
  try {
    const raw = fs.readFileSync(SERVICE_JSON, 'utf8');
    const data = JSON.parse(raw);
    return typeof data === 'object' && data ? data : null;
  } catch {
    return null;
  }
}

function resolveUpstream() {
  // 每次请求动态解析：OCM_UPSTREAM 优先，其次 service.json.url，最后回退 4096
  let urlStr = UPSTREAM_OVERRIDE;
  if (!urlStr) {
    const svc = readServiceJson();
    if (svc && typeof svc.url === 'string' && svc.url.trim()) urlStr = svc.url.trim();
  }
  if (!urlStr) urlStr = 'http://127.0.0.1:4096';
  try {
    const u = new URL(urlStr);
    return {
      href: urlStr,
      protocol: u.protocol,
      hostname: u.hostname.replace(/^\[|\]$/g, ''),
      port: u.port || (u.protocol === 'https:' ? '443' : '80'),
      hostHeader: u.host,
    };
  } catch {
    return {
      href: 'http://127.0.0.1:4096',
      protocol: 'http:',
      hostname: '127.0.0.1',
      port: '4096',
      hostHeader: '127.0.0.1:4096',
    };
  }
}

// 读取 service.json 里的 password，构造 Basic 头（仅内存，绝不外泄）
function buildBasicAuthHeader() {
  if (!AUTO_AUTH) return null;
  const svc = readServiceJson();
  const pw = svc && typeof svc.password === 'string' ? svc.password : '';
  if (!pw) return null;
  return 'Basic ' + Buffer.from('opencode:' + pw, 'utf8').toString('base64');
}

function shouldInjectAuth(headers) {
  if (!AUTO_AUTH) return false;
  if (headers['authorization']) return false; // 已带凭证，不覆盖
  return true;
}

function buildUpstreamHeaders(reqHeaders, upstream) {
  const out = {};
  for (const [k, v] of Object.entries(reqHeaders)) {
    const lk = k.toLowerCase();
    if (HOP_BY_HOP.has(lk)) continue;
    if (lk === 'host') continue;
    out[k] = v;
  }
  out.host = upstream.hostHeader;
  if (shouldInjectAuth(reqHeaders)) {
    const auth = buildBasicAuthHeader();
    if (auth) out.authorization = auth;
  }
  return out;
}

/* ---------------- 反代 ---------------- */

const PROXY_PREFIXES = ['/api', '/auth'];
function isProxyPath(pathname) {
  if (pathname === '/openapi.json') return true;
  for (const p of PROXY_PREFIXES) {
    if (pathname === p || pathname.startsWith(p + '/')) return true;
  }
  return false;
}

function proxyHttp(req, res) {
  const upstream = resolveUpstream();
  if (upstream.protocol !== 'http:') {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('上游仅支持 http://（当前配置非 http）\n');
    return;
  }

  req.socket.setNoDelay(true);

  const headers = buildUpstreamHeaders(req.headers, upstream);
  const proxyReq = http.request(
    {
      host: upstream.hostname,
      port: upstream.port,
      method: req.method,
      path: req.url,
      headers,
      agent: false,
    },
    (proxyRes) => {
      const outHeaders = {};
      for (const [k, v] of Object.entries(proxyRes.headers)) {
        if (HOP_BY_HOP.has(k.toLowerCase())) continue;
        outHeaders[k] = v;
      }
      try {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.statusMessage, outHeaders);
        // SSE / 流式：立即冲刷响应头，绝不缓冲
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
      } catch {
        proxyRes.destroy();
        return;
      }
      res.socket?.setNoDelay(true);
      proxyRes.pipe(res);
      proxyRes.on('error', () => {
        try {
          res.destroy();
        } catch {}
      });
    },
  );

  proxyReq.on('error', (err) => {
    if (res.headersSent) {
      try {
        res.destroy();
      } catch {}
      return;
    }
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('上游 OpenCode 服务不可达：' + err.code + '\n');
  });

  // 客户端断开 -> 终止上游请求，避免连接泄漏
  res.on('close', () => {
    if (!res.writableEnded) proxyReq.destroy();
  });
  req.on('aborted', () => proxyReq.destroy());
  req.on('error', () => proxyReq.destroy());

  req.pipe(proxyReq);
}

// WebSocket / Upgrade 透明桥接（raw TCP）
function proxyUpgrade(req, socket, head) {
  const upstream = resolveUpstream();
  if (upstream.protocol !== 'http:') {
    socket.destroy();
    return;
  }

  socket.setNoDelay(true);

  const headers = buildUpstreamHeaders(req.headers, upstream);
  headers.connection = 'Upgrade';
  if (req.headers.upgrade) headers.upgrade = req.headers.upgrade;

  let headText = `${req.method} ${req.url} HTTP/1.1\r\n`;
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headText += `${k}: ${item}\r\n`;
    } else {
      headText += `${k}: ${v}\r\n`;
    }
  }
  headText += '\r\n';

  const upstreamSocket = net.connect(
    { host: upstream.hostname, port: Number(upstream.port) },
    () => {
      upstreamSocket.setNoDelay(true);
      upstreamSocket.write(headText);
      if (head && head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    },
  );

  const teardown = () => {
    upstreamSocket.destroy();
    socket.destroy();
  };
  upstreamSocket.on('error', teardown);
  socket.on('error', teardown);
  socket.on('close', () => upstreamSocket.destroy());
  upstreamSocket.on('close', () => socket.destroy());
}

/* ---------------- 静态资源 ---------------- */

function sendText(res, code, text, extraHeaders) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(code, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': body.length,
    ...extraHeaders,
  });
  res.end(body);
}

/* ---------------- 本地配置：自动压缩阈值 ---------------- */

const OPENCODE_CONFIG = path.resolve(
  process.env.OCM_OPENCODE_CONFIG || '/data/data/com.termux/files/home/.config/opencode/opencode.json',
);
const COMPACT_DEFAULT_PCT = 45;
const COMPACT_MIN_PCT = 15;
const COMPACT_MAX_PCT = 95;
const COMPACT_BODY_LIMIT = 8 * 1024;

function clampThresholdPct(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return COMPACT_DEFAULT_PCT;
  return Math.min(COMPACT_MAX_PCT, Math.max(COMPACT_MIN_PCT, n));
}

// buffer 是「保留给压缩的上下文占比」，所以触发阈值 = 100 - buffer 百分比。
function thresholdFromBuffer(buffer) {
  if (typeof buffer === 'string') {
    const match = buffer.trim().match(/^(\d+(?:\.\d+)?)%$/);
    if (match) return clampThresholdPct(100 - Number(match[1]));
  }
  return COMPACT_DEFAULT_PCT;
}

function readOpenCodeConfig() {
  const raw = fs.readFileSync(OPENCODE_CONFIG, 'utf8');
  const doc = JSON.parse(raw);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('配置根节点不是对象');
  return doc;
}

function compactConfigResponse(doc) {
  const compaction = doc.compaction && typeof doc.compaction === 'object' ? doc.compaction : {};
  const rawBuffer = compaction.buffer ?? null;
  const keepTokens = Number.isFinite(compaction.keep?.tokens) ? compaction.keep.tokens : 0;
  return {
    enabled: compaction.auto !== false,
    thresholdPct: thresholdFromBuffer(rawBuffer),
    rawBuffer,
    keepTokens,
  };
}

function sendJson(res, code, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number.parseInt(req.headers['content-length'] || '', 10);
    if (Number.isFinite(declared) && declared > limit) {
      const err = new Error('请求体超过 8KB');
      err.statusCode = 413;
      reject(err);
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (message, statusCode) => {
      if (settled) return;
      settled = true;
      const err = new Error(message);
      err.statusCode = statusCode;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail('请求体超过 8KB', 413);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const err = new Error('请求体不是合法 JSON');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', (err) => fail(err.message || '读取请求体失败', 400));
  });
}

// 原子写：同目录临时文件 + rename，避免半截文件被 4096 热加载读到。
function writeOpenCodeConfig(doc) {
  const text = JSON.stringify(doc, null, 2) + '\n';
  const tmp = `${OPENCODE_CONFIG}.ocm-${process.pid}-${Date.now()}.tmp`;
  let mode;
  try {
    mode = fs.statSync(OPENCODE_CONFIG).mode;
  } catch {}
  try {
    fs.writeFileSync(tmp, text, mode ? { encoding: 'utf8', mode } : 'utf8');
    fs.renameSync(tmp, OPENCODE_CONFIG);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}

async function reloadUpstreamLocation() {
  if (process.env.OCM_SKIP_UPSTREAM_RELOAD === '1') return false;
  const upstream = resolveUpstream();
  const headers = {};
  const auth = buildBasicAuthHeader();
  if (auth) headers.authorization = auth;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(`${upstream.href.replace(/\/+$/, '')}/api/location/reload`, {
      method: 'POST',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);
    return resp.ok;
  } catch {
    return false;
  }
}

function handleCompactConfig(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    try {
      const doc = readOpenCodeConfig();
      const payload = { ok: true, ...compactConfigResponse(doc) };
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end();
        return;
      }
      sendJson(res, 200, payload);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : '读取配置失败' });
    }
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'GET, HEAD, POST', 'content-type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed\n');
    return;
  }

  readJsonBody(req, COMPACT_BODY_LIMIT)
    .then(async (input) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        sendJson(res, 400, { ok: false, error: '请求体必须是 JSON 对象' });
        return;
      }
      const doc = readOpenCodeConfig();
      const compaction = doc.compaction && typeof doc.compaction === 'object' ? doc.compaction : {};
      const pct =
        input.thresholdPct === undefined ? compactConfigResponse(doc).thresholdPct : clampThresholdPct(input.thresholdPct);
      if (input.enabled !== undefined) compaction.auto = Boolean(input.enabled);
      compaction.buffer = `${100 - pct}%`;
      doc.compaction = compaction;
      writeOpenCodeConfig(doc);
      const reloaded = await reloadUpstreamLocation();
      const saved = compactConfigResponse(doc);
      sendJson(res, 200, { ok: true, enabled: saved.enabled, thresholdPct: saved.thresholdPct, rawBuffer: saved.rawBuffer, reloaded });
    })
    .catch((err) => {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      sendJson(res, status, { ok: false, error: err instanceof Error ? err.message : '写入配置失败' });
    });
}

function notBuiltPage() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>OpenCode Mobile Web 尚未构建</title>
<style>body{font-family:system-ui,sans-serif;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#0f1115;color:#e6e6e6}main{max-width:32rem;padding:2rem;line-height:1.7}code{background:#1c2029;padding:.15rem .4rem;border-radius:4px}</style>
</head><body><main>
<h1>前端尚未构建</h1>
<p>静态目录 <code>${DIST_DIR}</code> 中找不到 <code>index.html</code>。</p>
<p>服务本身已就绪。请先在前端仓库执行构建，把产物放到该目录后刷新本页。</p>
<p>健康检查：<code>/healthz</code></p>
</main></body></html>`;
}

function safeResolve(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const rel = decoded.replace(/^\/+/, '');
  const target = path.resolve(DIST_DIR, rel);
  if (target !== DIST_DIR && !target.startsWith(DIST_DIR + path.sep)) return null;
  return target;
}

function statFile(p) {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function cacheControlFor(relPath) {
  const base = path.basename(relPath);
  if (relPath.split(path.sep).includes('_assets')) return 'public, max-age=31536000, immutable';
  if (NO_CACHE_FILES.has(base)) return 'no-cache';
  return 'public, max-age=3600';
}

function serveFile(req, res, filePath, relPath) {
  const st = statFile(filePath);
  if (!st) return false;
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const headers = {
    'content-type': type,
    'cache-control': cacheControlFor(relPath),
    'last-modified': st.mtime.toUTCString(),
    'x-content-type-options': 'nosniff',
  };
  const isHead = req.method === 'HEAD';

  // index.html 动态注入休眠自唤醒脚本（跳过预压缩文件以保证注入生效）
  if (relPath === 'index.html') {
    let html;
    try {
      html = fs.readFileSync(filePath, 'utf8');
    } catch {
      return false;
    }
    if (!html.includes('/_ocm/wake-client.js')) {
      const tag = '<script src="/_ocm/wake-client.js" defer></script>';
      html = html.includes('</body>') ? html.replace('</body>', `${tag}</body>`) : html + tag;
    }
    const raw = Buffer.from(html, 'utf8');
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (/\bgzip\b/.test(acceptEnc)) {
      const gz = zlib.gzipSync(raw, { level: 6 });
      headers['content-encoding'] = 'gzip';
      headers['content-length'] = gz.length;
      headers.vary = 'Accept-Encoding';
      res.writeHead(200, headers);
      if (isHead) return res.end(), true;
      res.end(gz);
      return true;
    }
    headers['content-length'] = raw.length;
    res.writeHead(200, headers);
    if (isHead) return res.end(), true;
    res.end(raw);
    return true;
  }

  // 预压缩明文透传（.br 优先于 .gz）
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (COMPRESSIBLE.has(ext)) {
    if (/\bbr\b/.test(acceptEnc)) {
      const brPath = filePath + '.br';
      const brSt = statFile(brPath);
      if (brSt) {
        headers['content-encoding'] = 'br';
        headers['content-length'] = brSt.size;
        headers.vary = 'Accept-Encoding';
        res.writeHead(200, headers);
        if (isHead) return res.end(), true;
        fs.createReadStream(brPath).pipe(res);
        return true;
      }
    }
    if (/\bgzip\b/.test(acceptEnc)) {
      const gzPath = filePath + '.gz';
      const gzSt = statFile(gzPath);
      if (gzSt) {
        headers['content-encoding'] = 'gzip';
        headers['content-length'] = gzSt.size;
        headers.vary = 'Accept-Encoding';
        res.writeHead(200, headers);
        if (isHead) return res.end(), true;
        fs.createReadStream(gzPath).pipe(res);
        return true;
      }
      // 轻量 gzip（>1KB 才值得）
      if (st.size > 1024) {
        let buf;
        try {
          buf = fs.readFileSync(filePath);
        } catch {
          return false;
        }
        const gz = zlib.gzipSync(buf, { level: 6 });
        headers['content-encoding'] = 'gzip';
        headers['content-length'] = gz.length;
        headers.vary = 'Accept-Encoding';
        res.writeHead(200, headers);
        if (isHead) return res.end(), true;
        res.end(gz);
        return true;
      }
    }
  }

  headers['content-length'] = st.size;
  res.writeHead(200, headers);
  if (isHead) {
    res.end();
    return true;
  }
  fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
  return true;
}

function checkUpstreamTcp(upstream, timeoutMs = 500) {
  return new Promise((resolve) => {
    let settled = false;
    let sock;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { sock?.destroy(); } catch {}
      resolve(ok);
    };
    try {
      sock = net.createConnection({ host: upstream.hostname, port: Number(upstream.port) || 4096 });
    } catch {
      return resolve(false);
    }
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

function wakeClientJs() {
  return `(() => {
  if (window.__ocmWakeInit) return;
  window.__ocmWakeInit = true;
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/_ocm/wake-sw.js', { scope: '/' }).catch(() => {});
  }
  const WAKE_URI = 'intent://wake?service=opencode#Intent;scheme=panelwidget;package=com.termux.panelwidget;end';
  let banner = null;
  let polling = null;
  let wasDown = false;
  let failCount = 0;

  function ensureBanner() {
    if (banner) return banner;
    const style = document.createElement('style');
    style.textContent = [
      '#ocm-wake-banner{position:fixed;top:calc(env(safe-area-inset-top,0px) + 10px);left:50%;transform:translateX(-50%);',
      'z-index:2147483000;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 24px);',
      'padding:8px 10px 8px 14px;border-radius:999px;background:rgba(28,24,22,0.92);color:#f7f3ee;',
      'border:1px solid rgba(255,255,255,0.14);box-shadow:0 8px 28px rgba(0,0,0,0.28);',
      'backdrop-filter:blur(12px);font:500 13px/1.3 system-ui,-apple-system,sans-serif;}',
      '#ocm-wake-banner[hidden]{display:none!important;}',
      '#ocm-wake-banner .ocm-wt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '#ocm-wake-banner .ocm-wb,#ocm-wake-banner .ocm-wr{flex:none;height:30px;padding:0 12px;border-radius:999px;',
      'display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;text-decoration:none;cursor:pointer;border:0;}',
      '#ocm-wake-banner .ocm-wb{background:#d94e34;color:#fff;}',
      '#ocm-wake-banner .ocm-wr{background:rgba(255,255,255,0.12);color:#f7f3ee;}',
    ].join('');
    document.head.appendChild(style);
    const el = document.createElement('div');
    el.id = 'ocm-wake-banner';
    el.hidden = true;
    el.innerHTML = '<span class="ocm-wt">OpenCode 后台已休眠</span>'
      + '<a class="ocm-wb" href="' + WAKE_URI + '">一键唤醒</a>'
      + '<button class="ocm-wr" type="button">重连</button>';
    el.querySelector('.ocm-wb').addEventListener('click', () => {
      el.querySelector('.ocm-wt').textContent = '正在唤醒后台，就绪后自动刷新…';
      startFastPoll();
    });
    el.querySelector('.ocm-wr').addEventListener('click', () => checkNow(true));
    document.body.appendChild(el);
    banner = el;
    return el;
  }

  function showBanner(msg) {
    const el = ensureBanner();
    el.querySelector('.ocm-wt').textContent = msg || 'OpenCode 后台已休眠';
    el.hidden = false;
    wasDown = true;
  }

  function hideBanner() {
    if (banner) banner.hidden = true;
  }

  async function probeAll() {
    try {
      const r1 = await fetch('/healthz', { cache: 'no-store' });
      if (!r1.ok) return false;
      const r2 = await fetch('/_ocm/upstream-health', { cache: 'no-store' });
      if (!r2.ok) return false;
      const j2 = await r2.json();
      return Boolean(j2 && j2.ok);
    } catch {
      return false;
    }
  }

  async function checkNow(manual) {
    if (document.visibilityState !== 'visible' && !manual) return;
    const ok = await probeAll();
    if (ok) {
      failCount = 0;
      if (wasDown) {
        wasDown = false;
        hideBanner();
        location.reload();
      }
    } else {
      failCount++;
      if (manual || failCount >= 2) {
        showBanner('OpenCode 后台已休眠');
      }
    }
  }

  function startFastPoll() {
    if (polling) clearInterval(polling);
    let n = 0;
    polling = setInterval(async () => {
      n++;
      if (n > 20) { clearInterval(polling); polling = null; return; }
      if (document.hidden) return;
      if (await probeAll()) {
        clearInterval(polling);
        polling = null;
        location.reload();
      }
    }, 1200);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      failCount = 1;
      checkNow(false);
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') checkNow(false);
  }, 15000);
})();
`;
}

function wakeSwJs() {
  const wakeUri = 'intent://wake?service=opencode#Intent;scheme=panelwidget;package=com.termux.panelwidget;end';
  const offlineHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>OpenCode 已休眠</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;
font-family:system-ui,-apple-system,sans-serif;background:#f7f2eb;color:#1e1b18}
@media(prefers-color-scheme:dark){body{background:#141210;color:#f3ede4}.card{background:#1e1b18!important;border-color:rgba(255,255,255,.1)!important}}
.card{width:100%;max-width:360px;padding:28px 22px;border-radius:22px;background:#fffaf3;
border:1px solid rgba(30,27,24,.1);box-shadow:0 16px 40px rgba(0,0,0,.1);text-align:center}
h1{margin:0 0 8px;font-size:20px}
p{margin:0 0 22px;font-size:14px;opacity:.75;line-height:1.55}
.btn{display:flex;align-items:center;justify-content:center;height:46px;border-radius:999px;
background:#d94e34;color:#fff;font-size:15px;font-weight:600;text-decoration:none;margin-bottom:10px}
.sub{display:flex;align-items:center;justify-content:center;width:100%;height:42px;border-radius:999px;
background:transparent;border:1px solid rgba(128,128,128,.28);color:inherit;font-size:14px;cursor:pointer}
.hint{margin-top:14px;font-size:12px;opacity:.6}
</style></head><body><main class="card">
<h1>OpenCode 已休眠省电</h1>
<p>后台空闲超时已退出，不用回桌面，点下面按钮就能原地恢复并自动进入。</p>
<a id="wake" class="btn" href="${wakeUri}">一键唤醒 OpenCode</a>
<button id="retry" class="sub" type="button">直接刷新重试</button>
<div id="hint" class="hint">正在等待本地服务响应…</div>
</main><script>
const h=document.getElementById('hint');
function probe(){fetch('/healthz',{cache:'no-store'}).then(r=>{if(r.ok)location.reload()}).catch(()=>{})}
document.getElementById('wake').addEventListener('click',()=>{h.textContent='已发出唤醒指令，就绪后会自动进入…';});
document.getElementById('retry').addEventListener('click',()=>location.reload());
setInterval(()=>{if(!document.hidden)probe()},1200);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)probe()});
</script></body></html>`;

  return `const OFFLINE_HTML = ${JSON.stringify(offlineHtml)};
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(
    fetch(e.request).catch(() => new Response(OFFLINE_HTML, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    }))
  );
});
`;
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, 'Method Not Allowed\n', { allow: 'GET, HEAD' });
    return;
  }

  const distIndex = path.join(DIST_DIR, 'index.html');
  const distReady = !!statFile(distIndex);

  if (!distReady) {
    const body = Buffer.from(notBuiltPage(), 'utf8');
    res.writeHead(503, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-cache',
      'retry-after': '5',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  const target = safeResolve(pathname);
  if (target && target !== DIST_DIR) {
    const rel = path.relative(DIST_DIR, target);
    if (serveFile(req, res, target, rel)) return;
  }

  const isAssetPath = pathname.startsWith('/_assets/');
  const hasExt = path.posix.extname(pathname) !== '';

  if (!isAssetPath && !hasExt) {
    // SPA fallback
    if (serveFile(req, res, distIndex, 'index.html')) return;
  }

  // 目录请求回落 index.html（如 /）
  if (pathname === '/' || pathname === '') {
    if (serveFile(req, res, distIndex, 'index.html')) return;
  }

  sendText(res, 404, 'Not Found\n');
}

/* ---------------- 路由 ---------------- */

const server = http.createServer((req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    pathname = '/';
  }

  if (pathname === '/healthz') {
    const upstream = resolveUpstream();
    const payload = {
      ok: true,
      port: PORT,
      host: HOST,
      upstream: upstream.href,
      distReady: !!statFile(path.join(DIST_DIR, 'index.html')),
      autoAuth: AUTO_AUTH,
      version: VERSION,
      compactConfig: true,
      translate: translator.getStatus(),
    };
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (pathname === '/_ocm/upstream-health') {
    const upstream = resolveUpstream();
    checkUpstreamTcp(upstream).then((ok) => sendJson(res, 200, { ok }));
    return;
  }

  if (pathname === '/_ocm/wake-client.js') {
    const body = Buffer.from(wakeClientJs(), 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (pathname === '/_ocm/wake-sw.js') {
    const body = Buffer.from(wakeSwJs(), 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-cache',
      'service-worker-allowed': '/',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (pathname === '/_ocm/compact-config') {
    handleCompactConfig(req, res);
    return;
  }

  if (pathname.startsWith('/_ocm/translate/')) {
    handleTranslateRoute(req, res, pathname);
    return;
  }

  if (isProxyPath(pathname)) {
    proxyHttp(req, res);
    return;
  }

  serveStatic(req, res, pathname);
});

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  try {
    proxyUpgrade(req, socket, head);
  } catch {
    socket.destroy();
  }
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  else socket.destroy();
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，无法启动。`);
    process.exit(3);
  }
  console.error('服务错误：' + (err && err.code ? err.code : 'unknown'));
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  log(`opencode-mobile-web ${VERSION} 已启动: http://${HOST}:${PORT} -> ${resolveUpstream().href} (autoAuth=${AUTO_AUTH})`);
});

/* ---------------- 优雅退出 ---------------- */

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`收到 ${signal}，正在关闭…`);
  const done = () => {
    try { translator.close(); } catch {}
    log('已关闭。');
    process.exit(0);
  };
  const timer = setTimeout(() => {
    try {
      server.closeAllConnections?.();
    } catch {}
    done();
  }, 3000);
  timer.unref?.();
  server.close(() => {
    clearTimeout(timer);
    done();
  });
  try {
    server.closeIdleConnections?.();
  } catch {}
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
