import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync, statSync, rmSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AGENT_CHROME_URL, LABELS, RISK_REVIEW_INTERVAL, RISK_REVIEW_REPO, riskReviewConfig, PASEO_CHECK_INTERVAL, PASEO_UPGRADE_INTERVAL, ROLE_DISABLED, UPDATE_INTERVAL, activeRoles, apply, definitions, harnessEnvPath, paseoReloadPending, plist } from './launch-agents.mjs';

// #263 이전 생성본과 같은 Paseo LaunchAgent. 실제 이전 정의의 ProgramArguments·PATH 순서를 그대로 둔다.
const legacyPaseoPlist = home => plist({
  label: LABELS.paseo, args: ['/Applications/Paseo.app/Contents/Resources/bin/paseo', 'daemon', 'start'], runAtLoad: true, keepAlive: false,
  env: { PATH: [join(home, '.local/share/fnm/aliases/default/bin'), join(home, '.local/bin'), join(home, '.opencode/bin'), join(home, 'Library/pnpm/bin'),
    '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':') },
});

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'bootstrap-launch-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const chromeBinary = join(home, 'Google Chrome Beta');
  writeFileSync(chromeBinary, '');
  const paseoBinary = join(home, 'paseo');
  writeFileSync(paseoBinary, '');
  // launchctl 대역: 등록 상태와 실행 중인 프로세스만 흉내 낸다.
  const loaded = new Set();
  const running = new Set();
  const calls = [];
  let bootoutFails = false;
  let bootstrapFails = 0;
  let bootstrapNoLoad = false;
  let bootstrapCount = 0;
  let onBootstrap = null;
  const printOverrides = new Map();
  const run = (cmd, args) => {
    assert.equal(cmd, '/bin/launchctl');
    calls.push(args[0]);
    const label = args[1].split('/').pop();
    if (args[0] === 'print') {
      if (!loaded.has(label)) return { status: 113, stdout: '' };
      if (printOverrides.has(label)) return { status: 0, stdout: printOverrides.get(label) };
      const plistPath = join(home, 'Library/LaunchAgents', `${label}.plist`);
      const state = running.has(label) ? '\tstate = running\n\tpid = 4242\n' : '\tstate = not running\n';
      return { status: 0, stdout: `gui/501/${label} = {\n\tpath = ${plistPath}\n${state}}\n` };
    }
    if (args[0] === 'bootstrap') {
      bootstrapCount += 1;
      const bootLabel = args[2].split('/').pop().replace(/\.plist$/, '');
      if (onBootstrap) onBootstrap(bootstrapCount, bootLabel);
      if (bootstrapFails > 0) { bootstrapFails -= 1; return { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' }; }
      if (bootstrapNoLoad) return { status: 0 };
      loaded.add(bootLabel); return { status: 0 };
    }
    if (args[0] === 'bootout') {
      if (bootoutFails === 'stuck') return { status: 0 };
      if (bootoutFails === 'unloaded-error') { loaded.delete(label); running.delete(label); return { status: 5, stderr: 'Boot-out failed after unload' }; }
      if (bootoutFails) return { status: 5, stderr: 'Boot-out failed: 5: Input/output error' };
      loaded.delete(label); running.delete(label); return { status: 0 };
    }
    throw new Error(`예상하지 못한 호출: ${args.join(' ')}`);
  };
  // 기존 테스트는 자동 갱신 문맥(명시적 opt-in)으로 실행하고, 수동 보호는 별도로 확인한다.
  const options = { home, env: {}, run, uid: 501, chromeBinary, paseoBinary, autoMigratePaseo: true };
  const agentPath = label => join(home, 'Library/LaunchAgents', `${label}.plist`);
  // 기기 역할 켜기·끄기 (scripts/role.sh의 상태 파일).
  const roleFile = join(home, '.config/bootstrap/roles/verifier');
  const setRole = on => on ? (mkdirSync(join(roleFile, '..'), { recursive: true }), writeFileSync(roleFile, 'colima_memory=6\n'))
    : rmSync(roleFile, { force: true });
  return { home, options, calls, loaded, running, agentPath, setRole, failBootout: on => { bootoutFails = on; },
    failBootstrap: n => { bootstrapFails = typeof n === 'number' ? n : n ? 1 : 0; }, bootstrapNoLoad: on => { bootstrapNoLoad = on; },
    onBootstrap: fn => { onBootstrap = fn; },
    printOverride: (label, text) => text === null ? printOverrides.delete(label) : printOverrides.set(label, text) };
}

test('기기 종류별 정의: 데스크톱은 로그인 시 시작, 노트북은 Chrome만 필요할 때', () => {
  const desktop = definitions({ home: '/h', laptop: false });
  assert.match(plist(desktop['agent-chrome']), /<key>RunAtLoad<\/key><true\/>/);
  assert.match(plist(desktop['agent-chrome']), /SuccessfulExit/);
  assert.match(plist(desktop['agent-chrome']), /--user-data-dir=\/h\/.local\/share\/bootstrap\/agent-chrome/);
  for (const flag of ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']) {
    assert.ok(desktop['agent-chrome'].args.includes(flag), `가려진 창·백그라운드 페이지를 멈추지 않는 플래그: ${flag}`);
  }
  const paseo = plist(desktop.paseo);
  assert.equal(desktop.paseo.args[0], '/bin/bash');
  assert.ok(desktop.paseo.args[1].endsWith('/scripts/paseo-daemon-ensure.sh'));
  assert.match(paseo, /<key>RunAtLoad<\/key><true\/>/);
  assert.ok(paseo.includes(`<key>StartInterval</key><integer>${PASEO_CHECK_INTERVAL}</integer>`));
  assert.doesNotMatch(paseo, /KeepAlive/);
  const custom = definitions({ home: '/h', laptop: false, env: { XDG_STATE_HOME: '/state', PASEO_HOME: '/paseo' } });
  for (const name of ['paseo', 'paseo-upgrade']) {
    assert.equal(custom[name].env.XDG_STATE_HOME, '/state');
    assert.equal(custom[name].env.PASEO_HOME, '/paseo');
    assert.equal(definitions({ home: '/h', laptop: false, env: { PASEO_HOME: '/h/.paseo' } })[name].env, undefined);
  }
  const upgrade = plist(desktop['paseo-upgrade']);
  assert.match(upgrade, /<string>paseo-upgrade<\/string>\s*<string>--auto<\/string>/);
  assert.match(upgrade, /<key>RunAtLoad<\/key><false\/>/, '로그인할 때 데몬과 함께 뜨지 않음');
  assert.match(upgrade, new RegExp(`<key>StartInterval</key><integer>${PASEO_UPGRADE_INTERVAL}</integer>`));
  assert.match(upgrade, /\/h\/.local\/state\/bootstrap\/paseo-upgrade\/upgrade\.log/);
  const laptop = definitions({ home: '/h', laptop: true });
  assert.match(plist(laptop['agent-chrome']), /<key>RunAtLoad<\/key><false\/>/);
  assert.doesNotMatch(plist(laptop['agent-chrome']), /KeepAlive/);
  assert.equal(laptop.paseo, null);
  assert.equal(laptop['paseo-upgrade'], null, '노트북은 앱이 스스로 업데이트');
  assert.match(plist({ label: 'x', args: ['a&b<c>'], runAtLoad: true }), /a&amp;b&lt;c&gt;/);
});

test('적용: dry-run·check 무변경, 등록·.env 추가, 재실행 무변경', t => {
  const f = fixture(t);
  const envPath = harnessEnvPath({ home: f.home, env: {} });
  assert.equal(apply({ ...f.options, laptop: false, dryRun: true }), 0);
  assert.equal(apply({ ...f.options, laptop: false, check: true }), 1);
  assert.equal(existsSync(join(f.home, 'Library')), false);
  assert.equal(existsSync(envPath), false);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  for (const [name, label] of Object.entries(LABELS)) assert.equal(f.loaded.has(label), name !== 'risk-review', name);
  assert.equal(readFileSync(envPath, 'utf8'), `BU_CDP_URL=${AGENT_CHROME_URL}\n`);
  assert.equal(statSync(envPath).mode & 0o777, 0o600);
  assert.ok(existsSync(join(f.home, '.local/share/bootstrap/agent-chrome')));
  const before = f.calls.length;
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(apply({ ...f.options, laptop: false, check: true }), 0);
  assert.ok(f.calls.slice(before).every(call => call === 'print'), '재실행은 조회만');
});

test('바뀐 등록을 내리지 못하면 plist를 쓰지 않고 실패한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS['agent-chrome']);
  const before = readFileSync(path, 'utf8');
  f.failBootout(true);
  assert.throws(() => apply({ ...f.options, laptop: true, only: 'agent-chrome' }), /launchctl bootout 실패/);
  assert.equal(readFileSync(path, 'utf8'), before, '옛 등록이 남았으면 다음 실행에서 다시 시도한다');
  assert.equal(apply({ ...f.options, laptop: true, only: 'agent-chrome', check: true }), 1);
  f.failBootout('stuck');
  assert.throws(() => apply({ ...f.options, laptop: true, only: 'agent-chrome' }), /launchctl bootout 실패/, '성공을 돌려줘도 등록이 남아 있으면 실패');
  assert.equal(readFileSync(path, 'utf8'), before);
  f.failBootout(false);
  assert.equal(apply({ ...f.options, laptop: true, only: 'agent-chrome' }), 0);
  assert.notEqual(readFileSync(path, 'utf8'), before);
});

test('내용이 바뀐 등록만 내렸다 올리고, 노트북은 Paseo를 만들지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: true }), 0);
  assert.deepEqual(f.calls.filter(call => call !== 'print'), ['bootout', 'bootstrap']);
  assert.match(readFileSync(f.agentPath(LABELS['agent-chrome']), 'utf8'), /<key>RunAtLoad<\/key><false\/>/);
  assert.ok(existsSync(f.agentPath(LABELS.paseo)), '기존 Paseo 등록은 지우지 않음');
});

test('.env의 다른 값은 보존하고, 다른 연결 대상은 덮어쓰지 않으며, Chrome Beta가 없으면 실패', t => {
  const f = fixture(t);
  const envPath = harnessEnvPath({ home: f.home, env: {} });
  mkdirSync(join(envPath, '..'), { recursive: true });
  writeFileSync(envPath, 'BROWSER_USE_API_KEY=keep');
  assert.equal(apply({ ...f.options, laptop: true, only: 'agent-chrome' }), 0);
  assert.equal(readFileSync(envPath, 'utf8'), `BROWSER_USE_API_KEY=keep\nBU_CDP_URL=${AGENT_CHROME_URL}\n`);
  writeFileSync(envPath, 'BU_CDP_URL=http://127.0.0.1:9222\n');
  assert.throws(() => apply({ ...f.options, laptop: true, only: 'agent-chrome' }), /덮어쓰지/);
  assert.equal(readFileSync(envPath, 'utf8'), 'BU_CDP_URL=http://127.0.0.1:9222\n');
  assert.equal(apply({ ...f.options, laptop: true, only: 'agent-chrome', chromeBinary: join(f.home, 'missing') }), 1);
  assert.equal(harnessEnvPath({ home: '/h', env: { BH_HOME: '/bh' } }), '/bh/agent-workspace/.env');
});

test('자동 갱신은 모든 기기에서 같고, 로그인할 때와 주기마다 낮은 우선순위로 실행한다', () => {
  const desktop = plist(definitions({ home: '/h', laptop: false, root: '/repo' }).update);
  assert.equal(plist(definitions({ home: '/h', laptop: true, root: '/repo' }).update), desktop);
  assert.match(desktop, /<string>\/bin\/bash<\/string>\s*<string>\/repo\/bootstrap\.sh<\/string>\s*<string>update<\/string>\s*<string>--auto<\/string>/);
  assert.match(desktop, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(desktop, new RegExp(`<key>StartInterval</key><integer>${UPDATE_INTERVAL}</integer>`));
  assert.match(desktop, /<key>ProcessType<\/key><string>Background<\/string>/);
  assert.match(desktop, /<key>StandardOutPath<\/key><string>\/h\/.local\/state\/bootstrap\/update\/update\.log<\/string>/);
  assert.doesNotMatch(desktop, /KeepAlive/);
  const custom = definitions({ home: '/h', laptop: false, env: { XDG_STATE_HOME: '/s' } }).update;
  assert.match(plist(custom), /\/s\/bootstrap\/update\/update\.log/);
  assert.ok(custom.args[1].endsWith('/bootstrap.sh'), '기본값은 이 저장소');
});

test('자동 갱신 중(noRestart)에는 실행 중인 등록을 내렸다 올리지 않고 대기로 알린다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  writeFileSync(f.agentPath(LABELS.paseo), 'old');
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(f.calls.every(call => call === 'print'), '내리지 않음');
  assert.equal(readFileSync(f.agentPath(LABELS.paseo), 'utf8'), 'old');
  f.loaded.delete(LABELS.update);
  assert.equal(apply({ ...f.options, laptop: false, only: 'update', noRestart: true }), 0, '등록이 없으면 올림');
  assert.ok(f.loaded.has(LABELS.update));
  assert.equal(apply({ ...f.options, laptop: false, noRestart: true, chromeBinary: join(f.home, 'missing') }), 1, '실패가 대기보다 우선');
  const xdg = plist(definitions({ home: '/h', laptop: false, env: { XDG_STATE_HOME: '/s' } }).update);
  assert.match(xdg, /<key>XDG_STATE_HOME<\/key><string>\/s<\/string>/, '셸의 상태 위치를 launchd에도 줌');
});

test('Paseo 시작 작업이 아직 실행 중이면 수동 재등록도 보류한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo' }), 0);
  writeFileSync(f.agentPath(LABELS.paseo), 'old');
  f.running.add(LABELS.paseo);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo' }), 2);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(readFileSync(f.agentPath(LABELS.paseo), 'utf8'), 'old');
  f.running.delete(LABELS.paseo);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo' }), 0);
});

test('verifier 역할: 세 정의는 null이고 자동 갱신은 그대로다', t => {
  const roles = ['verifier'];
  assert.deepEqual(ROLE_DISABLED.verifier, ['agent-chrome', 'paseo', 'paseo-upgrade']);
  for (const laptop of [false, true]) {
    const defs = definitions({ home: '/h', laptop, roles });
    for (const name of ROLE_DISABLED.verifier) assert.equal(defs[name], null, `${name} (laptop=${laptop})`);
    assert.equal(plist(defs.update), plist(definitions({ home: '/h', laptop }).update));
  }
  const f = fixture(t);
  assert.deepEqual(activeRoles({ home: f.home }), []);
  f.setRole(true);
  assert.deepEqual(activeRoles({ home: f.home }), ['verifier']);
  assert.deepEqual(activeRoles({ home: '/elsewhere', env: { XDG_CONFIG_HOME: join(f.home, '.config') } }), ['verifier']);
});

test('verifier 공유 역할(shared=1)은 자동 시작을 끄지 않고, 전용으로 바꾸면 다시 끈다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  f.setRole(true);
  const roleFile = join(f.home, '.config/bootstrap/roles/verifier');
  writeFileSync(roleFile, 'colima_memory=6\nshared=1\n');
  assert.deepEqual(activeRoles({ home: f.home }), []);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(f.calls.filter(call => call === 'bootout').length, 0, '공유는 내리지 않는다');
  for (const name of ROLE_DISABLED.verifier) assert.equal(apply({ ...f.options, laptop: false, only: name, check: true }), 0, `${name} 유지`);
  writeFileSync(roleFile, 'colima_memory=6\nshared=0\n');
  assert.deepEqual(activeRoles({ home: f.home }), ['verifier']);
  rmSync(roleFile);
  assert.equal(spawnSync('mkfifo', [roleFile]).status, 0);
  assert.deepEqual(activeRoles({ home: f.home }), ['verifier'], 'FIFO는 읽지 않고 기존 동작(끔)으로 본다');
  rmSync(roleFile); writeFileSync(roleFile, 'colima_memory=6\n');
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  for (const name of ROLE_DISABLED.verifier) assert.equal(f.loaded.has(LABELS[name]), false, `${name} 전용은 끔`);
});

test('verifier 역할: 등록이 있으면 내리고 plist를 지운다. --check는 없을 때 0, 있을 때 1. 끄면 다시 등록한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  f.setRole(true);
  for (const name of ROLE_DISABLED.verifier) assert.equal(apply({ ...f.options, laptop: false, only: name, check: true }), 1, `${name} 남아 있음`);
  assert.equal(apply({ ...f.options, laptop: false, dryRun: true }), 0);
  assert.ok(f.loaded.has(LABELS.paseo), 'dry-run은 내리지 않음');
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(f.calls.filter(call => call === 'bootout').length, 3);
  for (const name of ROLE_DISABLED.verifier) {
    assert.equal(f.loaded.has(LABELS[name]), false, name);
    assert.equal(existsSync(f.agentPath(LABELS[name])), false, `${name} plist`);
    assert.equal(apply({ ...f.options, laptop: false, only: name, check: true }), 0, `${name} 꺼짐`);
  }
  assert.ok(f.loaded.has(LABELS.update), '자동 갱신은 그대로');
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, noRestart: true }), 0, '다시 실행해도 같다');
  assert.ok(f.calls.every(call => call === 'print'));

  f.setRole(false);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  for (const name of ROLE_DISABLED.verifier) assert.ok(f.loaded.has(LABELS[name]), `${name} 다시 등록`);
});

test('verifier 역할: 실행 중인 에이전트 Chrome은 끄지 않고 plist만 지워 대기로 알린다. 끝난 뒤 다시 실행하면 내린다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome' }), 0);
  f.running.add(LABELS['agent-chrome']);
  f.setRole(true);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome' }), 2);
  assert.ok(!f.calls.includes('bootout'), '실행 중인 Chrome을 내리지 않음');
  assert.ok(f.loaded.has(LABELS['agent-chrome']));
  assert.equal(existsSync(f.agentPath(LABELS['agent-chrome'])), false, '다음 로그인부터 시작하지 않게 plist를 지움');
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome', check: true }), 2);
  f.running.delete(LABELS['agent-chrome']);
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome', check: true }), 1);
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome' }), 0);
  assert.equal(f.loaded.has(LABELS['agent-chrome']), false);
  assert.equal(apply({ ...f.options, laptop: false, chromeBinary: join(f.home, 'missing') }), 0, 'Chrome Beta가 없어도 끄는 데는 상관없음');
});

test('roles를 넘기면 상태 파일 대신 그 역할로 판단한다 (role.sh dry-run 미리 보기)', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  f.setRole(true);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, dryRun: true, roles: [] }), 0, '역할을 끈 뒤로 미리 보면 등록 유지');
  assert.ok(!f.calls.includes('bootout'));
  f.setRole(false);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', check: true, roles: ['verifier'] }), 1, '켠 뒤로 보면 남아 있음');
  assert.throws(() => apply({ ...f.options, laptop: false, roles: ['builder'] }), /알 수 없는 역할/);
});

test('위험 경로 리뷰는 설정 파일이 있는 기기에서만 등록하고, 설정을 지우면 내린다', t => {
  const f = fixture(t);
  assert.equal(definitions({ home: f.home, laptop: false })['risk-review'], null);
  const config = riskReviewConfig({ home: f.home });
  mkdirSync(join(config, '..'), { recursive: true });
  writeFileSync(config, '{"repos":["o/r"]}');
  const def = definitions({ home: f.home, laptop: true, root: '/repo' })['risk-review'];
  assert.deepEqual(def.args.slice(0, 2), ['/bin/sh', '-c']);
  assert.deepEqual(def.args.slice(3), ['risk-review', join(f.home, '.local/share/bootstrap/risk-review-src'), RISK_REVIEW_REPO], '이 checkout(/repo)이 아닌 전용 checkout');
  assert.ok(!def.args.join(' ').includes('/repo'));
  assert.equal(def.startInterval, RISK_REVIEW_INTERVAL);
  assert.match(def.env.PATH, /\.local\/bin/);
  assert.match(def.env.PATH, /Library\/pnpm\/bin/, 'API 키 리뷰에 쓰는 pi(pnpm 전역 설치)');
  assert.equal(apply({ ...f.options, laptop: true, only: 'risk-review' }), 0);
  assert.ok(f.loaded.has(LABELS['risk-review']));
  rmSync(config);
  assert.equal(apply({ ...f.options, laptop: true, only: 'risk-review', check: true }), 1, '남은 등록은 check에서 실패');
  assert.equal(apply({ ...f.options, laptop: true, only: 'risk-review' }), 0);
  assert.equal(f.loaded.has(LABELS['risk-review']), false);
  assert.equal(existsSync(f.agentPath(LABELS['risk-review'])), false);
});

test('Paseo가 없는 기기는 Paseo 자동 시작을 등록하지 않고, 남은 등록은 내린다', t => {
  const f = fixture(t);
  const options = { ...f.options, paseoBinary: join(f.home, 'missing') };
  assert.equal(apply({ ...options, laptop: false }), 0);
  for (const name of ['paseo', 'paseo-upgrade']) {
    assert.ok(!existsSync(f.agentPath(LABELS[name])), `${name} 등록 안 함`);
    assert.equal(apply({ ...options, laptop: false, only: name, check: true }), 0);
  }
  assert.ok(existsSync(f.agentPath(LABELS.update)), '다른 등록은 그대로');
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo' }), 0);
  assert.ok(existsSync(f.agentPath(LABELS.paseo)));
  assert.equal(apply({ ...options, laptop: false, only: 'paseo' }), 0);
  assert.ok(!existsSync(f.agentPath(LABELS.paseo)), 'Paseo를 지운 뒤에는 내림');
});

test('위험 경로 리뷰 실행 명령: 확인한 전용 clone을 origin/main으로 맞춰 실행하고, 실패하면 실행하지 않는다', t => {
  const f = fixture(t);
  const home = realpathSync(f.home);
  const config = riskReviewConfig({ home });
  mkdirSync(join(config, '..'), { recursive: true });
  writeFileSync(config, '{"repos":["o/r"]}');
  // 원격 대역: 기본 브랜치는 other, main에는 risk-review.mjs가 있다. 실행 명령의 git·node를 실제로 돌린다.
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' });
  const origin = join(home, 'origin');
  git('init', '--quiet', '-b', 'main', origin);
  mkdirSync(join(origin, 'scripts'));
  const commit = (branch, text) => {
    git('-C', origin, 'checkout', '--quiet', '-B', branch);
    writeFileSync(join(origin, 'scripts/risk-review.mjs'), `console.log(${JSON.stringify(text)}, process.argv[2]);\n`);
    git('-C', origin, 'add', '.');
    git('-C', origin, 'commit', '--quiet', '-m', text);
  };
  commit('main', 'v1');
  commit('other', 'not main');
  const [sh, c, script, name, dir] = definitions({ home, laptop: false })['risk-review'].args;
  const runAt = (d, url = origin) => spawnSync(sh, [c, script, name, d, url], { encoding: 'utf8' });
  const refused = (r, pattern) => { assert.equal(r.stdout, '', '실행하지 않음'); assert.notEqual(r.status, 0); assert.match(r.stderr, pattern); };

  let r = runAt(dir);
  assert.equal(r.stdout.trim(), 'v1 tick', `원격 기본 브랜치가 아닌 main을 실행: ${r.stderr}`);
  commit('main', 'v2');
  writeFileSync(join(dir, 'scripts/risk-review.mjs'), 'console.log("local edit")\n');
  assert.equal(runAt(dir).stdout.trim(), 'v2 tick', 'origin/main을 따라가고 로컬 변경은 덮음');

  writeFileSync(join(dir, '.git/index.lock'), '');
  refused(runAt(dir), /origin\/main으로 맞추지 못함/);
  rmSync(join(dir, '.git/index.lock'));
  git('-C', dir, 'config', 'remote.origin.url', join(home, 'elsewhere'));
  refused(runAt(dir), /origin이/);
  git('-C', dir, 'config', 'remote.origin.url', origin);
  git('-C', dir, 'config', '--add', 'remote.origin.url', join(home, 'elsewhere'));
  refused(runAt(dir), /origin이/, 'URL이 여럿');
  git('-C', dir, 'config', '--unset-all', 'remote.origin.url');
  git('-C', dir, 'config', 'remote.origin.url', origin);
  git('-C', dir, 'config', `url.${join(home, 'elsewhere')}.insteadOf`, origin);
  refused(runAt(dir), /origin이/, 'insteadOf로 받는 주소가 바뀜');
  git('-C', dir, 'config', '--remove-section', `url.${join(home, 'elsewhere')}`);
  assert.equal(runAt(dir).stdout.trim(), 'v2 tick', '되돌리면 다시 실행');
  renameSync(origin, `${origin}-gone`);
  refused(runAt(dir), /origin\/main을 받지 못함/);
  refused(runAt(join(home, 'fresh')), /전용 clone을 받지 못함/);
  assert.equal(existsSync(join(home, 'fresh/scripts')), false);
  renameSync(`${origin}-gone`, origin);

  const link = join(home, 'link');
  symlinkSync(dir, link);
  refused(runAt(link), /심볼릭 링크/);
  const linked = join(home, 'linked');
  git('-C', origin, 'worktree', 'add', '--quiet', '--detach', linked, 'main');
  refused(runAt(linked), /독립 저장소가 아님/);
});


test('수동 --no-restart는 자동 마이그레이션 opt-in 없이 legacy Paseo 등록을 교체하지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false, autoMigratePaseo: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, autoMigratePaseo: false }), 2);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home));
  // opt-in이 있어도 Paseo 에이전트 안에서는 자동 교체하지 않는다.
  assert.equal(apply({ ...f.options, env: { PASEO_AGENT_ID: 'agent-1' }, laptop: false, only: 'paseo', noRestart: true, autoMigratePaseo: true }), 2);
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home));
});

test('자동 갱신은 #263 이전 legacy Paseo 등록만 분리된 데몬을 건드리지 않고 교체한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.deepEqual(f.calls.filter(call => call !== 'print'), ['bootout', 'bootstrap'], '등록만 내렸다 올림');
  assert.equal(f.loaded.has(LABELS.paseo), true);
});

test('자동 갱신 Paseo 교체는 실행 중 등록 작업·사용자 수정본·링크·미등록·별도 PASEO_HOME을 보류한다', t => {
  const start = () => {
    const f = fixture(t);
    assert.equal(apply({ ...f.options, laptop: false }), 0);
    writeFileSync(f.agentPath(LABELS.paseo), legacyPaseoPlist(f.home));
    f.calls.length = 0;
    return f;
  };
  // 등록 작업(launchd job)이 실행 중이면 내리지 않는다.
  const starting = start();
  starting.running.add(LABELS.paseo);
  assert.equal(apply({ ...starting.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(starting.calls.every(call => call === 'print'));
  assert.equal(readFileSync(starting.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(starting.home));

  // 사용자 수정본(바이트 불일치)
  const modified = start();
  writeFileSync(modified.agentPath(LABELS.paseo), legacyPaseoPlist(modified.home).replace('daemon</string>', 'daemon </string>'));
  assert.equal(apply({ ...modified.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(modified.calls.every(call => call === 'print'));

  // 심볼릭 링크
  const linked = start();
  writeFileSync(join(linked.home, 'legacy-target.plist'), legacyPaseoPlist(linked.home));
  rmSync(linked.agentPath(LABELS.paseo));
  symlinkSync(join(linked.home, 'legacy-target.plist'), linked.agentPath(LABELS.paseo));
  assert.equal(apply({ ...linked.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(lstatSync(linked.agentPath(LABELS.paseo)).isSymbolicLink());
  assert.ok(linked.calls.every(call => call === 'print'));

  // 미등록(launchd job 없음)
  const unloaded = start();
  unloaded.loaded.delete(LABELS.paseo);
  assert.equal(apply({ ...unloaded.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.equal(readFileSync(unloaded.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(unloaded.home));
  assert.ok(unloaded.calls.every(call => call === 'print'));

  // 별도 PASEO_HOME
  const customHome = start();
  assert.equal(apply({ ...customHome.options, env: { PASEO_HOME: join(customHome.home, 'other-paseo') }, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.equal(readFileSync(customHome.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(customHome.home));
  assert.ok(customHome.calls.every(call => call === 'print'));
});

test('Paseo 자동 재등록 대기 판별은 legacy 일반 파일의 등록된 Paseo만 재확인 대상으로 본다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  const options = { ...f.options, laptop: false };
  assert.equal(paseoReloadPending(options), true, '이미 원하는 등록이 정상 로드됨');
  f.printOverride(LABELS.paseo, `gui/501/${LABELS.paseo} = {\n\tpath = /tmp/other.plist\n\tstate = not running\n}\n`);
  assert.equal(paseoReloadPending(options), false, '원하는 등록이지만 로드 경로가 다름');
  f.printOverride(LABELS.paseo, null);
  writeFileSync(path, legacyPaseoPlist(f.home));
  assert.equal(paseoReloadPending(options), true);
  writeFileSync(path, legacyPaseoPlist(f.home) + '\n');
  assert.equal(paseoReloadPending(options), false, '사용자 수정본');
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.loaded.delete(LABELS.paseo);
  assert.equal(paseoReloadPending(options), false, '미등록');
  f.loaded.add(LABELS.paseo);
  assert.equal(paseoReloadPending({ ...options, env: { PASEO_HOME: join(f.home, 'other') } }), false, '별도 PASEO_HOME');
  assert.equal(paseoReloadPending({ ...options, paseoBinary: join(f.home, 'missing') }), false, '미설치');
  f.setRole(true);
  assert.equal(paseoReloadPending(options), false, '역할로 끈 기기');
});

test('자동 갱신 Paseo 교체는 print가 경로·명시적 not running·PID 없음을 증명할 때만 허용한다', t => {
  const start = () => {
    const f = fixture(t);
    assert.equal(apply({ ...f.options, laptop: false }), 0);
    writeFileSync(f.agentPath(LABELS.paseo), legacyPaseoPlist(f.home));
    f.calls.length = 0;
    return f;
  };
  const pathLine = f => `path = ${f.agentPath(LABELS.paseo)}`;
  const cases = [
    ['빈 출력', () => ''],
    ['다른 경로', f => `gui/501/${LABELS.paseo} = {\n\tpath = /tmp/other.plist\n\tstate = not running\n}\n`],
    ['경로 없음', () => `gui/501/${LABELS.paseo} = {\n\tstate = not running\n}\n`],
    ['상태 없음', f => `gui/501/${LABELS.paseo} = {\n\t${pathLine(f)}\n}\n`],
    ['running', f => `gui/501/${LABELS.paseo} = {\n\t${pathLine(f)}\n\tstate = running\n\tpid = 4242\n}\n`],
    ['running PID 없음', f => `gui/501/${LABELS.paseo} = {\n\t${pathLine(f)}\n\tstate = running\n}\n`],
    ['not running PID 있음', f => `gui/501/${LABELS.paseo} = {\n\t${pathLine(f)}\n\tstate = not running\n\tpid = 4242\n}\n`],
    ['알 수 없는 상태', f => `gui/501/${LABELS.paseo} = {\n\t${pathLine(f)}\n\tstate = waiting\n}\n`],
  ];
  for (const [name, output] of cases) {
    const f = start();
    f.printOverride(LABELS.paseo, output(f));
    assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 2, name);
    assert.ok(f.calls.every(call => call === 'print'), `${name}: launchctl 변경 없음`);
    assert.equal(readFileSync(f.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(f.home), `${name}: plist 유지`);
  }
  const f = start();
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0, '경로·not running·PID 없음이면 교체');
});

test('자동 갱신 Paseo 교체는 끊어진 링크와 쓰기 준비 실패를 보호하고 실패 시 이전 등록을 복구한다', t => {
  // 끊어진 링크: 내용도 등록도 건드리지 않는다.
  const dangling = fixture(t);
  assert.equal(apply({ ...dangling.options, laptop: false }), 0);
  rmSync(dangling.agentPath(LABELS.paseo));
  symlinkSync(join(dangling.home, 'missing-target.plist'), dangling.agentPath(LABELS.paseo));
  dangling.calls.length = 0;
  assert.equal(apply({ ...dangling.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(lstatSync(dangling.agentPath(LABELS.paseo)).isSymbolicLink());
  assert.equal(existsSync(join(dangling.home, 'missing-target.plist')), false);
  assert.ok(dangling.calls.every(call => call === 'print'));

  // 쓰기 준비 실패: bootout 전에 실패해 기존 등록을 유지한다.
  const readonly = fixture(t);
  assert.equal(apply({ ...readonly.options, laptop: false }), 0);
  writeFileSync(readonly.agentPath(LABELS.paseo), legacyPaseoPlist(readonly.home));
  const dir = join(readonly.home, 'Library/LaunchAgents');
  readonly.calls.length = 0;
  try {
    chmodSync(dir, 0o555);
    assert.throws(() => apply({ ...readonly.options, laptop: false, only: 'paseo', noRestart: true }), /plist 쓰기 준비 실패/);
  } finally {
    chmodSync(dir, 0o755);
  }
  assert.ok(!readonly.calls.includes('bootout'));
  assert.equal(readonly.loaded.has(LABELS.paseo), true);
  assert.equal(readFileSync(readonly.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(readonly.home));

  // 미리 존재하는 staging 심볼릭 링크 대상을 자르거나 링크를 plist로 설치하지 않는다.
  const staged = fixture(t);
  assert.equal(apply({ ...staged.options, laptop: false }), 0);
  writeFileSync(staged.agentPath(LABELS.paseo), legacyPaseoPlist(staged.home));
  const staging = `${staged.agentPath(LABELS.paseo)}.tmp.${process.pid}`;
  const victim = join(staged.home, 'victim.txt');
  writeFileSync(victim, 'keep');
  symlinkSync(victim, staging);
  staged.calls.length = 0;
  assert.throws(() => apply({ ...staged.options, laptop: false, only: 'paseo', noRestart: true }), /plist 쓰기 준비 실패/);
  assert.equal(readFileSync(victim, 'utf8'), 'keep');
  assert.ok(lstatSync(staging).isSymbolicLink());
  assert.ok(!staged.calls.includes('bootout'));
  assert.equal(readFileSync(staged.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(staged.home));

  // bootout 뒤 새 등록 실패: 옛 plist와 등록을 복구하고 검증한 뒤 실패로 끝낸다.
  const failed = fixture(t);
  assert.equal(apply({ ...failed.options, laptop: false }), 0);
  writeFileSync(failed.agentPath(LABELS.paseo), legacyPaseoPlist(failed.home));
  failed.calls.length = 0;
  failed.failBootstrap(1);
  assert.throws(() => apply({ ...failed.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(failed.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(failed.home), '옛 plist 복구');
  assert.equal(failed.loaded.has(LABELS.paseo), true, '옛 등록 복구 검증');
  assert.deepEqual(failed.calls.filter(call => call !== 'print'), ['bootout', 'bootstrap', 'bootstrap']);

  // 기존 재시도로 다시 시도하면 새 등록으로 올라온다.
  assert.equal(apply({ ...failed.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(failed.agentPath(LABELS.paseo), 'utf8'), plist(definitions({ home: failed.home, laptop: false, env: {} }).paseo));

  // bootout이 오류를 돌려줬지만 실제로는 내려진 경우에도 옛 등록 복구를 검증한다.
  const unloaded = fixture(t);
  assert.equal(apply({ ...unloaded.options, laptop: false }), 0);
  writeFileSync(unloaded.agentPath(LABELS.paseo), legacyPaseoPlist(unloaded.home));
  unloaded.calls.length = 0;
  unloaded.failBootout('unloaded-error');
  assert.throws(() => apply({ ...unloaded.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootout 실패/);
  assert.equal(readFileSync(unloaded.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(unloaded.home));
  assert.equal(unloaded.loaded.has(LABELS.paseo), true, '옛 등록 복구 검증');

  // bootstrap이 성공을 돌려줘도 실제 등록이 없으면 성공으로 처리하지 않는다.
  const silent = fixture(t);
  assert.equal(apply({ ...silent.options, laptop: false }), 0);
  silent.loaded.delete(LABELS.paseo);
  silent.bootstrapNoLoad(true);
  assert.throws(() => apply({ ...silent.options, laptop: false, only: 'paseo' }), /launchctl bootstrap 확인 실패/);
  silent.bootstrapNoLoad(false);
  assert.equal(apply({ ...silent.options, laptop: false, only: 'paseo' }), 0);
  assert.equal(silent.loaded.has(LABELS.paseo), true);
});


test('복구 등록 성공 뒤 print가 불안정하면 새 plist를 남기지 않고 다음 재시도가 실제 교체한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  f.failBootstrap(1);
  let paseoBootstraps = 0;
  f.onBootstrap((count, label) => {
    if (label !== LABELS.paseo) return;
    paseoBootstraps += 1;
    if (paseoBootstraps === 2) f.printOverride(LABELS.paseo, '');
  });
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home), '복구 성공한 옛 plist 유지');
  assert.equal(f.loaded.has(LABELS.paseo), true);
  f.onBootstrap(null);
  f.printOverride(LABELS.paseo, null);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(f.calls.filter(call => call === 'bootout').length, 2, '재시도가 옛 등록을 실제로 교체');
});

test('staging·bootout 중 외부에서 바뀐 plist를 덮어쓰거나 되돌리지 않는다', t => {
  // staging 중(첫 print 뒤) 변경되면 bootout하지 않고 보류한다.
  const staged = fixture(t);
  assert.equal(apply({ ...staged.options, laptop: false }), 0);
  const stagedPath = staged.agentPath(LABELS.paseo);
  writeFileSync(stagedPath, legacyPaseoPlist(staged.home));
  staged.calls.length = 0;
  const originalStagedRun = staged.options.run;
  let edited = false;
  const stagedRun = (cmd, args) => {
    const result = originalStagedRun(cmd, args);
    if (!edited && args[0] === 'print') {
      edited = true;
      writeFileSync(stagedPath, 'user staged edit\n');
    }
    return result;
  };
  assert.equal(apply({ ...staged.options, laptop: false, only: 'paseo', noRestart: true, run: stagedRun }), 2);
  assert.equal(readFileSync(stagedPath, 'utf8'), 'user staged edit\n');
  assert.ok(!staged.calls.includes('bootout'));

  // bootout 중 변경되면 rename하지 않고 복구도 외부 편집을 덮어쓰지 않는다.
  const mid = fixture(t);
  assert.equal(apply({ ...mid.options, laptop: false }), 0);
  const midPath = mid.agentPath(LABELS.paseo);
  writeFileSync(midPath, legacyPaseoPlist(mid.home));
  mid.calls.length = 0;
  const originalMidRun = mid.options.run;
  let midEdited = false;
  const midRun = (cmd, args) => {
    const result = originalMidRun(cmd, args);
    if (!midEdited && args[0] === 'bootout') {
      midEdited = true;
      writeFileSync(midPath, 'user mid edit\n');
    }
    return result;
  };
  assert.throws(() => apply({ ...mid.options, laptop: false, only: 'paseo', noRestart: true, run: midRun }), /plist가 외부에서 변경됨/);
  assert.equal(readFileSync(midPath, 'utf8'), 'user mid edit\n');
  assert.equal(mid.calls.filter(call => call === 'bootout').length, 1);
  assert.ok(!mid.calls.includes('bootstrap'));

  // 복구 bootstrap 중 외부 편집·심볼릭 링크 교체가 일어나면 새 plist 쓰기도 하지 않는다.
  const rollback = fixture(t);
  assert.equal(apply({ ...rollback.options, laptop: false }), 0);
  const rollbackPath = rollback.agentPath(LABELS.paseo);
  writeFileSync(rollbackPath, legacyPaseoPlist(rollback.home));
  rollback.calls.length = 0;
  rollback.failBootstrap(2);
  const originalRollbackRun = rollback.options.run;
  let rollbackEdited = false;
  const rollbackRun = (cmd, args) => {
    const result = originalRollbackRun(cmd, args);
    if (!rollbackEdited && args[0] === 'bootstrap' && result.status !== 0 && args[2] === rollbackPath) {
      rollbackEdited = true;
      writeFileSync(rollbackPath, 'user rollback edit\n');
    }
    return result;
  };
  assert.throws(() => apply({ ...rollback.options, laptop: false, only: 'paseo', noRestart: true, run: rollbackRun }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(rollbackPath, 'utf8'), 'user rollback edit\n', '복구 중 외부 편집 보존');
  assert.equal(rollback.calls.filter(call => call === 'bootout').length, 1);

  const linkedReset = fixture(t);
  assert.equal(apply({ ...linkedReset.options, laptop: false }), 0);
  const linkedPath = linkedReset.agentPath(LABELS.paseo);
  writeFileSync(linkedPath, legacyPaseoPlist(linkedReset.home));
  linkedReset.calls.length = 0;
  linkedReset.failBootstrap(2);
  const originalLinkedRun = linkedReset.options.run;
  const victim = join(linkedReset.home, 'victim-reset.txt');
  writeFileSync(victim, 'keep');
  let linkedReplaced = false;
  let linkedBootstrapCalls = 0;
  const linkedRun = (cmd, args) => {
    const result = originalLinkedRun(cmd, args);
    if (args[0] === 'bootstrap' && args[2] === linkedPath) {
      linkedBootstrapCalls += 1;
      if (!linkedReplaced && linkedBootstrapCalls === 2) {
        linkedReplaced = true;
        rmSync(linkedPath);
        symlinkSync(victim, linkedPath);
      }
    }
    return result;
  };
  assert.throws(() => apply({ ...linkedReset.options, laptop: false, only: 'paseo', noRestart: true, run: linkedRun }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(victim, 'utf8'), 'keep', '복구 중 링크 교체 대상 유지');
  assert.ok(lstatSync(linkedPath).isSymbolicLink());
});

test('새 등록과 복구 등록이 모두 실패해도 다음 자동 재시도가 정상 등록으로 복구한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  f.failBootstrap(2);
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  const want = plist(definitions({ home: f.home, laptop: false, env: {} }).paseo);
  assert.equal(readFileSync(path, 'utf8'), want, '복구 실패 뒤 새 plist를 남겨 재시도 가능');
  assert.equal(f.loaded.has(LABELS.paseo), false);
  assert.equal(existsSync(join(f.home, '.local/state/bootstrap/paseo-migration')), true, '자동 재시도 표시 유지');
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), true, '새 plist 미등록도 재시도 대상');
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(existsSync(join(f.home, '.local/state/bootstrap/paseo-migration')), false, '성공 뒤 표시 정리');
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(readFileSync(path, 'utf8'), want);
  assert.equal(f.calls.filter(call => call === 'bootout').length, 1, '재시도에서 추가 bootout 없음');
});

test('복구 중 launchctl 호출 사이 외부 편집·링크 교체를 덮어쓰지 않는다', t => {
  // restore bootout 중 외부 편집
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  const originalRun = f.options.run;
  let loadedNow = false;
  let edited = false;
  const editedRun = (cmd, args) => {
    if (args[0] === 'bootstrap' && args[2] === path && !loadedNow) {
      loadedNow = true;
      f.loaded.add(LABELS.paseo);
      return { status: 5, stderr: 'bootstrap failed after load' };
    }
    if (args[0] === 'bootout' && !edited) {
      const result = originalRun(cmd, args);
      if (loadedNow && !f.loaded.has(LABELS.paseo)) {
        edited = true;
        writeFileSync(path, 'user restore-bootout edit\n');
      }
      return result;
    }
    return originalRun(cmd, args);
  };
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, run: editedRun }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(path, 'utf8'), 'user restore-bootout edit\n');

  // restore bootout 중 심볼릭 링크 교체
  const g = fixture(t);
  assert.equal(apply({ ...g.options, laptop: false }), 0);
  const gPath = g.agentPath(LABELS.paseo);
  writeFileSync(gPath, legacyPaseoPlist(g.home));
  g.calls.length = 0;
  const gOriginalRun = g.options.run;
  const victim = join(g.home, 'victim-restore.txt');
  writeFileSync(victim, 'keep');
  let gLoaded = false;
  let linked = false;
  const linkedRun = (cmd, args) => {
    if (args[0] === 'bootstrap' && args[2] === gPath && !gLoaded) {
      gLoaded = true;
      g.loaded.add(LABELS.paseo);
      return { status: 5, stderr: 'bootstrap failed after load' };
    }
    if (args[0] === 'bootout' && !linked) {
      const result = gOriginalRun(cmd, args);
      if (gLoaded && !g.loaded.has(LABELS.paseo)) {
        linked = true;
        rmSync(gPath);
        symlinkSync(victim, gPath);
      }
      return result;
    }
    return gOriginalRun(cmd, args);
  };
  assert.throws(() => apply({ ...g.options, laptop: false, only: 'paseo', noRestart: true, run: linkedRun }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(victim, 'utf8'), 'keep');
  assert.ok(lstatSync(gPath).isSymbolicLink());
});

test('비-Paseo 등록도 복구가 설치 뒤 외부 편집을 덮어쓰지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.update);
  writeFileSync(path, 'old update plist\n');
  f.calls.length = 0;
  const originalRun = f.options.run;
  const run = (cmd, args) => {
    if (args[0] === 'bootstrap' && args[2] === path) {
      writeFileSync(path, 'user update edit\n');
      return { status: 5, stderr: 'bootstrap failed' };
    }
    return originalRun(cmd, args);
  };
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'update', run }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(path, 'utf8'), 'user update edit\n');
  assert.equal(f.calls.filter(call => call === 'bootout').length, 1);
});

test('복구 bootstrap이 오류를 돌려줘도 이전 등록이 로드되면 새 plist로 바꾸지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  f.failBootstrap(1);
  const originalRun = f.options.run;
  let restoreCalls = 0;
  const run = (cmd, args) => {
    if (args[0] === 'bootstrap' && args[2] === path) {
      restoreCalls += 1;
      if (restoreCalls === 2) {
        originalRun(cmd, args);
        return { status: 5, stderr: 'rollback returned error after load' };
      }
    }
    return originalRun(cmd, args);
  };
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, run }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home), '이전 plist 유지');
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(f.calls.filter(call => call === 'bootout').length, 2, '다음 재시도가 실제 교체');
});

test('plist가 없고 같은 레이블의 옛 작업이 로드돼 있으면 자동 교체하지 않고 보류한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  rmSync(path);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(existsSync(path), false, '파일을 만들지 않음');
  assert.equal(f.loaded.has(LABELS.paseo), true, '로드된 작업 유지');
});

test('plist가 없고 로드 작업만 있으면 자동은 보류하고 같은 경로의 수동 교체는 복구한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  rmSync(path);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(existsSync(path), false);
  assert.equal(f.loaded.has(LABELS.paseo), true);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo' }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(f.calls.includes('bootout'), true);
  assert.equal(f.calls.includes('bootstrap'), true);
  assert.equal(f.loaded.has(LABELS.paseo), true);

  const g = fixture(t);
  assert.equal(apply({ ...g.options, laptop: false }), 0);
  const updatePath = g.agentPath(LABELS.update);
  rmSync(updatePath);
  g.calls.length = 0;
  g.printOverride(LABELS.update, `gui/501/${LABELS.update} = {\n\tpath = /tmp/other-update.plist\n\tstate = not running\n}\n`);
  assert.equal(apply({ ...g.options, laptop: false, only: 'update' }), 2);
  assert.ok(!g.calls.includes('bootout'));
  assert.equal(g.loaded.has(LABELS.update), true);
  assert.equal(existsSync(updatePath), false);
});

test('실패한 마이그레이션 표시는 옛 등록이 남거나 복구되면 정리해 의도적 해제를 덮지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  f.calls.length = 0;
  f.failBootout(true);
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootout 실패/);
  assert.equal(existsSync(marker), false, 'bootout 실패 뒤 표시 정리');
  assert.equal(f.loaded.has(LABELS.paseo), true);
  // 사용자가 의도적으로 내린 등록은 같은 표시 없이 다시 올리지 않는다.
  f.loaded.delete(LABELS.paseo);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.equal(f.loaded.has(LABELS.paseo), false);

  const restored = fixture(t);
  assert.equal(apply({ ...restored.options, laptop: false }), 0);
  const restoredPath = restored.agentPath(LABELS.paseo);
  writeFileSync(restoredPath, legacyPaseoPlist(restored.home));
  restored.failBootstrap(1);
  assert.throws(() => apply({ ...restored.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  assert.equal(existsSync(join(restored.home, '.local/state/bootstrap/paseo-migration')), false, '복구 성공 뒤 표시 정리');
  assert.equal(restored.loaded.has(LABELS.paseo), true);
});

test('중단된 legacy 마이그레이션 표시가 있으면 다음 자동 실행이 새 등록으로 복구한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.loaded.delete(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(marker, `${path}\n`);
  f.calls.length = 0;
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), true, '중단 표시가 있으면 재확인 대상');
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(f.calls.includes('bootout'), false, '이미 내려진 상태라 다시 내리지 않음');
  assert.equal(f.calls.includes('bootstrap'), true);
  assert.equal(existsSync(marker), false, '복구 성공 뒤 표시 정리');
});

test('중단된 마이그레이션이 새 plist 설치 뒤 bootstrap 전에 멈춰도 다음 자동 실행이 등록한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  f.loaded.delete(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(marker, `${path}\n`);
  f.calls.length = 0;
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), true, '새 plist 미등록도 중단 표시로 재확인');
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(f.calls.includes('bootout'), false);
  assert.equal(f.calls.includes('bootstrap'), true);
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(existsSync(marker), false);
});

test('--check와 dry-run은 마이그레이션 표시를 지우지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(marker, `${path}\n`);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', check: true }), 1, '중단 표시가 있으면 정상 판정 금지');
  assert.equal(existsSync(marker), true, 'check는 상태 유지');
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', dryRun: true }), 0);
  assert.equal(existsSync(marker), true, 'dry-run은 상태 유지');
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(existsSync(marker), false, '실제 적용 성공 뒤 정리');
});

test('비-Paseo 교체 검증이 일시 실패해도 새로 실행된 작업을 복구 bootout으로 끄지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS['agent-chrome']);
  writeFileSync(path, 'old chrome plist\n');
  f.calls.length = 0;
  const originalRun = f.options.run;
  let failVerifyPrint = false;
  let verifyFailed = false;
  f.onBootstrap((count, label) => {
    if (label === LABELS['agent-chrome']) {
      f.running.add(LABELS['agent-chrome']);
      failVerifyPrint = true;
    }
  });
  const run = (cmd, args) => {
    if (args[0] === 'print' && failVerifyPrint && args[1].endsWith(LABELS['agent-chrome'])) {
      failVerifyPrint = false;
      verifyFailed = true;
      return { status: 1, stdout: '', stderr: 'temporary print failure' };
    }
    return originalRun(cmd, args);
  };
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'agent-chrome', run }), /launchctl bootstrap 확인 실패/);
  assert.equal(verifyFailed, true);
  assert.equal(f.running.has(LABELS['agent-chrome']), true, '실행 중 작업 유지');
  assert.equal(f.calls.filter(call => call === 'bootout').length, 1, '복구 bootout 없음');
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} })['agent-chrome']));
});

test('사용자 수정 Paseo plist의 수동 교체가 실패해도 복구된 원본을 새 plist로 덮지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  const custom = 'custom user paseo plist\n';
  writeFileSync(path, custom);
  f.calls.length = 0;
  f.failBootstrap(2);
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo' }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(path, 'utf8'), custom);
});

test('마이그레이션 표시 파일이 심볼릭 링크여도 대상을 덮어쓰지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  const victim = join(f.home, 'victim-marker.txt');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(victim, 'keep');
  symlinkSync(victim, marker);
  f.calls.length = 0;
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }));
  assert.equal(readFileSync(victim, 'utf8'), 'keep');
  assert.ok(lstatSync(marker).isSymbolicLink());
  assert.ok(!f.calls.includes('bootout'));
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home));
});

test('중단 표시가 남은 원하는 plist의 로드 작업은 opt-in일 때만 유휴 뒤 재등록한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(marker, `${path}\n`);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, autoMigratePaseo: false }), 2);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(existsSync(marker), true);
  assert.equal(apply({ ...f.options, env: { PASEO_AGENT_ID: 'agent-1' }, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(existsSync(marker), true);
  f.running.add(LABELS.paseo);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(existsSync(marker), true);
  assert.equal(f.running.has(LABELS.paseo), true);
  f.running.delete(LABELS.paseo);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(f.calls.filter(call => call === 'bootout').length, 1);
  assert.equal(f.calls.filter(call => call === 'bootstrap').length, 1);
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(existsSync(marker), false);
});

test('중단 표시가 남은 원하는 plist는 수동 실행으로도 복구하고, 초기 print 일시 오류는 성공으로 보지 않는다', t => {
  const manual = fixture(t);
  assert.equal(apply({ ...manual.options, laptop: false }), 0);
  const manualPath = manual.agentPath(LABELS.paseo);
  const manualMarker = join(manual.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(manualMarker, '..'), { recursive: true });
  writeFileSync(manualMarker, `${manualPath}\n`);
  manual.calls.length = 0;
  assert.equal(apply({ ...manual.options, laptop: false, only: 'paseo', autoMigratePaseo: false }), 0);
  assert.equal(manual.calls.filter(call => call === 'bootout').length, 1);
  assert.equal(manual.calls.filter(call => call === 'bootstrap').length, 1);
  assert.equal(existsSync(manualMarker), false);

  const transient = fixture(t);
  assert.equal(apply({ ...transient.options, laptop: false }), 0);
  const transientPath = transient.agentPath(LABELS.paseo);
  const transientMarker = join(transient.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(transientMarker, '..'), { recursive: true });
  writeFileSync(transientMarker, `${transientPath}\n`);
  transient.calls.length = 0;
  const originalRun = transient.options.run;
  let firstPrint = true;
  const run = (cmd, args) => {
    if (args[0] === 'print' && firstPrint) {
      firstPrint = false;
      return { status: 1, stderr: 'temporary print failure' };
    }
    return originalRun(cmd, args);
  };
  assert.equal(apply({ ...transient.options, laptop: false, only: 'paseo', noRestart: true, run }), 2);
  assert.equal(existsSync(transientMarker), true);
  assert.ok(!transient.calls.includes('bootout'));
  assert.equal(apply({ ...transient.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(existsSync(transientMarker), false);
});

test('복구가 불가능해 새 plist와 외부 로드 작업이 남으면 마이그레이션 표시를 유지한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  f.failBootstrap(1);
  f.onBootstrap((count, label) => {
    if (label !== LABELS.paseo) return;
    f.loaded.add(LABELS.paseo);
    f.printOverride(LABELS.paseo, `gui/501/${LABELS.paseo} = {\\n\\tpath = ${path}\\n\\tstate = running\\n\\tpid = 4242\\n}\\n`);
  });
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  assert.equal(existsSync(marker), true, '복구 불가 상태에서 표시 유지');
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
});

test('원하는 plist가 다른 경로의 같은 레이블 작업과 충돌하면 실패 반복 대신 수동 대기로 남긴다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  f.printOverride(LABELS.paseo, `gui/501/${LABELS.paseo} = {\\n\\tpath = /tmp/other-paseo.plist\\n\\tstate = not running\\n}\\n`);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(!f.calls.includes('bootout'));
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, check: true }), 1, '--check 거짓 성공 금지');
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo' }), 2, '수동도 다른 작업을 건드리지 않고 대기');
  assert.ok(!f.calls.includes('bootout'));
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
});

test('bootstrap 직전 loaded 조회 중 plist가 외부 교체되면 검증 전에 로드하지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  const originalRun = f.options.run;
  let afterBootout = false;
  let edited = false;
  const run = (cmd, args) => {
    const result = originalRun(cmd, args);
    if (args[0] === 'bootout') afterBootout = true;
    if (args[0] === 'print' && afterBootout && !edited) {
      edited = true;
      writeFileSync(path, 'user replace during inspect\\n');
      return { status: 113, stdout: '' };
    }
    return result;
  };
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, run }), /plist가 외부에서 변경됨/);
  assert.equal(edited, true);
  assert.ok(!f.calls.includes('bootstrap'), '변경된 파일을 bootstrap하지 않음');
  assert.equal(readFileSync(path, 'utf8'), 'user replace during inspect\\n');
});

test('미등록 원하는 plist 등록 직전에도 외부 교체를 확인해 변경된 파일을 bootstrap하지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  f.loaded.delete(LABELS.paseo);
  f.calls.length = 0;
  const originalRun = f.options.run;
  let paseoPrints = 0;
  const run = (cmd, args) => {
    if (args[0] === 'print' && args[1].endsWith(LABELS.paseo)) {
      paseoPrints += 1;
      if (paseoPrints === 3) {
        writeFileSync(path, legacyPaseoPlist(f.home));
        return { status: 113, stdout: '' };
      }
    }
    return originalRun(cmd, args);
  };
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', run }), /plist가 외부에서 변경됨/);
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home));
  assert.ok(!f.calls.includes('bootstrap'), '변경된 legacy plist를 등록하지 않음');
  assert.equal(f.loaded.has(LABELS.paseo), false);
});

test('미등록 원하는 plist는 외부 변경이 없으면 정상 등록된다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  f.loaded.delete(LABELS.paseo);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo' }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(f.calls.includes('bootstrap'), true);
  assert.equal(f.loaded.has(LABELS.paseo), true);
});

test('bootout 성공 뒤 지연 해제로 작업이 남아 있어도 표시를 유지하고 다음 자동 실행이 복구한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.calls.length = 0;
  const originalRun = f.options.run;
  let delayed = false;
  const run = (cmd, args) => {
    if (args[0] === 'bootout' && !delayed) {
      delayed = true;
      return { status: 0 };
    }
    return originalRun(cmd, args);
  };
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, run }), /launchctl bootout 실패/);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  assert.equal(existsSync(marker), true, '지연 해제 중 표시 유지');
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home));
  assert.equal(f.loaded.has(LABELS.paseo), true);
  // 지연 해제가 끝난 뒤 다음 자동 실행이 새 등록으로 복구한다.
  f.loaded.delete(LABELS.paseo);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(existsSync(marker), false);
});

test('중단된 legacy 마이그레이션의 새 bootstrap이 실패하면 이전 등록을 복구한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  f.loaded.delete(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(marker, `${path}\n`);
  f.calls.length = 0;
  f.failBootstrap(1);
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home), '옛 plist 복구');
  assert.equal(f.loaded.has(LABELS.paseo), true, '옛 등록 복구');
  assert.equal(f.calls.filter(call => call === 'bootstrap').length, 2);
  assert.equal(existsSync(marker), false, '복구 성공 뒤 표시 정리');
  f.failBootstrap(0);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
});

test('실제 조회가 true여도 등록 전용 apply 시점에 대상이 사라지면 새 설치를 보류한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  const options = { ...f.options, laptop: false, only: 'paseo', noRestart: true, paseoExistingOnly: true };
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), true, '조회 시점에는 기존 대상');
  f.loaded.delete(LABELS.paseo);
  rmSync(path);
  f.calls.length = 0;
  assert.equal(apply(options), 2, '파일 부재 시 보류');
  assert.equal(existsSync(path), false, '새 파일을 만들지 않음');
  assert.ok(!f.calls.includes('bootstrap'), '새 설치를 bootstrap하지 않음');
});

test('등록 전용 플래그에서도 마커 기반 복구와 명시적 최초 설치는 유지한다', t => {
  const recover = fixture(t);
  assert.equal(apply({ ...recover.options, laptop: false }), 0);
  const recoverPath = recover.agentPath(LABELS.paseo);
  writeFileSync(recoverPath, legacyPaseoPlist(recover.home));
  recover.loaded.delete(LABELS.paseo);
  const marker = join(recover.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(marker, `${recoverPath}\n`);
  assert.equal(apply({ ...recover.options, laptop: false, only: 'paseo', noRestart: true, paseoExistingOnly: true }), 0);
  assert.equal(readFileSync(recoverPath, 'utf8'), plist(definitions({ home: recover.home, laptop: false, env: {} }).paseo));
  assert.equal(recover.loaded.has(LABELS.paseo), true);
  assert.equal(existsSync(marker), false);

  const fresh = fixture(t);
  assert.equal(apply({ ...fresh.options, laptop: false }), 0);
  const freshPath = fresh.agentPath(LABELS.paseo);
  fresh.loaded.delete(LABELS.paseo);
  rmSync(freshPath);
  fresh.calls.length = 0;
  assert.equal(apply({ ...fresh.options, laptop: false, only: 'paseo', noRestart: true }), 0, '플래그 없는 명시적 최초 설치는 허용');
  assert.equal(readFileSync(freshPath, 'utf8'), plist(definitions({ home: fresh.home, laptop: false, env: {} }).paseo));
  assert.equal(fresh.calls.includes('bootstrap'), true);
  assert.equal(fresh.loaded.has(LABELS.paseo), true);
});

test('등록 전용 재시도 중 의도적으로 내린 원하는 plist는 다시 올리지 않고 보류한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), true, '조회 시점에는 등록됨');
  f.loaded.delete(LABELS.paseo);
  f.calls.length = 0;
  const options = { ...f.options, laptop: false, only: 'paseo', noRestart: true, paseoExistingOnly: true };
  assert.equal(apply(options), 2, '미등록 상태는 보류');
  assert.ok(!f.calls.includes('bootstrap'), '의도적 해제를 되돌리지 않음');
  assert.equal(f.loaded.has(LABELS.paseo), false);
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), false);
});

test('등록 전용 재시도 중 Paseo CLI가 사라져도 기존 등록을 지우거나 내리지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  const before = readFileSync(path, 'utf8');
  f.calls.length = 0;
  const options = { ...f.options, laptop: false, only: 'paseo', noRestart: true, paseoExistingOnly: true,
    paseoBinary: join(f.home, 'missing') };
  assert.equal(apply(options), 2, '해제 대신 보류');
  assert.ok(!f.calls.includes('bootout'), '기존 등록을 내리지 않음');
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(readFileSync(path, 'utf8'), before, 'plist 유지');
  const disabled = fixture(t);
  assert.equal(apply({ ...disabled.options, laptop: false }), 0);
  disabled.setRole(true);
  const roleOptions = { ...disabled.options, laptop: false, only: 'paseo', noRestart: true, paseoExistingOnly: true };
  assert.equal(apply(roleOptions), 2, '비활성 역할에서도 보류');
  assert.ok(existsSync(disabled.agentPath(LABELS.paseo)));
  assert.equal(disabled.loaded.has(LABELS.paseo), true);
});

test('없던 Paseo plist 자리에 다른 파일이나 링크가 생기면 덮어쓰지 않고 보류한다', t => {
  const f = fixture(t);
  const path = f.agentPath(LABELS.paseo);
  const originalRun = f.options.run;
  let created = false;
  const runFile = (cmd, args) => {
    const result = originalRun(cmd, args);
    if (!created && args[0] === 'print' && args[1].endsWith(LABELS.paseo)) {
      created = true;
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, 'concurrent user file\n');
    }
    return result;
  };
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', run: runFile }), 2, '동시 생성 파일이 있으면 보류');
  assert.equal(readFileSync(path, 'utf8'), 'concurrent user file\n', '기존 파일 보존');
  assert.ok(!f.calls.includes('bootstrap'), '보류된 파일을 등록하지 않음');

  const g = fixture(t);
  const gPath = g.agentPath(LABELS.paseo);
  const victim = join(g.home, 'victim.txt');
  writeFileSync(victim, 'keep\n');
  const originalRunG = g.options.run;
  let linked = false;
  const runLink = (cmd, args) => {
    const result = originalRunG(cmd, args);
    if (!linked && args[0] === 'print' && args[1].endsWith(LABELS.paseo)) {
      linked = true;
      mkdirSync(join(gPath, '..'), { recursive: true });
      symlinkSync(victim, gPath);
    }
    return result;
  };
  assert.equal(apply({ ...g.options, laptop: false, only: 'paseo', run: runLink }), 2, '동시 링크도 보류');
  assert.equal(readFileSync(victim, 'utf8'), 'keep\n', '링크 대상 보존');
  assert.ok(lstatSync(gPath).isSymbolicLink());
  assert.ok(!g.calls.includes('bootstrap'));
});

test('plist가 없고 실행 중인 작업이 있으면 수동 재생성은 작업을 내리지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS['agent-chrome']);
  rmSync(path);
  f.running.add(LABELS['agent-chrome']);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome' }), 0);
  assert.ok(!f.calls.includes('bootout'), '실행 중인 작업을 내리지 않음');
  assert.equal(f.loaded.has(LABELS['agent-chrome']), true);
  assert.equal(f.running.has(LABELS['agent-chrome']), true, '실행 유지');
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} })['agent-chrome']));
});

test('자동 갱신 전체 paseo 단계에서도 의도적으로 내린 원하는 plist는 다시 올리지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  const before = readFileSync(path, 'utf8');
  f.loaded.delete(LABELS.paseo);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.ok(!f.calls.includes('bootstrap'), '다시 올리지 않음');
  assert.equal(f.loaded.has(LABELS.paseo), false);
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('교체 준비 중 staging 파일이 외부에서 바뀌면 레거시 plist를 덮어쓰지 않고 복구한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  const legacy = legacyPaseoPlist(f.home);
  writeFileSync(path, legacy);
  const staging = `${path}.tmp.${process.pid}`;
  const originalRun = f.options.run;
  let tampered = false;
  const run = (cmd, args) => {
    const result = originalRun(cmd, args);
    if (!tampered && args[0] === 'bootout' && args[1].endsWith(LABELS.paseo)) {
      tampered = true;
      writeFileSync(staging, 'external staged content\n');
    }
    return result;
  };
  f.calls.length = 0;
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, run }), /plist 준비 파일이 외부에서 변경됨/);
  } finally { console.error = originalError; }
  assert.equal(tampered, true);
  assert.equal(readFileSync(path, 'utf8'), legacy, '검증되지 않은 내용을 설치하지 않음');
  assert.equal(f.loaded.has(LABELS.paseo), true, '이전 등록 복구');
  assert.equal(existsSync(staging), false, '임시 파일 정리');
  assert.ok(errors.some(line => line.includes('이전 등록 복구됨')));
});

test('비-Paseo 복구는 같은 레이블의 다른 경로 등록을 내리지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS['agent-chrome']);
  writeFileSync(path, 'old chrome plist\n');
  const originalRun = f.options.run;
  let bootedOut = false;
  let injected = false;
  const run = (cmd, args) => {
    const result = originalRun(cmd, args);
    if (args[0] === 'bootout' && args[1].endsWith(LABELS['agent-chrome'])) bootedOut = true;
    if (bootedOut && !injected && args[0] === 'print' && args[1].endsWith(LABELS['agent-chrome'])) {
      injected = true;
      f.loaded.add(LABELS['agent-chrome']);
      f.printOverride(LABELS['agent-chrome'], `gui/501/${LABELS['agent-chrome']} = {\n\tpath = /tmp/other-chrome.plist\n\tstate = not running\n}\n`);
    }
    return result;
  };
  f.calls.length = 0;
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'agent-chrome', run }), /등록 작업이 이미 로드됨/);
  assert.equal(injected, true);
  assert.equal(f.calls.filter(call => call === 'bootout').length, 1, '다른 경로 등록을 추가 bootout하지 않음');
  assert.equal(f.loaded.has(LABELS['agent-chrome']), true, '다른 경로 등록 유지');
});

test('무인 최초 설치의 마이그레이션 표시 쓰기 실패는 만든 plist를 남기지 않아 다음 자동 주기에 복구된다', t => {
  const f = fixture(t);
  const path = f.agentPath(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  const victim = join(f.home, 'marker-victim.txt');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(victim, 'keep');
  symlinkSync(victim, marker);
  const auto = { ...f.options, laptop: false, only: 'paseo', noRestart: true };
  assert.throws(() => apply(auto), /마이그레이션 표시 쓰기 실패/);
  assert.equal(readFileSync(victim, 'utf8'), 'keep');
  assert.ok(lstatSync(marker).isSymbolicLink());
  assert.equal(existsSync(path), false, '표시 쓰기 실패 시 만든 plist 정리');
  rmSync(marker);
  f.calls.length = 0;
  assert.equal(apply(auto), 0, '오류 해소 뒤 다음 자동 주기 설치');
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
});

test('별도 PASEO_HOME 무인 최초 등록 실패는 표시를 남기지 않아 수동 복구를 막지 않는다', t => {
  const f = fixture(t);
  const env = { PASEO_HOME: join(f.home, 'other-paseo') };
  const path = f.agentPath(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  const auto = { ...f.options, env, laptop: false, only: 'paseo', noRestart: true };
  f.failBootstrap(1);
  f.calls.length = 0;
  assert.throws(() => apply(auto), /launchctl bootstrap 실패/);
  const want = plist(definitions({ home: f.home, laptop: false, env }).paseo);
  assert.equal(readFileSync(path, 'utf8'), want);
  assert.equal(f.loaded.has(LABELS.paseo), false);
  assert.equal(existsSync(marker), false, '별도 홈은 자동 복구 표시 없음');
  // 기존 자동 복구 범위(기본 홈) 밖이므로 다음 자동 주기는 다시 올리지 않는다.
  f.calls.length = 0;
  assert.equal(apply(auto), 2, '별도 홈 자동 재등록은 보류');
  assert.equal(readFileSync(path, 'utf8'), want);
  assert.equal(f.loaded.has(LABELS.paseo), false);
  assert.ok(!f.calls.includes('bootstrap'));
  // 수동 복구는 실패 표시에 막히지 않고 성공한다.
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, env, laptop: false, only: 'paseo' }), 0, '수동 복구 성공');
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(readFileSync(path, 'utf8'), want);
  assert.equal(existsSync(marker), false);
  const before = readFileSync(path, 'utf8');
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, env, laptop: false, only: 'paseo' }), 0, '복구 뒤 반복 적용');
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('무인 최초 Paseo 등록 bootstrap 일시 실패는 다음 자동 주기에 복구하고 반복 적용은 무변경이다', t => {
  const f = fixture(t);
  const path = f.agentPath(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  const auto = { ...f.options, laptop: false, only: 'paseo', noRestart: true };
  assert.equal(existsSync(path), false);
  f.failBootstrap(1);
  f.calls.length = 0;
  assert.throws(() => apply(auto), /launchctl bootstrap 실패/);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(f.loaded.has(LABELS.paseo), false);
  assert.equal(existsSync(marker), true, '실패한 최초 등록을 복구 대상으로 표시');
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), true, '자동 재시도 대상으로 판별');
  f.calls.length = 0;
  assert.equal(apply(auto), 0, '새 커밋 없이 다음 자동 주기에 복구');
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(existsSync(marker), false, '성공 뒤 표시 정리');
  assert.ok(f.calls.includes('bootstrap'));
  assert.ok(!f.calls.includes('bootout'));
  const before = readFileSync(path, 'utf8');
  f.calls.length = 0;
  assert.equal(apply(auto), 0, '성공 뒤 반복 적용');
  assert.ok(f.calls.every(call => call === 'print'), '반복 적용은 조회만');
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('최초 등록 실패 복구는 등록 전용 재시도에도 쓰이고, 수동 실패·수정·삭제에는 표시를 남기지 않거나 보호한다', t => {
  const markerFor = home => join(home, '.local/state/bootstrap/paseo-migration');
  const auto = f => ({ ...f.options, laptop: false, only: 'paseo', noRestart: true });

  const retry = fixture(t);
  retry.failBootstrap(1);
  assert.throws(() => apply(auto(retry)), /launchctl bootstrap 실패/);
  assert.equal(existsSync(markerFor(retry.home)), true);
  retry.calls.length = 0;
  assert.equal(apply({ ...auto(retry), paseoExistingOnly: true }), 0, '등록 전용 재시도로 복구');
  assert.equal(retry.loaded.has(LABELS.paseo), true);
  assert.equal(existsSync(markerFor(retry.home)), false);
  assert.ok(!retry.calls.includes('bootout'));

  const manual = fixture(t);
  manual.failBootstrap(1);
  assert.throws(() => apply({ ...manual.options, laptop: false, only: 'paseo' }), /launchctl bootstrap 실패/);
  assert.equal(existsSync(markerFor(manual.home)), false, '수동 최초 설치 실패는 자동 복구 표시 없음');
  manual.calls.length = 0;
  assert.equal(apply(auto(manual)), 2, '다음 자동 주기에도 다시 올리지 않음');
  assert.ok(!manual.calls.includes('bootstrap'));

  const agent = fixture(t);
  agent.failBootstrap(1);
  assert.throws(() => apply({ ...auto(agent), env: { PASEO_AGENT_ID: 'agent-1' } }), /launchctl bootstrap 실패/);
  assert.equal(existsSync(markerFor(agent.home)), false, 'Paseo 에이전트 안 실패는 자동 복구 표시 없음');

  const modified = fixture(t);
  modified.failBootstrap(1);
  assert.throws(() => apply(auto(modified)), /launchctl bootstrap 실패/);
  const modifiedPath = modified.agentPath(LABELS.paseo);
  writeFileSync(modifiedPath, 'user modified after failure\n');
  modified.calls.length = 0;
  assert.equal(apply(auto(modified)), 2, '사용자 수정본은 덮어쓰지 않음');
  assert.equal(readFileSync(modifiedPath, 'utf8'), 'user modified after failure\n');
  assert.ok(!modified.calls.includes('bootstrap'));

  const deleted = fixture(t);
  deleted.failBootstrap(1);
  assert.throws(() => apply(auto(deleted)), /launchctl bootstrap 실패/);
  const deletedPath = deleted.agentPath(LABELS.paseo);
  rmSync(deletedPath);
  deleted.calls.length = 0;
  assert.equal(apply(auto(deleted)), 2, '사용자가 지운 plist는 다시 만들지 않음');
  assert.equal(existsSync(deletedPath), false);
  assert.equal(existsSync(markerFor(deleted.home)), false, '삭제 뒤 복구 표시 정리');
});

test('복구 bootstrap이 실패하면 로드 경로가 같아도 이전 등록 복구 성공으로 보지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  const legacy = legacyPaseoPlist(f.home);
  f.calls.length = 0;
  const originalRun = f.options.run;
  let afterNewBootstrap = false;
  let failingPrints = 0;
  const run = (cmd, args) => {
    if (args[0] === 'bootstrap' && afterNewBootstrap && readFileSync(path, 'utf8') === legacy) {
      return { status: 5, stderr: 'Bootstrap failed: 5: already loaded' };
    }
    if (args[0] === 'print' && args[1].endsWith(LABELS.paseo) && afterNewBootstrap && failingPrints > 0) {
      failingPrints -= 1;
      return { status: 1, stderr: 'temporary print failure' };
    }
    return originalRun(cmd, args);
  };
  f.onBootstrap((count, label) => {
    if (label === LABELS.paseo) { afterNewBootstrap = true; failingPrints = 2; }
  });
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, run }), /launchctl bootstrap 확인 실패/);
  } finally { console.error = originalError; }
  assert.equal(readFileSync(path, 'utf8'), legacy, '이전 plist 유지');
  assert.equal(f.loaded.has(LABELS.paseo), true, '실제로는 새 등록이 로드돼 있음');
  assert.equal(existsSync(marker), true, '복구 성공으로 보지 않아 표시 유지');
  assert.ok(errors.some(line => line.includes('이전 등록 복구 실패')));
  assert.ok(errors.some(line => line.includes('이전 등록이 로드됨')));
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(existsSync(marker), false);
});

test('중단 표시가 남은 원하는 plist 재등록이 실패하면 이전 등록을 복구하고, 복구도 실패하면 표시를 유지한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(marker, `${path}\n`);
  f.calls.length = 0;
  f.failBootstrap(1);
  const capture = () => {
    const errors = [];
    const original = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try { assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 확인 실패/); }
    finally { console.error = original; }
    return errors;
  };
  let errors = capture();
  assert.equal(f.calls.filter(call => call === 'bootout').length, 1);
  assert.equal(f.calls.filter(call => call === 'bootstrap').length, 2, '복구 bootstrap 재시도');
  assert.equal(f.loaded.has(LABELS.paseo), true, '이전 등록 복구');
  assert.equal(existsSync(marker), false, '복구 성공 뒤 표시 정리');
  assert.ok(errors.some(line => line.includes('이전 등록 복구됨')));

  const g = fixture(t);
  assert.equal(apply({ ...g.options, laptop: false }), 0);
  const gPath = g.agentPath(LABELS.paseo);
  const gMarker = join(g.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(gMarker, '..'), { recursive: true });
  writeFileSync(gMarker, `${gPath}\n`);
  g.calls.length = 0;
  g.failBootstrap(2);
  assert.throws(() => apply({ ...g.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 확인 실패/);
  assert.equal(g.loaded.has(LABELS.paseo), false, '복구도 실패하면 미등록');
  assert.equal(existsSync(gMarker), true, '다음 재시도용 표시 유지');
  g.failBootstrap(0);
  assert.equal(apply({ ...g.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(g.loaded.has(LABELS.paseo), true);
  assert.equal(existsSync(gMarker), false);
});

test('Paseo 등록 판별과 교체는 FIFO·링크 같은 비정규 파일을 읽지 않고 보류한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  rmSync(path);
  assert.equal(spawnSync('/usr/bin/mkfifo', [path]).status, 0);
  const options = { ...f.options, laptop: false, only: 'paseo', noRestart: true };
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), false, 'FIFO 재확인 대상 아님');
  assert.equal(apply(options), 2, 'FIFO 교체 보류');
  assert.ok(lstatSync(path).isFIFO());
  rmSync(path);
  const fifoTarget = join(f.home, 'fifo-target.plist');
  assert.equal(spawnSync('/usr/bin/mkfifo', [fifoTarget]).status, 0);
  symlinkSync(fifoTarget, path);
  assert.equal(paseoReloadPending({ ...f.options, laptop: false }), false, 'FIFO 링크 재확인 대상 아님');
  assert.equal(apply(options), 2, 'FIFO 링크 교체 보류');
  assert.ok(lstatSync(path).isSymbolicLink());
  rmSync(path);
  rmSync(fifoTarget);
});

test('교체·복구 직후 print가 다른 경로를 가리키면 성공으로 판정하지 않는다', t => {
  const other = `gui/501/${LABELS.paseo} = {\n\tpath = /tmp/other-paseo.plist\n\tstate = not running\n}\n`;
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  writeFileSync(f.agentPath(LABELS.paseo), legacyPaseoPlist(f.home));
  f.onBootstrap((count, label) => { if (label === LABELS.paseo) f.printOverride(LABELS.paseo, other); });
  assert.throws(() => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 확인 실패/);

  const g = fixture(t);
  assert.equal(apply({ ...g.options, laptop: false }), 0);
  writeFileSync(g.agentPath(LABELS.paseo), legacyPaseoPlist(g.home));
  g.failBootstrap(1);
  let paseoBootstraps = 0;
  g.onBootstrap((count, label) => {
    if (label !== LABELS.paseo) return;
    paseoBootstraps += 1;
    if (paseoBootstraps === 2) g.printOverride(LABELS.paseo, other);
  });
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    assert.throws(() => apply({ ...g.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  } finally {
    console.error = original;
  }
  assert.ok(errors.some(line => line.includes('이전 등록 복구 실패')), '잘못된 경로를 복구 성공으로 보지 않음');
});


test('복구 bootout은 같은 레이블의 다른 경로·실행 작업을 건드리지 않고 실패를 남긴다', t => {
  const other = `gui/501/${LABELS.paseo} = {\n\tpath = /tmp/other-paseo.plist\n\tstate = running\n\tpid = 4242\n}\n`;
  const captureErrors = fn => {
    const errors = [];
    const original = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try { fn(); } finally { console.error = original; }
    return errors;
  };
  const setup = () => {
    const f = fixture(t);
    assert.equal(apply({ ...f.options, laptop: false }), 0);
    writeFileSync(f.agentPath(LABELS.paseo), legacyPaseoPlist(f.home));
    f.calls.length = 0;
    return f;
  };

  // 등록 실패 직후 같은 레이블의 다른 경로 작업이 실행 중이면 두 번째 bootout을 하지 않는다.
  const failed = setup();
  failed.failBootstrap(1);
  failed.onBootstrap((count, label) => {
    if (label !== LABELS.paseo) return;
    failed.loaded.add(LABELS.paseo);
    failed.printOverride(LABELS.paseo, other);
  });
  let errors = captureErrors(() => {
    assert.throws(() => apply({ ...failed.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  });
  assert.equal(failed.calls.filter(call => call === 'bootout').length, 1, '복구 bootout 없음');
  assert.equal(failed.calls.filter(call => call === 'bootstrap').length, 1);
  assert.equal(failed.loaded.has(LABELS.paseo), true, '다른 경로 작업 유지');
  assert.ok(errors.some(line => line.includes('복구 오류') && line.includes('실행 중이거나 다른 경로')));
  assert.ok(errors.some(line => line.includes('이전 등록 복구 실패')));
  // 재실행과 --check는 새 plist만 남은 상황을 성공으로 보지 않고 다른 경로 작업을 건드리지 않는다.
  assert.equal(apply({ ...failed.options, laptop: false, only: 'paseo', noRestart: true, check: true }), 1);
  assert.equal(apply({ ...failed.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.equal(failed.calls.filter(call => call === 'bootout').length, 1);
  assert.equal(failed.loaded.has(LABELS.paseo), true);
  // 다른 경로 작업이 사라지면 같은 새 plist를 정상 경로에 올려 성공한다.
  failed.onBootstrap(null);
  failed.printOverride(LABELS.paseo, null);
  failed.loaded.delete(LABELS.paseo);
  assert.equal(apply({ ...failed.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(failed.loaded.has(LABELS.paseo), true);
  assert.equal(failed.calls.filter(call => call === 'bootout').length, 1);

  // 등록 성공 뒤 print 경로가 다른 경로·실행 작업이면 두 번째 bootout 없이 복구 실패로 남긴다.
  const mismatch = setup();
  mismatch.onBootstrap((count, label) => { if (label === LABELS.paseo) mismatch.printOverride(LABELS.paseo, other); });
  errors = captureErrors(() => {
    assert.throws(() => apply({ ...mismatch.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 확인 실패/);
  });
  assert.equal(mismatch.calls.filter(call => call === 'bootout').length, 1, '복구 bootout 없음');
  assert.equal(mismatch.calls.filter(call => call === 'bootstrap').length, 1);
  assert.equal(mismatch.loaded.has(LABELS.paseo), true, '다른 경로 작업 유지');
  assert.ok(errors.some(line => line.includes('복구 오류') && line.includes('실행 중이거나 다른 경로')));
  assert.ok(errors.some(line => line.includes('이전 등록 복구 실패')));
  // 재실행과 --check도 경로 불일치를 성공으로 보지 않고 다른 경로 작업을 유지한다.
  assert.equal(apply({ ...mismatch.options, laptop: false, only: 'paseo', noRestart: true, check: true }), 1);
  assert.equal(apply({ ...mismatch.options, laptop: false, only: 'paseo', noRestart: true }), 2);
  assert.equal(mismatch.calls.filter(call => call === 'bootout').length, 1);
  assert.equal(mismatch.loaded.has(LABELS.paseo), true);
  // 기대한 경로의 작업이 확인되면 성공한다.
  mismatch.onBootstrap(null);
  mismatch.printOverride(LABELS.paseo, null);
  assert.equal(apply({ ...mismatch.options, laptop: false, only: 'paseo', noRestart: true, check: true }), 1, '중단 표시가 남아 정상 판정 금지');
  assert.equal(apply({ ...mismatch.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(mismatch.calls.filter(call => call === 'bootout').length, 2, '검증 불가 표시가 남아 실제 재등록');
  assert.equal(mismatch.loaded.has(LABELS.paseo), true);

  // 정상 복구는 두 번째 bootout 없이 옛 등록을 되살린다.
  const normal = setup();
  normal.failBootstrap(1);
  errors = captureErrors(() => {
    assert.throws(() => apply({ ...normal.options, laptop: false, only: 'paseo', noRestart: true }), /launchctl bootstrap 실패/);
  });
  assert.equal(normal.calls.filter(call => call === 'bootout').length, 1);
  assert.equal(normal.calls.filter(call => call === 'bootstrap').length, 2);
  assert.equal(readFileSync(normal.agentPath(LABELS.paseo), 'utf8'), legacyPaseoPlist(normal.home));
  assert.equal(normal.loaded.has(LABELS.paseo), true);
  assert.ok(errors.some(line => line.includes('이전 등록 복구됨')));
});


test('중단 표시가 있어도 초기 print가 일시 오류면 마이그레이션을 보류하고 다음 실행에서 실제 교체한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.paseo);
  writeFileSync(path, legacyPaseoPlist(f.home));
  const marker = join(f.home, '.local/state/bootstrap/paseo-migration');
  mkdirSync(join(marker, '..'), { recursive: true });
  writeFileSync(marker, `${path}\n`);
  f.calls.length = 0;
  const originalRun = f.options.run;
  let firstPrint = true;
  const run = (cmd, args) => {
    if (args[0] === 'print' && firstPrint) {
      firstPrint = false;
      return { status: 1, stderr: 'temporary print failure' };
    }
    return originalRun(cmd, args);
  };
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true, run }), 2);
  assert.equal(readFileSync(path, 'utf8'), legacyPaseoPlist(f.home));
  assert.ok(!f.calls.includes('bootout'));
  assert.equal(existsSync(marker), true);
  assert.equal(apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).paseo));
  assert.equal(f.loaded.has(LABELS.paseo), true);
  assert.equal(existsSync(marker), false);
});
