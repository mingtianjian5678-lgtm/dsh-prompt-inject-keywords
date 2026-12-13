/**
 * 真并发的丢更新测试。
 *
 * 静态检查只能证明「代码里有锁」，证明不了「锁真的挡住了」。
 * 这里起两个真进程，同时改同一个 rules.json 的不同组：
 * 没有锁时必然出现「后写的整份覆盖先写的」—— 只剩一个改动生效。
 *
 * 用临时 DSH_HOME，不碰本机真配置。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const TMP_ROOT = join(REPO, '.test-tmp');
const RULES_PS = join(REPO, 'tools', 'dsh-rules.ps1');

/** 造一个只有两条关着规则的临时 home */
function makeHome() {
  mkdirSync(TMP_ROOT, { recursive: true });
  const home = mkdtempSync(join(TMP_ROOT, 'conc-'));
  const dir = join(home, 'dsh-prompt-inject');
  mkdirSync(dir, { recursive: true });
  const doc = {
    version: 2,
    revision: 1,
    groups: [
      {
        id: 'aaa', name: 'A', enabled: false,
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'A' } },
      },
      {
        id: 'bbb', name: 'B', enabled: false,
        models: { all: true, list: [] },
        positions: { 'user.suffix': { enabled: true, text: 'B' } },
      },
    ],
  };
  writeFileSync(join(dir, 'rules.json'), JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return { home, rulesFile: join(dir, 'rules.json') };
}

/** 起一个 pwsh 跑 dsh-rules.ps1，返回 Promise */
function runRules(home, args) {
  return new Promise((resolve) => {
    const child = spawn('pwsh', ['-NoProfile', '-File', RULES_PS, ...args], {
      env: { ...process.env, DSH_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('close', (code) => resolve({ code, out }));
    child.on('error', (err) => resolve({ code: -1, out: String(err) }));
  });
}

describe('并发写（真进程）', { skip: existsSync(RULES_PS) ? false : '找不到 tools/dsh-rules.ps1' }, () => {
  test('两个进程同时开不同的组，两个改动都要活下来', async () => {
    const { home, rulesFile } = makeHome();
    try {
      // 同时启动，不是先后
      const [r1, r2] = await Promise.all([
        runRules(home, ['-On', 'aaa']),
        runRules(home, ['-On', 'bbb']),
      ]);
      assert.equal(r1.code, 0, `进程1 失败：${r1.out.slice(-500)}`);
      assert.equal(r2.code, 0, `进程2 失败：${r2.out.slice(-500)}`);

      const doc = JSON.parse(readFileSync(rulesFile, 'utf8'));
      const a = doc.groups.find((g) => g.id === 'aaa');
      const b = doc.groups.find((g) => g.id === 'bbb');
      assert.equal(a.enabled, true, 'aaa 应被打开（若为 false 说明它被另一个进程覆盖了）');
      assert.equal(b.enabled, true, 'bbb 应被打开（若为 false 说明它被另一个进程覆盖了）');
      assert.ok(doc.revision >= 3, `revision 应至少涨 2，实际 ${doc.revision}`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('一个开一个关，两个改动都要活下来', async () => {
    const { home, rulesFile } = makeHome();
    try {
      // 先把 aaa 打开，给它一个可被关掉的初态
      const pre = await runRules(home, ['-On', 'aaa']);
      assert.equal(pre.code, 0);

      const [r1, r2] = await Promise.all([
        runRules(home, ['-Off', 'aaa']),
        runRules(home, ['-On', 'bbb']),
      ]);
      assert.equal(r1.code, 0, `关闭失败：${r1.out.slice(-500)}`);
      assert.equal(r2.code, 0, `开启失败：${r2.out.slice(-500)}`);

      const doc = JSON.parse(readFileSync(rulesFile, 'utf8'));
      assert.equal(doc.groups.find((g) => g.id === 'aaa').enabled, false, 'aaa 应被关掉');
      assert.equal(doc.groups.find((g) => g.id === 'bbb').enabled, true, 'bbb 应被打开');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('并发跑完，文件仍是合法 JSON 且没有残留锁或临时文件', async () => {
    const { home, rulesFile } = makeHome();
    try {
      await Promise.all([
        runRules(home, ['-On', 'aaa']),
        runRules(home, ['-On', 'bbb']),
        runRules(home, ['-OffAll']),
        runRules(home, ['-OnAll']),
      ]);
      // 文件必须能解析 —— 原子写保证不会出现半截 JSON
      const doc = JSON.parse(readFileSync(rulesFile, 'utf8'));
      assert.ok(Array.isArray(doc.groups));
      const dir = dirname(rulesFile);
      const leftovers = readdirNames(dir).filter((n) => n.endsWith('.lock') || n.endsWith('.tmp'));
      assert.deepEqual(leftovers, [], `不该留下锁或临时文件，实际: ${leftovers.join(', ')}`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

function readdirNames(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

