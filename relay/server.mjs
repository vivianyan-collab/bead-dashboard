import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const actions = new Set(['dashboard', 'calibrate', 'setPlan', 'finish', 'saveDraft', 'payDraft', 'receive', 'cancel']);
const maxBody = 50_000;

export function loadConfig(env = process.env) {
  const upstream = new URL(env.APPS_SCRIPT_URL || 'about:blank');
  if (upstream.origin !== 'https://script.google.com' ||
      !/^\/(?:a\/)?macros\/(?:[^/]+\/)?s\/[A-Za-z0-9_-]+\/exec$/.test(upstream.pathname) ||
      upstream.search || upstream.hash) {
    throw new Error('APPS_SCRIPT_URL 必须是 Apps Script 的正式 /exec 地址');
  }
  const page = new URL(env.PAGE_ORIGIN || 'about:blank');
  if (page.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(page.hostname)) {
    throw new Error('PAGE_ORIGIN 必须是页面的 HTTPS 来源');
  }
  for (const key of ['APP_ACCESS_KEY', 'APPS_SCRIPT_SECRET']) {
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(env[key] || '')) throw new Error(key + ' 至少需要 32 个字符');
  }
  if (env.APP_ACCESS_KEY === env.APPS_SCRIPT_SECRET) throw new Error('两处访问密钥请分别生成');
  const port = Number(env.PORT || 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT 无效');
  return {
    upstream: upstream.href, origin: page.origin, port,
    accessKey: env.APP_ACCESS_KEY, secret: env.APPS_SCRIPT_SECRET
  };
}

function sameToken(value, expected) {
  const left = Buffer.from(typeof value === 'string' ? value : '');
  const right = Buffer.from('Bearer ' + expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function error(res, status, code, message) {
  send(res, status, { ok: false, code, message });
}

async function readMessage(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= maxBody) chunks.push(chunk);
  }
  if (size > maxBody) return null;
  try { return JSON.parse(Buffer.concat(chunks)); } catch (_) { return null; }
}

export async function callAppsScript(config, msg, fetcher = fetch) {
  const signal = AbortSignal.timeout(25_000);
  let url = config.upstream;
  let request = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...msg, relaySecret: config.secret }),
    signal,
    redirect: 'manual'
  };
  for (let hops = 0; hops < 4; hops++) {
    const result = await fetcher(url, request);
    if ([301, 302, 303].includes(result.status)) {
      const location = result.headers.get('location');
      if (!location) break;
      const dest = new URL(location, url);
      if (!['https://script.google.com', 'https://script.googleusercontent.com'].includes(dest.origin)) {
        return { ok: false, code: 'SETUP', message: 'Google 返回了登录页，请核对 Apps Script 部署权限' };
      }
      url = dest.href;
      request = { method: 'GET', signal, redirect: 'manual' };
      await result.body?.cancel();
      continue;
    }
    if (!result.ok || !/application\/json/i.test(result.headers.get('content-type') || '')) {
      await result.body?.cancel();
      if ([401, 403, 404].includes(result.status) || (result.ok && ![204].includes(result.status))) {
        return { ok: false, code: 'SETUP', message: 'Apps Script 未返回接口数据，请核对部署地址和权限' };
      }
      break;
    }
    const data = await result.json();
    if (data && typeof data.ok === 'boolean') return data;
    break;
  }
  return { ok: false, code: 'TEMP', message: '豆仓接口暂未确认结果，请重试' };
}

export function createRelay(config, forward = callAppsScript) {
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Vary', 'Origin');
    const origin = req.headers.origin;
    if (req.url === '/health' && req.method === 'GET') return send(res, 200, { ok: true });
    if (req.url !== '/api') return error(res, 404, 'INVALID', '接口地址应以 /api 结尾');
    if (origin && origin !== config.origin) return error(res, 403, 'ORIGIN', '此页面来源未获授权');
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', config.origin);
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'POST') return error(res, 405, 'INVALID', '请使用 POST 提交');
    if (!sameToken(req.headers.authorization, config.accessKey)) {
      return error(res, 401, 'AUTH', '访问口令无效，请在连接设置中更新');
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return error(res, 415, 'INVALID', '请求内容应为 JSON');
    }
    if (Number(req.headers['content-length']) > maxBody) return error(res, 413, 'INVALID', '请求内容过大');
    try {
      const body = await readMessage(req);
      if (!body || !actions.has(body.action)) return error(res, 400, 'INVALID', '请求内容无效');
      const { action, id, book, args } = body;
      const result = await forward(config, { action, id, book, args });
      return send(res, 200, result);
    } catch (_) {
      return error(res, 503, 'TEMP', '中转暂时连不上豆仓，请稍后同步');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig();
  createRelay(cfg).listen(cfg.port, '0.0.0.0', () => console.log('Beanbox relay listening on ' + cfg.port));
}
