import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, rmSync, statSync, lstatSync, readlinkSync, readdirSync,
  openSync, readSync, closeSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repo = fileURLToPath(new URL('../', import.meta.url));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-shell-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts/steps'), { recursive: true });
  copyFileSync(join(repo, 'bootstrap.sh'), join(root, 'bootstrap.sh'));
  copyFileSync(join(repo, 'scripts/lib.sh'), join(root, 'scripts/lib.sh'));
  const run = (...args) => spawnSync('/bin/bash', [join(root, 'bootstrap.sh'), ...args], {
    env: { ...process.env, DRY_RUN: '0', ASSUME_YES: '0', XDG_STATE_HOME: join(root, 'state') }, encoding: 'utf8'
  });
  return { root, run };
}

test('전체 실행은 doctor 실패·수동 대기를 보존하고 부분 실패 뒤에도 진행한다', t => {
  const { root, run } = sandbox(t);
  writeFileSync(join(root, 'scripts/steps/10-mock.sh'), 'exit 0\n');
  writeFileSync(join(root, 'scripts/doctor.sh'), 'exit 1\n');
  assert.equal(run().status, 1);
  writeFileSync(join(root, 'scripts/doctor.sh'), 'exit 2\n');
  assert.equal(run().status, 2);
  writeFileSync(join(root, 'scripts/doctor.sh'), 'exit 0\n');
  assert.equal(run().status, 0);
  writeFileSync(join(root, 'scripts/steps/20-homebrew.sh'), 'exit 3\n');
  writeFileSync(join(root, 'scripts/steps/30-next.sh'), `touch ${quote(join(root, 'next-ran'))}\n`);
  assert.equal(run('--only', 'homebrew,next').status, 1);
  assert.equal(existsSync(join(root, 'next-ran')), true);
  rmSync(join(root, 'next-ran'));
  writeFileSync(join(root, 'scripts/steps/20-homebrew.sh'), 'exit 1\n');
  assert.equal(run('--only', 'homebrew,next').status, 1);
  assert.equal(existsSync(join(root, 'next-ran')), false, 'Homebrew 자체 실패는 후속 중단');
  writeFileSync(join(root, 'scripts/steps/20-homebrew.sh'), 'exit 2\n');
  assert.equal(run('--only', 'homebrew,next').status, 2);
  assert.equal(existsSync(join(root, 'next-ran')), true);
  writeFileSync(join(root, 'scripts/steps/30-next.sh'), 'exit 1\n');
  assert.equal(run('--only', 'homebrew,next').status, 1, '실패가 대기보다 우선');
});

test('어디서나 쓰는 bootstrap 링크(상대·연쇄·폴더 링크, 공백 경로)로 실행해도 저장소 위치를 찾는다', t => {
  const { root } = sandbox(t);
  writeFileSync(join(root, 'scripts/steps/10-mock.sh'), 'exit 0\n');
  // 저장소 안의 링크 home/bootstrap/.local/bin/bootstrap → ../../../../bootstrap.sh, ~/.local/bin/bootstrap → 그 링크
  mkdirSync(join(root, 'home/bootstrap/.local/bin'), { recursive: true });
  symlinkSync('../../../../bootstrap.sh', join(root, 'home/bootstrap/.local/bin/bootstrap'));
  mkdirSync(join(root, 'my bin'));
  symlinkSync(join(root, 'home/bootstrap/.local/bin/bootstrap'), join(root, 'my bin/bootstrap'));
  // 중간 폴더가 링크면 상대 링크의 ..는 실제 폴더 기준이다
  symlinkSync(join(root, 'home/bootstrap/.local/bin'), join(root, 'linked bin'));
  for (const entry of ['my bin/bootstrap', 'linked bin/bootstrap']) {
    const result = spawnSync('/bin/bash', [join(root, entry), '--list'], { cwd: tmpdir(), encoding: 'utf8' });
    assert.equal(result.status, 0, `${entry}: ${result.stderr}`);
    assert.match(result.stdout, /mock/, entry);
  }
  assert.equal(readlinkSync(join(repo, 'home/bootstrap/.local/bin/bootstrap')), '../../../../bootstrap.sh');
});

// 원본 단계는 그대로 실행하고 외부 명령만 셸 함수로 대체한다.
function mockStep(t, name, mocks, env = {}) {
  const { root } = sandbox(t);
  mkdirSync(join(root, 'home'));
  writeFileSync(join(root, 'scripts/lib.sh'), readFileSync(join(root, 'scripts/lib.sh'), 'utf8') + '\n' + mocks);
  const rerun = () => spawnSync('/bin/bash', [join(repo, 'scripts/steps', name)], {
    env: { ...process.env, BOOTSTRAP_ROOT: root, HOME: join(root, 'home'), DRY_RUN: '0', ASSUME_YES: '0', XDG_STATE_HOME: join(root, 'state'), ...env }, encoding: 'utf8'
  });
  return { root, result: rerun(), rerun };
}

test('Homebrew bundle 실패는 부분 실패 코드로 전달', t => {
  const { result } = mockStep(t, '20-homebrew.sh', `
uv() { echo 'uv test'; }
brew() { if [[ "$1" == --version ]]; then echo 'Homebrew test'; else return 1; fi; }
`);
  assert.equal(result.status, 3, result.stderr);
});

test('Claude/Codex 실행 실패를 설치 성공으로 처리하거나 덮어쓰지 않는다', t => {
  const { result } = mockStep(t, '60-agents.sh', `
claude() { return 1; }
codex() { return 1; }
sites() { return 0; }
curl() { echo 'unexpected installer download'; return 99; }
`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /claude 실행 실패/);
  assert.match(result.stderr, /codex 실행 실패/);
  assert.doesNotMatch(result.stdout + result.stderr, /unexpected installer/);
});

test('Sites는 연결 없이 설치하고 재실행 때 기존 CLI를 유지한다', t => {
  const { root, result, rerun } = mockStep(t, '60-agents.sh', `
HOME="$BOOTSTRAP_ROOT"
PATH="$HOME/.local/bin:/usr/bin:/bin"
claude() { return 0; }
codex() { return 0; }
node() { return 0; }
curl() {
  [[ ! -e "$HOME/download" ]] || return 1
  touch "$HOME/download"
  printf '%s\\n' '#!/bin/bash' '[[ "$1" == --help ]]' > "\${!#}"
}
`);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(root, '.local/bin/sites')));
  assert.equal(rerun().status, 0);
});

test('CLI 기동 검사는 실행 성공 여부로 판단', t => {
  const run = expr => spawnSync('/bin/bash', ['-c', `source ${quote(join(repo, 'scripts/lib.sh'))}\n${expr}`], { encoding: 'utf8' });
  assert.equal(run('broken() { return 1; }; cli_works broken').status, 1);
  assert.equal(run('healthy() { return 0; }; cli_works healthy').status, 0);
});

test('Tailscale 상태는 연결 상태와 키 만료를 한 줄로, 앱이 꺼져 있으면 빈 값', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-tailscale-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const status = (body) => {
    const cli = join(dir, 'Tailscale');
    writeFileSync(cli, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    return spawnSync('/bin/bash', ['-c', `source ${quote(join(repo, 'scripts/lib.sh'))}\ntailscale_status`], {
      env: { ...process.env, TAILSCALE_APP_CLI: cli }, encoding: 'utf8'
    }).stdout;
  };
  assert.equal(status(`echo '{"BackendState":"Running","Self":{"KeyExpiry":"2026-12-23T16:26:36Z","Tags":null}}'`), 'Running 2026-12-23T16:26:36Z\n');
  assert.equal(status(`echo '{"BackendState":"Running","Self":{"Online":true}}'`), 'Running -\n', '만료를 끄면 KeyExpiry가 없다');
  assert.equal(status(`echo '{"BackendState":"NeedsLogin","Self":null}'`), 'NeedsLogin -\n');
  assert.equal(status(`echo 'The Tailscale GUI failed to start' >&2; exit 1`), '', '앱이 꺼져 있음');
});

test('auth 단계는 묻지 않고, SSH 키를 만들지 않으며, 로그인할 앱은 처음 한 번만 연다', t => {
  const mocks = `
gh() { if [[ "$1 $2" == "auth status" ]]; then return 1; fi; printf 'gh %s\\n' "$*" >> "$BOOTSTRAP_ROOT/calls"; }
git() { :; }
open() { printf 'open %s\\n' "$*" >> "$BOOTSTRAP_ROOT/calls"; }
launchctl() { printf 'launchctl %s\\n' "$*" >> "$BOOTSTRAP_ROOT/calls"; }
ssh-keygen() { printf 'unexpected ssh-keygen\\n' >> "$BOOTSTRAP_ROOT/calls"; return 99; }
is_laptop() { return 0; }
`;
  const { root, result, rerun } = mockStep(t, '70-auth.sh', mocks);
  assert.equal(result.status, 0, result.stderr);
  let calls = readFileSync(join(root, 'calls'), 'utf8');
  assert.match(calls, /gh auth login --web --clipboard --git-protocol https/);
  assert.match(calls, /open -a Claude/);
  assert.match(result.stdout, /cloudflare\s+Cloudflare CLI를 쓸 때 cloudflare auth login/);
  assert.match(calls, /launchctl kickstart gui\/\d+\/local\.bootstrap\.agent-chrome/);
  assert.doesNotMatch(calls, /ssh-keygen/);
  rmSync(join(root, 'calls'));
  assert.equal(rerun().status, 0);
  assert.doesNotMatch(readFileSync(join(root, 'calls'), 'utf8'), /open -a/, '두 번째부터는 앱을 열지 않음');
});

test('데스크톱 auth: FileVault가 켜져 있으면 대기, 꺼져 있으면 자동 로그인을 켠다', t => {
  const base = `
gh() { return 0; }
git() { echo 'gh auth git-credential'; }
open() { :; }
launchctl() { :; }
is_laptop() { return 1; }
sudo() { printf 'sudo %s\\n' "$*" >> "$BOOTSTRAP_ROOT/calls"; }
`;
  const locked = mockStep(t, '70-auth.sh', base + 'filevault_off() { return 1; }\nautologin_on() { return 1; }\n');
  assert.equal(locked.result.status, 2, locked.result.stderr);
  assert.match(locked.result.stderr, /fdesetup disable/);
  assert.equal(existsSync(join(locked.root, 'calls')), false, 'FileVault가 켜져 있으면 자동 로그인을 시도하지 않음');
  const open = mockStep(t, '70-auth.sh', base + 'filevault_off() { return 0; }\nautologin_on() { return 1; }\n');
  assert.equal(open.result.status, 0, open.result.stderr);
  assert.match(readFileSync(join(open.root, 'calls'), 'utf8'), /sudo sysadminctl -autologin set -userName \S+ -password -/);
});


test('Cloudflare CLI는 cloudflare 명령으로 확인하고 동명 cf를 설치로 오인하지 않는다', t => {
  const base = `
fake="$BOOTSTRAP_ROOT/fake-bin"
mkdir -p "$fake"
printf '%s\\n' '#!/bin/sh' 'echo cf-other-1.0' > "$fake/cf"
chmod 755 "$fake/cf"
export PATH="$fake:/usr/bin:/bin:/usr/sbin:/sbin"
fnm() { if [[ "$1" == list ]]; then echo 'v24.23.0 default'; fi; }
pnpm() {
  printf 'pnpm %s\\n' "$*" >> "$BOOTSTRAP_ROOT/calls"
  if [[ "$1 $2 $3" == 'add -g cf' ]]; then
    printf '%s\\n' '#!/bin/sh' '[ "$1" = --version ] && echo 1.1.0' 'exit 0' > "$fake/cloudflare"
    chmod 755 "$fake/cloudflare"
  fi
  [[ "$1" == --version ]] && echo '12.28.0'
  return 0
}
vercel() { [[ "$1" == --version ]] && echo '68.0.0'; return 0; }
if [[ "\${MOCK_CLOUDFLARE:-0}" == 1 ]]; then
  printf '%s\\n' '#!/bin/sh' '[ "$1" = --version ] && echo 1.1.0' 'exit 0' > "$fake/cloudflare"
  chmod 755 "$fake/cloudflare"
fi
`;
  const installed = mockStep(t, '50-runtimes.sh', base);
  assert.equal(installed.result.status, 0, installed.result.stderr);
  assert.match(readFileSync(join(installed.root, 'calls'), 'utf8'), /^pnpm add -g cf$/m);
  assert.match(installed.result.stdout, /cloudflare 설치됨/);
  const existing = mockStep(t, '50-runtimes.sh', base, { MOCK_CLOUDFLARE: '1' });
  assert.equal(existing.result.status, 0, existing.result.stderr);
  assert.doesNotMatch(readFileSync(join(existing.root, 'calls'), 'utf8'), /pnpm add -g cf/);
  assert.match(existing.result.stdout, /cloudflare 1\.1\.0/);
  const dry = mockStep(t, '50-runtimes.sh', '', { DRY_RUN: '1' });
  assert.equal(dry.result.status, 0, dry.result.stderr);
  assert.match(dry.result.stdout, /\[dry-run\].*Cloudflare CLI/);
});

test('Intel uv 설치 실패는 Brewfile 설치를 막지 않고 부분 실패로 전달', t => {
  const { root, result } = mockStep(t, '20-homebrew.sh', `
uname() { echo x86_64; }
uv() { return 1; }
curl() { echo 'unexpected download'; return 99; }
brew() {
  if [[ "$1" == --version ]]; then echo 'Homebrew test';
  else touch "$BOOTSTRAP_ROOT/bundle-ran"; fi
}
`);
  assert.equal(result.status, 3, result.stderr);
  assert.equal(existsSync(join(root, 'bundle-ran')), true);
  assert.doesNotMatch(result.stdout + result.stderr, /unexpected download/);
});


test('별도 Git 디렉터리를 쓰는 checkout에도 커밋 검사 훅을 설정한다', t => {
  const { root, result } = mockStep(t, '10-xcode.sh', `
xcode-select() { echo '/mock/CommandLineTools'; }
git init -q --separate-git-dir "$BOOTSTRAP_ROOT/git-dir" "$BOOTSTRAP_ROOT"
`);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(readFileSync(join(root, '.git'), 'utf8').startsWith('gitdir:'));
  const config = spawnSync('git', ['-C', root, 'config', 'core.hooksPath'], { encoding: 'utf8' });
  assert.equal(config.status, 0, config.stderr);
  assert.equal(config.stdout.trim(), '.githooks');
});

test('자동 갱신(무인 실행)에서는 비밀번호·설치 창·로그인·앱 열기 대신 수동 작업 대기로 남긴다', t => {
  const unattended = { BOOTSTRAP_UNATTENDED: '1' };
  const record = 'printf \'%s %s\\n\' "$FUNCNAME" "$*" >> "$BOOTSTRAP_ROOT/calls"';
  const cases = [
    ['35-power.sh', `is_laptop() { return 1; }\npower_ok() { return 1; }\nsudo() { ${record}; }\n`],
    ['35-power.sh', `is_laptop() { return 0; }\npower_ok() { return 1; }\nsudo() { ${record}; }\n`],
    ['10-xcode.sh', `xcode-select() { [[ "$1" == -p ]] && return 1; ${record}; }\n`],
    ['70-auth.sh', `gh() { [[ "$1 $2" == "auth status" ]] && return 1; [[ "$1 $2" == "auth login" ]] && ${record}; return 0; }
git() { echo 'gh auth git-credential'; }
open() { ${record}; }
launchctl() { ${record}; }
sudo() { ${record}; }
is_laptop() { return 1; }
filevault_off() { return 0; }
autologin_on() { return 1; }
`],
  ];
  for (const [name, mocks] of cases) {
    const { root, result } = mockStep(t, name, mocks, unattended);
    assert.equal(result.status, 2, `${name}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /자동 갱신에서는 하지 않습니다 → 터미널에서 \.\/bootstrap\.sh update/);
    assert.equal(existsSync(join(root, 'calls')), false, `${name}: ${existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''}`);
  }
});

test('browser 단계: 자동 갱신 중 에이전트 Chrome 등록이 바뀌었으면 대기, 다른 실패가 있으면 실패', t => {
  const run = setup => mockStep(t, '62-browser.sh', `has() { return 0; }\nis_laptop() { return 1; }\n${setup}`, { BOOTSTRAP_UNATTENDED: '1' }).result;
  const pending = run(`node() { [[ "$1" == *launch-agents.mjs ]] || return 0; [[ " $* " == *" --no-restart "* ]] && return 2; return 9; }`);
  assert.equal(pending.status, 2, pending.stdout + pending.stderr);
  const failed = run(`node() { [[ "$1" == *launch-agents.mjs ]] && return 2; return 1; }`);
  assert.equal(failed.status, 1);
});

test('orca 단계: 사용자 스킬·orchestration 스킬 설치, Remote Orca Server 설정, Orca 플러그인 동기화를 실행하고 대기·실패를 전달한다', t => {
  const { root, result, rerun } = mockStep(t, '64-orca.sh', [
    'has() { [[ "$1" == node || "$1" == orca ]]; }',
    'is_laptop() { return 1; }',
    'node() { printf "%s %s\\n" "${1##*/}" "${*:2}" >>"$BOOTSTRAP_ROOT/calls"; [[ "$1" == *orca-serve.mjs ]] && return 2; return 0; }',
    'orca() { printf "orca %s\\n" "$*" >>"$BOOTSTRAP_ROOT/calls"; return 0; }',
  ].join('\n'), { BOOTSTRAP_UNATTENDED: '1' });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  const calls = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n');
  assert.deepEqual(calls, ['agent-skills.mjs ', 'security-audit-skill.mjs ', 'orca skills install --skill orchestration', 'orca-serve.mjs --desktop --no-restart', 'orca-plugins.mjs']);
  assert.ok(!calls.some(line => line.includes('--force')), '강제 덮어쓰지 않는다');
  assert.equal(rerun().status, 2);
  const repeated = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n');
  assert.deepEqual(repeated, [...calls.slice(0, -1), 'orca-plugins.mjs ', ...calls], '반복 실행에서도 같은 명령으로 설치를 확인한다');

  const pluginPending = mockStep(t, '64-orca.sh', [
    'has() { [[ "$1" == node || "$1" == orca ]]; }',
    'is_laptop() { return 1; }',
    'node() { [[ "$1" == *orca-plugins.mjs ]] && return 2; return 0; }',
    'orca() { return 0; }',
  ].join('\n'), { BOOTSTRAP_UNATTENDED: '1' }).result;
  assert.equal(pluginPending.status, 2, '플러그인 승인 대기(2)를 전달');

  const skillFailure = mockStep(t, '64-orca.sh', [
    'has() { [[ "$1" == node || "$1" == orca ]]; }',
    'is_laptop() { return 1; }',
    'node() { return 0; }',
    'orca() { return 1; }',
  ].join('\n'), { BOOTSTRAP_UNATTENDED: '1' }).result;
  assert.equal(skillFailure.status, 1, '스킬 설치 실패를 전달');

  const auditFailure = mockStep(t, '64-orca.sh', [
    'has() { [[ "$1" == node || "$1" == orca ]]; }',
    'is_laptop() { return 1; }',
    'node() { printf "%s\\n" "${1##*/}" >>"$BOOTSTRAP_ROOT/calls"; [[ "$1" != *security-audit-skill.mjs ]]; }',
    'orca() { return 0; }',
  ].join('\n'), { BOOTSTRAP_UNATTENDED: '1' });
  assert.equal(auditFailure.result.status, 1, 'security-audit 스킬을 받지 못하면 Orca 설정은 하고 실패로 알린다');
  assert.match(readFileSync(join(auditFailure.root, 'calls'), 'utf8'), /orca-serve\.mjs/);

  const missing = mockStep(t, '64-orca.sh', [
    'has() { [[ "$1" == node ]]; }',
    'node() { return 0; }',
  ].join('\n')).result;
  assert.equal(missing.status, 1, 'orca CLI가 없으면 실패');

  const dryMissing = mockStep(t, '64-orca.sh', [
    'has() { [[ "$1" == node ]]; }',
    'node() { return 0; }',
  ].join('\n'), { DRY_RUN: '1' }).result;
  assert.equal(dryMissing.status, 0, 'dry-run에서 orca 설치 전은 스킬만 확인하고 통과');

  const dryRun = mockStep(t, '64-orca.sh', [
    'has() { [[ "$1" == node || "$1" == orca ]]; }',
    'is_laptop() { return 1; }',
    'node() { return 0; }',
    'orca() { return 99; }',
  ].join('\n'), { DRY_RUN: '1' }).result;
  assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr);
  assert.match(dryRun.stdout, /\[dry-run\] orca skills install --skill orchestration/);
});

test('예전 Paseo 사전점검은 읽기 전용이고, bootstrap이 만든 것만 지울 명령을 보여 주며 사용자 것은 확인만 권한다', t => {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-paseo-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), bin = join(root, 'bin'), fake = join(root, 'fake');
  for (const dir of [home, bin, fake]) mkdirSync(dir, { recursive: true });
  // launchctl 대역: print만 허용하고 $FAKE/<레이블>의 내용을 돌려준다. 다른 하위 명령이 오면 기록이 남는다.
  writeFileSync(join(bin, 'launchctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >>"$FAKE/calls"\n[ "$1" = print ] || exit 99\n' +
    'f="$FAKE/${2##*/}"; [ -f "$f" ] || exit 113; cat "$f"\n', { mode: 0o755 });
  const run = () => spawnSync('/bin/bash', [join(repo, 'scripts/paseo-retire-check.sh')], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, FAKE: fake }, encoding: 'utf8' });
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /할 일 없음/);

  const agents = join(home, 'Library/LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const plistOf = label => join(agents, `${label}.plist`);
  const job = (label, path, running) => writeFileSync(join(fake, label), `gui/501/${label} = {\n\tpath = ${path}\n\tstate = ${running ? 'running\n\tpid = 42' : 'not running'}\n}\n`);
  writeFileSync(plistOf('local.bootstrap.paseo'), '<string>/bin/bash</string><string>/x/scripts/paseo-daemon-ensure.sh</string>');
  job('local.bootstrap.paseo', plistOf('local.bootstrap.paseo'), false);
  writeFileSync(plistOf('local.bootstrap.paseo-upgrade'), '<string>my own job</string>');
  const bin2 = join(home, '.local/bin');
  mkdirSync(bin2, { recursive: true });
  symlinkSync('/Applications/Paseo.app/Contents/Resources/bin/paseo', join(bin2, 'paseo'));
  for (const dir of ['.agents/skills', '.claude/skills']) mkdirSync(join(home, dir), { recursive: true });
  symlinkSync('/x/bootstrap/agents/skills/yw-paseo-cleanup', join(home, '.agents/skills/yw-paseo-cleanup'));
  mkdirSync(join(home, '.claude/skills/yw-paseo-cleanup'));
  mkdirSync(join(home, '.config/bootstrap'), { recursive: true });
  mkdirSync(join(home, '.paseo'));
  writeFileSync(join(home, '.config/bootstrap/host-id'), 'ORCA-1\n');
  writeFileSync(join(home, '.paseo/server-id'), 'srv_a\n');

  result = run();
  assert.equal(result.status, 1, result.stderr);
  const out = result.stdout;
  assert.match(out, /local\.bootstrap\.paseo: 등록이 남아 있음\n\s+launchctl bootout gui\/\d+\/local\.bootstrap\.paseo && rm '.*local\.bootstrap\.paseo\.plist'/);
  assert.match(out, /local\.bootstrap\.paseo-upgrade: plist가 bootstrap 생성본과 다름/);
  assert.doesNotMatch(out, /rm '.*paseo-upgrade\.plist'/, '사용자 plist는 지우라고 하지 않는다');
  assert.match(out, /rm '.*\.local\/bin\/paseo'/);
  assert.match(out, /rm '.*\.agents\/skills\/yw-paseo-cleanup'/);
  assert.doesNotMatch(out, /\.claude\/skills\/yw-paseo-cleanup/, '같은 이름의 개인 폴더는 그대로');
  assert.match(out, /host-id와 ~\/\.paseo\/server-id가 다름/);
  assert.doesNotMatch(out, /ORCA-1|srv_a/, '기기 ID 값은 출력하지 않는다');
  assert.match(out, /남은 Paseo 앱·데이터: .*\.paseo/);

  // 다른 경로에서 로드됐거나 실행 중인 등록은 내리라고 하지 않는다.
  job('local.bootstrap.paseo', '/tmp/other.plist', false);
  assert.match(run().stdout, /local\.bootstrap\.paseo: 다른 경로에서 로드된 등록[^\n]*\n\s+이 기기의 bootstrap 등록이 아니다/);
  job('local.bootstrap.paseo', plistOf('local.bootstrap.paseo'), true);
  assert.match(run().stdout, /local\.bootstrap\.paseo: 실행 중/);
  rmSync(plistOf('local.bootstrap.paseo'));
  symlinkSync(join(root, 'target'), plistOf('local.bootstrap.paseo'));
  assert.match(run().stdout, /local\.bootstrap\.paseo: plist 자리에 링크/);
  assert.equal(readlinkSync(plistOf('local.bootstrap.paseo')), join(root, 'target'));
  assert.deepEqual([...new Set(readFileSync(join(fake, 'calls'), 'utf8').trim().split('\n').map(line => line.split(' ')[0]))], ['print'], 'launchctl은 조회만');
  assert.equal(readFileSync(join(home, '.config/bootstrap/host-id'), 'utf8'), 'ORCA-1\n');
  assert.equal(readlinkSync(join(bin2, 'paseo')), '/Applications/Paseo.app/Contents/Resources/bin/paseo');
  assert.equal(readFileSync(plistOf('local.bootstrap.paseo-upgrade'), 'utf8'), '<string>my own job</string>');
});

test('macos 단계: dock-autohide 파일이 있으면 Dock을 숨기고, 없으면 기기에서 정한 숨김 값을 바꾸지 않는다', t => {
  const run = ({ autohide, file, xdg }) => {
    const fake = mkdtempSync(join(tmpdir(), 'bootstrap-dock-'));
    t.after(() => rmSync(fake, { recursive: true, force: true }));
    // defaults 대역: autohide 현재 값만 돌려주고 모든 호출을 남긴다.
    writeFileSync(join(fake, 'defaults'), `#!/bin/sh\nprintf '%s\\n' "$*" >>"${fake}/calls"\n` +
      `[ "$1 $3" = "read autohide" ] && { echo ${autohide}; exit 0; }\nexit 1\n`, { mode: 0o755 });
    const config = xdg ? join(fake, 'xdg') : null;
    const step = mockStep(t, '30-macos.sh', '', { PATH: `${fake}:/usr/bin:/bin`, DRY_RUN: '1', BOOTSTRAP_UNATTENDED: '1',
      XDG_CONFIG_HOME: config || '' });
    if (file) {
      const dir = join(config || join(step.root, 'home/.config'), 'bootstrap');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'dock-autohide'), '');
    }
    const result = file ? step.rerun() : step.result;
    const calls = readFileSync(join(fake, 'calls'), 'utf8');
    assert.doesNotMatch(calls, /^write/m, 'dry-run은 쓰지 않는다');
    return result.stdout + result.stderr;
  };
  for (const autohide of [0, 1]) {
    const out = run({ autohide, file: false });
    assert.doesNotMatch(out, /autohide/, `파일이 없으면 현재 값(${autohide})을 바꾸지 않는다`);
  }
  assert.match(run({ autohide: 0, file: true }), /\[dry-run\] defaults write com\.apple\.dock autohide -bool true/);
  assert.match(run({ autohide: 0, file: true, xdg: true }), /\[dry-run\] defaults write com\.apple\.dock autohide -bool true/, 'XDG_CONFIG_HOME의 파일');
  assert.match(run({ autohide: 1, file: true }), /Dock 자동 숨김 \(dock-autohide\)/);
});

test('role 명령은 scripts/role.sh로 넘기고, roles 단계는 켠 역할이 없으면 아무것도 하지 않는다', t => {
  const { root, run } = sandbox(t);
  const home = join(root, 'home');
  mkdirSync(home);
  copyFileSync(join(repo, 'scripts/role.sh'), join(root, 'scripts/role.sh'));
  const env = { ...process.env, BOOTSTRAP_ROOT: root, HOME: home, DRY_RUN: '0', XDG_STATE_HOME: join(root, 'state') };
  delete env.XDG_CONFIG_HOME;
  const bootstrap = (...args) => spawnSync('/bin/bash', [join(root, 'bootstrap.sh'), ...args], { env, encoding: 'utf8' });
  let result = bootstrap('role', 'status');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /기기 역할 없음/);
  result = bootstrap('role', 'status', 'verifier');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /verifier 꺼짐/);
  result = bootstrap('role');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /role add verifier/);
  assert.match(run('--help').stdout, /role add\|status\|remove verifier/);

  result = spawnSync('/bin/bash', [join(repo, 'scripts/steps/90-roles.sh')], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /기기 역할 없음/);
  assert.deepEqual(readdirSync(home), [], '역할이 없으면 홈을 건드리지 않는다');
});

test('doctor의 기기 역할 검사는 verifier에서만 기기 경고를 표시하고 기존 판정은 보존한다', t => {
  const { root } = sandbox(t);
  const home = join(root, 'home'), mock = join(root, 'mock');
  const roles = join(home, '.config/bootstrap/roles');
  mkdirSync(roles, { recursive: true });
  mkdirSync(mock);
  copyFileSync(join(repo, 'scripts/role.sh'), join(root, 'scripts/role.sh'));
  // 다른 doctor 검사는 기존대로 두고 역할 호출·경고·결과 집계 경계만 실행한다.
  // role의 준비 상태 검사는 role.test.mjs에서 검증하므로 여기서는 그 결과만 대역으로 둔다.
  const lib = join(root, 'scripts/lib.sh');
  writeFileSync(lib, readFileSync(lib, 'utf8') + '\nverifier_status() { verifier_health_warnings; return "${MOCK_ROLE_STATUS:-0}"; }\n');
  for (const [name, body] of Object.entries({
    sysctl: 'echo "vm.swapusage: total = 12288M used = ${MOCK_SWAP_USED:-8192}M"',
    // macOS처럼 comm이 첫 열이면 잘린 경로만 보인다.
    ps: 'if [ "$2" = "rss=,comm=" ]; then echo "${MOCK_RSS:-2097152} /System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/FSEvents.framework/Versions/A/Support/fseventsd"; else echo "/System/Library/   ${MOCK_RSS:-2097152}"; fi',
    pgrep: 'exit 0',
    docker: 'echo "unexpected Docker call" >&2; exit 99',
  })) writeFileSync(join(mock, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const doctor = readFileSync(join(repo, 'scripts/doctor.sh'), 'utf8');
  const block = doctor.slice(doctor.indexOf('step "기기 역할"'), doctor.indexOf('step "전원"'));
  const script = `set -uo pipefail
source "$BOOTSTRAP_ROOT/scripts/lib.sh"
failed=0; pending=0; verifier=0
[[ ! -f "$HOME/.config/bootstrap/roles/verifier" ]] || verifier=1
pass() { ok "$*"; }
miss() { fail "$*"; failed=$((failed + 1)); }
wait_for_user() { warn "$*"; pending=$((pending + 1)); }
${block}
[[ "$failed" == 0 ]] || exit 1
[[ "$pending" == 0 ]] || exit 2
`;
  const env = { ...process.env, HOME: home, BOOTSTRAP_ROOT: root, BOOTSTRAP_BREW_PREFIX: join(root, 'no-brew'),
    XDG_STATE_HOME: join(root, 'state'), PATH: `${mock}:${process.env.PATH}` };
  const run = (extra = {}) => spawnSync('/bin/bash', ['-c', script], { env: { ...env, ...extra }, encoding: 'utf8' });
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /verifier 기기 상태/);
  writeFileSync(join(roles, 'verifier'), '');
  result = run({ MOCK_SWAP_USED: '8191', MOCK_RSS: '2097151' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /verifier 기기 상태/);
  for (const code of [0, 2, 1]) {
    result = run({ MOCK_ROLE_STATUS: String(code) });
    assert.equal(result.status, code, result.stderr);
    assert.match(result.stderr, /기기 상태: swap 사용량 8\.0 GiB/);
    assert.match(result.stderr, /기기 상태: fseventsd RSS 2\.00 GiB/);
    assert.doesNotMatch(result.stderr, /unexpected Docker/);
  }
});

test('모든 bash 스크립트는 변수 이름 바로 뒤에 비ASCII 문자를 붙이지 않는다', () => {
  const files = ['bootstrap.sh', 'install.sh', ...readdirSync(join(repo, 'scripts'), { recursive: true })
    .filter(name => name.endsWith('.sh')).map(name => join('scripts', name))];
  assert.ok(files.includes(join('scripts', 'steps', '64-orca.sh')));
  for (const file of files) {
    // UTF-8 로캘의 bash 3.2는 변수 이름 바로 뒤의 비ASCII 문자를 이름의 일부로 읽어 set -u에서 멈춘다: ${installed}로 처럼 쓴다.
    assert.doesNotMatch(readFileSync(join(repo, file), 'utf8'), /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/, `${file}: 변수 뒤에 붙은 비ASCII 문자`);
  }
});
