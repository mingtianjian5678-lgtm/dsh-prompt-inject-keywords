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
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const RULES_FILE = join(DSH_HOME, 'dsh-prompt-inject', 'rules.json');

// 一条规则正文的上限。超了就不写 —— 常驻文本每轮计费，失控的长度比丢掉这条规则更糟。
const MAX_TEXT = 20000;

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

function saveRules(doc) {
  // revision 自增：dsh-prompt-inject 写入时会比对，外部改完给个新值更稳
  doc.revision = (Number(doc.revision) || 0) + 1;
  mkdirSync(dirname(RULES_FILE), { recursive: true });
  writeFileSync(RULES_FILE, JSON.stringify(doc, null, 2) + '\n', 'utf8');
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

function readBody(req) {
  return new Promise((resolve) => {
    let text = '';
    req.on('data', (chunk) => {
      text += chunk;
      if (text.length > 256 * 1024) resolve(text.slice(0, 256 * 1024));
    });
    req.on('end', () => resolve(text));
    req.on('error', () => resolve(''));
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
        const doc = loadRules();
        const group = pickGroup(doc, msg.id);
        if (!group) {
          sendJson(res, 404, { ok: false, error: '没有这个规则组: ' + String(msg.id) });
          return;
        }
        group.enabled = typeof msg.enabled === 'boolean' ? msg.enabled : group.enabled === false;
        try {
          saveRules(doc);
        } catch (error) {
          sendJson(res, 500, { ok: false, error: String(error && error.message || error) });
          return;
        }
        sendJson(res, 200, viewOf(loadRules()));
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

        const doc = loadRules();
        const group = pickGroup(doc, msg.id);
        if (!group) {
          sendJson(res, 404, { ok: false, error: '没有这个规则组: ' + msg.id });
          return;
        }
        const positions = group.positions && typeof group.positions === 'object' ? group.positions : {};
        const points = Object.keys(positions);
        if (!points.length) {
          sendJson(res, 400, { ok: false, error: '该组没有注入点，无处写入' });
          return;
        }
        const point = typeof msg.point === 'string' && positions[msg.point] ? msg.point : points[0];
        const block = positions[point];
        if (!block || typeof block !== 'object') {
          sendJson(res, 400, { ok: false, error: '注入点结构异常: ' + point });
          return;
        }
        block.text = msg.text;
        try {
          saveRules(doc);
        } catch (error) {
          sendJson(res, 500, { ok: false, error: String(error && error.message || error) });
          return;
        }
        sendJson(res, 200, viewOf(loadRules()));
      },
    });
  };

  if (ctx.webServer) register(ctx.webServer);
  // inject 已声明 webServer；再兜一层，两者取先到的那个
  ctx.inject(['webServer'], (scoped) => register(scoped.webServer));
}

export default { name, inject, apply };
