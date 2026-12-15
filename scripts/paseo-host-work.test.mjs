import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { INFISICAL, parseHosts, plan, planLabels } from './paseo-host-work.mjs';

const script = new URL('./paseo-host-work.mjs', import.meta.url).pathname;

test('배치표: 줄마다 serverId와 work 값과 선택 이름, #부터는 주석. 허용 문자 밖이거나 틀린 줄이 있으면 전체를 거부한다', () => {
  assert.deepEqual([...parseHosts('# 배치\n\nsrv_a 외주,product-1\n  srv-b\t실험  # 메모\nsrv_c 실험 맥-다섯\n')],
    [['srv_a', { work: '외주,product-1' }], ['srv-b', { work: '실험' }], ['srv_c', { work: '실험', label: '맥-다섯' }]]);
  assert.equal(parseHosts('# 주석만\n').size, 0);
  assert.throws(() => parseHosts('srv_a 외주\nsrv_b\n'), /줄 2/);
  assert.deepEqual(parseHosts('srv_a 외주 Mac.2_x-y\n').get('srv_a'), { work: '외주', label: 'Mac.2_x-y' });
  assert.throws(() => parseHosts('srv_a 외주 맥 하나\n'), /줄 1/, '칸은 세 개까지');
  assert.throws(() => parseHosts('srv_a 외주\nsrv_a 실험\n'), /줄 2: serverId가 중복/);
  assert.equal(parseHosts(`srv_a ${'가'.repeat(256)}\n`).get('srv_a').work.length, 256);
  assert.throws(() => parseHosts(`srv_a ${'가'.repeat(257)}\n`), /256자 이하/);
  assert.equal(parseHosts(`srv_a 외주 ${'가'.repeat(64)}\n`).get('srv_a').label.length, 64);
  assert.throws(() => parseHosts(`srv_a 외주 ${'가'.repeat(65)}\n`), /64자 이하/);
  for (const line of ['srv/a 외주', 'srv_a 외주,', 'srv_a ,외주', 'srv_a 외주,,실험', 'srv_a work=x', 'srv_a $(x)', 'srv.a 외주',
    'srv_a 외주 $(x)', 'srv_a 외주 a/b', 'srv_a 외주 이름,둘', "srv_a 외주 '이름'"]) {
    assert.throws(() => parseHosts(`srv_ok 외주\n${line}\n`), /줄 2/, line);
  }
});

test('계획: 등록된 host 중 배치표에 있고 값이 다른 것만, work 밖 metadata가 있으면 건너뛴다', () => {
  const hosts = [
    { registrationId: 'r1', serverId: 'srv_a', metadata: { work: '실험' } },
    { registrationId: 'r2', serverId: 'srv_b', metadata: { work: 'verifier', team: 'x' } },
    { registrationId: 'r3', serverId: 'srv_c' },
    { registrationId: 'r4', serverId: 'srv_x', metadata: { work: '외주' } },
    { registrationId: 'r5', serverId: 'srv_d', metadata: { work: '실험', team: 'x' } },
  ];
  const result = plan(hosts, parseHosts('srv_a 외주\nsrv_b verifier\nsrv_c 실험\nsrv_d 외주\nsrv_z 외주\n'));
  assert.deepEqual(result.changes.map(({ host, from, to }) => [host.registrationId, from, to]), [['r1', '실험', '외주'], ['r3', '', '실험']]);
  assert.deepEqual(result.skipped.map(({ host, others }) => [host.registrationId, others]), [['r5', ['team']]], '값이 같으면 다른 키가 있어도 알리지 않는다');
});

test('이름 계획: 배치표에 이름을 적은 등록 host만, 라벨이 다를 때만. work 밖 metadata와 관계없다', () => {
  const hosts = [
    { registrationId: 'r1', serverId: 'srv_a', label: '누구의 iMac', metadata: { work: '실험' } },
    { registrationId: 'r2', serverId: 'srv_b', label: '맥-다' },
    { registrationId: 'r3', serverId: 'srv_c', label: 'c' },
    { registrationId: 'r4', serverId: 'srv_d', metadata: { work: '실험', team: 'x' } },
    { registrationId: 'r5', serverId: 'srv_x', label: 'x' },
  ];
  const changes = planLabels(hosts, parseHosts('srv_a 실험 맥-라\nsrv_b 비서 맥-다\nsrv_c 실험\nsrv_d 실험 맥-나\nsrv_z 외주 없음\n'));
  assert.deepEqual(changes.map(({ host, from, to }) => [host.registrationId, from, to]), [['r1', '누구의 iMac', '맥-라'], ['r4', '', '맥-나']]);
});

// 임시 HOME과 PATH 앞의 가짜 infisical·paseo. 가짜는 쓰는 명령만 알고 호출을 기록한다. 실제 Infisical·데몬은 건드리지 않는다.
// 가짜 infisical: $FAKE/table이 HOST_WORK 값이다(없으면 실제 CLI처럼 종료 0에 빈 값). logged-out·expired·noproject·denied·offline·infisical-hang
// 파일로 실패를 흉내 낸다. 만료(expired)와 멈춤(infisical-hang)은 실제 CLI의 브라우저 재로그인처럼 손자 login 프로세스를 띄운다.
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-host-work-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), bin = join(root, 'bin'), infisicalBin = join(root, 'infisical-bin'), fake = join(root, 'fake');
  for (const dir of [home, bin, infisicalBin, fake]) mkdirSync(dir, { recursive: true });
  const hostsFile = join(fake, 'hosts.json');
  const f = name => JSON.stringify(join(fake, name));
  writeFileSync(join(infisicalBin, 'infisical'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${f('infisical-calls')}, args.join(' ') + '\\n');
if (process.env.INFISICAL_TOKEN || process.cwd() !== '/' || args.at(-1) !== '--silent') process.exit(7);
const relogin = () => {
  const login = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.appendFileSync(${f('login-pids')}, login.pid + '\\n');
  login.unref();
};
if (fs.existsSync(${f('infisical-hang')})) {
  fs.writeFileSync(${f('infisical-hang-pid')}, String(process.pid));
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
  if (!scoped || opt('--projectId') !== ${JSON.stringify(INFISICAL.projectId)} || opt('--env') !== 'prod' || opt('--path') !== ${JSON.stringify(INFISICAL.path)} ||
      args[2] !== 'HOST_WORK' || !args.includes('--plain') || !args.includes('--secret-overriding=false') || !args.includes('--include-imports=false')) process.exit(6);
  if (fs.existsSync(${f('expired')})) { relogin(); setInterval(() => {}, 1000); return; }  // 실제 CLI: 만료 세션이면 브라우저 재로그인을 기다린다
  if (fs.existsSync(${f('denied')})) { console.error('error: request failed'); process.exit(1); }
  if (fs.existsSync(${f('offline')})) {  // 실제 CLI(v0.45.13): 범위를 구분하지 않는 백업을 종료 0으로 내고 stderr에 경고한다
    console.error('Warning: Unable to fetch the latest secret(s) due to connection error, serving secrets from last successful fetch. For more info, run with --debug ');
    process.stdout.write('srv_a 백업범위\\n');
    process.exit(0);
  }
  if (fs.existsSync(${f('table')})) process.stdout.write(fs.readFileSync(${f('table')}, 'utf8') + '\\n');
} else process.exit(9);
`, { mode: 0o755 });
  writeFileSync(join(bin, 'paseo'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const at = args.indexOf('--home');
const home = at < 0 ? null : args.splice(at, 2)[1];
fs.appendFileSync(${JSON.stringify(join(fake, 'calls'))}, args.join(' ') + '\\n');
if (home !== ${JSON.stringify(join(home, '.paseo'))}) process.exit(8);
if (fs.existsSync(${JSON.stringify(join(fake, 'hang'))})) {
  fs.writeFileSync(${JSON.stringify(join(fake, 'hang-pid'))}, String(process.pid));
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
  return;
}
if (fs.existsSync(${JSON.stringify(join(fake, 'down'))})) {
  console.error(JSON.stringify({ error: { code: 'DAEMON_NOT_RUNNING', message: 'Daemon is not running at ' + home } }));
  process.exit(1);
}
const hosts = JSON.parse(fs.readFileSync(${JSON.stringify(hostsFile)}, 'utf8'));
if (args.join(' ') === 'host ls --json') { console.log(JSON.stringify(hosts)); process.exit(0); }
if (args[0] === 'host' && args[1] === 'update' && args[3] === '--label' && args.length === 5) {
  if (process.env.FAIL_UPDATE === args[2]) { console.error('Error: Unexpected failure at ' + home); process.exit(1); }
  const host = hosts.find(h => h.registrationId === args[2]);
  host.label = args[4];
  fs.writeFileSync(${JSON.stringify(hostsFile)}, JSON.stringify(hosts));
  process.exit(0);
}
if (args[0] === 'host' && args[1] === 'update' && args[3] === '--meta' && args.length === 5) {
  // host update는 --json 없이 부르므로 오류는 "Error: <메시지>" 텍스트다.
  if (process.env.DENY_UPDATE === args[2]) { console.error('Error: Host update rejected (permission_denied) for ' + home); process.exit(1); }
  if (process.env.FAIL_UPDATE === args[2]) { console.error('Error: Unexpected failure at ' + home); process.exit(1); }
  const host = hosts.find(h => h.registrationId === args[2]);
  const [key, ...value] = args[4].split('=');
  // Paseo 0.16.2: 조회한 metadata 객체에 넘긴 키를 합쳐 metadata 전체를 바꾼다(그 사이 바뀐 다른 키는 되돌아간다).
  const looked = { ...host.metadata };
  host.metadata = { ...looked, [key]: value.join('=') };
  fs.writeFileSync(${JSON.stringify(hostsFile)}, JSON.stringify(hosts));
  process.exit(0);
}
process.exit(9);
`, { mode: 0o755 });
  writeFileSync(hostsFile, JSON.stringify([
    { registrationId: 'reg-a', serverId: 'srv_a', label: 'A', metadata: { work: '실험' }, enabled: true },
    { registrationId: 'reg-b', serverId: 'srv_b', label: 'B', metadata: { work: 'verifier' }, enabled: true },
    { registrationId: 'reg-c', serverId: 'srv_c', label: 'C', metadata: { work: '실험' }, enabled: true },
    { registrationId: 'reg-d', serverId: 'srv_d', label: 'D', metadata: { work: '실험', team: 'x' }, enabled: true },
  ]));
  const env = { ...process.env, HOME: home, PATH: `${infisicalBin}:${bin}:${process.env.PATH}`, INFISICAL_TOKEN: 'must-not-be-used' };
  for (const key of ['XDG_STATE_HOME', 'PASEO_HOME']) delete env[key];
  const state = join(home, '.local/state/bootstrap/update/host-work');
  const read = path => existsSync(path) ? readFileSync(path, 'utf8') : '';
  return {
    home, fake, bin, infisicalBin, statePath: state,
    run: (args = [], extra = {}) => spawnSync(process.execPath, [script, ...args], { env: { ...env, ...extra }, encoding: 'utf8' }),
    writeTable(text) { writeFileSync(join(fake, 'table'), text); },
    loginPids: () => read(join(fake, 'login-pids')).split('\n').filter(Boolean).map(Number),
    infisicalCalls() { const lines = read(join(fake, 'infisical-calls')).split('\n').filter(Boolean); rmSync(join(fake, 'infisical-calls'), { force: true }); return lines; },
    calls() { const lines = read(join(fake, 'calls')).split('\n').filter(Boolean); rmSync(join(fake, 'calls'), { force: true }); return lines; },
    hosts: () => JSON.parse(read(hostsFile)),
    state: () => read(state).trim(),
  };
}

test('CLI: 공용 Mac의 server-id가 있으면 Sites 등록 값을 요청하지 않고 host 동기화를 마친다', t => {
  const f = fixture(t);
  mkdirSync(join(f.home, '.paseo'));
  writeFileSync(join(f.home, '.paseo/server-id'), 'srv_a');
  f.writeTable('srv_a 공용');
  const result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(f.infisicalCalls().join(' '), /SITES_CLI_ENROLLMENT/);
  assert.equal(f.calls()[0], 'host ls --json');
});

test('CLI: 배치표에 있는 등록 host만 바꾸고, work 밖 metadata가 있는 host·배치표 밖 host는 그대로, 같은 값이면 무변경', t => {
  const f = fixture(t);
  f.writeTable('# 개인 배치\nsrv_a 외주,product-1\nsrv_b verifier\nsrv_d 외주\nsrv_z 실험\n');
  let result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.calls(), ['host ls --json', 'host update reg-a --meta work=외주,product-1']);
  assert.equal(result.stdout, 'host work 1개 변경\nhost work 맞춤 남음: work 밖 metadata 1개는 수동으로 맞춤\n');
  assert.doesNotMatch(result.stdout + f.state(), /srv_|외주|verifier|reg-|\bA\b|\bD\b/, '기록에는 serverId·host 이름·work 값을 남기지 않는다');
  assert.deepEqual(f.hosts().map(host => host.metadata), [
    { work: '외주,product-1' }, { work: 'verifier' }, { work: '실험' }, { work: '실험', team: 'x' },
  ]);

  result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.calls(), ['host ls --json'], '같은 값이면 update를 부르지 않는다');
  assert.equal(result.stdout, '', '자동 갱신은 결과가 같으면 기록하지 않는다');
  assert.equal(f.state(), 'host work 맞춤 남음: work 밖 metadata 1개는 수동으로 맞춤');

  // 배치를 바꾸면 다음 실행이 따라간다.
  f.writeTable('srv_a 외주\nsrv_b 실험\n');
  result = f.run(['--auto']);
  assert.deepEqual(f.calls(), ['host ls --json', 'host update reg-a --meta work=외주', 'host update reg-b --meta work=실험']);
  assert.equal(result.stdout, 'host work 2개 변경\nhost work 일치\n');
  result = f.run();
  assert.equal(result.stdout, 'host work 일치\n', '터미널에서는 매번 보여 준다');
});

test('CLI: 배치표에 이름이 있으면 등록 host 라벨도 맞추고, 이름·라벨은 출력·상태에 남기지 않는다', t => {
  const f = fixture(t);
  f.writeTable('srv_a 실험 맥-가\nsrv_b verifier B\nsrv_c 외주\nsrv_d 실험 맥-나\n');
  let result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.calls(), ['host ls --json', 'host update reg-c --meta work=외주', 'host update reg-a --label 맥-가', 'host update reg-d --label 맥-나'],
    '이름이 같으면(B) 부르지 않고, 이름이 없으면(srv_c) 라벨을 건드리지 않으며, work 밖 metadata가 있어도(srv_d) 라벨은 맞춘다');
  assert.equal(result.stdout, 'host work 1개 변경\nhost 이름 2개 변경\nhost work 일치\n');
  assert.doesNotMatch(result.stdout + f.state(), /맥-|srv_|reg-/);
  assert.deepEqual(f.hosts().map(host => [host.label, host.metadata]), [
    ['맥-가', { work: '실험' }], ['B', { work: 'verifier' }], ['C', { work: '외주' }], ['맥-나', { work: '실험', team: 'x' }],
  ]);

  result = f.run(['--auto']);
  assert.deepEqual(f.calls(), ['host ls --json'], '같으면 다시 부르지 않는다');
  assert.equal(result.stdout, '');

  f.writeTable('srv_a 실험 맥-라\n');
  result = f.run(['--auto'], { FAIL_UPDATE: 'reg-a' });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'host work 맞춤 남음: 실패 1개 (종료 1)\n', '라벨 실패도 다음 실행에서 다시 시도하도록 남긴다');
});

test('CLI: Infisical에서 배치표를 읽고, 값은 명령 인자·출력·상태에 남기지 않는다', t => {
  const f = fixture(t);
  f.writeTable('# 비밀 메모\nsrv_a 외주\n');
  const result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  const scope = `--profile test-profile --domain ${INFISICAL.domain}`;
  assert.deepEqual(f.infisicalCalls(), [
    'profile current --plain --silent',
    `login status ${scope} --silent`,
    `secrets-manager projects get ${INFISICAL.projectId} ${scope} --silent`,
    `secrets get HOST_WORK ${scope} --projectId ${INFISICAL.projectId} --env prod --path /paseo-hosts --plain --expand=false --secret-overriding=false --include-imports=false --silent`,
  ], '로그인·프로젝트 접근을 먼저 확인하고, 키 이름만 넘기며, 개인 값·가져온 값·INFISICAL_TOKEN·작업 폴더의 설정을 쓰지 않는다');
  assert.deepEqual(f.calls(), ['host ls --json', 'host update reg-a --meta work=외주']);
  assert.doesNotMatch(result.stdout + result.stderr + f.state(), /비밀 메모/);
});

test('CLI: Infisical CLI 없음·실행 권한 없음·미로그인·만료·프로젝트 접근 없음·권한 없음·오프라인 백업·키 없음·빈 표·형식 오류는 paseo를 부르지 않고 짧은 코드만 남긴 뒤 0으로 끝난다', t => {
  const f = fixture(t);
  const cases = [
    [() => {}, '키 없음', 4],
    [() => writeFileSync(join(f.fake, 'logged-out'), ''), 'infisical 미로그인', 1],
    [() => { rmSync(join(f.fake, 'logged-out')); writeFileSync(join(f.fake, 'expired'), ''); }, 'infisical 미로그인', 2],
    [() => { rmSync(join(f.fake, 'expired')); writeFileSync(join(f.fake, 'noproject'), ''); }, '프로젝트 접근 안 됨', 3],
    [() => { rmSync(join(f.fake, 'noproject')); writeFileSync(join(f.fake, 'denied'), ''); }, '조회 실패(종료 1)', 4],
  ];
  for (const [arrange, code, infisicalCalls] of cases) {
    arrange();
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `host work 맞춤 건너뜀: 배치표 조회 안 됨 (${code})\n`, code);
    assert.equal(f.infisicalCalls().length, infisicalCalls, code);
  }
  assert.equal(f.loginPids().length, 1, '만료 세션은 login status에서 멈추고 secrets get까지 가지 않는다');
  assert.ok(!alive(f.loginPids()[0]), '만료 세션이 띄운 재로그인 프로세스를 남기지 않는다');
  assert.equal(f.run(['--auto']).stdout, '', '같은 결과는 한 번만 기록한다');
  rmSync(join(f.fake, 'denied'));
  f.infisicalCalls();

  // 사전 확인 성공 뒤 백업 경고와 함께 범위 밖 배치가 오면 버리고 갱신하지 않는다.
  f.writeTable('srv_a 외주\n');
  writeFileSync(join(f.fake, 'offline'), '');
  let result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'host work 맞춤 건너뜀: 배치표 조회 안 됨 (오프라인 백업 값)\n');
  assert.equal(f.state(), 'host work 맞춤 건너뜀: 배치표 조회 안 됨 (오프라인 백업 값)');
  assert.equal(f.infisicalCalls().length, 4);
  assert.equal(f.run(['--auto']).stdout, '', '같은 결과는 한 번만 기록한다');
  assert.deepEqual(f.calls(), [], 'paseo를 부르지 않는다');
  assert.equal(f.hosts()[0].metadata.work, '실험');
  rmSync(join(f.fake, 'offline'));
  rmSync(join(f.fake, 'table'));

  // 실행 권한이 없는 infisical은 예외 없이 짧은 코드로 건너뛴다.
  const noexec = join(f.fake, 'noexec');
  mkdirSync(noexec);
  writeFileSync(join(noexec, 'infisical'), '#!/bin/sh\nexit 0\n', { mode: 0o644 });
  result = f.run([], { PATH: `${noexec}:${f.bin}:/usr/bin:/bin` });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'host work 맞춤 건너뜀: 배치표 조회 안 됨 (infisical 실행 실패(EACCES))\n');

  result = f.run([], { PATH: `${f.bin}:/usr/bin:/bin` });
  assert.equal(result.stdout, 'host work 맞춤 건너뜀: 배치표 조회 안 됨 (infisical 없음)\n');

  f.writeTable('# 주석만\n\n');
  assert.equal(f.run().stdout, 'host work 맞춤 건너뜀: 배치표가 비어 있음\n');

  f.writeTable('srv_a 외주\nsrv_b 실험;비밀\n');
  result = f.run();
  assert.match(result.stdout, /건너뜀: 배치표 형식 오류 \(줄 2:/);
  assert.doesNotMatch(result.stdout, /비밀/, '틀린 줄의 내용은 남기지 않는다');
  assert.deepEqual(f.calls(), []);
  assert.equal(f.hosts()[0].metadata.work, '실험');
});

test('CLI: 멈춘 infisical은 TERM을 무시해도 전체 상한(20초)에 프로세스 그룹째 SIGKILL로 끝내 손자 login도 남기지 않는다', t => {
  const f = fixture(t);
  writeFileSync(join(f.fake, 'infisical-hang'), '');
  const started = Date.now();
  const result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Date.now() - started < 24_000);
  assert.equal(result.stdout, 'host work 맞춤 건너뜀: 배치표 조회 안 됨 (시간 초과)\n');
  assert.ok(!alive(Number(readFileSync(join(f.fake, 'infisical-hang-pid'), 'utf8'))), '멈춘 infisical을 남기지 않는다');
  assert.equal(f.loginPids().length, 1);
  assert.ok(!alive(f.loginPids()[0]), '손자 재로그인 프로세스도 남기지 않는다');
  assert.deepEqual(f.calls(), []);
});

test('CLI: 데몬 응답 실패·paseo 없음·update 실패는 stderr의 오류 코드만 상태로 남기고 0으로 끝나며 다음 실행에서 다시 시도한다', t => {
  const f = fixture(t);
  f.writeTable('srv_a 외주\nsrv_c 외주\n');
  writeFileSync(join(f.fake, 'down'), '');
  let result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'host work 맞춤 실패: 데몬 응답 없음 (paseo host ls: DAEMON_NOT_RUNNING). 다음 갱신에서 다시 확인합니다\n', '오류 코드만 남긴다');
  assert.deepEqual(f.calls(), ['host ls --json'], '데몬을 켜거나 다른 명령을 부르지 않는다');
  assert.match(f.state(), /DAEMON_NOT_RUNNING/);
  assert.equal(f.run(['--auto']).stdout, '', '같은 실패는 한 번만 기록한다');
  f.calls();

  result = f.run([], { PATH: `${f.infisicalBin}:/usr/bin:/bin` });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /데몬 응답 없음 \(paseo host ls: paseo 없음\)/);

  rmSync(join(f.fake, 'down'));
  result = f.run(['--auto'], { FAIL_UPDATE: 'reg-a' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'host work 1개 변경\nhost work 맞춤 남음: 실패 1개 (종료 1)\n', '실패한 host와 관계없이 나머지는 맞추고, 코드를 못 찾으면 종료 코드만 남긴다');
  assert.doesNotMatch(result.stdout, /Unexpected|\/home/);
  result = f.run(['--auto'], { DENY_UPDATE: 'reg-a' });
  assert.equal(result.stdout, 'host work 맞춤 남음: 실패 1개 (permission_denied)\n', '텍스트 오류에서 알려진 코드를 뽑는다');
  assert.doesNotMatch(result.stdout, /rejected/);
  f.calls();
  result = f.run(['--auto']);
  assert.deepEqual(f.calls(), ['host ls --json', 'host update reg-a --meta work=외주']);
  assert.match(result.stdout, /host work 일치/);
});

test('CLI: 멈춘 paseo는 TERM을 무시해도 시간 상한에 SIGKILL로 끝내고, 상태 파일 쓰기 실패는 한 줄만 남긴다', t => {
  const f = fixture(t);
  f.writeTable('srv_a 외주\n');
  writeFileSync(join(f.fake, 'hang'), '');
  const started = Date.now();
  let result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Date.now() - started < 24_000, '고정 상한(20초) 안에 끝난다');
  assert.match(result.stdout, /데몬 응답 없음 \(paseo host ls: 시간 초과\)/);
  assert.throws(() => process.kill(Number(readFileSync(join(f.fake, 'hang-pid'), 'utf8')), 0), '멈춘 paseo를 남기지 않는다');
  rmSync(join(f.fake, 'hang'));

  rmSync(f.statePath);
  mkdirSync(f.statePath);
  result = f.run(['--auto']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^host work 상태 기록 실패 \(~\/\.local\/state\/bootstrap\/update\/host-work: EISDIR\)$/m);
  assert.equal(result.stderr, '', '스택을 남기지 않는다');
});
