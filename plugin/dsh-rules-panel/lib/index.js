// dsh-rules-panel —— 宿主半边
//
// 三件事：读 rules.json 给设置页看、按 id 翻转某一组的 enabled、按 id 改写某一组的正文。
// 真源仍然是 dsh-prompt-inject 的 rules.json —— 本插件不另存一份状态，
// 否则两个插件各写各的就会打架。
//
// 路由：
//   GET  /rules-panel/state   列出所有组、启停、注入点、字符数、正文
//   POST /rules-panel/toggle  {id, enabled}      → 翻转后回全量状态
//   POST /rules-panel/save    {id, point?, text} → 改正文后回全量状态
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, openSync, closeSync, unlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const RULES_FILE = join(DSH_HOME, 'dsh-prompt-inject', 'rules.json');
const LOCK_FILE = RULES_FILE + '.lock';

// 一条规则正文的上限。超了就不写 —— 常驻文本每轮计费，失控的长度比丢掉这条规则更糟。
const MAX_TEXT = 20000;

// 抢锁的最长等待。rules.json 的写入都是毫秒级操作，等 2 秒还没拿到说明有人卡死了。
const LOCK_TIMEOUT_MS = 2000;

function loadRules() {
  try {
    if (!existsSync(RULES_FILE)) return { version: 2, revision: 0, groups: [] };
    const raw = readFileSync(RULES_FILE, 'utf8').replace(/^\uFEFF/, '');
    const doc = JSON.parse(raw);
    if (!Array.isArray(doc.groups)) doc.groups = [];
    return doc;
  } catch (error) {
    return { version: 2, revision: 0, groups: [], _error: String(error && error.message || error) };
  }
}

/**
 * 拿一把文件锁再干活（异步版）。
 *
 * 为什么需要：rules.json 是唯一真源，本插件、命令行脚本、上游设置页三方都会写。
 * 没有锁时「读-改-写」窗口重叠会丢更新 —— 后写的把先写的整份覆盖掉。
 *
 * 为什么是 async：早期版本用同步忙等，抢不到锁会把整个 Node 事件循环堵住最多 2 秒，
 * 期间所有请求（包括别的会话）都停摆。改成 await 间隔轮询，阻塞的是这个请求，不是进程。
 */
async function withLock(fn) {
  mkdirSync(dirname(LOCK_FILE), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(LOCK_FILE, 'wx');
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // 锁文件超过 10 秒没动，当它 stale，强行清掉一次
      try {
        if (Date.now() - statSync(LOCK_FILE).mtimeMs > 10000) unlinkSync(LOCK_FILE);
      } catch (ignored) { /* 别人刚好清了就算了 */ }
      if (Date.now() > deadline) throw new Error('rules.json 被占用（等锁超时），稍后重试');
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  try {
    return await fn();
  } finally {
    try { closeSync(fd); } catch (ignored) { /* already closed */ }
    try { unlinkSync(LOCK_FILE); } catch (ignored) { /* already gone */ }
  }
}

/**
 * 原子落盘：先写同目录的临时文件，再 rename 覆盖。
 *
 * rename 在同一文件系统上是原子的 —— 进程中途被杀，要么看到旧的完整文件，
 * 要么看到新的完整文件，不会出现写了一半的 rules.json。
 */
function saveRules(doc) {
  doc.revision = (Number(doc.revision) || 0) + 1;
  mkdirSync(dirname(RULES_FILE), { recursive: true });
  const tmp = join(dirname(RULES_FILE), `.rules.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    renameSync(tmp, RULES_FILE);
  } catch (error) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch (ignored) { /* best effort */ }
    throw error;
  }
  return doc.revision;
}

function viewOf(doc) {
  let total = 0;
  const groups = (doc.groups || []).map((g) => {
    const positions = g.positions && typeof g.positions === 'object' ? g.positions : {};
    const points = Object.keys(positions);
    let chars = 0;
    for (const key of points) {
      const block = positions[key];
      if (block && typeof block.text === 'string') chars += block.text.length;
    }
    const enabled = g.enabled !== false;
    if (enabled) total += chars;
    // 编辑面板一次只管一个注入点；多注入点的组取第一个，其余仍归 dsh-prompt-inject 管
    const primary = points[0] || null;
    return {
      id: g.id,
      name: g.name || g.id,
      enabled,
      points,
      chars,
      point: primary,
      text: primary && positions[primary] && typeof positions[primary].text === 'string'
        ? positions[primary].text
        : '',
      multiPoint: points.length > 1,
    };
  });
  return {
    ok: true,
    file: RULES_FILE,
    revision: Number(doc.revision) || 0,
    totalChars: total,
    tokenEstimate: Math.round(total * 1.4),
    groups,
    error: doc._error || null,
  };
}

function sendJson(res, code, payload) {
  try {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  } catch (error) { /* 客户端提前断开是常事 */ }
}

/**
 * 读请求体，硬上限生效。
 *
 * 早期版本超限后只是 resolve 一次、并不停止拼接 —— 攻击面/误用下内存实际无上限。
 * 现在一旦越过 limit 就截断并立即结束，后续 chunk 直接丢弃。
 */
function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve) => {
    let text = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(text);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      text += chunk;
      if (text.length >= limit) {
        text = text.slice(0, limit);
        finish();
      }
    });
    req.on('end', finish);
    req.on('error', finish);
    req.on('close', finish);
  });
}

/** 按 id 找组，找不到返回 null 并已回过 404 */
function pickGroup(doc, id) {
  return (doc.groups || []).find((g) => g && g.id === id) || null;
}

export const name = 'dsh-rules-panel';
export const inject = ['webServer'];

export function apply(ctx) {
  const register = (webServer) => {
    if (!webServer || typeof webServer.register !== 'function') return;

    webServer.register({
      kind: 'exact',
      path: '/rules-panel/state',
      handler: (req, res) => sendJson(res, 200, viewOf(loadRules())),
    });

    webServer.register({
      kind: 'exact',
      path: '/rules-panel/toggle',
      handler: async (req, res) => {
        let msg = {};
        try { msg = JSON.parse((await readBody(req)) || '{}'); } catch (error) { msg = {}; }
        try {
          // 读-改-写整段持锁：不然和命令行脚本/上游设置页同时写会丢更新
          const view = await withLock(() => {
            const doc = loadRules();
            const group = pickGroup(doc, msg.id);
            if (!group) return { __missing: String(msg.id) };
            group.enabled = typeof msg.enabled === 'boolean' ? msg.enabled : group.enabled === false;
            saveRules(doc);
            return viewOf(loadRules());
          });
          if (view && view.__missing !== undefined) {
            sendJson(res, 404, { ok: false, error: '没有这个规则组: ' + view.__missing });
            return;
          }
          sendJson(res, 200, view);
        } catch (error) {
          sendJson(res, 500, { ok: false, error: String(error && error.message || error) });
        }
      },
    });

    webServer.register({
      kind: 'exact',
      path: '/rules-panel/save',
      handler: async (req, res) => {
        let msg = {};
        try { msg = JSON.parse((await readBody(req)) || '{}'); } catch (error) { msg = {}; }

        if (typeof msg.id !== 'string' || !msg.id) {
          sendJson(res, 400, { ok: false, error: '缺少 id' });
          return;
        }
        if (typeof msg.text !== 'string') {
          sendJson(res, 400, { ok: false, error: 'text 必须是字符串' });
          return;
        }
        if (msg.text.length > MAX_TEXT) {
          sendJson(res, 400, { ok: false, error: '正文超过 ' + MAX_TEXT + ' 字符，未保存' });
          return;
        }

        try {
          const view = await withLock(() => {
            const doc = loadRules();
            const group = pickGroup(doc, msg.id);
            if (!group) return { __error: 404, message: '没有这个规则组: ' + msg.id };
            const positions = group.positions && typeof group.positions === 'object' ? group.positions : {};
            const points = Object.keys(positions);
            if (!points.length) return { __error: 400, message: '该组没有注入点，无处写入' };
            const point = typeof msg.point === 'string' && positions[msg.point] ? msg.point : points[0];
            const block = positions[point];
            if (!block || typeof block !== 'object') return { __error: 400, message: '注入点结构异常: ' + point };
            block.text = msg.text;
            saveRules(doc);
            return viewOf(loadRules());
          });
          if (view && view.__error) {
            sendJson(res, view.__error, { ok: false, error: view.message });
            return;
          }
          sendJson(res, 200, view);
        } catch (error) {
          sendJson(res, 500, { ok: false, error: String(error && error.message || error) });
        }
      },
    });
  };

  if (ctx.webServer) register(ctx.webServer);
  // inject 已声明 webServer；再兜一层，两者取先到的那个
  ctx.inject(['webServer'], (scoped) => register(scoped.webServer));
}

export default { name, inject, apply };
