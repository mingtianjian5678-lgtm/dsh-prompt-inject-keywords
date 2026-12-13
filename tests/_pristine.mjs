/**
 * 统一的 pristine 准备。
 *
 * 为什么需要单独一个模块：两个测试文件各自找 pristine、各自下载，结果
 * matcher-parity 在 patch-and-keywords 还没下完的时候就去查缓存，
 * 拿不到 → 整个 describe 被 SKIP。日志里写着 `# SKIP 找不到 .test-tmp/pristine-0.3.3`，
 * 而总览却是「24 通过、0 skipped」—— 「看起来全绿，其实三条没跑」。
 *
 * 现在所有需要 pristine 的测试都从这里拿，并且 `npm test` 会先跑一次预热
 * （package.json 的 pretest），保证进到测试时缓存已经就位。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = dirname(HERE);
export const TMP_ROOT = join(REPO, '.test-tmp');

export const UPSTREAM_VERSION = '0.3.3';
// 固定 tarball 指纹：上游若悄悄重发同一个版本号，这里会先炸
export const UPSTREAM_TARBALL_SHA256 = '6b783ecf23ec0c098dff32878c2eb67b54062c54df5ce323b70da19cbe6585f0';
export const UPSTREAM_TARBALL_BYTES = 62054;

export const FIVE_FILES = [
  'groupConfig.js',
  'configValidation.js',
  'groupResolver.js',
  'sessionInjector.js',
  'client.js',
];

/** 只用 pwsh 做下载与解压；node 子进程在很多沙箱里写不了系统 TEMP */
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
    const msg = String((error.stdout || '') + (error.stderr || '') + (error.message || ''));
    throw new Error(`拉取 pristine ${UPSTREAM_VERSION} 失败（可能上游重发了同版本号）：${msg.slice(-400)}`);
  }
  return existsSync(join(dest, 'lib')) ? dest : null;
}

/**
 * 拿到 pristine 目录；拿不到就抛错。
 *
 * 注意这里是 **抛错** 而不是返回 null 让调用方 skip：
 * 「本机没网」应该是红灯，不是绿灯。测试静默跳过比测试失败更危险。
 */
export function ensurePristine() {
  const fromEnv = process.env.PROMPT_INJECT_CLEAN_DIR;
  if (fromEnv && existsSync(join(fromEnv, 'lib'))) return fromEnv;

  const cached = join(TMP_ROOT, `pristine-${UPSTREAM_VERSION}`);
  if (existsSync(join(cached, 'lib'))) return cached;

  const fetched = fetchPristine();
  if (!fetched) {
    throw new Error(
      `拿不到 pristine ${UPSTREAM_VERSION}。`
      + `设 PROMPT_INJECT_CLEAN_DIR 指向一份未打补丁的 0.3.3，或确认网络可用。`,
    );
  }
  return fetched;
}

/** 形态核对：版本对不对、五个文件是不是原始状态 */
export function verifyPristineShape(dir) {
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

/** 当前缓存里有没有 */
export function pristineCached() {
  const cached = join(TMP_ROOT, `pristine-${UPSTREAM_VERSION}`);
  return existsSync(join(cached, 'lib'));
}

export { readdirSync };
