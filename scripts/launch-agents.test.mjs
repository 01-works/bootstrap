import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync, statSync, rmSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AGENT_CHROME_URL, LABELS, RISK_REVIEW_INTERVAL, RISK_REVIEW_REPO, riskReviewConfig, RETIRED_LABELS, ROLE_DISABLED, UPDATE_INTERVAL, activeRoles, apply, definitions, harnessEnvPath, plist, retire } from './launch-agents.mjs';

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
  const run = (cmd, args) => {
    assert.equal(cmd, '/bin/launchctl');
    calls.push(args[0]);
    const label = args[1].split('/').pop();
    if (args[0] === 'print') return { status: loaded.has(label) ? 0 : 113, stdout: running.has(label) ? `${label} = {\n\tstate = running\n\tpid = 4242\n}\n` : '' };
    if (args[0] === 'bootstrap') { loaded.add(args[2].split('/').pop().replace(/\.plist$/, '')); return { status: 0 }; }
    if (args[0] === 'bootout') {
      if (bootoutFails === 'stuck') return { status: 0 };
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
  return { home, options, calls, loaded, running, agentPath, setRole, failBootout: on => { bootoutFails = on; } };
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

test('없앤 Paseo 자동 시작: 남은 등록을 내리고 plist를 지운다. check·dry-run은 무변경, 다시 실행하면 조회만 한다', t => {
  const f = fixture(t);
  const opts = { home: f.home, run: f.options.run, uid: 501 };
  assert.deepEqual(RETIRED_LABELS, ['local.bootstrap.paseo', 'local.bootstrap.paseo-upgrade']);
  assert.equal(retire(opts), 0, '없으면 할 일 없음');
  assert.equal(retire({ ...opts, check: true }), 0);
  assert.ok(f.calls.every(call => call === 'print'));
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  mkdirSync(join(f.home, 'Library/LaunchAgents'), { recursive: true });
  for (const label of RETIRED_LABELS) { writeFileSync(f.agentPath(label), 'legacy'); f.loaded.add(label); }
  f.calls.length = 0;
  assert.equal(retire({ ...opts, check: true }), 1);
  assert.equal(retire({ ...opts, dryRun: true }), 0);
  assert.ok(f.calls.every(call => call === 'print'), 'check·dry-run은 내리지 않음');
  for (const label of RETIRED_LABELS) assert.ok(existsSync(f.agentPath(label)) && f.loaded.has(label), label);
  assert.equal(retire(opts), 0);
  assert.equal(f.calls.filter(call => call === 'bootout').length, 2);
  for (const label of RETIRED_LABELS) {
    assert.equal(f.loaded.has(label), false, label);
    assert.equal(existsSync(f.agentPath(label)), false, `${label} plist`);
  }
  for (const name of ['agent-chrome', 'update']) assert.ok(f.loaded.has(LABELS[name]) && existsSync(f.agentPath(LABELS[name])), `${name}는 그대로`);
  f.calls.length = 0;
  assert.equal(retire(opts), 0);
  assert.equal(retire({ ...opts, check: true }), 0);
  assert.ok(f.calls.every(call => call === 'print'), '다시 실행하면 조회만');
  // plist만 남았거나 등록만 남은 경우도 각각 정리한다.
  writeFileSync(f.agentPath(RETIRED_LABELS[0]), 'legacy');
  f.loaded.add(RETIRED_LABELS[1]);
  f.calls.length = 0;
  assert.equal(retire(opts), 0);
  assert.equal(f.calls.filter(call => call === 'bootout').length, 1, '로드된 것만 내림');
  assert.equal(existsSync(f.agentPath(RETIRED_LABELS[0])), false);
  assert.equal(f.loaded.has(RETIRED_LABELS[1]), false);
});

test('없앤 Paseo 자동 시작: 실행 중이면 끝내지 않고 plist만 지우고, 끝난 뒤 다시 실행하면 내린다', t => {
  const f = fixture(t);
  const opts = { home: f.home, run: f.options.run, uid: 501 };
  const [label] = RETIRED_LABELS;
  mkdirSync(join(f.home, 'Library/LaunchAgents'), { recursive: true });
  writeFileSync(f.agentPath(label), 'legacy');
  f.loaded.add(label);
  f.running.add(label);
  assert.equal(retire({ ...opts, check: true }), 1, 'plist가 남아 있으면 남은 것으로 본다');
  f.calls.length = 0;
  assert.equal(retire(opts), 0);
  assert.ok(!f.calls.includes('bootout'), '실행 중인 작업을 내리지 않음');
  assert.ok(f.loaded.has(label));
  assert.equal(existsSync(f.agentPath(label)), false, '다음 로그인부터 시작하지 않게 plist를 지움');
  assert.equal(retire({ ...opts, check: true }), 0, '실행 중인 등록만 남으면 기다린다');
  f.running.delete(label);
  assert.equal(retire({ ...opts, check: true }), 1);
  assert.equal(retire(opts), 0);
  assert.equal(f.loaded.has(label), false, '끝난 뒤에는 내림');
});

test('없앤 Paseo 자동 시작: plist 자리의 링크는 건드리지 않고 대기로 알리며, 내리지 못하면 실패한다', t => {
  const f = fixture(t);
  const opts = { home: f.home, run: f.options.run, uid: 501 };
  const [label, other] = RETIRED_LABELS;
  mkdirSync(join(f.home, 'Library/LaunchAgents'), { recursive: true });
  const target = join(f.home, 'target.plist');
  writeFileSync(target, 'keep');
  symlinkSync(target, f.agentPath(label));
  assert.equal(retire(opts), 2);
  assert.equal(retire({ ...opts, check: true }), 1);
  assert.equal(readFileSync(target, 'utf8'), 'keep');
  assert.ok(lstatSync(f.agentPath(label)).isSymbolicLink());
  rmSync(f.agentPath(label));
  writeFileSync(f.agentPath(other), 'legacy');
  f.loaded.add(other);
  f.failBootout(true);
  assert.throws(() => retire(opts), /launchctl bootout 실패/);
  assert.ok(existsSync(f.agentPath(other)), '내리지 못하면 plist를 남겨 다음 실행에서 다시 시도한다');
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
