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
// 감사 절차가 실행하는 파일. 하나라도 없으면 설치가 온전하지 않은 것으로 본다.
const REQUIRED = ['SKILL.md', 'advise.cjs', 'delegate/run-agents.cjs'];
const isFile = path => { try { return lstatSync(path).isFile(); } catch { return false; } };
// 설치한 폴더 식별값: 폴더와 마커의 dev·ino.
const installId = path => [path, join(path, MARKER)].map(p => { const { dev, ino } = lstatSync(p); return `${dev}:${ino}`; }).join('/');
// 설치한 커밋을 적어 두는 파일. 이 파일이 있는 폴더만 이 설치기가 교체한다.
export const MARKER = '.bootstrap-source';
const markerText = (repo, sha) => `${repo}@${sha}\n`;
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 경로 하나의 상태: absent(없음) · current(같은 커밋) · outdated(이 설치기가 넣은 다른 커밋). 그 밖은 충돌로 중단한다.
export function inspect(path, { repo = REPO, sha = PINNED_SHA } = {}) {
  if (!present(path)) return 'absent';
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`스킬 경로 충돌: ${path} (실폴더가 아님). 덮어쓰지 않았습니다.`);
  }
  // 마커는 링크가 아닌 일반 파일이고 정확히 `<repo>@<40자리 SHA>`일 때만 이 설치기 것으로 본다. 내용은 메시지에 넣지 않는다.
  let marker = null;
  try {
    const file = join(path, MARKER);
    if (lstatSync(file).isFile()) marker = readFileSync(file, 'utf8');
  } catch {}
  if (marker === null) {
    throw new Error(`스킬 경로 충돌: ${path} (이 설치기가 만든 폴더가 아님). 덮어쓰지 않았습니다. 직접 설치한 것이면 지우고 다시 실행하세요.`);
  }
  if (!new RegExp(`^${escapeRe(repo)}@[0-9a-f]{40}\\n$`).test(marker)) {
    throw new Error(`스킬 경로 충돌: ${path} (${MARKER} 형식이 다름). 덮어쓰지 않았습니다.`);
  }
  const skill = REQUIRED.every(file => isFile(join(path, file)));
  return marker === markerText(repo, sha) && skill ? 'current' : 'outdated';
}

// 복사(cp -RL)가 링크를 따라가므로, 링크는 스킬 폴더 안의 일반 파일을 가리킬 때만 허용한다.
// 폴더 링크는 자기·상위 폴더 순환으로 끝없이 복사될 수 있어 모두 거부한다.
function assertContained(root) {
  const base = realpathSync(root);
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        let target;
        try { target = realpathSync(path); } catch { throw new Error(`깨진 링크: ${relative(root, path)}`); }
        if (!target.startsWith(base + sep)) throw new Error(`스킬 폴더 밖을 가리키는 링크: ${relative(root, path)}`);
        if (!lstatSync(target).isFile()) throw new Error(`파일이 아닌 것을 가리키는 링크: ${relative(root, path)}`);
      } else if (entry.isDirectory()) walk(path);
    }
  };
  walk(root);
}

// 받은 저장소의 스킬 폴더가 링크 없이 그 자리에 있는 실폴더인지 확인한다.
function assertRealSource(dir, source) {
  for (const path of [join(dir, 'skills'), source]) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${relative(dir, path)}가 실폴더가 아닙니다`);
  }
  if (realpathSync(source) !== join(realpathSync(dir), SUBDIR)) throw new Error(`${SUBDIR}의 실제 위치가 다릅니다`);
  for (const file of REQUIRED) if (!isFile(join(source, file))) throw new Error(`${SUBDIR}/${file}가 일반 파일이 아닙니다`);
}

// 고정 커밋만 받아 실제 HEAD를 확인한다. 돌려준 폴더는 호출한 쪽이 지운다.
export function fetchPinned({ repo = REPO, sha = PINNED_SHA, run = spawnSync, tmp = tmpdir() } = {}) {
  const dir = mkdtempSync(join(tmp, 'bootstrap-security-audit-'));
  // 물려받은 GIT_DIR·GIT_WORK_TREE 같은 변수가 임시 폴더 대신 다른 저장소를 가리키지 않게 GIT_*를 모두 뺀다.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' });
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
    assertRealSource(dir, source);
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

// 두 경로 모두 같은 폴더 아래 임시 폴더에 링크를 풀어 복사(cp -RL)하고 마커를 적어 둔다.
function stage(source, dst, { repo, sha }) {
  mkdirSync(dirname(dst), { recursive: true });
  const dir = mkdtempSync(join(dirname(dst), `.${NAME}.`));
  const fresh = join(dir, NAME);
  try {
    const copied = spawnSync('cp', ['-RL', source, fresh], { encoding: 'utf8' });
    if (copied.error || copied.status !== 0) throw new Error(`복사 실패: ${(copied.error?.message || copied.stderr).trim()}`);
    writeFileSync(join(fresh, MARKER), markerText(repo, sha));
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  // 되돌릴 때 대상 경로가 아직 이 폴더인지 확인하려고 폴더와 마커의 dev·ino를 적어 둔다 (rename은 둘 다 유지한다).
  // 지운 폴더의 inode는 다시 쓰일 수 있어 폴더 하나만으로는 판단하지 않는다.
  return { dir, fresh, old: join(dir, 'old'), keep: false, id: installId(fresh) };
}

// 이미 바꾼 경로에서 새 폴더를 빼고 예전 폴더(old)를 제자리로 되돌린다. 되돌리지 못한 예전 폴더는 지우지 않게 표시한다.
// 대상 경로가 그 사이 다른 폴더로 바뀌었으면 그것을 건드리지 않는다.
function restore(item) {
  try {
    if (present(item.path)) {
      let now = null;
      try { now = installId(item.path); } catch {}
      if (now !== item.staged.id) throw new Error('대상 경로가 바뀜');
      renameSync(item.path, join(item.staged.dir, 'rolled-back'));
    }
    if (item.state === 'outdated') renameSync(item.staged.old, item.path);
  } catch {
    if (item.state === 'outdated' && present(item.staged.old)) item.staged.keep = true;
  }
}

// 준비가 끝난 뒤 하나씩 rename으로 바꿔 넣는다. 바꾸기 직전 상태를 다시 확인해 그 사이 생긴 폴더·링크는 건드리지 않는다.
// 하나라도 실패하면 이미 바꾼 경로를 역순으로 하나씩 되돌린다. 예전 폴더는 모두 성공한 뒤에만 지우고,
// 되돌리지 못한 예전 폴더는 지우지 않고 그 경로를 오류에 적는다.
function commit(items, { repo, sha, rename }) {
  const done = [];
  try {
    for (const item of items) {
      const now = inspect(item.path, { repo, sha });
      if (now !== item.state) throw new Error(`설치 중 상태가 바뀌었습니다: ${item.path} (${item.state} → ${now}). 덮어쓰지 않았습니다.`);
      if (item.state === 'outdated') rename(item.path, item.staged.old);
      try { rename(item.staged.fresh, item.path); } catch (error) {
        if (item.state === 'outdated') {
          try {
            if (present(item.path)) throw error;
            renameSync(item.staged.old, item.path);
          } catch { item.staged.keep = true; }
        }
        throw error;
      }
      done.push(item);
    }
  } catch (error) {
    for (const item of done.reverse()) restore(item);
    const kept = items.filter(item => item.staged.keep).map(item => item.staged.old);
    if (kept.length) error.message += ` 되돌리지 못한 예전 폴더를 보존했습니다: ${kept.join(', ')}`;
    throw error;
  }
}

export function setup({ home = homedir(), env = process.env, check = false, dryRun = false, repo = REPO, sha = PINNED_SHA, run = spawnSync, tmp = tmpdir(), log = console.log, rename = renameSync } = {}) {
  // 충돌은 전체 계획을 확인한 뒤 쓰기 전에 거부한다.
  // skillDestinations는 실제 위치가 같은 경로를 하나로 줄이므로, 스킬 자리에 놓인 링크는 줄이기 전에 충돌로 본다.
  // 상위 폴더(~/.agents/skills 등)가 링크인 것은 허용한다.
  for (const path of [join(home, '.agents/skills', NAME), join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'skills', NAME)]) {
    if (present(path) && lstatSync(path).isSymbolicLink()) throw new Error(`스킬 경로 충돌: ${path} (실폴더가 아님). 덮어쓰지 않았습니다.`);
  }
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
  const items = [];
  try {
    for (const item of todo) items.push({ ...item, staged: stage(fetched.source, item.path, { repo, sha }) });
    commit(items, { repo, sha, rename });
  } finally {
    for (const { staged } of items) if (!staged.keep) rmSync(staged.dir, { recursive: true, force: true });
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
