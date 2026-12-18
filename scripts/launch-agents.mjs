// 사용자 LaunchAgent: 에이전트 전용 Chrome, (늘 켜두는 기기) Paseo 데몬·Paseo 업그레이드, (모든 기기) 저장소 자동 갱신,
// (설정 파일이 있는 기기) 위험 경로 PR 리뷰.
// plist에는 이 기기의 절대 경로가 들어가므로 저장소에 두지 않고 여기서 만든다.
// 기기 역할(scripts/role.sh)이 끈 등록은 만들지 않고, 있으면 내린다.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { paths as riskReviewPaths } from './risk-review.mjs';

export const AGENT_CHROME_PORT = 9333;
export const AGENT_CHROME_URL = `http://127.0.0.1:${AGENT_CHROME_PORT}`;
export const CHROME_BETA = '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta';
// Paseo는 새 기기에 설치하지 않는다 (agents/orca.md). 이 CLI가 없으면 Paseo 자동 시작을 등록하지 않고 내린다.
export const PASEO_CLI = '/Applications/Paseo.app/Contents/Resources/bin/paseo';
export const LABELS = { 'agent-chrome': 'local.bootstrap.agent-chrome', paseo: 'local.bootstrap.paseo',
  'paseo-upgrade': 'local.bootstrap.paseo-upgrade', update: 'local.bootstrap.update', 'risk-review': 'local.bootstrap.risk-review' };
// 자동 갱신 주기(초). 잠들어 있던 기기는 깨어나면 놓친 주기를 한 번 실행한다.
export const UPDATE_INTERVAL = 600;
// 데몬 시작에 실패해도 다음 확인 주기까지 기다린다.
export const PASEO_CHECK_INTERVAL = 60;
// Paseo 업그레이드 확인 주기(초). 최신 버전은 하루에 한 번 확인하고, 올릴 버전이 있으면 에이전트가 쉴 때까지 이 주기로 다시 본다.
export const PASEO_UPGRADE_INTERVAL = 3600;
// 위험 경로 PR 리뷰 확인 주기(초). launchd는 앞 실행이 끝나기 전에 다시 띄우지 않는다 (scripts/risk-review.mjs).
export const RISK_REVIEW_INTERVAL = 300;
// 위험 경로 리뷰를 켜는 설정 파일. 이 파일이 있는 기기 한 대에서만 돈다 (agents/risk-review.md).
export const riskReviewConfig = ({ home, env = {} }) => riskReviewPaths({ home, env }).config;
// 위험 경로 리뷰는 이 저장소 checkout이 아니라 origin/main만 따라가는 전용 clone에서 돈다.
// 이 checkout은 작업하느라 다른 브랜치에 있을 수 있어, 그러면 리뷰 코드가 그 브랜치 것으로 바뀐다.
// 주기마다 전용 clone을 확인하고 origin/main으로 맞춘 뒤 실행한다. 받거나 맞추거나 확인하지 못하면 실행하지 않는다
// (이전 코드가 필수 체크를 게시하지 않게). Git 설정은 update.sh와 같게 비대화형·저속 중단으로, 받기는 2분 안에 끝낸다.
export const RISK_REVIEW_REPO = 'https://github.com/01-works/bootstrap.git';
const RISK_REVIEW_RUN = [
  'd="$1" url="$2"',
  'export GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0 GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30',
  'stop() { echo "risk-review: $1, 이번 주기는 실행하지 않음" >&2; exit 1; }',
  "limit() { perl -e 'alarm shift; exec @ARGV or exit 127' 120 \"$@\"; }",
  '[ -e "$d" ] || [ -L "$d" ] || limit git clone --quiet --no-checkout "$url" "$d" || stop "전용 clone을 받지 못함"',
  '[ ! -L "$d" ] && [ "$(cd "$d" 2>/dev/null && pwd -P)" = "$d" ] || stop "전용 clone 경로가 심볼릭 링크이거나 기대한 경로가 아님 ($d)"',
  '[ -d "$d/.git" ] && [ ! -L "$d/.git" ] || stop "전용 clone이 독립 저장소가 아님(linked worktree 등)"',
  '[ "$(git -C "$d" rev-parse --show-toplevel 2>/dev/null)" = "$d" ] || stop "전용 clone의 저장소 최상위가 다름"',
  // URL이 하나뿐이고, insteadOf 등을 거친 실제 받기 주소도 그 URL이어야 한다.
  '[ "$(git -C "$d" config --get-all remote.origin.url)" = "$url" ] && [ "$(git -C "$d" ls-remote --get-url origin)" = "$url" ] || stop "전용 clone의 origin이 $url 이 아님"',
  'limit git -C "$d" fetch --quiet --no-tags origin +refs/heads/main:refs/remotes/origin/main || stop "origin/main을 받지 못함"',
  'git -C "$d" checkout --quiet --force --detach refs/remotes/origin/main || stop "origin/main으로 맞추지 못함"',
  'exec node "$d/scripts/risk-review.mjs" tick',
].join('\n');
// 역할별로 끄는 자동 시작. verifier 기기는 검증만 하므로 에이전트 Chrome과 Paseo 데몬을 띄우지 않는다.
// 업그레이드도 끈다: 새 버전을 올린 뒤 데몬을 띄우기 때문이다 (scripts/paseo-upgrade.sh).
export const ROLE_DISABLED = { verifier: ['agent-chrome', 'paseo', 'paseo-upgrade'] };
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// 자동 시작을 끄는 켠 역할: 상태 파일(~/.config/bootstrap/roles/<역할>)이 있는 역할.
// shared=1(role add verifier --shared)은 작업 기기를 겸하므로 끄지 않는다. 읽지 못하면 끄는 쪽(기존 동작)으로 본다.
const sharedRole = path => { try { return statSync(path).isFile() && /^shared=1$/m.test(readFileSync(path, 'utf8')); } catch { return false; } };
export function activeRoles({ home, env = {} }) {
  const dir = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'bootstrap/roles');
  return Object.keys(ROLE_DISABLED).filter(role => existsSync(join(dir, role)) && !sharedRole(join(dir, role)));
}
const disabledBy = (name, roles) => roles.find(role => ROLE_DISABLED[role].includes(name));

const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescape = value => value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
  .replaceAll('&apos;', "'").replaceAll('&amp;', '&');

// 자동 재등록은 bootstrap이 만든 기존 Paseo LaunchAgent 형식만 대상으로 한다.
// 수동으로 바꾼 파일·링크·알 수 없는 명령은 건드리지 않고 대기로 남긴다.
function isSafePaseoPlist(path, xml) {
  try {
    if (!lstatSync(path).isFile()) return false;
  } catch { return false; }
  if (typeof xml !== 'string') return false;
  const label = xml.match(/<key>\s*Label\s*<\/key>\s*<string>([\s\S]*?)<\/string>/)?.[1];
  if (unescape(label ?? '') !== LABELS.paseo) return false;
  const argsMatch = xml.match(/<key>\s*ProgramArguments\s*<\/key>\s*<array>([\s\S]*?)<\/array>/);
  if (!argsMatch) return false;
  const args = [...argsMatch[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map(match => unescape(match[1]));
  return args.some(arg => /\/scripts\/paseo-daemon-ensure\.sh$/.test(arg) || /\/Contents\/Resources\/bin\/paseo$/.test(arg));
}

export function plist({ label, args, runAtLoad, keepAlive, processType, startInterval, log, env }) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${escape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...args.map(arg => `    <string>${escape(arg)}</string>`),
    '  </array>',
    `  <key>RunAtLoad</key><${runAtLoad}/>`,
  ];
  if (env) {
    lines.push('  <key>EnvironmentVariables</key>', '  <dict>');
    for (const [key, value] of Object.entries(env)) lines.push(`    <key>${escape(key)}</key><string>${escape(value)}</string>`);
    lines.push('  </dict>');
  }
  // 비정상 종료만 다시 띄운다. 사용자가 직접 종료하면 다음 로그인까지 그대로 둔다.
  if (keepAlive) lines.push('  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>');
  if (processType) lines.push(`  <key>ProcessType</key><string>${processType}</string>`);
  if (startInterval) lines.push(`  <key>StartInterval</key><integer>${startInterval}</integer>`);
  if (log) lines.push(`  <key>StandardOutPath</key><string>${escape(log)}</string>`, `  <key>StandardErrorPath</key><string>${escape(log)}</string>`);
  lines.push('</dict>', '</plist>', '');
  return lines.join('\n');
}

// 노트북은 필요할 때 시작하고(launchctl kickstart), 늘 켜두는 기기는 로그인할 때 시작한다.
// roles: 켠 역할. 역할이 끈 등록은 null이다.
export function definitions({ home, laptop, env = {}, root = REPO_ROOT, roles = [] }) {
  const dataHome = env.XDG_DATA_HOME || join(home, '.local/share');
  const profile = join(dataHome, 'bootstrap/agent-chrome');
  const stateHome = join(env.XDG_STATE_HOME || join(home, '.local/state'), 'bootstrap');
  const updateState = join(stateHome, 'update');
  const upgradeState = join(stateHome, 'paseo-upgrade');
  const stateEnv = env.XDG_STATE_HOME ? { XDG_STATE_HOME: env.XDG_STATE_HOME } : undefined;
  const paseoEnv = env.PASEO_HOME && env.PASEO_HOME !== join(home, '.paseo')
    ? { ...stateEnv, PASEO_HOME: env.PASEO_HOME } : stateEnv;
  const riskState = join(stateHome, 'risk-review');
  const defs = {
    // 여러 에이전트가 각자 창을 쓰므로, 가려진 창의 렌더링과 백그라운드 타이머를 멈추지 않게 한다 (측정: agents/browser.md).
    'agent-chrome': {
      label: LABELS['agent-chrome'],
      args: [CHROME_BETA, `--user-data-dir=${profile}`, `--remote-debugging-port=${AGENT_CHROME_PORT}`,
        '--no-first-run', '--no-default-browser-check',
        '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
      runAtLoad: !laptop, keepAlive: !laptop, processType: 'Interactive', dirs: [profile],
    },
    // 노트북의 Paseo 자동 시작은 선택 사항이라 만들지 않는다 (시스템 설정 > 일반 > 로그인 항목).
    // 로그인할 때와 주기마다 멈춘 데몬만 띄운다. lib.sh가 에이전트 CLI용 PATH를 추가한다.
    paseo: laptop ? null : {
      label: LABELS.paseo, args: ['/bin/bash', join(root, 'scripts/paseo-daemon-ensure.sh')],
      runAtLoad: true, keepAlive: false, startInterval: PASEO_CHECK_INTERVAL,
      env: paseoEnv,
    },
    // 앱 없이 데몬만 도는 기기는 앱의 자동 업데이트가 돌지 않아 따로 올린다 (scripts/paseo-upgrade.sh). 노트북은 앱이 올린다.
    // 데몬과 동시에 뜨지 않도록 로그인할 때는 실행하지 않는다.
    'paseo-upgrade': laptop ? null : {
      label: LABELS['paseo-upgrade'], args: ['/bin/bash', join(root, 'bootstrap.sh'), 'paseo-upgrade', '--auto'],
      runAtLoad: false, keepAlive: false, processType: 'Background', startInterval: PASEO_UPGRADE_INTERVAL,
      log: join(upgradeState, 'upgrade.log'), dirs: [upgradeState], env: paseoEnv,
    },
    // 모든 기기가 같다. 로그인할 때와 주기마다 저장소를 확인해 바뀐 부분만 적용한다 (scripts/update.sh).
    // 다른 일을 방해하지 않게 낮은 우선순위로 돈다. 출력은 update.log에 이어 쓴다.
    // 셸에서 XDG_STATE_HOME을 바꿔 쓰면 launchd에도 같은 값을 줘서 상태·잠금 위치를 맞춘다.
    update: {
      label: LABELS.update, args: ['/bin/bash', join(root, 'bootstrap.sh'), 'update', '--auto'],
      runAtLoad: true, keepAlive: false, processType: 'Background', startInterval: UPDATE_INTERVAL,
      log: join(updateState, 'update.log'), dirs: [updateState], env: stateEnv,
    },
    // gh·git·codex·pi·node를 찾을 PATH를 준다(scripts/lib.sh의 PATH와 같은 위치). Codex는 이 기기의 구독 로그인으로, Pi는 API 키로 돈다.
    'risk-review': existsSync(riskReviewConfig({ home, env })) ? {
      label: LABELS['risk-review'], args: ['/bin/sh', '-c', RISK_REVIEW_RUN, 'risk-review', join(dataHome, 'bootstrap/risk-review-src'), RISK_REVIEW_REPO],
      runAtLoad: true, keepAlive: false, processType: 'Background', startInterval: RISK_REVIEW_INTERVAL,
      log: join(riskState, 'risk-review.log'), dirs: [riskState],
      env: { ...env.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME } : {}, ...stateEnv,
        PATH: [join(home, '.local/share/fnm/aliases/default/bin'), join(home, '.local/bin'), join(home, 'Library/pnpm/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(':') },
    } : null,
  };
  for (const name of Object.keys(defs)) if (disabledBy(name, roles)) defs[name] = null;
  return defs;
}

// Browser Use가 읽는 .env (browser_harness/paths.py와 같은 위치). 기본 연결 대상을 에이전트 Chrome으로 둔다.
export function harnessEnvPath({ home, env = {} }) {
  if (env.BH_AGENT_WORKSPACE) return join(env.BH_AGENT_WORKSPACE, '.env');
  const root = env.BH_HOME || env.BROWSER_HARNESS_HOME || join(env.XDG_CONFIG_HOME || join(home, '.config'), 'browser-harness');
  return join(root, 'agent-workspace/.env');
}

function ensureHarnessEnv({ home, env, check, dryRun }) {
  const path = harnessEnvPath({ home, env });
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const line = text.split('\n').map(l => l.trim()).find(l => /^BU_CDP_URL\s*=/.test(l));
  if (line) {
    const value = line.split('=').slice(1).join('=').trim().replace(/^["']|["']$/g, '');
    if (value === AGENT_CHROME_URL) { console.log(`Browser Use 기본 연결: ${AGENT_CHROME_URL}`); return 0; }
    throw new Error(`${path}의 BU_CDP_URL이 다른 값입니다(${value}). 덮어쓰지 않았습니다.`);
  }
  if (check) { console.error(`Browser Use 기본 연결 설정 없음: ${path}`); return 1; }
  console.log(`${dryRun ? '[dry-run] ' : ''}Browser Use 기본 연결 추가: ${path}`);
  if (dryRun) return 0;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // 다른 값(API 키 등)이 있을 수 있으므로 한 줄만 덧붙인다.
  writeFileSync(path, `${text}${text && !text.endsWith('\n') ? '\n' : ''}BU_CDP_URL=${AGENT_CHROME_URL}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return 0;
}

const sleepSync = ms => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// Paseo CLI에는 bootstrap의 자동 갱신·잠금 환경을 넘기지 않는다. 데몬이 물려받으면 자동 갱신으로 착각한다.
function paseoEnv(env) {
  const clean = { ...env };
  for (const key of ['BOOTSTRAP_UNATTENDED', 'BOOTSTRAP_LOCKED', 'BOOTSTRAP_RESULTS', 'BOOTSTRAP_ROOT', 'DRY_RUN', 'ASSUME_YES',
    'PASEO_HOST', 'PASEO_DESKTOP_MANAGED', 'PASEO_AGENT_ID']) delete clean[key];
  return clean;
}

function runPaseo(paseoRun, paseoBinary, args, { env, timeout = 15_000 } = {}) {
  try {
    const result = paseoRun(paseoBinary, args, { encoding: 'utf8', timeout, env });
    return { ok: !result.error && result.status === 0, status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', error: result.error };
  } catch (error) {
    return { ok: false, status: null, stdout: '', stderr: error?.message || '', error };
  }
}

function waitFor(check, { attempts = 6, interval = 1_000, sleep = sleepSync } = {}) {
  for (let i = 0; i < attempts; i++) {
    if (check()) return true;
    if (i + 1 < attempts) sleep(interval);
  }
  return false;
}

// 자동 갱신에서 Paseo LaunchAgent 내용이 바뀌었을 때 안전하게 갱신할 수 있는지 읽기만 해서 판별한다.
// 이미 설치된 데스크톱 Paseo이고, 데몬이 유휴하며 터미널을 보존하는 정상 정지(--keep-terminals)를 지원해야 한다.
function inspectPaseoService({ env, paseoBinary, paseoRun, paseoHome }) {
  if (env.PASEO_AGENT_ID) return { safe: false, reason: 'Paseo 에이전트 안에서는 데몬을 멈출 수 없음' };
  const call = (args, timeout) => runPaseo(paseoRun, paseoBinary, args, { env: paseoEnv(env), timeout });
  const help = call(['daemon', 'stop', '--help'], 10_000);
  if (!help.ok || !/--keep-terminals\b/.test(`${help.stdout}\n${help.stderr}`)) {
    return { safe: false, reason: 'Paseo가 터미널 보존 정상 정지를 지원하지 않음' };
  }
  const statusResult = call(['daemon', 'status', '--home', paseoHome, '--json'], 10_000);
  if (!statusResult.ok) return { safe: false, reason: 'Paseo 데몬 상태를 확인하지 못함' };
  let status;
  try { status = JSON.parse(statusResult.stdout); } catch { return { safe: false, reason: 'Paseo 데몬 상태 JSON을 읽지 못함' }; }
  if (!status || !['running', 'stopped'].includes(status.localDaemon)) {
    return { safe: false, reason: `Paseo 데몬 상태가 안전하지 않음(${status?.localDaemon ?? '없음'})` };
  }
  if (status.desktopManaged !== false) return { safe: false, reason: 'Paseo Desktop 관리 여부를 확인하지 못함' };
  if (Array.isArray(status.terminalCleanupUnconfirmed) && status.terminalCleanupUnconfirmed.length) {
    return { safe: false, reason: '터미널 정리 미확인 항목이 남아 있음' };
  }
  const wasRunning = status.localDaemon === 'running';
  if (wasRunning) {
    const listResult = call(['ls', '-g', '-a', '--json', '--home', paseoHome], 20_000);
    if (!listResult.ok) return { safe: false, reason: 'Paseo 에이전트 목록을 읽지 못함' };
    let agents;
    try { agents = JSON.parse(listResult.stdout); } catch { return { safe: false, reason: 'Paseo 에이전트 목록 JSON을 읽지 못함' }; }
    if (!Array.isArray(agents)) return { safe: false, reason: 'Paseo 에이전트 목록 형식이 다름' };
    const running = agents.filter(agent => agent && agent.status === 'running').length;
    if (running) return { safe: false, busy: true, reason: `실행 중인 Paseo 에이전트 ${running}개` };
  }
  return { safe: true, wasRunning, call, paseoHome };
}

function paseoDaemonState(call, paseoHome) {
  const result = call(['daemon', 'status', '--home', paseoHome, '--json'], 10_000);
  if (!result.ok) return null;
  try { return JSON.parse(result.stdout)?.localDaemon ?? null; } catch { return null; }
}

// 재기동 뒤 실제로 데몬이 실행 중이고 CLI 연결(인증 포함)이 되는지 확인한다.
function paseoConnected(call, paseoHome) {
  const result = call(['daemon', 'status', '--home', paseoHome, '--json'], 10_000);
  if (!result.ok) return false;
  let status;
  try { status = JSON.parse(result.stdout); } catch { return false; }
  if (status?.localDaemon !== 'running' || status?.connectedDaemon !== 'reachable') return false;
  const list = call(['ls', '-g', '-a', '--json', '--home', paseoHome], 20_000);
  if (!list.ok) return false;
  try { return Array.isArray(JSON.parse(list.stdout)); } catch { return false; }
}

// 정상 정지·등록 갱신·재기동이 실패하면 이전 plist와 서비스, 데몬 상태를 되돌린다.
function restorePaseoService({ path, current, wasRunning, call, paseoHome, run, uid, label, registrationChanged }) {
  const domain = `gui/${uid}`;
  const target = `${domain}/${label}`;
  const loaded = () => run('/bin/launchctl', ['print', target], { encoding: 'utf8' }).status === 0;
  const stopDaemon = () => {
    const state = paseoDaemonState(call, paseoHome);
    if (state === 'running' || state === 'not_ready') call(['daemon', 'stop', '--keep-terminals', '--home', paseoHome], 30_000);
  };
  const startDaemon = () => call(['daemon', 'start', '--home', paseoHome, '--timeout', '60'], 70_000);
  try {
    // 새 설정으로 떠 있던 데몬은 정상 정지한다. 강제 종료하지 않는다.
    if (registrationChanged) stopDaemon();
    if (registrationChanged) {
      if (loaded()) {
        const out = run('/bin/launchctl', ['bootout', target], { encoding: 'utf8' });
        if (out.error || out.status !== 0) throw new Error(`launchctl bootout 실패: ${out.stderr || out.error?.message || ''}`);
      }
      writeFileSync(path, current);
      mkdirSync(dirname(path), { recursive: true });
      if (!loaded()) {
        const out = run('/bin/launchctl', ['bootstrap', domain, path], { encoding: 'utf8' });
        if (out.error || out.status !== 0) throw new Error(`launchctl bootstrap 실패: ${out.stderr || out.error?.message || ''}`);
      }
    }
    if (wasRunning && paseoDaemonState(call, paseoHome) !== 'running') {
      const started = startDaemon();
      if (!started.ok) throw new Error(`Paseo 데몬 시작 실패: ${started.stderr || started.error?.message || ''}`);
    } else if (!wasRunning) {
      stopDaemon();
    }
    return true;
  } catch (error) {
    console.error(`Paseo 자동 시작 복구 실패: ${error.message}`);
    return false;
  }
}

// 자동 갱신에서만 쓰는 Paseo 서비스 재등록: 유휴하고 세션 보존이 가능할 때 정상 정지→등록 갱신→재기동→연결 확인.
// 하나라도 판별하지 못하거나 실패하면 서비스를 중단하지 않거나 이전 상태로 복구하고 대기(2)를 유지한다.
function autoReloadPaseo(def, { home, env, dryRun, run, uid, current, want, paseoBinary, paseoRun, sleep }) {
  const path = join(home, 'Library/LaunchAgents', `${def.label}.plist`);
  const domain = `gui/${uid}`;
  const target = `${domain}/${def.label}`;
  const paseoHome = env.PASEO_HOME || join(home, '.paseo');
  let plan;
  try {
    plan = inspectPaseoService({ env, paseoBinary, paseoRun, paseoHome });
  } catch (error) {
    plan = { safe: false, reason: error.message };
  }
  if (!plan.safe) {
    console.error(`Paseo 자동 시작 내용이 바뀜: ${def.label}. 중단하지 않고 다음 주기에 다시 확인 (${plan.reason})`);
    return 2;
  }
  if (dryRun) {
    console.log(`[dry-run] Paseo 자동 시작 갱신: ${def.label}${plan.wasRunning ? ' (--keep-terminals 정상 정지 후 재기동)' : ''}`);
    return 2;
  }
  const { call } = plan;
  const loaded = () => run('/bin/launchctl', ['print', target], { encoding: 'utf8' }).status === 0;
  if (plan.wasRunning) {
    const stopped = call(['daemon', 'stop', '--keep-terminals', '--home', paseoHome], 30_000);
    if (!stopped.ok) {
      if (paseoDaemonState(call, paseoHome) !== 'running') {
        call(['daemon', 'start', '--home', paseoHome, '--timeout', '60'], 70_000);
      }
      console.error(`Paseo 자동 시작 내용이 바뀜: ${def.label}. 정상 정지 실패로 다음 주기에 다시 확인 (${stopped.stderr || stopped.error?.message || `exit ${stopped.status}`})`);
      return 2;
    }
    if (!waitFor(() => paseoDaemonState(call, paseoHome) === 'stopped', { sleep })) {
      if (paseoDaemonState(call, paseoHome) !== 'running') call(['daemon', 'start', '--home', paseoHome, '--timeout', '60'], 70_000);
      console.error(`Paseo 자동 시작 내용이 바뀜: ${def.label}. 정상 정지 확인 실패로 다음 주기에 다시 확인`);
      return 2;
    }
  }
  let registrationChanged = false;
  try {
    const out = run('/bin/launchctl', ['bootout', target], { encoding: 'utf8' });
    if (out.error || out.status !== 0 || loaded()) {
      throw new Error(`launchctl bootout 실패: ${out.stderr || out.error?.message || ''}`);
    }
    registrationChanged = true;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, want);
    const boot = run('/bin/launchctl', ['bootstrap', domain, path], { encoding: 'utf8' });
    if (boot.error || boot.status !== 0) throw new Error(`launchctl bootstrap 실패: ${boot.stderr || boot.error?.message || ''}`);
    if (paseoDaemonState(call, paseoHome) !== 'running') {
      const started = call(['daemon', 'start', '--home', paseoHome, '--timeout', '60'], 70_000);
      if (!started.ok) throw new Error(`Paseo 데몬 시작 실패: ${started.stderr || started.error?.message || ''}`);
    }
    const verified = waitFor(() => loaded() && existsSync(path) && readFileSync(path, 'utf8') === want && paseoConnected(call, paseoHome), { sleep });
    if (!verified) throw new Error('Paseo 데몬 재기동·연결 확인 실패');
  } catch (error) {
    console.error(`Paseo 자동 시작 내용이 바뀜: ${def.label}. 갱신 실패, 이전 서비스로 복구 후 다음 주기에 다시 확인 (${error.message})`);
    restorePaseoService({ path, current, wasRunning: plan.wasRunning, call, paseoHome, run, uid, label: def.label, registrationChanged });
    return 2;
  }
  console.log(`Paseo 자동 시작 등록 갱신됨: ${def.label}`);
  return 0;
}

// noRestart: 자동 갱신 중에는 실행 중인 등록을 내렸다 올리지 않는다. 에이전트 Chrome·Paseo 데몬·자동 갱신 자신이
// 작업 도중에 끝나기 때문이다. 내용이 바뀌었으면 수동 작업 대기(2)로 알린다. 등록이 없을 때는 그대로 올린다.
// autoReloadPaseo: Paseo 서비스 설정 변경만 안전이 확인되면 자동 갱신에서 정상 정지 후 재등록한다.
function ensureAgent(def, { home, env, check, dryRun, noRestart, run, uid, paseoBinary, paseoRun, sleep, autoReloadPaseo: allowPaseoReload }) {
  const path = join(home, 'Library/LaunchAgents', `${def.label}.plist`);
  const want = plist(def);
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const domain = `gui/${uid}`;
  const inspect = () => run('/bin/launchctl', ['print', `${domain}/${def.label}`], { encoding: 'utf8' });
  const loaded = () => inspect().status === 0;
  if (current === want && loaded()) { console.log(`자동 시작 등록됨: ${def.label}`); return 0; }
  if (check) {
    console.error(`자동 시작 ${current === null ? '없음' : current === want ? '미등록' : '내용 다름'}: ${def.label}`);
    return 1;
  }
  let replaceLoaded = false;
  if (current !== null && current !== want) {
    const job = inspect();
    replaceLoaded = job.status === 0;
    // 이전 일회성 작업의 CLI가 데몬을 띄우는 중일 수 있다.
    const paseoStarting = def.label === LABELS.paseo && /^\s*pid = \d+/m.test(job.stdout || '');
    if (replaceLoaded && (noRestart || paseoStarting)) {
      if (allowPaseoReload && noRestart && !paseoStarting && def.label === LABELS.paseo) {
        if (!isSafePaseoPlist(path, current)) {
          console.error(`Paseo 자동 시작 내용이 바뀜: ${def.label}. 기존 LaunchAgent가 bootstrap Paseo 등록 형식이 아니라 다음 주기에 다시 확인`);
          return 2;
        }
        return autoReloadPaseo(def, { home, env, dryRun, run, uid, current, want, paseoBinary, paseoRun, sleep });
      }
      console.error(`자동 시작 내용이 바뀜: ${def.label}. 재등록 대기 → 터미널에서 ./bootstrap.sh update`);
      return 2;
    }
  }
  console.log(`${dryRun ? '[dry-run] ' : ''}자동 시작 등록: ${path}`);
  if (dryRun) return 0;
  for (const dir of def.dirs || []) mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(path), { recursive: true });
  // 내용이 바뀐 경우에만 내렸다 올린다. 에이전트 Chrome이 실행 중이면 이때 다시 시작된다.
  // 내리지 못했으면 plist를 쓰기 전에 실패로 끝낸다. 새 파일만 남으면 다음 실행이 옛 등록을 "등록됨"으로 본다.
  if (replaceLoaded) {
    const result = run('/bin/launchctl', ['bootout', `${domain}/${def.label}`], { encoding: 'utf8' });
    if (result.error || result.status !== 0 || loaded()) {
      throw new Error(`launchctl bootout 실패: ${def.label} ${result.stderr || result.error?.message || ''}`);
    }
  }
  if (current !== want) writeFileSync(path, want);
  if (!loaded()) {
    const result = run('/bin/launchctl', ['bootstrap', domain, path], { encoding: 'utf8' });
    if (result.error || result.status !== 0) throw new Error(`launchctl bootstrap 실패: ${def.label} ${result.stderr || result.error?.message || ''}`);
  }
  return 0;
}

// 역할이 끈 등록을 내리고 plist를 지운다. 실행 중인 프로세스(에이전트 Chrome)는 끄지 않는다. 내리면 함께 끝나기 때문이다.
// 그때는 plist만 지워 다음 로그인부터 시작하지 않게 하고 수동 작업 대기(2)로 알린다. 끝난 뒤 다시 실행하면 내린다.
// check: 0 꺼짐, 1 남아 있음, 2 실행 중이라 등록만 남음.
function removeAgent(label, role, { home, check, dryRun, run, uid }) {
  const path = join(home, 'Library/LaunchAgents', `${label}.plist`);
  const target = `gui/${uid}/${label}`;
  const printed = run('/bin/launchctl', ['print', target], { encoding: 'utf8' });
  const loaded = printed.status === 0;
  const running = loaded && /^\s*pid = \d+/m.test(printed.stdout || '');
  const present = existsSync(path);
  if (!loaded && !present) { console.log(`${role}: 자동 시작 꺼짐 ${label}`); return 0; }
  if (running) {
    if (check && present) { console.error(`${role}: 자동 시작이 남아 있음 ${label}`); return 1; }
    console.error(`${role}: ${label} 실행 중이라 내리지 않음. ${present ? 'plist를 지워 ' : ''}다음 로그인부터 시작하지 않습니다` +
      ` (지금 끄려면: launchctl bootout ${target})`);
    if (!check && present && !dryRun) rmSync(path, { force: true });
    return 2;
  }
  if (check) { console.error(`${role}: 자동 시작이 남아 있음 ${label}`); return 1; }
  console.log(`${dryRun ? '[dry-run] ' : ''}${role}: 자동 시작 해제 ${label}`);
  if (dryRun) return 0;
  if (loaded) {
    const result = run('/bin/launchctl', ['bootout', target], { encoding: 'utf8' });
    if (result.error || result.status !== 0) throw new Error(`launchctl bootout 실패: ${label} ${result.stderr || result.error?.message || ''}`);
  }
  rmSync(path, { force: true });
  return 0;
}

// update --auto가 대기 중인 Paseo를 다음 주기에 다시 확인할 대상인지 읽기만 해서 판별한다.
// 미설치·역할로 끈 기기·다른 수동 사유(설정 파일 없음 등)는 재시도하지 않는다.
export function paseoReloadPending({ home = homedir(), env = process.env, laptop, run = spawnSync, uid = process.getuid(),
  paseoBinary = PASEO_CLI, roles: forcedRoles } = {}) {
  if (typeof laptop !== 'boolean') throw new Error('--laptop 또는 --desktop이 필요합니다');
  const roles = forcedRoles || activeRoles({ home, env });
  const defs = definitions({ home, laptop, env, roles });
  if (!defs.paseo || disabledBy('paseo', roles) || !existsSync(paseoBinary)) return false;
  const path = join(home, 'Library/LaunchAgents', `${defs.paseo.label}.plist`);
  if (!existsSync(path)) return false;
  const current = readFileSync(path, 'utf8');
  if (current === plist(defs.paseo) || !isSafePaseoPlist(path, current)) return false;
  return run('/bin/launchctl', ['print', `gui/${uid}/${defs.paseo.label}`], { encoding: 'utf8' }).status === 0;
}

// 결과: 0 완료, 1 실패, 2 수동 작업 대기(noRestart, 역할이 끈 등록이 실행 중). 실패가 대기보다 우선한다.
// roles: 켠 역할을 상태 파일 대신 정한다. role.sh의 dry-run이 상태 파일을 바꾸기 전에 바꾼 뒤의 결과를 미리 보여 줄 때 쓴다.
export function apply({ home = homedir(), env = process.env, laptop, only, check = false, dryRun = false, noRestart = false,
  autoReloadPaseo = false, run = spawnSync, paseoRun = spawnSync, sleep = sleepSync, uid = process.getuid(),
  chromeBinary = CHROME_BETA, paseoBinary = PASEO_CLI, roles: forcedRoles } = {}) {
  if (typeof laptop !== 'boolean') throw new Error('--laptop 또는 --desktop이 필요합니다');
  for (const role of forcedRoles || []) if (!(role in ROLE_DISABLED)) throw new Error(`알 수 없는 역할: ${role}`);
  const roles = forcedRoles || activeRoles({ home, env });
  const defs = definitions({ home, laptop, env, roles });
  let status = 0;
  let pending = false;
  for (const name of only ? [only] : Object.keys(defs)) {
    if (!(name in defs)) throw new Error(`알 수 없는 대상: ${name}`);
    const def = defs[name];
    // 역할이 끈 등록과 설정을 지운 위험 경로 리뷰는 내린다.
    const role = disabledBy(name, roles) || (name === 'risk-review' && !def ? '위험 경로 리뷰(설정 없음)' : null)
      || (def && (name === 'paseo' || name === 'paseo-upgrade') && !existsSync(paseoBinary) ? 'Paseo 없음(Orca 사용)' : null);
    if (role) {
      const result = removeAgent(LABELS[name], role, { home, check, dryRun, run, uid });
      if (result === 2) pending = true;
      else status = Math.max(status, result);
      continue;
    }
    if (!def) {
      console.log(name === 'paseo' ? 'Paseo 자동 시작: 노트북은 선택 사항 (시스템 설정 > 일반 > 로그인 항목)'
        : 'Paseo 업그레이드: 노트북은 앱이 스스로 업데이트');
      continue;
    }
    if (name === 'agent-chrome') {
      if (!existsSync(chromeBinary)) {
        console.error('Chrome Beta 없음. ./bootstrap.sh --only homebrew,browser');
        status = 1;
        continue;
      }
      status = Math.max(status, ensureHarnessEnv({ home, env, check, dryRun }));
    }
    const result = ensureAgent(def, { home, env, check, dryRun, noRestart, run, uid, paseoBinary, paseoRun, sleep,
      autoReloadPaseo: autoReloadPaseo && !env.PASEO_AGENT_ID });
    if (result === 2) pending = true;
    else status = Math.max(status, result);
  }
  return status || (pending ? 2 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    let only, roles;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--only' && args[i + 1]) only = args[++i];
      else if (args[i] === '--roles' && args[i + 1]) roles = args[++i] === 'none' ? [] : args[i].split(',');
      else if (!['--check', '--dry-run', '--no-restart', '--auto-reload-paseo', '--paseo-reload-pending', '--laptop', '--desktop'].includes(args[i])) throw new Error(`알 수 없는 인자: ${args[i]}`);
    }
    const laptop = args.includes('--laptop') ? true : args.includes('--desktop') ? false : undefined;
    if (args.includes('--paseo-reload-pending')) {
      process.exitCode = paseoReloadPending({ laptop, roles }) ? 0 : 1;
    } else {
      process.exitCode = apply({ laptop, only, roles, check: args.includes('--check'), noRestart: args.includes('--no-restart'),
        autoReloadPaseo: args.includes('--auto-reload-paseo'),
        dryRun: args.includes('--dry-run') || process.env.DRY_RUN === '1' });
    }
  } catch (error) { console.error(`자동 시작: ${error.message}`); process.exitCode = 1; }
}
