import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync, statSync, rmSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AGENT_CHROME_URL, LABELS, RISK_REVIEW_INTERVAL, RISK_REVIEW_REPO, riskReviewConfig, ROLE_DISABLED, UPDATE_INTERVAL, activeRoles, apply, definitions, harnessEnvPath, plist } from './launch-agents.mjs';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'bootstrap-launch-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const chromeBinary = join(home, 'Google Chrome Beta');
  writeFileSync(chromeBinary, '');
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
  const options = { home, env: {}, run, uid: 501, chromeBinary };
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
  const laptop = definitions({ home: '/h', laptop: true });
  assert.match(plist(laptop['agent-chrome']), /<key>RunAtLoad<\/key><false\/>/);
  assert.doesNotMatch(plist(laptop['agent-chrome']), /KeepAlive/);
  assert.deepEqual(Object.keys(desktop), ['agent-chrome', 'update', 'risk-review']);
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

test('내용이 바뀐 등록만 내렸다 올린다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: true }), 0);
  assert.deepEqual(f.calls.filter(call => call !== 'print'), ['bootout', 'bootstrap']);
  assert.match(readFileSync(f.agentPath(LABELS['agent-chrome']), 'utf8'), /<key>RunAtLoad<\/key><false\/>/);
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
  writeFileSync(f.agentPath(LABELS['agent-chrome']), 'old');
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome', noRestart: true }), 2);
  assert.ok(f.calls.every(call => call === 'print'), '내리지 않음');
  assert.equal(readFileSync(f.agentPath(LABELS['agent-chrome']), 'utf8'), 'old');
  f.loaded.delete(LABELS.update);
  assert.equal(apply({ ...f.options, laptop: false, only: 'update', noRestart: true }), 0, '등록이 없으면 올림');
  assert.ok(f.loaded.has(LABELS.update));
  assert.equal(apply({ ...f.options, laptop: false, noRestart: true, chromeBinary: join(f.home, 'missing') }), 1, '실패가 대기보다 우선');
  const xdg = plist(definitions({ home: '/h', laptop: false, env: { XDG_STATE_HOME: '/s' } }).update);
  assert.match(xdg, /<key>XDG_STATE_HOME<\/key><string>\/s<\/string>/, '셸의 상태 위치를 launchd에도 줌');
  const config = plist(definitions({ home: '/h', laptop: false, env: { XDG_CONFIG_HOME: '/c' } }).update);
  assert.match(config, /<key>XDG_CONFIG_HOME<\/key><string>\/c<\/string>/, '역할·dock-autohide 등 설정 위치도 셸과 같게 줌');
  assert.doesNotMatch(plist(definitions({ home: '/h', laptop: false }).update), /EnvironmentVariables/, '기본 위치면 환경 변수를 넣지 않아 기존 등록이 바뀌지 않음');
});

test('verifier 역할: 에이전트 Chrome 정의는 null이고 자동 갱신은 그대로다', t => {
  const roles = ['verifier'];
  assert.deepEqual(ROLE_DISABLED.verifier, ['agent-chrome']);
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
  assert.ok(f.loaded.has(LABELS['agent-chrome']), 'dry-run은 내리지 않음');
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(f.calls.filter(call => call === 'bootout').length, 1);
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
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome', check: true, roles: ['verifier'] }), 1, '켠 뒤로 보면 남아 있음');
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

test('등록 복구는 설치 뒤 외부 편집을 덮어쓰지 않는다', t => {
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

test('교체 검증이 일시 실패해도 새로 실행된 작업을 복구 bootout으로 끄지 않는다', t => {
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

test('복구는 같은 레이블의 다른 경로 등록을 내리지 않는다', t => {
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

test('원하는 plist가 다른 경로의 같은 레이블 작업과 충돌하면 실패 반복 대신 수동 대기로 남긴다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.update);
  f.printOverride(LABELS.update, `gui/501/${LABELS.update} = {\n\tpath = /tmp/other-update.plist\n\tstate = not running\n}\n`);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'update', noRestart: true }), 2);
  assert.equal(apply({ ...f.options, laptop: false, only: 'update', check: true }), 1, '--check 거짓 성공 금지');
  assert.equal(apply({ ...f.options, laptop: false, only: 'update' }), 2, '수동도 다른 작업을 건드리지 않고 대기');
  assert.ok(!f.calls.includes('bootout'));
  assert.equal(f.loaded.has(LABELS.update), true);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} }).update));
});

test('내용이 다른 plist라도 같은 레이블을 다른 경로에서 로드한 작업은 내리지 않고, plist 자리의 링크는 따라가 덮어쓰지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.update);
  const other = `gui/501/${LABELS.update} = {\n\tpath = /tmp/other-update.plist\n\tstate = running\n\tpid = 7\n}\n`;
  writeFileSync(path, 'old update plist\n');
  f.printOverride(LABELS.update, other);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'update' }), 2, '수동도 다른 경로 작업은 대기');
  assert.ok(!f.calls.includes('bootout'));
  assert.equal(f.loaded.has(LABELS.update), true);
  assert.equal(readFileSync(path, 'utf8'), 'old update plist\n', 'plist도 그대로');
  f.printOverride(LABELS.update, null);

  // plist 자리가 링크면 대상 파일을 바꾸지 않고, 등록도 건드리지 않는다.
  const target = join(f.home, 'my-own.plist');
  writeFileSync(target, 'my own job\n');
  rmSync(path);
  symlinkSync(target, path);
  f.calls.length = 0;
  for (const [options, expected] of [[{ check: true }, 1], [{ noRestart: true }, 2], [{}, 2]]) {
    assert.equal(apply({ ...f.options, laptop: false, only: 'update', ...options }), expected, JSON.stringify(options));
  }
  assert.ok(f.calls.every(call => call === 'print'), '내리거나 올리지 않음');
  assert.equal(readFileSync(target, 'utf8'), 'my own job\n');
  assert.ok(lstatSync(path).isSymbolicLink());
});

test('plist 권한: 쓰기 권한이 없는 plist는 바꾸지 않고 등록하지 않으며, 바꿔 넣는 plist와 복구본은 기존 권한을 유지한다', t => {
  const f = fixture(t);
  const label = LABELS['agent-chrome'], path = f.agentPath(label);
  const mode = () => statSync(path).mode & 0o777;
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, 'my own chrome plist\n', { mode: 0o444 });
  chmodSync(path, 0o444);
  for (const noRestart of [true, false]) {
    assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome', noRestart }), 2, `noRestart=${noRestart}`);
  }
  assert.ok(f.calls.every(call => call === 'print'), '내리거나 올리지 않음');
  assert.equal(f.loaded.has(label), false);
  assert.equal(readFileSync(path, 'utf8'), 'my own chrome plist\n');
  assert.equal(mode(), 0o444);

  chmodSync(path, 0o600);
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome' }), 0);
  assert.equal(readFileSync(path, 'utf8'), plist(definitions({ home: f.home, laptop: false, env: {} })['agent-chrome']));
  assert.equal(mode(), 0o600, '권한을 넓히지 않는다');

  // 교체 뒤 등록이 실패하면 이전 내용과 권한으로 되살린다.
  writeFileSync(path, 'old chrome plist\n');
  f.failBootstrap(1);
  const original = console.error;
  console.error = () => {};
  try { assert.throws(() => apply({ ...f.options, laptop: false, only: 'agent-chrome' }), /launchctl bootstrap 실패/); } finally { console.error = original; }
  assert.equal(readFileSync(path, 'utf8'), 'old chrome plist\n');
  assert.equal(mode(), 0o600);
  assert.equal(f.loaded.has(label), true, '이전 등록 복구');
});

test('역할이 끈 등록도 다른 경로에서 로드된 작업이면 내리지 않고 plist를 지우지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  f.setRole(true);
  const label = LABELS['agent-chrome'], path = f.agentPath(label);
  f.printOverride(label, `gui/501/${label} = {\n\tpath = /tmp/other-chrome.plist\n\tstate = not running\n}\n`);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome', check: true }), 1);
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome' }), 2);
  assert.ok(!f.calls.includes('bootout'));
  assert.equal(f.loaded.has(label), true);
  assert.equal(existsSync(path), true);
  f.printOverride(label, null);
  assert.equal(apply({ ...f.options, laptop: false, only: 'agent-chrome' }), 0, '이 기기 경로의 등록이면 기존처럼 내린다');
  assert.equal(f.loaded.has(label), false);
  assert.equal(existsSync(path), false);
});

test('plist가 없고 로드 작업만 있으면 자동 갱신은 보류하고, 다른 경로의 작업이면 수동도 보류한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const path = f.agentPath(LABELS.update);
  rmSync(path);
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, only: 'update', noRestart: true }), 2);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(existsSync(path), false, '파일을 만들지 않음');
  f.printOverride(LABELS.update, `gui/501/${LABELS.update} = {\n\tpath = /tmp/other-update.plist\n\tstate = not running\n}\n`);
  assert.equal(apply({ ...f.options, laptop: false, only: 'update' }), 2);
  assert.ok(!f.calls.includes('bootout'));
  assert.equal(existsSync(path), false);
  assert.equal(f.loaded.has(LABELS.update), true, '로드된 작업 유지');
});

test('없던 plist 자리에 그사이 다른 파일이나 링크가 생기면 덮어쓰지 않고 보류한다', t => {
  for (const kind of ['file', 'link']) {
    const f = fixture(t);
    const path = f.agentPath(LABELS.update);
    const victim = join(f.home, 'victim.txt');
    writeFileSync(victim, 'keep\n');
    const originalRun = f.options.run;
    let created = false;
    const run = (cmd, args) => {
      const result = originalRun(cmd, args);
      if (!created && args[0] === 'print' && args[1].endsWith(LABELS.update)) {
        created = true;
        mkdirSync(join(path, '..'), { recursive: true });
        if (kind === 'file') writeFileSync(path, 'concurrent user file\n'); else symlinkSync(victim, path);
      }
      return result;
    };
    assert.equal(apply({ ...f.options, laptop: false, only: 'update', run }), 2, kind);
    assert.equal(readFileSync(victim, 'utf8'), 'keep\n', '링크 대상 보존');
    if (kind === 'file') assert.equal(readFileSync(path, 'utf8'), 'concurrent user file\n', '기존 파일 보존');
    else assert.ok(lstatSync(path).isSymbolicLink());
    assert.ok(!f.calls.includes('bootstrap'), '보류된 파일을 등록하지 않음');
  }
});

test('교체 실패 뒤 복구: 정상이면 이전 등록을 되살리고, 다른 경로·실행 중인 작업이나 확인 불가면 두 번째 bootout 없이 실패로 남긴다', t => {
  const other = running => `gui/501/${LABELS['agent-chrome']} = {\n\tpath = /tmp/other-chrome.plist\n\tstate = ${running ? 'running\n\tpid = 4242' : 'not running'}\n}\n`;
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
    writeFileSync(f.agentPath(LABELS['agent-chrome']), 'old chrome plist\n');
    f.calls.length = 0;
    return f;
  };
  const bootouts = f => f.calls.filter(call => call === 'bootout').length;

  // 새 등록이 실패하면 이전 plist와 등록을 되살린다.
  const normal = setup();
  normal.failBootstrap(1);
  let errors = captureErrors(() => {
    assert.throws(() => apply({ ...normal.options, laptop: false, only: 'agent-chrome' }), /launchctl bootstrap 실패/);
  });
  assert.equal(bootouts(normal), 1);
  assert.equal(normal.calls.filter(call => call === 'bootstrap').length, 2);
  assert.equal(readFileSync(normal.agentPath(LABELS['agent-chrome']), 'utf8'), 'old chrome plist\n');
  assert.equal(normal.loaded.has(LABELS['agent-chrome']), true);
  assert.ok(errors.some(line => line.includes('이전 등록 복구됨')));

  // 새 등록이 실패한 사이 같은 레이블의 다른 경로 작업이 실행 중이면 내리지 않는다.
  const failed = setup();
  failed.failBootstrap(1);
  failed.onBootstrap((count, label) => {
    if (label !== LABELS['agent-chrome']) return;
    failed.loaded.add(LABELS['agent-chrome']);
    failed.printOverride(LABELS['agent-chrome'], other(true));
  });
  errors = captureErrors(() => {
    assert.throws(() => apply({ ...failed.options, laptop: false, only: 'agent-chrome' }), /launchctl bootstrap 실패/);
  });
  assert.equal(bootouts(failed), 1, '복구 bootout 없음');
  assert.equal(failed.loaded.has(LABELS['agent-chrome']), true, '다른 경로 작업 유지');
  assert.ok(errors.some(line => line.includes('복구 오류') && line.includes('실행 중이거나 다른 경로')));
  assert.ok(errors.some(line => line.includes('이전 등록 복구 실패')));
  assert.equal(apply({ ...failed.options, laptop: false, only: 'agent-chrome', check: true }), 1, '새 plist만 남은 상태를 성공으로 보지 않음');
  assert.equal(apply({ ...failed.options, laptop: false, only: 'agent-chrome' }), 2, '재실행도 다른 경로 작업을 건드리지 않고 대기');
  assert.equal(bootouts(failed), 1);
  failed.onBootstrap(null);
  failed.printOverride(LABELS['agent-chrome'], null);
  failed.loaded.delete(LABELS['agent-chrome']);
  assert.equal(apply({ ...failed.options, laptop: false, only: 'agent-chrome' }), 0, '다른 작업이 사라지면 정상 경로에 올린다');
  assert.equal(bootouts(failed), 1);

  // 등록 직후 print가 다른 경로를 가리키면 성공으로 보지 않고, 그 작업도 내리지 않는다.
  const mismatch = setup();
  mismatch.onBootstrap((count, label) => { if (label === LABELS['agent-chrome']) mismatch.printOverride(LABELS['agent-chrome'], other(false)); });
  errors = captureErrors(() => {
    assert.throws(() => apply({ ...mismatch.options, laptop: false, only: 'agent-chrome' }), /launchctl bootstrap 확인 실패/);
  });
  assert.equal(bootouts(mismatch), 1, '복구 bootout 없음');
  assert.equal(mismatch.loaded.has(LABELS['agent-chrome']), true);
  assert.ok(errors.some(line => line.includes('이전 등록 복구 실패')), '잘못된 경로를 복구 성공으로 보지 않음');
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
