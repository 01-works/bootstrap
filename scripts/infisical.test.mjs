import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseHosts } from './host-table.mjs';
import { INFISICAL, readSecret, runGroup } from './infisical.mjs';

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('배치표: 줄마다 기기ID와 work 값과 선택 이름, #부터는 주석. 허용 문자 밖이거나 틀린 줄이 있으면 전체를 거부한다', () => {
  assert.deepEqual([...parseHosts('# 배치\n\nsrv_a 외주,product-1\n  srv-b\t실험  # 메모\nsrv_c 실험 맥-다섯\n')],
    [['srv_a', { work: '외주,product-1' }], ['srv-b', { work: '실험' }], ['srv_c', { work: '실험', label: '맥-다섯' }]]);
  assert.equal(parseHosts('# 주석만\n').size, 0);
  assert.throws(() => parseHosts('srv_a 외주\nsrv_b\n'), /줄 2/);
  assert.deepEqual(parseHosts('srv_a 외주 Mac.2_x-y\n').get('srv_a'), { work: '외주', label: 'Mac.2_x-y' });
  assert.throws(() => parseHosts('srv_a 외주 맥 하나\n'), /줄 1/, '칸은 세 개까지');
  assert.throws(() => parseHosts('srv_a 외주\nsrv_a 실험\n'), /줄 2: 기기ID가 중복/);
  assert.equal(parseHosts(`srv_a ${'가'.repeat(256)}\n`).get('srv_a').work.length, 256);
  assert.throws(() => parseHosts(`srv_a ${'가'.repeat(257)}\n`), /256자 이하/);
  assert.equal(parseHosts(`srv_a 외주 ${'가'.repeat(64)}\n`).get('srv_a').label.length, 64);
  assert.throws(() => parseHosts(`srv_a 외주 ${'가'.repeat(65)}\n`), /64자 이하/);
  for (const line of ['srv/a 외주', 'srv_a 외주,', 'srv_a ,외주', 'srv_a 외주,,실험', 'srv_a work=x', 'srv_a $(x)', 'srv.a 외주',
    'srv_a 외주 $(x)', 'srv_a 외주 a/b', 'srv_a 외주 이름,둘', "srv_a 외주 '이름'"]) {
    assert.throws(() => parseHosts(`srv_ok 외주\n${line}\n`), /줄 2/, line);
  }
});

// 가짜 infisical: 로그인 프로필·도메인·프로젝트·경로·키·범위 플래그가 맞을 때만 값을 낸다. $FAKE/<상태> 파일로 실패를 흉내 낸다.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-infisical-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin'), fake = join(root, 'fake');
  for (const dir of [bin, fake]) mkdirSync(dir, { recursive: true });
  const f = name => JSON.stringify(join(fake, name));
  writeFileSync(join(bin, 'infisical'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${f('calls')}, args.join(' ') + '\\n');
if (process.env.INFISICAL_TOKEN || process.cwd() !== '/' || args.at(-1) !== '--silent') process.exit(7);
const relogin = () => {
  const login = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.appendFileSync(${f('login-pids')}, login.pid + '\\n');
  login.unref();
};
if (fs.existsSync(${f('hang')})) {
  fs.writeFileSync(${f('hang-pid')}, String(process.pid));
  relogin();
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
  return;
}
const opt = name => args[args.indexOf(name) + 1];
const scoped = opt('--profile') === 'test-profile' && opt('--domain') === ${JSON.stringify(INFISICAL.domain)};
const sub = args.slice(0, 2).join(' ');
if (sub === 'profile current') {
  if (fs.existsSync(${f('logged-out')})) { console.error('error: no profile'); process.exit(1); }
  console.log('test-profile');
} else if (sub === 'login status') {
  if (!scoped) process.exit(6);
  if (fs.existsSync(${f('expired')})) { relogin(); process.exit(1); }
} else if (sub === 'secrets-manager projects') {
  if (!scoped || args[2] !== 'get' || args[3] !== ${JSON.stringify(INFISICAL.projectId)}) process.exit(6);
  if (fs.existsSync(${f('noproject')})) process.exit(1);
} else if (sub === 'secrets get') {
  const personal = args.includes('--secret-overriding=true');
  if (!scoped || opt('--projectId') !== ${JSON.stringify(INFISICAL.projectId)} || opt('--env') !== 'prod' || opt('--path') !== ${JSON.stringify(INFISICAL.path)} ||
      !args.includes('--plain') || !args.includes('--expand=false') || !args.includes('--include-imports=false') ||
      !(personal || args.includes('--secret-overriding=false'))) process.exit(6);
  if (fs.existsSync(${f('denied')})) { console.error('error: request failed'); process.exit(1); }
  if (fs.existsSync(${f('offline')})) {  // 실제 CLI(v0.45.13): 범위를 구분하지 않는 백업을 종료 0으로 내고 stderr에 경고한다
    console.error('Warning: Unable to fetch the latest secret(s) due to connection error, serving secrets from last successful fetch. For more info, run with --debug ');
    process.stdout.write('srv_a 백업범위\\n');
    process.exit(0);
  }
  const file = ${JSON.stringify(fake)} + '/' + args[2] + (personal ? '.personal' : '');
  if (fs.existsSync(file)) process.stdout.write(fs.readFileSync(file, 'utf8') + '\\n');
} else process.exit(9);
`, { mode: 0o755 });
  const read = name => existsSync(join(fake, name)) ? readFileSync(join(fake, name), 'utf8') : '';
  // 실제 자동 갱신과 같이 runGroup으로 실행하고 PATH만 바꾼다. 로그인 토큰 환경 변수는 readSecret이 지워야 한다.
  const secret = (key, personal, { path = `${bin}:/usr/bin:/bin`, ms = 10_000 } = {}) => {
    const deadline = Date.now() + ms;
    return readSecret((command, args, options) => runGroup(command, args, { ...options, env: { ...options.env, PATH: path } }, deadline), key, personal);
  };
  const saved = process.env.INFISICAL_TOKEN;
  process.env.INFISICAL_TOKEN = 'must-not-be-used';
  t.after(() => { if (saved === undefined) delete process.env.INFISICAL_TOKEN; else process.env.INFISICAL_TOKEN = saved; });
  return {
    fake, bin, read: secret,
    set: (name, text = '') => writeFileSync(join(fake, name), text),
    unset: name => rmSync(join(fake, name), { force: true }),
    calls() { const lines = read('calls').split('\n').filter(Boolean); rmSync(join(fake, 'calls'), { force: true }); return lines; },
    loginPids: () => read('login-pids').split('\n').filter(Boolean).map(Number),
  };
}

test('Infisical: 로그인·프로젝트 접근을 먼저 확인하고 배치표 위치의 키 하나만 읽는다. 개인 값은 요청할 때만', async t => {
  const f = fixture(t);
  f.set('HOST_WORK', '# 메모\nsrv_a 외주\n');
  assert.deepEqual(await f.read(), { text: '# 메모\nsrv_a 외주\n\n' });
  const scope = `--profile test-profile --domain ${INFISICAL.domain}`;
  assert.deepEqual(f.calls(), [
    'profile current --plain --silent',
    `login status ${scope} --silent`,
    `secrets-manager projects get ${INFISICAL.projectId} ${scope} --silent`,
    `secrets get HOST_WORK ${scope} --projectId ${INFISICAL.projectId} --env prod --path ${INFISICAL.path} --plain --expand=false --secret-overriding=false --include-imports=false --silent`,
  ], '키 이름만 넘기고, 개인 값·가져온 값·INFISICAL_TOKEN·작업 폴더의 설정을 쓰지 않는다');
  f.set('SITES_CLI_ENROLLMENT', 'disabled');
  f.set('SITES_CLI_ENROLLMENT.personal', 'mine');
  assert.deepEqual(await f.read('SITES_CLI_ENROLLMENT'), { text: 'disabled\n' });
  assert.deepEqual(await f.read('SITES_CLI_ENROLLMENT', true), { text: 'mine\n' });
  assert.match(f.calls().at(-1), /^secrets get SITES_CLI_ENROLLMENT .* --secret-overriding=true --include-imports=false --silent$/);
});

test('Infisical: 없음·실행 권한 없음·미로그인·만료·프로젝트 접근 없음·권한 없음·오프라인 백업·키 없음은 값 없이 짧은 코드만 돌려준다', async t => {
  const f = fixture(t);
  const cases = [
    [() => {}, '키 없음', 4],
    [() => f.set('logged-out'), 'infisical 미로그인', 1],
    [() => { f.unset('logged-out'); f.set('expired'); }, 'infisical 미로그인', 2],
    [() => { f.unset('expired'); f.set('noproject'); }, '프로젝트 접근 안 됨', 3],
    [() => { f.unset('noproject'); f.set('denied'); }, '조회 실패(종료 1)', 4],
  ];
  for (const [arrange, code, calls] of cases) {
    arrange();
    assert.deepEqual(await f.read(), { code }, code);
    assert.equal(f.calls().length, calls, code);
  }
  assert.equal(f.loginPids().length, 1, '만료 세션은 login status에서 멈추고 secrets get까지 가지 않는다');
  assert.ok(!alive(f.loginPids()[0]), '만료 세션이 띄운 재로그인 프로세스를 남기지 않는다');
  f.unset('denied');

  // 사전 확인이 성공해도 백업 경고와 함께 온 값은 범위를 알 수 없어 버린다.
  f.set('HOST_WORK', 'srv_a 외주');
  f.set('offline');
  assert.deepEqual(await f.read(), { code: '오프라인 백업 값' });
  f.unset('offline');

  const noexec = join(f.fake, 'noexec');
  mkdirSync(noexec);
  writeFileSync(join(noexec, 'infisical'), '#!/bin/sh\nexit 0\n', { mode: 0o644 });
  assert.deepEqual(await f.read(undefined, false, { path: `${noexec}:/usr/bin:/bin` }), { code: 'infisical 실행 실패(EACCES)' });
  assert.deepEqual(await f.read(undefined, false, { path: '/usr/bin:/bin' }), { code: 'infisical 없음' });
});

test('Infisical: 멈춘 CLI는 TERM을 무시해도 상한에 프로세스 그룹째 끝내 손자 재로그인도 남기지 않는다', async t => {
  const f = fixture(t);
  f.set('hang');
  const started = Date.now();
  assert.deepEqual(await f.read(undefined, false, { ms: 1500 }), { code: '시간 초과' });
  assert.ok(Date.now() - started < 5000);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.ok(!alive(Number(readFileSync(join(f.fake, 'hang-pid'), 'utf8'))), '멈춘 infisical을 남기지 않는다');
  assert.equal(f.loginPids().length, 1);
  assert.ok(!alive(f.loginPids()[0]), '손자 재로그인 프로세스도 남기지 않는다');
});
