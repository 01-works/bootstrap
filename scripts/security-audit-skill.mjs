// 외부 스킬 cloudflare/security-audit-skill을 고정 커밋으로 Claude/Codex 사용자 스킬 경로에 실폴더로 설치한다 (agents/security-audit.md).
// 최신 main은 따라가지 않는다. 올릴 때는 PINNED_SHA를 바꾸는 PR로만 한다.
// 이미 같은 커밋이 설치돼 있으면 네트워크 없이 끝난다. 이 설치기가 만들지 않은 폴더·링크는 덮어쓰지 않는다.
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { present, skillDestinations } from './skill-paths.mjs';

export const NAME = 'security-audit';
export const REPO = 'https://github.com/cloudflare/security-audit-skill';
export const PINNED_SHA = 'ff8913ca900023b4b50b7d0db54fb9c321d7d29f';
const SUBDIR = 'skills/security-audit';
// 설치한 커밋을 적어 두는 파일. 이 파일이 있는 폴더만 이 설치기가 교체한다.
export const MARKER = '.bootstrap-source';
const markerText = (repo, sha) => `${repo}@${sha}\n`;

// 경로 하나의 상태: absent(없음) · current(같은 커밋) · outdated(이 설치기가 넣은 다른 커밋). 그 밖은 충돌로 중단한다.
export function inspect(path, { repo = REPO, sha = PINNED_SHA } = {}) {
  if (!present(path)) return 'absent';
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`스킬 경로 충돌: ${path} (실폴더가 아님). 덮어쓰지 않았습니다.`);
  }
  let marker;
  try { marker = readFileSync(join(path, MARKER), 'utf8'); } catch {
    throw new Error(`스킬 경로 충돌: ${path} (이 설치기가 만든 폴더가 아님). 덮어쓰지 않았습니다. 직접 설치한 것이면 지우고 다시 실행하세요.`);
  }
  if (!marker.startsWith(`${repo}@`)) {
    throw new Error(`스킬 경로 충돌: ${path} (다른 출처 ${marker.trim()}). 덮어쓰지 않았습니다.`);
  }
  let skill = false;
  try { skill = lstatSync(join(path, 'SKILL.md')).isFile(); } catch {}
  return marker === markerText(repo, sha) && skill ? 'current' : 'outdated';
}

// 받은 폴더 안의 링크가 폴더 밖을 가리키면 복사(cp -rL)로 바깥 파일이 들어오므로 거부한다.
function assertContained(root) {
  const base = realpathSync(root);
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = realpathSync(path);
        if (target !== base && !target.startsWith(base + sep)) throw new Error(`스킬 폴더 밖을 가리키는 링크: ${relative(root, path)}`);
      } else if (entry.isDirectory()) walk(path);
    }
  };
  walk(root);
}

// 고정 커밋만 받아 실제 HEAD를 확인한다. 돌려준 폴더는 호출한 쪽이 지운다.
export function fetchPinned({ repo = REPO, sha = PINNED_SHA, run = spawnSync, tmp = tmpdir() } = {}) {
  const dir = mkdtempSync(join(tmp, 'bootstrap-security-audit-'));
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => {
    const result = run('git', ['-C', dir, ...args], { env, encoding: 'utf8', timeout: 180_000 });
    if (result.error || result.status !== 0) {
      throw new Error(`git ${args[0]} 실패: ${(result.error?.message || result.stderr || '').trim()}`);
    }
    return result.stdout;
  };
  try {
    git('init', '-q');
    git('fetch', '-q', '--depth', '1', '--no-tags', repo, sha);
    git('-c', 'advice.detachedHead=false', 'checkout', '-q', '--detach', 'FETCH_HEAD');
    const head = git('rev-parse', 'HEAD').trim();
    if (head !== sha) throw new Error(`받은 커밋이 고정 커밋과 다릅니다: ${head} ≠ ${sha}`);
    const source = join(dir, SUBDIR);
    const skill = readFileSync(join(source, 'SKILL.md'), 'utf8');
    if (!skill.startsWith('---\n') || !new RegExp(`^name: ${NAME}\\s*$`, 'm').test(skill)) {
      throw new Error(`${SUBDIR}/SKILL.md 형식이 예상과 다릅니다`);
    }
    assertContained(source);
    return { dir, source };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

// 같은 폴더 아래 임시 폴더에 링크를 풀어 복사한 뒤 rename으로 바꿔 넣는다. 기존 폴더는 바꿔 넣은 뒤에 지운다.
function install(source, dst, state, { repo, sha }) {
  mkdirSync(dirname(dst), { recursive: true });
  const stage = mkdtempSync(join(dirname(dst), `.${NAME}.`));
  try {
    const fresh = join(stage, NAME);
    // Node cpSync의 dereference는 맨 위 경로만 풀어서 cp -RL을 쓴다 (원본 README의 설치 방법).
    const copied = spawnSync('cp', ['-RL', source, fresh], { encoding: 'utf8' });
    if (copied.error || copied.status !== 0) throw new Error(`복사 실패: ${(copied.error?.message || copied.stderr).trim()}`);
    writeFileSync(join(fresh, MARKER), markerText(repo, sha));
    if (state === 'outdated') renameSync(dst, join(stage, 'old'));
    // 그 사이 다른 것이 생겼으면 rename이 실패하고 그것을 보존한다.
    try { renameSync(fresh, dst); } catch (error) {
      if (state === 'outdated' && !present(dst)) renameSync(join(stage, 'old'), dst);
      throw error;
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function setup({ home = homedir(), env = process.env, check = false, dryRun = false, repo = REPO, sha = PINNED_SHA, run = spawnSync, tmp = tmpdir(), log = console.log } = {}) {
  // 충돌은 전체 계획을 확인한 뒤 쓰기 전에 거부한다.
  const plan = skillDestinations(NAME, { home, env }).map(path => ({ path, state: inspect(path, { repo, sha }) }));
  const todo = plan.filter(({ state }) => state !== 'current');
  if (!todo.length) {
    log(`${NAME} 스킬 고정 커밋 확인: ${sha.slice(0, 12)}`);
    return { changed: false };
  }
  for (const { path, state } of todo) {
    log(`${check ? (state === 'absent' ? '누락' : '다른 커밋') : dryRun ? '[dry-run] 설치' : '설치'}: ${path} (${sha.slice(0, 12)})`);
  }
  if (check) throw new Error(`${NAME} 스킬이 고정 커밋과 다릅니다. ./bootstrap.sh --only orca`);
  if (dryRun) return { changed: false };
  const fetched = fetchPinned({ repo, sha, run, tmp });
  try {
    for (const { path, state } of todo) install(fetched.source, path, state, { repo, sha });
  } finally {
    rmSync(fetched.dir, { recursive: true, force: true });
  }
  return { changed: true };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    let home = homedir();
    let check = false;
    let dryRun = process.env.DRY_RUN === '1';
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--home' && args[i + 1] && !args[i + 1].startsWith('--')) home = resolve(args[++i]);
      else if (args[i] === '--check') check = true;
      else if (args[i] === '--dry-run') dryRun = true;
      else throw new Error(`알 수 없는 인자: ${args[i]} (지원: --check --dry-run --home <경로>)`);
    }
    setup({ home, check, dryRun });
  } catch (error) { console.error(`security-audit 스킬: ${error.message}`); process.exitCode = 1; }
}
