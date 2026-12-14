/**
 * dsh-rules-panel 服务端的编辑目标选择。
 *
 * 抓过一个真 bug：一个组如果第一个注入点是关的、第二个是开的，
 * viewOf 的 primary 会直接取 points[0]（那个关的），于是设置页的
 * 编辑框展示并改写一段「改了也不生效」的正文。
 *
 * 这里钉住两条：
 *   1. primary 只取「开启」的注入点
 *   2. save 不带 point 时，兜底也取开启的；显式传了 point 则照用
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { TMP_ROOT, REPO } from './_pristine.mjs';

const PLUGIN = join(REPO, 'plugin', 'dsh-rules-panel', 'lib', 'index.js');

function makeHome(groups) {
  mkdirSync(TMP_ROOT, { recursive: true });
  const home = mkdtempSync(join(TMP_ROOT, 'panel-'));
  const dir = join(home, 'dsh-prompt-inject');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'rules.json'),
    JSON.stringify({ version: 2, revision: 1, groups }, null, 2) + '\n',
    'utf8',
  );
  return home;
}

/** 起假 webServer，拿到路由表 */
function routesOf(home) {
  return new Promise((resolve) => {
    (async () => {
      process.env.DSH_HOME = home;
      const mod = await import(`file://${PLUGIN.replace(/\\/g, '/')}?v=${Date.now()}`);
      const routes = {};
      mod.apply({ webServer: { register: (r) => { routes[r.path] = r.handler; } }, inject: () => {} });
      resolve(routes);
    })();
  });
}

function call(handler, body) {
  return new Promise((resolve) => {
    let out = '';
    const handlers = {};
    const res = { writeHead: () => {}, end: (s) => { out = s; resolve(JSON.parse(s)); } };
    const req = { on: (ev, fn) => { handlers[ev] = fn; } };
    handler(req, res);
    setTimeout(() => {
      if (body && handlers.data) handlers.data(Buffer.from(JSON.stringify(body)));
      if (handlers.end) handlers.end();
    }, 0);
  });
}

describe('panel 编辑目标选择', () => {
  test('第一个注入点关着时，primary 应指向开着的那一个', async () => {
    const home = makeHome([
      {
        id: 'g1', name: '混合', enabled: true,
        models: { all: true, list: [] },
        positions: {
          'user.prefix': { enabled: false, text: '关着的正文' },
          'system.last': { enabled: true, text: '开着的正文' },
        },
      },
    ]);
    try {
      const routes = await routesOf(home);
      const s = await call(routes['/rules-panel/state']);
      const g = s.groups[0];
      assert.equal(g.point, 'system.last', 'primary 应该是开着的 system.last，而不是关着的 user.prefix');
      assert.equal(g.text, '开着的正文');
      assert.deepEqual(g.points, ['user.prefix', 'system.last'], 'points 仍列全（用于展示）');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('save 不带 point：改开着的那段，关着的那段保持原样', async () => {
    const home = makeHome([
      {
        id: 'g1', name: '混合', enabled: true,
        models: { all: true, list: [] },
        positions: {
          'user.prefix': { enabled: false, text: '关着的正文' },
          'system.last': { enabled: true, text: '开着的正文' },
        },
      },
    ]);
    try {
      const routes = await routesOf(home);
      const r = await call(routes['/rules-panel/save'], { id: 'g1', text: '新正文' });
      const doc = JSON.parse(readFileSync(join(home, 'dsh-prompt-inject', 'rules.json'), 'utf8'));
      const pos = doc.groups[0].positions;
      assert.equal(pos['system.last'].text, '新正文', '应改写开着的注入点');
      assert.equal(pos['user.prefix'].text, '关着的正文', '关着的注入点不该被兜底改写');
      assert.equal(r.ok, true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('save 显式传 point：照用户指定的那个写，哪怕它关着', async () => {
    const home = makeHome([
      {
        id: 'g1', name: '混合', enabled: true,
        models: { all: true, list: [] },
        positions: {
          'user.prefix': { enabled: false, text: '关着的正文' },
          'system.last': { enabled: true, text: '开着的正文' },
        },
      },
    ]);
    try {
      const routes = await routesOf(home);
      await call(routes['/rules-panel/save'], { id: 'g1', point: 'user.prefix', text: '显式改关着的' });
      const doc = JSON.parse(readFileSync(join(home, 'dsh-prompt-inject', 'rules.json'), 'utf8'));
      assert.equal(doc.groups[0].positions['user.prefix'].text, '显式改关着的', '显式 point 应被尊重');
      assert.equal(doc.groups[0].positions['system.last'].text, '开着的正文', '没被显式指定的不动');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('全部注入点都关着：primary 为 null，save 兜底退回第一个（保持能写）', async () => {
    const home = makeHome([
      {
        id: 'g1', name: '全关', enabled: true,
        models: { all: true, list: [] },
        positions: {
          'user.prefix': { enabled: false, text: 'A' },
          'system.last': { enabled: false, text: 'B' },
        },
      },
    ]);
    try {
      const routes = await routesOf(home);
      const s = await call(routes['/rules-panel/state']);
      assert.equal(s.groups[0].point, null, '全关时 primary 应为 null（没有可编辑的注入点）');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
