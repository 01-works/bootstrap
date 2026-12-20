import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { MARKER, PINNED_SHA, REPO, setup } from './security-audit-skill.mjs';

const script = fileURLToPath(new URL('./security-audit-skill.mjs', import.meta.url));
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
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
