/**
 * 安装器的端到端测试（装配 → 重装 → 卸载）。
 *
 * 全程用临时 DSH_HOME，不碰本机真配置。
 *
 * 抓过三个真 bug，都在这里守：
 *   1. 早期只打印「需要手动加 bundles」就宣告完成 —— 假装配
 *   2. 重装会覆盖 package.json.bak-panel-*，把「已装配版」当最新备份 —— 卸载还原不掉
 *   3. -Uninstall -WithPanel 依赖上游包存在 —— 先卸上游就清不掉面板
 *
 * junction 只在 Windows 上可建，其它平台整组跳过（会在日志里明确写 skipped，不是静默通过）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ensurePristine, TMP_ROOT, REPO } from './_pristine.mjs';

const INSTALL_PS = join(REPO, 'install.ps1');
const PATCH_PS = join(REPO, 'patches', 'reapply-prompt-inject-keywords.ps1');
const IS_WINDOWS = process.platform === 'win32';

/** 造一个临时 home：一个 desktop profile + 一份打好补丁的上游包 */
function makeEnv() {
  mkdirSync(TMP_ROOT, { recursive: true });
  const home = mkdtempSync(join(TMP_ROOT, 'inst-'));
  const profile = join(home, 'profiles', 'desktop');
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    join(profile, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile',
      version: '1.0.0',
      dependencies: {},
      dsh: { profile: { bundles: ['core'] } },
    }, null, 2) + '\n',
    'utf8',
  );

  // 上游包：从 pristine 复制一份，再打补丁
  const pkg = join(home, 'upstream', 'dsh-prompt-inject');
  cpSync(ensurePristine(), pkg, { recursive: true });
  execFileSync('pwsh', ['-NoProfile', '-File', PATCH_PS, '-Dir', pkg], { stdio: 'ignore' });

  return { home, profile, pkg };
}

function runInstall(home, args) {
  try {
    const out = execFileSync('pwsh', ['-NoProfile', '-File', INSTALL_PS, ...args], {
      env: { ...process.env, DSH_HOME: home },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` };
  }
}

const readPkg = (profile) => readFileSync(join(profile, 'package.json'), 'utf8');

describe('安装器（临时 profile）', { skip: IS_WINDOWS ? false : 'junction 只在 Windows 上可建' }, () => {
  test('装配三项齐全，退出 0', () => {
    const { home, profile, pkg } = makeEnv();
    try {
      const r = runInstall(home, ['-WithPanel', '-Dir', pkg]);
      assert.equal(r.code, 0, `装配失败：${r.out.slice(-600)}`);
      assert.match(r.out, /面板装配完成，三项齐全/);

      const text = readPkg(profile);
      assert.match(text, /"dsh-rules-panel"\s*:\s*"link:/, 'dependencies 应写入 link 条目');
      assert.match(text, /"bundles"[\s\S]{0,200}?"dsh-rules-panel"/, 'bundles 应含 dsh-rules-panel');
      assert.ok(existsSync(join(profile, 'node_modules', 'dsh-rules-panel', 'package.json')), 'junction 应可用');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('重复装配保留第一份备份，不覆盖成「已装配版」', () => {
    const { home, profile, pkg } = makeEnv();
    try {
      assert.equal(runInstall(home, ['-WithPanel', '-Dir', pkg]).code, 0);
      const firstBak = readdirSync(profile).filter((n) => n.startsWith('package.json.bak-panel-'));

      assert.equal(runInstall(home, ['-WithPanel', '-Dir', pkg]).code, 0);
      const secondBak = readdirSync(profile).filter((n) => n.startsWith('package.json.bak-panel-'));

      assert.equal(secondBak.length, firstBak.length, '不该新增备份文件');
      // 那份备份必须是「装配前」的干净状态
      const bakText = readPkg(profile).length; // 只用来确认文件还在
      const bak = readFileSync(join(profile, firstBak[0]), 'utf8');
      assert.doesNotMatch(bak, /dsh-rules-panel/, '备份应是装配前的干净状态，不该含 dsh-rules-panel');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('卸载把三项都清干净，退出 0', () => {
    const { home, profile, pkg } = makeEnv();
    try {
      assert.equal(runInstall(home, ['-WithPanel', '-Dir', pkg]).code, 0);

      const r = runInstall(home, ['-Uninstall', '-WithPanel']);
      assert.equal(r.code, 0, `卸载失败：${r.out.slice(-600)}`);
      assert.match(r.out, /dependencies 残留\s+已清/);
      assert.match(r.out, /bundles 残留\s+已清/);

      const text = readPkg(profile);
      assert.doesNotMatch(text, /dsh-rules-panel/, 'package.json 不该再有 dsh-rules-panel');
      assert.ok(!existsSync(join(profile, 'node_modules', 'dsh-rules-panel')), 'junction 应已删除');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('卸载不依赖上游包存在（先卸上游也能清面板）', () => {
    const { home, profile, pkg } = makeEnv();
    try {
      assert.equal(runInstall(home, ['-WithPanel', '-Dir', pkg]).code, 0);
      // 把上游包整个删掉，模拟「先卸了上游」
      rmSync(join(home, 'upstream'), { recursive: true, force: true });

      const r = runInstall(home, ['-Uninstall', '-WithPanel']);
      assert.equal(r.code, 0, `面板卸载不该依赖上游：${r.out.slice(-600)}`);
      assert.doesNotMatch(readPkg(profile), /dsh-rules-panel/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('-Check 只读，不改任何文件', () => {
    const { home, profile, pkg } = makeEnv();
    try {
      const before = readPkg(profile);
      const r = runInstall(home, ['-Check', '-Dir', pkg]);
      assert.equal(r.code, 0);
      assert.match(r.out, /5 \/ 5 处已就位/);
      assert.equal(readPkg(profile), before, '-Check 不该动 profile');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
