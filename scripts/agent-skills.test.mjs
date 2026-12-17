import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, existsSync, readlinkSync, readFileSync, writeFileSync, rmSync, symlinkSync, readdirSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const sourceRoot = fileURLToPath(new URL('../agents/skills/', import.meta.url));
const skillNames = readdirSync(sourceRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();

test('사용자 스킬: frontmatter 이름은 폴더와 같고 배포 위치에서 깨지는 상위 상대 링크가 없다', () => {
  for (const name of skillNames) {
    const skill = readFileSync(join(sourceRoot, name, 'SKILL.md'), 'utf8');
    const frontmatter = skill.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
    assert.ok(frontmatter, `${name}: frontmatter 필요`);
    assert.equal(frontmatter.match(/^name:\s*(\S+)\s*$/m)?.[1], name);
    for (const [, target] of skill.matchAll(/\]\(<?([^\s)>]+)>?\)/g)) {
      const path = posix.normalize(target.split('#')[0]);
      assert.ok(!path.startsWith('../../'), `${name}: 스킬 배포 경로 밖의 상대 링크 ${target}`);
    }
  }
});

for (const name of skillNames) {
  test(`${name} 설치: dry-run, 양쪽 동일 원본, 재실행, 충돌·중복 보존`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'bootstrap-skills-test-'));
    const script = fileURLToPath(new URL('./agent-skills.mjs', import.meta.url));
    const source = fileURLToPath(new URL(`../agents/skills/${name}`, import.meta.url));
    const codex = join(dir, '.agents/skills', name);
    const claude = join(dir, '.claude/skills', name);
    const env = { ...process.env, DRY_RUN: '0' };
    delete env.CLAUDE_CONFIG_DIR;
    delete env.CODEX_HOME;
    const run = (...args) => spawnSync(process.execPath, [script, '--home', dir, ...args], { env, encoding: 'utf8' });
    try {
      assert.equal(run('--dry-run').status, 0);
      assert.equal(run('--check').status, 1);
      assert.equal(existsSync(join(dir, '.agents')), false);
      assert.equal(existsSync(join(dir, '.claude')), false);
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readlinkSync(codex), source);
      assert.equal(readlinkSync(claude), source);
      assert.equal(existsSync(join(dir, '.codex/skills', name)), false);
      assert.equal(run().status, 0);
      assert.equal(run('--check').status, 0);
      rmSync(claude);
      rmSync(codex);
      mkdirSync(claude);
      writeFileSync(join(claude, 'SKILL.md'), 'personal skill');
      assert.equal(run().status, 1);
      assert.equal(readFileSync(join(claude, 'SKILL.md'), 'utf8'), 'personal skill');
      assert.equal(existsSync(codex), false, '한쪽 충돌 시 다른 쪽도 쓰기 전에 중단');
      rmSync(claude, { recursive: true });
      mkdirSync(join(dir, '.codex/skills', name), { recursive: true });
      assert.equal(run().status, 1);
      assert.equal(existsSync(codex), false);
      assert.equal(existsSync(claude), false);
      // ~/.claude/skills가 ~/.agents/skills를 가리키는 기기에서는 한 번만 연결한다.
      rmSync(join(dir, '.codex'), { recursive: true });
      rmSync(join(dir, '.claude'), { recursive: true });
      mkdirSync(join(dir, '.claude'));
      symlinkSync(join(dir, '.agents/skills'), join(dir, '.claude/skills'));
      assert.equal(run().status, 0);
      assert.equal(readlinkSync(codex), source);
      assert.equal(run('--check').status, 0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('저장소에서 없앤 스킬 링크만 정리하고 사용자 스킬·다른 링크는 보존한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-skills-cleanup-'));
  const script = fileURLToPath(new URL('./agent-skills.mjs', import.meta.url));
  const env = { ...process.env, DRY_RUN: '0' };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  const run = (...args) => spawnSync(process.execPath, [script, '--home', dir, ...args], { env, encoding: 'utf8' });
  const agents = join(dir, '.agents/skills');
  const claude = join(dir, '.claude/skills');
  const staleA = join(agents, 'yw-supervisor');
  const staleB = join(claude, 'yw-chief-supervisor');
  const personal = join(dir, 'personal-skill');
  try {
    mkdirSync(agents, { recursive: true });
    mkdirSync(claude, { recursive: true });
    mkdirSync(personal);
    writeFileSync(join(personal, 'SKILL.md'), 'personal');
    symlinkSync(join(sourceRoot, 'yw-supervisor'), staleA, 'dir');
    symlinkSync(join(sourceRoot, 'yw-chief-supervisor'), staleB, 'dir');
    symlinkSync(personal, join(agents, 'my-skill'), 'dir');
    symlinkSync(join(sourceRoot, skillNames[0]), join(agents, 'my-alias'), 'dir');
    mkdirSync(join(claude, 'my-file'));
    writeFileSync(join(claude, 'my-file/SKILL.md'), 'user skill');

    // 검사·미리보기는 바꾸지 않고 정리가 필요하다고 알린다.
    assert.equal(run('--check').status, 1);
    assert.ok(lstatSync(staleA).isSymbolicLink());
    assert.equal(run('--dry-run').status, 0);
    assert.ok(lstatSync(staleA).isSymbolicLink());
    assert.ok(lstatSync(staleB).isSymbolicLink());

    const result = run();
    assert.equal(result.status, 0, result.stderr);
    for (const stale of [staleA, staleB]) assert.throws(() => lstatSync(stale), { code: 'ENOENT' });
    assert.equal(readlinkSync(join(agents, 'my-skill')), personal);
    assert.equal(readlinkSync(join(agents, 'my-alias')), join(sourceRoot, skillNames[0]), '다른 이름의 개인 별칭은 보존');
    assert.equal(readFileSync(join(claude, 'my-file/SKILL.md'), 'utf8'), 'user skill');
    for (const name of skillNames) assert.equal(readlinkSync(join(agents, name)), join(sourceRoot, name));
    assert.equal(run('--check').status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('폐지 이름의 개인 Codex 스킬이 있어도 잔여 링크 정리와 현재 스킬 연결을 계속한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-skills-legacy-'));
  const script = fileURLToPath(new URL('./agent-skills.mjs', import.meta.url));
  const env = { ...process.env, DRY_RUN: '0' };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  const agents = join(dir, '.agents/skills');
  const claude = join(dir, '.claude/skills');
  const legacy = join(dir, '.codex/skills/yw-supervisor');
  try {
    mkdirSync(agents, { recursive: true });
    mkdirSync(claude, { recursive: true });
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'SKILL.md'), 'personal legacy skill');
    symlinkSync(join(sourceRoot, 'yw-supervisor'), join(agents, 'yw-supervisor'), 'dir');
    symlinkSync(join(sourceRoot, 'yw-chief-supervisor'), join(claude, 'yw-chief-supervisor'), 'dir');
    const result = spawnSync(process.execPath, [script, '--home', dir], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.throws(() => lstatSync(join(agents, 'yw-supervisor')), { code: 'ENOENT' });
    assert.throws(() => lstatSync(join(claude, 'yw-chief-supervisor')), { code: 'ENOENT' });
    assert.equal(readFileSync(join(legacy, 'SKILL.md'), 'utf8'), 'personal legacy skill');
    for (const name of skillNames) {
      assert.equal(readlinkSync(join(agents, name)), join(sourceRoot, name));
      assert.equal(readlinkSync(join(claude, name)), join(sourceRoot, name));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('상위 디렉터리가 링크여도 깨진 잔여 링크를 한 번만 정리한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-skills-parent-link-'));
  const script = fileURLToPath(new URL('./agent-skills.mjs', import.meta.url));
  const env = { ...process.env, DRY_RUN: '0' };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  const agents = join(dir, '.agents/skills');
  try {
    mkdirSync(agents, { recursive: true });
    mkdirSync(join(dir, '.claude'));
    symlinkSync(agents, join(dir, '.claude/skills'), 'dir');
    const stale = join(agents, 'yw-supervisor');
    symlinkSync(join(sourceRoot, 'yw-supervisor'), stale, 'dir');
    const result = spawnSync(process.execPath, [script, '--home', dir], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.throws(() => lstatSync(stale), { code: 'ENOENT' });
    for (const name of skillNames) assert.equal(readlinkSync(join(agents, name)), join(sourceRoot, name));
    assert.equal(spawnSync(process.execPath, [script, '--home', dir, '--check'], { env, encoding: 'utf8' }).status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('저장소 원본을 가리키는 상대 .. 링크는 개인 링크로 보존한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-skills-relative-'));
  const script = fileURLToPath(new URL('./agent-skills.mjs', import.meta.url));
  const env = { ...process.env, DRY_RUN: '0' };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  const agents = join(dir, '.agents/skills');
  try {
    mkdirSync(agents, { recursive: true });
    const personal = join(agents, 'yw-supervisor');
    const link = relative(agents, join(sourceRoot, 'yw-supervisor'));
    symlinkSync(link, personal, 'dir');
    const result = spawnSync(process.execPath, [script, '--home', dir], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(lstatSync(personal).isSymbolicLink(), true);
    assert.equal(readlinkSync(personal), link, '상대 링크는 설치기가 만든 절대 링크가 아니므로 보존');
    for (const name of skillNames) assert.equal(readlinkSync(join(agents, name)), join(sourceRoot, name));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('충돌이 있으면 기존 스킬 링크 정리도 하지 않는다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-skills-conflict-'));
  const script = fileURLToPath(new URL('./agent-skills.mjs', import.meta.url));
  const env = { ...process.env, DRY_RUN: '0' };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  const agents = join(dir, '.agents/skills');
  const stale = join(agents, 'yw-supervisor');
  try {
    mkdirSync(agents, { recursive: true });
    mkdirSync(join(agents, skillNames[0]));
    writeFileSync(join(agents, skillNames[0], 'SKILL.md'), 'personal skill');
    symlinkSync(join(sourceRoot, 'yw-supervisor'), stale, 'dir');
    const result = spawnSync(process.execPath, [script, '--home', dir], { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(lstatSync(stale).isSymbolicLink(), true, '충돌 시 기존 링크를 건드리지 않는다');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
