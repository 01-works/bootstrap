// Claude Code·Codex 로컬 메모리를 끄고, 이전 기본값과 같은 Claude 자동 요약 창을 지워 모델별 기본값(auto)을 쓰게 하고, Claude 기록 보존 기간을 6개월 이상으로 하며, Codex 자동 요약 한도가 없으면 넣는다. 사용: node scripts/agent-memory.mjs [--check|--dry-run]
// 기본 홈(~/.claude, ~/.codex)만 고친다.
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const mode = process.argv[2] ?? '';
if (!['', '--check', '--dry-run'].includes(mode) || process.argv.length > 3) {
  console.error('사용법: node scripts/agent-memory.mjs [--check|--dry-run]');
  process.exit(1);
}
let failed = false;
const ok = text => console.log(`  ✓ ${text}`);
const fail = text => { console.error(`  ! ${text}`); failed = true; };

// Claude는 모델별 기본값(auto)을 쓴다 (agents/claude-code.md#자동-요약). 최상위 값이 이전 기본값(250000·400000)과 같으면
// 출처와 상관없이 지우고, 그 밖의 값과 modelSettings는 그대로 둔다.
const MANAGED_COMPACT_WINDOWS = [250000, 400000];
// Claude Code 기본값은 30일이다. 6개월은 가장 길 때 184일이다 (agents/claude-code.md#기록-보존).
const CLEANUP_DAYS = 184;
const CODEX_COMPACT_LIMIT = 200000;

function claude() {
  const file = join(homedir(), '.claude/settings.json');
  const label = 'Claude 자동 메모리·자동 요약 창·기록 보존';
  if (!existsSync(file)) {
    if (mode === '--dry-run') return console.log(`  [dry-run] ${label}: dotfiles 단계가 꺼진 기본값을 만든다`);
    return fail(`${label}: ~/.claude/settings.json 없음 → ./bootstrap.sh --only dotfiles`);
  }
  const before = readFileSync(file, 'utf8');
  const settings = JSON.parse(before);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('settings.json이 객체가 아닙니다');
  const wanted = {
    ...(settings.autoMemoryEnabled === false ? {} : { autoMemoryEnabled: false }),
    ...(Number.isInteger(settings.cleanupPeriodDays) && settings.cleanupPeriodDays >= CLEANUP_DAYS ? {} : { cleanupPeriodDays: CLEANUP_DAYS }),
  };
  const drop = MANAGED_COMPACT_WINDOWS.includes(settings.autoCompactWindow);
  const changes = [...Object.entries(wanted).map(([key, value]) => `${key}=${value}`), ...(drop ? ['autoCompactWindow 지움(auto)'] : [])].join(', ');
  if (!changes) return ok(`${label} 맞음`);
  if (mode === '--check') return fail(`${label}: ${changes} 필요 → ./bootstrap.sh --only agents`);
  // 전환 전 링크는 저장소 파일을 가리킨다. 저장소 값이 받아지면 꺼지므로 작업 트리를 더럽히지 않는다.
  if (lstatSync(file).isSymbolicLink()) return fail(`${label}: settings.json이 저장소 링크라 그대로 둡니다 (저장소 값 확인)`);
  if (mode === '--dry-run') return console.log(`  [dry-run] ${label}: ${changes}`);
  const temp = `${file}.bootstrap.${process.pid}`;
  try {
    const { autoCompactWindow, ...rest } = settings;
    writeFileSync(temp, `${JSON.stringify({ ...(drop ? rest : settings), ...wanted }, null, 2)}\n`,
      { mode: statSync(file).mode & 0o777, flag: 'wx' });
    // Claude Code가 그사이 저장했으면 그 저장을 유지하고 다음 실행에서 다시 한다.
    if (lstatSync(file).isSymbolicLink() || readFileSync(file, 'utf8') !== before) throw new Error('고치는 중에 설정이 바뀌어 보류합니다');
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  ok(`${label}: ${changes} (새 세션부터)`);
}

function codex() {
  const label = 'Codex 메모리';
  const { CODEX_HOME, ...env } = process.env;
  const run = (...args) => spawnSync('codex', ['features', ...args], { env, encoding: 'utf8' });
  const enabled = () => {
    const list = run('list');
    const state = list.status === 0 && /^memories\s.*\s(true|false)\s*$/m.exec(list.stdout)?.[1];
    if (!state) throw new Error('codex features list에서 memories를 읽지 못했습니다');
    return state === 'true';
  };
  if (!enabled()) return ok(`${label} 꺼짐`);
  if (mode === '--check') return fail(`${label} 켜짐 → ./bootstrap.sh --only agents`);
  if (mode === '--dry-run') return console.log(`  [dry-run] ${label} 끄기`);
  if (run('disable', 'memories').status !== 0 || enabled()) throw new Error('codex features disable memories 실패');
  ok(`${label} 끔 (새 세션부터)`);
}

// seed는 config.toml이 없을 때만 복사되므로 기존 기기에는 최상위 한도가 빠져 있을 수 있다.
function codexCompact() {
  const file = join(homedir(), '.codex/config.toml');
  const label = 'Codex 자동 요약 한도';
  if (!existsSync(file)) {
    if (mode === '--dry-run') return console.log(`  [dry-run] ${label}: dotfiles 단계가 seed를 복사한다`);
    return fail(`${label}: ~/.codex/config.toml 없음 → ./bootstrap.sh --only dotfiles`);
  }
  const before = readFileSync(file, 'utf8');
  const top = before.split(/^\[\[?\s*[A-Za-z0-9_"']/m)[0];
  if (/^\s*model_auto_compact_token_limit\s*=/m.test(top)) return ok(`${label} 있음`);
  const change = `model_auto_compact_token_limit=${CODEX_COMPACT_LIMIT}`;
  if (mode === '--check') return fail(`${label}: ${change} 필요 → ./bootstrap.sh --only agents`);
  if (lstatSync(file).isSymbolicLink()) return fail(`${label}: config.toml이 링크라 그대로 둡니다`);
  if (mode === '--dry-run') return console.log(`  [dry-run] ${label}: ${change}`);
  const temp = `${file}.bootstrap.${process.pid}`;
  try {
    // 최상위 키는 첫 표([...]) 앞에 있어야 하므로 파일 맨 앞에 넣는다.
    writeFileSync(temp, `model_auto_compact_token_limit = ${CODEX_COMPACT_LIMIT}\n${before}`,
      { mode: statSync(file).mode & 0o777, flag: 'wx' });
    // Codex가 그사이 저장했으면 그 저장을 유지하고 다음 실행에서 다시 한다.
    if (lstatSync(file).isSymbolicLink() || readFileSync(file, 'utf8') !== before) throw new Error('고치는 중에 설정이 바뀌어 보류합니다');
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  ok(`${label}: ${change} (새 세션부터)`);
}

for (const [name, apply] of [['Claude 설정', claude], ['Codex 메모리', codex], ['Codex 설정', codexCompact]]) {
  try {
    apply();
  } catch (error) {
    fail(`${name}: ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
