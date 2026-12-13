/**
 * 匹配语义一致性：三处实现必须给出同样的答案。
 *
 * 同一个「关键词是否命中」的判断，被实现了三次：
 *   1. lib/groupResolver.js   —— 真实注入器（决定到底注不注入）
 *   2. tools/dsh-rules.ps1    —— -Why 诊断
 *   3. client/client.js       —— 设置页试句框
 *
 * 三者跨语言（ESM / PowerShell / 浏览器 bundle），没法共享代码。
 * 只要有一处漂移，诊断工具就会在「会不会注入」上给出错误答案 ——
 * 比没有诊断更糟，因为人会拿它判断规则安不安全。
 *
 * 实测过的真实事故：v1.0.8 给注入器加了 NFKC 与英文词边界，
 * 但 -Why 还是旧的 toLowerCase + includes，于是 `-Why "reinstall it"`
 * 报「命中 install，293 字符」，而真实注入器根本不注入。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { ensurePristine, TMP_ROOT, UPSTREAM_VERSION, REPO as PRISTINE_REPO } from './_pristine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const PATCH_SCRIPT = join(REPO, 'patches', 'reapply-prompt-inject-keywords.ps1');
const RULES_PS = join(REPO, 'tools', 'dsh-rules.ps1');

/** 一批必须三边同答案的句子 */
const CASES = [
  ['reinstall it', 'install', false, '词边界：reinstall 不该命中 install'],
  ['uninstall please', 'install', false, '词边界：uninstall 不该命中'],
  ['installer', 'install', false, '词边界：installer 不该命中'],
  ['please install it', 'install', true, '独立成词该命中'],
  ['install', 'install', true, '整句就是该词'],
  ['install-plugin', 'install', true, '连字符算边界'],
  ['INSTALL NOW', 'install', true, '大小写不敏感'],
  ['ｐｌｅａｓｅ ｉｎｓｔａｌｌ', 'install', true, 'NFKC：全角折成半角'],
  ['please install it', 'ｉｎｓｔａｌｌ', true, 'NFKC：关键词写成全角也命中'],
  ['帮我装个东西', '装个', true, '中文子串包含'],
  ['装个', '装个', true, '中文整句'],
  ['装模作样', '装个', false, '中文不误命中'],
  ['升级 dsh 到最新', '升级 dsh', true, '带空格的中文词'],
];

function makeCopy() {
  const pristine = join(TMP_ROOT, `pristine-${UPSTREAM_VERSION}`);
  if (!existsSync(join(pristine, 'lib'))) return null;
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, 'parity-'));
  const dst = join(dir, 'dsh-prompt-inject');
  execFileSync('pwsh', ['-NoProfile', '-Command', `Copy-Item '${pristine}' '${dst}' -Recurse -Force; & '${PATCH_SCRIPT}' -Dir '${dst}' | Out-Null`], { stdio: 'ignore' });
  return { root: dir, lib: join(dst, 'lib') };
}

/** 从 client.js 里抠出 normalizeForMatch / keywordMatches，测真代码而不是复制品 */
function loadClientMatcher() {
  const src = readFileSync(join(REPO, 'plugin', 'dsh-rules-panel', 'client', 'client.js'), 'utf8');
  const start = src.indexOf('const normalizeForMatch =');
  const end = src.indexOf('/* ---------- 关键词编辑器', start);
  if (start < 0 || end < 0) return null;
  const body = src.slice(start, end).trim();
  return new Function(`${body}\nreturn { normalizeForMatch, keywordMatches };`)();
}

/** 用 -Why 跑一句，返回是否命中目标组 */
function whyHits(home, text, groupId) {
  const out = execFileSync('pwsh', ['-NoProfile', '-File', RULES_PS, '-Why', text], {
    env: { ...process.env, DSH_HOME: home },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const line = out.split('\n').find((l) => l.includes(`[${groupId}]`)) || '';
  if (line.includes('关键词未命中')) return false;
  if (line.includes('命中「')) return true;
  // 无关键词的组没有这两种字样，视为「无条件」，这里不该出现
  return null;
}

const COPY = makeCopy();
const SKIP = COPY ? false : `找不到 .test-tmp/pristine-${UPSTREAM_VERSION}，先跑一次 npm test 让它下载`;

describe('匹配语义三边一致', { skip: SKIP }, () => {
  test('client.js 的匹配函数能被加载（防止重构后这里静默跳过）', () => {
    const m = loadClientMatcher();
    assert.ok(m, 'client.js 里应能找到 normalizeForMatch / keywordMatches');
    assert.equal(typeof m.keywordMatches, 'function');
  });

  test('注入器 与 client 对同一批句子答案一致', async () => {
    const imp = (n) => import(`file://${join(COPY.lib, n).replace(/\\/g, '/')}`);
    const { normalizeGroups } = await imp('groupConfig.js');
    const { resolveSlotWithKeywords } = await imp('groupResolver.js');
    const { keywordMatches, normalizeForMatch } = loadClientMatcher();

    for (const [text, kw, want, why] of CASES) {
      const groups = normalizeGroups([{
        id: 'g', name: 'G', enabled: true, keywords: [kw],
        models: { all: true, list: [] },
        positions: { 'user.prefix': { enabled: true, text: 'HIT' } },
      }]);
      const injected = resolveSlotWithKeywords(groups, 'user.prefix', null, text) !== '';
      const clientSays = keywordMatches(normalizeForMatch(text), kw);
      assert.equal(injected, want, `注入器 / ${JSON.stringify(text)} vs ${JSON.stringify(kw)}：${why}`);
      assert.equal(clientSays, want, `client / ${JSON.stringify(text)} vs ${JSON.stringify(kw)}：${why}`);
    }
  });

  test('-Why 与注入器对同一批句子答案一致（这条抓到过真事故）', () => {
    mkdirSync(TMP_ROOT, { recursive: true });
    for (const [text, kw, want, why] of CASES) {
      const home = mkdtempSync(join(TMP_ROOT, 'why-'));
      try {
        const dir = join(home, 'dsh-prompt-inject');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'rules.json'), JSON.stringify({
          version: 2,
          revision: 1,
          groups: [{
            id: 'kw', name: 'KW', enabled: true, keywords: [kw],
            models: { all: true, list: [] },
            positions: { 'user.prefix': { enabled: true, text: 'HIT' } },
          }],
        }, null, 2) + '\n', 'utf8');

        const got = whyHits(home, text, 'kw');
        assert.equal(got, want, `-Why / ${JSON.stringify(text)} vs ${JSON.stringify(kw)}：${why}`);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });
});
