import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, statSync, rmSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AGENT_CHROME_URL, LABELS, RISK_REVIEW_INTERVAL, RISK_REVIEW_REPO, riskReviewConfig, PASEO_CHECK_INTERVAL, PASEO_UPGRADE_INTERVAL, ROLE_DISABLED, UPDATE_INTERVAL, activeRoles, apply, definitions, harnessEnvPath, paseoReloadPending, plist } from './launch-agents.mjs';

const LEGACY_PASEO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.bootstrap.paseo</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Applications/Paseo.app/Contents/Resources/bin/paseo</string>
    <string>daemon</string>
    <string>start</string>
  </array>
</dict>
</plist>
`;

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
  const run = (cmd, args) => {
    assert.equal(cmd, '/bin/launchctl');
    calls.push(args[0]);
    const label = args[1].split('/').pop();
    if (args[0] === 'print') return { status: loaded.has(label) ? 0 : 113, stdout: running.has(label) ? `${label} = {\n\tstate = running\n\tpid = 4242\n}\n` : '' };
    if (args[0] === 'bootstrap') {
      if (bootstrapFails > 0) { bootstrapFails -= 1; return { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' }; }
      loaded.add(args[2].split('/').pop().replace(/\.plist$/, '')); return { status: 0 };
    }
    if (args[0] === 'bootout') {
      if (bootoutFails === 'stuck') return { status: 0 };
      if (bootoutFails) return { status: 5, stderr: 'Boot-out failed: 5: Input/output error' };
      loaded.delete(label); running.delete(label); return { status: 0 };
    }
    throw new Error(`예상하지 못한 호출: ${args.join(' ')}`);
  };
  const options = { home, env: {}, run, uid: 501, chromeBinary, paseoBinary };
  const agentPath = label => join(home, 'Library/LaunchAgents', `${label}.plist`);
  // 기기 역할 켜기·끄기 (scripts/role.sh의 상태 파일).
  const roleFile = join(home, '.config/bootstrap/roles/verifier');
  const setRole = on => on ? (mkdirSync(join(roleFile, '..'), { recursive: true }), writeFileSync(roleFile, 'colima_memory=6\n'))
    : rmSync(roleFile, { force: true });
  return { home, options, calls, loaded, running, agentPath, setRole, failBootout: on => { bootoutFails = on; },
    failBootstrap: n => { bootstrapFails = typeof n === 'number' ? n : n ? 1 : 0; } };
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


// Paseo CLI 대역: 상태·에이전트 목록·정상 정지/시작·연결 확인을 흉내 낸다. 강제 종료 옵션이 오면 기록하고 실패한다.
function paseoServiceFixture(t) {
  const f = fixture(t);
  const state = {
    running: true, desktopManaged: false, agents: [], cleanup: [],
    helpOk: true, keepTerminals: true, statusFail: false, statusInvalid: false, lsFail: false,
    stopFail: false, startFail: 0, reachable: true, calls: [],
  };
  const statusJson = () => ({
    localDaemon: state.running ? 'running' : 'stopped',
    desktopManaged: state.desktopManaged,
    ...(state.running ? { connectedDaemon: state.reachable ? 'reachable' : 'unreachable' } : {}),
    terminalCleanupUnconfirmed: state.cleanup,
  });
  const option = (args, name) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };
  const paseoRun = (cmd, args) => {
    state.calls.push(args.join(' '));
    if (args.some(arg => arg === '--force' || arg === '--kill-timeout')) {
      state.calls.push('FORCE');
      return { status: 1, stderr: 'forced option not allowed' };
    }
    if (args[0] === 'daemon' && args[1] === 'stop' && args.includes('--help')) {
      return state.helpOk ? { status: 0, stdout: state.keepTerminals ? 'Options:\n  --keep-terminals  Leave terminals running\n' : 'Options:\n  --force  Permit forced cleanup\n' } : { status: 1 };
    }
    if (args[0] === 'daemon' && args[1] === 'status') {
      if (state.statusFail) return { status: 1, stderr: 'status failed' };
      if (state.statusInvalid) return { status: 0, stdout: '{"localDaemon":"running"' };
      return { status: 0, stdout: JSON.stringify(statusJson()) };
    }
    if (args[0] === 'ls') {
      if (state.lsFail || !state.running) return { status: 1, stderr: 'ls failed' };
      return { status: 0, stdout: JSON.stringify(state.agents) };
    }
    if (args[0] === 'daemon' && args[1] === 'stop') {
      if (!args.includes('--keep-terminals')) return { status: 2, stderr: 'keep-terminals required' };
      if (option(args, '--home') === undefined) return { status: 2, stderr: 'home required' };
      if (state.stopFail) return { status: 1, stderr: 'stop failed' };
      state.running = false;
      return { status: 0 };
    }
    if (args[0] === 'daemon' && args[1] === 'start') {
      if (state.startFail > 0) { state.startFail -= 1; return { status: 1, stderr: 'start failed' }; }
      if (option(args, '--home') === undefined) return { status: 2, stderr: 'home required' };
      state.running = true;
      return { status: 0 };
    }
    return { status: 1, stderr: `unexpected paseo call: ${args.join(' ')}` };
  };
  // 먼저 정상 등록을 만든 뒤 Paseo plist만 옛 내용으로 바꿔 재등록 대기 상황을 만든다.
  const prepare = () => {
    assert.equal(apply({ ...f.options, laptop: false }), 0);
    writeFileSync(f.agentPath(LABELS.paseo), LEGACY_PASEO_PLIST);
    f.calls.length = 0;
    state.calls.length = 0;
    return plist(definitions({ home: f.home, laptop: false, env: {} }).paseo);
  };
  const reload = (extra = {}) => apply({ ...f.options, laptop: false, only: 'paseo', noRestart: true,
    autoReloadPaseo: true, paseoRun, sleep: () => {}, ...extra });
  return { f, state, prepare, reload, paseoRun, oldPlist: LEGACY_PASEO_PLIST };
}

test('자동 갱신은 유휴한 설치 Paseo의 LaunchAgent 변경만 --keep-terminals로 정상 정지 후 갱신·재기동·연결 확인한다', t => {
  const p = paseoServiceFixture(t);
  const want = p.prepare();
  assert.equal(p.reload(), 0);
  assert.equal(readFileSync(p.f.agentPath(LABELS.paseo), 'utf8'), want, '새 plist 반영');
  assert.equal(p.state.running, true, '데몬 재기동');
  const calls = p.state.calls;
  assert.ok(calls.some(call => /^daemon stop --keep-terminals --home /.test(call)), calls.join('\n'));
  assert.ok(!calls.includes('FORCE'), '강제 종료 옵션을 쓰지 않음');
  assert.equal(calls.filter(call => /^daemon stop --keep-terminals/.test(call)).length, 1);
  const startIndex = calls.findIndex(call => /^daemon start --home /.test(call));
  assert.ok(startIndex > calls.findIndex(call => /^daemon stop --keep-terminals/.test(call)), '정상 정지 뒤 재기동');
  const launch = p.f.calls;
  const bootout = launch.indexOf('bootout');
  const bootstrap = launch.indexOf('bootstrap');
  assert.ok(bootout >= 0 && bootstrap > bootout, '등록 갱신 순서');
  assert.ok(launch.filter(call => call === 'bootstrap').length === 1);
});

test('자동 갱신 Paseo 재등록: 사용 중이거나 안전 판별이 안 되면 중단하지 않고 다음 주기로 남긴다', t => {
  const cases = [
    ['실행 중 에이전트', s => { s.agents = [{ status: 'running' }]; }],
    ['상태 조회 실패', s => { s.statusFail = true; }],
    ['상태 JSON 오류', s => { s.statusInvalid = true; }],
    ['Desktop 관리', s => { s.desktopManaged = true; }],
    ['Desktop 관리 불명', s => { delete s.desktopManaged; }],
    ['터미널 정리 미확인', s => { s.cleanup = ['t1']; }],
    ['에이전트 목록 실패', s => { s.lsFail = true; }],
    ['keep-terminals 미지원', s => { s.keepTerminals = false; }],
    ['help 실패', s => { s.helpOk = false; }],
  ];
  for (const [name, setup] of cases) {
    const p = paseoServiceFixture(t);
    p.prepare();
    setup(p.state);
    assert.equal(p.reload(), 2, name);
    assert.equal(readFileSync(p.f.agentPath(LABELS.paseo), 'utf8'), p.oldPlist, `${name}: plist 유지`);
    assert.ok(p.f.calls.every(call => call === 'print'), `${name}: launchctl 변경 없음`);
    assert.ok(!p.state.calls.some(call => /^(daemon stop --keep-terminals|daemon start)\b/.test(call) || call === 'FORCE'), `${name}: 서비스 중단 없음`);
  }
  // bootstrap Paseo 등록 형식이 아닌 수동 파일은 자동으로 덮어쓰지 않는다.
  const custom = paseoServiceFixture(t);
  custom.prepare();
  writeFileSync(custom.f.agentPath(LABELS.paseo), 'custom paseo service\n');
  assert.equal(custom.reload(), 2);
  assert.equal(readFileSync(custom.f.agentPath(LABELS.paseo), 'utf8'), 'custom paseo service\n');
  assert.ok(custom.f.calls.every(call => call === 'print'));
  assert.equal(custom.state.calls.length, 0);

  // dry-run과 Paseo 에이전트 안에서도 아무것도 바꾸지 않는다.
  const dry = paseoServiceFixture(t);
  dry.prepare();
  assert.equal(dry.reload({ dryRun: true }), 2);
  assert.equal(readFileSync(dry.f.agentPath(LABELS.paseo), 'utf8'), dry.oldPlist);
  assert.ok(!dry.state.calls.some(call => /^(daemon stop --keep-terminals|daemon start)\b/.test(call)));
  assert.ok(dry.f.calls.every(call => call === 'print'));
  const inside = paseoServiceFixture(t);
  inside.prepare();
  assert.equal(inside.reload({ env: { PASEO_AGENT_ID: 'agent-1' } }), 2);
  assert.equal(readFileSync(inside.f.agentPath(LABELS.paseo), 'utf8'), inside.oldPlist);
  assert.equal(inside.state.calls.length, 0, 'Paseo 에이전트 안에서는 Paseo CLI도 호출하지 않음');
});

test('자동 갱신 Paseo 재등록: 정지·재기동·검증 실패는 이전 서비스로 복구하고 대기를 유지한다', t => {
  // 시작 실패
  {
    const p = paseoServiceFixture(t);
    p.prepare();
    p.state.startFail = 1;
    assert.equal(p.reload(), 2);
    assert.equal(readFileSync(p.f.agentPath(LABELS.paseo), 'utf8'), p.oldPlist, '옛 plist 복구');
    assert.equal(p.state.running, true, '옛 서비스 데몬 재기동');
    assert.ok(p.f.calls.filter(call => call === 'bootstrap').length >= 2, '옛 등록 다시 올림');
    assert.ok(p.state.calls.some(call => /^daemon stop --keep-terminals/.test(call)));
    assert.ok(!p.state.calls.includes('FORCE'));
  }
  // 새 등록 올리기 실패
  {
    const p = paseoServiceFixture(t);
    p.prepare();
    p.f.failBootstrap(1);
    assert.equal(p.reload(), 2);
    assert.equal(readFileSync(p.f.agentPath(LABELS.paseo), 'utf8'), p.oldPlist, '새 등록 실패 뒤 옛 plist 복구');
    assert.equal(p.state.running, true, '옛 서비스 데몬 재기동');
    assert.ok(p.f.loaded.has(LABELS.paseo));
    assert.equal(p.f.calls.filter(call => call === 'bootstrap').length, 2, '새 등록 실패 뒤 옛 등록 다시 올림');
  }
  // 연결 확인 실패
  {
    const p = paseoServiceFixture(t);
    p.prepare();
    p.state.reachable = false;
    assert.equal(p.reload(), 2);
    assert.equal(readFileSync(p.f.agentPath(LABELS.paseo), 'utf8'), p.oldPlist);
    assert.equal(p.state.running, true, '새 데몬을 정상 정지하고 옛 데몬 재기동');
    assert.ok(p.state.calls.filter(call => /^daemon stop --keep-terminals/.test(call)).length >= 2, '새 데몬도 강제 종료하지 않음');
    assert.ok(!p.state.calls.includes('FORCE'));
  }
  // 등록 내리기 실패: 옛 등록은 그대로 두고 데몬만 복구
  {
    const p = paseoServiceFixture(t);
    p.prepare();
    p.f.failBootout(true);
    assert.equal(p.reload(), 2);
    assert.equal(readFileSync(p.f.agentPath(LABELS.paseo), 'utf8'), p.oldPlist);
    assert.equal(p.state.running, true);
    assert.ok(p.f.loaded.has(LABELS.paseo));
  }
  // 정상 정지 실패: 등록을 건드리지 않는다.
  {
    const p = paseoServiceFixture(t);
    p.prepare();
    p.state.stopFail = true;
    assert.equal(p.reload(), 2);
    assert.equal(readFileSync(p.f.agentPath(LABELS.paseo), 'utf8'), p.oldPlist);
    assert.equal(p.state.running, true);
    assert.ok(p.f.calls.every(call => call === 'print'));
  }
});

test('자동 갱신 Paseo 재등록: 멈춘 데몬은 정지 단계를 건너뛰고, 대기 뒤 재시도·반복은 조회만 한다', t => {
  const p = paseoServiceFixture(t);
  const want = p.prepare();
  p.state.running = false;
  assert.equal(p.reload(), 0);
  assert.equal(readFileSync(p.f.agentPath(LABELS.paseo), 'utf8'), want);
  assert.ok(!p.state.calls.some(call => /^daemon stop --keep-terminals/.test(call)), '이미 멈춘 데몬은 정지하지 않음');
  assert.equal(p.state.running, true);
  // 반복 실행은 등록이 이미 같으므로 launchctl 조회만 한다.
  p.f.calls.length = 0;
  p.state.calls.length = 0;
  assert.equal(p.reload(), 0);
  assert.ok(p.f.calls.every(call => call === 'print'));
  assert.equal(p.state.calls.length, 0);

  // 사용 중 대기(2) 뒤 한가해지면 같은 실행에서 성공하고, 성공 전에는 대기가 남는다.
  const retry = paseoServiceFixture(t);
  const retryWant = retry.prepare();
  retry.state.agents = [{ status: 'running' }];
  assert.equal(retry.reload(), 2);
  assert.equal(readFileSync(retry.f.agentPath(LABELS.paseo), 'utf8'), retry.oldPlist);
  retry.state.agents = [{ status: 'idle' }, { status: 'closed' }];
  assert.equal(retry.reload(), 0);
  assert.equal(readFileSync(retry.f.agentPath(LABELS.paseo), 'utf8'), retryWant);
  assert.equal(retry.state.running, true);
});

test('자동 갱신 Paseo 재등록: Paseo 없음·역할로 꺼진 기기는 자동 재등록 대상이 아니다', t => {
  const missing = fixture(t);
  assert.equal(apply({ ...missing.options, laptop: false }), 0);
  missing.calls.length = 0;
  const missingPaseo = { ...missing.options, paseoBinary: join(missing.home, 'missing') };
  assert.equal(apply({ ...missingPaseo, laptop: false, only: 'paseo', noRestart: true, autoReloadPaseo: true, paseoRun: () => { throw new Error('Paseo CLI 호출 금지'); } }), 0);
  assert.ok(!existsSync(missing.agentPath(LABELS.paseo)), '기존처럼 남은 등록을 내림');
  assert.ok(missing.calls.includes('bootout'));

  const disabled = paseoServiceFixture(t);
  disabled.prepare();
  disabled.f.setRole(true);
  disabled.f.running.add(LABELS.paseo);
  assert.equal(disabled.reload(), 2, '역할이 끈 등록은 기존 제거 경로(실행 중 대기)');
  assert.ok(!existsSync(disabled.f.agentPath(LABELS.paseo)), '기존 제거 경로는 실행 중 plist만 지워 대기');
  assert.equal(disabled.state.calls.length, 0, '자동 재등록을 시도하지 않음');
});


test('paseoReloadPending은 설치·활성 상태의 안전한 Paseo plist 변경만 재확인 대상으로 본다', t => {
  const p = paseoServiceFixture(t);
  p.prepare();
  const options = { ...p.f.options, laptop: false };
  assert.equal(paseoReloadPending(options), true);
  // plist가 원하는 내용과 같으면 대상이 아니다.
  writeFileSync(p.f.agentPath(LABELS.paseo), plist(definitions({ home: p.f.home, laptop: false, env: {} }).paseo));
  assert.equal(paseoReloadPending(options), false);
  // 수동 파일·링크는 대상이 아니다.
  writeFileSync(p.f.agentPath(LABELS.paseo), 'custom\n');
  assert.equal(paseoReloadPending(options), false);
  rmSync(p.f.agentPath(LABELS.paseo));
  writeFileSync(join(p.f.home, 'real-paseo.plist'), LEGACY_PASEO_PLIST);
  symlinkSync(join(p.f.home, 'real-paseo.plist'), p.f.agentPath(LABELS.paseo));
  assert.equal(paseoReloadPending(options), false, '심볼릭 링크는 건드리지 않음');
  rmSync(p.f.agentPath(LABELS.paseo));
  writeFileSync(p.f.agentPath(LABELS.paseo), LEGACY_PASEO_PLIST);
  // 미설치·역할로 끈 기기는 대상이 아니다.
  assert.equal(paseoReloadPending({ ...options, paseoBinary: join(p.f.home, 'missing') }), false);
  p.f.setRole(true);
  assert.equal(paseoReloadPending(options), false);
});
