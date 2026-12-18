// 사용자 LaunchAgent: 에이전트 전용 Chrome, (늘 켜두는 기기) Paseo 데몬·Paseo 업그레이드, (모든 기기) 저장소 자동 갱신,
// (설정 파일이 있는 기기) 위험 경로 PR 리뷰.
// plist에는 이 기기의 절대 경로가 들어가므로 저장소에 두지 않고 여기서 만든다.
// 기기 역할(scripts/role.sh)이 끈 등록은 만들지 않고, 있으면 내린다.
import { chmodSync, closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

// #263 이전 bootstrap이 만들던 Paseo LaunchAgent. 사용자 수정을 구분하기 위해 지금 home 기준 생성본과 바이트 단위로 비교한다.
function legacyPaseoPlist(home) {
  return plist({
    label: LABELS.paseo, args: [PASEO_CLI, 'daemon', 'start'], runAtLoad: true, keepAlive: false,
    env: { PATH: [join(home, '.local/share/fnm/aliases/default/bin'), join(home, '.local/bin'), join(home, '.opencode/bin'), join(home, 'Library/pnpm/bin'),
      '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':') },
  });
}

function paseoFileState(path) {
  try { return lstatSync(path).isFile() ? 'file' : 'blocked'; } catch (error) {
    return error?.code === 'ENOENT' ? 'missing' : 'blocked';
  }
}

function isLegacyPaseoPlist({ home, env, path, current }) {
  if (env.PASEO_HOME && env.PASEO_HOME !== join(home, '.paseo')) return false;
  if (paseoFileState(path) !== 'file') return false;
  return current === legacyPaseoPlist(home);
}

const samePath = (a, b) => {
  const canonical = value => { try { return realpathSync(value); } catch { return resolve(value); } };
  return canonical(a) === canonical(b);
};

const jobLoadedPathMatches = (job, path) => {
  if (!job || job.status !== 0) return false;
  const match = (job.stdout || '').match(/^\s*path = (.+?)\s*$/m);
  return !!match && samePath(match[1], path);
};

function writeExclusiveStaging(staging, content) {
  let fd;
  try {
    fd = openSync(staging, 'wx');
  } catch (error) {
    throw error;
  }
  try {
    writeFileSync(fd, content);
    closeSync(fd);
  } catch (error) {
    try { closeSync(fd); } catch {}
    rmSync(staging, { force: true });
    throw error;
  }
  return staging;
}

function paseoMigrationMarker({ home, env, path }) {
  return { file: join(env.XDG_STATE_HOME || join(home, '.local/state'), 'bootstrap', 'paseo-migration'), path };
}

function hasPaseoMigrationMarker({ home, env, path }) {
  const marker = paseoMigrationMarker({ home, env, path });
  try { return readFileSync(marker.file, 'utf8').trim() === marker.path; } catch { return false; }
}

function writePaseoMigrationMarker({ home, env, path }) {
  const marker = paseoMigrationMarker({ home, env, path });
  mkdirSync(dirname(marker.file), { recursive: true, mode: 0o700 });
  const fd = openSync(marker.file, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, `${marker.path}\n`);
  } finally {
    closeSync(fd);
  }
}

function clearPaseoMigrationMarker({ home, env, path }) {
  const marker = paseoMigrationMarker({ home, env, path });
  try {
    if (readFileSync(marker.file, 'utf8').trim() === marker.path) rmSync(marker.file, { force: true });
  } catch {}
}

// launchctl print 성공만으로 유휴라고 보지 않는다. 명시적으로 원본 경로의 not running 상태이고 PID가 없을 때만 유휴다.
function inspectPaseoJob(job, path) {
  const stdout = typeof job?.stdout === 'string' ? job.stdout : '';
  if (!job || job.status !== 0 || !stdout.trim()) return { loaded: false, idle: false, recognized: false };
  const pathMatch = stdout.match(/^\s*path = (.+?)\s*$/m);
  if (!pathMatch || !samePath(pathMatch[1], path)) return { loaded: false, idle: false, recognized: false };
  const stateMatch = stdout.match(/^\s*state = (.+?)\s*$/m);
  const hasPid = /^\s*pid = \d+\s*$/m.test(stdout);
  if (!stateMatch) return { loaded: true, idle: false, recognized: false };
  const state = stateMatch[1].trim();
  if (state === 'not running' && !hasPid) return { loaded: true, idle: true, recognized: true };
  if (state === 'running' && hasPid) return { loaded: true, idle: false, recognized: true };
  return { loaded: true, idle: false, recognized: false };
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
    // 여러 에이전트가 각자 창을 쓰므로, 가려진 창의 렌더링과 백그라운드 타이머를 멈추지 않게 한다 (측정: agents/browser-use.md).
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

// noRestart: 자동 갱신 중에는 실행 중인 등록을 내렸다 올리지 않는다. 에이전트 Chrome·Paseo 데몬·자동 갱신 자신이
// 작업 도중에 끝나기 때문이다. 내용이 바뀌었으면 수동 작업 대기(2)로 알린다. 등록이 없을 때는 그대로 올린다.
function ensureAgent(def, { home, env, check, dryRun, noRestart, autoMigratePaseo, paseoExistingOnly, run, uid }) {
  const path = join(home, 'Library/LaunchAgents', `${def.label}.plist`);
  const want = plist(def);
  const defaultPaseoHome = !env.PASEO_HOME || env.PASEO_HOME === join(home, '.paseo');
  if (def.label === LABELS.paseo && paseoFileState(path) === 'blocked') {
    if (check) { console.error(`자동 시작 링크·비정규 파일: ${def.label}`); return 1; }
    console.error(`자동 시작 내용이 바뀜: ${def.label}. 링크·비정규 파일이라 자동 갱신에서는 건드리지 않습니다 → 터미널에서 ./bootstrap.sh update`);
    return 2;
  }
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const domain = `gui/${uid}`;
  const inspect = () => run('/bin/launchctl', ['print', `${domain}/${def.label}`], { encoding: 'utf8' });
  const loaded = () => inspect().status === 0;
  const loadedFromPath = () => jobLoadedPathMatches(inspect(), path);
  const requirePaseoPlistAtPath = () => {
    if (def.label === LABELS.paseo && (paseoFileState(path) !== 'file' || readFileSync(path, 'utf8') !== want)) {
      throw new Error(`plist가 외부에서 변경됨: ${def.label}`);
    }
  };
  // 실패한 최초 등록 뒤 사용자가 plist를 지웠으면 자동으로 다시 만들지 않고 표시를 정리한다.
  if (def.label === LABELS.paseo && current === null && noRestart && !check && !dryRun &&
    hasPaseoMigrationMarker({ home, env, path })) {
    clearPaseoMigrationMarker({ home, env, path });
    console.error(`자동 시작 내용이 바뀜: ${def.label}. 복구 표시 뒤 plist가 삭제되어 자동 등록 보류 → 터미널에서 ./bootstrap.sh update`);
    return 2;
  }
  if (def.label === LABELS.paseo && current === want && hasPaseoMigrationMarker({ home, env, path })) {
    if (check) {
      console.error(`자동 시작 중단된 마이그레이션 복구 필요: ${def.label}`);
      return 1;
    }
    if (dryRun) {
      console.log(`[dry-run] 자동 시작 등록: ${path}`);
      return 0;
    }
    const markerReloadAllowed = !env.PASEO_AGENT_ID && defaultPaseoHome && (autoMigratePaseo || !noRestart);
    if (!markerReloadAllowed) {
      console.error(`자동 시작 내용이 바뀜: ${def.label}. 중단된 마이그레이션 재등록 조건이 아니어서 대기 → 터미널에서 ./bootstrap.sh update`);
      return 2;
    }
    const rawJob = inspect();
    const job = inspectPaseoJob(rawJob, path);
    let bootedOutMarker = false;
    if (rawJob.status === 0) {
      if (!job.loaded || !job.idle) {
        console.error(`자동 시작 내용이 바뀜: ${def.label}. 중단된 마이그레이션의 등록 작업이 실행 중이거나 다른 경로라 재등록 대기 → 터미널에서 ./bootstrap.sh update`);
        return 2;
      }
      requirePaseoPlistAtPath();
      const out = run('/bin/launchctl', ['bootout', `${domain}/${def.label}`], { encoding: 'utf8' });
      if (out.error || out.status !== 0 || loaded()) throw new Error(`launchctl bootout 실패: ${def.label} ${out.stderr || out.error?.message || ''}`);
      bootedOutMarker = true;
    } else if (rawJob.status !== 113) {
      console.error(`자동 시작 내용이 바뀜: ${def.label}. 중단된 마이그레이션의 등록 상태를 확인하지 못해 대기 → 터미널에서 ./bootstrap.sh update`);
      return 2;
    }
    let bootFailed = null;
    try {
      requirePaseoPlistAtPath();
      const boot = run('/bin/launchctl', ['bootstrap', domain, path], { encoding: 'utf8' });
      if (boot.error || boot.status !== 0 || !loadedFromPath() || paseoFileState(path) !== 'file' || readFileSync(path, 'utf8') !== want) {
        throw new Error(`launchctl bootstrap 확인 실패: ${def.label}`);
      }
    } catch (error) {
      bootFailed = error;
    }
    if (bootFailed) {
      let restored = false;
      if (bootedOutMarker) {
        try {
          if (paseoFileState(path) !== 'file' || readFileSync(path, 'utf8') !== want) {
            console.error(`자동 시작 이전 등록 복구 보류: ${def.label} plist가 외부에서 변경됨`);
          } else {
            const retry = run('/bin/launchctl', ['bootstrap', domain, path], { encoding: 'utf8' });
            restored = !retry.error && retry.status === 0 && loadedFromPath() &&
              paseoFileState(path) === 'file' && readFileSync(path, 'utf8') === want;
          }
        } catch (restoreError) {
          console.error(`자동 시작 복구 오류: ${def.label} ${restoreError.message}`);
        }
        console.error(`자동 시작 ${restored ? '이전 등록 복구됨' : '이전 등록 복구 실패'}: ${def.label}`);
      }
      if (restored) clearPaseoMigrationMarker({ home, env, path });
      throw bootFailed;
    }
    clearPaseoMigrationMarker({ home, env, path });
    console.log(`자동 시작 등록 갱신됨: ${def.label}`);
    return 0;
  }
  if (current === want && loadedFromPath()) {
    console.log(`자동 시작 등록됨: ${def.label}`);
    return 0;
  }
  if (check) {
    console.error(`자동 시작 ${current === null ? '없음' : current === want ? '미등록' : '내용 다름'}: ${def.label}`);
    return 1;
  }
  if (paseoExistingOnly && def.label === LABELS.paseo && current === null) {
    console.error(`자동 시작 내용이 바뀜: ${def.label}. 기존 등록 대상이 없어 등록 전용 재시도를 보류 → 터미널에서 ./bootstrap.sh update`);
    return 2;
  }
  if (current === want && loaded()) {
    console.error(`자동 시작 내용이 바뀜: ${def.label}. 같은 레이블의 다른 경로 등록이 있어 수동 대기 → 터미널에서 ./bootstrap.sh update`);
    return 2;
  }
  if (def.label === LABELS.paseo && current === want && (paseoExistingOnly || noRestart)) {
    console.error(`자동 시작 내용이 바뀜: ${def.label}. 미등록 상태라 자동 갱신에서는 다시 올리지 않습니다 → 터미널에서 ./bootstrap.sh update`);
    return 2;
  }
  let replaceLoaded = false;
  let keepLoadedMissingPlist = false;
  let legacy = false;
  let interrupted = false;
  if (current === null && loaded()) {
    if (noRestart || !loadedFromPath()) {
      console.error(`자동 시작 내용이 바뀜: ${def.label}. plist 없이 다른 경로이거나 자동 갱신이라 재등록 대기 → 터미널에서 ./bootstrap.sh update`);
      return 2;
    }
    // Paseo는 유휴 데몬 등록만 다시 맞춘다. 다른 실행 중인 작업은 plist만 다시 만들고 내리지 않는다.
    if (def.label === LABELS.paseo) replaceLoaded = true;
    else keepLoadedMissingPlist = true;
  }
  if (current !== null && current !== want) {
    const job = inspect();
    replaceLoaded = job.status === 0;
    // 이전 일회성 작업의 CLI가 데몬을 띄우는 중일 수 있다.
    const paseoStarting = def.label === LABELS.paseo && /^\s*pid = \d+/m.test(job.stdout || '');
    legacy = def.label === LABELS.paseo && current !== null && isLegacyPaseoPlist({ home, env, path, current });
    interrupted = def.label === LABELS.paseo && legacy && job.status === 113 && autoMigratePaseo &&
      !env.PASEO_AGENT_ID && hasPaseoMigrationMarker({ home, env, path });
    const autoLegacy = legacy && autoMigratePaseo && !env.PASEO_AGENT_ID;
    const paseoJob = def.label === LABELS.paseo ? inspectPaseoJob(job, path) : null;
    const canAutoReplace = autoMigratePaseo && !env.PASEO_AGENT_ID && paseoJob?.idle && legacy;
    if (replaceLoaded && (paseoStarting || (noRestart && !canAutoReplace))) {
      console.error(`자동 시작 내용이 바뀜: ${def.label}. 재등록 대기 → 터미널에서 ./bootstrap.sh update`);
      return 2;
    }
    // 등록이 내려진 Paseo 파일은 의도적 비활성일 수 있어 자동 갱신에서 다시 올리거나 덮어쓰지 않는다.
    if (def.label === LABELS.paseo && current !== null && noRestart && !replaceLoaded && !interrupted) {
      console.error(`자동 시작 내용이 바뀜: ${def.label}. 미등록 상태라 자동 갱신에서는 다시 올리지 않습니다 → 터미널에서 ./bootstrap.sh update`);
      return 2;
    }
  }
  console.log(`${dryRun ? '[dry-run] ' : ''}자동 시작 등록: ${path}`);
  if (dryRun) return 0;
  for (const dir of def.dirs || []) mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(path), { recursive: true });
  // 내용이 바뀐 경우에만 내렸다 올린다. 에이전트 Chrome이 실행 중이면 이때 다시 시작된다.
  // 내리지 못했으면 plist를 쓰기 전에 실패로 끝낸다. 새 파일만 남으면 다음 실행이 옛 등록을 "등록됨"으로 본다.
  const staged = (replaceLoaded || interrupted) && current !== null && current !== want && def.label === LABELS.paseo;
  let temp = null;
  if (staged) {
    try {
      temp = writeExclusiveStaging(`${path}.tmp.${process.pid}`, want);
    } catch (error) {
      throw new Error(`plist 쓰기 준비 실패: ${def.label} ${error.message}`);
    }
  }
  let bootoutAttempted = false;
  let bootoutAccepted = false;
  let bootedOut = false;
  let markerStarted = false;
  let wroteNewPlist = false;
  let diskExpected = current;
  try {
    if (replaceLoaded) {
      if (def.label === LABELS.paseo) {
        const job = inspectPaseoJob(inspect(), path);
        if (!job.loaded || !job.idle) {
          if (temp) { rmSync(temp, { force: true }); temp = null; }
          console.error(`자동 시작 내용이 바뀜: ${def.label}. 등록 작업이 실행 중이거나 다른 경로라 재등록 대기 → 터미널에서 ./bootstrap.sh update`);
          return 2;
        }
        if (staged && (paseoFileState(path) !== 'file' || readFileSync(path, 'utf8') !== current)) {
          if (temp) { rmSync(temp, { force: true }); temp = null; }
          console.error(`자동 시작 내용이 바뀜: ${def.label}. plist가 외부에서 변경되어 재등록 대기 → 터미널에서 ./bootstrap.sh update`);
          return 2;
        }
      }
      if (def.label === LABELS.paseo && autoMigratePaseo && !env.PASEO_AGENT_ID && legacy) {
        writePaseoMigrationMarker({ home, env, path });
        markerStarted = true;
      }
      bootoutAttempted = true;
      const result = run('/bin/launchctl', ['bootout', `${domain}/${def.label}`], { encoding: 'utf8' });
      if (result.error || result.status !== 0) {
        throw new Error(`launchctl bootout 실패: ${def.label} ${result.stderr || result.error?.message || ''}`);
      }
      bootoutAccepted = true;
      if (loaded()) throw new Error(`launchctl bootout 실패: ${def.label} 아직 내려지지 않음`);
      bootedOut = true;
    }
    if (current !== want) {
      if (interrupted && loaded()) throw new Error(`등록 작업이 다시 로드됨: ${def.label}`);
      if (interrupted) bootoutAttempted = true;
      if (temp) {
        if (staged && (paseoFileState(path) !== 'file' || readFileSync(path, 'utf8') !== current)) {
          throw new Error(`plist가 외부에서 변경됨: ${def.label}`);
        }
        if (staged && (paseoFileState(temp) !== 'file' || readFileSync(temp, 'utf8') !== want)) {
          throw new Error(`plist 준비 파일이 외부에서 변경됨: ${def.label}`);
        }
        renameSync(temp, path); temp = null; wroteNewPlist = true; diskExpected = want;
      } else if (current === null) {
        // 처음 없던 plist는 배타적으로 만든다. 그사이 다른 파일·링크가 생겼으면 덮어쓰지 않고 보류한다.
        let fd;
        try {
          fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o666);
        } catch (error) {
          if (error?.code === 'EEXIST') {
            console.error(`자동 시작 내용이 바뀜: ${def.label}. plist가 그사이 생겨 재등록 대기 → 터미널에서 ./bootstrap.sh update`);
            return 2;
          }
          throw new Error(`plist 쓰기 실패: ${def.label} ${error.message}`);
        }
        let writeError = null;
        try { writeFileSync(fd, want); } catch (error) { writeError = error; }
        let createdIdentity = null;
        try {
          const own = fstatSync(fd);
          const now = lstatSync(path);
          if (own.dev === now.dev && own.ino === now.ino) createdIdentity = { dev: own.dev, ino: own.ino };
        } catch {}
        closeSync(fd);
        if (writeError) {
          if (createdIdentity) rmSync(path, { force: true });
          throw new Error(`plist 쓰기 실패: ${def.label} ${writeError.message}`);
        }
        wroteNewPlist = true; diskExpected = want;
        // 무인 최초 설치가 bootstrap에서 일시 실패하면 기존 마이그레이션 복구 구조로 다음 주기에 재시도한다.
        if (def.label === LABELS.paseo && autoMigratePaseo && noRestart && !env.PASEO_AGENT_ID && defaultPaseoHome) {
          try {
            writePaseoMigrationMarker({ home, env, path });
            markerStarted = true;
          } catch (error) {
            let stillCreated = false;
            try {
              const now = lstatSync(path);
              stillCreated = !!createdIdentity && now.dev === createdIdentity.dev && now.ino === createdIdentity.ino &&
                readFileSync(path, 'utf8') === want;
            } catch {}
            if (stillCreated) rmSync(path, { force: true });
            throw new Error(`마이그레이션 표시 쓰기 실패: ${def.label} ${error.message}`);
          }
        }
      } else {
        writeFileSync(path, want); wroteNewPlist = true; diskExpected = want;
      }
    }
    let bootstrappedNew = false;
    if (!loaded()) {
      requirePaseoPlistAtPath();
      const result = run('/bin/launchctl', ['bootstrap', domain, path], { encoding: 'utf8' });
      if (result.error || result.status !== 0) throw new Error(`launchctl bootstrap 실패: ${def.label} ${result.stderr || result.error?.message || ''}`);
      bootstrappedNew = true;
    }
    if (wroteNewPlist && !bootstrappedNew && !keepLoadedMissingPlist) throw new Error(`launchctl bootstrap 확인 실패: ${def.label} 등록 작업이 이미 로드됨`);
    if (!loadedFromPath() || readFileSync(path, 'utf8') !== want) throw new Error(`launchctl bootstrap 확인 실패: ${def.label}`);
    if (temp) { rmSync(temp, { force: true }); temp = null; }
    if (def.label === LABELS.paseo) clearPaseoMigrationMarker({ home, env, path });
    return 0;
  } catch (error) {
    if (temp) rmSync(temp, { force: true });
    let restored = false;
    if (bootoutAttempted && (bootedOut || !loaded())) {
      const externalEdit = current !== null &&
        (paseoFileState(path) !== 'file' || readFileSync(path, 'utf8') !== diskExpected);
      if (current === null) {
        console.error(`자동 시작 복구 보류: ${def.label} 이전 plist 없음`);
      } else if (externalEdit) {
        console.error(`자동 시작 복구 보류: ${def.label} plist가 외부에서 변경됨`);
      } else {
        let wroteOld = false;
        let oldBootstrapped = false;
        let restoreTemp = null;
        const unchangedOnDisk = expected => paseoFileState(path) === 'file' && readFileSync(path, 'utf8') === expected;
        try {
          const rollbackJob = inspect();
          if (rollbackJob.status === 0) {
            if (/^\s*pid = \d+\s*$/m.test(rollbackJob.stdout || '')) throw new Error('등록 작업이 실행 중이거나 다른 경로임');
            if (def.label === LABELS.paseo) {
              const job = inspectPaseoJob(rollbackJob, path);
              if (!job.loaded || !job.idle) throw new Error('등록 작업이 실행 중이거나 다른 경로임');
            } else if (!jobLoadedPathMatches(rollbackJob, path)) {
              throw new Error('등록 작업이 실행 중이거나 다른 경로임');
            }
            const out = run('/bin/launchctl', ['bootout', `${domain}/${def.label}`], { encoding: 'utf8' });
            if (out.error || out.status !== 0 || loaded()) throw new Error(`launchctl bootout 실패: ${out.stderr || out.error?.message || ''}`);
          }
          if (current !== null && !unchangedOnDisk(diskExpected)) {
            throw new Error('plist가 외부에서 변경됨');
          }
          if (current !== null && unchangedOnDisk(current)) {
            wroteOld = true;
            diskExpected = current;
          } else {
            restoreTemp = writeExclusiveStaging(`${path}.restore.${process.pid}`, current);
            if (current !== null && !unchangedOnDisk(diskExpected)) {
              throw new Error('plist가 외부에서 변경됨');
            }
            renameSync(restoreTemp, path);
            restoreTemp = null;
            wroteOld = true;
            diskExpected = current;
          }
          const out = run('/bin/launchctl', ['bootstrap', domain, path], { encoding: 'utf8' });
          oldBootstrapped = !out.error && out.status === 0;
          restored = oldBootstrapped && loadedFromPath() && readFileSync(path, 'utf8') === current;
        } catch (restoreError) {
          if (restoreTemp) rmSync(restoreTemp, { force: true });
          console.error(`자동 시작 복구 오류: ${def.label} ${restoreError.message}`);
        }
        if (!restored && wroteOld && !oldBootstrapped && def.label === LABELS.paseo && staged && legacy &&
          autoMigratePaseo && !env.PASEO_AGENT_ID) {
          if (loadedFromPath()) {
            console.error(`자동 시작 복구 실패 후 새 plist 유지 보류: ${def.label} 이전 등록이 로드됨`);
          } else {
            let resetTemp = null;
            try {
              if (!unchangedOnDisk(current)) {
                console.error(`자동 시작 복구 실패 후 새 plist 유지 보류: ${def.label} plist가 외부에서 변경됨`);
              } else {
                resetTemp = writeExclusiveStaging(`${path}.reset.${process.pid}`, want);
                if (!unchangedOnDisk(current)) {
                  rmSync(resetTemp, { force: true });
                  resetTemp = null;
                  console.error(`자동 시작 복구 실패 후 새 plist 유지 보류: ${def.label} plist가 외부에서 변경됨`);
                } else {
                  renameSync(resetTemp, path);
                  resetTemp = null;
                }
              }
            } catch (resetError) {
              if (resetTemp) rmSync(resetTemp, { force: true });
              console.error(`자동 시작 복구 실패 후 새 plist 유지 오류: ${def.label} ${resetError.message}`);
            }
          }
        }
      }
      console.error(`자동 시작 ${restored ? '이전 등록 복구됨' : '이전 등록 복구 실패'}: ${def.label}`);
    }
    if (def.label === LABELS.paseo && (markerStarted || (interrupted && restored))) {
      let keepMarker = false;
      try {
        if (paseoFileState(path) === 'file') {
          const text = readFileSync(path, 'utf8');
          if (!loaded()) keepMarker = (current !== null && text === current) || text === want;
          else if (bootedOut && !restored && text === want) keepMarker = true;
          else if (bootoutAccepted && !restored && current !== null && text === current) keepMarker = true;
        }
      } catch {}
      if (!keepMarker) clearPaseoMigrationMarker({ home, env, path });
    }
    throw error;
  }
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

// 자동 갱신 대기 중인 Paseo가 #263 이전 bootstrap 생성본의 안전한 등록 변경인지 읽기만 해서 판별한다.
// 사용자 수정본·링크·미등록·별도 PASEO_HOME·미설치·역할 비활성은 재확인 대상이 아니다.
export function paseoReloadPending({ home = homedir(), env = process.env, laptop, run = spawnSync, uid = process.getuid(),
  paseoBinary = PASEO_CLI, roles: forcedRoles } = {}) {
  if (typeof laptop !== 'boolean') throw new Error('--laptop 또는 --desktop이 필요합니다');
  const roles = forcedRoles || activeRoles({ home, env });
  const defs = definitions({ home, laptop, env, roles });
  if (!defs.paseo || disabledBy('paseo', roles) || !existsSync(paseoBinary)) return false;
  const path = join(home, 'Library/LaunchAgents', `${defs.paseo.label}.plist`);
  if (paseoFileState(path) !== 'file') return false;
  const current = readFileSync(path, 'utf8');
  const want = plist(defs.paseo);
  if (current !== want && !isLegacyPaseoPlist({ home, env, path, current })) return false;
  const job = run('/bin/launchctl', ['print', `gui/${uid}/${defs.paseo.label}`], { encoding: 'utf8' });
  // 이미 원하는 등록으로 바뀐 경우 실제 로드 경로까지 확인해야 대기가 해소될 수 있다.
  if (current === want) return jobLoadedPathMatches(job, path) || hasPaseoMigrationMarker({ home, env, path });
  // legacy 교체 재확인 대상인지만 본다. 실제 교체는 ensureAgent가 경로·명시적 not running·PID 없음까지 확인한다.
  if (job.status === 0) return true;
  return hasPaseoMigrationMarker({ home, env, path });
}

// 결과: 0 완료, 1 실패, 2 수동 작업 대기(noRestart, 역할이 끈 등록이 실행 중). 실패가 대기보다 우선한다.
// roles: 켠 역할을 상태 파일 대신 정한다. role.sh의 dry-run이 상태 파일을 바꾸기 전에 바꾼 뒤의 결과를 미리 보여 줄 때 쓴다.
export function apply({ home = homedir(), env = process.env, laptop, only, check = false, dryRun = false, noRestart = false,
  autoMigratePaseo = false, paseoExistingOnly = false, run = spawnSync, uid = process.getuid(), chromeBinary = CHROME_BETA,
  paseoBinary = PASEO_CLI, roles: forcedRoles } = {}) {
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
      // 등록 전용 재시도는 기존 등록만 갱신한다. 역할 변경·CLI 부재가 겹쳐도 해제·삭제하지 않고 대기한다.
      if (paseoExistingOnly && name === 'paseo') {
        const path = join(home, 'Library/LaunchAgents', `${LABELS[name]}.plist`);
        const present = existsSync(path);
        const loaded = run('/bin/launchctl', ['print', `gui/${uid}/${LABELS[name]}`], { encoding: 'utf8' }).status === 0;
        if (!present && !loaded) continue;
        if (check) { console.error(`${role}: 자동 시작이 남아 있음 ${LABELS[name]}`); status = Math.max(status, 1); continue; }
        console.error(`자동 시작 내용이 바뀜: ${LABELS[name]}. ${role}이지만 등록 전용 재시도라 기존 등록 해제를 보류 → 터미널에서 ./bootstrap.sh update`);
        pending = true;
        continue;
      }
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
    const result = ensureAgent(def, { home, env, check, dryRun, noRestart, autoMigratePaseo, paseoExistingOnly, run, uid });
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
      else if (!['--check', '--dry-run', '--no-restart', '--auto-migrate-paseo', '--paseo-existing-only', '--paseo-reload-pending', '--laptop', '--desktop'].includes(args[i])) throw new Error(`알 수 없는 인자: ${args[i]}`);
    }
    const laptop = args.includes('--laptop') ? true : args.includes('--desktop') ? false : undefined;
    if (args.includes('--paseo-reload-pending')) {
      process.exitCode = paseoReloadPending({ laptop, roles }) ? 0 : 1;
    } else {
      process.exitCode = apply({ laptop, only, roles, check: args.includes('--check'), noRestart: args.includes('--no-restart'),
        autoMigratePaseo: args.includes('--auto-migrate-paseo'), paseoExistingOnly: args.includes('--paseo-existing-only'),
        dryRun: args.includes('--dry-run') || process.env.DRY_RUN === '1' });
    }
  } catch (error) { console.error(`자동 시작: ${error.message}`); process.exitCode = 1; }
}
