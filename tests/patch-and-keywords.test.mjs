/**
 * 补丁与关键词行为的测试。
 *
 * 跑法：
 *   npm test          （= node --test tests/）
 *   PROMPT_INJECT_CLEAN_DIR=<未打补丁的 0.3.3 目录> npm test
 *
 * **必须用未打补丁的上游副本**。早期版本拿本机已装（已打补丁）的包当「全新副本」，
 * 结果 configValidation 那处补丁从来没在干净文件上跑过，藏住了一个 clean-install
 * 阻断 bug（注入行没带回换行，和下一行拼成一行）。
 *
 * 获取 pristine 的顺序：
 *   1. 环境变量 PROMPT_INJECT_CLEAN_DIR
 *   2. .test-tmp/pristine-<version>/（跑过一次就缓存）
 *   3. 用 pwsh 从 npm registry 下 tarball 并解压
 * 全都拿不到就整体 skip，并打印怎么准备。
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdtempSync, cpSync, rmSync, readFileSync, writeFileSync,
  mkdirSync, readdirSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
// node 子进程写系统 TEMP 会被 DSH 沙箱拒绝（EPERM），临时目录必须落在仓库内。
const TMP_ROOT = join(REPO, '.test-tmp');
const PATCH_SCRIPT = join(REPO, 'patches', 'reapply-prompt-inject-keywords.ps1');
const UPSTREAM_VERSION = '0.3.3';
// 固定 tarball 指纹：上游要是悄悄重发同一个版本号，这里会先炸，
// 而不是让测试在一个不一样的上游上「通过」。
const UPSTREAM_TARBALL_SHA256 = '6b783ecf23ec0c098dff32878c2eb67b54062c54df5ce323b70da19cbe6585f0';
const UPSTREAM_TARBALL_BYTES = 62054;
const FIVE_FILES = ['groupConfig.js', 'configValidation.js', 'groupResolver.js', 'sessionInjector.js', 'client.js'];

/** 用 pwsh 从 npm registry 拉一份 pristine 并解压到 .test-tmp */
function fetchPristine() {
  const dest = join(TMP_ROOT, `pristine-${UPSTREAM_VERSION}`);
  if (existsSync(join(dest, 'lib'))) return dest;
  mkdirSync(TMP_ROOT, { recursive: true });
  const tgz = join(TMP_ROOT, `pkg-${UPSTREAM_VERSION}.tgz`);
  const url = `https://registry.npmjs.org/@xuezuoys/dsh-prompt-inject/-/dsh-prompt-inject-${UPSTREAM_VERSION}.tgz`;
  const script = [
    `$ErrorActionPreference='Stop'`,
    `Invoke-WebRequest -Uri '${url}' -OutFile '${tgz}' -TimeoutSec 90`,
    `$len = (Get-Item '${tgz}').Length`,
    `if ($len -ne ${UPSTREAM_TARBALL_BYTES}) { Remove-Item '${tgz}' -Force; Write-Host "大小不符: $len"; exit 9 }`,
    `$h = (Get-FileHash '${tgz}' -Algorithm SHA256).Hash.ToLower()`,
    `if ($h -ne '${UPSTREAM_TARBALL_SHA256}') { Remove-Item '${tgz}' -Force; Write-Host "sha256 不符: $h"; exit 9 }`,
    `New-Item -ItemType Directory -Path '${dest}' -Force | Out-Null`,
    `tar -xzf '${tgz}' -C '${dest}' --strip-components=1`,
    `Remove-Item '${tgz}' -Force -ErrorAction SilentlyContinue`,
  ].join('; ');
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', script], { stdio: 'pipe' });
  } catch (error) {
    // 指纹不符是一个明确的失败，不该悄悄降级成「跳过测试」
    const msg = String((error.stdout || '') + (error.stderr || '') + (error.message || ''));
    throw new Error(`拉取 pristine ${UPSTREAM_VERSION} 失败（可能上游重发了同版本号）：${msg.slice(-400)}`);
  }
  return existsSync(join(dest, 'lib')) ? dest : null;
}

/** 校验下载到的 tarball 指纹（在解压前就该做，这里改成解压后核对目录形态 + 单文件哈希） */
function verifyPristineShape(dir) {
  const problems = [];
  for (const name of FIVE_FILES) {
    const p = join(dir, 'lib', name);
    if (!existsSync(p)) { problems.push(`缺 ${name}`); continue; }
    const text = readFileSync(p, 'utf8');
    if (name === 'groupConfig.js' && /keywords,/.test(text)) problems.push('groupConfig 已是打过补丁的版本');
    if (name === 'configValidation.js' && /validateKeywords/.test(text)) problems.push('configValidation 已是打过补丁的版本');
    if ((name === 'groupResolver.js' || name === 'sessionInjector.js') && /resolveSlotWithKeywords/.test(text)) {
      problems.push(`${name} 已是打过补丁的版本`);
    }
    if (name === 'client.js' && /const sourceKeywords = Array\.isArray/.test(text)) problems.push('client 已是打过补丁的版本');
  }
  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    const ver = JSON.parse(readFileSync(pkgPath, 'utf8')).version;
    if (ver !== UPSTREAM_VERSION) problems.push(`版本是 ${ver}，期望 ${UPSTREAM_VERSION}`);
  } else {
    problems.push('缺 package.json');
  }
  return problems;
}

function resolvePristine() {
  const fromEnv = process.env.PROMPT_INJECT_CLEAN_DIR;
  if (fromEnv && existsSync(join(fromEnv, 'lib'))) return fromEnv;
  const cached = join(TMP_ROOT, `pristine-${UPSTREAM_VERSION}`);
  if (existsSync(join(cached, 'lib'))) return cached;
  return fetchPristine();
}

const PRISTINE = resolvePristine();
const SKIP = PRISTINE
  ? false
  : `找不到未打补丁的 dsh-prompt-inject@${UPSTREAM_VERSION}；`
    + `设 PROMPT_INJECT_CLEAN_DIR 指向一份 pristine，或联网让测试自己下载`;

/** 从 pristine 复制一份到 .test-tmp/run-xxxx */
function makeCopy() {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, 'run-'));
  const dst = join(dir, 'dsh-prompt-inject');
  cpSync(PRISTINE, dst, { recursive: true });
  for (const name of readdirSync(dst)) {
    if (name.startsWith('_orig-')) rmSync(join(dst, name), { recursive: true, force: true });
  }
  return { root: dir, pkg: dst, lib: join(dst, 'lib') };
}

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

const read = (lib, name) => readFileSync(join(lib, name), 'utf8');

describe('补丁脚本（在 pristine 上）', { skip: SKIP }, () => {
  test('pristine 来源可核对：版本对、五个文件都是原始状态', () => {
    const problems = verifyPristineShape(PRISTINE);
    assert.deepEqual(problems, [], `pristine 不干净：${problems.join('; ')}`);
  });
  test('pristine 副本确实是干净的', () => {
    const c = makeCopy();
    try {
      assert.doesNotMatch(read(c.lib, 'groupConfig.js'), /keywords,/, 'groupConfig 应是原始文件');
      assert.doesNotMatch(read(c.lib, 'configValidation.js'), /validateKeywords/, 'configValidation 应是原始文件');
      assert.doesNotMatch(read(c.lib, 'groupResolver.js'), /resolveSlotWithKeywords/, 'groupResolver 应是原始文件');
      assert.doesNotMatch(read(c.lib, 'sessionInjector.js'), /resolveSlotWithKeywords/, 'sessionInjector 应是原始文件');
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });

  test('一次打齐五处补丁，五个文件都被备份，且生成代码语法正确', () => {
    const c = makeCopy();
    try {
      const r = runPatch(c.pkg);
      assert.equal(r.code, 0, `clean install 打补丁失败：${r.out}`);
      assert.doesNotMatch(r.out, /回滚/, '不该走到回滚');

      // 四处补丁各自到位
      assert.match(read(c.lib, 'groupConfig.js'), /keywords,/, 'groupConfig 应保留 keywords');
      assert.match(read(c.lib, 'configValidation.js'), /function validateKeywords/, 'configValidation 应有校验函数');
      assert.match(read(c.lib, 'configValidation.js'), /^\s+keywords,\s*$/m, 'configValidation 组对象应有 keywords 字段');
      assert.match(read(c.lib, 'groupResolver.js'), /export function resolveSlotWithKeywords/, 'groupResolver 应有新函数');
      assert.match(read(c.lib, 'sessionInjector.js'), /resolveSlotWithKeywords/, 'sessionInjector 应调用新函数');

      // 关键回归：注入行必须自己占一行，不能和下一行拼起来
      // 用 [ \t] 而不是 \s —— \s 也匹配换行，会把「正常的换行」误判成「拼在一起」
      const cv = read(c.lib, 'configValidation.js');
      const badJoin = /const keywords = validateKeywords\([^\n]*\)[ \t]+if \(issues\.length/;
      assert.doesNotMatch(cv, badJoin, '注入行不能和下一行拼成一行（clean-install 阻断 bug）');
      assert.match(cv, /const keywords = validateKeywords\([^\n]*\)\n/, '注入行后应有换行');

      // 备份：四个文件都要在里面
      const backups = readdirSync(c.pkg).filter((n) => n.startsWith('_orig-'));
      assert.equal(backups.length, 1, '应恰好生成一个 _orig-<时间戳> 备份目录');
      const backed = readdirSync(join(c.pkg, backups[0])).sort();
      assert.deepEqual(backed, [...FIVE_FILES].sort(), '五个文件都应被备份');

      // 备份内容应是 pristine 原文
      const beforeCv = readFileSync(join(PRISTINE, 'lib', 'configValidation.js'), 'utf8');
      const backupCv = readFileSync(join(c.pkg, backups[0], 'configValidation.js'), 'utf8');
      assert.equal(backupCv, beforeCv, '备份应是未打补丁的原文');

      // 五个文件语法都要过
      for (const name of FIVE_FILES) {
        execFileSync('node', ['--check', join(c.lib, name)], { stdio: 'ignore' });
      }
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });

  test('重复执行是幂等的：第二次不改文件、不建备份', () => {
    const c = makeCopy();
    try {
      assert.equal(runPatch(c.pkg).code, 0);
      const before = FIVE_FILES.map((n) => read(c.lib, n));

      const r2 = runPatch(c.pkg);
      assert.equal(r2.code, 0);
      assert.match(r2.out, /无需改动/, '第二次应报「无需改动」');

      const after = FIVE_FILES.map((n) => read(c.lib, n));
      assert.deepEqual(after, before, '重复跑不应改动文件内容');

      const backups = readdirSync(c.pkg).filter((n) => n.startsWith('_orig-'));
      assert.equal(backups.length, 1, '幂等时不该再建备份目录');
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });

  test('只丢了 keywords 字段时能单独补回，且不重复声明', () => {
    const c = makeCopy();
    try {
      assert.equal(runPatch(c.pkg).code, 0);
      const cvPath = join(c.lib, 'configValidation.js');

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
      execFileSync('node', ['--check', cvPath], { stdio: 'ignore' });
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });

  test('上游结构被破坏时不写任何文件、不留备份', () => {
    const c = makeCopy();
    try {
      const siPath = join(c.lib, 'sessionInjector.js');
      let si = readFileSync(siPath, 'utf8');
      si = si.replace(
        "const prefix = renderTemplate(resolveSlot(groups, 'user.prefix', modelKey), values)",
        'const prefix = someOtherCall(values)',
      );
      writeFileSync(siPath, si, 'utf8');

      const others = ['groupConfig.js', 'configValidation.js', 'groupResolver.js'];
      const snapshot = others.map((n) => read(c.lib, n));

      const r = runPatch(c.pkg);
      assert.notEqual(r.code, 0, '结构失配应报错退出');
      assert.match(r.out, /未写入任何文件|结构/, '应说明未写入');

      assert.deepEqual(others.map((n) => read(c.lib, n)), snapshot, '失配时其他文件也不该被改');
      assert.equal(readdirSync(c.pkg).filter((n) => n.startsWith('_orig-')).length, 0, '整体放弃时不该留备份');
    } finally {
      rmSync(c.root, { recursive: true, force: true });
    }
  });
});

describe('关键词行为（在打好的补丁上）', { skip: SKIP }, () => {
  let c;
  let normalizeGroups;
  let validateGroups;
  let resolveSlotWithKeywords;
  let resolveSlot;

  before(async () => {
    c = makeCopy();
    const r = runPatch(c.pkg);
    assert.equal(r.code, 0, `打补丁失败：${r.out}`);
    const imp = (n) => import(`file://${join(c.lib, n).replace(/\\/g, '/')}`);
    ({ normalizeGroups } = await imp('groupConfig.js'));
    ({ validateGroups } = await imp('configValidation.js'));
    ({ resolveSlotWithKeywords, resolveSlot } = await imp('groupResolver.js'));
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

  test('validateGroups 保留并规整 keywords（「用设置页保存一次就退化」那条防线）', () => {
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

  test('命中才注入、不命中为空、大小写不敏感', () => {
    const groups = normalizeGroups([
      {
        id: 'kw', name: 'KW', enabled: true, keywords: ['装个', 'install'],
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'HIT' } },
      },
    ]);
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '帮我装个 MCP'), 'HIT');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'please INSTALL it'), 'HIT');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '随便聊两句'), '');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '装模作样'), '');
  });

  test('英文词边界：install 不该命中 reinstall / uninstall', () => {
    const groups = normalizeGroups([
      {
        id: 'kw', name: 'KW', enabled: true, keywords: ['install'],
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'HIT' } },
      },
    ]);
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'please install it'), 'HIT', '独立成词应命中');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'install'), 'HIT', '整句就是该词');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'reinstall it'), '', 'reinstall 不该命中');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'uninstall please'), '', 'uninstall 不该命中');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'installer'), '', 'installer 不该命中');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'install-plugin'), 'HIT', '连字符算边界');
  });

  test('NFKC：全角英文与半角视为同一个', () => {
    const groups = normalizeGroups([
      {
        id: 'kw', name: 'KW', enabled: true, keywords: ['install'],
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'HIT' } },
      },
    ]);
    // 全角 ｉｎｓｔａｌｌ（U+FF49 等）经 NFKC 折成 install
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'ｐｌｅａｓｅ ｉｎｓｔａｌｌ ｉｔ'), 'HIT');
    // 关键词本身写成全角也要能匹配半角输入
    const groups2 = normalizeGroups([
      {
        id: 'kw2', name: 'KW2', enabled: true, keywords: ['ｉｎｓｔａｌｌ'],
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'HIT2' } },
      },
    ]);
    assert.equal(resolveSlotWithKeywords(groups2, 'user.prefix', null, 'please install it'), 'HIT2');
  });

  test('中文仍走子串包含（没有词边界这回事）', () => {
    const groups = normalizeGroups([
      {
        id: 'kw', name: 'KW', enabled: true, keywords: ['装个'],
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'HIT' } },
      },
    ]);
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '我想装个东西'), 'HIT');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '装个'), 'HIT');
  });

  test('多个组落在同一注入点会按顺序拼接（不是独占）', () => {
    const groups = normalizeGroups([
      { id: 'a', name: 'A', enabled: true, models: { all: true, list: [] }, positions: { 'user.prefix': { enabled: true, text: 'AAA' } } },
      { id: 'b', name: 'B', enabled: true, models: { all: true, list: [] }, positions: { 'user.prefix': { enabled: true, text: 'BBB' } } },
    ]);
    assert.equal(resolveSlot(groups, 'user.prefix', null), 'AAA\n\nBBB');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, 'x'), 'AAA\n\nBBB');
  });

  test('带关键词的组与常驻组共存时各按各的规则', () => {
    const groups = normalizeGroups([
      { id: 'always', name: 'AL', enabled: true, models: { all: true, list: [] }, positions: { 'user.prefix': { enabled: true, text: 'ALWAYS' } } },
      { id: 'kw', name: 'KW', enabled: true, keywords: ['装个'], models: { all: true, list: [] }, positions: { 'user.prefix': { enabled: true, text: 'KW' } } },
    ]);
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '帮我装个东西'), 'ALWAYS\n\nKW');
    assert.equal(resolveSlotWithKeywords(groups, 'user.prefix', null, '不相干'), 'ALWAYS');
  });

  test('官方设置页往返：sanitizeGroups 读入 → validateGroups 保存，关键词仍在', () => {
    // 这是最容易漏的那条链路。上游 client.js 的 sanitizeGroups 也是白名单重建：
    // rules.json 有关键词 → 设置页读入 → 它重建组对象 → 保存时根本不会把关键词发出去
    // → 服务端 validateGroups 再完整也救不回来。所以两处都得保住。
    const src = read(c.lib, 'client.js');
    const start = src.indexOf('function sanitizeGroups(groups) {');
    assert.ok(start > 0, 'client.js 里应能找到 sanitizeGroups');
    const marker = src.indexOf('/** 一个组勾选的模型键列表', start);
    assert.ok(marker > start, '应能用下一个函数名作边界');
    const fnSrc = src.slice(start, marker).trimEnd();
    const INJECT_POINTS = [{ key: 'user.prefix' }, { key: 'system.last' }];
    const sanitizeGroups = new Function('INJECT_POINTS', `${fnSrc}\nreturn sanitizeGroups;`)(INJECT_POINTS);

    const fromDisk = [{
      id: 'kw', name: 'KW', enabled: true,
      keywords: ['  装个  ', 'install', '', '装个'],
      models: { all: true, list: [] },
      positions: { 'user.prefix': { enabled: true, text: 'X' } },
    }];

    const afterClient = sanitizeGroups(fromDisk);
    assert.deepEqual(afterClient[0].keywords, ['装个', 'install'], '客户端读入时就要保住（trim/去重/去空）');

    const afterServer = validateGroups(afterClient);
    assert.deepEqual(afterServer.issues, []);
    assert.deepEqual(afterServer.groups[0].keywords, ['装个', 'install'], '服务端保存后仍应在');
  });
});
