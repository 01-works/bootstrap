// Browser Use 설치·공식 스킬 배치/검사만 수행한다. daemon/Chrome에는 연결하지 않는다.
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { physical, present, skillDestinations } from './skill-paths.mjs';

// 공식 스킬이 없는 경로만 돌려준다. 다른 내용·파일·깨진 링크는 덮어쓰지 않고 중단한다.
export function skillPlan({ home, env, official }) {
  const destinations = skillDestinations('browser-use', { home, env });
  for (const path of destinations.filter(present)) {
    let text = null;
    try { text = readFileSync(join(path, 'SKILL.md'), 'utf8'); } catch {}
    if (text !== official) {
      throw new Error(`기존 스킬이 공식 CLI 내용과 다릅니다: ${path}. 덮어쓰지 않았습니다. CLI를 갱신했다면 이 폴더를 지우고 다시 실행하세요.`);
    }
  }
  return { plan: destinations.filter(path => !present(path)), paths: destinations.filter(present) };
}

// owner별 탭 격리(agents/browser-use.md#탭-owner)가 들어간 browser-harness 최소 버전.
export const MIN_HARNESS = '0.1.16';

// `browser-use --version`: 예전 형식은 harness 버전만("0.1.13"), 지금은 "browser-use 1.0.12 (browser-harness 0.1.16)".
export function harnessVersion(output) {
  return output.match(/browser-harness (\d+\.\d+\.\d+)\)/)?.[1] ?? output.match(/^\s*(\d+\.\d+\.\d+)\s*$/)?.[1] ?? null;
}

const older = (a, b) => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

// cryptography 51부터 macOS x86_64 휠이 없어 Intel Mac에서는 OpenSSL 소스 빌드로 실패한다(#209).
// uv receipt에 남으므로 이후 `uv tool upgrade`도 이 고정을 지킨다.
export function installArgs(arch = process.arch) {
  return ['tool', 'install', '--python', '3.12', 'browser-use', ...(arch === 'x64' ? ['--with', 'cryptography<51'] : [])];
}

// daemon은 raw cdp("Target.createTarget")를 그대로 넘긴다. background 없이 만든 탭·창은 Chrome을 앞으로 가져와
// 사용자 입력 포커스를 뺏으므로(agents/browser-use.md#작업-창) 항상 background로 만든다. activate_tab은 그대로 둔다.
const FOCUS_ANCHOR = '        method, params, sid = req["method"], req.get("params") or {}, req.get("session_id")\n';
const FOCUS_MARK = '# bootstrap: background-create-target';
const FOCUS_PATCH = `        if method == "Target.createTarget":  ${FOCUS_MARK}\n            params = {**params, "background": True}\n`;

export function focusPatch(daemon, { check = false, dryRun = false } = {}) {
  const text = readFileSync(daemon, 'utf8');
  if (text.includes(FOCUS_MARK)) return console.log(`포커스 보존 패치 확인: ${daemon}`);
  if (text.split(FOCUS_ANCHOR).length !== 2) throw new Error(`browser-harness daemon 구조가 바뀌어 포커스 보존 패치를 넣지 못했습니다: ${daemon}. agents/browser-use.md#작업-창을 보고 다시 측정하세요.`);
  if (check) throw new Error('browser-harness 포커스 보존 패치 누락. ./bootstrap.sh --only browser 후 default daemon을 재시작하세요.');
  if (dryRun) return console.log(`[dry-run] 포커스 보존 패치: ${daemon}`);
  writeFileSync(daemon, text.replace(FOCUS_ANCHOR, FOCUS_ANCHOR + FOCUS_PATCH));
  console.log(`포커스 보존 패치 적용: ${daemon} (실행 중인 daemon은 재시작 후 적용)`);
}

function daemonPath(toolDir) {
  const lib = join(toolDir, 'browser-use/lib');
  const python = readdirSync(lib).filter(name => name.startsWith('python'));
  if (python.length !== 1) throw new Error(`browser-use tool 환경의 Python 경로를 하나로 정하지 못했습니다: ${lib}`);
  return join(lib, python[0], 'site-packages/browser_harness/daemon.py');
}

export function setup({ home = homedir(), env = process.env, check = false, dryRun = false, run = spawnSync, arch = process.arch } = {}) {
  const cliEnv = { ...env, BH_TELEMETRY: '0', BH_UPDATE_CHECK: '0', BH_RECORD: '0' };
  const call = (command, args) => run(command, args, { env: cliEnv, encoding: 'utf8' });
  const checked = (command, args) => {
    const result = call(command, args);
    if (result.error || result.status !== 0) throw new Error(`${command} ${args.join(' ')} 실패: ${result.error?.message || result.stderr}`);
    return result.stdout;
  };
  let version = call('browser-use', ['--version']);
  if (version.error?.code === 'ENOENT') {
    // ENOENT는 깨진 링크나 shebang 인터프리터 부재일 수도 있다.
    const entries = [...(env.PATH || '').split(':').filter(Boolean), join(home, '.local/bin')];
    for (const dir of entries) {
      const path = join(dir, 'browser-use');
      if (present(path)) throw new Error(`기존 browser-use 실행 경로 오류: ${path}. 교체하지 않았습니다.`);
    }
    if (check) throw new Error('browser-use 없음. ./bootstrap.sh --only homebrew,browser');
    // uv 패키지가 제공하는 별칭도 기존 설치를 가리지 않게 확인한다.
    for (const command of ['browser', 'browseruse', 'browser-use-tui', 'bu']) {
      const found = call('/bin/sh', ['-c', 'command -v "$1"', 'sh', command]);
      if (found.status === 0) throw new Error(`Browser Use 별칭 충돌: ${found.stdout.trim()}. 기존 실행 파일은 유지했습니다.`);
    }
    if (dryRun) {
      console.log(`[dry-run] uv ${installArgs(arch).join(' ')} (기존 CLI는 설치/갱신하지 않음)`);
      console.log('[dry-run] 설치 후 공식 스킬을 ~/.agents/skills(Codex)와 ~/.claude/skills(Claude)에 충돌 검사 후 배치');
      return;
    }
    checked('uv', ['--version']);
    checked('uv', installArgs(arch));
    version = call('browser-use', ['--version']);
  }
  if (version.error || version.status !== 0) throw new Error('기존 browser-use 실행 실패. 덮어쓰기/upgrade 없이 설치 경로를 확인하세요.');
  const harness = harnessVersion(version.stdout);
  if (!harness || older(harness, MIN_HARNESS)) {
    throw new Error(`browser-harness ${harness ?? `버전 확인 불가(${version.stdout.trim()})`}에는 owner별 탭 격리가 없습니다(${MIN_HARNESS} 이상 필요). 브라우저를 쓰는 에이전트가 없을 때 uv tool upgrade browser-use 후 agents/browser-use.md의 갱신 절차를 따르세요.`);
  }
  checked('browser-use', ['--help']);
  const official = checked('browser-use', ['skill']);
  if (!/^name: browser-use\s*$/m.test(official) || !official.startsWith('---\n')) {
    throw new Error('공식 browser-use skill 출력 형식 변경. 기존 스킬을 유지했습니다. CLI 도움말을 검토하세요.');
  }
  const { plan, paths } = skillPlan({ home, env, official });
  console.log(`Browser Use CLI 실행: ${version.stdout.trim()} (daemon 연결 없음)`);
  for (const path of paths) console.log(`공식 스킬 확인: ${path} → ${physical(path)}`);
  for (const path of plan) {
    console.log(`${check ? '누락' : dryRun ? '[dry-run] 설치' : '설치'}: ${path}`);
    if (check || dryRun) continue;
    mkdirSync(dirname(path), { recursive: true });
    mkdirSync(path); // 동시 설치/충돌 시 실패하며 기존 항목 보존
    writeFileSync(join(path, 'SKILL.md'), official, { flag: 'wx' });
  }
  if (check && plan.length) throw new Error('Browser Use 공식 스킬 누락. ./bootstrap.sh --only browser');
  focusPatch(daemonPath(checked('uv', ['tool', 'dir']).trim()), { check, dryRun });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.some(arg => !['--check', '--dry-run'].includes(arg))) throw new Error('지원 인자: --check --dry-run');
    setup({ check: args.includes('--check'), dryRun: args.includes('--dry-run') || process.env.DRY_RUN === '1' });
  } catch (error) { console.error(`Browser Use: ${error.message}`); process.exitCode = 1; }
}
