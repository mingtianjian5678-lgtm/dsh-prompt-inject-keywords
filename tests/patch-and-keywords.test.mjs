/**
 * 补丁与关键词行为的测试。
 *
 * 跑法：
 *   node --test tests/
 *
 * 前提：本机装过 dsh-prompt-inject。查找顺序：
 *   1. 环境变量 PROMPT_INJECT_DIR
 *   2. $DSH_HOME/profiles/{desktop,web,cli}/node_modules/@xuezuoys/dsh-prompt-inject
 *   3. <repo>/node_modules/@xuezuoys/dsh-prompt-inject
 * 找不到就整体 skip（CI 里应先 npm i 再跑）。
 *
 * 每个用例都在临时副本上操作，不碰本机真实安装。
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, cpSync, rmSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
// node 子进程写系统 TEMP 会被 DSH 沙箱拒绝（EPERM），测试临时目录必须落在仓库内。
const TMP_ROOT = join(REPO, '.test-tmp');
const PATCH_SCRIPT = join(REPO, 'patches', 'reapply-prompt-inject-keywords.ps1');

function findUpstream() {
  if (process.env.PROMPT_INJECT_DIR && existsSync(process.env.PROMPT_INJECT_DIR)) {
    return process.env.PROMPT_INJECT_DIR;
  }
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  const rel = join('node_modules', '@xuezuoys', 'dsh-prompt-inject');
  for (const prof of ['desktop', 'web', 'cli']) {
    const p = join(dshHome, 'profiles', prof, rel);
    if (existsSync(p)) return p;
  }
  const local = join(REPO, rel);
  if (existsSync(local)) return local;
  return null;
}

const UPSTREAM = findUpstream();

/** 把上游整包复制到临时目录，返回路径 */
function makeCopy() {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, 'run-'));
  const dst = join(dir, 'dsh-prompt-inject');
  cpSync(UPSTREAM, dst, { recursive: true });
  rmSync(join(dir, 'x'), { recursive: true, force: true });
  // 源包可能已经打过补丁。用它的 _orig-* 备份把副本还原到更接近原始的状态，
  // 否则补丁脚本会判定「无需改动」，测试就测不到「全新副本打齐四处」这条路径。
  const origDirs = readdirSync(dst).filter((n) => n.startsWith('_orig-')).sort();
  const restored = [];
  if (origDirs.length) {
    const last = join(dst, origDirs[origDirs.length - 1]);
    for (const name of readdirSync(last)) {
      cpSync(join(last, name), join(dst, 'lib', name));
      restored.push(name);
    }
  }
  // 清掉备份目录，让「本次是否新建备份」的断言干净
  for (const name of readdirSync(dst)) {
    if (name.startsWith('_orig-')) rmSync(join(dst, name), { recursive: true, force: true });
  }
  return { root: dir, pkg: dst, lib: join(dst, 'lib'), restored };
}

/** 跑补丁脚本，返回 { code, out } —— 用 pwsh，Windows 上只有它能吃 UTF-8 源码 */
function runPatch(dir) {
  try {
    const out = execFileSync('pwsh', ['-NoProfile', '-File', PATCH_SCRIPT, '-Dir', dir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` };
  }
}

describe('补丁脚本', { skip: UPSTREAM ? false : '找不到 dsh-prompt-inject，跳过' }, () => {
  test('全新副本上一次打齐四处补丁，且建了真备份', () => {
    const c = makeCopy();
    try {
      const r = runPatch(c.pkg);
      assert.equal(r.code, 0, `补丁失败：${r.out}`);

      const gc = readFileSync(join(c.lib, 'groupConfig.js'), 'utf8');
      const cv = readFileSync(join(c.lib, 'configValidation.js'), 'utf8');
      const gr = readFileSync(join(c.lib, 'groupResolver.js'), 'utf8');
      const si = readFileSync(join(c.lib, 'sessionInjector.js'), 'utf8');

      assert.match(gc, /keywords,/, 'groupConfig 应保留 keywords');
      assert.match(cv, /function validateKeywords/, 'configValidation 应有校验函数');
      assert.match(cv, /^\s+keywords,\s*$/m, 'configValidation 组对象里应有 keywords 字段');
      assert.match(gr, /export function resolveSlotWithKeywords/, 'groupResolver 应有新函数');
      assert.match(si, /resolveSlotWithKeywords/, 'sessionInjector 应调用新函数');

      const backups = readdirSync(c.pkg).filter((n) => n.startsWith('_orig-'));
      assert.equal(backups.length, 1, '应恰好生成一个 _orig-<时间戳> 备份目录');
      const backed = readdirSync(join(c.pkg, backups[0]));
      assert.ok(backed.length >= 1, '备份目录里应有原始文件');
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });

  test('重复执行是幂等的：第二次不改任何文件', () => {
    const c = makeCopy();
    try {
      assert.equal(runPatch(c.pkg).code, 0);
      const snapshot = (name) => readFileSync(join(c.lib, name), 'utf8');
      const before = ['groupConfig.js', 'configValidation.js', 'groupResolver.js', 'sessionInjector.js'].map(snapshot);

      const r2 = runPatch(c.pkg);
      assert.equal(r2.code, 0);
      assert.match(r2.out, /无需改动/, '第二次应报「无需改动」');

      const after = ['groupConfig.js', 'configValidation.js', 'groupResolver.js', 'sessionInjector.js'].map(snapshot);
      assert.deepEqual(after, before, '重复跑不应改动文件内容');

      const backups = readdirSync(c.pkg).filter((n) => n.startsWith('_orig-'));
      assert.equal(backups.length, 1, '幂等时不该再建备份目录');
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });

  test('只丢了 keywords 字段（函数与调用行还在）时能单独补回，且不重复声明', () => {
    const c = makeCopy();
    try {
      assert.equal(runPatch(c.pkg).code, 0);
      const cvPath = join(c.lib, 'configValidation.js');

      // 模拟：字段行被删掉，函数与调用行都还在
      let cv = readFileSync(cvPath, 'utf8');
      cv = cv.replace(/^\s+keywords,\r?\n/m, '');
      writeFileSync(cvPath, cv, 'utf8');
      assert.doesNotMatch(readFileSync(cvPath, 'utf8'), /^\s+keywords,\s*$/m);

      const r = runPatch(c.pkg);
      assert.equal(r.code, 0, `应能补回：${r.out}`);

      const fixed = readFileSync(cvPath, 'utf8');
      assert.match(fixed, /^\s+keywords,\s*$/m, '字段应补回');
      const decl = (fixed.match(/const keywords = validateKeywords/g) || []).length;
      assert.equal(decl, 1, `const keywords 声明应只有 1 处，实际 ${decl} 处`);
      // 语法必须仍然合法
      execFileSync('node', ['--check', cvPath], { stdio: 'ignore' });
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });

  test('上游结构被破坏时不写任何文件', () => {
    const c = makeCopy();
    try {
      // 把 sessionInjector 里那两行签名拆掉，模拟上游改结构
      const siPath = join(c.lib, 'sessionInjector.js');
      let si = readFileSync(siPath, 'utf8');
      si = si.replace("const prefix = renderTemplate(resolveSlot(groups, 'user.prefix', modelKey), values)", 'const prefix = someOtherCall(values)');
      writeFileSync(siPath, si, 'utf8');

      const snapshot = ['groupConfig.js', 'configValidation.js', 'groupResolver.js'].map(
        (n) => readFileSync(join(c.lib, n), 'utf8'),
      );

      const r = runPatch(c.pkg);
      assert.notEqual(r.code, 0, '结构失配应报错退出');
      assert.match(r.out, /未写入任何文件|结构/, '应说明未写入');

      const after = ['groupConfig.js', 'configValidation.js', 'groupResolver.js'].map(
        (n) => readFileSync(join(c.lib, n), 'utf8'),
      );
      assert.deepEqual(after, snapshot, '失配时其他文件也不该被改');

      const backups = readdirSync(c.pkg).filter((n) => n.startsWith('_orig-'));
      assert.equal(backups.length, 0, '整体放弃时不该留备份目录');
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });
});

describe('关键词行为', { skip: UPSTREAM ? false : '找不到 dsh-prompt-inject，跳过' }, () => {
  let c;
  let normalizeGroups;
  let validateGroups;
  let resolveSlotWithKeywords;
  let resolveSlot;

  before(async () => {
    c = makeCopy();
    const r = runPatch(c.pkg);
    assert.equal(r.code, 0, `打补丁失败：${r.out}`);
    ({ normalizeGroups } = await import(`file://${join(c.lib, 'groupConfig.js').replace(/\\/g, '/')}`));
    ({ validateGroups } = await import(`file://${join(c.lib, 'configValidation.js').replace(/\\/g, '/')}`));
    ({ resolveSlotWithKeywords, resolveSlot } = await import(`file://${join(c.lib, 'groupResolver.js').replace(/\\/g, '/')}`));
  });

  after(() => {
    if (c) rmSync(c.root, { recursive: true, force: true });
  });

  test('normalizeGroups 保留 keywords', () => {
    const g = normalizeGroups([
      { id: 'a', name: 'A', enabled: true, keywords: ['装个', 'install'], models: { all: true, list: [] }, positions: {} },
      { id: 'b', name: 'B', enabled: true, models: { all: true, list: [] }, positions: {} },
    ]);
    assert.deepEqual(g[0].keywords, ['装个', 'install']);
    assert.deepEqual(g[1].keywords, [], '没配的组应给空数组');
  });

  test('validateGroups 保留并规整 keywords（这是「用设置页保存一次就退化」的那条防线）', () => {
    const { groups, issues } = validateGroups([
      {
        id: 'a', name: 'A', enabled: true,
        keywords: ['装个', '  装一下  ', '', '装个', 123],
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'X' } },
      },
    ]);
    assert.deepEqual(issues, [], '不该报错');
    assert.deepEqual(groups[0].keywords, ['装个', '装一下'], '应去空/trim/去重/丢弃非字符串');

    // 非数组降级成空数组，不报错
    const r2 = validateGroups([{ id: 'b', name: 'B', enabled: true, keywords: 'oops', models: { all: true, list: [] }, positions: {} }]);
    assert.deepEqual(r2.issues, []);
    assert.deepEqual(r2.groups[0].keywords, []);
  });

  test('关键词上限：数量 50、单条 64 字', () => {
    const many = Array.from({ length: 80 }, (_, i) => `k${i}`);
    const r = validateGroups([{ id: 'a', name: 'A', enabled: true, keywords: many, models: { all: true, list: [] }, positions: {} }]);
    assert.equal(r.groups[0].keywords.length, 50);

    const long = validateGroups([{ id: 'b', name: 'B', enabled: true, keywords: ['x'.repeat(100)], models: { all: true, list: [] }, positions: {} }]);
    assert.equal(long.groups[0].keywords[0].length, 64);
  });

  test('命中才注入、不命中为空的判定', () => {
    const groups = normalizeGroups([
      {
        id: 'kw', name: 'KW', enabled: true, keywords: ['装个', 'install'],
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'HIT' } },
      },
    ]);
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '帮我装个 MCP'), 'HIT');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'please INSTALL it'), 'HIT', '大小写不敏感');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '随便聊两句'), '');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '装模作样'), '', '单字不该命中');
  });

  test('多个组落在同一注入点会按顺序拼接（不是独占）', () => {
    const groups = normalizeGroups([
      { id: 'a', name: 'A', enabled: true, models: { all: true, list: [] }, positions: { 'user.prefix': { enabled: true, text: 'AAA' } } },
      { id: 'b', name: 'B', enabled: true, models: { all: true, list: [] }, positions: { 'user.prefix': { enabled: true, text: 'BBB' } } },
    ]);
    assert.equal(resolveSlot(groups, 'user.prefix', null), 'AAA\n\nBBB', '应按组顺序用空行拼接');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'x'), 'AAA\n\nBBB', '无关键词时行为一致');
  });

  test('带关键词的组与常驻组共存时各按各的规则', () => {
    const groups = normalizeGroups([
      { id: 'always', name: 'AL', enabled: true, models: { all: true, list: [] }, positions: { 'user.prefix': { enabled: true, text: 'ALWAYS' } } },
      { id: 'kw', name: 'KW', enabled: true, keywords: ['装个'], models: { all: true, list: [] }, positions: { 'user.prefix': { enabled: true, text: 'KW' } } },
    ]);
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '帮我装个东西'), 'ALWAYS\n\nKW');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '不相干'), 'ALWAYS');
  });
});
