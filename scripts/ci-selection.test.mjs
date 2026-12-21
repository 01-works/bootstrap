import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// .github/workflows/test.yml의 변경 감지 스크립트를 그대로 꺼내, 임시 저장소의 PR 병합 커밋에서 macOS job 선택을 확인한다.
const repo = fileURLToPath(new URL('../', import.meta.url));
const workflow = readFileSync(join(repo, '.github/workflows/test.yml'), 'utf8').split('\n');
const indent = line => line.length - line.trimStart().length;

// 기준 줄 아래로 더 들여 쓴 줄(빈 줄 포함)을 모은다.
function block(start) {
  assert.ok(start >= 0, 'test.yml에서 기준 줄을 찾지 못함');
  const lines = [];
  for (const line of workflow.slice(start + 1)) {
    if (line.trim() && indent(line) <= indent(workflow[start])) break;
    lines.push(line);
  }
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  const min = Math.min(...lines.filter(l => l.trim()).map(indent));
  return lines.map(l => l.slice(min));
}

const macosTests = block(workflow.findIndex(l => l.trim() === 'MACOS_TESTS: >-')).join(' ').trim();
const step = workflow.findIndex(l => l.trim() === '- name: Detect changes that affect test selection');
const detect = block(step < 0 ? -1 : workflow.findIndex((l, i) => i > step && l.trim() === 'run: |')).join('\n') + '\n';

// 저장소 하나에서 경우마다 base에 PR 커밋을 --no-ff로 병합하고, 감지 스크립트가 낸 macos 값을 돌려준다.
function sandbox(t) {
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
  const commit = (files, message) => {
    for (const file of files) {
      mkdirSync(dirname(join(work, file)), { recursive: true });
      writeFileSync(join(work, file), `${message}\n`);
    }
    git('add', '-A'); git('commit', '-q', '-m', message);
  };
  const detected = () => {
    writeFileSync(output, '');
    const r = spawnSync('bash', ['-c', detect], { cwd: work, encoding: 'utf8',
      env: { ...env, GITHUB_OUTPUT: output, RUNNER_TEMP: root, MACOS_TESTS: macosTests } });
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(output, 'utf8').match(/^macos=(.*)$/m)?.[1];
  };
  git('init', '-q', '-b', 'main');
  commit(['base'], 'base');
  let n = 0;
  return {
    macos(files) {
      n += 1;
      git('checkout', '-q', '-B', 'pr', 'main');
      commit(files, `pr ${n}`);
      git('checkout', '-q', '--detach', 'main');
      git('merge', '-q', '--no-ff', '-m', `merge ${n}`, 'pr');
      return detected();
    },
    // 부모가 없는 커밋이라 base와 비교하지 못하는 경우
    orphan() {
      git('checkout', '-q', '--orphan', 'lone');
      commit(['README.md'], 'lone');
      return detected();
    },
  };
}

test('macOS 테스트가 읽거나 실행하는 파일, macOS 테스트, 워크플로를 바꾸면 macOS job을 실행한다', t => {
  const s = sandbox(t);
  for (const files of [
    ['.github/workflows/test.yml'],
    ['scripts/agent-skills.mjs'],
    ['home/claude/.claude/settings.json'],
    ['home/bootstrap/.local/bin/bootstrap'],
    ['scripts/steps/40-dotfiles.sh'],
    ['scripts/update.test.mjs'],
    ['home/bootstrap/.local/bin/slack-search'],
    ['scripts/sites-cli.mjs'],
    ['README.md', 'scripts/lib.sh'],
  ]) assert.equal(s.macos(files), 'true', files.join(', '));
});

test('macOS 테스트와 무관한 문서·Ubuntu 테스트만 바꾸면 macOS job을 건너뛴다', t => {
  const s = sandbox(t);
  for (const files of [
    ['README.md'],
    ['home/claude/.claude/CLAUDE.md'],
    ['macos/system-settings.md', 'agents/skills/yw-workspace/SKILL.md'],
    ['scripts/agent-skills.test.mjs'],
  ]) assert.equal(s.macos(files), 'false', files.join(', '));
});

test('base와 비교하지 못하면 macOS job을 실행한다', t => {
  assert.equal(sandbox(t).orphan(), 'true');
});
