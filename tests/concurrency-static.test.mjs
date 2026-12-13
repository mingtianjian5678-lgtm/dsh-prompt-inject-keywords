/**
 * 并发安全的静态检查。
 *
 * 这里测的是「实现还在不在」而不是「行为对不对」——
 * 文件锁、原子写这类东西很难在单进程测试里造出真正的并发窗口，
 * 但很容易在后续重构里被顺手删掉。这一组用例就是防这个。
 *
 * 行为层面的依据见：
 *   · tools/dsh-rules.ps1 —— 实测「有别的持锁时会等待，然后成功」
 *   · plugin/dsh-rules-panel/lib/index.js —— 同样的 O_EXCL 锁 + rename 原子替换
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const read = (p) => readFileSync(p, 'utf8');

describe('并发安全（静态）', () => {
  const ps = read(join(REPO, 'tools', 'dsh-rules.ps1'));
  const js = read(join(REPO, 'plugin', 'dsh-rules-panel', 'lib', 'index.js'));

  test('命令行脚本：有文件锁，且锁住的是整段读-改-写', () => {
    assert.match(ps, /function Acquire-RulesLock/, '应有取锁函数');
    assert.match(ps, /function Release-RulesLock/, '应有释放锁函数');
    assert.match(ps, /'CreateNew'/, '应用 O_EXCL 语义建锁文件');
    // 取锁必须在 try 之前、释放必须在 finally 里
    const lockAt = ps.indexOf('$lock = Acquire-RulesLock');
    const tryAt = ps.indexOf('try {', lockAt);
    const loadAt = ps.indexOf('$rules = Load-Rules', lockAt);
    assert.ok(lockAt > 0, '应调用取锁');
    assert.ok(tryAt > lockAt, '取锁后应进入 try');
    assert.ok(loadAt > tryAt, '读配置必须在拿到锁之后');
    assert.match(ps, /\} finally \{\s*\n\s*Release-RulesLock \$lock/, '释放必须在 finally');
  });

  test('命令行脚本：落盘是临时文件 + 整份替换', () => {
    assert.match(ps, /\[System\.IO\.File\]::Move\(\$tmp, \$file, \$true\)/, '应用 Move(..., overwrite) 原子替换');
    assert.match(ps, /\$tmp = Join-Path \$dir/, '临时文件应与目标同目录（跨卷 rename 不是原子的）');
  });

  test('设置页插件：锁是异步的，不再阻塞事件循环', () => {
    assert.match(js, /async function withLock/, 'withLock 应为 async');
    assert.doesNotMatch(js, /sleepSync/, '同步忙等必须删掉');
    assert.match(js, /await new Promise\(\(r\) => setTimeout\(r, 15\)\)/, '应改成 await 轮询');
    // 两个写操作都必须 await
    const awaits = (js.match(/await withLock\(/g) || []).length;
    assert.equal(awaits, 2, `toggle 与 save 都应 await withLock，实际 ${awaits} 处`);
  });

  test('设置页插件：落盘是 rename 原子替换', () => {
    assert.match(js, /renameSync\(tmp, RULES_FILE\)/, '应用 rename 原子替换');
    assert.match(js, /\.rules\.\$\{process\.pid\}/, '临时文件名应带 pid 防冲突');
  });

  test('设置页插件：readBody 的上限真的生效', () => {
    assert.match(js, /let settled = false/, '应有 settled 标志');
    assert.match(js, /if \(settled\) return;/, '超限后必须丢弃后续 chunk');
    assert.match(js, /text\.length >= limit/, '应按 limit 截断');
  });
});
