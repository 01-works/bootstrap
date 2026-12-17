// 새 클라이언트를 Remote Orca Server 여러 대에 한 번에 연결한다 (agents/orca.md).
//   issue: 이미 모든 서버에 연결된 기기에서 실행. 이 기기의 서버와 저장된 원격 서버마다 새 연결 코드를 하나씩 만들어
//          Infisical bootstrap 프로젝트 /orca-invite의 ORCA_INVITE에 둔다. 원격 서버의 코드는 그 서버에 연 Orca 터미널에서 만든다.
//   join:  새 클라이언트에서 실행. ORCA_INVITE를 읽어 아직 없는 서버만 `orca environment add`로 저장하고, 다 되면 값을 지운다.
// 연결 코드는 한 번만 쓰이고 서버마다 쓰지 않은 코드는 하나만 유지된다(--rotate가 이전 것을 폐기). 코드는 출력·기록에 남기지 않는다.
// `orca environment add`가 코드를 명령 인자로만 받으므로 join 중 잠깐 같은 사용자의 프로세스 목록에 보인다.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ORCA_CLI, TAILSCALE_APP_CLI, parseTailscaleIpv4 } from './orca-serve.mjs';
import { INFISICAL as BASE } from './paseo-host-work.mjs';

export const INVITE = { ...BASE, path: '/orca-invite', key: 'ORCA_INVITE' };
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PAIR_URL = /orca:\/\/pair\?[A-Za-z0-9._~%=&+/-]+/g;

// "ws://100.x.y.z:6768" → "100.x.y.z". Tailscale IPv4 주소만 받는다(원격 터미널 명령에 그대로 들어간다).
export function endpointHost(endpoint) {
  const m = /^wss?:\/\/(\d{1,3}(?:\.\d{1,3}){3}):\d+\/?$/.exec(String(endpoint ?? ''));
  return m ? m[1] : null;
}

// 연결 링크의 code는 base64url JSON이고 서버 주소(endpoint)를 담는다. 링크가 가리키는 서버를 확인할 때 쓴다.
export function codeEndpoint(url) {
  try { return JSON.parse(Buffer.from(new URL(url).searchParams.get('code'), 'base64url').toString('utf8')).endpoint ?? null; }
  catch { return null; }
}

// 링크 전체가 예상한 문자로만 되어 있고(잘리지 않음) 주어진 서버를 가리키는지.
export const validCode = (code, endpoint) => typeof code === 'string' && lastPairingUrl(code) === code
  && !!endpointHost(endpoint) && codeEndpoint(code) === endpoint;

// 문자열에서 마지막 연결 링크를 고른다.
export function lastPairingUrl(text) {
  const found = String(text ?? '').match(PAIR_URL);
  return found ? found.at(-1) : null;
}

// `orca pair --json` 출력이 찍힌 터미널 내용에서 그 서버를 가리키는 마지막 pairingUrl 값을 꺼낸다.
// 입력한 명령에는 이 필드가 없으므로 출력만 걸리고, 잘렸거나 다른 서버를 가리키면 null이다.
export function pairingUrlFromOutput(text, endpoint) {
  const values = [...String(text ?? '').matchAll(/"pairingUrl"\s*:\s*"([^"\s]+)"/g)].map(m => m[1]);
  const value = values.at(-1);
  return value && validCode(value, endpoint) ? value : null;
}

const strings = value => typeof value === 'string' ? [value]
  : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];

// ORCA_INVITE 값 검사. { invite } 또는 { error }.
export function parseInvite(text, now = Date.now()) {
  let invite;
  try { invite = JSON.parse(text); } catch { return { error: '형식 오류' }; }
  if (!invite || typeof invite !== 'object' || !Array.isArray(invite.servers) || !invite.servers.length) return { error: '서버 목록 없음' };
  const created = Date.parse(invite.createdAt);
  if (!Number.isFinite(created)) return { error: '만든 시각 없음' };
  if (now - created > MAX_AGE_MS) return { error: '만든 지 하루가 넘음. issue를 다시 실행하세요' };
  for (const s of invite.servers) {
    if (typeof s?.name !== 'string' || !s.name.trim() || !validCode(s.code, s.endpoint)) {
      return { error: '서버 항목 형식 오류' };
    }
  }
  return { invite };
}

// join 계획: 이미 저장된 서버(같은 주소)와 이 기기 자신은 건너뛴다.
export function planJoin(servers, saved, selfHost) {
  const have = new Set(saved.map(endpointHost).filter(Boolean));
  return servers.map(s => {
    const host = endpointHost(s.endpoint);
    if (host === selfHost) return { ...s, skip: '이 기기' };
    if (have.has(host)) return { ...s, skip: '이미 연결됨' };
    return s;
  });
}

const sh = (command, args, options = {}) => spawnSync(command, args, { encoding: 'utf8', timeout: 60_000, ...options });
let orcaPath = null;
const orcaBin = () => (orcaPath ??= sh('orca', ['--help']).error ? ORCA_CLI : 'orca');

// 오류 문구에 입력값이 섞일 수 있어 오류 종류만 남긴다. 다만 터미널 생성 실패처럼 원인이 경로뿐인 문구는 그대로 둔다.
function orcaJson(args, { message = false } = {}) {
  const r = sh(orcaBin(), [...args, '--json']);
  let body = null;
  try { body = JSON.parse(r.stdout); } catch {}
  if (r.status !== 0 || !body?.ok) {
    const why = (message && body?.error?.message) || body?.error?.code || r.error?.code || `종료 ${r.status}`;
    throw new Error(`orca ${args[0]} ${args[1] ?? ''} 실패: ${why}`);
  }
  return body.result;
}

function selfIp() {
  const r = sh(TAILSCALE_APP_CLI, ['status', '--json'], { timeout: 10_000 });
  return r.status === 0 ? parseTailscaleIpv4(r.stdout).ip ?? null : null;
}

function savedEnvironments() {
  const result = orcaJson(['environment', 'list']);
  const list = result.environments ?? result;
  return (Array.isArray(list) ? list : []).map(e => ({
    name: e.name, id: e.id, endpoint: e.endpoints?.[0]?.endpoint ?? null,
  }));
}

// Infisical: 로그인 프로필로만 쓴다(paseo-host-work.mjs readSecret과 같은 방식).
function infisical(args) {
  const env = { ...process.env };
  delete env.INFISICAL_TOKEN;
  const profile = sh('infisical', ['profile', 'current', '--plain', '--silent'], { cwd: '/', env });
  if (profile.error || profile.status !== 0 || !profile.stdout.trim()) throw new Error('infisical 미로그인');
  return sh('infisical', [...args, '--profile', profile.stdout.trim(), '--domain', INVITE.domain,
    '--projectId', INVITE.projectId, '--env', INVITE.env, '--silent'], { cwd: '/', env });
}

function writeInvite(value) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-invite-'));
  const file = join(dir, 'invite.env');
  try {
    // 기기 이름에 따옴표가 있어도 .env 형식이 깨지지 않게 base64로 저장한다.
    writeFileSync(file, `${INVITE.key}=${Buffer.from(value).toString('base64')}\n`, { mode: 0o600 });
    if (infisical(['secrets', 'set', '--file', file, '--path', INVITE.path]).status !== 0) {
      throw new Error(`Infisical 저장 실패 (${INVITE.path} 폴더가 있는지 확인)`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function readInvite() {
  const r = infisical(['secrets', 'get', INVITE.key, '--path', INVITE.path, '--plain', '--expand=false', '--include-imports=false']);
  if (/backup/i.test(r.stderr ?? '')) throw new Error('Infisical 오프라인');
  return r.status === 0 && r.stdout.trim() ? Buffer.from(r.stdout.trim(), 'base64').toString('utf8') : '';
}

const deleteInvite = () => infisical(['secrets', 'delete', INVITE.key, '--path', INVITE.path, '--type', 'shared']).status === 0;

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// 원격 서버에 Orca 터미널을 열어 그 서버에서 코드를 만들고, 읽은 뒤 탭을 닫는다.
function remoteCode(env) {
  const host = endpointHost(env.endpoint);
  if (!host) throw new Error('주소 없음');
  const scope = ['--environment', env.id];
  const worktrees = (orcaJson(['worktree', 'list', ...scope]).worktrees ?? []).filter(w => !w.isArchived);
  const command = `orca pair --address ${host} --rotate --json`;
  // 폴더가 지워진 workspace 기록이 남아 있을 수 있어 열리는 곳을 차례로 찾는다.
  let term = null;
  let lastError = '터미널을 열 workspace 없음';
  for (const w of worktrees) {
    try {
      term = orcaJson(['terminal', 'create', ...scope, '--worktree', `id:${w.id}`, '--title', 'orca-invite', '--command', command], { message: true }).terminal;
      break;
    } catch (error) { lastError = error.message; }
  }
  if (!term) throw new Error(lastError);
  try {
    for (let i = 0; i < 30; i++) {
      sleep(1000);
      const read = orcaJson(['terminal', 'read', ...scope, '--terminal', term.handle]);
      const code = pairingUrlFromOutput(strings(read).join('\n'), env.endpoint);
      if (code) return code;
    }
    throw new Error('코드를 30초 안에 받지 못함');
  } finally {
    // 탭에 쓰지 않은 링크가 남으므로 닫지 못하면 알린다.
    if (sh(orcaBin(), ['terminal', 'close', ...scope, '--terminal', term.handle, '--tab', '--json']).status !== 0) {
      console.log(`${env.name}: 'orca-invite' 터미널 탭을 닫지 못함. 그 서버의 Orca에서 닫으세요`);
    }
  }
}

function issue() {
  const servers = [];
  const failed = [];
  const ip = selfIp();
  const local = sh('/usr/sbin/scutil', ['--get', 'ComputerName']).stdout?.trim();
  if (ip) {
    try {
      const endpoint = `ws://${ip}:6768`;
      const code = orcaJson(['pair', '--address', ip, '--rotate']).pairingUrl;
      if (!validCode(code, endpoint)) throw new Error('코드 형식 오류');
      servers.push({ name: local || 'local', endpoint, code });
    } catch (error) { failed.push(`${local} (${error.message})`); }
  }
  for (const env of savedEnvironments()) {
    try { servers.push({ name: env.name, endpoint: env.endpoint, code: remoteCode(env) }); }
    catch (error) { failed.push(`${env.name} (${error.message})`); }
  }
  if (!servers.length) throw new Error(`만든 코드 없음. ${failed.join(', ')}`);
  writeInvite(JSON.stringify({ createdAt: new Date().toISOString(), servers }));
  console.log(`연결 코드 ${servers.length}개 저장: ${servers.map(s => s.name).join(', ')}`);
  if (failed.length) console.log(`실패: ${failed.join(', ')}`);
  console.log('새 클라이언트에서: node scripts/orca-invite.mjs join');
  return failed.length ? 2 : 0;
}

function join_() {
  const text = readInvite();
  if (!text) throw new Error('받을 연결 코드 없음. 연결된 기기에서 issue를 먼저 실행하세요');
  // 한 번 쓴 코드는 다시 못 쓰고, 실패한 서버는 issue부터 다시 하므로 어떤 경우에도 값을 지운다.
  let status = 0;
  try {
    const { invite, error } = parseInvite(text);
    if (error) throw new Error(`연결 코드 사용 안 함: ${error}`);
    const plan = planJoin(invite.servers, savedEnvironments().map(e => e.endpoint), selfIp());
    const failed = [];
    for (const s of plan) {
      if (s.skip) { console.log(`${s.name}: 건너뜀 (${s.skip})`); continue; }
      try { orcaJson(['environment', 'add', '--name', s.name, '--pairing-code', s.code]); console.log(`${s.name}: 연결됨`); }
      catch (e) { failed.push(s.name); console.log(`${s.name}: ${e.message}`); }
    }
    if (failed.length) { console.log('실패한 서버는 연결된 기기에서 issue를 다시 실행한 뒤 join'); status = 2; }
  } finally {
    if (!deleteInvite()) {
      console.log(`Infisical ${INVITE.path}의 ${INVITE.key}를 지우지 못함. 직접 지우세요`);
      status = 1;
    }
  }
  return status;
}

// /tmp처럼 링크를 거친 경로로 실행해도 알아보게 실제 경로로 비교한다.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const action = process.argv[2];
  try {
    if (action === 'issue') process.exitCode = issue();
    else if (action === 'join') process.exitCode = join_();
    else { console.log('사용: node scripts/orca-invite.mjs issue|join (agents/orca.md)'); process.exitCode = 64; }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
