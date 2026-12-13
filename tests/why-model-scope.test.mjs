/**
 * `-Model` 作用域判断的测试。
 *
 * 这条参数容易被写成「主结论过滤了、警告没过滤」的两截逻辑 ——
 * 于是同一份输出里，主结论说某组不适用，警告却说它还在注入。
 * 这里把两边都钉住。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { TMP_ROOT, REPO } from './_pristine.mjs';

const RULES_PS = join(REPO, 'tools', 'dsh-rules.ps1');

function withHome(groups, fn) {
  mkdirSync(TMP_ROOT, { recursive: true });
  const home = mkdtempSync(join(TMP_ROOT, 'model-'));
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

function runWhy(home, text, extraArgs = []) {
  return execFileSync('pwsh', ['-NoProfile', '-File', RULES_PS, '-Why', text, ...extraArgs], {
    env: { ...process.env, DSH_HOME: home },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const group = (id, models, text = 'AAAA') => ({
  id,
  name: id,
  enabled: true,
  models,
  positions: { 'system.last': { enabled: true, text } },
});

describe('-Model 作用域', () => {
  test('命中作用范围：all=false 且 list 含该模型 → 计入', () => {
    const g = group('g', { all: false, list: ['deepseek-flash'] });
    withHome([g], (home) => {
      const out = runWhy(home, 'x', ['-Model', 'deepseek-flash']);
      assert.match(out, /4 字符/, '应计入这 4 个字符');
      assert.doesNotMatch(out, /不在模型/, '不该报排除');
      assert.match(out, /已按模型 deepseek-flash 判断作用域/);
    });
  });

  test('排除其他模型：list 不含该模型 → 不计入', () => {
    const g = group('g', { all: false, list: ['deepseek-flash'] });
    withHome([g], (home) => {
      const out = runWhy(home, 'x', ['-Model', 'gpt-4o']);
      assert.match(out, /不在模型 gpt-4o 的作用范围内/, '应明确报排除');
      assert.match(out, /该组限定:\s*deepseek-flash/, '应列出该组限定的模型');
      assert.match(out, /注入 0 组|不会触发任何规则/, '结论应为空');
    });
  });

  test('空列表：不适用于任何模型 → 给了 -Model 一定排除', () => {
    const g = group('g', { all: false, list: [] });
    withHome([g], (home) => {
      const out = runWhy(home, 'x', ['-Model', 'deepseek-flash']);
      assert.match(out, /不在模型 deepseek-flash 的作用范围内/);
      assert.match(out, /空列表 = 不适用任何模型/, '空列表要有明确说明');
    });
  });

  test('all=true：任何模型都适用', () => {
    const g = group('g', { all: true, list: [] });
    withHome([g], (home) => {
      const out = runWhy(home, 'x', ['-Model', 'whatever-model']);
      assert.doesNotMatch(out, /不在模型/);
      assert.match(out, /4 字符/);
    });
  });

  test('不给 -Model：不判作用域，但必须声明「未检查」', () => {
    const g = group('g', { all: false, list: ['deepseek-flash'] });
    withHome([g], (home) => {
      const out = runWhy(home, 'x');
      assert.match(out, /4 字符/, '不判就全算');
      assert.match(out, /未检查模型作用域/, '必须声明这个限制');
    });
  });

  test('混合注入点的警告也跟着 -Model 过滤（不能主结论排除、警告还列）', () => {
    const flash = {
      id: 'm-flash', name: 'flash', enabled: true, keywords: ['install'],
      models: { all: false, list: ['deepseek-flash'] },
      positions: {
        'user.prefix': { enabled: true, text: 'USERPART' },
        'system.last': { enabled: true, text: 'SYSPART' },
      },
    };
    const gpt = {
      id: 'm-gpt', name: 'gpt', enabled: true, keywords: ['install'],
      models: { all: false, list: ['gpt-4o'] },
      positions: {
        'user.prefix': { enabled: true, text: 'USR2' },
        'system.middle': { enabled: true, text: 'SYS2' },
      },
    };

    withHome([flash, gpt], (home) => {
      const out = runWhy(home, 'hello', ['-Model', 'deepseek-flash']);

      // 主结论只含 flash
      assert.match(out, /注入 1 组/);

      // 警告段只该出现 m-flash，不能出现 m-gpt
      const warnStart = out.indexOf('注意：下面这些组配了关键词');
      assert.ok(warnStart > 0, '应出现混合注入点警告');
      const warnBlock = out.slice(warnStart);
      assert.match(warnBlock, /m-flash/, '警告里应有 m-flash');
      assert.doesNotMatch(warnBlock, /m-gpt/, '警告里不该出现被模型排除的 m-gpt');
    });
  });
});
