import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

// .github/workflows/test.yml의 macOS job 선택이 macOS 테스트가 실제로 읽는 저장소 파일을 빠뜨리지 않는지 본다.
// 워크플로의 변경 감지 스크립트를 그대로 꺼내 임시 저장소의 병합 커밋에서 실행한다.
const repo = fileURLToPath(new URL('../', import.meta.url));
const workflow = readFileSync(join(repo, '.github/workflows/test.yml'), 'utf8').split('\n');
const indent = line => line.length - line.trimStart().length;

// 기준 줄 아래로 더 들여 쓴 줄(빈 줄 포함)을 모은다.
function block(start) {
  const lines = [];
  for (const line of workflow.slice(start + 1)) {
    if (line.trim() && indent(line) <= indent(workflow[start])) break;
    lines.push(line);
  }
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  const min = Math.min(...lines.filter(l => l.trim()).map(indent));
  return lines.map(l => l.slice(min));
}

const macosTests = block(workflow.findIndex(l => l.trim() === 'MACOS_TESTS: >-')).join(' ').trim().split(/\s+/);
const step = workflow.findIndex(l => l.trim() === '- name: Detect changes that affect test selection');
const detect = block(workflow.findIndex((l, i) => i > step && l.trim() === 'run: |')).join('\n') + '\n';

// files를 바꾼 PR 병합 커밋에서 감지 스크립트가 내는 macos 값
function macos(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-ci-selection-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, 'repo'), output = join(root, 'output');
  mkdirSync(work);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: work, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(work, 'base'), 'base\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'pr');
  for (const file of files) {
    mkdirSync(dirname(join(work, file)), { recursive: true });
    writeFileSync(join(work, file), 'changed\n');
  }
  git('add', '-A'); git('commit', '-q', '-m', 'pr');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'merge', 'pr');
  const r = spawnSync('bash', ['-c', detect], { cwd: work, encoding: 'utf8',
    env: { ...env, GITHUB_OUTPUT: output, RUNNER_TEMP: root, MACOS_TESTS: macosTests.join(' ') } });
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(output, 'utf8').match(/^macos=(.*)$/m)?.[1];
}

// update.test.mjs가 임시 저장소에 옮겨 두기만 하고 내용은 결과에 영향이 없는 파일. 빈 파일이나 임의 문장으로 바꿔도
// update.test.mjs가 모두 통과했다. 문서 수정마다 macOS job을 돌리지 않도록 macOS job 대상에서 뺀다.
const contentFree = new Set(['agents/skills/yw-workspace/SKILL.md', 'agents/skills/yw-paseo-cleanup/SKILL.md']);

// macOS 테스트가 직접 읽거나 실행하는 저장소 파일: join(repo, '<경로>'), join(repo, <상수>), new URL('<경로>', import.meta.url).
// 폴더를 읽는 경우(scripts/ 아래 .sh 전체 등)는 여기서 잡지 않는다.
function macosReads() {
  const reads = new Set();
  for (const file of macosTests) {
    const source = readFileSync(join(repo, file), 'utf8');
    const constants = new Map([...source.matchAll(/const (\w+) = '([^']+)'/g)].map(m => [m[1], m[2]]));
    for (const m of source.matchAll(/join\(repo, (?:'([^']+)'|(\w+))\)/g)) reads.add(m[1] ?? constants.get(m[2]));
    for (const m of source.matchAll(/new URL\('([^']+)', import\.meta\.url\)/g)) {
      reads.add(relative(repo, fileURLToPath(new URL(m[1], pathToFileURL(join(repo, file))))));
    }
  }
  return [...reads].filter(p => p && !contentFree.has(p) && existsSync(join(repo, p)) && statSync(join(repo, p)).isFile()).sort();
}

test('macOS 테스트가 읽는 저장소 파일이나 macOS 테스트 자체를 바꾸면 macOS job을 실행한다', t => {
  const reads = macosReads();
  for (const known of ['home/claude/.claude/settings.json', 'scripts/agent-skills.mjs', 'install.sh']) {
    assert.ok(reads.includes(known), `읽는 파일 목록에 ${known}이 없음: ${reads.join(', ')}`);
  }
  for (const file of [...reads, ...macosTests, '.github/workflows/test.yml']) {
    assert.equal(macos(t, [file]), 'true', file);
  }
});

test('macOS 테스트가 읽지 않는 문서만 바꾸면 macOS job을 건너뛴다', t => {
  for (const files of [['README.md'], ['home/claude/.claude/CLAUDE.md'], ['macos/system-settings.md', 'agents/orca.md']]) {
    assert.equal(macos(t, files), 'false', files.join(', '));
  }
});
