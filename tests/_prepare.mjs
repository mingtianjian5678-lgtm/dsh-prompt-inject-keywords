/**
 * 测试前的统一预热：把 pristine 下好。
 *
 * `npm test` 会先跑这个（package.json 的 pretest），
 * 这样进到具体测试时缓存已经就位，不需要每个文件自己去竞速下载 ——
 * 之前 matcher-parity 就是因为在 patch-and-keywords 还没下完时查缓存，
 * 整个 describe 被 SKIP，而总览照样显示全绿。
 */
import { ensurePristine, verifyPristineShape, UPSTREAM_VERSION } from './_pristine.mjs';

try {
  const dir = ensurePristine();
  const problems = verifyPristineShape(dir);
  if (problems.length) {
    console.error(`pristine ${UPSTREAM_VERSION} 不干净：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`pristine ${UPSTREAM_VERSION} 就位：${dir}`);
} catch (error) {
  console.error(String(error && error.message || error));
  process.exit(1);
}
