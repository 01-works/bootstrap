import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync, symlinkSync, lstatSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script = fileURLToPath(new URL('./agent-memory.mjs', import.meta.url));
function fixture(t, { settings, codex = 'false', codexConfig = 'model_auto_compact_token_limit = 200000\n' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-agent-memory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, '.claude/settings.json'), state = join(root, 'codex-memories');
  for (const dir of [dirname(file), join(root, 'bin')]) mkdirSync(dir);
  if (settings !== undefined) writeFileSync(file, settings, { mode: 0o600 });
  const codexFile = join(root, '.codex/config.toml');
  if (codexConfig !== null) {
    mkdirSync(dirname(codexFile));
    writeFileSync(codexFile, codexConfig, { mode: 0o600 });
  }
  writeFileSync(state, codex);
  writeFileSync(join(root, 'bin/codex'), `#!/bin/sh
[ -z "$CODEX_HOME" ] || exit 9
case "$*" in
  'features list') printf 'external_agent_memory_import  under development  true\\nmemories   stable   %s\\n' "$(cat '${state}')" ;;
  'features disable memories') printf false >'${state}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, HOME: root, CODEX_HOME: join(root, 'other'), PATH: `${join(root, 'bin')}:/usr/bin:/bin` }, encoding: 'utf8'
  });
  return { root, file, codexFile, run, codexState: () => readFileSync(state, 'utf8') };
}

test('기존 설정의 다른 값과 권한을 유지하고 메모리만 끈다. 자동 요약 창은 넣지 않는다. 다시 실행해도 그대로', t => {
  const f = fixture(t, { settings: '{"model":"x","autoMemoryEnabled":true,"permissions":{"allow":["a"]}}', codex: 'true' });
  assert.equal(f.run('--check').status, 1);
  assert.equal(f.run('--dry-run').status, 0);
  assert.equal(JSON.parse(readFileSync(f.file, 'utf8')).autoMemoryEnabled, true, '미리보기는 바꾸지 않음');
  assert.equal(f.codexState(), 'true');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(f.file, 'utf8')),
    { model: 'x', autoMemoryEnabled: false, permissions: { allow: ['a'] }, cleanupPeriodDays: 184 });
  assert.equal(statSync(f.file).mode & 0o777, 0o600);
  assert.equal(f.codexState(), 'false');
  assert.deepEqual(readdirSync(dirname(f.file)), ['settings.json'], '임시 파일 없음');
  const after = readFileSync(f.file, 'utf8');
  assert.equal(f.run().status, 0);
  assert.equal(readFileSync(f.file, 'utf8'), after);
  assert.equal(f.run('--check').status, 0);
});

test('기기에서 정한 자동 요약 창과 모델별 숫자 값은 그대로 둔다. 메모리를 끄며 다시 쓸 때도 유지한다', t => {
  const f = fixture(t, { settings: '{"cleanupPeriodDays":184,"autoMemoryEnabled":false,"autoCompactWindow":600000}' });
  const before = readFileSync(f.file, 'utf8');
  assert.equal(f.run('--check').status, 0);
  assert.equal(f.run().status, 0);
  assert.equal(readFileSync(f.file, 'utf8'), before);
  const g = fixture(t, { settings: '{"cleanupPeriodDays":184,"autoMemoryEnabled":true,"autoCompactWindow":600000,"modelSettings":{"m":{"autoCompactWindow":300000}}}' });
  assert.equal(g.run().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(g.file, 'utf8')),
    { cleanupPeriodDays: 184, autoMemoryEnabled: false, autoCompactWindow: 600000, modelSettings: { m: { autoCompactWindow: 300000 } } });
  const h = fixture(t, { settings: '{"cleanupPeriodDays":184,"autoMemoryEnabled":false,"autoCompactWindow":250000,"modelSettings":{"m":{"autoCompactWindow":300000}}}' });
  assert.equal(h.run().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(h.file, 'utf8')),
    { cleanupPeriodDays: 184, autoMemoryEnabled: false, modelSettings: { m: { autoCompactWindow: 300000 } } });
});

test('이전 기본값과 같은 자동 요약 창(250000·400000)만 지워 auto를 쓰게 하고, 다른 값은 유지한다', t => {
  for (const value of [250000, 400000]) {
    const f = fixture(t, { settings: `{"model":"x","cleanupPeriodDays":184,"autoMemoryEnabled":false,"autoCompactWindow":${value},"modelSettings":{"m":{"autoCompactWindow":"auto"}}}` });
    assert.equal(f.run('--check').status, 1);
    assert.equal(f.run('--dry-run').status, 0);
    assert.equal(JSON.parse(readFileSync(f.file, 'utf8')).autoCompactWindow, value, '미리보기는 바꾸지 않음');
    assert.equal(f.run().status, 0);
    assert.deepEqual(JSON.parse(readFileSync(f.file, 'utf8')),
      { model: 'x', cleanupPeriodDays: 184, autoMemoryEnabled: false, modelSettings: { m: { autoCompactWindow: 'auto' } } });
    assert.equal(f.run('--check').status, 0);
  }
});

test('기록 보존 기간이 없거나 184일보다 짧으면 184로 올리고, 더 긴 값은 그대로 둔다', t => {
  for (const [before, after] of [[undefined, 184], [30, 184], [184, 184], [365, 365]]) {
    const f = fixture(t, { settings: JSON.stringify({ autoMemoryEnabled: false, cleanupPeriodDays: before, model: 'x' }) });
    assert.equal(f.run('--check').status, before === after ? 0 : 1);
    assert.equal(f.run('--dry-run').status, 0);
    assert.equal(JSON.parse(readFileSync(f.file, 'utf8')).cleanupPeriodDays, before, '미리보기는 바꾸지 않음');
    assert.equal(f.run().status, 0);
    assert.deepEqual(JSON.parse(readFileSync(f.file, 'utf8')), { autoMemoryEnabled: false, cleanupPeriodDays: after, model: 'x' });
    assert.equal(f.run('--check').status, 0);
  }
});

test('기록 보존 기간이 정수가 아니면 184로 고친다', t => {
  for (const value of ['365', [365], 365.5, true, null]) {
    const f = fixture(t, { settings: JSON.stringify({ autoMemoryEnabled: false, cleanupPeriodDays: value }) });
    assert.equal(f.run('--check').status, 1, JSON.stringify(value));
    assert.equal(f.run().status, 0);
    assert.equal(JSON.parse(readFileSync(f.file, 'utf8')).cleanupPeriodDays, 184);
    assert.equal(f.run('--check').status, 0);
  }
});

test('Codex 자동 요약 한도가 없으면 첫 표 앞에 넣고, 있으면 그대로 둔다', t => {
  const config = '# 메모\nmodel = "x"\nlist = [\n  [1, 2],\n]\n\n[profiles.a]\nmodel_auto_compact_token_limit = 1\n';
  const f = fixture(t, { settings: '{"cleanupPeriodDays":184,"autoMemoryEnabled":false}', codexConfig: config });
  assert.equal(f.run('--check').status, 1);
  assert.equal(f.run('--dry-run').status, 0);
  assert.equal(readFileSync(f.codexFile, 'utf8'), config, '미리보기는 바꾸지 않음');
  assert.equal(f.run().status, 0);
  const after = readFileSync(f.codexFile, 'utf8');
  assert.equal(after, `model_auto_compact_token_limit = 200000\n${config}`);
  assert.equal(statSync(f.codexFile).mode & 0o777, 0o600);
  assert.equal(f.run().status, 0);
  assert.equal(readFileSync(f.codexFile, 'utf8'), after);

  const own = 'model = "x"\nmodel_auto_compact_token_limit = 150000\n';
  const g = fixture(t, { settings: '{"cleanupPeriodDays":184,"autoMemoryEnabled":false}', codexConfig: own });
  assert.equal(g.run('--check').status, 0);
  assert.equal(g.run().status, 0);
  assert.equal(readFileSync(g.codexFile, 'utf8'), own);
});

test('손상된 설정은 그대로 두고 실패하며 Codex는 계속 처리한다', t => {
  const f = fixture(t, { settings: '{broken', codex: 'true' });
  assert.equal(f.run().status, 1);
  assert.equal(readFileSync(f.file, 'utf8'), '{broken');
  assert.equal(f.codexState(), 'false');
});

test('저장소 링크는 고치지 않고 실제 값으로 판정한다', t => {
  const f = fixture(t);
  const target = join(f.root, 'repo.json');
  symlinkSync(target, f.file);
  writeFileSync(target, '{}');
  assert.equal(f.run().status, 1);
  assert.equal(readFileSync(target, 'utf8'), '{}');
  writeFileSync(target, '{"cleanupPeriodDays":184,"autoMemoryEnabled":false}');
  assert.equal(f.run().status, 0);
  assert.ok(lstatSync(f.file).isSymbolicLink());
});

test('설정이 없으면 만들지 않고 알린다', t => {
  const f = fixture(t);
  assert.equal(f.run().status, 1);
  assert.equal(existsSync(f.file), false);
});
