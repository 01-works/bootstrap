import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repo = fileURLToPath(new URL('..', import.meta.url));

// doctor의 개인 Chrome 데이터 검사만 임시 HOME에서 실행한다. 종료 코드 0 통과, 2 수동 작업 대기.
function personalChrome(t, { state, plist } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'bootstrap-doctor-test-'));
  t.after(() => { chmodSync(home, 0o700); rmSync(home, { recursive: true, force: true }); });
  const chrome = join(home, 'Library/Application Support/Google/Chrome');
  if (state) {
    mkdirSync(chrome, { recursive: true });
    writeFileSync(join(chrome, 'Local State'), '{}');
    if (state === 'blocked') chmodSync(join(chrome, 'Local State'), 0o000);
  }
  if (plist) {
    mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true });
    writeFileSync(join(home, 'Library/LaunchAgents/local.bootstrap.paseo.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>ProgramArguments</key><array><string>${plist}</string><string>daemon</string></array></dict></plist>`);
  }
  const script = readFileSync(join(repo, 'scripts/doctor.sh'), 'utf8');
  const check = script.slice(script.indexOf('# 개인 Chrome 데이터'), script.indexOf('step "heavy 대기열"'));
  const r = spawnSync('/bin/bash', ['-c', 'source "$BOOTSTRAP_ROOT/scripts/lib.sh"\nstatus=0; pass() { ok "$*"; }; wait_for_user() { warn "$*"; status=2; }\n' + check + '\nexit "$status"'],
    { env: { ...process.env, HOME: home, BOOTSTRAP_ROOT: repo }, encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
}

test('개인 Chrome이 없으면 검사하지 않고, 읽히면 통과한다', t => {
  assert.deepEqual(personalChrome(t), { status: 0, out: '' });
  const ok = personalChrome(t, { state: 'readable' });
  assert.equal(ok.status, 0);
  assert.match(ok.out, /개인 Chrome 데이터 읽기 \(이 셸 기준\)/);
});

test('Local State를 열 수 없으면 꺼짐이 아닌 파일 및 폴더 차단으로 알리고 Paseo 실행 경로를 보여 준다', t => {
  const blocked = personalChrome(t, { state: 'blocked', plist: '/opt/example/bin/paseo' });
  assert.equal(blocked.status, 2);
  assert.match(blocked.out, /원격 디버깅 꺼짐이 아니라 macOS 파일 및 폴더 차단/);
  assert.match(blocked.out, /파일 및 폴더 > \(이 셸을 띄운 실행 주체\) > Google Chrome/);
  assert.match(blocked.out, /Paseo LaunchAgent 실행 경로: \/opt\/example\/bin\/paseo/);

  const noPlist = personalChrome(t, { state: 'blocked' });
  assert.equal(noPlist.status, 2);
  assert.doesNotMatch(noPlist.out, /실행 경로/);
});
