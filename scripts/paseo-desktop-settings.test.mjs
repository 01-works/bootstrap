import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'bootstrap-paseo-desktop-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, 'Library/Application Support/Paseo/desktop-settings.json');
  const run = (args = [], dryRun = '0') => spawnSync(process.execPath,
    [fileURLToPath(new URL('./paseo-desktop-settings.mjs', import.meta.url)), ...args],
    { env: { ...process.env, HOME: home, DRY_RUN: dryRun }, encoding: 'utf8' });
  const write = raw => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, raw);
  };
  return { file, home, run, write };
}

test('두 값만 바꿔 원자적으로 저장하고, 이미 맞으면 파일을 다시 쓰지 않는다', t => {
  const f = fixture(t);
  const before = {
    version: 1,
    settings: { daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: false }, updates: { mode: 'notify' } },
    migrations: { legacyRendererSettingsImported: true, daemonStopOnQuitDefaultApplied: false },
    custom: ['preserve'],
  };
  f.write(JSON.stringify(before));
  const original = statSync(f.file);
  assert.equal(f.run(['--check']).status, 1);
  assert.equal(f.run([], '1').status, 0);
  assert.equal(readFileSync(f.file, 'utf8'), JSON.stringify(before));
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const saved = statSync(f.file);
  assert.notEqual(saved.ino, original.ino, '원본 파일을 제자리에서 고치지 않음');
  assert.deepEqual(readdirSync(dirname(f.file)), ['desktop-settings.json']);
  before.settings.daemon.keepRunningAfterQuit = true;
  before.migrations.daemonStopOnQuitDefaultApplied = true;
  assert.deepEqual(JSON.parse(readFileSync(f.file)), before);
  assert.equal(f.run(['--check']).status, 0);
  assert.equal(f.run().status, 0);
  assert.equal(statSync(f.file).ino, saved.ino);
});

test('처음 설치에서는 dry-run과 check 모두 무변경, 적용하면 앱의 기본값을 쓸 수 있게 필요한 값만 저장한다', t => {
  const f = fixture(t);
  assert.equal(f.run(['--check']).status, 1);
  assert.match(f.run(['--dry-run']).stdout, /\[dry-run\]/);
  assert.equal(existsSync(join(f.home, 'Library')), false);
  assert.equal(f.run().status, 0);
  assert.equal(statSync(f.file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(f.file)), {
    version: 1,
    settings: { daemon: { keepRunningAfterQuit: true } },
    migrations: { daemonStopOnQuitDefaultApplied: true },
  });
});

test('깨진 JSON, 잘못된 설정 객체, 링크는 보존하고 실패로 알린다', t => {
  const f = fixture(t);
  for (const raw of ['{', 'null', '{"settings":{"daemon":["keep"]}}', '{"migrations":null}']) {
    f.write(raw);
    assert.equal(f.run().status, 1, raw);
    assert.equal(readFileSync(f.file, 'utf8'), raw);
  }
  const target = join(f.home, 'linked.json');
  writeFileSync(target, '{}');
  rmSync(f.file);
  symlinkSync(target, f.file);
  assert.equal(f.run().status, 1);
  assert.equal(readFileSync(target, 'utf8'), '{}');
});
