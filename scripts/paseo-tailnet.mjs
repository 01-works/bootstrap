// Paseo 기기 연결을 Tailscale로 맞춘다 (agents/paseo.md "Tailscale 연결").
// - 이 기기 데몬: Infisical /paseo-hosts의 PASEO_DAEMON_PASSWORD를 데몬 비밀번호로, Tailscale 주소에서도 접속을 받게, relay는 끈다.
// - tailnet에서 온라인인 다른 Mac의 데몬에 Tailscale 주소로 붙어 보고, 배치표(HOST_WORK)에 있는 기기만 host로 등록한다.
//   새로 등록하는 기기의 라벨은 배치표의 이름(없으면 그 Mac의 이름)이다. 이미 등록된 기기의 라벨은 paseo-host-work.mjs가 맞춘다.
//   이미 등록된 기기(예전 연결 링크)는 등록 ID·metadata를 유지하고 연결만 바꾼다. 배치표에 없는 기기는 등록하지 않는다.
//   배치표에서 이 기기의 work에 `공용`이 있으면 다른 기기를 등록하지 않는다(README 공용 기기 규칙).
// - 배치표에서 이 기기의 work에 ui가 있으면 Dock을 자동으로 숨기고, 없으면 늘 보이게 한다(메인 작업 기기 구분).
//   ~/.config/bootstrap/dock-autohide가 있는 기기(사람이 직접 앉아 다른 기기를 원격으로 다루는 기기)는 배치표와 관계없이 숨긴다.
// Tailscale이 꺼져 있거나 Infisical·Paseo 앱이 준비되지 않은 기기는 건너뛰고 0으로 끝난다(자동 갱신을 막지 않는다).
// 비밀번호·주소·serverId·기기 이름은 출력·기록·명령 인자에 남기지 않는다. 앱 런타임에는 stdin으로 넘긴다.
// paseo 단계와 자동 갱신(scripts/update.sh)이 매번 부른다. --auto는 바뀐 것과 바뀐 결과만 출력한다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseHosts, readSecret, runGroup } from './paseo-host-work.mjs';
import { appRuntime, runAppScript } from './paseo-skills.mjs';

const TIMEOUT_MS = 30_000;
const PASSWORD_KEY = 'PASEO_DAEMON_PASSWORD';
const clientScript = fileURLToPath(new URL('./paseo-tailnet-client.mjs', import.meta.url));
const tailscaleCli = process.env.TAILSCALE_APP_CLI || '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

// tailscale status --json → { selfIp, peers: [{ ip, name }] } 또는 { code }. 데몬은 Mac에만 있으므로 온라인인 macOS 기기만 본다.
export function parseTailscale(text) {
  let status;
  try { status = JSON.parse(text); } catch { return { code: 'Tailscale 상태를 읽지 못함' }; }
  if (status?.BackendState !== 'Running') return { code: `Tailscale ${status?.BackendState ?? '상태 없음'}` };
  const ipv4 = node => (node?.TailscaleIPs ?? []).find(ip => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
  const selfIp = ipv4(status.Self);
  const peers = Object.values(status.Peer ?? {})
    .filter(peer => peer.Online && peer.OS === 'macOS' && ipv4(peer))
    .map(peer => ({ ip: ipv4(peer), name: peer.HostName || peer.DNSName?.split('.')[0] || ipv4(peer) }));
  return { selfIp, peers };
}

export const isShared = work => (work ?? '').split(',').includes('공용');

// 배치표의 이 기기 work 값으로 Dock 자동 숨김을 맞춘다. 바꿨으면 설명을, 그대로면 null.
// local: 이 기기에 dock-autohide 파일이 있는지. 있으면 work와 관계없이 숨긴다.
export function dockAutohide(work, read = readDefault, write = writeDock, local = existsSync(dockAutohideFile())) {
  const ui = (work ?? '').split(',').includes('ui');
  const want = ui || local;
  const current = read() === '1';
  if (current === want) return null;
  write(want);
  return !want ? 'Dock 자동 숨김 끔 (ui 아님)' : ui ? 'Dock 자동 숨김 켬 (ui 기기)' : 'Dock 자동 숨김 켬 (dock-autohide 기기)';
}
export const dockAutohideFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'bootstrap/dock-autohide');
function readDefault() {
  const result = spawnSync('defaults', ['read', 'com.apple.dock', 'autohide'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}
function writeDock(on) {
  spawnSync('defaults', ['write', 'com.apple.dock', 'autohide', '-bool', on ? 'true' : 'false']);
  spawnSync('killall', ['Dock']);
}

async function sync(home, deadline) {
  const run = (command, args, options = {}) => runGroup(command, args, options, deadline);
  const ts = await run(tailscaleCli, ['status', '--json']);
  if (ts.error) return { result: `Tailscale 연결 건너뜀: Tailscale 앱 없음`, lines: [] };
  const network = parseTailscale(ts.stdout);
  if (network.code) return { result: `Tailscale 연결 건너뜀: ${network.code}`, lines: [] };

  const tableRead = await readSecret(run);
  if (tableRead.code) return { result: `Tailscale 연결 건너뜀: 배치표 조회 안 됨 (${tableRead.code})`, lines: [] };
  let table, labels;
  try {
    const entries = parseHosts(tableRead.text);
    table = new Map([...entries].map(([id, { work }]) => [id, work]));
    labels = Object.fromEntries([...entries].filter(([, { label }]) => label !== undefined).map(([id, { label }]) => [id, label]));
  } catch (error) {
    return { result: `Tailscale 연결 건너뜀: 배치표 형식 오류 (${error.message})`, lines: [] };
  }
  const lines = [];
  let selfId = null;
  try { selfId = readFileSync(join(home, 'server-id'), 'utf8').trim(); } catch {}
  if (selfId && process.env.BOOTSTRAP_TAILNET_DOCK !== '0') {
    const dock = dockAutohide(table.get(selfId));
    if (dock) lines.push(dock);
  }

  const passwordRead = await readSecret(run, PASSWORD_KEY);
  if (passwordRead.code) return { result: `Tailscale 연결 건너뜀: 데몬 비밀번호 조회 안 됨 (${passwordRead.code})`, lines };
  const password = passwordRead.text.trim();

  const runtime = appRuntime();
  if (!runtime) return { result: 'Tailscale 연결 건너뜀: Paseo 앱 런타임 없음', lines };
  const shared = isShared(table.get(selfId));
  const peers = shared ? [] : network.peers;
  const input = JSON.stringify({ password, table: Object.fromEntries(table), labels, selfIp: network.selfIp, peers });
  const result = runAppScript(runtime, clientScript, home, {}, input);
  let summary = null;
  try { summary = JSON.parse((result.stdout ?? '').trim().split('\n').at(-1)); } catch {}
  if (result.status !== 0 || !summary || summary.error) {
    return { result: `Tailscale 연결 실패: ${summary?.error ?? (result.error?.code || `종료 ${result.status ?? result.signal}`)}. 다음 갱신에서 다시 확인합니다`, lines };
  }
  lines.push(...summary.changed);
  const notes = shared ? ['공용 기기라 host 등록 안 함'] : [`배치표 기기 ${summary.reachable}개 연결됨`];
  if (summary.unlisted) notes.push(`배치표에 없는 기기 ${summary.unlisted}개는 등록 안 함`);
  if (summary.elsewhere) notes.push(`Tailscale로 닿지 않는 등록 ${summary.elsewhere}개`);
  if (summary.problems.length) return { result: `Tailscale 연결 남음: ${summary.problems.join(', ')} (${notes.join(', ')})`, lines };
  return { result: `Tailscale 연결 일치 (${notes.join(', ')})`, lines };
}

async function main() {
  const auto = process.argv.includes('--auto');
  const state = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'bootstrap/update/tailnet');
  const home = process.env.PASEO_HOME || join(homedir(), '.paseo');
  const { result, lines } = await sync(home, Date.now() + TIMEOUT_MS);
  let previous = null;
  try { previous = readFileSync(state, 'utf8').trim(); } catch {}
  for (const line of lines) console.log(line);
  if (!auto || result !== previous) console.log(result);
  if (result === previous) return;
  try {
    mkdirSync(dirname(state), { recursive: true });
    writeFileSync(state, `${result}\n`);
  } catch (error) {
    console.log(`Tailscale 연결 상태 기록 실패 (${error.code})`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
