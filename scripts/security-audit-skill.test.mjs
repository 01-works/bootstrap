import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { MARKER, PINNED_SHA, REPO, setup } from './security-audit-skill.mjs';

const script = fileURLToPath(new URL('./security-audit-skill.mjs', import.meta.url));
// 물려받은 GIT_DIR·GIT_WORK_TREE가 fixture 대신 다른 저장소를 바꾸지 않게 GIT_*를 모두 뺀다.
const gitEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1' });
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: gitEnv() });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// 네트워크 없이 쓰는 원본 저장소. 커밋마다 SKILL.md 본문이 다르다.
function upstream(root, versions = ['v1']) {
  const repo = join(root, 'upstream');
  mkdirSync(join(repo, 'skills/security-audit/delegate'), { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  writeFileSync(join(repo, 'README.md'), 'not installed\n');
  writeFileSync(join(repo, 'skills/security-audit/delegate/run-agents.cjs'), '// agents\n');
  writeFileSync(join(repo, 'skills/security-audit/advise.cjs'), '// advise\n');
  symlinkSync('delegate/run-agents.cjs', join(repo, 'skills/security-audit/run-agents.cjs'));
  const shas = versions.map(v => {
    writeFileSync(join(repo, 'skills/security-audit/SKILL.md'), `---\nname: security-audit\ndescription: ${v}\n---\n`);
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', v);
    return git(repo, 'rev-parse', 'HEAD');
  });
  return { repo, shas };
}

function fixture(t, versions) {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-security-audit-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  mkdirSync(home);
  mkdirSync(tmp);
  const { repo, shas } = upstream(root, versions);
  const calls = [];
  const run = (cmd, args, opts) => { calls.push(args.slice(2).join(' ')); return spawnSync(cmd, args, opts); };
  const opts = (extra = {}) => ({ home, env: {}, repo, sha: shas.at(-1), run, tmp, log: () => {}, ...extra });
  return { root, home, tmp, repo, shas, calls, opts };
}

const paths = home => [join(home, '.agents/skills/security-audit'), join(home, '.claude/skills/security-audit')];

test('고정 커밋은 40자리 SHA이고 공식 저장소를 가리킨다', () => {
  assert.match(PINNED_SHA, /^[0-9a-f]{40}$/);
  assert.equal(REPO, 'https://github.com/cloudflare/security-audit-skill');
});

test('처음엔 양쪽에 실폴더로 설치하고, 두 번째는 git 호출 없이 끝난다', t => {
  const f = fixture(t);
  assert.deepEqual(setup(f.opts()), { changed: true });
  for (const dst of paths(f.home)) {
    assert.ok(lstatSync(dst).isDirectory() && !lstatSync(dst).isSymbolicLink());
    assert.ok(lstatSync(join(dst, 'SKILL.md')).isFile());
    assert.ok(lstatSync(join(dst, 'run-agents.cjs')).isFile(), '스킬 안의 링크는 풀어서 복사한다');
    assert.equal(readFileSync(join(dst, MARKER), 'utf8'), `${f.repo}@${f.shas[0]}\n`);
    assert.equal(existsSync(join(dst, 'README.md')), false, '스킬 폴더만 복사한다');
  }
  assert.ok(f.calls.some(c => c.startsWith('fetch ')));
  assert.deepEqual(readdirSync(f.tmp), [], '받은 저장소를 지운다');
  assert.deepEqual(readdirSync(join(f.home, '.claude/skills')), ['security-audit'], '임시 폴더를 남기지 않는다');
  f.calls.length = 0;
  assert.deepEqual(setup(f.opts()), { changed: false });
  setup(f.opts({ check: true }));
  assert.deepEqual(f.calls, [], '같은 커밋이면 네트워크·파일 변경 없음');
});

test('dry-run과 --check는 아무것도 받지도 쓰지도 않는다', t => {
  const f = fixture(t);
  setup(f.opts({ dryRun: true }));
  assert.throws(() => setup(f.opts({ check: true })), /고정 커밋과 다릅니다/);
  assert.deepEqual(f.calls, []);
  assert.equal(existsSync(join(f.home, '.agents')), false);
});

test('고정 커밋을 바꾸면 이 설치기가 넣은 폴더만 새 커밋으로 교체한다', t => {
  const f = fixture(t, ['v1', 'v2']);
  setup(f.opts({ sha: f.shas[0] }));
  writeFileSync(join(paths(f.home)[0], 'stale.txt'), 'old');
  setup(f.opts({ sha: f.shas[1] }));
  for (const dst of paths(f.home)) {
    assert.match(readFileSync(join(dst, 'SKILL.md'), 'utf8'), /description: v2/);
    assert.equal(existsSync(join(dst, 'stale.txt')), false);
  }
});

test('직접 만든 폴더·링크·다른 출처는 덮어쓰지 않고 쓰기 전에 중단한다', t => {
  const f = fixture(t);
  const [codex, claude] = paths(f.home);
  for (const make of [
    () => { mkdirSync(claude, { recursive: true }); writeFileSync(join(claude, 'SKILL.md'), 'mine'); },
    () => { mkdirSync(join(f.home, '.claude/skills'), { recursive: true }); symlinkSync(f.repo, claude); },
    () => { mkdirSync(claude, { recursive: true }); writeFileSync(join(claude, MARKER), 'https://example.invalid/other@abc\n'); },
  ]) {
    rmSync(join(f.home, '.claude'), { recursive: true, force: true });
    make();
    assert.throws(() => setup(f.opts()), /스킬 경로 충돌/);
    assert.equal(existsSync(codex), false, '다른 경로도 쓰지 않는다');
    assert.deepEqual(f.calls, []);
  }
});

test('받은 커밋이 고정 커밋과 다르거나 받지 못하면 실패하고 아무것도 남기지 않는다', t => {
  const f = fixture(t);
  const fake = '0'.repeat(40);
  assert.throws(() => setup(f.opts({ sha: fake })), /git fetch 실패/);
  const lie = (cmd, args, opts) => args[2] === 'rev-parse' ? { status: 0, stdout: `${fake}\n` } : spawnSync(cmd, args, opts);
  assert.throws(() => setup(f.opts({ run: lie })), /고정 커밋과 다릅니다/);
  assert.deepEqual(readdirSync(f.tmp), []);
  assert.equal(existsSync(join(f.home, '.agents')), false);
});

test('스킬 폴더 밖을 가리키는 링크는 거부한다', t => {
  const f = fixture(t);
  symlinkSync('../../README.md', join(f.repo, 'skills/security-audit/outside'));
  git(f.repo, 'add', '-A');
  git(f.repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'outside');
  assert.throws(() => setup(f.opts({ sha: git(f.repo, 'rev-parse', 'HEAD') })), /폴더 밖을 가리키는 링크/);
  assert.equal(existsSync(join(f.home, '.agents')), false);
});

test('CLAUDE_CONFIG_DIR을 Claude 경로로 쓰고, 사용자 스킬 연결과 함께 돌아도 충돌하지 않는다', t => {
  const f = fixture(t);
  const env = { CLAUDE_CONFIG_DIR: join(f.home, 'claude-custom') };
  setup(f.opts({ env }));
  assert.ok(existsSync(join(f.home, 'claude-custom/skills/security-audit/SKILL.md')));
  const links = spawnSync(process.execPath, [fileURLToPath(new URL('./agent-skills.mjs', import.meta.url)), '--home', f.home], { encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(links.status, 0, links.stderr);
  const check = spawnSync(process.execPath, [fileURLToPath(new URL('./agent-skills.mjs', import.meta.url)), '--home', f.home, '--check'], { encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(check.status, 0, check.stderr);
  assert.deepEqual(setup(f.opts({ env })), { changed: false });
});

test('CLI: 알 수 없는 인자와 --check 누락은 실패 코드로 알린다', t => {
  const f = fixture(t);
  const bad = spawnSync(process.execPath, [script, '--nope'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /알 수 없는 인자/);
  const check = spawnSync(process.execPath, [script, '--home', f.home, '--check'], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: '' } });
  assert.equal(check.status, 1);
  assert.match(check.stdout, /누락/);
});

test('마커가 링크이거나 형식이 다르면 교체하지 않고 마커 내용을 메시지에 넣지 않는다', t => {
  const f = fixture(t, ['v1', 'v2']);
  setup(f.opts({ sha: f.shas[0] }));
  const claudeMarker = join(paths(f.home)[1], MARKER);
  const secret = join(f.root, 'secret.txt');
  writeFileSync(secret, `${f.repo}@${'a'.repeat(40)}\nTOKEN-DO-NOT-PRINT\n`);
  for (const make of [
    () => symlinkSync(secret, claudeMarker),
    () => writeFileSync(claudeMarker, `${f.repo}@invalid\n`),
    () => writeFileSync(claudeMarker, `${f.repo}@${f.shas[0]}\nTOKEN-DO-NOT-PRINT\n`),
  ]) {
    rmSync(claudeMarker, { force: true });
    make();
    f.calls.length = 0;
    assert.throws(() => setup(f.opts({ sha: f.shas[1] })), error => /스킬 경로 충돌/.test(error.message) && !/TOKEN|invalid/.test(error.message));
    assert.deepEqual(f.calls, []);
    for (const dst of paths(f.home)) assert.match(readFileSync(join(dst, 'SKILL.md'), 'utf8'), /description: v1/);
  }
});

test('받는 동안 대상에 수동 폴더가 생기면 덮어쓰지 않고 먼저 넣은 경로도 되돌린다', t => {
  const f = fixture(t);
  const [codex, claude] = paths(f.home);
  const run = (cmd, args, opts) => {
    const result = spawnSync(cmd, args, opts);
    if (args[2] === 'rev-parse') { mkdirSync(claude, { recursive: true }); writeFileSync(join(claude, 'SKILL.md'), 'mine'); }
    return result;
  };
  assert.throws(() => setup(f.opts({ run })), /스킬 경로 충돌/);
  assert.equal(readFileSync(join(claude, 'SKILL.md'), 'utf8'), 'mine');
  assert.equal(existsSync(codex), false, '먼저 설치한 경로를 되돌린다');
  for (const dir of [join(f.home, '.agents/skills'), join(f.home, '.claude/skills')]) {
    assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.')), [], '스테이징 폴더를 지운다');
  }
  assert.deepEqual(readdirSync(f.tmp), []);
});

test('두 번째 경로 교체가 실패하면 첫 번째 경로를 예전 내용으로 되돌린다', t => {
  const f = fixture(t, ['v1', 'v2']);
  const [codex, claude] = paths(f.home);
  setup(f.opts({ sha: f.shas[0] }));
  const rename = (from, to) => {
    if (to === claude && from.endsWith('/security-audit')) throw Object.assign(new Error('injected rename failure'), { code: 'EIO' });
    return renameSync(from, to);
  };
  assert.throws(() => setup(f.opts({ sha: f.shas[1], rename })), /injected/);
  for (const dst of [codex, claude]) {
    assert.match(readFileSync(join(dst, 'SKILL.md'), 'utf8'), /description: v1/);
    assert.equal(readFileSync(join(dst, MARKER), 'utf8'), `${f.repo}@${f.shas[0]}\n`);
  }
  assert.deepEqual(readdirSync(join(f.home, '.agents/skills')), ['security-audit']);
  assert.deepEqual(readdirSync(join(f.home, '.claude/skills')), ['security-audit']);
  setup(f.opts({ sha: f.shas[1] }));
  for (const dst of [codex, claude]) assert.match(readFileSync(join(dst, 'SKILL.md'), 'utf8'), /description: v2/);
});

test('원본 스킬 폴더가 링크이거나 폴더 링크(자기·상위 순환)가 있으면 거부한다', t => {
  const commitAll = (f, msg) => {
    git(f.repo, 'add', '-A');
    git(f.repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', msg);
    return git(f.repo, 'rev-parse', 'HEAD');
  };
  for (const [name, make, pattern] of [
    ['self', f => symlinkSync('.', join(f.repo, 'skills/security-audit/loop')), /가리키는 링크/],
    ['parent', f => symlinkSync('..', join(f.repo, 'skills/security-audit/delegate/up')), /가리키는 링크/],
    ['dir', f => symlinkSync('delegate', join(f.repo, 'skills/security-audit/delegate-link')), /파일이 아닌 것을 가리키는 링크/],
    ['root', f => {
      renameSync(join(f.repo, 'skills/security-audit'), join(f.repo, 'real-skill'));
      symlinkSync('../real-skill', join(f.repo, 'skills/security-audit'));
    }, /실폴더가 아닙니다/],
    ['skills', f => {
      renameSync(join(f.repo, 'skills'), join(f.repo, 'real-skills'));
      symlinkSync('real-skills', join(f.repo, 'skills'));
    }, /실폴더가 아닙니다/],
  ]) {
    const f = fixture(t);
    make(f);
    const sha = commitAll(f, name);
    assert.throws(() => setup(f.opts({ sha })), pattern, name);
    assert.equal(existsSync(join(f.home, '.agents')), false, name);
    assert.deepEqual(readdirSync(f.tmp), [], name);
  }
});

test('되돌리기 중 수동 폴더가 생겨 복원하지 못한 예전 폴더는 지우지 않고 경로를 알린다', t => {
  const f = fixture(t, ['v1', 'v2']);
  const [codex, claude] = paths(f.home);
  setup(f.opts({ sha: f.shas[0] }));
  // 두 번째 경로를 백업으로 옮긴 직후 같은 자리에 수동 폴더가 생긴다 → 새 폴더 넣기와 복원 모두 ENOTEMPTY.
  const rename = (from, to) => {
    renameSync(from, to);
    if (from === claude) { mkdirSync(claude); writeFileSync(join(claude, 'SKILL.md'), 'mine'); }
  };
  let message = '';
  assert.throws(() => setup(f.opts({ sha: f.shas[1], rename })), error => { message = error.message; return true; });
  const kept = message.match(/보존했습니다: (\S+)/)?.[1];
  assert.ok(kept, message);
  assert.match(readFileSync(join(kept, 'SKILL.md'), 'utf8'), /description: v1/, '복원 못한 예전 폴더 보존');
  assert.equal(readFileSync(join(claude, 'SKILL.md'), 'utf8'), 'mine', '수동 폴더는 그대로');
  assert.match(readFileSync(join(codex, 'SKILL.md'), 'utf8'), /description: v1/, '첫 경로는 예전 내용으로 복구');
  assert.deepEqual(readdirSync(join(f.home, '.agents/skills')), ['security-audit']);
});

test('첫 경로가 되돌리기 전에 사라져도(ENOENT) 예전 폴더를 제자리로 복원한다', t => {
  const f = fixture(t, ['v1', 'v2']);
  const [codex, claude] = paths(f.home);
  setup(f.opts({ sha: f.shas[0] }));
  const rename = (from, to) => {
    if (to === claude && from.endsWith('/security-audit')) {
      rmSync(codex, { recursive: true, force: true });
      throw Object.assign(new Error('injected rename failure'), { code: 'EIO' });
    }
    return renameSync(from, to);
  };
  assert.throws(() => setup(f.opts({ sha: f.shas[1], rename })), error => /injected/.test(error.message) && !/보존/.test(error.message));
  for (const dst of [codex, claude]) assert.match(readFileSync(join(dst, 'SKILL.md'), 'utf8'), /description: v1/);
  assert.deepEqual(readdirSync(join(f.home, '.agents/skills')), ['security-audit']);
  assert.deepEqual(readdirSync(join(f.home, '.claude/skills')), ['security-audit']);
});

test('원본에 .bootstrap-source 폴더가 있어 마커 쓰기가 실패하면 스테이징 폴더를 남기지 않는다', t => {
  const f = fixture(t);
  mkdirSync(join(f.repo, 'skills/security-audit', MARKER));
  writeFileSync(join(f.repo, 'skills/security-audit', MARKER, 'x'), 'x');
  git(f.repo, 'add', '-A');
  git(f.repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'marker dir');
  assert.throws(() => setup(f.opts({ sha: git(f.repo, 'rev-parse', 'HEAD') })), /EISDIR|illegal operation/);
  assert.deepEqual(readdirSync(join(f.home, '.agents/skills')), []);
  assert.equal(existsSync(join(f.home, '.claude/skills')) ? readdirSync(join(f.home, '.claude/skills')).length : 0, 0);
  assert.deepEqual(readdirSync(f.tmp), []);
});

test('첫 경로가 설치 직후 수동 폴더로 바뀌면 되돌리기에서 그 폴더를 건드리지 않고 예전 폴더를 보존한다', t => {
  const f = fixture(t, ['v1', 'v2']);
  const [codex, claude] = paths(f.home);
  setup(f.opts({ sha: f.shas[0] }));
  const rename = (from, to) => {
    if (to === claude && from.endsWith('/security-audit')) {
      rmSync(codex, { recursive: true, force: true });
      mkdirSync(codex);
      writeFileSync(join(codex, 'manual.txt'), 'mine');
      throw Object.assign(new Error('injected rename failure'), { code: 'EIO' });
    }
    return renameSync(from, to);
  };
  let message = '';
  assert.throws(() => setup(f.opts({ sha: f.shas[1], rename })), error => { message = error.message; return true; });
  assert.equal(readFileSync(join(codex, 'manual.txt'), 'utf8'), 'mine', '수동 폴더 유지');
  const kept = message.match(/보존했습니다: (\S+)/)?.[1];
  assert.ok(kept?.startsWith(join(f.home, '.agents/skills/')), message);
  assert.match(readFileSync(join(kept, 'SKILL.md'), 'utf8'), /description: v1/);
  assert.match(readFileSync(join(claude, 'SKILL.md'), 'utf8'), /description: v1/, '두 번째 경로는 예전 내용으로 복구');
});

test('설치한 스킬에서 감사 실행 파일이 빠지면 current로 보지 않고 다시 설치한다', t => {
  const f = fixture(t);
  setup(f.opts());
  const [codex] = paths(f.home);
  rmSync(join(codex, 'advise.cjs'));
  assert.throws(() => setup(f.opts({ check: true })), /고정 커밋과 다릅니다/);
  assert.deepEqual(setup(f.opts()), { changed: true });
  assert.ok(lstatSync(join(codex, 'advise.cjs')).isFile());
});

test('물려받은 GIT_DIR·GIT_WORK_TREE가 다른 저장소를 가리켜도 그 저장소를 건드리지 않는다', t => {
  const f = fixture(t);
  const other = join(f.root, 'other');
  mkdirSync(other);
  git(other, 'init', '-q');
  writeFileSync(join(other, 'keep.txt'), 'mine\n');
  git(other, 'add', '-A');
  git(other, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'other');
  const head = git(other, 'rev-parse', 'HEAD');
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  process.env.GIT_DIR = join(other, '.git');
  process.env.GIT_WORK_TREE = other;
  try { setup(f.opts()); } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  assert.ok(existsSync(join(paths(f.home)[0], 'SKILL.md')));
  assert.equal(git(other, 'rev-parse', 'HEAD'), head);
  assert.equal(git(other, 'symbolic-ref', '-q', 'HEAD'), 'refs/heads/' + git(other, 'branch', '--show-current'));
  assert.equal(readFileSync(join(other, 'keep.txt'), 'utf8'), 'mine\n');
  assert.equal(existsSync(join(other, 'skills')), false);
});

test('한쪽 경로가 다른 쪽 설치 폴더를 가리키는 링크면 중복 제거로 넘기지 않고 충돌로 멈춘다', t => {
  const f = fixture(t);
  const [codex, claude] = paths(f.home);
  setup(f.opts());
  rmSync(codex, { recursive: true });
  symlinkSync(claude, codex);
  f.calls.length = 0;
  assert.throws(() => setup(f.opts()), /스킬 경로 충돌: .*\.agents\/skills\/security-audit \(실폴더가 아님\)/);
  assert.throws(() => setup(f.opts({ check: true })), /스킬 경로 충돌/);
  assert.deepEqual(f.calls, []);
  assert.ok(lstatSync(codex).isSymbolicLink(), '링크는 그대로 둔다');
});
