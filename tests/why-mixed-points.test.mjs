/**
 * `-Why` 的混合注入点回归测试。
 *
 * 抓过真事故：一组同时配 keywords + user.prefix + system.last，
 * 关键词不命中时旧版把整组 continue 掉，报「不会触发任何规则，注入 0 字符」，
 * 紧接着又警告「system.* 无条件注入」—— 前后自相矛盾。
 *
 * 真实语义（官方 agent loop 决定）：
 *   · 关键词只作用在 user.prefix / user.suffix
 *   · system.* 永远无条件注入
 *   · 所以「关键词未命中」≠「整组不注入」
 *
 * 这个文件专门钉住这一条，避免以后再把 user.* 的过滤写成整组过滤。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { TMP_ROOT, REPO } from './_pristine.mjs';

const RULES_PS = join(REPO, 'tools', 'dsh-rules.ps1');

/** 造一个只有指定组的临时 DSH_HOME */
function withHome(groups, fn) {
  mkdirSync(TMP_ROOT, { recursive: true });
  const home = mkdtempSync(join(TMP_ROOT, 'why-'));
  try {
    const dir = join(home, 'dsh-prompt-inject');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'rules.json'),
      JSON.stringify({ version: 2, revision: 1, groups }, null, 2) + '\n',
      'utf8',
    );
    return fn(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function runWhy(home, text) {
  return execFileSync('pwsh', ['-NoProfile', '-File', RULES_PS, '-Why', text], {
    env: { ...process.env, DSH_HOME: home },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const MIXED = {
  id: 'mixed',
  name: '混合组',
  enabled: true,
  keywords: ['install'],
  models: { all: true, list: [] },
  positions: {
    'user.prefix': { enabled: true, text: 'USER-PART' },
    'system.last': { enabled: true, text: 'SYSTEM-PART-ALWAYS-ON' },
  },
};

describe('Why 的混合注入点（关键词只管 user.*）', () => {
  test('关键词未命中：system.* 仍注入，不能被报成「注入 0 字符」', () => {
    withHome([MIXED], (home) => {
      const out = runWhy(home, 'hello there');

      assert.doesNotMatch(out, /不会触发任何规则/, '不该说整组不触发 —— system.* 还在注入');
      assert.doesNotMatch(out, /注入 0 字符/, '不该说注入 0 字符');
      assert.match(out, /user\.\* 不注入/, '应说明 user.* 被关键词挡住');
      assert.match(out, /system\.last/, '应指出 system.last 仍在注入');
      // 21 = 'SYSTEM-PART-ALWAYS-ON'.length
      assert.match(out, /21 字符/, '应报出 system.last 那 21 字符');
      assert.match(out, /注入 1 组/, '结论应为注入 1 组');
    });
  });

  test('关键词命中：两个注入点都要算进去', () => {
    withHome([MIXED], (home) => {
      const out = runWhy(home, 'please install it');

      assert.match(out, /命中「install」/);
      assert.match(out, /user\.prefix/, '应列出 user.prefix');
      assert.match(out, /system\.last/, '应列出 system.last');
      // 9 + 21 = 30
      assert.match(out, /30 字符/);
      assert.doesNotMatch(out, /不注入/, '命中时不该出现「不注入」');
    });
  });

  test('只有 system.* 的组：无论关键词都不受影响', () => {
    const onlySystem = {
      id: 'sysonly',
      name: '只有 system',
      enabled: true,
      keywords: ['install'],
      models: { all: true, list: [] },
      positions: { 'system.middle': { enabled: true, text: 'ALWAYS' } },
    };
    withHome([onlySystem], (home) => {
      const out = runWhy(home, '完全不相关的话');
      assert.doesNotMatch(out, /注入 0 字符/, 'system.* 应该照样注入');
      assert.match(out, /6 字符/, 'ALWAYS 是 6 字符');
    });
  });

  test('把 user.* 注入点关掉后，关键词未命中也只剩 system.* 的部分', () => {
    const userOff = {
      ...MIXED,
      positions: {
        'user.prefix': { enabled: false, text: 'USER-PART' },
        'system.last': { enabled: true, text: 'SYSTEM-PART-ALWAYS-ON' },
      },
    };
    withHome([userOff], (home) => {
      const out = runWhy(home, 'hello there');
      assert.match(out, /21 字符/, '关着的注入点不计，只剩 system.last 的 21');
      assert.doesNotMatch(out, /30 字符/, '不该把关掉的 user.prefix 也算进去');
    });
  });

  test('输出里明确声明「未检查模型作用域」', () => {
    withHome([MIXED], (home) => {
      const out = runWhy(home, 'hello there');
      assert.match(out, /未检查模型作用域/, '应注明这一限制，避免被当成完整判定');
    });
  });
});
