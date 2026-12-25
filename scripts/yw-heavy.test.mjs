import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, lstatSync, readdirSync, symlinkSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

// 구현 전 실패 확인: YW_HEAVY_SCRIPT=<반려된 구현> node --test --test-name-pattern 'D[1-4]-legacy' scripts/yw-heavy.test.mjs
const script = process.env.YW_HEAVY_SCRIPT || fileURLToPath(new URL('./yw-heavy.sh', import.meta.url));
const legacyFixture = fileURLToPath(new URL('./fixtures/cc-yw-heavy-legacy.sh', import.meta.url));
const quote = s => "'" + String(s).replaceAll("'", "'\\''") + "'";
const pause = ms => new Promise(r => setTimeout(r, ms));
// 작업자가 확인과 읽기 사이에 지울 수 있어 없으면 빈 값으로 본다.
const read = p => { try { return readFileSync(p, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };
const dead = '2147483647';
// 실제 대기열은 다른 세션이 계속 바꿀 수 있다. 테스트 worker가 없고 설치본·호환 링크가 그대로인지 확인한다.
const strictLivePaths = ['/tmp/cc-yw-heavy.sh',
  join(process.env.HOME, '.local/bin/yw-heavy')];
function snapshot(paths) {
  return paths.map(p => { try { const s = lstatSync(p); return [p, s.ino, s.mtimeMs]; } catch { return [p, null]; } });
}
function assertLiveUntouched(before) {
  assert.deepEqual(snapshot(strictLivePaths), before, '실제 heavy 경로의 inode/mtime은 바꾸지 않는다');
}
// 실제 대기열·owner는 다른 세션이 쓰므로 읽지 않는다. 대신 모든 상태 경로가 임시 디렉터리를 가리키는지 확인한다.
const statePaths = ['YW_HEAVY_QUEUE', 'YW_HEAVY_EXEC_LOCK', 'YW_HEAVY_EDIT_LOCK', 'YW_HEAVY_FLOCK', 'YW_HEAVY_LOG', 'YW_HEAVY_NO_RECLAIM', 'YW_HEAVY_EVENTS', 'XDG_STATE_HOME'];
function assertIsolated(env, dir) {
  for (const k of statePaths) assert.ok(env[k]?.startsWith(dir + '/'), `${k}는 임시 경로다: ${env[k]}`);
}
// 디렉터리 아래 모든 항목의 inode·mtime·크기 (status 읽기 전용 확인용).
function tree(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name), s = lstatSync(p);
    out.push([p, s.ino, s.mtimeMs, s.size]);
    if (s.isDirectory()) out.push(...tree(p));
  }
  return out;
}
// ps와 같은 형식의 시작 시각 (Mon_Oct_19_05:08:49_2026).
const procStart = pid => spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8' })
  .stdout.trim().split(/\s+/).join('_');

// 조건 충족 즉시 끝나는 대기의 기본 상한은 성능 판정이 아닌 정체 감지용이다.
// 실제 즉시 응답·빠른 인계 검사는 호출부의 짧은 상한을 명시적으로 유지한다.
function fixture(t, { waitTimeout = 60000 } = {}) {
  const before = snapshot(strictLivePaths);
  const dir = mkdtempSync(join(tmpdir(), 'yw-heavy-test-'));
  const q = join(dir, 'q'), x = join(dir, 'x'), e = join(dir, 'e');
  const hook = join(dir, 'bash-env');
  // Deterministic EPERM even when this suite is run outside the agent sandbox.
  const baseHook = `kill() { if [ "$1" = -0 ] && [ "$2" = 1 ]; then echo 'kill: (1) - Operation not permitted' >&2; return 1; fi; builtin kill "$@"; }\nsleep() { case "$1" in 30|2) /bin/sleep .05;; *) /bin/sleep "$@";; esac; }\n`;
  writeFileSync(hook, baseHook);
  // 기본 대역에 셸 함수를 더한 BASH_ENV (특정 구간에서 자기 자신을 kill -9하는 shim 등).
  let hooks = 0;
  const hookWith = extra => { const path = join(dir, `bash-env-${++hooks}`); writeFileSync(path, baseHook + extra + '\n'); return path; };
  const env = { ...process.env, HOME: join(dir, 'home'), XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state'), YW_HEAVY_VERIFIER_OVERRIDE_REASON: '', BASH_ENV: hook, YW_HEAVY_QUEUE: q, YW_HEAVY_EXEC_LOCK: x, YW_HEAVY_EDIT_LOCK: e,
    YW_HEAVY_FLOCK: join(dir, 'flock'), YW_HEAVY_LOG: join(dir, 'log'), YW_HEAVY_NO_RECLAIM: join(dir, 'no-reclaim'), YW_HEAVY_EVENTS: join(dir, 'events'), YW_HEAVY_FAST_POLL: '.05', YW_HEAVY_POLL: '.05', YW_HEAVY_GENERATION: '', YW_HEAVY_TOKEN: '',
    // 순환 순서 검사가 초 단위 보유 시간에 흔들리지 않게 사용 시간 비교를 끈다. 사용 시간 순서는 따로 검사한다.
    YW_HEAVY_FAIR_WINDOW: '0' };
  mkdirSync(env.HOME);
  const children = [];
  const track = p => {
    p.out = ''; p.err = ''; p.stdout?.on('data', b => p.out += b); p.stderr?.on('data', b => p.err += b);
    p.done = new Promise(resolve => p.on('close', (code, signal) => { p.result = { code, signal }; resolve(p.result); }));
    children.push(p); return p;
  };
  // 자식마다 프로세스 그룹을 따로 두고 정리할 때 그룹째 끝낸다. 남은 손자가 출력 파이프를 붙잡아 정리가 멈추지 않게 한다.
  const start = (args, options = {}) => track(spawn('/bin/bash', args, { env, stdio: ['pipe', 'pipe', 'pipe'], detached: true, ...options }));
  const cli = (...args) => start([script, ...args]);
  const cliEnv = (extra, ...args) => start([script, ...args], { env: { ...env, ...extra } });
  // 살아 있는 프로세스 (holder·대기자 대역). 테스트가 끝나면 정리한다.
  const live = () => track(spawn('/bin/sleep', ['30'], { stdio: 'ignore', detached: true }));
  const sync = (...args) => spawnSync('/bin/bash', [script, ...args], { env, encoding: 'utf8' });
  const wait = async (fn, message = 'condition', timeout = waitTimeout) => {
    const end = Date.now() + timeout;
    while (!fn()) { if (Date.now() >= end) assert.fail(`timeout: ${message}`); await pause(20); }
  };
  const finish = async (p, timeout) => { await wait(() => p.result, `exit: ${p.out} ${p.err}`, timeout); return p.result.code; };
  assertIsolated(env, dir);
  t.after(async () => {
    assertIsolated(env, dir);
    for (const p of children) { try { process.kill(-p.pid, 'SIGKILL'); } catch {} }
    await Promise.all(children.map(p => p.done));
    rmSync(dir, { recursive: true, force: true });
    assertLiveUntouched(before);
  });
  const owner = data => { mkdirSync(x, { recursive: true }); writeFileSync(join(x, 'owner.txt'), JSON.stringify(data) + '\n'); };
  const ownerText = () => read(join(x, 'owner.txt'));
  const line = (id, pid = dead, start = '-', sup = 's') => `${id} worker=w supervisor=${sup} v=2 pid=${pid} start=${start}\n`;
  // 구버전 원문에서 경로만 임시 디렉터리로 바꾼다. sleep은 BASH_ENV가 줄인다.
  const legacy = () => {
    const path = join(dir, 'legacy.sh');
    writeFileSync(path, readFileSync(legacyFixture, 'utf8')
      .replace('Q=/tmp/yw-heavy-queue\n', `Q=${quote(q)}\n`)
      .replace('EL=/tmp/yw-heavy-queue.edit.lock\n', `EL=${quote(e)}\n`)
      .replace('XL=/tmp/yw-heavy-check.lock\n', `XL=${quote(x)}\n`)
      .replaceAll('mktemp /tmp/yw-heavy-queue.tmp.XXXXXX', `mktemp ${quote(q)}.tmp.XXXXXX`), { mode: 0o755 });
    assert.doesNotMatch(readFileSync(path, 'utf8'), /\/tmp\/yw-heavy/, '구버전 사본은 실제 /tmp 경로를 쓰지 않는다');
    return path;
  };
  return { dir, q, x, e, env, start, cli, cliEnv, live, sync, wait, waitTimeout, finish, owner, ownerText, line, legacy, hookWith, log: () => read(env.YW_HEAVY_LOG) };
}

test('run: 대상 worktree의 pre-push가 자체 잠금을 쓰는 push·hook 실행을 거절', async t => {
  const f = fixture(t);
  const locking = join(f.dir, 'locking worktree');
  const plain = join(f.dir, 'plain');
  for (const [dir, marker] of [[locking, '# scripts/heavy-machine-lock.mjs'], [plain, '']]) {
    const init = spawnSync('git', ['init', '-q', dir], { env: f.env, encoding: 'utf8' });
    assert.equal(init.status, 0, init.stderr);
    mkdirSync(join(dir, '.husky'));
    writeFileSync(join(dir, '.husky/pre-push'), `#!/bin/sh\n${marker}\necho 'wrapped command ran'\nexit 17\n`, { mode: 0o755 });
  }
  const git = join(f.dir, 'git');
  writeFileSync(git, `#!/bin/bash
if [ "\${*: -2}" = 'rev-parse --show-toplevel' ]; then
  PATH=${quote(f.env.PATH)} exec git "$@"
fi
echo 'wrapped command ran'
exit 17
`, { mode: 0o755 });
  f.env.PATH = `${f.dir}:${f.env.PATH}`;
  const run = (cwd, args) => f.start([script, 'run', 'PUSH', 'w', 'S', '--', ...args], { cwd });
  const hookCommand = `printf '%s\\n' 'ref line' | sh .husky/pre-push origin example.invalid`;

  const before = tree(f.dir);
  for (const [cwd, args] of [
    [locking, ['git', 'push']],
    [plain, ['git', '-C', '../locking worktree', 'push']],
    [locking, [git, '-c', 'color.ui=false', 'push']],
    [locking, ['sh', '.husky/pre-push', 'origin', 'example.invalid']],
    [locking, ['sh', '-c', hookCommand]],
    [locking, ['/bin/bash', '-lc', hookCommand]],
    [locking, ['bash', '-euo', 'pipefail', '-c', hookCommand]],
    [plain, [join(locking, '.husky/pre-push')]],
  ]) {
    const p = run(cwd, args);
    assert.equal(await f.finish(p), 2, p.err);
    assert.match(p.err, /YW_HEAVY_SUPERVISOR.*agents\/heavy-queue\.md\s*$/);
    assert.equal(p.out, '');
    assert.deepEqual(tree(f.dir), before, '거절된 호출은 큐 상태를 바꾸지 않는다');
  }
  for (const [cwd, args] of [
    [locking, ['git', 'status']],
    [locking, ['git', '-C', plain, 'push']],
    [locking, ['git', '--no-replace-objects', 'push']],
    [locking, ['sh', join(plain, '.husky/pre-push')]],
    [plain, ['sh', '-c', hookCommand]],
  ]) {
    const p = run(cwd, args);
    assert.equal(await f.finish(p), 17, p.err);
    assert.equal(p.out.trim(), 'wrapped command ran');
    assert.match(p.err, /ACQUIRED PUSH/);
    assert.equal(read(f.q), '');
    assert.equal(existsSync(f.x), false);
  }
});

// ---- verifier 역할: 실제 역할·대기열을 바꾸지 않는 양 모드 회귀 검사 ----
for (const mode of ['compat', 'round-robin']) {
  test(`verifier 역할 (${mode}): 역할 off는 기존 acquire·run 그대로`, async t => {
    const f = fixture(t, { waitTimeout: 60000 });
    if (mode === 'round-robin') enable(f);
    f.env.YW_HEAVY_VERIFIER_OVERRIDE_REASON = 'off에서는 사용하지 않는 사유';
    const p = f.start(['-c', `${quote(script)} acquire ORDINARY w S --holder $$ && read -r _`]);
    await f.wait(() => p.out.trim(), 'ordinary acquired');
    assert.equal(JSON.parse(f.ownerText()).verifierOverrideReason, undefined);
    releaseOwner(f);
    p.stdin.end('done\n'); assert.equal(await f.finish(p), 0, p.err);
    const run = f.cli('run', 'NEXT', 'w', 'S', '--', '/bin/sh', '-c', 'exit 17');
    assert.equal(await f.finish(run), 17, run.err);
    assert.equal(existsSync(f.x), false);
    assert.doesNotMatch(f.log(), /verifier-override/);
  });

  test(`verifier 역할 (${mode}): 일반 요청·빈 사유 거절, 상태·큐 변경 없음`, t => {
    const f = fixture(t);
    if (mode === 'round-robin') enable(f);
    enableVerifierRole(f);
    const before = tree(f.dir);
    for (const reason of [undefined, '', '  ', '\n\t\r\x1b']) {
      if (reason === undefined) delete f.env.YW_HEAVY_VERIFIER_OVERRIDE_REASON;
      else f.env.YW_HEAVY_VERIFIER_OVERRIDE_REASON = reason;
      for (const args of [
        ['acquire', 'VERIFIER-PRODUCT', 'nightly-local', 'ordinary'],
        ['run', 'ORDINARY', 'w', 'verifier-loop-other', '--', '/bin/sh', '-c', `touch ${quote(join(f.dir, 'ran'))}`],
      ]) {
        const result = f.sync(...args);
        assert.equal(result.status, 4, result.stderr);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /YW_HEAVY_VERIFIER_OVERRIDE_REASON/);
        assert.deepEqual(tree(f.dir), before, '거절은 큐·owner·기록과 명령을 건드리지 않는다');
      }
    }
    for (const cmd of ['status', 'capabilities']) assert.equal(f.sync(cmd).status, 0);
    assert.deepEqual(tree(f.dir), before);
  });

  test(`verifier 역할 (${mode}): 실제 verifier-loop acquire 호출과 run 허용`, async t => {
    const f = fixture(t, { waitTimeout: 60000 });
    if (mode === 'round-robin') enable(f);
    enableVerifierRole(f);
    // verifier-loop.mjs acquireFifo: FIFO_ID, STATUS_CONTEXT, supervisor, --holder loop PID.
    const p = f.start(['-c', `${quote(script)} acquire VERIFIER-PRODUCT nightly-local verifier-loop --holder $$ && read -r _`]);
    await f.wait(() => p.out.trim(), 'verifier acquired');
    const owner = JSON.parse(f.ownerText());
    assert.equal(owner.task, 'VERIFIER-PRODUCT');
    assert.equal(owner.supervisor, 'verifier-loop');
    assert.equal(owner.holder, p.pid);
    assert.equal(owner.verifierOverrideReason, undefined);
    releaseOwner(f); // 역할이 켜진 상태에서도 기존 해제 프로토콜 그대로다.
    p.stdin.end('done\n'); assert.equal(await f.finish(p), 0, p.err);
    const run = f.cli('run', 'VERIFIER-RUN', 'nightly-local', 'verifier-loop', '--', 'true');
    assert.equal(await f.finish(run), 0, run.err);
    assert.equal(existsSync(f.x), false);
  });

  test(`verifier 역할 (${mode}): 명시한 override 사유를 acquire·run owner와 로그에 기록`, async t => {
    const f = fixture(t, { waitTimeout: 60000 });
    if (mode === 'round-robin') enable(f);
    enableVerifierRole(f);
    const reason = '승인된 "점검" \\ 임시\n작업\t';
    const recorded = '승인된 "점검" \\ 임시작업';
    f.env.YW_HEAVY_VERIFIER_OVERRIDE_REASON = reason;
    for (const cmd of ['acquire', 'run']) {
      const p = cmd === 'acquire'
        ? f.start(['-c', `${quote(script)} acquire EXCEPTION w S --holder $$ && read -r _`])
        : f.cli('run', 'EXCEPTION', 'w', 'S', '--', '/bin/sh', '-c', 'read -r _');
      await f.wait(() => p.out.trim() || p.err.includes('ACQUIRED EXCEPTION'), `${cmd} acquired`);
      const owner = JSON.parse(f.ownerText());
      assert.equal(owner.verifierOverrideReason, recorded);
      assert.ok(f.log().includes(`verifier-override task=EXCEPTION worker=w supervisor=S reason=${recorded}`));
      if (cmd === 'acquire') releaseOwner(f);
      p.stdin.end('done\n'); assert.equal(await f.finish(p), 0, p.err);
      assert.equal(existsSync(f.x), false);
    }
  });
}

function enableVerifierRole(f, { shared = false } = {}) {
  const dir = join(f.env.XDG_CONFIG_HOME, 'bootstrap/roles');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'verifier'), shared ? 'colima_memory=6\nshared=1\n' : '', { mode: 0o600 });
}
function releaseOwner(f, x = f.x) {
  const owner = JSON.parse(read(join(x, 'owner.txt')));
  const args = owner.v === 3
    ? ['release', '--generation', owner.generation, '--token', owner.token, '--lease', owner.lease]
    : ['release', owner.task];
  const result = f.sync(...args);
  assert.equal(result.status, 0, result.stderr);
}

// ---- verifier 공유 역할 (role add verifier --shared): round-robin은 검증 자리 1개 + 일반 대기열 ----
const nice = pid => spawnSync('ps', ['-o', 'nice=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
// 러너마다 기본 nice가 다르다(GitHub macOS 러너는 -10). 바뀌지 않았는지는 이 프로세스 값과 비교한다.
const baseNice = nice(process.pid);
// holder 셸: lease를 잡고 stdin 한 줄마다 그 supervisor로 자식 acquire를 실행한다(token 없이, 조상 재진입).
function holdShell(f, id, sup) {
  return f.start(['-c', `${quote(script)} acquire ${id} nightly-local ${sup} --json --holder $$ || exit
while read -r s; do ${quote(script)} acquire CHILD-$s w $s --json || echo "rc=$?"; done`]);
}
const leases = p => p.out.trim().split('\n').filter(Boolean).map(l => l.startsWith('rc=') ? l : JSON.parse(l));

test('verifier 공유 (round-robin): 검증 lease 중 일반 run은 바로 실행, 검증 자리는 하나, 세대로 해제, 검증 holder만 nice 10', async t => {
  const f = fixture(t); enable(f);
  enableVerifierRole(f, { shared: true });
  const lx = f.x + '.verifier', lq = f.q + '.verifier';
  // heavy-machine-lock.mjs의 위임 호출과 같다: acquire SOFTWARE-<uuid> <worker> verifier-loop --json --holder <루프 PID>.
  const v = holdShell(f, 'SOFTWARE-VERIFY', 'verifier-loop');
  await f.wait(() => v.out.trim(), 'verifier acquired');
  const vl = leases(v)[0];
  assert.equal(vl.borrowed, false);
  const owner = JSON.parse(read(join(lx, 'owner.txt')));
  assert.equal(owner.task, 'SOFTWARE-VERIFY'); assert.equal(owner.supervisor, 'verifier-loop'); assert.equal(owner.holder, v.pid);
  assert.equal(existsSync(f.x), false, '일반 실행 lock은 비어 있다');
  assert.equal(nice(v.pid), '10', '검증 holder는 nice 10');

  const run = f.cli('run', 'ORDINARY', 'w', 'S', '--', '/bin/sh', '-c', 'exit 17');
  assert.equal(await f.finish(run, 10000), 17, run.err);
  assert.doesNotMatch(f.log(), /verifier-override/, '사유 없이 허용된다');
  const w = holdShell(f, 'WORK', 'S');
  await f.wait(() => w.out.trim(), 'work acquired while verifier holds', 10000);
  const wl = leases(w)[0];
  assert.equal(JSON.parse(f.ownerText()).task, 'WORK');
  assert.equal(nice(w.pid), baseNice, '일반 holder는 그대로');

  const second = holdShell(f, 'SOFTWARE-SECOND', 'verifier-loop');
  await f.wait(() => read(lq).includes('SOFTWARE-SECOND '), 'second verifier queued');
  await pause(300);
  assert.equal(second.out, '', '검증 자리는 하나다');
  assert.doesNotMatch(read(f.q), /SOFTWARE-/, '검증 요청은 일반 대기열에 들어가지 않는다');

  // 재진입은 supervisor보다 먼저: 조상 holder와 상속 token의 세대가 자리를 정한다.
  v.stdin.write('T\n');
  await f.wait(() => leases(v).length === 2, 'verifier child');
  assert.deepEqual([leases(v)[1].borrowed, leases(v)[1].generation], [true, vl.generation], '검증 holder의 자식은 감독자가 달라도 검증 자리를 빌린다');
  w.stdin.write('verifier-loop\n');
  await f.wait(() => leases(w).length === 2, 'work child');
  assert.deepEqual([leases(w)[1].borrowed, leases(w)[1].generation], [true, wl.generation], '일반 holder의 자식은 verifier-loop여도 일반 자리를 빌린다');
  for (const [lease, sup] of [[vl, 'T'], [wl, 'verifier-loop']]) {
    const child = f.cliEnv({ YW_HEAVY_GENERATION: lease.generation, YW_HEAVY_TOKEN: lease.token }, 'acquire', 'TOKEN', 'w', sup, '--json');
    assert.equal(await f.finish(child), 0, child.err);
    const borrowed = JSON.parse(child.out);
    assert.deepEqual([borrowed.borrowed, borrowed.generation], [true, lease.generation], `token 세대로 자리를 찾는다 (${sup})`);
    assert.equal(releaseLease(f, borrowed).status, 0);
  }
  assert.equal(JSON.parse(read(join(lx, 'owner.txt'))).generation, vl.generation);
  assert.equal(JSON.parse(f.ownerText()).generation, wl.generation);

  const st = f.sync('status');
  assert.equal(st.status, 0);
  assert.match(st.stdout, /verifier 역할: 공유 \(verifier-loop는 검증 자리/);
  const lane = st.stdout.slice(st.stdout.indexOf('검증 자리: '));
  assert.match(lane, /^검증 자리: .*q\.verifier\n(  \d+\. .*\n)*실행 lock: task=SOFTWARE-VERIFY holder=\d+ alive\n/);
  assert.match(lane, /SOFTWARE-SECOND {2}v3 {2}verifier-loop/);

  assert.equal(releaseLease(f, vl).status, 0);
  await f.wait(() => second.out.trim(), 'second verifier acquired after release');
  assert.equal(JSON.parse(read(join(lx, 'owner.txt'))).task, 'SOFTWARE-SECOND');
  assert.equal(JSON.parse(f.ownerText()).task, 'WORK', '일반 lease는 그대로');
  assert.equal(releaseLease(f, leases(second)[0]).status, 0);
  assert.equal(releaseLease(f, wl).status, 0);
  for (const p of [v, w, second]) { p.stdin.end(); assert.equal(await f.finish(p), 0, p.err); }
  assert.equal(existsSync(lx), false); assert.equal(existsSync(f.x), false);
});

test('verifier 공유 (compat): 검증 자리 없이 verifier-loop도 일반 대기열에서 차례, 다른 요청은 허용되어 뒤에서 기다린다', async t => {
  const f = fixture(t);
  enableVerifierRole(f, { shared: true });
  // verifier-loop.mjs의 compat FIFO 호출과 같다.
  const v = f.start(['-c', `${quote(script)} acquire VERIFIER-PRODUCT nightly-local verifier-loop --holder $$ && read -r _`]);
  await f.wait(() => v.out.trim(), 'verifier acquired');
  assert.equal(v.out.trim(), 'ACQUIRED VERIFIER-PRODUCT');
  assert.equal(JSON.parse(f.ownerText()).task, 'VERIFIER-PRODUCT');
  assert.equal(nice(v.pid), baseNice, 'compat은 검증 자리가 아니라 그대로');
  const run = f.cli('run', 'ORDINARY', 'w', 'S', '--', '/bin/sh', '-c', 'exit 17');
  await f.wait(() => read(f.q).includes('ORDINARY '), 'ordinary queued, not rejected');
  await pause(200);
  assert.equal(run.result, undefined, '같은 자리라 기다린다');
  assert.match(f.sync('status').stdout, /compat이라 검증 자리 없음 \(verifier-loop도 일반 대기열, 동시 실행 안 함\)/);
  assert.doesNotMatch(f.sync('status').stdout, /검증 자리: /);
  assert.equal(f.sync('acquire', 'VERIFIER-JSON', 'nightly-local', 'verifier-loop', '--json').status, 4);
  releaseOwner(f);
  assert.equal(await f.finish(run), 17, run.err);
  v.stdin.end('done\n'); assert.equal(await f.finish(v), 0, v.err);
  assert.equal(existsSync(f.q + '.verifier'), false); assert.equal(existsSync(f.x + '.verifier'), false);
});

for (const mode of ['compat', 'round-robin']) {
  test(`verifier 공유 (${mode}): shared=1이 없으면 기존 거절(코드 4)`, t => {
    const f = fixture(t);
    if (mode === 'round-robin') enable(f);
    enableVerifierRole(f, { shared: true });
    const file = join(f.env.XDG_CONFIG_HOME, 'bootstrap/roles/verifier');
    assert.equal(f.sync('run', 'ORDINARY', 'w', 'S', '--', 'true').status, 0);
    for (const text of ['colima_memory=6\n', 'shared=0\n', '#shared=1\n']) {
      writeFileSync(file, text);
      const result = f.sync('run', 'ORDINARY', 'w', 'S', '--', 'true');
      assert.equal(result.status, 4, text);
      assert.match(result.stderr, /YW_HEAVY_VERIFIER_OVERRIDE_REASON/);
      assert.match(f.sync('status').stdout, /verifier 역할: 전용/);
      assert.doesNotMatch(f.sync('status').stdout, /검증 자리/);
    }
  });
}

test('verifier 공유 (round-robin): 역할을 바꾸는 동안에도 verifier-loop 실행은 하나, 상태 경로가 FIFO여도 멈추지 않는다', async t => {
  const f = fixture(t); enable(f);
  enableVerifierRole(f);
  const file = join(f.env.XDG_CONFIG_HOME, 'bootstrap/roles/verifier'), lx = f.x + '.verifier';
  for (const [first, second, slot] of [['', 'shared=1\n', f.x], ['shared=1\n', '', lx]]) {
    writeFileSync(file, first);
    const a = holdShell(f, 'SOFTWARE-A', 'verifier-loop');
    await f.wait(() => a.out.trim(), 'first verifier acquired');
    assert.equal(JSON.parse(read(join(slot, 'owner.txt'))).task, 'SOFTWARE-A');
    writeFileSync(file, second);
    const b = holdShell(f, 'SOFTWARE-B', 'verifier-loop');
    await pause(400);
    assert.equal(b.out, '', `역할을 바꿔도 같은 자리에서 기다린다 (${first ? '공유→전용' : '전용→공유'})`);
    assert.equal(existsSync(slot === lx ? f.x : lx), false, '다른 자리는 비어 있다');
    assert.equal(releaseLease(f, leases(a)[0]).status, 0);
    await f.wait(() => b.out.trim(), 'second verifier acquired after release');
    assert.equal(JSON.parse(read(join(slot, 'owner.txt'))).task, 'SOFTWARE-B');
    assert.equal(releaseLease(f, leases(b)[0]).status, 0);
    for (const p of [a, b]) { p.stdin.end(); assert.equal(await f.finish(p), 0, p.err); }
  }
  rmSync(file);
  assert.equal(spawnSync('mkfifo', [file]).status, 0);
  const st = spawnSync('/bin/bash', [script, 'status'], { env: f.env, encoding: 'utf8', timeout: 10000 });
  assert.equal(st.status, 0, 'FIFO를 읽으려다 멈추지 않는다');
});

test('verifier 공유 (round-robin): 검증 자리가 차 있으면 모드 전환 거절, 죽은 검증 holder는 reclaim이 회수', async t => {
  const f = fixture(t); enable(f);
  enableVerifierRole(f, { shared: true });
  const v = holdShell(f, 'SOFTWARE-VERIFY', 'verifier-loop');
  await f.wait(() => v.out.trim(), 'verifier acquired');
  const lx = f.x + '.verifier';
  assert.ok(existsSync(join(lx, 'owner.txt')));
  assert.equal(f.sync('pause').status, 0);
  const refused = f.sync('mode', 'compat');
  assert.equal(refused.status, 4); assert.match(refused.stderr, /검증 자리/);
  process.kill(-v.pid, 'SIGKILL'); await v.done;
  assert.equal(f.sync('reclaim').status, 0);
  assert.equal(existsSync(lx), false);
  assert.ok(events(f).some(e => e.event === 'reclaim' && e.requestId === 'SOFTWARE-VERIFY'));
  assert.equal(f.sync('mode', 'compat').status, 0);
  assert.equal(f.sync('resume').status, 0);
});

// ---- 반려 결함 재현 (구 CLI만 쓰는 *-legacy는 반려 구현에서 실패해야 한다) ----

for (const [name, pid] of [['D1-legacy EPERM owner 보존', 1], ['D3-legacy 죽은 구형식 owner 보존', Number(dead)]]) {
  test(name, async t => {
    const f = fixture(t); f.owner({ pid, task: 'OLD' });
    const before = read(join(f.x, 'owner.txt'));
    const p = f.cli('acquire', 'B', 'w', 's');
    await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(350);
    assert.equal(p.out, ''); assert.equal(read(join(f.x, 'owner.txt')), before);
  });
}
test('D2-legacy 곧 끝나는 래퍼 뒤에도 holder 없는 lock 보존', async t => {
  const f = fixture(t);
  const wrapper = f.start(['-c', `/bin/bash -c '${quote(script).replaceAll("'", "'\\''")} acquire A w s; :' ; /bin/sleep .5`]);
  await f.wait(() => wrapper.out.includes('ACQUIRED A'), 'A acquired');
  const p = f.cli('acquire', 'B', 'w', 'other');
  await pause(250); assert.equal(p.out, '', '바깥 작업이 살아 있을 때');
  assert.equal(await f.finish(wrapper), 0); await pause(250);
  assert.equal(p.out, '', '작업 종료 뒤에도 명시적 release가 필요');
  assert.equal(JSON.parse(read(join(f.x, 'owner.txt'))).task, 'A');
});
test('D4-legacy 죽은 같은 ID를 재시도하면 획득', async t => {
  const f = fixture(t); writeFileSync(f.q, f.line('X'));
  const p = f.cli('acquire', 'X', 'w', 's');
  assert.equal(await f.finish(p), 0); assert.equal(p.out, 'ACQUIRED X\n');
});

test('D1-v2 holder와 맨 앞 대기 줄이 EPERM이면 둘 다 보존', async t => {
  const f = fixture(t);
  f.owner({ pid: 1, task: 'H', v: 2, holder: 1 });
  writeFileSync(f.q, f.line('L1', 1));
  const before = f.ownerText();
  const p = f.cli('acquire', 'B', 'w', 'other');
  await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(350);
  assert.equal(p.out, '');
  assert.match(read(f.q), /^L1 worker=w supervisor=s v=2 pid=1 start=-\n/);
  assert.equal(f.ownerText(), before);
  assert.equal(f.log(), '');
});

test('D2-holder: holder가 살아 있으면 대기, kill -9 뒤 회수하고 기록', async t => {
  const f = fixture(t);
  const h = f.start(['-c', `${quote(script)} acquire A w s --holder $$ && exec /bin/sleep 30`]);
  await f.wait(() => h.out.includes('ACQUIRED A'), 'A acquired');
  const b = f.cli('acquire', 'B', 'w', 'other');
  await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(300);
  assert.equal(b.out, '', 'holder 생존 중');
  h.kill('SIGKILL');
  assert.equal(await f.finish(b), 0); assert.equal(b.out, 'ACQUIRED B\n');
  assert.match(f.log(), new RegExp(`reclaim kind=exec task=A pid=${h.pid} start=\\S+ reason=esrch by=\\d+:B`));
  assert.doesNotMatch(read(f.q), /^A /m, '죽은 holder의 줄도 함께 지운다');
});

test('D3-gate: 구형식 줄이 있으면 죽은 v2 holder도 보존, 구형식 줄이 빠지면 회수', async t => {
  const f = fixture(t);
  f.owner({ pid: Number(dead), task: 'V', v: 2, holder: Number(dead) });
  writeFileSync(f.q, 'OLD worker=w supervisor=o\n');
  const b = f.cli('acquire', 'B', 'w', 's');
  await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(300);
  assert.equal(b.out, ''); assert.equal(JSON.parse(f.ownerText()).task, 'V');
  const status = f.sync('status');
  assert.match(status.stdout, /관문: 닫힘 \(구형식 줄 1개\)/);
  assert.match(status.stdout, /1\. OLD {2}구형식/);
  assert.equal(await f.finish(f.cli('release', 'OLD')), 0);
  assert.equal(await f.finish(b), 0); assert.equal(b.out, 'ACQUIRED B\n');
  assert.match(f.log(), /reclaim kind=exec task=V pid=2147483647 start=- reason=esrch/);
});

test('D3-stress: 구버전 3개·새 버전 여럿 동시 실행과 holder kill -9에도 이중 보유 0', async t => {
  const f = fixture(t);
  // 새 버전 대기자는 주기마다 대기열 잠금과 편집 표지를 잡는다. 기본 .05초면 대기자 셋이 표지를 거의 늘 쥐고 있어
  // 구버전 mkdir 편집 lock이 밀린다(실제 주기 30초에서는 생기지 않음). 실제와 비슷한 비율이 되게 늘린다.
  f.env.YW_HEAVY_POLL = '.3';
  const legacy = f.legacy(), inside = join(f.dir, 'inside'), fails = join(f.dir, 'fails');
  const crit = name => `{ mkdir ${quote(inside)} 2>/dev/null || echo ${name} >> ${quote(fails)}; echo ${name} > ${quote(inside)}/who; /bin/sleep .15; rm -rf ${quote(inside)}; }`;
  const S = quote(script), L = quote(legacy);
  const workers = [];
  for (const i of [1, 2, 3]) workers.push(f.start(['-c', `/bin/bash ${L} acquire L${i} w sl${i} >/dev/null && ${crit(`L${i}`)}; /bin/bash ${L} release L${i} >/dev/null`]));
  workers.push(f.cli('run', 'R1', 'w', 'sr1', '--', '/bin/bash', '-c', crit('R1')));
  workers.push(f.cli('run', 'R2', 'w', 'sr2', '--', '/bin/bash', '-c', crit('R2')));
  workers.push(f.start(['-c', `${S} acquire H1 w sh1 --holder $$ >/dev/null && ${crit('H1')}; ${S} release H1 >/dev/null`]));
  // 구버전 줄이 모두 들어간 뒤에 온 대기자는 구버전 줄이 다 빠진 뒤(관문 열림)에 차례를 받는다.
  await f.wait(() => [1, 2, 3].every(i => read(f.q).includes(`L${i} `) || workers[i - 1].result), 'legacy enqueued');
  const victim = f.start(['-c', `${S} acquire H2 w sh2 --holder $$ >/dev/null && { mkdir ${quote(inside)} 2>/dev/null || echo H2 >> ${quote(fails)}; echo H2 > ${quote(inside)}/who; exec /bin/sleep 30; }`]);
  // H3·R3가 H2 뒤에 서야 H2가 죽었을 때 기다리던 쪽이 회수한다.
  await f.wait(() => read(f.q).includes('H2 '), 'victim enqueued');
  workers.push(f.start(['-c', `${S} acquire H3 w sh3 --holder $$ >/dev/null && ${crit('H3')}; ${S} release H3 >/dev/null`]));
  workers.push(f.cli('run', 'R3', 'w', 'sr3', '--', '/bin/bash', '-c', crit('R3')));
  await f.wait(() => read(join(inside, 'who')).trim() === 'H2', 'victim inside');
  assert.doesNotMatch(read(f.q), /^L\d /m, '구버전 줄이 모두 빠진 뒤');
  rmSync(inside, { recursive: true, force: true });
  victim.kill('SIGKILL');
  for (const w of workers) assert.equal(await f.finish(w), 0, `${w.out} ${w.err}`);
  assert.equal(read(fails), '', '보유 구간이 겹치지 않는다');
  assert.equal(read(f.q).trim(), '', '살아 남은 작업이 모두 끝나면 대기열이 빈다');
  assert.equal(existsSync(f.x), false);
  const reclaimed = [...f.log().matchAll(/reclaim kind=(?:exec|line) task=\S+ pid=(\d+)/g)].map(m => Number(m[1]));
  assert.ok(reclaimed.includes(victim.pid), f.log());
  assert.deepEqual(reclaimed.filter(pid => pid !== victim.pid), [], '살아 있는 pid를 회수하지 않는다');
});

test('D3-enqueue: 구 acquire의 "$0" enqueue가 새 도구로 연결되어도 구형식 줄로 정상 획득', async t => {
  const f = fixture(t);
  const link = join(f.dir, 'cc.sh');
  symlinkSync(script, link);
  const source = readFileSync(f.legacy(), 'utf8');
  const p = f.start(['-c', source, link, 'acquire', 'E', 'w', 's']);
  assert.equal(await f.finish(p), 0); assert.equal(p.out, 'ACQUIRED E\n');
  assert.equal(read(f.q), 'E worker=w supervisor=s\n');
  assert.equal(JSON.parse(f.ownerText()).task, 'E');
  assert.equal(await f.finish(f.start([link, 'release', 'E'])), 0);
  assert.equal(read(f.q), ''); assert.equal(existsSync(f.x), false);
});

test('D4-live: 살아 있는 같은 ID 대기자는 이어받히고 종료 코드 3', async t => {
  const f = fixture(t);
  f.owner({ pid: 1, task: 'HEAD' });
  writeFileSync(f.q, 'HEAD worker=w supervisor=o\n');
  const a1 = f.cli('acquire', 'X', 'w', 's');
  await f.wait(() => read(f.q).includes('X '), 'X enqueued');
  const a2 = f.cli('acquire', 'X', 'w', 's');
  assert.equal(await f.finish(a1), 3); assert.match(a1.err, /superseded by pid \d+/);
  assert.match(f.log(), new RegExp(`takeover task=X pid=${a1.pid} start=\\S+ state=alive`));
  assert.equal(read(f.q).split('\n').filter(l => l.startsWith('X ')).length, 1);
  assert.equal(await f.finish(f.cli('release', 'HEAD')), 0);
  assert.equal(await f.finish(a2), 0); assert.equal(a2.out, 'ACQUIRED X\n');
});

test('D4-held·D4-old: 같은 ID가 차례를 가졌거나 구형식 줄이면 바로 종료 코드 3', async t => {
  const f = fixture(t);
  f.owner({ pid: 1, task: 'X', v: 2 });
  const held = f.cli('acquire', 'X', 'w', 's');
  assert.equal(await f.finish(held, 1500), 3); assert.match(held.err, /이미 차례를 가진 ID.*release X/);
  const g = fixture(t);
  writeFileSync(g.q, 'X worker=w supervisor=s\n');
  const old = g.cli('acquire', 'X', 'w', 's');
  assert.equal(await g.finish(old, 1500), 3); assert.match(old.err, /구버전 대기 줄/);
  assert.equal(read(g.q), 'X worker=w supervisor=s\n');
});

test('D4-release: 대기 중에 release되면 대기자는 종료 코드 3', async t => {
  const f = fixture(t);
  f.owner({ pid: 1, task: 'O' });
  const w = f.cli('acquire', 'X', 'w', 's');
  await f.wait(() => read(f.q).includes('X '), 'X enqueued');
  assert.equal(await f.finish(f.cli('release', 'X')), 0);
  assert.equal(await f.finish(w), 3); assert.match(w.err, /entry removed/);
  assert.equal(JSON.parse(f.ownerText()).task, 'O', '남의 실행 lock은 그대로');
});

// ---- 편집 lock ----

const exists = p => { try { lstatSync(p); return true; } catch { return false; } };
test('flock을 잡은 뒤 남아 있는 새 버전 편집 표지는 죽은 것이므로 지우고 기록한다', async t => {
  for (const make of [p => writeFileSync(p, `yw-heavy-v2:pid=${dead}:task=Z\n`), p => symlinkSync(`yw-heavy-v2:pid=${dead}:task=Z`, p)]) {
    const f = fixture(t);
    make(f.e);
    const p = f.cli('acquire', 'A', 'w', 's');
    assert.equal(await f.finish(p), 0);
    assert.match(f.log(), /reclaim kind=edit task=Z pid=2147483647 start=- reason=stale-edit-mark/);
    assert.equal(exists(f.e), false, '작업이 끝나면 자기 표지도 지운다');
  }
});

test('표지에서 읽은 task의 제어 문자는 기록에 남기지 않는다', async t => {
  const f = fixture(t);
  writeFileSync(f.e, `yw-heavy-v2:pid=${dead}:task=Z$(id)\`id\`\x1b[31m\r\x07\n`);
  assert.equal(await f.finish(f.cli('acquire', 'A', 'w', 's')), 0);
  assert.match(f.log(), /reclaim kind=edit task=Z\$\(id\)`id`\[31m pid=2147483647 start=- reason=stale-edit-mark/);
  assert.doesNotMatch(f.log(), /[\x00-\x09\x0b-\x1f\x7f]/);
});

test('flock을 쥔 프로세스가 kill -9되면 다음 작업이 바로 진행한다', async t => {
  const f = fixture(t);
  const holder = f.start(['-c', `exec /usr/bin/lockf -k ${quote(f.env.YW_HEAVY_FLOCK)} /bin/sleep 2`]);
  await f.wait(() => spawnSync('/usr/bin/lockf', ['-k', '-t', '0', f.env.YW_HEAVY_FLOCK, 'true']).status === 75, 'flock held');
  const p = f.cli('acquire', 'A', 'w', 's');
  await pause(300); assert.equal(p.out, '', 'flock을 기다린다');
  holder.kill('SIGKILL');
  assert.equal(await f.finish(p, 1500), 0); assert.equal(p.out, 'ACQUIRED A\n');
});

// main을 실행하지 않고 실제 함수 정의를 불러 lock_queue의 오류·시간 경계를 검증한다.
function queueLockHarness(f, body) {
  const path = join(f.dir, 'queue-lock-harness.sh');
  const source = readFileSync(script, 'utf8');
  assert.match(source, /^main "\$@"; exit \$\?$/m);
  writeFileSync(path, source.replace(/^main "\$@"; exit \$\?$/m, '') + '\ninit\n' + body);
  return f.start([path]);
}

test('queue lock: 경합만 재시도, backoff·jitter 상한, FD 없는 sleep, 60초 간격 경고', async t => {
  const f = fixture(t);
  const p = queueLockHarness(f, `
SECONDS=0
attempts=0
LOCKF=try_lock
try_lock() {
  [ "$*" = '-s -t 0 9' ] || return 64
  attempts=$((attempts + 1))
  [ "$attempts" -gt 6 ]
  case $? in 0) return 0;; *) return 75;; esac
}
sleep() {
  [ ! -e "$EL" ] || return 91
  /bin/bash -c 'if { : >&9; } 2>/dev/null; then exit 92; fi' || return 93
  printf 'sleep=%s\\n' "$1"
  SECONDS=$((SECONDS + 30))
}
lock_queue || exit 94
[ "$LOCKED" = 1 ] && [ -f "$EL" ] || exit 95
printf 'attempts=%s\\n' "$attempts"
unlock_queue
if { : >&9; } 2>/dev/null; then exit 96; fi
`);
  assert.equal(await f.finish(p), 0, p.err);
  const delays = [...p.out.matchAll(/sleep=([0-9.]+)/g)].map(m => Number(m[1]));
  assert.equal(delays.length, 6);
  for (const [i, min] of [0.1, 0.2, 0.4, 0.5, 0.5, 0.5].entries()) {
    assert.ok(delays[i] >= min && delays[i] <= min * 2, `delay ${i}: ${delays[i]}`);
  }
  assert.match(p.out, /attempts=7/);
  assert.equal(p.err.split('대기열 잠금을 기다리는 중:').length - 1, 2);
  assert.equal(existsSync(f.e), false);
});

for (const rc of [65, 74, 127]) {
  test(`queue lock: 경합이 아닌 오류 ${rc}는 재시도 없이 FD를 닫는다`, async t => {
    const f = fixture(t);
    const p = queueLockHarness(f, `
LOCKF=try_lock
try_lock() { echo attempt; return ${rc}; }
sleep() { echo unexpected-sleep; return 90; }
lock_queue
[ "$?" = 1 ] && [ "$LOCKED" = 0 ] && [ ! -e "$EL" ] || exit 91
if { : >&9; } 2>/dev/null; then exit 92; fi
`);
    assert.equal(await f.finish(p), 0, p.err);
    assert.equal(p.out, 'attempt\n');
    assert.match(p.err, new RegExp(`lockf 실패 \\(${rc}\\)`));
  });
}

test('queue lock: sleep 오류와 잠금 파일 열기 실패도 FD·편집 표지를 남기지 않는다', async t => {
  for (const openError of [false, true]) {
    const f = fixture(t);
    if (openError) mkdirSync(f.env.YW_HEAVY_FLOCK);
    const p = queueLockHarness(f, `
LOCKF=try_lock
try_lock() { return 75; }
sleep() { return 1; }
${openError ? 'exec 9>/dev/null' : ''}
lock_queue
[ "$?" = 1 ] && [ "$LOCKED" = 0 ] && [ ! -e "$EL" ] || exit 91
if { : >&9; } 2>/dev/null; then exit 92; fi
`);
    assert.equal(await f.finish(p), 0, p.err);
    assert.match(p.err, openError ? /대기열 잠금 파일을 열 수 없음/ : /재시도 대기 실패/);
  }
});

for (const code of [129, 130, 143]) {
  test(`queue lock: sleep의 신호 종료 ${code}는 FD를 닫고 신호 코드로 전달한다`, async t => {
    const f = fixture(t);
    const p = queueLockHarness(f, `
LOCKF=try_lock
try_lock() { return 75; }
sleep() { return ${code}; }
lock_queue
rc=$?
[ "$rc" = ${code} ] && [ "$LOCKED" = 0 ] && [ ! -e "$EL" ] || exit 91
if { : >&9; } 2>/dev/null; then exit 92; fi
`);
    assert.equal(await f.finish(p), 0, p.err);
    assert.doesNotMatch(p.err, /재시도 대기 실패/);
  });
}

for (const mode of ['compat', 'round-robin']) {
  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) {
    test(`queue lock 그룹 ${signal} (${mode}): sleep 중단은 신호 종료로 전달한다`, async t => {
      const f = fixture(t);
      if (mode === 'round-robin') enable(f);
      const holder = f.start(['-c', `exec 9>>${quote(f.env.YW_HEAVY_FLOCK)}; /usr/bin/lockf -s -t 0 9 || exit; echo held; read -r _`]);
      await f.wait(() => holder.out.includes('held'), 'flock held');
      // 자식 생성 전에 신호를 보내면 부모만 받는 시험이 된다. 대기 자식 안에서 준비를 알린다.
      const hook = f.hookWith(`sleep() { /bin/sh -c 'echo retrying >&2; exec /bin/sleep "$@"' sleep "$@"; }`);
      const p = f.cliEnv({ BASH_ENV: hook }, 'run', 'GROUP', 'w', 'S', '--', 'true');
      await f.wait(() => p.err.includes('retrying'), 'contention sleep');
      process.kill(-p.pid, signal);
      assert.equal(await f.finish(p), code, p.err);
      assert.doesNotMatch(p.err, /재시도 대기 실패/);
      assert.equal(existsSync(f.e), false);
      assert.equal(existsSync(f.x), false);
      holder.stdin.end('release\n');
      assert.equal(await f.finish(holder), 0);
      assert.equal(f.sync('run', 'NEXT', 'w', 'S', '--', 'true').status, 0);
    });
  }
  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) {
    test(`queue lock 경합 중 ${signal} (${mode}): 잠금 해제 후 취소·명령 미실행`, async t => {
      const f = fixture(t);
      if (mode === 'round-robin') enable(f);
      const holder = f.start(['-c', `exec 9>>${quote(f.env.YW_HEAVY_FLOCK)}; /usr/bin/lockf -s -t 0 9 || exit; echo held; read -r _`]);
      await f.wait(() => holder.out.includes('held'), 'flock held');
      const hook = f.hookWith(`sleep() { echo retrying >&2; /bin/sleep "$@"; }`);
      const p = f.cliEnv({ BASH_ENV: hook }, 'run', 'SIGNAL', 'w', 'S', '--', '/bin/sh', '-c', `touch ${quote(join(f.dir, 'ran'))}`);
      await f.wait(() => p.err.includes('retrying'), 'contention sleep');
      p.kill(signal);
      await pause(250);
      assert.equal(existsSync(f.e), false, '경합 중 편집 표지를 만들지 않는다');
      holder.stdin.end('release\n');
      assert.equal(await f.finish(holder), 0);
      assert.equal(await f.finish(p), code, p.err);
      assert.equal(existsSync(join(f.dir, 'ran')), false);
      assert.equal(existsSync(f.x), false);
      assert.equal(existsSync(f.e), false);
      assert.equal(read(f.q).trim(), '');
      assert.equal(f.sync('run', 'NEXT', 'w', 'S', '--', 'true').status, 0, '취소 후에도 큐 진행');
    });
  }
}

test('구형식 디렉터리 편집 lock: 죽은 owner는 회수, 판단 불가는 보존', async t => {
  const f = fixture(t);
  mkdirSync(f.e); writeFileSync(join(f.e, 'owner.txt'), `{"pid":${dead},"task":"T"}\n`);
  assert.equal(await f.finish(f.cli('acquire', 'A', 'w', 's')), 0);
  assert.match(f.log(), /reclaim kind=edit task=T pid=2147483647 start=- reason=legacy-edit-esrch/);

  const g = fixture(t);
  mkdirSync(g.e); writeFileSync(join(g.e, 'owner.txt'), '{"pid":1,"task":"T"}\n');
  const p = g.cli('acquire', 'A', 'w', 's');
  await pause(400); assert.equal(p.out, ''); assert.deepEqual(readdirSync(g.e), ['owner.txt'], 'EPERM owner 보존, 디렉터리 안에 아무것도 만들지 않는다');
  rmSync(g.e, { recursive: true });
  assert.equal(await g.finish(p), 0, '수동 제거 뒤 진행');

  const h = fixture(t);
  mkdirSync(h.e);
  const w = h.cliEnv({ YW_HEAVY_EDIT_WARN: '0' }, 'acquire', 'A', 'w', 's');
  await h.wait(() => w.err.includes('편집 lock이 0초 넘게 남아 있습니다'), 'warning');
  assert.equal(w.out, ''); assert.deepEqual(readdirSync(h.e), [], 'owner.txt 없는 lock 보존');
  assert.match(h.sync('status').stdout, /편집 lock: 구형식, owner.txt 없음/);
  rmSync(h.e, { recursive: true });
  assert.equal(await h.finish(w), 0);
  assert.equal(h.log(), '');
});

// ---- PID 재사용과 ps ----

test('PID 재사용: 살아 있는 pid라도 시작 시각이 다르면 회수, 같으면 보존', async t => {
  const f = fixture(t);
  const s = f.live();
  await f.wait(() => procStart(s.pid), 'ps start');
  f.owner({ pid: s.pid, task: 'S', v: 2, holder: s.pid, holderStart: 'Thu_Jan_1_00:00:00_1970' });
  const b = f.cli('acquire', 'B', 'w', 's');
  assert.equal(await f.finish(b), 0);
  assert.match(f.log(), new RegExp(`reclaim kind=exec task=S pid=${s.pid} start=Thu_Jan_1_00:00:00_1970 reason=start-mismatch`));

  const g = fixture(t);
  g.owner({ pid: s.pid, task: 'S', v: 2, holder: s.pid, holderStart: procStart(s.pid) });
  const c = g.cli('acquire', 'C', 'w', 's');
  await g.wait(() => read(g.q).includes('C '), 'C enqueued'); await pause(300);
  assert.equal(c.out, ''); assert.equal(JSON.parse(g.ownerText()).task, 'S');
});

test('ps가 실패하면 시작 시각이 틀려도 보존 (unknown)', async t => {
  const f = fixture(t);
  const bin = join(f.dir, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'ps'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const s = f.live();
  f.owner({ pid: s.pid, task: 'S', v: 2, holder: s.pid, holderStart: 'Thu_Jan_1_00:00:00_1970' });
  writeFileSync(f.q, f.line('W', s.pid, 'Thu_Jan_1_00:00:00_1970', 'o'));
  const b = f.cliEnv({ PATH: `${bin}:${process.env.PATH}` }, 'acquire', 'B', 'w', 's');
  await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(300);
  assert.equal(b.out, ''); assert.equal(JSON.parse(f.ownerText()).task, 'S');
  assert.match(read(f.q), /^W /); assert.equal(f.log(), '');
});

// ---- 규약 ----

test('출력·v2 줄 형식·owner JSON(구 필드 포함)과 사용법 오류', async t => {
  const f = fixture(t);
  const s = f.live();
  await f.wait(() => procStart(s.pid), 'ps start');
  const a = f.cli('acquire', 'X', 'wk', 'sp', '--holder', String(s.pid));
  assert.equal(await f.finish(a), 0); assert.equal(a.out, 'ACQUIRED X\n');
  assert.equal(read(f.q), `X worker=wk supervisor=sp v=2 pid=${s.pid} start=${procStart(s.pid)}\n`, '획득 뒤 줄은 holder를 가리킨다');
  const owner = JSON.parse(f.ownerText());
  assert.deepEqual(Object.keys(owner), ['pid', 'startedAt', 'supervisor', 'task', 'worker', 'cwd', 'v', 'holder', 'holderStart']);
  assert.equal(owner.pid, s.pid); assert.equal(owner.holder, s.pid); assert.equal(owner.holderStart, procStart(s.pid));
  assert.match(owner.startedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual([owner.supervisor, owner.task, owner.worker, owner.v], ['sp', 'X', 'wk', 2]);
  assert.deepEqual(f.sync('release', 'X').stdout, 'released X\n');
  assert.equal(read(f.q), ''); assert.equal(existsSync(f.x), false);

  const n = f.cli('acquire', 'N', 'w', 's');
  assert.equal(await f.finish(n), 0);
  assert.equal(read(f.q), 'N worker=w supervisor=s v=2 pid=- start=-\n', 'holder가 없으면 회수 대상이 아니다');
  assert.equal(JSON.parse(f.ownerText()).holder, undefined);
  assert.equal(typeof JSON.parse(f.ownerText()).pid, 'number');
  assert.equal(f.sync('enqueue', 'E', 'w', 's').stdout, 'enqueued E\n');
  assert.equal(read(f.q), 'N worker=w supervisor=s v=2 pid=- start=-\nE worker=w supervisor=s\n');

  for (const args of [['acquire', 'a b', 'w', 's'], ['acquire', 'A', 'w'], ['acquire', 'A', 'w', 's', '--holder', 'x'],
    ['acquire', 'A', 'w', 's', '--holder', dead], ['run', 'A', 'w', 's', 'true'], ['release'], ['nope']]) {
    assert.equal(f.sync(...args).status, 2, args.join(' '));
  }
});

test('감독자별 상한 2줄: 세 번째는 대기, 자기 ID 재시도와 죽은 줄은 세지 않고, 동시 등록도 넘지 않는다', async t => {
  const f = fixture(t);
  f.owner({ pid: 1, task: 'HOLD' });
  writeFileSync(f.q, 'A worker=w supervisor=S\nB worker=w supervisor=S\n');
  const c = f.cli('acquire', 'C', 'w', 'S');
  await f.wait(() => c.err.includes('대기 줄이 이미 2개'), 'cap message');
  assert.doesNotMatch(read(f.q), /^C /m);
  assert.equal(await f.finish(f.cli('release', 'A')), 0);
  await f.wait(() => read(f.q).includes('C '), 'C enqueued after release');

  const g = fixture(t);
  g.owner({ pid: 1, task: 'HOLD' });
  writeFileSync(g.q, 'A worker=w supervisor=S\n' + g.line('X', dead, '-', 'S'));
  const x = g.cli('acquire', 'X', 'w', 'S');
  await g.wait(() => new RegExp(`^X .* pid=${x.pid} `, 'm').test(read(g.q)), 'X takeover');

  const h = fixture(t);
  writeFileSync(h.q, h.line('D1', dead, '-', 'S') + h.line('D2', dead, '-', 'S'));
  const d = h.cli('acquire', 'C', 'w', 'S');
  assert.equal(await h.finish(d), 0);
  assert.equal((h.log().match(/reclaim kind=line/g) || []).length, 2);

  const k = fixture(t);
  k.owner({ pid: 1, task: 'HOLD' });
  writeFileSync(k.q, 'A worker=w supervisor=S\n');
  k.cli('acquire', 'C1', 'w', 'S'); k.cli('acquire', 'C2', 'w', 'S');
  await k.wait(() => /^C\d /m.test(read(k.q)), 'one enqueued'); await pause(400);
  assert.equal(read(k.q).split('\n').filter(l => l.includes('supervisor=S')).length, 2);
});

test('run: 종료 코드 전달, 끝나면 해제, SIGTERM은 명령이 끝날 때까지 유지 후 143, fd 9 미상속, stdin 전달', async t => {
  const f = fixture(t);
  const failed = f.cli('run', 'R', 'w', 's', '--', '/bin/sh', '-c', 'exit 7');
  assert.equal(await f.finish(failed), 7);
  assert.equal(existsSync(f.x), false); assert.equal(read(f.q), '');
  const okRun = f.cli('run', 'R', 'w', 's', '--', '/bin/sh', '-c', 'echo "$1"', '_', 'a b');
  assert.equal(await f.finish(okRun), 0); assert.equal(okRun.out, 'a b\n');
  assert.equal(existsSync(f.x), false);

  const term = f.cli('run', 'R', 'w', 's', '--', '/bin/sh', '-c', 'echo started; /bin/sleep .6; echo done');
  await f.wait(() => term.out.includes('started'), 'started');
  term.kill('SIGTERM');
  await pause(200);
  assert.equal(JSON.parse(f.ownerText()).task, 'R', '명령이 끝날 때까지 차례 유지');
  assert.equal(await f.finish(term), 143); assert.match(term.out, /done/);
  assert.equal(existsSync(f.x), false); assert.equal(read(f.q), '');

  const free = f.cli('run', 'R', 'w', 's', '--', '/bin/sh', '-c', `/usr/bin/lockf -k -t 0 ${quote(f.env.YW_HEAVY_FLOCK)} true && echo free`);
  assert.equal(await f.finish(free), 0); assert.equal(free.out, 'free\n');

  const cat = f.cli('run', 'R', 'w', 's', '--', '/bin/cat');
  cat.stdin.end('hello\n');
  assert.equal(await f.finish(cat), 0); assert.equal(cat.out, 'hello\n');
});

test('no-reclaim 파일이 있으면 죽은 holder·줄도 회수하지 않는다', async t => {
  const f = fixture(t);
  writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
  f.owner({ pid: Number(dead), task: 'V', v: 2, holder: Number(dead) });
  writeFileSync(f.q, f.line('V') + f.line('D', dead, '-', 'o'));
  const b = f.cli('acquire', 'B', 'w', 's');
  await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(300);
  assert.equal(b.out, ''); assert.equal(JSON.parse(f.ownerText()).task, 'V');
  assert.match(read(f.q), /^D /m); assert.equal(f.log(), '');
  assert.match(f.sync('status').stdout, /회수: 꺼짐/);
});

test('status는 읽기 전용이고 관문·구형식 줄·holder 상태를 보인다', async t => {
  const f = fixture(t);
  f.owner({ pid: Number(dead), task: 'V', v: 2, holder: Number(dead) });
  writeFileSync(f.q, f.line('V') + 'OLD worker=w supervisor=o\n');
  writeFileSync(f.e, `yw-heavy-v2:pid=${dead}:task=Z\n`);
  writeFileSync(f.env.YW_HEAVY_LOG, 'earlier reclaim kind=line\n');
  const before = tree(f.dir);
  const status = f.sync('status');
  assert.equal(status.status, 0);
  assert.deepEqual(tree(f.dir), before, 'status는 아무 파일도 만들거나 바꾸지 않는다');
  assert.match(status.stdout, /1\. V {2}v2 {2}s {2}\[pid 2147483647 dead:esrch\]/);
  assert.match(status.stdout, /2\. OLD {2}구형식/);
  assert.match(status.stdout, /실행 lock: task=V holder=2147483647 dead:esrch/);
  assert.match(status.stdout, /편집 lock: yw-heavy-v2:pid=2147483647:task=Z/);
  assert.match(status.stdout, /관문: 닫힘 \(구형식 줄 1개\)/);
  assert.match(status.stdout, /earlier reclaim/);
});

test('bash 3.2 문법만 쓴다', () => {
  for (const file of [script]) {
    const syntax = spawnSync('/bin/bash', ['-n', file], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
    const source = readFileSync(file, 'utf8');
    // ko_KR 로캘의 bash 3.2는 변수 이름 바로 뒤의 비ASCII 문자(한글·기호)를 이름의 일부로 읽는다: ${SUP}의 처럼 쓴다.
    assert.doesNotMatch(source, /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/, `${file}: 변수 뒤에 붙은 비ASCII 문자`);
    for (const pattern of [/declare -A/, /\bmapfile\b/, /\breadarray\b/, /\$\{[^}]*,,\}/, /\$\{[^}]*\^\^\}/, /\|&/, /&>>/]) {
      assert.doesNotMatch(source, pattern, `${file}: ${pattern}`);
    }
  }
  assert.match(spawnSync('/bin/bash', ['--version'], { encoding: 'utf8' }).stdout, /version 3\.2/);
});

// ---- 리뷰 지적 보강 ----

test('실행 lock을 만들던 중 SIGKILL되어 owner가 없으면 관문이 열려 있고 오래됐을 때만 회수', async t => {
  const f = fixture(t);
  const killAfterMkdir = f.hookWith('mkdir() { command mkdir "$@" || return; [ "$1" = "$YW_HEAVY_EXEC_LOCK" ] && builtin kill -9 $$; return 0; }');
  const a = f.cliEnv({ BASH_ENV: killAfterMkdir }, 'acquire', 'A', 'w', 's');
  assert.equal((await a.done).signal, 'SIGKILL');
  assert.deepEqual(readdirSync(f.x), [], 'owner 없는 실행 lock이 남는다');
  const young = f.cliEnv({ YW_HEAVY_OWNERLESS_AGE: '3600' }, 'acquire', 'B', 'w', 'other');
  await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(300);
  assert.equal(young.out, '', '최근에 바뀐 것은 보존');
  assert.match(f.sync('status').stdout, /실행 lock: .* \(owner 없음, \d+초 전 변경\)\. 관문이 열려 있고 \d+초가 지나면 자동 회수/);
  writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
  const off = f.sync('status').stdout;
  assert.match(off, /실행 lock: .* \(owner 없음, \d+초 전 변경\)\. 회수가 꺼져 있어 자동 회수하지 않음/);
  assert.doesNotMatch(off, /지나면 자동 회수/, 'no-reclaim이면 자동 회수라고 하지 않는다');
  rmSync(f.env.YW_HEAVY_NO_RECLAIM);
  young.kill('SIGKILL'); await young.done;
  const b = f.cliEnv({ YW_HEAVY_OWNERLESS_AGE: '0' }, 'acquire', 'B', 'w', 'other');
  assert.equal(await f.finish(b), 0); assert.equal(b.out, 'ACQUIRED B\n');
  assert.match(f.log(), /reclaim kind=exec task=- pid=- start=- reason=ownerless-stale/);
  assert.match(f.log(), new RegExp(`reclaim kind=line task=A pid=${a.pid} `), '죽은 대기자 줄도 회수');
});

test('실행 lock을 지우던 중 SIGKILL되어도 회수하고, 관문이 닫혀 있으면 보존, release는 사실대로 알린다', async t => {
  const f = fixture(t);
  assert.equal(await f.finish(f.cli('acquire', 'A', 'w', 's')), 0);
  const killAfterRm = f.hookWith(`rm() { command rm "$@"; case " $* " in *" $YW_HEAVY_EXEC_LOCK/owner.txt "*) builtin kill -9 $$ ;; esac; }`);
  const rel = f.cliEnv({ BASH_ENV: killAfterRm }, 'release', 'A');
  assert.equal((await rel.done).signal, 'SIGKILL');
  assert.deepEqual(readdirSync(f.x), []);
  writeFileSync(f.q, read(f.q) + 'OLD worker=w supervisor=o\n');
  const b = f.cliEnv({ YW_HEAVY_OWNERLESS_AGE: '0' }, 'acquire', 'B', 'w', 'other');
  await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(300);
  assert.equal(b.out, '', '관문이 닫혀 있으면 보존'); assert.ok(existsSync(f.x));
  const old = f.sync('release', 'OLD');
  assert.equal(old.status, 0); assert.equal(old.stdout, 'released OLD\n');
  assert.match(old.stderr, /owner 없는 실행 lock이 남아 있어 .*대기 줄만 지웠습니다/);
  // 관문이 열리면(A 줄은 owner가 없어 v2 실행 lock 회수와 무관) owner 없는 lock을 회수한다.
  assert.equal(f.sync('release', 'A').status, 0);
  assert.equal(await f.finish(b), 0);
  assert.match(f.log(), /reason=ownerless-stale/);

  const g = fixture(t);
  g.owner({ pid: 1, task: 'X', v: 2 });
  writeFileSync(join(g.x, 'extra'), '');
  writeFileSync(g.q, 'X worker=w supervisor=s\n');
  const stuck = g.sync('release', 'X');
  assert.equal(stuck.status, 1, '실행 lock을 지우지 못하면 1');
  assert.match(stuck.stderr, /실행 lock을 지우지 못했습니다.*대기 줄만 지웠습니다/);
  assert.equal(read(g.q), '');
});

test('상한 때문에 기다리는 동안 holder가 끝나면 등록하지 않고 종료 코드 3', async t => {
  const f = fixture(t);
  f.owner({ pid: 1, task: 'HOLD' });
  writeFileSync(f.q, 'A worker=w supervisor=S\nB worker=w supervisor=S\n');
  const s = f.live();
  await f.wait(() => procStart(s.pid), 'ps start');
  const c = f.cli('acquire', 'C', 'w', 'S', '--holder', String(s.pid));
  await f.wait(() => c.err.includes('대기 줄이 이미 2개'), 'cap message');
  s.kill('SIGKILL');
  assert.equal(await f.finish(c), 3); assert.match(c.err, /holder \d+가 끝나 대기를 그만둡니다/);
  assert.equal(await f.finish(f.cli('release', 'A')), 0);
  await pause(200);
  assert.doesNotMatch(read(f.q), /^C /m);
});

test('콜론 뒤 공백이 있는 owner JSON과 R1-heavy.py 형식 편집 lock도 읽는다', async t => {
  const f = fixture(t);
  mkdirSync(f.x); writeFileSync(join(f.x, 'owner.txt'), '{"pid": 1, "startedAt": "2026-10-31T00:00:00+00:00", "supervisor": "s", "task": "R1", "worker": "w", "cwd": "/"}\n');
  const same = f.cli('acquire', 'R1', 'w', 's');
  assert.equal(await f.finish(same, 1500), 3, '같은 ID가 차례를 가진 것으로 읽는다');
  const b = f.cli('acquire', 'B', 'w', 's');
  await f.wait(() => read(f.q).includes('B '), 'B enqueued'); await pause(300);
  assert.equal(b.out, '', '구형식(v 없음)이라 회수하지 않는다');
  assert.equal(f.sync('release', 'R1').status, 0);
  assert.equal(await f.finish(b), 0);

  const g = fixture(t);
  mkdirSync(g.e); writeFileSync(join(g.e, 'owner.txt'), `pid=${dead} task=R1-prep\n`);
  assert.equal(await g.finish(g.cli('acquire', 'A', 'w', 's')), 0);
  assert.match(g.log(), /reclaim kind=edit task=R1-prep pid=2147483647 start=- reason=legacy-edit-esrch/);
  const h = fixture(t);
  mkdirSync(h.e); writeFileSync(join(h.e, 'owner.txt'), 'pid=1 task=R1-prep\n');
  const w = h.cli('acquire', 'A', 'w', 's');
  await pause(300); assert.equal(w.out, ''); assert.match(h.sync('status').stdout, /편집 lock: 구형식 pid=1 task=R1-prep \(pid 1 unknown/);
});

// ---- v3: 모든 상태는 fixture 경로에만 기록한다 ----
function enable(f) {
  assert.equal(f.sync('pause').status, 0);
  assert.equal(f.sync('mode', 'round-robin').status, 0);
  assert.equal(f.sync('resume').status, 0);
}
const releaseLease = (f, lease) => f.sync('release', '--generation', lease.generation, '--token', lease.token, '--lease', lease.lease);
const events = f => read(f.env.YW_HEAVY_EVENTS).trim().split('\n').filter(Boolean).map(JSON.parse);
// 시간 상한은 정체를 감지하는 watchdog이다. polling 회귀는 실제 호출 인자로 판정한다.
function observeFastPolling(f) {
  const sleeps = join(f.dir, 'sleeps');
  f.env.YW_HEAVY_POLL = '30';
  f.env.YW_HEAVY_FAST_POLL = '.2'; // 운영 기본값. 여러 대기자의 과도한 .05초 경합을 피한다.
  f.env.BASH_ENV = f.hookWith(`sleep() {
    builtin printf '%s\\n' "$1" >> ${quote(sleeps)}
    case "$1" in 30) builtin printf 'unexpected 30-second poll\\n' >&2; exit 97;; esac
    /bin/sleep "$@"
  }`);
  return sleeps;
}
async function acquireLease(f, id = 'ROOT', sup = 'S', extra = {}) {
  const p = f.cliEnv(extra, 'acquire', id, 'w', sup, '--json', '--holder', String(process.pid));
  assert.equal(await f.finish(p), 0, p.err);
  return JSON.parse(p.out);
}

test('v3 capability는 읽기 전용, 기본 compat, 설치는 활성화하지 않는다', t => {
  const f = fixture(t), before = tree(f.dir);
  const cap = JSON.parse(f.sync('capabilities').stdout);
  assert.equal(cap.protocol, 3); assert.equal(cap.mode, 'compat'); assert.equal(cap.paused, false);
  assert.deepEqual(tree(f.dir), before);
  assert.equal(f.sync('acquire', 'X', 'w', 's', '--json').status, 4);
  assert.equal(f.sync('mode', 'round-robin').status, 4, 'pause 필요');
  enable(f);
  assert.equal(JSON.parse(f.sync('version').stdout).mode, 'round-robin');
});

test('v3 실제 v2 참여자·구형식 fixture가 남으면 전환 거절, FIFO 호환과 drain 후 롤백', async t => {
  const f = fixture(t);
  const v2 = fileURLToPath(new URL('./fixtures/yw-heavy-v2.sh', import.meta.url));
  const h = f.start([v2, 'acquire', 'H', 'w', 'H']);
  assert.equal(await f.finish(h), 0);
  const a = f.start([v2, 'acquire', 'A', 'w', 'S']);
  await f.wait(() => read(f.q).includes('A '));
  const b = f.cli('acquire', 'B', 'w', 'T');
  await f.wait(() => read(f.q).includes('B '));
  assert.equal(f.sync('pause').status, 0);
  assert.equal(f.sync('mode', 'round-robin').status, 4);
  assert.equal(f.sync('acquire', 'DENY', 'w', 'T').status, 4);
  assert.equal(f.sync('release', 'H').status, 0);
  assert.equal(await f.finish(a), 0); assert.equal(b.out, '');
  assert.equal(f.sync('mode', 'round-robin').status, 4);
  assert.equal(f.sync('release', 'A').status, 0);
  assert.equal(await f.finish(b), 0);
  assert.equal(f.sync('release', 'B').status, 0);
  const old = f.start([f.legacy(), 'acquire', 'OLD', 'w', 'old']);
  assert.equal(await f.finish(old), 0);
  assert.equal(f.sync('mode', 'round-robin').status, 4);
  assert.equal(f.sync('release', 'OLD').status, 0);
  assert.equal(f.sync('mode', 'round-robin').status, 0);
  assert.equal(f.sync('resume').status, 0);
  const lease = await acquireLease(f);
  assert.equal(f.sync('pause').status, 0);
  assert.equal(f.sync('mode', 'compat').status, 4);
  assert.equal(releaseLease(f, lease).status, 0);
  assert.equal(f.sync('mode', 'compat').status, 0);
  assert.equal(f.sync('resume').status, 0);
  assert.equal(await f.finish(f.cli('run', 'C', 'w', 's', '--', 'true')), 0);
  assert.equal(await f.finish(f.start([v2, 'run', 'V2', 'w', 's', '--', 'true'])), 0);
  assert.equal(read(f.q), ''); assert.equal(existsSync(f.x), false);
});

// #114: macOS tmp_cleaner는 매일 0시에 atime·mtime·ctime이 모두 3일 넘은 /tmp 파일을 지운다.
// APFS는 atime이 mtime보다 새로우면 읽어도 atime을 바꾸지 않으므로, 읽기만 하는 상태 파일은 3일 뒤 지워진다.
test('모드 전환은 이전·다음 모드와 주체를 기록에 남긴다', t => {
  const f = fixture(t); enable(f);
  assert.match(read(f.env.YW_HEAVY_LOG), /mode-change from=compat to=round-robin parent=\d+:\S+ by=\d+:-/);
});

test('v3 조상 재진입·token 재진입은 새 줄이 없고 중첩·중복·지연 해제는 바깥/다음 세대를 보존', async t => {
  const f = fixture(t); enable(f);
  const root = await acquireLease(f);
  assert.match(root.generation, /^[a-f0-9]{48}$/); assert.match(root.token, /^[a-f0-9]{48}$/);
  assert.notEqual(root.generation, root.token); assert.equal(root.borrowed, false);
  const ancestor = await acquireLease(f, 'ANCESTOR');
  const token = await acquireLease(f, 'TOKEN', 'T', { YW_HEAVY_GENERATION: root.generation, YW_HEAVY_TOKEN: root.token });
  for (const borrowed of [ancestor, token]) {
    assert.equal(borrowed.borrowed, true); assert.equal(borrowed.generation, root.generation);
    assert.notEqual(borrowed.lease, root.lease);
    assert.equal(read(f.q), '');
    for (let i = 0; i < 2; i++) assert.equal(releaseLease(f, borrowed).status, 0);
    assert.equal(JSON.parse(f.ownerText()).generation, root.generation);
  }
  assert.equal(f.sync('release', 'ROOT').status, 6);
  assert.equal(releaseLease(f, { ...root, token: 'wrong' }).status, 6);
  assert.equal(releaseLease(f, { ...root, lease: 'r-wrong' }).status, 6);
  assert.equal(releaseLease(f, root).status, 0);
  assert.equal(releaseLease(f, root).status, 0);
  const next = await acquireLease(f);
  assert.notEqual(root.generation, next.generation);
  assert.equal(releaseLease(f, root).status, 0);
  assert.equal(releaseLease(f, token).status, 0);
  assert.equal(JSON.parse(f.ownerText()).generation, next.generation);
  const stale = f.cliEnv({ YW_HEAVY_GENERATION: root.generation, YW_HEAVY_TOKEN: root.token }, 'acquire', 'STALE', 'w', 's', '--json');
  assert.equal(await f.finish(stale), 6);
  assert.equal(read(f.q), '');
  assert.equal(releaseLease(f, next).status, 0);
  const log = events(f);
  assert.deepEqual(log.map(e => e.event), ['enqueue', 'start', 'end', 'enqueue', 'start', 'end']);
  assert.deepEqual(log.map(e => e.peakRssBytes), [undefined, undefined, null, undefined, undefined, null]);
});

test('v3 run은 자식에게 token을 넘기고 직렬 중첩 run을 빌리며 실패 코드를 기록한다', async t => {
  const f = fixture(t); enable(f);
  const code = `test -n "$YW_HEAVY_TOKEN" && test -n "$YW_HEAVY_GENERATION" || exit 99
${quote(script)} run INNER w T -- /bin/sh -c 'exit 7'
rc=$?
test -d ${quote(f.x)} || exit 98
exit "$rc"`;
  const p = f.cli('run', 'OUTER', 'w', 'S', '--', '/bin/bash', '-c', code);
  assert.equal(await f.finish(p), 7, p.err);
  assert.equal(existsSync(f.x), false);
  const log = events(f);
  assert.deepEqual(log.map(e => e.event), ['enqueue', 'start', 'end']);
  assert.equal(log[2].exitCode, '7');
  assert.doesNotMatch(read(f.env.YW_HEAVY_EVENTS), /token|lease|YW_HEAVY|INNER|exit 7/);
});

const rssFile = f => readdirSync(f.dir).find(name => name.startsWith('q.rss.'));
const rssSampler = f => {
  const file = rssFile(f);
  if (!file) return 0;
  return Number(spawnSync('/usr/bin/pgrep', ['-f', file.replaceAll('.', '[.]')], { encoding: 'utf8' }).stdout.trim());
};
const processGone = pid => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } };

test('v3 run은 별도 세션의 자식 네 개를 합산하고 샘플러를 정리한다', async t => {
  const f = fixture(t); enable(f);
  f.env.YW_HEAVY_RSS_POLL = '.1';
  const bytes = 200 * 1024 * 1024;
  const worker = 'const mem = Buffer.alloc(Number(process.argv[1]), 0xa5); process.on("SIGTERM", () => process.exit(0)); console.log("worker", process.pid); setTimeout(() => process.exit(mem[0] === 0xa5 ? 0 : 1), 15000);';
  const launcher = `const { spawn } = require('node:child_process');
    const children = Array.from({ length: 4 }, () => spawn(process.execPath, ['-e', ...process.argv.slice(1)], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }));
    process.on('SIGTERM', () => children.forEach(child => child.kill('SIGTERM')));`;
  const shell = `"$@" & pid=$!
    read -r line
    kill "$pid"
    wait "$pid"
    printf '%s\n' "$line"
    echo child-finished >&2
    exit 23`;
  const p = f.cli('run', 'RSS', 'w', 'S', '--', '/bin/bash', '-c', shell, '_', process.execPath, '-e', launcher, worker, String(bytes));
  const workers = () => [...p.out.matchAll(/^worker (\d+)$/gm)].map(m => m[1]);
  try {
    await f.wait(() => workers().length === 4, '4 detached workers allocated');
    const sampler = rssSampler(f);
    assert.ok(sampler, 'sampler exists during run');
    const rows = spawnSync('/bin/ps', ['-o', 'pid=,pgid=,rss=', '-p', workers().join(',')], { encoding: 'utf8' })
      .stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
    assert.equal(rows.length, 4);
    assert.ok(rows.every(([pid, pgid, kib]) => pid === pgid && pgid !== p.pid && kib * 1024 >= bytes));
    const sum = rows.reduce((total, [, , kib]) => total + kib * 1024, 0);
    await f.wait(() => read(join(f.dir, rssFile(f))).trim().split('\n').some(line => Number(line) >= .95 * sum), 'combined RSS sampled', 3000);
    p.stdin.end('input\n');
    assert.equal(await f.finish(p), 23, p.err);
    assert.match(p.out, /\ninput\n$/);
    assert.match(p.err, /^yw-heavy: ACQUIRED RSS\nchild-finished\n$/);
    const end = events(f).find(e => e.event === 'end');
    assert.equal(end.exitCode, '23');
    assert.ok(Number.isSafeInteger(end.peakRssBytes) && end.peakRssBytes >= .95 * sum && end.peakRssBytes <= 1.15 * sum,
      `peak=${end.peakRssBytes}, worker sum=${sum}`);
    await f.wait(() => processGone(sampler) && !rssFile(f), 'sampler and sample file gone', 2000);
  } finally {
    for (const pid of workers()) { try { process.kill(Number(pid), 'SIGTERM'); } catch {} }
  }
});

test('v3 샘플러는 호출자 파이프를 닫고 명령의 FD 목록은 compat와 같다', async t => {
  const f = fixture(t);
  const start = () => f.start(['-c', 'exec 41<&0 42>&2; exec "$@"', '_', '/bin/bash', script, 'run', 'FD', 'w', 'S', '--',
    '/bin/bash', '-c', '/bin/ls /dev/fd; echo ready; read -r _']);
  const baseline = start();
  await f.wait(() => baseline.out.includes('ready'), 'compat command ready');
  baseline.stdin.end('done\n');
  assert.equal(await f.finish(baseline), 0, baseline.err);
  assert.match(baseline.out, /^41$/m);
  assert.match(baseline.out, /^42$/m);
  enable(f);
  const measured = start();
  await f.wait(() => measured.out.includes('ready'), 'round-robin command ready');
  assert.equal(measured.out, baseline.out);
  const sampler = rssSampler(f);
  assert.ok(sampler);
  let files;
  await f.wait(() => {
    files = spawnSync('/usr/sbin/lsof', ['-a', '-p', String(sampler), '-d', '0-255', '-Fn'], { encoding: 'utf8' }).stdout;
    return (files.match(/^n\/dev\/null$/gm) || []).length === 3;
  }, 'sampler standard FDs are /dev/null', 2000);
  assert.doesNotMatch(files, /^f(?:41|42|63)$/m);
  assert.doesNotMatch(files, /PIPE|unix/i);
  measured.stdin.end('done\n');
  assert.equal(await f.finish(measured), 0, measured.err);
});

test('yw-heavy만 SIGKILL해도 compat와 같은 대기 시간 안에 파이프 EOF가 오고 샘플러는 자발 종료한다', async t => {
  const f = fixture(t);
  f.env.YW_HEAVY_RSS_POLL = '4';
  async function killHolder() {
    const p = f.cli('run', 'EOF', 'w', 'S', '--', '/bin/sh', '-c', 'echo ready; /bin/sleep 1.2');
    await f.wait(() => p.out.includes('ready'), 'command ready');
    const sampler = rssSampler(f);
    process.kill(p.pid, 'SIGKILL');
    assert.equal(await f.finish(p, 2700), null, p.err);
    assert.equal(p.result.signal, 'SIGKILL');
    return sampler;
  }
  assert.equal(await killHolder(), 0);
  assert.equal(f.sync('reclaim').status, 0);
  enable(f);
  const sampler = await killHolder();
  assert.ok(sampler, 'round-robin sampler exists');
  await f.wait(() => processGone(sampler) && !rssFile(f), 'orphan sampler and sample file gone', 5000);
});

test('SIGSTOP된 샘플러도 run 해제와 종료를 지연시키지 않는다', async t => {
  const f = fixture(t); enable(f);
  f.env.YW_HEAVY_RSS_POLL = '.1';
  const p = await holding(f, 'STOP', 'S');
  await f.wait(() => rssFile(f) && read(join(f.dir, rssFile(f))).trim(), 'first sample');
  const sampler = rssSampler(f);
  assert.ok(sampler);
  process.kill(sampler, 'SIGSTOP');
  try {
    p.stdin.end('done\n');
    assert.equal(await f.finish(p, 2000), 0, p.err);
    assert.equal(existsSync(f.x), false);
    assert.ok(events(f).find(e => e.event === 'end').peakRssBytes > 0);
    await f.wait(() => processGone(sampler) && !rssFile(f), 'stopped sampler and sample file gone', 2000);
  } finally {
    if (!processGone(sampler)) process.kill(sampler, 'SIGCONT');
  }
});

test('v3 run은 표본 수집 중 그룹 TERM과 자식 SIGKILL의 종료 코드와 진단을 유지한다', async t => {
  const f = fixture(t); enable(f);
  const p = f.cli('run', 'TERM', 'w', 'S', '--', '/bin/sh', '-c',
    'trap "echo term" TERM; echo ready; /bin/sleep 5; read -r _; exit 23');
  await f.wait(() => p.out.includes('ready\n'), 'ready');
  process.kill(-p.pid, 'SIGTERM');
  await f.wait(() => p.out.includes('term\n'), 'target received TERM');
  assert.equal(JSON.parse(f.ownerText()).task, 'TERM');
  p.stdin.end('done\n');
  assert.equal(await f.finish(p), 143, p.err);
  const killed = f.cliEnv({ LC_ALL: 'C' }, 'run', 'KILL', 'w', 'S', '--', '/bin/sh', '-c', 'kill -KILL $$');
  assert.equal(await f.finish(killed), 137, killed.err);
  assert.match(killed.err, /Killed: 9/);
  const ends = events(f).filter(e => e.event === 'end');
  assert.deepEqual(ends.map(e => [e.exitCode, e.signal]), [['23', 'TERM'], ['137', 'unknown']]);
});

test('v3 run은 표본이 없으면 null을 남긴다', async t => {
  const f = fixture(t); enable(f);
  assert.equal(f.sync('run', 'RSS-NULL', 'w', 'S', '--', ':').status, 0);
  assert.equal(events(f).find(e => e.event === 'end').peakRssBytes, null);
});

test('v3 run은 호출자가 무시한 HUP, INT, TERM, QUIT을 명령에 물려준다', async t => {
  const f = fixture(t); enable(f);
  for (const signal of ['HUP', 'INT', 'TERM', 'QUIT']) {
    const p = f.start(['-c', `trap '' ${signal}; exec "$@"`, '_', '/bin/bash', script, 'run', signal, 'w', 'S', '--',
      '/bin/sh', '-c', 'kill -s "$1" "$$"; echo survived', '_', signal]);
    assert.equal(await f.finish(p), 0, `${signal}: ${p.err}`);
    assert.equal(p.out, 'survived\n', signal);
  }
});

test('v3 run은 env -i 환경과 잘못된 shebang을 기존 compat 실행과 같은 방식으로 전달한다', async t => {
  const f = fixture(t);
  f.env.BASH_ENV = f.hookWith('sample_exported() { :; }; export -f sample_exported');
  const clean = Object.entries(f.env).filter(([k]) => statePaths.includes(k) || ['HOME', 'PATH', 'XDG_CONFIG_HOME', 'BASH_ENV'].includes(k))
    .map(([k, v]) => `${k}=${v}`);
  clean.push('dash-name=kept', 'ARGV0=kept', 'USERNAME=kept', 'IFS=custom', 'OSTYPE=custom');
  const bad = join(f.dir, 'bad-shebang');
  writeFileSync(bad, `#!${join(f.dir, 'missing')}\n`, { mode: 0o700 });
  async function environment() {
    const p = f.start(['-c', 'exec /usr/bin/env -i "$@"', '_', ...clean, '/bin/bash', script, 'run', 'ENV', 'w', 'S', '--', '/usr/bin/env']);
    assert.equal(await f.finish(p), 0, p.err);
    return p.out.split('\n').filter(line => !/^YW_HEAVY_(GENERATION|TOKEN)=/.test(line)).sort();
  }
  const compat = await environment();
  assert.ok(compat.includes('dash-name=kept'));
  assert.ok(compat.some(line => line.startsWith('sample_exported=') || line.startsWith('BASH_FUNC_sample_exported')));
  assert.equal(f.sync('run', 'BAD', 'w', 'S', '--', bad).status, 126);
  enable(f);
  assert.deepEqual(await environment(), compat);
  const failed = f.sync('run', 'BAD', 'w', 'S', '--', bad);
  assert.equal(failed.status, 126, failed.stderr);
  assert.match(failed.stderr, /bad interpreter/);
});

async function holding(f, id = 'H', sup = 'H', extra = {}) {
  const p = f.cliEnv(extra, 'run', id, 'w', sup, '--', '/bin/sh', '-c', 'echo ready; read line');
  await f.wait(() => p.out.includes('ready'), 'holder ready');
  return p;
}

test('v3 모드 파일이 사라져도 v3 대기·실행이 있으면 round-robin을 유지하고 대기자가 복원한다', async t => {
  const f = fixture(t); enable(f);
  const h = await holding(f);
  const root = JSON.parse(f.ownerText());
  const waiter = f.cli('acquire', 'W', 'w', 'S', '--json');
  await f.wait(() => read(f.q).includes('W '), 'W enqueued');
  rmSync(`${f.q}.mode`);
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'round-robin');
  const nested = await acquireLease(f, 'NESTED', 'T', { YW_HEAVY_GENERATION: root.generation, YW_HEAVY_TOKEN: root.token });
  assert.equal(nested.borrowed, true);
  assert.equal(releaseLease(f, nested).status, 0);
  await f.wait(() => read(`${f.q}.mode`).trim() === 'round-robin', 'mode restored');
  assert.match(read(f.env.YW_HEAVY_LOG), /mode-restore from=missing to=round-robin/);
  assert.equal(waiter.result, undefined, `대기자는 계속 기다린다: ${waiter.err}`);
  h.stdin.end('done\n'); assert.equal(await f.finish(h), 0);
  assert.equal(await f.finish(waiter), 0, waiter.err);
  const lease = JSON.parse(waiter.out);
  assert.equal(lease.requestId, 'W');
  assert.equal(releaseLease(f, lease).status, 0);
  // v3 대기·실행이 없으면 모드 파일이 없을 때 기존처럼 compat이다.
  rmSync(`${f.q}.mode`);
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'compat');
  assert.equal(f.sync('acquire', 'X', 'w', 's', '--json').status, 4);
});

const old5d = () => new Date(Date.now() - 5 * 86400e3);
const fresh = p => Date.now() - statSync(p).mtimeMs < 3600e3;
test('v3 상태 파일·큐 본문·owner는 잠금을 잡을 때 mtime을 갱신해 /tmp 정리 대상이 되지 않는다', async t => {
  const f = fixture(t); enable(f);
  const h = await holding(f);
  const waiter = f.cli('acquire', 'W', 'w', 'S', '--json');
  await f.wait(() => read(f.q).includes('W '), 'W enqueued');
  assert.equal(f.sync('pause').status, 0);
  writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
  const kept = [f.q, join(f.x, 'owner.txt'), `${f.q}.mode`, `${f.q}.paused`, `${f.q}.rotation`, f.env.YW_HEAVY_FLOCK,
    f.env.YW_HEAVY_NO_RECLAIM, f.env.YW_HEAVY_EVENTS];
  for (const p of kept) utimesSync(p, old5d(), old5d());
  assert.equal(f.sync('reclaim').status, 0);
  for (const p of kept) assert.ok(fresh(p), `${p} mtime 갱신`);
  assert.equal(read(`${f.q}.mode`).trim(), 'round-robin');
  h.stdin.end('done\n'); assert.equal(await f.finish(h), 0);
  assert.equal(await f.finish(waiter), 0, waiter.err);
});

test('대기자 없는 장기 run도 실행 중에 큐 본문·owner·모드 파일의 mtime을 갱신한다', async t => {
  const f = fixture(t); enable(f);
  f.env.YW_HEAVY_KEEP_EVERY = '.2'; f.env.YW_HEAVY_KEEP_CHECK = '.2';
  const h = await holding(f);
  const kept = [f.q, join(f.x, 'owner.txt'), `${f.q}.mode`, f.env.YW_HEAVY_FLOCK];
  for (const p of kept) utimesSync(p, old5d(), old5d());
  await f.wait(() => kept.every(fresh), 'run 중 갱신', 5000);
  h.stdin.end('done\n'); assert.equal(await f.finish(h), 0);
});

test('모드 파일이 있어도 읽지 못하면 없는 것과 같이 v3 흔적으로 판단하고 되살린다', async t => {
  const f = fixture(t); enable(f);
  const h = await holding(f);
  const waiter = f.cli('acquire', 'W', 'w', 'S', '--json');
  await f.wait(() => read(f.q).includes('W '), 'W enqueued');
  const mode = `${f.q}.mode`;
  spawnSync('/bin/chmod', ['000', mode]);
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'round-robin');
  await f.wait(() => { try { return readFileSync(mode, 'utf8').trim() === 'round-robin'; } catch { return false; } }, 'mode restored');
  assert.equal(waiter.result, undefined, `대기자는 계속 기다린다: ${waiter.err}`);
  h.stdin.end('done\n'); assert.equal(await f.finish(h), 0);
  assert.equal(await f.finish(waiter), 0, waiter.err);
});

test('모드 전환에서 순환 파일을 지우지 못하면 실패 코드를 그대로 돌려준다', t => {
  const f = fixture(t);
  mkdirSync(`${f.q}.rotation`); writeFileSync(join(`${f.q}.rotation`, 'x'), '');
  assert.equal(f.sync('pause').status, 0);
  assert.equal(f.sync('mode', 'round-robin').status, 1);
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'compat', '기존 모드 유지');
  assert.equal(existsSync(`${f.q}.mode`), false);
  assert.doesNotMatch(read(f.env.YW_HEAVY_LOG), /mode-change/);
});

for (const mode of ['compat', 'round-robin']) {
  test(`run 갱신 프로세스 (${mode})는 run이 SIGKILL되면 갱신 주기와 상관없이 곧 끝난다`, async t => {
    const f = fixture(t);
    if (mode === 'round-robin') enable(f);
    f.env.YW_HEAVY_KEEP_CHECK = '.2'; // 갱신 주기는 기본 3600초 그대로
    const h = await holding(f, 'H', 'H');
    const kids = pid => spawnSync('/usr/bin/pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);
    const comm = pid => spawnSync('ps', ['-o', 'ucomm=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
    let keeper = [];
    // 명령 /bin/sh도 bash로 보이므로 sleep 자식이 있는 bash가 갱신 프로세스다.
    await f.wait(() => { keeper = kids(h.pid).filter(p => comm(p) === 'bash' && kids(p).some(c => comm(c) === 'sleep')); return keeper.length === 1; }, 'keeper와 sleep', 5000);
    const procs = [keeper[0], ...kids(keeper[0])];
    process.kill(h.pid, 'SIGKILL');
    const gone = p => { try { process.kill(p, 0); return false; } catch (e) { return e.code === 'ESRCH'; } };
    await f.wait(() => procs.every(gone), `갱신 셸·sleep 종료 ${procs}`, 3000);
  });
}

test('모드 경로가 FIFO여도 읽다가 멈추지 않고 v3 흔적으로 판단해 되살린다', async t => {
  const f = fixture(t); enable(f);
  const h = await holding(f);
  const mode = `${f.q}.mode`;
  rmSync(mode); spawnSync('/usr/bin/mkfifo', [mode]);
  const cap = spawnSync('/bin/bash', [script, 'capabilities'], { env: f.env, encoding: 'utf8', timeout: 5000 });
  assert.equal(cap.status, 0, 'capabilities가 멈추지 않는다');
  assert.equal(JSON.parse(cap.stdout).mode, 'round-robin');
  const waiter = f.cli('acquire', 'W', 'w', 'S', '--json');
  await f.wait(() => statSync(mode).isFile() && read(mode).trim() === 'round-robin', 'mode restored', 5000);
  h.stdin.end('done\n'); assert.equal(await f.finish(h), 0);
  assert.equal(await f.finish(waiter, 5000), 0, waiter.err);
});

test('status는 로그 tail과 상관없이 마지막 모드 변경을 항상 보인다', t => {
  const f = fixture(t);
  assert.match(f.sync('status').stdout, /^마지막 모드 변경: 기록 없음$/m);
  enable(f);
  for (let i = 0; i < 10; i++) writeFileSync(f.env.YW_HEAVY_LOG, `2026-01-01T00:00:0${i % 10}Z reclaim kind=line task=T${i}\n`, { flag: 'a' });
  assert.match(f.sync('status').stdout, /^마지막 모드 변경: \S+Z compat→round-robin 주체 parent=\d+:\S+ \(mode-change\)$/m);
  rmSync(`${f.q}.mode`);
  const h = f.sync('pause'); assert.equal(h.status, 0);
  assert.match(f.sync('status').stdout, /^마지막 모드 변경: \S+Z compat→round-robin /m);
});

test('잠금을 기다리는 동안 flock 경로가 다시 만들어지면 새 inode에서 다시 잠근다', async t => {
  const f = fixture(t);
  const order = join(f.dir, 'order'), fl = f.env.YW_HEAVY_FLOCK;
  const h1 = f.start(['-c', `exec /usr/bin/lockf -k ${quote(fl)} /bin/sh -c 'echo held; read _'`]);
  await f.wait(() => h1.out.includes('held'), 'old inode held');
  const p = f.cli('run', 'A', 'w', 's', '--', '/bin/sh', '-c', `echo A >> ${quote(order)}`);
  await pause(400);
  rmSync(fl);
  const h2 = f.start(['-c', `exec /usr/bin/lockf -k ${quote(fl)} /bin/sh -c 'echo H2start >> ${quote(order)}; echo held; read _; echo H2end >> ${quote(order)}'`]);
  await f.wait(() => h2.out.includes('held'), 'new inode held');
  h1.stdin.end('\n'); assert.equal(await f.finish(h1), 0);
  await pause(1500);
  assert.doesNotMatch(read(order), /A/, '새 inode를 쥔 쪽과 겹치지 않는다');
  h2.stdin.end('\n'); assert.equal(await f.finish(h2), 0);
  assert.equal(await f.finish(p), 0, p.err);
  assert.equal(read(order), 'H2start\nH2end\nA\n');
});

test('v3 무관한 프로세스는 빌리지 않고 대기, TERM 취소와 만료 token 거절', async t => {
  const f = fixture(t); enable(f);
  const h = await holding(f);
  const root = JSON.parse(f.ownerText());
  const waiter = f.cli('acquire', 'OTHER', 'w', 'S', '--json');
  await f.wait(() => read(f.q).includes('OTHER '));
  assert.equal(waiter.out, '');
  waiter.kill('SIGTERM'); assert.equal(await f.finish(waiter), 143);
  assert.equal(JSON.parse(f.ownerText()).generation, root.generation);
  const borrowed = await acquireLease(f, 'TOKEN', 'T', { YW_HEAVY_GENERATION: root.generation, YW_HEAVY_TOKEN: root.token });
  assert.equal(borrowed.borrowed, true);
  assert.equal(releaseLease(f, borrowed).status, 0);
  h.stdin.end('done\n'); assert.equal(await f.finish(h), 0);
  const stale = f.cliEnv({ YW_HEAVY_GENERATION: root.generation, YW_HEAVY_TOKEN: root.token }, 'acquire', 'OLD', 'w', 'S', '--json');
  assert.equal(await f.finish(stale), 6);
  assert.equal(read(f.q), '');
  const cancel = events(f).find(e => e.event === 'cancel');
  assert.equal(cancel.requestId, 'OTHER'); assert.equal(cancel.signal, 'TERM');
});

test('v3 PID 재사용은 token 거절·회수, ps 실패는 token 거절·owner 보존', async t => {
  for (const failPs of [false, true]) {
    const f = fixture(t); enable(f);
    const holder = f.live();
    f.owner({ v: 3, task: 'OLD', supervisor: 'O', holder: holder.pid, holderStart: 'Thu_Jan_1_00:00:00_1970', generation: 'old', token: 'secret', lease: 'r-old', queued: 1, started: 2 });
    const bin = join(f.dir, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\ncase "$*" in *'${holder.pid}') exit 1;; esac\nexec /bin/ps "$@"\n`, { mode: 0o755 });
    const extra = failPs ? { PATH: `${bin}:${process.env.PATH}` } : {};
    const token = f.cliEnv({ ...extra, YW_HEAVY_GENERATION: 'old', YW_HEAVY_TOKEN: 'secret' }, 'acquire', 'TOKEN', 'w', 'S', '--json');
    assert.equal(await f.finish(token), 6, token.err);
    const other = f.cliEnv(extra, 'run', 'NEW', 'w', 'S', '--', 'true');
    if (failPs) {
      await f.wait(() => read(f.q).includes('NEW ')); await pause(200);
      assert.equal(JSON.parse(f.ownerText()).task, 'OLD'); assert.equal(other.result, undefined);
      other.kill('SIGTERM'); assert.equal(await f.finish(other), 143);
    } else {
      assert.equal(await f.finish(other), 0, other.err);
      assert.equal(events(f).find(e => e.event === 'reclaim').requestId, 'OLD');
    }
  }
});

test('v3 감독자 순환·감독자 내 FIFO·재시도 순서, 2줄 초과 즉시 등록, 30초 poll 없이 인계', async t => {
  const f = fixture(t); enable(f);
  const sleeps = observeFastPolling(f);
  const h = await holding(f, 'A0', 'A');
  const order = join(f.dir, 'order'), inside = join(f.dir, 'inside'), overlaps = join(f.dir, 'overlaps');
  const start = (id, sup) => f.cli('run', id, 'w', sup, '--', '/bin/sh', '-c',
    `mkdir ${quote(inside)} || { echo ${id} >> ${quote(overlaps)}; exit 90; }; echo ${id} >> ${quote(order)}; /bin/sleep .05; rmdir ${quote(inside)}`);
  const a1 = start('A1', 'A'); await f.wait(() => read(f.q).includes('A1 '), 'A1 enqueued');
  const a2 = start('A2', 'A'); await f.wait(() => read(f.q).includes('A2 '), 'A2 enqueued');
  const a3 = start('A3', 'A'); await f.wait(() => read(f.q).includes('A3 '), 'A3 enqueued');
  const b1 = start('B1', 'B'); await f.wait(() => read(f.q).includes('B1 '), 'B1 enqueued');
  const b2 = start('B2', 'B'); await f.wait(() => read(f.q).includes('B2 '), 'B2 enqueued');
  const c1 = start('C1', 'C'); await f.wait(() => read(f.q).includes('C1 '), 'C1 enqueued');
  const original = read(f.q).split('\n').find(l => l.startsWith('A2 '));
  const retry = start('A2', 'A');
  assert.equal(await f.finish(a2), 3);
  const current = read(f.q).split('\n').find(l => l.startsWith('A2 '));
  assert.deepEqual(current.split(' ').filter(v => !/^(pid|start)=/.test(v)).sort(), original.split(' ').filter(v => !/^(pid|start)=/.test(v)).sort());
  h.stdin.end('done\n');
  for (const p of [h, a1, retry, a3, b1, b2, c1]) assert.equal(await f.finish(p), 0, p.err);
  assert.ok(read(sleeps).trim(), '실제로 polling하며 대기했다');
  assert.doesNotMatch(read(sleeps), /^30$/m, '느린 poll 경로를 호출하지 않는다');
  assert.deepEqual(read(order).trim().split('\n'), ['B1', 'C1', 'A1', 'B2', 'A2', 'A3']);
  assert.equal(read(overlaps), '', '동시 heavy 실행은 최대 1개');
  assert.equal(read(f.q).trim(), '', '모든 대기자가 최종 완료');
  assert.equal(existsSync(f.x), false, '마지막 release까지 완료');
  const log = events(f);
  assert.equal(log.filter(e => e.event === 'enqueue' && e.requestId === 'A2').length, 1);
  assert.equal(log.filter(e => e.event === 'start').length, 7);
});

test('v3 감독자·전체 pending 한도는 사유와 함께 즉시 거절하고 재시도는 허용', async t => {
  // holder를 끝까지 보유하므로 거절은 슬롯 반환 없이 완료되어야 한다.
  const f = fixture(t); enable(f);
  f.env.YW_HEAVY_MAX_PENDING_SUPERVISOR = '2'; f.env.YW_HEAVY_MAX_PENDING = '3';
  await holding(f);
  const a = f.cli('run', 'A', 'w', 'A', '--', 'true'); await f.wait(() => read(f.q).includes('A '));
  f.cli('run', 'B', 'w', 'A', '--', 'true'); await f.wait(() => read(f.q).includes('B '));
  const denied = f.cli('run', 'C', 'w', 'A', '--', 'true');
  assert.equal(await f.finish(denied), 5); assert.match(denied.err, /supervisor=2\/2/);
  f.cli('run', 'D', 'w', 'B', '--', 'true'); await f.wait(() => read(f.q).includes('D '));
  const full = f.cli('run', 'E', 'w', 'C', '--', 'true');
  assert.equal(await f.finish(full), 5); assert.match(full.err, /total=3\/3/);
  const retry = f.cli('run', 'A', 'w', 'A', '--', 'true');
  assert.equal(await f.finish(a), 3); assert.equal(retry.result, undefined);
  assert.deepEqual(read(f.q).trim().split('\n').map(l => l.split(' ')[0]).sort(), ['A', 'B', 'D'], '거절된 요청은 등록하지 않고 재시도는 기존 줄을 이어받는다');
});

test('v3 종료·실패·취소·회수 기록 구분, TERM은 자식 종료까지 보유, 비밀 인자·환경·token은 기록하지 않음', async t => {
  const f = fixture(t); enable(f);
  const p = f.cliEnv({ TOP_SECRET: 'do-not-log-env' }, 'run', 'R', 'w', 'S', '--', '/bin/sh', '-c', 'echo ready; /bin/sleep .5; exit 9', 'do-not-log-argv');
  await f.wait(() => p.out.includes('ready'));
  const owner = JSON.parse(f.ownerText());
  p.kill('SIGTERM'); await pause(100); assert.equal(existsSync(f.x), true);
  assert.equal(await f.finish(p), 143);
  const end = events(f).find(e => e.event === 'end');
  assert.equal(end.exitCode, '9'); assert.equal(end.signal, 'TERM');
  assert.ok(end.waitSeconds >= 0); assert.ok(end.heldSeconds >= 0);
  const victim = await holding(f, 'K', 'K');
  victim.kill('SIGKILL'); await f.finish(victim);
  const next = f.cli('run', 'NEXT', 'w', 'T', '--', 'true');
  assert.equal(await f.finish(next), 0);
  assert.equal(events(f).find(e => e.event === 'reclaim').requestId, 'K');
  const text = read(f.env.YW_HEAVY_EVENTS) + f.log();
  for (const secret of [owner.token, owner.lease, 'do-not-log-env', 'do-not-log-argv', 'TOP_SECRET', 'sleep .5']) assert.ok(!text.includes(secret), secret);
});

test('v3 pause 중 확정 사망 항목만 reclaim해 drain, unknown·no-reclaim·다른 파일은 보존', async t => {
  const f = fixture(t); enable(f);
  const victim = await holding(f);
  const w = f.cli('run', 'WAIT', 'w', 'S', '--', 'true');
  await f.wait(() => read(f.q).includes('WAIT '));
  assert.equal(f.sync('pause').status, 0);
  // 대기자부터 kill하여 자동 회수가 먼저 실행되는 경합을 막는다.
  w.kill('SIGKILL'); await f.finish(w);
  victim.kill('SIGKILL'); await f.finish(victim);
  const owner = f.ownerText();
  writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
  assert.equal(f.sync('reclaim').status, 0);
  assert.equal(f.ownerText(), owner); assert.match(read(f.q), /^WAIT /);
  rmSync(f.env.YW_HEAVY_NO_RECLAIM);
  writeFileSync(join(f.x, 'foreign'), '');
  assert.equal(f.sync('reclaim').status, 0);
  assert.equal(f.ownerText(), owner, '예상하지 않은 내용이 있으면 owner도 보존한다');
  rmSync(join(f.x, 'foreign'));
  assert.equal(f.sync('reclaim').status, 0);
  assert.equal(existsSync(f.x), false); assert.equal(read(f.q), '');
  assert.equal(events(f).filter(e => e.event === 'reclaim').length, 2);
  assert.equal(f.sync('mode', 'compat').status, 0);
});

test('v3 취소로 빈 감독자는 다시 제출할 때 순환 끝에 붙고 status는 token 없이 읽기 전용', async t => {
  const f = fixture(t); enable(f);
  const h = await holding(f);
  const owner = JSON.parse(f.ownerText());
  const before = tree(f.dir), status = f.sync('status');
  assert.equal(status.status, 0); assert.deepEqual(tree(f.dir), before);
  assert.ok(!status.stdout.includes(owner.token)); assert.ok(!status.stdout.includes(owner.lease));
  assert.equal(lstatSync(f.x).mode & 0o777, 0o700);
  assert.equal(lstatSync(join(f.x, 'owner.txt')).mode & 0o777, 0o600);
  assert.equal(lstatSync(f.env.YW_HEAVY_EVENTS).mode & 0o777, 0o600);
  const b = f.cli('run', 'B', 'w', 'B', '--', 'true'); await f.wait(() => read(f.q).includes('B '));
  const c = f.cli('run', 'C', 'w', 'C', '--', 'true'); await f.wait(() => read(f.q).includes('C '));
  b.kill('SIGTERM'); assert.equal(await f.finish(b), 143);
  const b2 = f.cli('run', 'B2', 'w', 'B', '--', 'true'); await f.wait(() => read(f.q).includes('B2 '));
  await f.wait(() => read(f.q + '.rotation').trim().split('\n').join(',') === 'H,C,B', 'B rejoins rotation tail');
  assert.deepEqual(read(f.q + '.rotation').trim().split('\n'), ['H', 'C', 'B']);
  h.stdin.end('done\n');
  for (const p of [h, c, b2]) assert.equal(await f.finish(p), 0);
  assert.deepEqual(events(f).filter(e => e.event === 'start').map(e => e.requestId), ['H', 'C', 'B2']);
});

// ---- PR #40 1차 리뷰: 중간 SIGKILL 복구와 실행 환경 보존 ----
test('R1-ownerless: v3 owner 쓰기 직전 SIGKILL 후 빈 owner 회수·오류 전파·롤백', async t => {
  for (const point of ['printf', 'mkdir']) {
    const f = fixture(t); enable(f);
    const hook = f.hookWith(point === 'mkdir'
      ? 'mkdir() { command mkdir "$@" || return; [ "$1" = "$YW_HEAVY_EXEC_LOCK" ] && builtin kill -9 $$; return 0; }'
      : 'printf() { case "${2:-}" in \'{"v":3,\'*) builtin kill -9 $$;; esac; builtin printf "$@"; }');
    const crash = f.cliEnv({ BASH_ENV: hook }, 'run', 'CRASH', 'w', 'S', '--', 'true');
    assert.equal((await crash.done).signal, 'SIGKILL', JSON.stringify(crash.result) + crash.err);
    assert.ok(existsSync(f.x));
    assert.equal(existsSync(join(f.x, 'owner.txt')), point === 'printf');
    assert.equal(read(join(f.x, 'owner.txt')), '');
    f.env.YW_HEAVY_OWNERLESS_AGE = '3600';
    assert.equal(f.sync('reclaim').status, 0); assert.ok(existsSync(f.x), '최근 lock은 보존');
    f.env.YW_HEAVY_OWNERLESS_AGE = '0';
    writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
    assert.equal(f.sync('reclaim').status, 0); assert.ok(existsSync(f.x), 'no-reclaim이면 보존');
    rmSync(f.env.YW_HEAVY_NO_RECLAIM);
    writeFileSync(f.q, read(f.q) + 'OLD worker=w supervisor=old\n');
    assert.equal(f.sync('reclaim').status, 0); assert.ok(existsSync(f.x), '구형식 줄이 있으면 보존');
    writeFileSync(f.q, ''); // 종료가 확인된 격리 fixture 항목만 제거한다.
    const failRmdir = f.hookWith('rmdir() { [ "$1" != "$YW_HEAVY_EXEC_LOCK" ] || return 1; command rmdir "$@"; }');
    const failed = f.cliEnv({ BASH_ENV: failRmdir }, 'reclaim');
    assert.equal(await f.finish(failed), 1, '시도한 회수가 실패하면 성공이라고 하지 않는다');
    assert.ok(existsSync(f.x));
    assert.equal(f.sync('reclaim').status, 0); assert.equal(existsSync(f.x), false);
    assert.match(f.log(), /reason=ownerless-stale/);
    assert.equal(await f.finish(f.cli('run', 'NEXT', 'w', 'T', '--', 'true')), 0);
    assert.equal(f.sync('pause').status, 0);
    assert.equal(f.sync('mode', 'compat').status, 0);
  }
});

test('R2-ring: 큐·순환 목록 mv 사이 SIGKILL 후 재시도는 원래 세대·FIFO로 진행', async t => {
  for (const point of ['queue', 'rotation']) {
    const f = fixture(t); enable(f);
    writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
    const h = await holding(f);
    const first = f.cli('run', 'FIRST', 'w', 'B', '--', 'true');
    await f.wait(() => read(f.q + '.rotation').includes('B\n'));
    const hook = f.hookWith(`mv() {
      command mv "$@" || return
      case "$3" in
        "$YW_HEAVY_QUEUE"${point === 'rotation' ? '.rotation' : ''})
          ${point === 'rotation' ? 'grep -q "^S$" "$3" || return 0' : ':'}
          command cp "$YW_HEAVY_QUEUE.rotation" "$YW_HEAVY_QUEUE.crash-ring"
          builtin kill -9 $$ ;;
      esac
      return 0
    }`);
    const crash = f.cliEnv({ BASH_ENV: hook }, 'run', 'RETRY', 'w', 'S', '--', 'true');
    assert.equal((await crash.done).signal, 'SIGKILL', JSON.stringify(crash.result) + crash.err);
    const original = read(f.q).split('\n').find(l => l.startsWith('RETRY '));
    assert.ok(original);
    if (point === 'queue') assert.ok(!read(f.q + '.crash-ring').includes('S\n'));
    const retry = f.cli('run', 'RETRY', 'w', 'S', '--', 'true');
    await f.wait(() => new RegExp(`^RETRY .* pid=${retry.pid} `, 'm').test(read(f.q)), 'retry took over');
    const current = read(f.q).split('\n').find(l => l.startsWith('RETRY '));
    assert.deepEqual(current.split(' ').filter(v => !/^(pid|start)=/.test(v)).sort(), original.split(' ').filter(v => !/^(pid|start)=/.test(v)).sort());
    await f.wait(() => read(f.q + '.rotation').trim() === 'H\nB\nS', 'missing supervisor repaired at tail');
    h.stdin.end('done\n');
    for (const p of [h, first, retry]) assert.equal(await f.finish(p), 0, p.err);
    assert.deepEqual(events(f).filter(e => e.event === 'start').map(e => e.requestId), ['H', 'FIRST', 'RETRY']);
  }
});

test('R2-ring-drop: 취소의 큐 삭제 직후 SIGKILL된 감독자는 재등록 시 끝에 붙는다', async t => {
  const f = fixture(t); enable(f);
  const h = await holding(f);
  const hook = f.hookWith(`mv() {
    command mv "$@" || return
    if [ "$3" = "$YW_HEAVY_QUEUE" ] && ! grep -q '^CANCEL ' "$3"; then
      command cp "$YW_HEAVY_QUEUE.rotation" "$YW_HEAVY_QUEUE.crash-ring"
      builtin kill -9 $$
    fi
    return 0
  }`);
  const cancelled = f.cliEnv({ BASH_ENV: hook }, 'run', 'CANCEL', 'w', 'S', '--', 'true');
  await f.wait(() => read(f.q + '.rotation').includes('S\n'));
  const b = f.cli('run', 'B', 'w', 'B', '--', 'true');
  await f.wait(() => read(f.q + '.rotation').includes('B\n'));
  cancelled.kill('SIGTERM'); assert.equal((await cancelled.done).signal, 'SIGKILL');
  assert.doesNotMatch(read(f.q), /^CANCEL /m);
  assert.equal(read(f.q + '.crash-ring').trim(), 'H\nS\nB', '큐 삭제 직후의 순환 목록에 남아 있다');
  const retry = f.cli('run', 'REJOIN', 'w', 'S', '--', 'true');
  await f.wait(() => read(f.q + '.rotation').trim() === 'H\nB\nS', 'stale supervisor removed before rejoin');
  h.stdin.end('done\n');
  for (const p of [h, b, retry]) assert.equal(await f.finish(p), 0);
});

test('R3-umask: v3 run은 호출자 umask와 명령의 생성 권한을 호환 모드처럼 보존', async t => {
  const f = fixture(t);
  for (const mask of ['0022', '0002', '0077']) {
    f.env.BASH_ENV = f.hookWith(`umask ${mask}`);
    for (const mode of ['compat', 'round-robin']) {
      if (mode === 'round-robin') enable(f);
      const file = join(f.dir, `${mask}-${mode}-file`), dir = join(f.dir, `${mask}-${mode}-dir`);
      const p = f.cli('run', 'MASK', 'w', 'S', '--', '/bin/sh', '-c', 'umask; : > "$1"; mkdir "$2"', '_', file, dir);
      assert.equal(await f.finish(p), 0, p.err);
      assert.equal(parseInt(p.out.trim(), 8), parseInt(mask, 8));
      assert.equal(lstatSync(file).mode & 0o777, 0o666 & ~parseInt(mask, 8));
      assert.equal(lstatSync(dir).mode & 0o777, 0o777 & ~parseInt(mask, 8));
    }
    assert.equal(f.sync('pause').status, 0); assert.equal(f.sync('mode', 'compat').status, 0); assert.equal(f.sync('resume').status, 0);
  }
  assert.equal(lstatSync(f.env.YW_HEAVY_EVENTS).mode & 0o777, 0o600);
});

test('R4-handoff: 30초 sleep 치환 없이 해제 뒤 다음 요청이 짧게 인계', async t => {
  const f = fixture(t); enable(f);
  const sleeps = observeFastPolling(f);
  const h = await holding(f);
  const next = f.cli('run', 'NEXT', 'w', 'S', '--', 'true');
  await f.wait(() => read(sleeps).trim(), 'waiter entered real sleep');
  assert.doesNotMatch(read(sleeps), /^30$/m, '해제를 기다리는 중에도 30초 poll을 쓰지 않는다');
  h.stdin.end('done\n');
  assert.equal(await f.finish(h), 0);
  assert.equal(await f.finish(next), 0);
  assert.doesNotMatch(read(sleeps), /^30$/m, '실제 대기 호출도 fast poll이어야 한다');
});

test('R5-no-reclaim: 취소 큐 삭제 직후 SIGKILL된 감독자는 다른 대기자 복구 없이 재등록해도 끝에 붙는다', async t => {
  const f = fixture(t); enable(f);
  writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
  const h = await holding(f);
  const owner = f.ownerText();
  const killAfterDrop = f.hookWith(`mv() {
    command mv "$@" || return
    if [ "$3" = "$YW_HEAVY_QUEUE" ] && ! grep -q '^CANCEL ' "$3"; then builtin kill -9 $$; fi
    return 0
  }`);
  const cancelled = f.cliEnv({ BASH_ENV: killAfterDrop }, 'run', 'CANCEL', 'w', 'S', '--', 'true');
  await f.wait(() => read(f.q + '.rotation').includes('S\n'), 'S registered');
  // B가 편집 잠금 밖에서 대기하게 해 재등록 전에 다른 대기자가 ring을 복구할 가능성을 없앤다.
  const blockB = f.hookWith(`sleep() {
    # 등록 전 lock_queue의 backoff는 그대로 진행하고, 등록 후 fast poll에서만 멈춘다.
    if [ "$1" != "$YW_HEAVY_FAST_POLL" ]; then /bin/sleep "$@"; return; fi
    : > "$YW_HEAVY_QUEUE.b-sleep"
    while [ ! -e "$YW_HEAVY_QUEUE.allow-b" ]; do /bin/sleep .01; done
    /bin/sleep "$@"
  }`);
  const b = f.cliEnv({ BASH_ENV: blockB }, 'run', 'B', 'w', 'B', '--', 'true');
  await f.wait(() => existsSync(f.q + '.b-sleep'), 'B asleep outside flock');
  const bLine = read(f.q).split('\n').find(l => l.startsWith('B '));
  cancelled.kill('SIGTERM'); assert.equal((await cancelled.done).signal, 'SIGKILL');
  assert.doesNotMatch(read(f.q), /^CANCEL /m);
  assert.equal(read(f.q + '.rotation').trim(), 'H\nS\nB', '정리 전 S의 옛 위치가 남는다');
  const rejoin = f.cli('run', 'REJOIN', 'w', 'S', '--', 'true');
  await f.wait(() => read(f.q).includes('REJOIN '), 'REJOIN registered');
  assert.equal(f.ownerText(), owner, 'no-reclaim 중 실행 owner는 보존');
  assert.equal(read(f.q).split('\n').find(l => l.startsWith('B ')), bLine, 'B의 기존 줄도 보존');
  assert.ok(existsSync(f.env.YW_HEAVY_NO_RECLAIM));
  writeFileSync(f.q + '.allow-b', ''); h.stdin.end('done\n');
  for (const p of [h, b, rejoin]) assert.equal(await f.finish(p), 0, p.err);
  assert.deepEqual(events(f).filter(e => e.event === 'start').map(e => e.requestId), ['H', 'B', 'REJOIN']);
  assert.equal(events(f).filter(e => e.event === 'reclaim').length, 0);
});

test('v3 status의 예상 차례는 등록 순서가 아니라 실제 실행 순서와 같다', async t => {
  const f = fixture(t); enable(f);
  const h = await holding(f);
  const waiters = [];
  for (const [id, sup] of [['H2', 'H'], ['A1', 'A'], ['A2', 'A'], ['B1', 'B'], ['A3', 'A'], ['B2', 'B']]) {
    waiters.push(f.cli('run', id, 'w', sup, '--', 'true'));
    await f.wait(() => read(f.q).includes(`${id} `), `${id} queued`);
  }
  const st = f.sync('status');
  assert.equal(st.status, 0);
  const predicted = st.stdout.match(/^예상 차례: (.*)$/m)?.[1].split(' → ');
  assert.deepEqual(predicted, ['A1', 'B1', 'H2', 'A2', 'B2', 'A3']);
  h.stdin.end('done\n');
  for (const p of [h, ...waiters]) assert.equal(await f.finish(p), 0, p.err);
  const ran = events(f).filter(e => e.event === 'start').map(e => e.requestId);
  assert.deepEqual(ran.slice(-predicted.length), predicted);
  assert.doesNotMatch(f.sync('status').stdout, /예상 차례/, '대기가 없으면 표시하지 않는다');
});

test('v3 최근 사용 시간이 적은 감독자가 먼저 차례를 받고, 구간 밖·취소·잘린 기록은 세지 않으며, 0이면 순환 순서만 쓴다', async t => {
  const f = fixture(t); enable(f);
  f.env.YW_HEAVY_FAIR_WINDOW = '3600';
  const now = Math.floor(Date.now() / 1000);
  const ev = (event, sup, held, at) => JSON.stringify({ event, at, requestId: 'old', generation: 'g', supervisor: sup, waitSeconds: 0, heldSeconds: held, exitCode: 'unknown', signal: 'unknown' });
  // C는 end·reclaim을 합쳐야 A(45초)보다 많다. 구간 밖·취소·미래 시각·잘린 줄은 세지 않는다.
  writeFileSync(f.env.YW_HEAVY_EVENTS, [ev('end', 'A', 45, now - 60), ev('reclaim', 'C', 30, now - 60), ev('end', 'C', 30, now - 120),
    ev('end', 'B', 99999, now - 7200), ev('cancel', 'B', 99999, now - 60), ev('end', 'B', 99999, now + 600),
    ev('end', 'B', 99999, now - 30).replace(/,"exitCode".*$/, '')].join('\n') + '\n');
  const h = await holding(f);
  const waiters = [];
  for (const [id, sup] of [['A1', 'A'], ['B1', 'B'], ['C1', 'C'], ['A2', 'A']]) {
    waiters.push(f.cli('run', id, 'w', sup, '--', 'true'));
    await f.wait(() => read(f.q).includes(`${id} `), `${id} queued`);
  }
  const turns = () => f.sync('status').stdout.match(/^예상 차례: (.*)$/m)?.[1];
  assert.equal(turns(), 'B1 → A1 → A2 → C1');
  f.env.YW_HEAVY_FAIR_WINDOW = '0';
  assert.equal(turns(), 'A1 → B1 → C1 → A2', '끄면 등록 순서대로 순환한다');
  h.stdin.end('done\n');
  for (const p of [h, ...waiters]) assert.equal(await f.finish(p), 0, p.err);
  const ran = read(f.env.YW_HEAVY_EVENTS).split('\n').filter(l => l.endsWith('}')).map(JSON.parse).filter(e => e.event === 'start').map(e => e.requestId);
  assert.deepEqual(ran.slice(-4), ['B1', 'A1', 'A2', 'C1']);
});

test('v3 예상 차례는 실행 중 감독자도 사용 시간으로 비교해 끝난 뒤 다시 먼저 받을 수 있다', async t => {
  const f = fixture(t); enable(f);
  f.env.YW_HEAVY_FAIR_WINDOW = '3600';
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(f.env.YW_HEAVY_EVENTS, JSON.stringify({ event: 'end', at: now - 60, requestId: 'old', generation: 'g', supervisor: 'B', waitSeconds: 0, heldSeconds: 600, exitCode: '0', signal: 'unknown' }) + '\n');
  const h = await holding(f, 'A1', 'A');
  const waiters = [];
  for (const [id, sup] of [['B1', 'B'], ['A2', 'A']]) {
    waiters.push(f.cli('run', id, 'w', sup, '--', 'true'));
    await f.wait(() => read(f.q).includes(`${id} `), `${id} queued`);
  }
  assert.equal(f.sync('status').stdout.match(/^예상 차례: (.*)$/m)?.[1], 'A2 → B1');
  h.stdin.end('done\n');
  for (const p of [h, ...waiters]) assert.equal(await f.finish(p), 0, p.err);
  assert.deepEqual(events(f).filter(e => e.event === 'start').map(e => e.requestId), ['A1', 'A2', 'B1']);
});

test('기본 대기열은 호출자의 YW_HEAVY_FAIR_WINDOW·YW_HEAVY_EVENTS를 읽지 않아 대기자마다 기준이 갈리지 않는다', async t => {
  const f = fixture(t);
  f.env.YW_HEAVY_DEFAULT_QUEUE = f.q;
  enable(f);
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(f.q + '.events', JSON.stringify({ event: 'end', at: now - 60, requestId: 'old', generation: 'g', supervisor: 'A', waitSeconds: 0, heldSeconds: 600, exitCode: '0', signal: 'unknown' }) + '\n');
  const other = join(f.dir, 'other-events');
  writeFileSync(other, '');
  const h = await holding(f);
  const waiters = [];
  // A는 구간 0, B는 빈 다른 이벤트 파일을 넘긴다. 둘 다 무시되어야 같은 차례를 계산하고 인계가 이어진다.
  for (const [id, sup, extra] of [['A1', 'A', { YW_HEAVY_FAIR_WINDOW: '0' }], ['B1', 'B', { YW_HEAVY_EVENTS: other }]]) {
    waiters.push(f.cliEnv(extra, 'run', id, 'w', sup, '--', 'true'));
    await f.wait(() => read(f.q).includes(`${id} `), `${id} queued`);
  }
  assert.equal(f.sync('status').stdout.match(/^예상 차례: (.*)$/m)?.[1], 'B1 → A1');
  h.stdin.end('done\n');
  for (const p of [h, ...waiters]) assert.equal(await f.finish(p), 0, p.err);
  const ran = read(f.q + '.events').trim().split('\n').map(JSON.parse).filter(e => e.event === 'start').map(e => e.requestId);
  assert.deepEqual(ran.slice(-2), ['B1', 'A1']);
  assert.equal(read(other), '', '다른 이벤트 경로에는 쓰지 않는다');
});

test('작업 이벤트는 기본 대기열의 줄만 영구 사본에 추가한다', async t => {
  const f = fixture(t); enable(f);
  const persistent = join(f.env.XDG_STATE_HOME, 'yw-heavy', 'events.jsonl');
  const isolated = f.cli('run', 'ISOLATED', 'w', 'S', '--', 'true');
  assert.equal(await f.finish(isolated), 0, isolated.err);
  assert.match(read(f.env.YW_HEAVY_EVENTS), /"event":"end","at":\d+,"requestId":"ISOLATED"/);
  assert.equal(existsSync(persistent), false);

  f.env.YW_HEAVY_DEFAULT_QUEUE = f.q;
  const initial = f.cli('run', 'BEFORE-BOOT', 'w', 'S', '--', 'true');
  assert.equal(await f.finish(initial), 0, initial.err);
  const before = readFileSync(f.q + '.events', 'utf8');
  assert.equal(readFileSync(persistent, 'utf8'), before);
  assert.equal(lstatSync(join(f.env.XDG_STATE_HOME, 'yw-heavy')).mode & 0o777, 0o700);
  assert.equal(lstatSync(persistent).mode & 0o777, 0o600);

  rmSync(f.q + '.events');
  const next = f.cli('run', 'AFTER-BOOT', 'w', 'S', '--', 'true');
  assert.equal(await f.finish(next), 0, next.err);
  assert.equal(readFileSync(persistent, 'utf8'), before + readFileSync(f.q + '.events', 'utf8'));
});

test('기본 대기열은 영구 이벤트 기록에 실패해도 작업을 마친다', async t => {
  const f = fixture(t); enable(f);
  f.env.YW_HEAVY_DEFAULT_QUEUE = f.q;
  writeFileSync(f.env.XDG_STATE_HOME, '');
  const p = f.cli('run', 'UNWRITABLE-STATE', 'w', 'S', '--', 'true');
  assert.equal(await f.finish(p), 0, p.err);
  assert.match(p.err, /영구 작업 이벤트를 기록하지 못했습니다/);
  assert.match(read(f.q + '.events'), /"event":"end","at":\d+,"requestId":"UNWRITABLE-STATE"/);
});

test('v3 status의 예상 차례는 죽은 줄을 빼고, 회수가 꺼졌거나 v3가 아닌 줄이 있으면 표시하지 않는다', t => {
  const f = fixture(t); enable(f);
  const p = f.live(), start = procStart(p.pid);
  const v3 = (id, sup, pid, st) => `${id} worker=w supervisor=${sup} v=3 pid=${pid} start=${st}\n`;
  const turns = () => f.sync('status').stdout.match(/^예상 차례: (.*)$/m)?.[1];
  const lines = v3('A0', 'A', dead, 'x') + v3('B1', 'B', p.pid, start) + v3('A1', 'A', p.pid, start);
  writeFileSync(f.q + '.rotation', 'A\nB');  // 끝에 개행 없음
  writeFileSync(f.q, lines);
  assert.equal(turns(), 'A1 → B1');
  writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
  assert.equal(turns(), undefined);
  rmSync(f.env.YW_HEAVY_NO_RECLAIM);
  writeFileSync(f.q, lines + f.line('V2', p.pid, start));
  assert.equal(turns(), undefined);
  writeFileSync(f.q, lines + 'OLD worker=w supervisor=s\n');
  assert.equal(turns(), undefined);
});

test('status --json은 실행·대기·예상 차례를 JSON으로 내고 비밀값과 상태를 바꾸지 않는다', async t => {
  const f = fixture(t); enable(f);
  const get = () => {
    const r = f.sync('status', '--json');
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim().split('\n').length, 1);
    return [JSON.parse(r.stdout), r.stdout];
  };
  assert.deepEqual(get()[0], { schema: 1, mode: 'round-robin', paused: false, slots: [{ name: 'main', running: null, waiting: [], turns: [] }] });
  const h = await holding(f);
  const owner = JSON.parse(f.ownerText()), before = tree(f.dir);
  assert.deepEqual(get()[0].slots[0].running, { id: owner.task, pid: owner.holder, supervisor: 'H', queued: owner.queued, started: owner.started, state: 'alive' });
  assert.deepEqual(tree(f.dir), before, '읽기 전용');
  const waiters = [];
  for (const [id, sup] of [['A1', 'A'], ['A2', 'A'], ['B1', 'B']]) {
    waiters.push(f.cli('run', id, 'w', sup, '--', 'true'));
    await f.wait(() => read(f.q).includes(`${id} `), `${id} queued`);
  }
  const [now, raw] = get();
  assert.deepEqual(now.slots[0].waiting.map(w => [w.id, w.supervisor, w.state]), [['A1', 'A', 'alive'], ['A2', 'A', 'alive'], ['B1', 'B', 'alive']]);
  assert.ok(now.slots[0].waiting.every(w => Number.isInteger(w.queued)));
  assert.deepEqual(now.slots[0].waiting.map(w => w.pid), waiters.map(p => p.pid));
  assert.deepEqual(now.slots[0].turns, ['A1', 'B1', 'A2']);
  for (const secret of [owner.token, owner.lease, owner.generation]) assert.ok(secret && !raw.includes(secret));
  h.stdin.end('done\n');
  for (const p of [h, ...waiters]) assert.equal(await f.finish(p), 0, p.err);
  assert.equal(f.sync('status', '--bad').status, 2);
});

test('status --json은 compat·구형식·빈 owner에서도 JSON이고 차례를 모르면 null이다', t => {
  const f = fixture(t);
  writeFileSync(f.q, 'OLD worker=w supervisor=s\n' + f.line('V2', dead, 'x', 'a"b\\c'));
  mkdirSync(f.x); writeFileSync(join(f.x, 'owner.txt'), '');
  const slot = JSON.parse(f.sync('status', '--json').stdout).slots[0];
  assert.deepEqual(slot.running, { id: null, pid: null, supervisor: null, queued: null, started: null, state: 'unknown' });
  assert.equal(slot.turns, null);
  assert.deepEqual(slot.waiting.map(w => [w.id, w.supervisor, w.state]), [['OLD', 's', 'legacy'], ['V2', 'a"b\\c', 'dead:esrch']]);
  assert.deepEqual(slot.waiting.map(w => w.pid), [null, Number(dead)]);
});

test('status --json은 특이한 작업 ID와 깨진 모드 파일, v2 owner의 시작 시각을 바르게 낸다', t => {
  const f = fixture(t); enable(f);
  const p = f.live(), start = procStart(p.pid);
  const v3 = (id, sup) => `${id} worker=w supervisor=${sup} v=3 pid=${p.pid} start=${start} queued=5\n`;
  writeFileSync(f.q, v3('A', 'x') + v3('→', 'y') + v3('B', 'z'));
  const slot = () => JSON.parse(f.sync('status', '--json').stdout).slots[0];
  assert.deepEqual(slot().turns, ['A', '→', 'B']);
  assert.match(f.sync('status').stdout, /^예상 차례: A → → → B$/m);
  f.owner({ v: 2, pid: p.pid, holder: p.pid, holderStart: start, task: 'V2RUN', supervisor: 's', startedAt: '2026-10-19T05:08:49Z' });
  assert.deepEqual([slot().running.id, slot().running.started], ['V2RUN', Date.UTC(2026, 9, 19, 5, 8, 49) / 1000]);
  writeFileSync(f.q + '.mode', 'bad"mode\n');
  assert.doesNotThrow(() => JSON.parse(f.sync('status', '--json').stdout));
});

test('status --json은 compat에서 실행 중인 작업을 대기에 다시 넣지 않는다', async t => {
  const f = fixture(t);
  const h = f.start(['-c', `${quote(script)} run RUN w s -- /bin/sh -c 'read -r _'`]);
  // owner가 생긴 뒤에도 줄을 고쳐 쓰므로, 획득이 끝난 신호 뒤에 줄을 더한다.
  await f.wait(() => h.err.includes('ACQUIRED RUN'), 'acquired');
  writeFileSync(f.q, read(f.q) + f.line('NEXT', h.pid, procStart(h.pid)));
  const slot = JSON.parse(f.sync('status', '--json').stdout).slots[0];
  assert.equal(slot.running.id, 'RUN');
  assert.deepEqual(slot.waiting.map(w => w.id), ['NEXT']);
  assert.match(f.sync('status').stdout, /1\. RUN {2}v2/, '사람용 status는 그대로 줄을 보인다');
  h.stdin.end('done\n');
});

async function takeCompat(f, id) {
  const p = f.cli('acquire', id, 'w', id);
  assert.equal(await f.finish(p, 10000), 0, p.err);
  assert.equal(p.out, `ACQUIRED ${id}\n`);
}

function setCompatSlots(f, n) {
  f.env.YW_HEAVY_DEFAULT_QUEUE = f.q;
  const dir = join(f.env.HOME, '.config', 'bootstrap');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'heavy-slots'), `${n}\n`);
}

function compatPoller(f, id) {
  const hook = f.hookWith("sleep() { if [ \"$1\" = .11 ]; then echo COMPAT-POLL >&2; fi; /bin/sleep \"$@\"; }");
  return f.cliEnv({ BASH_ENV: hook, YW_HEAVY_POLL: '.11' }, 'acquire', id, 'w', id);
}

async function assertCompatWaiting(f, p) {
  const polls = () => p.err.split('COMPAT-POLL').length;
  const before = polls();
  await f.wait(() => polls() >= before + 2 || p.result, '대기 주기 두 번', 10000);
  assert.equal(p.result, undefined, p.out + p.err);
  assert.equal(p.out, '');
}

test('compat slots: 여덟 자리 상한과 schema 1, 실행 줄을 뺀 대기열 인계', async t => {
  const f = fixture(t);
  setCompatSlots(f, 8);
  enableVerifierRole(f, { shared: true });
  const tasks = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const first = tasks.map(id => f.cli('acquire', id, 'w', id));
  for (const p of first) assert.equal(await f.finish(p), 0, p.err);
  const ids = ['', '.2', '.3', '.4', '.5', '.6', '.7', '.8'].map(s => JSON.parse(read(join(f.x + s, 'owner.txt'))).task);
  assert.deepEqual([...ids].sort(), tasks);
  const next = compatPoller(f, 'NEXT');
  await assertCompatWaiting(f, next);
  assert.equal(existsSync(f.x + '.9'), false);
  assert.doesNotMatch(f.sync('status').stdout, /동시 실행 안 함/);
  const status = f.sync('status', '--json').stdout;
  assert.equal((status.match(/"slots":/g) ?? []).length, 1);
  const data = JSON.parse(status);
  assert.deepEqual(Object.keys(data), ['schema', 'mode', 'paused', 'slots']);
  assert.equal(data.schema, 1);
  assert.deepEqual(data.slots.map(s => [s.name, s.running.id, s.waiting.map(w => w.id), s.turns]), [
    ['main', ids[0], ['NEXT'], null],
    ...ids.slice(1).map((id, i) => [`main-${i + 2}`, id, [], null]),
  ]);
  assert.equal(f.sync('release', ids[0]).status, 0);
  assert.equal(await f.finish(next), 0, next.err);
  assert.equal(JSON.parse(f.ownerText()).task, 'NEXT');
});

test('compat slots: 앞 대기자의 몫을 남기고 실행 중인 줄은 순위에서 제외', async t => {
  const f = fixture(t);
  setCompatSlots(f, 3);
  await takeCompat(f, 'A');
  await takeCompat(f, 'B');
  const front = f.live();
  writeFileSync(f.q, read(f.q) + f.line('FRONT', front.pid, procStart(front.pid)));
  const later = compatPoller(f, 'LATER');
  await assertCompatWaiting(f, later);
  assert.equal(existsSync(f.x + '.3'), false, '빈 한 자리는 첫 대기자 몫이다');
  assert.equal(f.sync('release', 'A').status, 0);
  assert.equal(await f.finish(later), 0, later.err, '두 번째 대기자도 빈 두 자리 중 하나를 쓸 수 있다');
  assert.equal(read(f.q).includes('FRONT '), true);
});

test('compat slots: 미설정·잘못된 값은 1, 줄 없는 owner와 ownerless도 점유', async t => {
  for (const value of [undefined, 9, '4.5']) {
    const f = fixture(t);
    const ownerlessSlot = f.x + '.2';
    if (value !== undefined) { setCompatSlots(f, value); mkdirSync(ownerlessSlot); }
    else f.owner({ v: 2, task: 'MANUAL' });
    const p = compatPoller(f, 'NEXT');
    await assertCompatWaiting(f, p);
    if (value !== undefined) {
      assert.equal(existsSync(f.x), false, 'owner 없는 2번 자리가 남아 있으면 1번 자리에서 시작하지 않는다');
      assert.equal(existsSync(ownerlessSlot), true);
      const old = new Date(Date.now() - 120000);
      utimesSync(ownerlessSlot, old, old);
    } else {
      assert.equal(existsSync(ownerlessSlot), false);
      assert.equal(f.sync('release', 'MANUAL').status, 0);
    }
    assert.equal(await f.finish(p), 0, p.err);
    assert.equal(JSON.parse(f.ownerText()).task, 'NEXT');
  }
});

test('compat slots: 대기 중인 획득이 HOME 설정 3→4→1 변경을 적용한다', async t => {
  const f = fixture(t);
  setCompatSlots(f, 3);
  enableVerifierRole(f, { shared: true });
  for (const id of ['A', 'B', 'C']) await takeCompat(f, id);
  const d = compatPoller(f, 'D');
  await assertCompatWaiting(f, d);
  setCompatSlots(f, 4);
  assert.equal(await f.finish(d), 0, d.err);
  assert.equal(JSON.parse(read(join(f.x + '.4', 'owner.txt'))).task, 'D');
  const e = compatPoller(f, 'E');
  await assertCompatWaiting(f, e);
  setCompatSlots(f, 1);
  for (const id of ['A', 'B', 'C']) assert.equal(f.sync('release', id).status, 0);
  await assertCompatWaiting(f, e);
  assert.equal(existsSync(f.x), false);
  assert.doesNotMatch(f.sync('status').stdout, /동시 실행 안 함/);
  const slots = JSON.parse(f.sync('status', '--json').stdout).slots;
  assert.deepEqual(slots.map(s => [s.name, s.running.id, s.waiting.map(w => w.id)]), [['main', 'D', ['E']]]);
  assert.equal(f.sync('release', 'D').status, 0);
  assert.equal(await f.finish(e), 0, e.err);
  assert.equal(JSON.parse(f.ownerText()).task, 'E');
});

test('compat slots: 구형식 줄이 섞이면 상한 1, 회수 금지된 추가 owner의 줄 보존', async t => {
  const f = fixture(t);
  setCompatSlots(f, 3);
  await takeCompat(f, 'A');
  mkdirSync(f.x + '.2');
  writeFileSync(join(f.x + '.2', 'owner.txt'), JSON.stringify({ v: 2, task: 'DEAD', holder: Number(dead) }));
  writeFileSync(f.q, read(f.q) + f.line('DEAD') + 'OLD worker=w supervisor=o\n');
  const b = compatPoller(f, 'B');
  await assertCompatWaiting(f, b);
  assert.equal(f.sync('release', 'A').status, 0);
  await assertCompatWaiting(f, b);
  assert.equal(existsSync(f.x), false);
  assert.equal(existsSync(f.x + '.2'), true);
  assert.match(read(f.q), /^DEAD /m);
  assert.equal(f.sync('release', 'OLD').status, 0);
  assert.equal(await f.finish(b), 0, b.err);
  assert.equal(existsSync(f.x + '.2'), false);
});

test('compat slots: 2·8번 사망 owner와 줄을 함께 회수', t => {
  const f = fixture(t);
  for (const [suffix, id] of [['.2', 'D2'], ['.8', 'D8']]) {
    mkdirSync(f.x + suffix);
    writeFileSync(join(f.x + suffix, 'owner.txt'), JSON.stringify({ v: 2, task: id, holder: Number(dead) }));
  }
  writeFileSync(f.q, f.line('D2') + f.line('D8'));
  assert.equal(f.sync('reclaim').status, 0);
  assert.equal(existsSync(f.x + '.2'), false);
  assert.equal(existsSync(f.x + '.8'), false);
  assert.equal(read(f.q), '');
  assert.match(f.log(), /kind=exec task=D2 .*reason=esrch/);
  assert.match(f.log(), /kind=exec task=D8 .*reason=esrch/);
});

test('compat slots: 4번 ID 중복 거절·release, 모드 전환 전 drain, 추가 owner mtime 갱신', async t => {
  const f = fixture(t);
  setCompatSlots(f, 4);
  f.env.YW_HEAVY_KEEP_EVERY = '.2';
  f.env.YW_HEAVY_KEEP_CHECK = '.2';
  for (const id of ['A', 'B', 'C']) await takeCompat(f, id);
  const d = await holding(f, 'D', 'D');
  const owners = ['.2', '.4'].map(s => join(f.x + s, 'owner.txt'));
  for (const path of owners) utimesSync(path, old5d(), old5d());
  await f.wait(() => owners.every(fresh), '추가 owner mtime 갱신', 10000);
  setCompatSlots(f, 1);
  const duplicate = f.cli('acquire', 'D', 'w', 'duplicate');
  assert.equal(await f.finish(duplicate, 10000), 3, duplicate.err);
  assert.match(duplicate.err, /이미 차례를 가진 ID/);
  assert.match(f.sync('status').stdout, /실행 lock: task=D holder=\d+ alive/);
  for (const id of ['A', 'B', 'C']) assert.equal(f.sync('release', id).status, 0);
  assert.equal(f.sync('pause').status, 0);
  writeFileSync(f.q, '');
  assert.equal(f.sync('mode', 'round-robin').status, 4, '큐 줄 없는 4번 owner도 전환을 막는다');
  d.stdin.end('done\n');
  assert.equal(await f.finish(d), 0, d.err);
  assert.equal(existsSync(f.x + '.4'), false, 'run도 ID를 찾아 네 번째 자리를 해제한다');
  assert.equal(f.sync('mode', 'round-robin').status, 0);
});

test('명시적으로 켠 모드는 /tmp가 비어도 유지되고, compat으로 되돌리면 저장값도 바뀐다', async t => {
  const f = fixture(t);
  f.env.YW_HEAVY_DEFAULT_QUEUE = f.q; // 이 대기열을 기본 대기열로 취급한다(helper처럼 경로를 명시해 넘김).
  const saved = join(f.env.HOME, '.config', 'bootstrap', 'heavy-mode');
  assert.equal(f.sync('pause').status, 0);
  assert.equal(f.sync('mode', 'round-robin').status, 0);
  assert.equal(read(saved).trim(), 'round-robin');
  assert.equal(lstatSync(saved).mode & 0o777, 0o600);
  assert.equal(f.sync('resume').status, 0);
  // 재시동: /tmp의 상태 파일이 모두 사라진다.
  for (const p of [f.q + '.mode', f.q + '.rotation', f.q + '.paused', f.q]) rmSync(p, { force: true });
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'round-robin');
  const json = f.cli('acquire', 'HELPER', 'w', 'S', '--json');
  assert.equal(await f.finish(json), 0, 'helper의 JSON 획득이 재시동 직후에도 된다: ' + json.err);
  assert.equal(releaseLease(f, JSON.parse(json.out)).status, 0);
  const run = f.cli('run', 'AFTER-BOOT', 'w', 'S', '--', 'true');
  assert.equal(await f.finish(run), 0, run.err);
  // 기본 대기열은 YW_HEAVY_EVENTS를 무시하고 $Q.events에 쓴다.
  assert.ok(read(f.q + '.events').trim().split('\n').map(JSON.parse).some(e => e.event === 'start' && e.requestId === 'AFTER-BOOT'), 'round-robin 이벤트가 남는다');
  assert.equal(f.sync('pause').status, 0);
  assert.equal(f.sync('mode', 'compat').status, 0);
  assert.equal(read(saved).trim(), 'compat');
  rmSync(f.q + '.mode', { force: true });
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'compat');
});

test('기본이 아닌 대기열은 저장된 모드를 읽지도 쓰지도 않고, 알 수 없는 저장값은 무시한다', t => {
  const f = fixture(t);
  const saved = join(f.env.HOME, '.config', 'bootstrap', 'heavy-mode');
  mkdirSync(join(f.env.HOME, '.config', 'bootstrap'), { recursive: true });
  writeFileSync(saved, 'round-robin\n');
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'compat');
  assert.equal(f.sync('pause').status, 0);
  assert.equal(f.sync('mode', 'round-robin').status, 0);
  assert.equal(f.sync('mode', 'compat').status, 0);
  assert.equal(read(saved).trim(), 'round-robin', '다른 대기열의 전환은 저장값을 바꾸지 않는다');
  f.env.YW_HEAVY_DEFAULT_QUEUE = f.q;
  writeFileSync(saved, 'fast\n'); rmSync(f.q + '.mode', { force: true });
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'compat');
});

test('저장값 이행·우선순위·저장 실패: 이미 켠 기기는 첫 잠금 때 저장하고, 살아 있는 v3가 저장된 compat보다 앞서며, 디렉터리면 전환이 실패를 알린다', async t => {
  const f = fixture(t); enable(f);
  f.env.YW_HEAVY_DEFAULT_QUEUE = f.q;
  const saved = join(f.env.HOME, '.config', 'bootstrap', 'heavy-mode');
  assert.equal(existsSync(saved), false);
  const h = await holding(f);
  assert.equal(read(saved).trim(), 'round-robin', '이 기능 전에 켠 round-robin을 첫 잠금 호출이 남긴다');
  writeFileSync(saved, 'compat\n'); rmSync(f.q + '.mode', { force: true });
  assert.equal(JSON.parse(f.sync('capabilities').stdout).mode, 'round-robin', 'v3 실행이 살아 있으면 저장된 compat보다 앞선다');
  h.stdin.end('done\n'); assert.equal(await f.finish(h), 0);
  rmSync(saved); mkdirSync(saved);
  assert.equal(f.sync('pause').status, 0);
  const r = f.sync('mode', 'compat');
  assert.equal(r.status, 1, r.stderr); assert.match(r.stderr, /유지할 설정을 쓰지 못했습니다/);
  // 이미 켠 기기에서 저장할 수 없으면 첫 잠금 호출이 경고와 기록을 남긴다.
  assert.equal(f.sync('resume').status, 0);
  writeFileSync(f.q + '.mode', 'round-robin\n'); rmSync(saved, { recursive: true }); writeFileSync(join(f.env.HOME, '.config', 'bootstrap', 'x'), ''); rmSync(join(f.env.HOME, '.config', 'bootstrap'), { recursive: true });
  mkdirSync(saved, { recursive: true }); // 저장 경로가 디렉터리인 기존 기기
  const run = f.cli('run', 'WARN', 'w', 'S', '--', 'true');
  assert.equal(await f.finish(run), 0, run.err);
  assert.match(run.err, /유지할 모드를 저장하지 못했습니다/); assert.match(f.log(), /mode-save from=existing to=round-robin result=failed/);
});


test('저장값은 XDG_CONFIG_HOME과 관계없이 같은 경로를 쓴다', t => {
  const f = fixture(t); f.env.YW_HEAVY_DEFAULT_QUEUE = f.q;
  mkdirSync(join(f.env.HOME, '.config', 'bootstrap'), { recursive: true });
  writeFileSync(join(f.env.HOME, '.config', 'bootstrap', 'heavy-mode'), 'round-robin\n');
  for (const xdg of [f.env.XDG_CONFIG_HOME, join(f.dir, 'other-config'), '']) {
    const r = spawnSync('/bin/bash', [script, 'capabilities'], { env: { ...f.env, XDG_CONFIG_HOME: xdg }, encoding: 'utf8' });
    assert.equal(JSON.parse(r.stdout).mode, 'round-robin', `XDG_CONFIG_HOME=${xdg}`);
  }
});

// ---- compat 대기: 차례가 아니면 잠금을 잡지 않는다 ----
// 대역이 줄이지 않는 31초 주기. 기존처럼 주기마다만 확인하면 아래 상한 안에 끝나지 않는다.
const longPoll = f => { f.env.YW_HEAVY_POLL = '31'; };
// 지정한 시간 동안 다른 프로세스가 대기열 잠금을 잡고 있던 횟수.
async function lockBusy(f, ms) {
  const end = Date.now() + ms;
  let busy = 0;
  while (Date.now() < end) {
    if (spawnSync('/usr/bin/lockf', ['-s', '-k', '-t', '0', f.env.YW_HEAVY_FLOCK, '/usr/bin/true']).status !== 0) busy++;
    await pause(10);
  }
  return busy;
}
const holdSlot = f => {
  const holder = f.live();
  const r = f.sync('acquire', 'HOLD', 'w', 'H', '--holder', String(holder.pid));
  assert.equal(r.status, 0, r.stderr);
  return holder;
};
const waiting = (f, id, sup = id) => f.cli('acquire', id, 'w', sup, '--holder', String(process.pid));
const queued = (f, id) => f.wait(() => read(f.q).includes(`${id} `), `${id} 등록`);

test('compat 대기: 차례가 아니면 잠금을 잡지 않고, 빈자리는 긴 주기를 기다리지 않고 순서대로 찬다', async t => {
  const f = fixture(t); longPoll(f);
  holdSlot(f);
  const a = waiting(f, 'A'); await queued(f, 'A');
  const b = waiting(f, 'B'); await queued(f, 'B');
  await pause(500); // 등록하며 잡은 잠금이 풀릴 때까지
  assert.equal(await lockBusy(f, 4000), 0, '차례가 아닌 대기자는 잠금을 잡지 않는다');
  assert.equal(f.sync('release', 'HOLD').status, 0);
  assert.equal(await f.finish(a, 10000), 0, a.err);
  assert.equal(b.result, undefined, '뒤 대기자가 앞지르지 않는다');
  assert.equal(f.sync('release', 'A').status, 0);
  assert.equal(await f.finish(b, 10000), 0, b.err);
});

test('compat 대기: 죽은 holder와 죽은 앞 대기자를 바로 회수하고 차례를 받는다', async t => {
  const f = fixture(t); longPoll(f);
  const holder = holdSlot(f);
  const front = waiting(f, 'FRONT'); await queued(f, 'FRONT');
  const w = waiting(f, 'W'); await queued(f, 'W');
  process.kill(-front.pid, 'SIGKILL'); await front.done;
  process.kill(-holder.pid, 'SIGKILL'); await holder.done;
  assert.equal(await f.finish(w, 10000), 0, w.err);
  assert.match(f.log(), /reclaim kind=exec task=HOLD /);
  assert.match(f.log(), /reclaim kind=line task=FRONT /);
});

test('compat 대기: PID가 재사용된 앞줄은 잠금 없이 못 가려도 주기마다 회수한다', async t => {
  const f = fixture(t); f.env.YW_HEAVY_POLL = '3';
  const other = f.live();
  writeFileSync(f.q, f.line('GHOST', other.pid, 'Mon_Jan_1_00:00:00_2001'));
  // 등록할 때의 회수를 막아 이미 줄에 든 대기자가 회수하는 경로만 본다.
  writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
  const w = waiting(f, 'W'); await queued(f, 'W');
  await pause(500);
  assert.equal(w.result, undefined);
  rmSync(f.env.YW_HEAVY_NO_RECLAIM);
  assert.equal(await f.finish(w, 15000), 0, w.err);
  assert.match(f.log(), /reclaim kind=line task=GHOST .*reason=start-mismatch/);
});

test('compat 대기: 줄이 지워지거나 이어받히거나 holder가 끝나면 긴 주기를 기다리지 않고 코드 3', async t => {
  const f = fixture(t); longPoll(f);
  holdSlot(f);
  const gone = waiting(f, 'GONE'); await queued(f, 'GONE');
  const old = waiting(f, 'SAME'); await queued(f, 'SAME');
  const own = f.live();
  const orphan = f.cli('acquire', 'ORPHAN', 'w', 'O', '--holder', String(own.pid)); await queued(f, 'ORPHAN');
  assert.equal(f.sync('release', 'GONE').status, 0);
  waiting(f, 'SAME');
  process.kill(-own.pid, 'SIGKILL'); await own.done;
  assert.equal(await f.finish(gone, 15000), 3); assert.match(gone.err, /entry removed/);
  assert.equal(await f.finish(old, 15000), 3); assert.match(old.err, /superseded by pid/);
  assert.equal(await f.finish(orphan, 15000), 3); assert.match(orphan.err, /대기를 그만둡니다/);
  assert.doesNotMatch(read(f.q), /^ORPHAN /m);
});

test('compat 대기: 감독자 한도에 걸린 대기자는 두 줄이 살아 있는 동안 잠금을 잡지 않고, 줄이 줄면 등록한다', async t => {
  const f = fixture(t); longPoll(f);
  holdSlot(f);
  waiting(f, 'S1', 'S'); await queued(f, 'S1');
  const s2 = waiting(f, 'S2', 'S'); await queued(f, 'S2');
  const s3 = f.cliEnv({ YW_HEAVY_POLL: '.5' }, 'acquire', 'S3', 'w', 'S', '--holder', String(process.pid));
  await f.wait(() => /자리가 날 때까지 기다립니다/.test(s3.err));
  await pause(500);
  assert.equal(await lockBusy(f, 3000), 0, '한도에 걸린 대기자도 잠금을 잡지 않는다');
  process.kill(-s2.pid, 'SIGKILL'); await s2.done;
  await queued(f, 'S3');
  assert.match(f.log(), /reclaim kind=line task=S2 /);
});

test('compat 대기: 잠금을 잡고도 회수할 수 없으면 되풀이 간격을 늘린다', async t => {
  const f = fixture(t); longPoll(f);
  writeFileSync(f.env.YW_HEAVY_NO_RECLAIM, '');
  writeFileSync(f.q, f.line('DEAD'));
  const sleeps = join(f.dir, 'sleeps');
  f.env.BASH_ENV = f.hookWith(`sleep() { builtin printf '%s\\n' "$1" >> ${quote(sleeps)}; /bin/sleep .05; }`);
  const w = waiting(f, 'W');
  await f.wait(() => read(sleeps).trim().split('\n').length >= 9);
  assert.deepEqual(read(sleeps).trim().split('\n').slice(0, 9), ['1', '2', '4', '8', '16', '31', '31', '31', '31']);
  assert.equal(w.result, undefined);
});
