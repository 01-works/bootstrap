// 늘 켜두는 기기(데스크톱)의 Remote Orca Server 서비스(com.stablyai.orca.serve)를 Tailscale IPv4로 자동 등록하고
// 사용 통계 전송(ORCA_TELEMETRY_DISABLED=1)을 끈다 (agents/orca.md).
// 노트북은 클라이언트로 쓰므로 등록하지 않는다. 이미 같은 Tailscale 주소와 텔레메트리 차단으로 등록돼 있으면
// 실행 중인 세션을 끊지 않고 다음 로드에 쓸 ProcessType만 맞춘다. IP 주소는 출력·기록에 남기지 않는다.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ORCA_SERVICE_LABEL = 'com.stablyai.orca.serve';
export const ORCA_TELEMETRY_KEY = 'ORCA_TELEMETRY_DISABLED';
export const ORCA_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca';
export const TAILSCALE_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
export const INSTALL_TIMEOUT_MS = 30_000;

export const plistPath = ({ home = homedir() } = {}) =>
  join(home, 'Library/LaunchAgents', `${ORCA_SERVICE_LABEL}.plist`);

const unescapeXml = text => text
  .replaceAll('&lt;', '<')
  .replaceAll('&gt;', '>')
  .replaceAll('&quot;', '"')
  .replaceAll('&apos;', "'")
  .replaceAll('&amp;', '&');

// tailscale status --json → { ip } 또는 { code }.
export function parseTailscaleIpv4(text) {
  let status;
  try { status = JSON.parse(text); } catch { return { code: 'Tailscale 상태를 읽지 못함' }; }
  if (status?.BackendState !== 'Running') return { code: `Tailscale ${status?.BackendState ?? '상태 없음'}` };
  const ip = (status.Self?.TailscaleIPs ?? []).find(value => /^\d+\.\d+\.\d+\.\d+$/.test(value));
  if (!ip) return { code: 'Tailscale IPv4 주소 없음' };
  return { ip };
}

function flagValue(args, flag) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return null;
}

// macOS XML LaunchAgent plist에서 ProgramArguments의 --bind/--pairing-address와
// EnvironmentVariables.ORCA_TELEMETRY_DISABLED를 읽는다.
export function parseServicePlist(xml) {
  if (typeof xml !== 'string' || !xml.includes('<plist')) return null;
  const argsMatch = xml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/);
  const args = argsMatch
    ? [...argsMatch[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map(m => unescapeXml(m[1]))
    : [];
  const envMatch = xml.match(/<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/);
  const env = {};
  if (envMatch) {
    for (const m of envMatch[1].matchAll(/<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/g)) {
      env[unescapeXml(m[1])] = unescapeXml(m[2]);
    }
  }
  return {
    args,
    env,
    bind: flagValue(args, '--bind'),
    pairingAddress: flagValue(args, '--pairing-address'),
    telemetryDisabled: env[ORCA_TELEMETRY_KEY] === '1',
  };
}

// XML LaunchAgent plist의 EnvironmentVariables에 ORCA_TELEMETRY_DISABLED=1을 넣거나 갱신한다.
export function withTelemetryDisabled(xml) {
  const envRe = /(<key>EnvironmentVariables<\/key>\s*<dict>)([\s\S]*?)(<\/dict>)/;
  const envMatch = xml.match(envRe);
  if (envMatch) {
    const keyRe = new RegExp(`(<key>${ORCA_TELEMETRY_KEY}</key>\\s*<string>)([\\s\\S]*?)(</string>)`);
    const body = keyRe.test(envMatch[2])
      ? envMatch[2].replace(keyRe, '$11$3')
      : `${envMatch[2]}${envMatch[2].endsWith('\n') ? '' : '\n'}    <key>${ORCA_TELEMETRY_KEY}</key>\n    <string>1</string>\n  `;
    return xml.replace(envRe, `$1${body}$3`);
  }
  const endIndex = xml.lastIndexOf('</dict>');
  if (endIndex === -1) throw new Error('유효하지 않은 plist 형식');
  const block = `  <key>EnvironmentVariables</key>\n  <dict>\n    <key>${ORCA_TELEMETRY_KEY}</key>\n    <string>1</string>\n  </dict>\n`;
  return `${xml.slice(0, endIndex)}${block}${xml.slice(endIndex)}`;
}

function withInteractiveProcessType(xml) {
  // EnvironmentVariables 등 하위 사전의 동명 키는 그대로 둔다.
  let depth = 0;
  const tokens = /<dict>|<\/dict>|<key>ProcessType<\/key>\s*(<\w+\s*\/>|<(\w+)>[^<]*<\/\2>)/g;
  for (const match of xml.matchAll(tokens)) {
    if (match[0] === '<dict>') depth++;
    else if (match[0] === '</dict>') depth--;
    else if (depth === 1) {
      const end = match.index + match[0].length;
      return xml.slice(0, end - match[1].length) + '<string>Interactive</string>' + xml.slice(end);
    }
  }
  const end = xml.lastIndexOf('</dict>');
  if (end === -1) throw new Error('유효하지 않은 plist 형식');
  return xml.slice(0, end) + '  <key>ProcessType</key>\n  <string>Interactive</string>\n' + xml.slice(end);
}

function readPlistXml(file, run) {
  if (!existsSync(file)) return null;
  const raw = readFileSync(file);
  if (raw.subarray(0, 6).toString('ascii') === 'bplist') {
    const converted = run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', file], { encoding: 'utf8' });
    if (converted.error || converted.status !== 0) return null;
    return converted.stdout;
  }
  return raw.toString('utf8');
}

function writeAtomic(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  try {
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function inspectLaunchctl(run, uid) {
  const domain = `gui/${uid}`;
  const res = run('/bin/launchctl', ['print', `${domain}/${ORCA_SERVICE_LABEL}`], { encoding: 'utf8' });
  const stdout = res.stdout || '';
  const loaded = !res.error && res.status === 0;
  const running = loaded && /^\s*pid = \d+/m.test(stdout);
  const argsBlock = loaded ? stdout.match(/(?:^|\n)[ \t]+arguments = \{([\s\S]*?)\n[ \t]+\}/) : null;
  const liveArgs = argsBlock
    ? argsBlock[1].split('\n').map(line => line.trim()).filter(Boolean)
    : null;
  const envBlock = loaded ? stdout.match(/(?:^|\n)[ \t]+environment = \{([\s\S]*?)\n[ \t]+\}/) : null;
  const liveTelemetryDisabled = envBlock
    ? new RegExp(`^\\s*${ORCA_TELEMETRY_KEY}\\s*=>\\s*1\\s*$`, 'm').test(envBlock[1])
    : null;
  return {
    loaded,
    running,
    liveBind: liveArgs ? flagValue(liveArgs, '--bind') : null,
    livePairingAddress: liveArgs ? flagValue(liveArgs, '--pairing-address') : null,
    hasLiveArgs: liveArgs !== null,
    liveTelemetryDisabled,
  };
}

const sleepSync = ms => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

function reloadService(file, run, uid, wait = sleepSync) {
  const domain = `gui/${uid}`;
  const target = `${domain}/${ORCA_SERVICE_LABEL}`;
  if (inspectLaunchctl(run, uid).loaded) {
    const out = run('/bin/launchctl', ['bootout', target], { encoding: 'utf8' });
    if (out.error || out.status !== 0) {
      throw new Error(`launchctl bootout 실패: ${ORCA_SERVICE_LABEL}`);
    }
    // launchctl bootout은 비동기 정리 중 잠시 loaded로 보일 수 있어 짧게 기다린 뒤 bootstrap한다.
    let unloaded = !inspectLaunchctl(run, uid).loaded;
    for (let i = 0; i < 20 && !unloaded; i++) {
      wait(100);
      unloaded = !inspectLaunchctl(run, uid).loaded;
    }
    if (!unloaded) {
      throw new Error(`launchctl bootout 해제 대기 초과: ${ORCA_SERVICE_LABEL}`);
    }
  }
  const boot = run('/bin/launchctl', ['bootstrap', domain, file], { encoding: 'utf8' });
  if (boot.error || boot.status !== 0) {
    throw new Error(`launchctl bootstrap 실패: ${ORCA_SERVICE_LABEL}`);
  }
}

// 결과: 0 완료, 1 실패, 2 수동 작업 대기(Tailscale 미연결, 실행 중 --no-restart 보류, 첫 실행 시간 초과).
export function apply({
  home = homedir(),
  env = process.env,
  laptop,
  check = false,
  dryRun = false,
  noRestart = false,
  run = spawnSync,
  uid = process.getuid(),
  orcaCommand = 'orca',
  tailscaleCli = env.TAILSCALE_APP_CLI || TAILSCALE_APP_CLI,
  installTimeoutMs = INSTALL_TIMEOUT_MS,
  wait = sleepSync,
} = {}) {
  if (typeof laptop !== 'boolean') throw new Error('--laptop 또는 --desktop이 필요합니다');
  if (laptop) {
    console.log('Remote Orca Server: 노트북은 클라이언트로 사용 (서버 서비스 등록 안 함)');
    return 0;
  }

  const ts = run(tailscaleCli, ['status', '--json'], { encoding: 'utf8', timeout: 10_000 });
  if (ts.error?.code === 'ENOENT') {
    console.error('Remote Orca Server 대기: Tailscale 앱이 필요합니다 → 설치·로그인 후 ./bootstrap.sh --only orca');
    return 2;
  }
  if (ts.error || ts.status !== 0) {
    console.error('Remote Orca Server 대기: Tailscale 앱을 열고 로그인한 뒤 ./bootstrap.sh --only orca');
    return 2;
  }
  const network = parseTailscaleIpv4(ts.stdout);
  if (network.code) {
    console.error(`Remote Orca Server 대기: ${network.code} → Tailscale 로그인·연결 후 ./bootstrap.sh --only orca`);
    return 2;
  }

  const file = plistPath({ home });
  const xml = readPlistXml(file, run);
  const parsed = xml ? parseServicePlist(xml) : null;
  const { loaded, running, hasLiveArgs, liveBind, livePairingAddress, liveTelemetryDisabled } = inspectLaunchctl(run, uid);
  const bindOk = parsed?.bind === network.ip && parsed?.pairingAddress === network.ip;
  const telemetryOk = parsed?.telemetryDisabled === true;
  const liveBindOk = !hasLiveArgs || (liveBind === network.ip && livePairingAddress === network.ip);
  const liveTelemetryOk = liveTelemetryDisabled !== false;

  if (parsed && bindOk && telemetryOk && loaded && running && liveBindOk && liveTelemetryOk) {
    if (!check && !dryRun) {
      const nextXml = withInteractiveProcessType(xml);
      if (nextXml !== xml) writeAtomic(file, nextXml);
    }
    console.log(`Remote Orca Server 등록됨: ${ORCA_SERVICE_LABEL} (텔레메트리 끔)`);
    return 0;
  }

  if (check) {
    if (!parsed) console.error(`Remote Orca Server 미등록: ${ORCA_SERVICE_LABEL}`);
    else if (!bindOk) console.error(`Remote Orca Server Tailscale 주소 불일치: ${ORCA_SERVICE_LABEL}`);
    else if (!telemetryOk) console.error(`Remote Orca Server 텔레메트리 차단 설정 누락: ${ORCA_SERVICE_LABEL}`);
    else if (!loaded) console.error(`Remote Orca Server 미로드: ${ORCA_SERVICE_LABEL}`);
    else if (!running) console.error(`Remote Orca Server 중단됨: ${ORCA_SERVICE_LABEL}`);
    else if (!liveBindOk) console.error(`Remote Orca Server 실행 중 바인딩 주소 불일치: ${ORCA_SERVICE_LABEL}`);
    else console.error(`Remote Orca Server 텔레메트리 차단이 실행 중 서비스에 미반영: ${ORCA_SERVICE_LABEL}`);
    return 1;
  }

  const needsInstall = !parsed || !bindOk;
  const needsTelemetry = needsInstall || !telemetryOk;
  const needsReload = needsInstall || needsTelemetry || !loaded || !running || !liveBindOk || !liveTelemetryOk;

  if (loaded && running && noRestart && (needsInstall || needsTelemetry || !liveBindOk || !liveTelemetryOk)) {
    console.error(`Remote Orca Server 설정이 바뀜: ${ORCA_SERVICE_LABEL}. 재등록 대기 → 터미널에서 ./bootstrap.sh --only orca`);
    return 2;
  }

  if (dryRun) {
    const actions = [];
    if (needsInstall) actions.push('Tailscale 주소로 서비스 등록');
    if (needsTelemetry) actions.push('텔레메트리 차단 설정');
    if (needsReload) actions.push('LaunchAgent 로드');
    console.log(`[dry-run] Remote Orca Server (${ORCA_SERVICE_LABEL}): ${actions.join(', ')}`);
    return 0;
  }

  let currentXml = xml;
  if (needsInstall) {
    const installed = run(
      orcaCommand,
      ['serve', 'service', 'install', '--bind', network.ip, '--pairing-address', network.ip],
      { encoding: 'utf8', timeout: installTimeoutMs },
    );
    if (installed.error?.code === 'ETIMEDOUT') {
      console.error('Remote Orca Server 등록 시간 초과: 원격 터미널에서 Orca를 처음 실행하면 macOS 보안 정책으로 멈출 수 있습니다. 기기 화면에 한 번 들어간 뒤 ./bootstrap.sh --only orca');
      return 2;
    }
    if (installed.error?.code === 'ENOENT') {
      console.error('orca 없음. ./bootstrap.sh --only homebrew');
      return 1;
    }
    if (installed.error || installed.status !== 0) {
      console.error(`Remote Orca Server 서비스 등록 실패 (orca serve service install, 종료 ${installed.status ?? installed.signal ?? installed.error?.code})`);
      return 1;
    }
    currentXml = readPlistXml(file, run);
    if (!currentXml) {
      console.error(`Remote Orca Server plist를 찾지 못했습니다: ${file}`);
      return 1;
    }
  }

  const nextXml = withInteractiveProcessType(needsTelemetry ? withTelemetryDisabled(currentXml) : currentXml);
  if (nextXml !== currentXml) writeAtomic(file, nextXml);
  if (needsTelemetry && nextXml === currentXml) {
    const after = inspectLaunchctl(run, uid);
    const afterBindOk = !after.hasLiveArgs
      || (after.liveBind === network.ip && after.livePairingAddress === network.ip);
    if (!after.loaded || !after.running || !afterBindOk || after.liveTelemetryDisabled === false) {
      reloadService(file, run, uid, wait);
    }
  } else if (needsReload) {
    reloadService(file, run, uid, wait);
  }

  console.log(`Remote Orca Server 등록됨: ${ORCA_SERVICE_LABEL} (텔레메트리 끔)`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    for (const arg of args) {
      if (!['--check', '--dry-run', '--no-restart', '--laptop', '--desktop'].includes(arg)) {
        throw new Error(`알 수 없는 인자: ${arg}`);
      }
    }
    const laptop = args.includes('--laptop') ? true : args.includes('--desktop') ? false : undefined;
    process.exitCode = apply({
      laptop,
      check: args.includes('--check'),
      noRestart: args.includes('--no-restart'),
      dryRun: args.includes('--dry-run') || process.env.DRY_RUN === '1',
    });
  } catch (error) {
    console.error(`Orca 서버: ${error.message}`);
    process.exitCode = 1;
  }
}
