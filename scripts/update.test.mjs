import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, rmSync, utimesSync, lstatSync, readdirSync, symlinkSync, readlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repo = fileURLToPath(new URL('../', import.meta.url));
const gitEnv = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
// 단계 대역: 이름과 무인 실행 여부를 기록하고, $MOCK/exit-<이름>이 있으면 그 코드로 끝난다.
const mockStep = name => `#!/usr/bin/env bash
printf '%s %s\\n' ${name} "\${BOOTSTRAP_UNATTENDED:-0}" >> "$MOCK/calls"
exit "$(cat "$MOCK/exit-${name}" 2>/dev/null || echo 0)"
`;
const STEPS = ['00-preflight', '20-homebrew', '35-power', '40-dotfiles', '65-paseo', '80-autoupdate'];

// 원격 저장소, 다른 기기(seed), 이 기기(work). 실제 update.sh·bootstrap.sh·lib.sh에 대역 단계를 붙인다.
function fixture(t, { paseo = true, cloudflare = true, env: extraEnv = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-update-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, 'remote.git'), seed = join(root, 'seed'), work = join(root, 'work');
  const mock = join(root, 'mock'), bin = join(root, 'bin'), state = join(root, 'state/bootstrap/update');
  for (const dir of [seed, mock, bin]) mkdirSync(dir, { recursive: true });
  const basePath = process.env.PATH.split(':')
    .filter(dir => paseo || !existsSync(join(dir, 'paseo')))
    .filter(dir => cloudflare || !existsSync(join(dir, 'cloudflare')))
    .join(':');
  const env = { ...process.env, ...gitEnv, HOME: join(root, 'home'), XDG_STATE_HOME: join(root, 'state'),
    XDG_CONFIG_HOME: join(root, 'config'), PATH: `${bin}:${basePath}`, MOCK: mock, DRY_RUN: '0', ASSUME_YES: '0',
    // lib.sh가 Homebrew 경로를 대역보다 앞에 넣지 않게 한다. Homebrew에 설치된 실제 CLI를 부르면 안 된다.
    BOOTSTRAP_BREW_PREFIX: join(root, 'no-brew'), BOOTSTRAP_CLI_UPDATE_TIMEOUT: '3' };
  for (const key of ['BOOTSTRAP_ROOT', 'BOOTSTRAP_LOCKED', 'BOOTSTRAP_UNATTENDED', 'BOOTSTRAP_RESULTS', 'BOOTSTRAP_CLIS_CHECKED', 'PASEO_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete env[key];
  Object.assign(env, extraEnv);
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  // 알림 대역: macOS 알림과 휴대폰 알림 내용을 남긴다.
  writeFileSync(join(bin, 'osascript'), '#!/bin/sh\nshift 6; printf "%s | %s\\n" "$1" "$2" >> "$MOCK/notify"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'curl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MOCK/push"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'ps'), '#!/bin/sh\nprintf \'%s\\n\' codex\n', { mode: 0o755 });
  writeFileSync(join(bin, 'scutil'), '#!/bin/sh\necho TestMac\n', { mode: 0o755 });
  writeFileSync(join(bin, 'pmset'), '#!/bin/sh\necho "AC Power"\n', { mode: 0o755 });
  symlinkSync(process.execPath, join(bin, 'node'));
  // Paseo가 있는 기기를 흉내 낸다. 없는 기기는 Paseo 기기 연결 맞춤을 건너뛴다 (agents/orca.md).
  if (paseo) writeFileSync(join(bin, 'paseo'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // 다른 도구의 동명 cf. Cloudflare CLI가 cf를 부르면 기록이 남는다.
  writeFileSync(join(bin, 'cf'), `#!/bin/sh
case "$1" in
  --version) echo 'cf 1.0' ;;
  *) printf '%s\\n' "$*" >> "$MOCK/cf-called" ;;
esac
`, { mode: 0o755 });
  // CLI 대역: update·upgrade·self-update 호출을 남긴다. opencode는 설치된 기기에서도 올리지 않는지 보려고 둔다. $MOCK/next-<이름>이 있으면 그 버전으로 올리고, $MOCK/exit-cli-<이름>의 코드로 끝난다.
  const cliMocks = [['claude', 'update'], ['codex', 'update'], ['opencode', 'update|upgrade']];
  if (cloudflare) cliMocks.push(['cloudflare', 'self-update']);
  for (const [name, sub] of cliMocks) {
    writeFileSync(join(bin, name), `#!/bin/sh
case "$1" in
  --version) cat "$MOCK/version-${name}" 2>/dev/null || echo '${name} 1.0' ;;
  ${sub})
    printf '%s\\n' "${name} $1" >> "$MOCK/cli"
    if [ "${name}" = codex ] && [ "$1" = update ]; then printf '%s\\n' "\${CODEX_HOME-<unset>}" >> "$MOCK/codex-home"; fi
    if [ -f "$MOCK/hang-${name}" ]; then echo $$ > "$MOCK/hang-pid"; trap '' TERM; while :; do sleep 1; done; fi
    code="$(cat "$MOCK/exit-cli-${name}" 2>/dev/null || echo 0)"
    if [ "$code" != 0 ]; then echo 'download failed'; exit "$code"; fi
    if [ -f "$MOCK/next-${name}" ]; then mv "$MOCK/next-${name}" "$MOCK/version-${name}"; fi ;;
esac
`, { mode: 0o755 });
  }

  const write = (dir, files) => {
    for (const [path, content] of Object.entries(files)) {
      const target = join(dir, path);
      if (content === null) { rmSync(target, { force: true }); continue; }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, { mode: 0o755 });
    }
  };
  for (const path of ['bootstrap.sh', 'scripts/lib.sh', 'scripts/update.sh']) {
    mkdirSync(dirname(join(seed, path)), { recursive: true });
    copyFileSync(join(repo, path), join(seed, path));
  }
  write(seed, {
    'scripts/doctor.sh': 'exit 0\n',
    // Paseo 등록 대기 판별·등록 재확인 대역. 기본 판별은 대상(0), 실제 등록 재확인은 아직 대기(2)를 돌려준다.
    'scripts/launch-agents.mjs': "import { appendFileSync, existsSync, readFileSync } from 'node:fs';\n" +
      "const args = process.argv.slice(2);\n" +
      "appendFileSync(process.env.MOCK + '/launch-agents', args.join(' ') + '\\n');\n" +
      "const code = name => existsSync(process.env.MOCK + '/' + name) ? Number(readFileSync(process.env.MOCK + '/' + name, 'utf8')) : null;\n" +
      "if (args.includes('--paseo-reload-pending')) process.exit(code('paseo-reload-pending-exit') ?? 0);\n" +
      "if (args.includes('--only') && args.includes('paseo')) process.exit(code('launch-agents-exit') ?? 2);\n" +
      "process.exit(1);\n",
    'scripts/paseo-plugins.mjs': "import { appendFileSync } from 'node:fs';\n" +
      "appendFileSync(process.env.MOCK + '/plugins', process.argv.slice(2).join(' ') + '\\n');\n",
    // host work 맞춤 대역: 인자를 남기고, $MOCK/host-work-out이 있으면 그 내용을 출력한다.
    // $MOCK/host-work-hang이 있으면 TERM을 무시하고 멈춘다.
    'scripts/paseo-host-work.mjs': "import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';\n" +
      "appendFileSync(process.env.MOCK + '/host-work', `run ${process.argv.slice(2).join(' ')}\\n`);\n" +
      "if (existsSync(process.env.MOCK + '/host-work-out')) process.stdout.write(readFileSync(process.env.MOCK + '/host-work-out'));\n" +
      "if (existsSync(process.env.MOCK + '/host-work-hang')) { writeFileSync(process.env.MOCK + '/host-work-pid', String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }\n",
    // Sites CLI 연결 대역: 인자를 남기고, $MOCK/sites-out이 있으면 그 내용을 출력한다. sites-exit는 종료 3, sites-hang은 TERM을 무시하고 멈춘다.
    'scripts/sites-cli.mjs': "import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';\n" +
      "appendFileSync(process.env.MOCK + '/sites', `run ${process.argv.slice(2).join(' ')}\\n`);\n" +
      "if (existsSync(process.env.MOCK + '/sites-out')) process.stdout.write(readFileSync(process.env.MOCK + '/sites-out'));\n" +
      "if (existsSync(process.env.MOCK + '/sites-exit')) process.exit(3);\n" +
      "if (existsSync(process.env.MOCK + '/sites-hang')) { writeFileSync(process.env.MOCK + '/sites-pid', String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }\n",
    // Tailscale 연결 대역: 인자를 남기고, $MOCK/tailnet-out이 있으면 그 내용을 출력한다.
    'scripts/paseo-tailnet.mjs': "import { appendFileSync, existsSync, readFileSync } from 'node:fs';\n" +
      "appendFileSync(process.env.MOCK + '/tailnet', `run ${process.argv.slice(2).join(' ')}\\n`);\n" +
      "if (existsSync(process.env.MOCK + '/tailnet-out')) process.stdout.write(readFileSync(process.env.MOCK + '/tailnet-out'));\n",
    // API 키 맞춤 대역: 인자를 남기고, $MOCK/api-keys-out이 있으면 그 내용을 출력한다.
    'scripts/paseo-api-key.py': "import os, sys\nmock = os.environ['MOCK']\n" +
      "open(mock + '/api-keys', 'a').write('run ' + ' '.join(sys.argv[1:]) + '\\n')\n" +
      "os.path.exists(mock + '/api-keys-out') and sys.stdout.write(open(mock + '/api-keys-out').read())\n",
    'scripts/paseo-profiles.mjs': "import { appendFileSync, existsSync, readFileSync } from 'node:fs';\n" +
      "appendFileSync(process.env.MOCK + '/calls', `paseo-profiles ${process.argv.slice(2).join(' ')}\\n`);\n" +
      "if (existsSync(process.env.MOCK + '/paseo-profiles-exit')) process.exit(Number(readFileSync(process.env.MOCK + '/paseo-profiles-exit', 'utf8')) || 1);\n",
    'README.md': 'readme\n', 'Brewfile': 'brew "git"\n', 'home/zsh/.zshrc': '# zsh\n', 'agents/paseo-profiles.json': '[]\n',
    // paseo 단계는 등록만 대기(2)이고 다른 대기 사유가 없을 때 결과 옆에 등록 전용 대기 표시를 남긴다.
    'scripts/steps/65-paseo.sh': `#!/usr/bin/env bash
printf '%s %s\n' paseo "\${BOOTSTRAP_UNATTENDED:-0}" >> "$MOCK/calls"
code="$(cat "$MOCK/exit-paseo" 2>/dev/null || echo 0)"
if [[ "$code" == 2 && -n "\${BOOTSTRAP_RESULTS:-}" && ! -e "$MOCK/paseo-other-pending" ]]; then : >"\${BOOTSTRAP_RESULTS}.paseo-launch"; fi
exit "$code"
`,
    ...Object.fromEntries(STEPS.filter(file => file !== '65-paseo').map(file => [`scripts/steps/${file}.sh`, mockStep(file.replace(/^\d+-/, ''))])),
  });
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'clone', '-q', remote, work);

  const read = path => existsSync(path) ? readFileSync(path, 'utf8') : '';
  const lines = path => read(path).split('\n').filter(Boolean);
  return {
    root, work, mock, state, git,
    // 다른 기기에서 고치고 push한다.
    push(files) {
      write(seed, files);
      git(seed, 'add', '.');
      git(seed, 'commit', '-q', '-m', Object.keys(files).join(' '));
      git(seed, 'push', '-q');
    },
    update: (...args) => spawnSync('/bin/bash', [join(work, 'bootstrap.sh'), 'update', ...args], { env, encoding: 'utf8' }),
    migrate: () => spawnSync('/bin/bash', [join(work, 'bootstrap.sh'), '--only', 'dotfiles', '--migrate-claude-settings'], { env, encoding: 'utf8' }),
    install: () => spawnSync('/bin/bash', [join(work, 'bootstrap.sh')], { env, encoding: 'utf8' }),
    // 기록된 단계 호출을 돌려주고 비운다.
    calls() { const result = lines(join(mock, 'calls')); rmSync(join(mock, 'calls'), { force: true }); return result; },
    notifications: () => lines(join(mock, 'notify')),
    pushes: () => read(join(mock, 'push')),
    status: () => Object.fromEntries(lines(join(state, 'status')).map(line => [line.split('=')[0], line.slice(line.indexOf('=') + 1)])),
    applied: () => read(join(state, 'applied')).trim(),
    head: () => git(work, 'rev-parse', 'HEAD'),
    remoteHead: () => git(remote, 'rev-parse', 'main'),
    // 기록된 에이전트 CLI update 호출을 돌려주고 비운다.
    cli() { const result = lines(join(mock, 'cli')); rmSync(join(mock, 'cli'), { force: true }); return result; },
    exitWith: (name, code) => code === null ? rmSync(join(mock, `exit-${name}`), { force: true }) : writeFileSync(join(mock, `exit-${name}`), String(code)),
  };
}
// codex 대역을 standalone 설치 구조(버전 폴더의 실제 파일, current 링크, PATH 링크)로 옮긴다.
function installStandaloneCodex(f, codexHome) {
  const pathCodex = join(f.root, 'bin/codex');
  const release = join(codexHome, 'packages/standalone/releases/1.0-aarch64-apple-darwin');
  mkdirSync(join(release, 'bin'), { recursive: true });
  writeFileSync(join(release, 'bin/codex'), readFileSync(pathCodex), { mode: 0o755 });
  symlinkSync('bin/codex', join(release, 'codex'));
  mkdirSync(join(codexHome, 'packages/standalone'), { recursive: true });
  symlinkSync(release, join(codexHome, 'packages/standalone/current'));
  rmSync(pathCodex);
  symlinkSync(join(codexHome, 'packages/standalone/current/bin/codex'), pathCodex);
}

const output = result => result.stdout + result.stderr;

test('bootstrap 갱신에서는 플러그인 새 버전을 조회하지 않는다', t => {
  const f = fixture(t);
  const bin = join(f.root, 'bin', 'paseo');
  writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const calls = join(f.mock, 'plugins');
  assert.equal(f.update('--auto').status, 0);
  assert.equal(f.update('--auto').status, 0);
  assert.equal(f.update().status, 0);
  assert.equal(existsSync(calls), false);
  assert.equal(f.applied(), f.head());
});

test('Paseo가 없는 Orca 기기는 프로필 갱신을 실행하지 않고 수동 대기로 남기지 않는다', t => {
  const f = fixture(t, { paseo: false });
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  writeFileSync(join(f.mock, 'paseo-profiles-exit'), '2');
  f.push({ 'agents/paseo-profiles.json': '[1]\n' });
  const dry = f.update('--dry-run');
  assert.equal(dry.status, 0, output(dry));
  assert.match(dry.stdout, /\[dry-run\] 실행할 단계: paseo paseo-profiles$/m);
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['paseo 1']);
  assert.equal(f.status().result, 'ok');
  assert.equal(f.status().pending, '');
});

test('Paseo 단계가 도중에 CLI를 복구하면 node와 paseo가 같은 PATH 디렉터리여도 이어서 프로필을 갱신한다', t => {
  const same = mkdtempSync(join(tmpdir(), 'bootstrap-node-paseo-'));
  t.after(() => rmSync(same, { recursive: true, force: true }));
  symlinkSync(process.execPath, join(same, 'node'));
  writeFileSync(join(same, 'paseo'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${same}:/usr/bin:/bin:/usr/sbin:/sbin`;
  t.after(() => { process.env.PATH = oldPath; });
  const f = fixture(t, { paseo: false });
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  const paseoPath = JSON.stringify(join(f.root, 'bin/paseo'));
  const step = `#!/usr/bin/env bash
printf '%s %s\\n' paseo "\${BOOTSTRAP_UNATTENDED:-0}" >> "$MOCK/calls"
printf '%s\\n' '#!/bin/sh' 'exit 0' > ${paseoPath}
chmod 755 ${paseoPath}
`;
  f.push({ 'agents/paseo-profiles.json': '[1]\n', 'scripts/steps/65-paseo.sh': step });
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['paseo 1', 'paseo-profiles --update']);
  assert.equal(f.status().result, 'ok');
});

test('기존 Paseo 설정이 있고 CLI가 일시 장애면 실패로 남기고 복구 뒤 갱신한다', t => {
  const f = fixture(t, { paseo: false });
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  const home = join(f.root, 'home');
  mkdirSync(join(home, '.paseo'), { recursive: true });
  writeFileSync(join(home, '.paseo/config.json'), '{}\n');
  writeFileSync(join(f.mock, 'paseo-profiles-exit'), '1');
  f.push({ 'agents/paseo-profiles.json': '[1]\n' });
  let result = f.update('--auto');
  assert.equal(result.status, 1, output(result));
  assert.deepEqual(f.calls(), ['paseo 1', 'paseo-profiles --update']);
  assert.equal(f.status().result, 'failed');
  assert.match(f.status().failed, /paseo-profiles/);
  rmSync(join(f.mock, 'paseo-profiles-exit'));
  writeFileSync(join(f.root, 'bin/paseo'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['paseo-profiles --update']);
  assert.equal(f.status().result, 'ok');
  assert.equal(f.status().failed, '');
});

test('처음에는 preflight를 뺀 전 단계, 이후에는 바뀐 파일에 해당하는 단계만 무인으로 실행한다', t => {
  const f = fixture(t);
  let result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['homebrew 1', 'power 1', 'dotfiles 1', 'paseo 1', 'autoupdate 1']);
  assert.equal(f.status().result, 'ok');
  assert.equal(f.status().banner, '');
  assert.equal(f.applied(), f.head());
  assert.equal(f.notifications().length, 1);
  assert.match(f.notifications()[0], /^bootstrap 적용됨 \|/);
  assert.ok(existsSync(join(f.state, 'checked')));
  assert.ok(!existsSync(join(f.root, 'state/bootstrap/lock')), '끝나면 잠금을 푼다');

  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), [], '바뀐 것이 없으면 아무것도 실행하지 않음');

  f.push({ 'README.md': 'docs\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.equal(f.head(), f.remoteHead(), 'fast-forward로 받음');
  assert.deepEqual(f.calls(), [], '문서 변경은 실행할 단계가 없음');
  assert.equal(f.applied(), f.head());
  assert.equal(f.notifications().length, 1, '실행한 것이 없으면 알리지 않음');

  f.push({ 'home/zsh/.zshrc': '# changed\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['dotfiles 1']);

  f.push({ 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['paseo 1'], '플러그인 목록은 paseo 단계만');

  f.push({ 'agents/paseo-profiles.json': '[1]\n', 'Brewfile': 'brew "gh"\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['homebrew 1', 'paseo 1', 'paseo-profiles --update'], '실행 순서대로 한 번씩');

  f.push({ 'scripts/steps/35-power.sh': mockStep('power') + '# changed\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['power 1']);
  assert.equal(f.notifications().length, 5);

  f.push({ 'scripts/paseo-api-key.py': '# importer\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['paseo 1'], '음성 키 스크립트는 paseo 단계만');
  for (const path of ['scripts/pi-api-key.py', 'scripts/infisical.mjs', 'scripts/host-table.mjs']) {
    f.push({ [path]: '# shared\n' });
    assert.equal(f.update('--auto').status, 0);
    assert.deepEqual(f.calls(), ['paseo 1'], `paseo 단계가 쓰는 공용 모듈: ${path}`);
  }

  f.push({ 'scripts/steps/90-roles.sh': mockStep('roles') });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['roles 1'], '새 단계 파일은 그 단계');
  f.push({ 'scripts/role.sh': '# role\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['roles 1'], '역할 코드는 roles 단계');
  f.push({ 'scripts/verifier-logs.sh': '# verifier-logs\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['roles 1'], '읽기 전용 SSH 강제 명령도 roles 단계');

  f.push({ 'scripts/verifier-clock.mjs': '// verifier-clock\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['roles 1'], 'guest clock helper도 roles 단계');

  f.push({ 'home/한글 파일': 'x\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['dotfiles 1'], '비ASCII 경로도 따옴표 없이 경로 규칙과 비교');
});

test('새 사용자 스킬 원본이 오면 paseo 단계로 연결하고 내용 갱신도 반영한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  const skillPath = 'agents/skills/yw-paseo-cleanup/SKILL.md';
  f.push({ [skillPath]: 'cleanup skill v1\n' });
  let result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['paseo 1']);
  assert.equal(readFileSync(join(f.work, skillPath), 'utf8'), 'cleanup skill v1\n');
  f.push({ [skillPath]: 'cleanup skill v2\n' });
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['paseo 1']);
  assert.equal(readFileSync(join(f.work, skillPath), 'utf8'), 'cleanup skill v2\n');
});

test('orca 단계가 있으면 orca-serve·orca-plugins·스킬 변경 시 orca 단계를 실행한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('orca', 2);
  f.push({
    'scripts/steps/64-orca.sh': mockStep('orca'),
    'scripts/orca-serve.mjs': '// v1\n',
  });
  let result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.deepEqual(f.calls(), ['orca 1']);
  assert.equal(f.status().pending, 'orca');
  f.exitWith('orca', null);
  f.push({ 'agents/orca-plugins.json': readFileSync(join(repo, 'agents/orca-plugins.json'), 'utf8') });
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['orca 1']);
  assert.equal(f.status().pending, '', '목록 변경 후 성공한 orca 단계의 기존 대기를 해소한다');
  f.push({ 'scripts/orca-plugins.mjs': '// v1\n' });
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['orca 1']);
  f.push({ 'agents/skills/yw-workspace/SKILL.md': 'ws skill\n' });
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['orca 1', 'paseo 1']);
});

test('수동 작업 대기는 자동으로 반복하지 않고, 터미널에서 실행하면 다시 실행한다', t => {
  const f = fixture(t);
  mkdirSync(join(f.root, 'config/bootstrap'), { recursive: true });
  writeFileSync(join(f.root, 'config/bootstrap/notify-url'), 'https://ntfy.example/topic\n');
  f.exitWith('power', 2);
  let result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  f.calls();
  assert.equal(f.status().result, 'pending');
  assert.equal(f.status().pending, 'power');
  assert.match(f.status().banner, /수동 작업 대기: power → .*bootstrap\.sh update/);
  assert.equal(f.applied(), f.head(), '대기는 적용 기록을 막지 않음');
  assert.match(f.notifications().at(-1), /^bootstrap 수동 작업 대기 \| power/);
  assert.match(f.pushes(), /TestMac: bootstrap 수동 작업 대기/);
  assert.match(f.pushes(), /https:\/\/ntfy\.example\/topic/);

  const notified = f.notifications().length;
  f.push({ 'home/zsh/.zshrc': '# changed\n' });
  result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.deepEqual(f.calls(), ['dotfiles 1'], '대기 단계는 자동으로 다시 실행하지 않음');
  assert.equal(f.status().pending, 'power', '대기는 계속 남음');
  assert.equal(f.notifications().length, notified, '같은 대기는 새 커밋에도 다시 알리지 않음');

  f.exitWith('power', null);
  result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['power 0'], '터미널 실행은 대기 단계를 사람이 있는 상태로 다시 실행');
  assert.equal(f.status().result, 'ok');
  assert.equal(f.status().banner, '');
});

test('스킬 삭제 갱신은 기존 설치 링크만 정리하고 사용자 스킬·LaunchAgent·기존 yw-heavy를 보존한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  const oldSkills = { 'agents/skills/yw-supervisor/SKILL.md': 'old supervisor\n', 'agents/skills/yw-chief-supervisor/SKILL.md': 'old chief\n' };
  f.push(oldSkills);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  const home = join(f.root, 'home');
  const agents = join(home, '.agents/skills'), claude = join(home, '.claude/skills');
  const personal = join(f.root, 'personal-skill');
  mkdirSync(agents, { recursive: true });
  mkdirSync(claude, { recursive: true });
  mkdirSync(personal);
  writeFileSync(join(personal, 'SKILL.md'), 'personal');
  symlinkSync(realpathSync(join(f.work, 'agents/skills/yw-supervisor')), join(agents, 'yw-supervisor'), 'dir');
  symlinkSync(realpathSync(join(f.work, 'agents/skills/yw-chief-supervisor')), join(claude, 'yw-chief-supervisor'), 'dir');
  symlinkSync(personal, join(agents, 'my-skill'), 'dir');
  symlinkSync(join(f.work, 'agents/skills/yw-supervisor'), join(agents, 'my-alias'), 'dir');
  mkdirSync(join(claude, 'my-file'));
  writeFileSync(join(claude, 'my-file/SKILL.md'), 'user skill');
  const launch = join(home, 'Library/LaunchAgents');
  mkdirSync(launch, { recursive: true });
  writeFileSync(join(launch, 'local.bootstrap.update.plist'), 'update plist');
  writeFileSync(join(launch, 'com.example.user.plist'), 'user service');
  const heavyBin = join(home, '.local/bin/yw-heavy');
  mkdirSync(dirname(heavyBin), { recursive: true });
  writeFileSync(heavyBin, '#!/bin/bash\n# 공용 heavy 대기열\n', { mode: 0o755 });
  const queueLock = join(f.root, 'yw-heavy-queue');
  writeFileSync(queueLock, 'queue');

  const paseoStep = '#!/usr/bin/env bash\nprintf \'%s %s\\n\' paseo "${BOOTSTRAP_UNATTENDED:-0}" >> "$MOCK/calls"\nnode "$BOOTSTRAP_ROOT/scripts/agent-skills.mjs" --home "$HOME"\n';
  f.push({
    'agents/skills/yw-supervisor/SKILL.md': null,
    'agents/skills/yw-chief-supervisor/SKILL.md': null,
    'agents/skills/yw-workspace/SKILL.md': readFileSync(join(repo, 'agents/skills/yw-workspace/SKILL.md'), 'utf8'),
    'agents/skills/yw-paseo-cleanup/SKILL.md': readFileSync(join(repo, 'agents/skills/yw-paseo-cleanup/SKILL.md'), 'utf8'),
    'scripts/agent-skills.mjs': readFileSync(join(repo, 'scripts/agent-skills.mjs'), 'utf8'),
    'scripts/skill-paths.mjs': readFileSync(join(repo, 'scripts/skill-paths.mjs'), 'utf8'),
    'scripts/steps/65-paseo.sh': paseoStep,
  });
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['paseo 1']);
  for (const stale of [join(agents, 'yw-supervisor'), join(claude, 'yw-chief-supervisor')]) {
    assert.throws(() => lstatSync(stale), { code: 'ENOENT' });
  }
  assert.equal(readlinkSync(join(agents, 'my-skill')), personal);
  assert.equal(readlinkSync(join(agents, 'my-alias')), join(f.work, 'agents/skills/yw-supervisor'), '개인 별칭은 보존');
  assert.equal(readFileSync(join(claude, 'my-file/SKILL.md'), 'utf8'), 'user skill');
  assert.equal(readlinkSync(join(agents, 'yw-workspace')), realpathSync(join(f.work, 'agents/skills/yw-workspace')));
  assert.equal(readlinkSync(join(claude, 'yw-paseo-cleanup')), realpathSync(join(f.work, 'agents/skills/yw-paseo-cleanup')));
  assert.equal(readFileSync(join(launch, 'local.bootstrap.update.plist'), 'utf8'), 'update plist');
  assert.equal(readFileSync(join(launch, 'com.example.user.plist'), 'utf8'), 'user service');
  assert.equal(readFileSync(heavyBin, 'utf8'), '#!/bin/bash\n# 공용 heavy 대기열\n');
  assert.equal(readFileSync(queueLock, 'utf8'), 'queue');
});

test('실패한 단계만 이어서 다시 시도하고, 같은 커밋은 한 시간 뒤에 자동으로 다시 시도한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('homebrew', 3);
  f.push({ 'Brewfile': 'brew "gh"\n', 'agents/paseo-profiles.json': '[1]\n' });
  let result = f.update('--auto');
  assert.equal(result.status, 1, output(result));
  assert.deepEqual(f.calls(), ['homebrew 1', 'paseo 1', 'paseo-profiles --update']);
  assert.equal(f.status().result, 'failed');
  assert.equal(f.status().failed, 'homebrew');
  assert.match(f.status().banner, /갱신 실패: homebrew .*update\.log/);
  assert.equal(f.applied(), f.head(), '적용 기록은 옮기고 실패한 단계는 상태로 이어 감');
  assert.match(f.notifications().at(-1), /^bootstrap 실패 \| homebrew/);
  const notified = f.notifications().length;

  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), [], '한 시간 안에는 다시 시도하지 않음');

  f.push({ 'home/zsh/.zshrc': '# changed\n' });
  assert.equal(f.update('--auto').status, 1);
  assert.deepEqual(f.calls(), ['homebrew 1', 'dotfiles 1'], '새 커밋이 오면 바로, 성공했던 단계(paseo)는 반복하지 않음');
  assert.equal(f.notifications().length, notified, '같은 실패는 다시 알리지 않음');

  f.exitWith('homebrew', null);
  result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['homebrew 0'], '터미널 실행은 바로 다시 시도');
  assert.equal(f.status().result, 'ok');
  assert.equal(f.notifications().length, notified, '터미널 실행은 알림을 보내지 않음');
});

test('받은 커밋의 update.sh 규칙으로 단계를 고른다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  const script = readFileSync(join(repo, 'scripts/update.sh'), 'utf8');
  const rule = '      home/*) out="$out dotfiles" ;;\n';
  assert.ok(script.includes(rule));
  f.push({ 'scripts/update.sh': script.replace(rule, rule + '      extra/*) out="$out dotfiles" ;;\n'), 'extra/file': 'x\n' });
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['dotfiles 1']);
  assert.equal((result.stdout.match(/^\[\d{4}-/gm) || []).length, 1, '다시 시작해도 시각은 한 번만 기록');
  assert.ok(!existsSync(join(f.root, 'state/bootstrap/lock')), '다시 시작한 뒤에도 잠금을 푼다');
});

test('실행 중에 이 기기로 들어온 커밋은 적용 기록에 넣지 않고 다음 갱신이 실행한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  // $MOCK/land가 있으면 dotfiles 단계가 도는 동안 이 기기에서 home/ 변경을 커밋한다.
  const land = 'if [[ -f "$MOCK/land" ]]; then rm "$MOCK/land"; echo x >>"$BOOTSTRAP_ROOT/home/landed"\n' +
    '  git -C "$BOOTSTRAP_ROOT" add home/landed && git -C "$BOOTSTRAP_ROOT" commit -q -m landed; fi\n';
  f.push({ 'scripts/steps/40-dotfiles.sh': mockStep('dotfiles').replace('exit ', land + 'exit ') });
  writeFileSync(join(f.mock, 'land'), '');
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['dotfiles 1']);
  assert.notEqual(f.head(), f.remoteHead(), '실행 중에 커밋이 들어옴');
  assert.equal(f.applied(), f.remoteHead(), '시작한 커밋까지만 적용으로 기록');
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['dotfiles 1'], '들어온 커밋의 단계는 다음 갱신이 실행');
  assert.equal(f.applied(), f.head());

  const start = f.head();
  writeFileSync(join(f.mock, 'land'), '');
  assert.equal(f.install().status, 0);
  f.calls();
  assert.notEqual(f.head(), start);
  assert.equal(f.applied(), start, '전체 설치도 시작한 커밋을 기록');
});

test('Homebrew 자체가 실패하면 실행하지 못한 뒤 단계도 실패로 남긴다', t => {
  const f = fixture(t);
  f.exitWith('homebrew', 1);
  assert.equal(f.update('--auto').status, 1);
  assert.deepEqual(f.calls(), ['homebrew 1']);
  assert.equal(f.status().failed, 'homebrew power dotfiles paseo autoupdate');
  f.exitWith('homebrew', null);
  assert.equal(f.update().status, 0);
  assert.deepEqual(f.calls(), ['homebrew 0', 'power 0', 'dotfiles 0', 'paseo 0', 'autoupdate 0']);
});

test('커밋 안 된 변경이 있으면 새 커밋을 받지 않고 한 번만 알리며, 정리하면 이어서 적용한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  const head = f.head();
  writeFileSync(join(f.work, 'README.md'), 'local edit\n');
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), [], '새 커밋이 없으면 작업 중인 기기를 건드리지 않음');
  assert.notEqual(f.status().result, 'held');

  f.push({ 'home/zsh/.zshrc': '# changed\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.equal(f.head(), head, '받지 않음');
  assert.deepEqual(f.calls(), []);
  assert.equal(f.status().result, 'held');
  assert.match(f.status().banner, /커밋 안 된 변경/);
  assert.match(f.notifications().at(-1), /^bootstrap 갱신 보류/);
  const notified = f.notifications().length;
  assert.equal(f.update('--auto').status, 0);
  assert.equal(f.notifications().length, notified, '같은 보류는 한 번만 알림');

  const manual = f.update();
  assert.equal(manual.status, 1);
  assert.match(output(manual), /커밋 안 된 변경/);

  f.git(f.work, 'checkout', '--', 'README.md');
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), ['dotfiles 1']);
  assert.equal(f.status().result, 'ok');
});

test('키 순서만 바뀐 JSON은 되돌리고 받으며, 값이 바뀐 JSON은 보류한다', t => {
  const f = fixture(t);
  f.push({ 'home/claude/.claude/settings.json': '{\n  "a": true,\n  "theme": "dark",\n  "list": [1, 2]\n}\n' });
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  const settings = join(f.work, 'home/claude/.claude/settings.json');
  const reordered = '{\n  "theme": "dark",\n  "list": [1, 2],\n  "a": true\n}\n';

  writeFileSync(settings, reordered);
  f.push({ 'home/zsh/.zshrc': '# changed\n' });
  const dry = f.update('--dry-run');
  assert.equal(dry.status, 0);
  assert.match(output(dry), /\[dry-run\] 키 순서만 바뀐 home\/claude\/\.claude\/settings\.json 되돌리기/);
  assert.equal(readFileSync(settings, 'utf8'), reordered, 'dry-run은 되돌리지 않음');
  assert.equal(f.update('--auto').status, 0);
  assert.equal(f.head(), f.remoteHead(), '받음');
  assert.equal(f.git(f.work, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.deepEqual(f.calls(), ['dotfiles 1']);
  assert.equal(f.status().result, 'ok');

  writeFileSync(settings, '{\n  "theme": "light",\n  "list": [1, 2],\n  "a": true\n}\n');
  f.push({ 'home/zsh/.zshrc': '# again\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.notEqual(f.head(), f.remoteHead(), '값이 바뀌면 받지 않음');
  assert.equal(f.status().result, 'held');
  assert.match(readFileSync(settings, 'utf8'), /"light"/, '사용자 변경은 그대로');

  writeFileSync(settings, '{\n  "theme": "dark",\n  "list": [2, 1],\n  "a": true\n}\n');
  assert.equal(f.update('--auto').status, 0);
  assert.equal(f.status().result, 'held', '배열 순서는 값으로 본다');
});

// 전환 전 설치는 settings.json을 저장소에 연결한다. update는 이전과 같은 fast-forward 경로를 쓴다.
function linkedSettings(t) {
  const f = fixture(t);
  const path = 'home/claude/.claude/settings.json';
  const original = readFileSync(join(repo, path), 'utf8');
  const dotfiles = readFileSync(join(repo, 'scripts/steps/40-dotfiles.sh'), 'utf8');
  f.push({ [path]: original, 'scripts/steps/40-dotfiles.sh': `mkdir -p "$HOME/.claude"
ln -sf "$BOOTSTRAP_ROOT/${path}" "$HOME/.claude/settings.json"
` });
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  const local = join(f.root, 'home/.claude/settings.json');
  assert.ok(lstatSync(local).isSymbolicLink());
  f.calls();
  return { f, path, original, dotfiles, local };
}

test('자동 갱신은 기존 링크 전환을 pending으로 남기고 다른 단계와 후속 커밋 적용을 계속한다', t => {
  const { f, original, dotfiles, local } = linkedSettings(t);
  // 리뷰어의 마지막 cmp 직후 저장 주입. 자동 실행은 이 cmp 경로를 호출하지 않아야 한다.
  writeFileSync(join(f.root, 'bin/cmp'), `#!/bin/bash
/usr/bin/cmp "$@" || exit "$?"
touch "$MOCK/cmp-called"
printf '%s\\n' '{"theme":"late-save"}' > "$HOME/.claude/saved.json"
mv -f "$HOME/.claude/saved.json" "$HOME/.claude/settings.json"
`, { mode: 0o755 });
  f.push({ 'scripts/steps/40-dotfiles.sh': dotfiles, 'Brewfile': 'brew "gh"\n',
    'scripts/steps/65-paseo.sh': mockStep('paseo') + '# changed\n' });
  let result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.equal(f.status().result, 'pending');
  assert.equal(f.status().pending, 'dotfiles');
  assert.equal(f.status().failed, '');
  assert.deepEqual(f.calls(), ['homebrew 1', 'paseo 1'], '뒤 단계도 계속 실행');
  assert.equal(readFileSync(local, 'utf8'), original);
  assert.ok(lstatSync(local).isSymbolicLink());
  assert.ok(!existsSync(join(f.mock, 'cmp-called')));
  assert.equal(f.applied(), f.head());
  f.push({ 'README.md': 'next docs\n' });
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(f.head(), f.remoteHead());
  assert.equal(f.status().pending, 'dotfiles', '새 커밋을 받아도 수동 전환 대기는 유지');
  assert.deepEqual(f.calls(), []);
  assert.ok(lstatSync(local).isSymbolicLink());
});

test('링크 상태의 값 변경은 보류하고 전환 후 로컬 변경은 clean 상태로 새 커밋을 받는다', t => {
  const { f, path, original, dotfiles, local } = linkedSettings(t);
  const changed = JSON.stringify({ ...JSON.parse(original), theme: 'light', enabledPlugins: { 'sentry@sentry': true } });
  writeFileSync(local, changed);
  f.push({ 'scripts/steps/40-dotfiles.sh': dotfiles });
  let result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(f.status().result, 'held', '아직 링크인 동안 실제 값 변경은 보존하며 보류');
  assert.equal(readFileSync(local, 'utf8'), changed);
  f.git(f.work, 'checkout', '--', path); // 테스트에서 보존 확인을 마친 로컬 변경 정리
  result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.equal(f.head(), f.remoteHead());
  assert.ok(lstatSync(local).isSymbolicLink());
  assert.equal(f.status().pending, 'dotfiles');
  result = f.migrate();
  assert.equal(result.status, 0, output(result));
  assert.ok(lstatSync(local).isFile());
  assert.equal(readFileSync(local, 'utf8'), original);
  const backup = join(f.root, 'state/bootstrap/backup');
  const copies = readdirSync(backup, { recursive: true }).filter(p => p.endsWith('/.claude/settings.json'));
  assert.equal(copies.length, 1);
  assert.ok(lstatSync(join(backup, copies[0])).isFile());
  assert.equal(readFileSync(join(backup, copies[0]), 'utf8'), original);

  writeFileSync(local, changed);
  assert.equal(f.git(f.work, 'status', '--porcelain'), '', '도구가 값을 고쳐도 저장소는 clean');
  f.push({ [path]: JSON.stringify({ ...JSON.parse(original), theme: 'system' }) });
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(f.head(), f.remoteHead(), '로컬 설정 때문에 새 커밋을 보류하지 않는다');
  assert.equal(f.status().result, 'ok');
  assert.equal(readFileSync(local, 'utf8'), changed, '후속 초기값 변경도 로컬 값은 보존');
  assert.equal(readdirSync(backup, { recursive: true }).filter(p => p.endsWith('/.claude/settings.json')).length, 1);
  assert.equal(f.git(f.work, 'status', '--porcelain'), '');
});

test('fast-forward 후 앞 단계 실패와 자동 재시도 생략 중에도 기존 설정 링크를 읽을 수 있다', t => {
  const { f, original, dotfiles, local } = linkedSettings(t);
  f.push({ 'scripts/steps/40-dotfiles.sh': dotfiles, 'Brewfile': 'brew "gh"\n' });
  f.exitWith('homebrew', 1);
  const result = f.update('--auto');
  assert.equal(result.status, 1, output(result));
  assert.equal(f.head(), f.remoteHead(), 'fast-forward를 이미 마친 상태');
  assert.ok(lstatSync(local).isSymbolicLink(), '앞 단계 실패로 전환은 미실행');
  assert.equal(readFileSync(local, 'utf8'), original, '기존 링크는 계속 유효');
  f.calls();
  assert.equal(f.update('--auto').status, 0, '같은 커밋의 자동 재시도는 한 시간 생략');
  assert.deepEqual(f.calls(), []);
  assert.equal(readFileSync(local, 'utf8'), original);
  f.exitWith('homebrew', null);
  assert.equal(f.update().status, 2, '기본 수동 update도 전환하지 않음');
  assert.ok(lstatSync(local).isSymbolicLink());
  assert.equal(f.migrate().status, 0);
  assert.ok(lstatSync(local).isFile());
  assert.equal(f.update().status, 0, '전환 뒤 기존 pending을 정리');
  assert.equal(readFileSync(local, 'utf8'), original);
});

test('전환과 후속 초기값 변경 여러 커밋을 함께 받아도 기존 링크 대상의 현재 내용을 백업한다', t => {
  const { f, path, original, dotfiles, local } = linkedSettings(t);
  f.push({ 'scripts/steps/40-dotfiles.sh': dotfiles });
  const current = JSON.stringify({ ...JSON.parse(original), theme: 'system' });
  f.push({ [path]: current });
  const result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.equal(f.head(), f.remoteHead());
  assert.ok(lstatSync(local).isSymbolicLink());
  assert.equal(f.migrate().status, 0);
  assert.ok(lstatSync(local).isFile());
  // 전환 전까지는 같은 경로의 저장소 값 변경이 기존 링크를 통해 반영된다.
  assert.equal(readFileSync(local, 'utf8'), current);
  const backup = join(f.root, 'state/bootstrap/backup');
  const copies = readdirSync(backup, { recursive: true }).filter(p => p.endsWith('/.claude/settings.json'));
  assert.equal(copies.length, 1);
  assert.equal(readFileSync(join(backup, copies[0]), 'utf8'), current);
  assert.ok(!existsSync(join(f.work, `${path}.seed`)), '별도 seed 또는 끊긴 링크 복구에 의존하지 않음');
});

test('갈라진 기록이나 main이 아닌 브랜치는 받지 않는다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  writeFileSync(join(f.work, 'local.txt'), 'x');
  f.git(f.work, 'add', '.');
  f.git(f.work, 'commit', '-q', '-m', 'local');
  f.push({ 'home/zsh/.zshrc': '# remote\n' });
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), []);
  assert.match(f.status().banner, /갈라졌습니다/);

  f.git(f.work, 'switch', '-q', '-c', 'feature');
  rmSync(join(f.state, 'checked'));
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), []);
  assert.match(f.status().banner, /main 브랜치/);
  assert.ok(existsSync(join(f.state, 'checked')), '브랜치 보류 중에도 확인 기록은 남겨 "하루 넘게 확인 못 함"과 구분');
});

test('다른 설치·갱신이 실행 중이면 자동 갱신은 건너뛰고, dry-run은 아무것도 바꾸지 않는다', t => {
  const f = fixture(t);
  const lock = join(f.root, 'state/bootstrap/lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'pid'), String(process.pid));
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), []);
  assert.ok(!existsSync(join(f.state, 'checked')), '저장소도 확인하지 않음');
  assert.ok(existsSync(lock), '다른 실행의 잠금은 그대로');
  utimesSync(lock, new Date('2001-01-01'), new Date('2001-01-01'));
  assert.equal(f.update('--auto').status, 0);
  assert.equal(f.calls().length, 5, '재시동 전에 잡힌 잠금은 pid가 살아 있어도 버림');
  assert.ok(!existsSync(lock));
  rmSync(join(f.state, 'applied'));
  rmSync(join(f.state, 'status'));

  const head = f.head();
  f.push({ 'home/zsh/.zshrc': '# changed\n' });
  const result = f.update('--dry-run');
  assert.equal(result.status, 0, output(result));
  assert.match(result.stdout, /\[dry-run\] 실행할 단계: homebrew power dotfiles paseo autoupdate/);
  assert.equal(f.head(), head);
  assert.deepEqual(f.calls(), []);
  assert.ok(!existsSync(join(f.state, 'status')));
});

test('전체 설치가 끝나면 적용 기록을 남겨 자동 갱신이 다시 실행하지 않는다', t => {
  const f = fixture(t);
  const result = f.install();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['preflight 0', 'homebrew 0', 'power 0', 'dotfiles 0', 'paseo 0', 'autoupdate 0']);
  assert.equal(f.applied(), f.head());
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.calls(), []);
});

test('전체 설치의 실패·대기는 상태로 남겨 터미널의 update가 이어서 다시 실행한다', t => {
  const f = fixture(t);
  f.exitWith('power', 2);
  let result = f.install();
  assert.equal(result.status, 2, output(result));
  f.calls();
  assert.equal(f.status().result, 'pending');
  assert.equal(f.status().pending, 'power');
  assert.equal(f.applied(), f.head(), '대기는 적용 기록을 막지 않음');
  f.exitWith('power', null);
  result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['power 0'], '설치에서 대기로 남은 단계를 다시 실행');
  assert.equal(f.status().result, 'ok');

  // 적용 기록이 있는 기기에서 전체 설치가 부분 실패하면 기록은 그대로 두고 실패를 남긴다.
  const applied = f.applied();
  f.push({ 'README.md': 'docs\n' });
  f.git(f.work, 'pull', '-q');
  f.exitWith('homebrew', 3);
  result = f.install();
  assert.equal(result.status, 1, output(result));
  f.calls();
  assert.equal(f.status().result, 'failed');
  assert.equal(f.status().failed, 'homebrew');
  assert.equal(f.applied(), applied, '실패하면 적용 기록을 옮기지 않음');
  f.exitWith('homebrew', null);
  result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['homebrew 0'], '설치에서 실패한 단계를 다시 실행');
  assert.equal(f.status().result, 'ok');
  assert.equal(f.applied(), f.head());

  // Homebrew에서 멈추면 실행하지 못한 뒤 단계까지 실패로 남긴다.
  f.exitWith('homebrew', 1);
  result = f.install();
  assert.equal(result.status, 1, output(result));
  assert.deepEqual(f.calls(), ['preflight 0', 'homebrew 0']);
  assert.equal(f.status().result, 'failed');
  assert.equal(f.status().failed, 'homebrew power dotfiles paseo autoupdate');
  f.exitWith('homebrew', null);
  result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), ['homebrew 0', 'power 0', 'dotfiles 0', 'paseo 0', 'autoupdate 0']);
  assert.equal(f.status().result, 'ok');
});

test('host work 맞춤은 바뀐 파일과 관계없이 매번 실행하고, 출력이 있을 때만 기록하며 결과에 넣지 않는다', t => {
  const f = fixture(t);
  const runs = join(f.mock, 'host-work');
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  rmSync(runs);
  let result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(readFileSync(runs, 'utf8'), 'run --auto\n', '실행할 단계가 없어도 확인한다');
  assert.equal(result.stdout, '', '출력이 없으면 기록하지 않는다');
  writeFileSync(join(f.mock, 'host-work-out'), 'host work 맞춤 실패: 데몬 응답 없음\n');
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.match(result.stdout, /^\n\[[0-9-]+ [0-9:]+\]\n {4}host work 맞춤 실패: 데몬 응답 없음\n$/);
  assert.equal(f.status().result, 'ok', '단계 결과에 넣지 않는다');
  assert.deepEqual(f.notifications().length, 1, '알림은 처음 적용 한 번뿐');
  assert.equal(f.update().status, 0);
  assert.match(readFileSync(runs, 'utf8'), /run \n$/, '터미널에서는 --auto 없이');
});

test('Tailscale 연결도 매번 host work보다 먼저 실행하고, 두 출력을 함께 기록한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  rmSync(join(f.mock, 'tailnet'));
  writeFileSync(join(f.mock, 'tailnet-out'), 'Tailscale 연결 켬\n');
  writeFileSync(join(f.mock, 'host-work-out'), 'host work 1개 변경\n');
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(readFileSync(join(f.mock, 'tailnet'), 'utf8'), 'run --auto\n');
  assert.match(result.stdout, /^\n\[[0-9-]+ [0-9:]+\]\n {4}Tailscale 연결 켬\n {4}host work 1개 변경\n$/);
  assert.equal(f.status().result, 'ok', '단계 결과에 넣지 않는다');
  assert.deepEqual(readdirSync(f.state).filter(name => /^(tailnet|host-work)-out/.test(name)), [], '임시 파일 정리');
});

test('API 키 맞춤은 Paseo 설정이 있는 기기에서 매번 실행하고, 출력이 있을 때만 기록한다', t => {
  const f = fixture(t);
  const runs = join(f.mock, 'api-keys');
  assert.equal(f.update('--auto').status, 0);
  assert.equal(existsSync(runs), false, 'Paseo 설정이 없으면 건너뛴다');
  mkdirSync(join(f.root, 'home/.paseo'), { recursive: true });
  writeFileSync(join(f.root, 'home/.paseo/config.json'), '{}\n');
  let result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(readFileSync(runs, 'utf8'), 'run --infisical --if-ready\n', '실행할 단계가 없어도 확인한다');
  assert.equal(result.stdout, '', '출력이 없으면 기록하지 않는다');
  writeFileSync(join(f.mock, 'api-keys-out'), '음성 키 맞춤.\n');
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.match(result.stdout, /^\n\[[0-9-]+ [0-9:]+\]\n {4}음성 키 맞춤\.\n$/);
  assert.equal(f.status().result, 'ok', '단계 결과에 넣지 않는다');
  assert.deepEqual(readdirSync(f.state).filter(name => /-out/.test(name)), [], '임시 파일 정리');
});

test('멈춘 host work 맞춤은 TERM을 무시해도 시간 제한 뒤 끝내고 단계 적용을 계속한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  writeFileSync(join(f.mock, 'host-work-hang'), '');
  f.push({ 'scripts/steps/40-dotfiles.sh': mockStep('dotfiles') + '# 변경\n' });
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.match(result.stdout, /host work 맞춤 시간 초과\(25초\): 끝내고 넘어갑니다/);
  assert.deepEqual(f.calls(), ['dotfiles 1'], '시간 초과 뒤에도 바뀐 단계를 적용한다');
  const pid = Number(readFileSync(join(f.mock, 'host-work-pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), '멈춘 프로세스를 남기지 않는다');
  assert.equal(f.status().result, 'ok');
  assert.deepEqual(readdirSync(f.state).filter(name => name.startsWith('host-work-out')), [], '임시 파일 정리');
});

for (const paseo of [true, false]) {
  test(`Sites CLI 연결은 Paseo가 ${paseo ? '있는' : '없는'} 기기에서도 매번 한 번 확인하고 단계 결과에 넣지 않는다`, t => {
    const f = fixture(t, { paseo });
    assert.equal(f.update('--auto').status, 0);
    f.calls();
    for (const name of ['sites', 'host-work', 'tailnet']) rmSync(join(f.mock, name), { force: true });
    let result = f.update('--auto');
    assert.equal(result.status, 0, output(result));
    assert.equal(readFileSync(join(f.mock, 'sites'), 'utf8'), 'run --auto\n');
    assert.equal(result.stdout, '', '출력이 없으면 기록하지 않는다');
    for (const name of ['host-work', 'tailnet']) assert.equal(existsSync(join(f.mock, name)), paseo, `${name}는 Paseo 기기에서만`);
    writeFileSync(join(f.mock, 'sites-out'), 'Sites CLI 연결됨\n');
    result = f.update('--auto');
    assert.equal(result.status, 0, output(result));
    assert.match(result.stdout, /^\n\[[0-9-]+ [0-9:]+\]\n {4}Sites CLI 연결됨\n$/);
    assert.equal(f.status().result, 'ok');
    assert.deepEqual(readdirSync(f.state).filter(name => name.startsWith('sites-out')), [], '임시 파일 정리');
    rmSync(join(f.mock, 'sites'));
    result = f.update('--dry-run');
    assert.match(result.stdout, /\[dry-run\] 개인 배치표로 01 Sites CLI 연결 확인/);
    assert.equal(existsSync(join(f.mock, 'sites')), false, 'dry-run은 실행하지 않는다');
  });
}

test('Sites CLI 연결이 출력 없이 실패하거나 멈춰도 한 줄만 남기고 단계 적용을 계속한다', t => {
  const f = fixture(t, { paseo: false });
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  for (const [mode, message] of [['sites-exit', /Sites CLI 연결 확인 실패\(종료 3\)/], ['sites-hang', /Sites CLI 연결 시간 초과\(25초\): 끝내고 넘어갑니다/]]) {
    writeFileSync(join(f.mock, mode), '');
    f.push({ 'scripts/steps/40-dotfiles.sh': mockStep('dotfiles') + `# ${mode}\n` });
    const result = f.update('--auto');
    rmSync(join(f.mock, mode));
    assert.equal(result.status, 0, output(result));
    assert.match(result.stdout, message);
    assert.deepEqual(f.calls(), ['dotfiles 1'], mode);
    assert.equal(f.status().result, 'ok');
    assert.deepEqual(readdirSync(f.state).filter(name => name.startsWith('sites-out')), [], '임시 파일 정리');
  }
  const pid = Number(readFileSync(join(f.mock, 'sites-pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), '멈춘 프로세스를 남기지 않는다');
});

test('dry-run은 host work 맞춤을 실행하지 않는다', t => {
  const f = fixture(t);
  const result = f.update('--dry-run');
  assert.equal(result.status, 0, output(result));
  assert.match(result.stdout, /\[dry-run\] 개인 배치표로 Paseo Tailscale 연결·host work 맞춤 확인/);
  assert.equal(existsSync(join(f.mock, 'tailnet')), false);
  assert.equal(existsSync(join(f.mock, 'host-work')), false);
});

test('CLI는 자동 갱신에서 하루에 한 번, 터미널에서는 매번 올리고 바뀐 버전만 기록한다', t => {
  const f = fixture(t);
  writeFileSync(join(f.mock, 'next-codex'), 'codex 2.0\n');
  writeFileSync(join(f.mock, 'next-cloudflare'), '1.1.0\n');
  let result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update']);
  assert.match(result.stdout, /codex 업데이트: codex 1\.0 → codex 2\.0/);
  assert.match(result.stdout, /cloudflare 업데이트: cloudflare 1\.0 → 1\.1\.0/);
  assert.equal(existsSync(join(f.mock, 'cf-called')), false, '동명 cf를 부르지 않음');
  assert.doesNotMatch(output(result), /claude 업데이트|claude 최신/, '바뀌지 않은 CLI는 자동 갱신 기록에 남기지 않음');
  f.calls();

  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), [], '하루 안에는 다시 확인하지 않음');
  assert.equal(result.stdout, '');

  const stamp = join(f.state, 'cli-updated');
  utimesSync(stamp, new Date(Date.now() - 25 * 3600e3), new Date(Date.now() - 25 * 3600e3));
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update'], '하루가 지나면 다시 확인');

  result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update'], '터미널에서는 매번 확인');
  assert.match(result.stdout, /claude 최신 \(claude 1\.0\)/);

  result = f.update('--dry-run');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), []);
  assert.match(result.stdout, /\[dry-run\] claude update/);
  assert.match(result.stdout, /\[dry-run\] cloudflare self-update/);
});

test('cloudflare가 없으면 동명 cf에 self-update를 호출하지 않는다', t => {
  const f = fixture(t, { cloudflare: false });
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), ['claude update', 'codex update']);
  assert.equal(existsSync(join(f.mock, 'cf-called')), false, '동명 cf에 self-update를 호출하지 않음');
});

test('CODEX_HOME이 Orca 계정 홈이어도 기본 홈 standalone 링크면 CODEX_HOME을 지워 업데이트한다', t => {
  const f = fixture(t, { env: { CODEX_HOME: join(tmpdir(), 'orca-account-codex-home') } });
  installStandaloneCodex(f, join(f.root, 'home/.codex'));
  const result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update']);
  assert.equal(readFileSync(join(f.mock, 'codex-home'), 'utf8').trim(), '<unset>');
});

test('CODEX_HOME 아래 따로 설치한 standalone은 CODEX_HOME을 유지해 업데이트한다', t => {
  const customRoot = mkdtempSync(join(tmpdir(), 'bootstrap-custom-codex-'));
  t.after(() => rmSync(customRoot, { recursive: true, force: true }));
  const customHome = join(customRoot, 'custom');
  const f = fixture(t, { env: { CODEX_HOME: customHome } });
  installStandaloneCodex(f, customHome);
  const result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update']);
  assert.equal(readFileSync(join(f.mock, 'codex-home'), 'utf8').trim(), customHome);
});

test('CLI 업데이트가 실패해도 기록만 남기고 저장소 반영은 계속하며, 보류 중에도 올린다', t => {
  const f = fixture(t);
  writeFileSync(join(f.mock, 'exit-cli-claude'), '1');
  let result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update'], '한 CLI가 실패해도 다음 CLI를 올림');
  assert.match(result.stderr, /claude update 실패: download failed/);
  assert.equal(f.status().result, 'ok');
  assert.equal(f.calls().length, 5);

  // 실패했으면 하루가 아니라 한 시간 뒤에 다시 시도한다.
  f.exitWith('cli-claude', null);
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.cli(), [], '한 시간 안에는 다시 시도하지 않음');
  const stamp = join(f.state, 'cli-updated');
  const age = (Date.now() - lstatSync(stamp).mtimeMs) / 3600e3;
  assert.ok(age > 22.9 && age < 23.1, `실패하면 확인 시각을 23시간 앞당겨 기록함: ${age}`);
  const hourAgo = (Date.now() - 23 * 3600e3 - 61 * 60e3) / 1000;
  utimesSync(stamp, hourAgo, hourAgo);
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update'], '한 시간 뒤 다시 시도');
  assert.equal(f.update('--auto').status, 0);
  assert.deepEqual(f.cli(), [], '성공하면 다시 하루 간격');

  f.git(f.work, 'switch', '-q', '-c', 'side');
  rmSync(join(f.state, 'cli-updated'));
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(f.status().result, 'held');
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update']);
});

test('멈춘 CLI 업데이트는 시간 제한 뒤 끝내고 저장소 반영을 계속한다', t => {
  const f = fixture(t);
  writeFileSync(join(f.mock, 'hang-claude'), '');
  mkdirSync(f.state, { recursive: true });
  writeFileSync(join(f.state, 'cli-update.keep'), 'other run');
  const started = Date.now();
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.ok(Date.now() - started < 30e3, 'TERM을 무시해도 시간 제한 안에 끝남');
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update']);
  assert.match(result.stderr, /claude update 시간 초과\(3초\)/);
  assert.equal(f.status().result, 'ok');
  assert.equal(f.calls().length, 5);
  const pid = Number(readFileSync(join(f.mock, 'hang-pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, '멈춘 업데이트 프로세스를 남기지 않음');
  assert.deepEqual(readdirSync(f.state).filter(name => name.startsWith('cli-update.')), ['cli-update.keep'], '자기 임시 파일만 지움');
});

test('새 커밋을 받아 다시 시작해도 CLI는 한 번만, 단계보다 먼저 올린다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.cli();

  // 터미널: 받기 전에 올렸으면 다시 시작한 실행은 건너뛴다.
  f.push({ 'home/zsh/.zshrc': '# changed\n' });
  let result = f.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update']);
  assert.deepEqual(f.calls(), ['dotfiles 0']);

  // 이 함수가 없던 update.sh가 받아서 다시 시작한 경우: 다시 시작한 실행이 단계보다 먼저 올린다.
  rmSync(join(f.state, 'cli-updated'));
  f.push({ 'home/zsh/.zshrc': '# again\n' });
  const env = { ...process.env, ...gitEnv, HOME: join(f.root, 'home'), XDG_STATE_HOME: join(f.root, 'state'),
    XDG_CONFIG_HOME: join(f.root, 'config'), PATH: `${join(f.root, 'bin')}:${process.env.PATH}`, MOCK: f.mock,
    DRY_RUN: '0', ASSUME_YES: '0', BOOTSTRAP_BREW_PREFIX: join(f.root, 'no-brew'), BOOTSTRAP_UPDATE_REEXEC: '1' };
  for (const key of ['BOOTSTRAP_ROOT', 'BOOTSTRAP_LOCKED', 'BOOTSTRAP_UNATTENDED', 'BOOTSTRAP_RESULTS', 'BOOTSTRAP_CLIS_CHECKED', 'PASEO_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete env[key];
  f.git(f.work, 'merge', '-q', '--ff-only', '@{u}');
  result = spawnSync('/bin/bash', [join(f.work, 'scripts/update.sh'), '--auto'], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.cli(), ['claude update', 'codex update', 'cloudflare self-update']);
  assert.deepEqual(f.calls(), ['dotfiles 1']);
});



test('Paseo 등록 전용 대기만 새 커밋 없이 등록 작업만 다시 확인하고 온보딩·플러그인을 반복하지 않는다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('paseo', 2);
  f.push({ 'agents/paseo-plugins.json': '{}\n' });
  let result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.deepEqual(f.calls(), ['paseo 1']);
  assert.equal(f.status().pending, 'paseo-launch', '등록만 대기 중임을 구분');

  // 다음 주기에는 paseo 단계(온보딩·프로필·플러그인·스킬 등)가 아니라 등록 작업만 다시 확인한다.
  result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.deepEqual(f.calls(), [], 'paseo 단계를 다시 실행하지 않음');
  assert.equal(f.status().pending, 'paseo-launch');
  let log = readFileSync(join(f.mock, 'launch-agents'), 'utf8');
  assert.match(log, /--paseo-reload-pending --desktop/);
  assert.match(log, /--only paseo --desktop --no-restart/);

  // dry-run은 계획만 보여 주고 등록 작업 명령은 실행하지 않는다.
  result = f.update('--auto', '--dry-run');
  assert.equal(result.status, 0, output(result));
  assert.match(result.stdout, /\[dry-run\] 실행할 단계: paseo-launch$/m);
  log = readFileSync(join(f.mock, 'launch-agents'), 'utf8');
  assert.equal(log.split('\n').filter(line => line === '--only paseo --desktop --no-restart --paseo-existing-only --auto-migrate-paseo').length, 1);

  writeFileSync(join(f.mock, 'launch-agents-exit'), '0');
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), []);
  assert.equal(f.status().result, 'ok');
  assert.equal(f.status().pending, '');
  const done = readFileSync(join(f.mock, 'launch-agents'), 'utf8');
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(readFileSync(join(f.mock, 'launch-agents'), 'utf8'), done, '해소 뒤에는 다시 호출하지 않음');
});

test('Paseo 등록 갱신 실패는 성공으로 처리하지 않고 기존 실패 재시도로 등록 작업만 다시 시도한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('paseo', 2);
  f.push({ 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(f.update('--auto').status, 2);
  f.calls();
  writeFileSync(join(f.mock, 'launch-agents-exit'), '1');
  let result = f.update('--auto');
  assert.equal(result.status, 1, output(result));
  assert.deepEqual(f.calls(), []);
  assert.equal(f.status().result, 'failed');
  assert.equal(f.status().failed, 'paseo-launch');
  assert.equal(f.status().pending, '');

  assert.equal(f.update('--auto').status, 0, '같은 커밋은 기존 한 시간 재시도 규칙을 따름');
  assert.deepEqual(f.calls(), []);
  writeFileSync(join(f.mock, 'launch-agents-exit'), '0');
  f.push({ 'README.md': 'next\n' });
  result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), [], '재시도도 paseo 단계가 아닌 등록 작업만');
  assert.equal(f.status().result, 'ok');
  assert.equal(f.status().failed, '');
});

test('Paseo 등록 완료는 다른 paseo 대기·다른 단계 대기를 지우지 않는다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('power', 2);
  f.exitWith('paseo', 2);
  f.push({ 'scripts/steps/35-power.sh': mockStep('power') + '# changed\n', 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(f.update('--auto').status, 2);
  assert.deepEqual(f.calls(), ['power 1', 'paseo 1']);
  f.calls();
  assert.equal(f.status().pending, 'power paseo-launch');

  writeFileSync(join(f.mock, 'launch-agents-exit'), '0');
  let result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.deepEqual(f.calls(), []);
  assert.equal(f.status().pending, 'power', '등록 대기만 해소되고 power 대기 유지');

  // 등록 완료가 같은 paseo의 다른 대기 사유를 지우지 않는다.
  const statusFile = join(f.state, 'status');
  const status = readFileSync(statusFile, 'utf8').replace(/^pending=.*/m, 'pending=paseo paseo-launch');
  writeFileSync(statusFile, status);
  result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.deepEqual(f.calls(), []);
  assert.equal(f.status().pending, 'paseo', '다른 paseo 대기 보존');
});

test('Paseo 전체 단계가 예정돼 있으면 등록 전용 예약을 중복하지 않고 모호한 paseo 대기는 보수적으로 둔다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('paseo', 2);
  f.push({ 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(f.update('--auto').status, 2);
  assert.equal(f.status().pending, 'paseo-launch');
  f.calls();

  // 새 커밋으로 전체 paseo 단계가 예정되면 paseo-launch를 중복 예약하지 않는다.
  const launchesBefore = reads(join(f.mock, 'launch-agents'));
  f.push({ 'agents/paseo-plugins.json': '{"changed":1}\n' });
  const result = f.update('--auto');
  assert.equal(result.status, 2, output(result));
  assert.deepEqual(f.calls(), ['paseo 1'], '전체 paseo만 한 번 실행');
  assert.equal(reads(join(f.mock, 'launch-agents')), launchesBefore, '전체 paseo 예정 시 판별·등록 전용 예약 없음');
  assert.equal(f.status().pending, 'paseo-launch', 'paseo 단계가 등록만 대기로 다시 표시');

  // 반대로 등록만 대기 중 새 커밋이 문서뿐이면 다음 주기 등록 재확인은 계속한다.
  f.exitWith('paseo', null);
  writeFileSync(join(f.mock, 'launch-agents-exit'), '0');
  f.push({ 'README.md': 'trigger\n' });
  f.calls();
  const next = f.update('--auto');
  assert.equal(next.status, 0, output(next));
  assert.deepEqual(f.calls(), [], '문서 변경은 paseo 단계를 예약하지 않음');
  assert.match(reads(join(f.mock, 'launch-agents')), /--only paseo --desktop --no-restart/);
  assert.equal(f.status().pending, '');

  // 다른 대기 사유가 섞인 모호한 paseo 대기는 자동 등록 재확인하지 않는다.
  const other = fixture(t);
  assert.equal(other.update('--auto').status, 0);
  other.calls();
  writeFileSync(join(other.mock, 'paseo-other-pending'), '1');
  other.exitWith('paseo', 2);
  other.push({ 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(other.update('--auto').status, 2);
  assert.equal(other.status().pending, 'paseo', '등록 외 대기 사유는 paseo로 보수적 표시');
  other.calls();
  const before = reads(join(other.mock, 'launch-agents'));
  const conservative = other.update('--auto');
  assert.equal(conservative.status, 0, output(conservative));
  assert.deepEqual(other.calls(), []);
  assert.equal(reads(join(other.mock, 'launch-agents')), before, '모호한 paseo 대기는 자동 재확인하지 않음');
  assert.equal(other.status().pending, 'paseo', '모호한 대기 유지');
});

function reads(path) { return existsSync(path) ? readFileSync(path, 'utf8') : ''; }


test('수동 update는 paseo-launch를 paseo로 정규화해 단독·새 커밋·실패 재시도를 한 번만 실행한다', t => {
  const createPending = () => {
    const f = fixture(t);
    assert.equal(f.update('--auto').status, 0);
    f.calls();
    f.exitWith('paseo', 2);
    f.push({ 'agents/paseo-plugins.json': '{}\n' });
    assert.equal(f.update('--auto').status, 2);
    assert.equal(f.status().pending, 'paseo-launch');
    f.calls();
    f.exitWith('paseo', null);
    return f;
  };
  // 단독 수동 재시도
  const standalone = createPending();
  let launches = reads(join(standalone.mock, 'launch-agents'));
  let result = standalone.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(standalone.calls(), ['paseo 0'], '기존 paseo 단계 한 번');
  assert.equal(reads(join(standalone.mock, 'launch-agents')), launches, '등록 전용 명령 미실행');
  assert.equal(standalone.status().pending, '');

  // 새 커밋과 이전 paseo-launch 대기 동시 처리
  const together = createPending();
  launches = reads(join(together.mock, 'launch-agents'));
  together.push({ 'agents/paseo-plugins.json': '{"v":2}\n' });
  result = together.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(together.calls(), ['paseo 0'], 'paseo 단계 한 번만');
  assert.equal(reads(join(together.mock, 'launch-agents')), launches);
  assert.equal(together.status().pending, '');

  // 등록 갱신 실패 뒤 수동 재시도도 전체 paseo 한 번
  const failed = fixture(t);
  assert.equal(failed.update('--auto').status, 0);
  failed.calls();
  failed.exitWith('paseo', 2);
  failed.push({ 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(failed.update('--auto').status, 2);
  failed.calls();
  writeFileSync(join(failed.mock, 'launch-agents-exit'), '1');
  assert.equal(failed.update('--auto').status, 1);
  assert.equal(failed.status().failed, 'paseo-launch');
  failed.calls();
  writeFileSync(join(failed.mock, 'launch-agents-exit'), '0');
  failed.exitWith('paseo', null);
  result = failed.update();
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(failed.calls(), ['paseo 0'], '실패 재시도도 기존 paseo 단계 한 번');
  assert.equal(failed.status().failed, '');
});


test('실패한 paseo-launch 자동 재시도도 등록 재확인 대상일 때만 실행한다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('paseo', 2);
  f.push({ 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(f.update('--auto').status, 2);
  f.calls();
  writeFileSync(join(f.mock, 'launch-agents-exit'), '1');
  assert.equal(f.update('--auto').status, 1);
  assert.equal(f.status().failed, 'paseo-launch');
  f.calls();
  writeFileSync(join(f.mock, 'paseo-reload-pending-exit'), '1');
  const log = join(f.mock, 'launch-agents');
  const onlyCount = () => reads(log).split('\n').filter(line => line.startsWith('--only paseo')).length;
  const beforeOnly = onlyCount();
  f.push({ 'README.md': 'next\n' });
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.deepEqual(f.calls(), []);
  assert.equal(onlyCount(), beforeOnly, '재확인 대상이 아니면 launch-agents 등록 명령을 실행하지 않음');
});


test('등록 재확인 판별이 실패하면 이전 paseo-launch 실패를 다른 단계 성공으로 지우지 않는다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('paseo', 2);
  f.push({ 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(f.update('--auto').status, 2);
  f.calls();
  writeFileSync(join(f.mock, 'launch-agents-exit'), '1');
  assert.equal(f.update('--auto').status, 1);
  assert.equal(f.status().failed, 'paseo-launch');
  f.calls();
  writeFileSync(join(f.mock, 'paseo-reload-pending-exit'), '1');
  f.push({ 'home/zsh/.zshrc': '# changed\n' });
  const result = f.update('--auto');
  assert.equal(result.status, 1, output(result));
  assert.deepEqual(f.calls(), ['dotfiles 1']);
  assert.equal(f.status().failed, 'paseo-launch', '미해결 실패 보존');
});


test('등록 전용 재시도는 기존 대상만 갱신하도록 플래그를 넘긴다', t => {
  const f = fixture(t);
  assert.equal(f.update('--auto').status, 0);
  f.calls();
  f.exitWith('paseo', 2);
  f.push({ 'agents/paseo-plugins.json': '{}\n' });
  assert.equal(f.update('--auto').status, 2);
  assert.equal(f.status().pending, 'paseo-launch');
  f.calls();
  const log = join(f.mock, 'launch-agents');
  const onlyCount = () => reads(log).split('\n').filter(line => line.startsWith('--only paseo')).length;
  const before = onlyCount();
  writeFileSync(join(f.mock, 'launch-agents-exit'), '0');
  const result = f.update('--auto');
  assert.equal(result.status, 0, output(result));
  assert.equal(onlyCount(), before + 1);
  assert.match(reads(log), /--only paseo --desktop --no-restart --paseo-existing-only --auto-migrate-paseo/);
});
