// 새 클라이언트를 Remote Orca Server 여러 대에 한 번에 연결한다 (agents/orca.md).
//   issue: 이미 모든 서버에 연결된 기기에서 실행. 이 기기의 서버와 저장된 원격 서버마다 새 연결 코드를 하나씩 만들어
//          Infisical bootstrap 프로젝트 /orca-invite의 ORCA_INVITE에 둔다. 원격 서버의 코드는 그 서버에 연 Orca 터미널에서 만든다.
//   join:  새 클라이언트에서 실행. ORCA_INVITE를 읽어 아직 없는 서버만 `orca environment add`로 저장하고, 다 되면 값을 지운다.
// 연결 코드는 한 번만 쓰이고 서버마다 쓰지 않은 코드는 하나만 유지된다(--rotate가 이전 것을 폐기). 코드는 출력·기록에 남기지 않는다.
// `orca environment add`가 코드를 명령 인자로만 받으므로 join 중 잠깐 같은 사용자의 프로세스 목록에 보인다.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ORCA_CLI, TAILSCALE_APP_CLI, parseTailscaleIpv4 } from './orca-serve.mjs';
import { INFISICAL as BASE } from './paseo-host-work.mjs';

export const INVITE = { ...BASE, path: '/orca-invite', key: 'ORCA_INVITE' };
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PAIR_URL = /orca:\/\/pair\?[A-Za-z0-9._~%=&+/-]+/g;

// "ws://100.x.y.z:6768" → "100.x.y.z"
export function endpointHost(endpoint) {
  try { return new URL(endpoint).hostname || null; } catch { return null; }
}

// 문자열에서 마지막 연결 링크를 고른다.
export function lastPairingUrl(text) {
  const found = String(text ?? '').match(PAIR_URL);
  return found ? found.at(-1) : null;
}

// `orca pair --json` 출력이 찍힌 터미널 내용에서 마지막 pairingUrl 값을 꺼낸다. 입력한 명령에는 이 필드가 없으므로 출력만 걸린다.
// 링크 문자 집합이 예상과 다르면(잘림) null을 돌려 틀린 코드를 저장하지 않는다.
export function pairingUrlFromOutput(text) {
  const values = [...String(text ?? '').matchAll(/"pairingUrl"\s*:\s*"([^"\s]+)"/g)].map(m => m[1]);
  const value = values.at(-1);
  return value && lastPairingUrl(value) === value ? value : null;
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
    if (typeof s?.name !== 'string' || !s.name.trim() || !endpointHost(s.endpoint) || !lastPairingUrl(s.code) || lastPairingUrl(s.code) !== s.code) {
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
const orcaBin = () => (sh('orca', ['--help']).error ? ORCA_CLI : 'orca');

function orcaJson(args) {
  const r = sh(orcaBin(), [...args, '--json']);
  let body = null;
  try { body = JSON.parse(r.stdout); } catch {}
  if (r.status !== 0 || !body?.ok) throw new Error(`orca ${args[0]} ${args[1] ?? ''} 실패: ${body?.error?.message ?? r.error?.code ?? r.status}`);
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
    writeFileSync(file, `${INVITE.key}='${value}'\n`, { mode: 0o600 });
    const set = () => infisical(['secrets', 'set', '--file', file, '--path', INVITE.path]);
    let r = set();
    if (r.status !== 0) {
      infisical(['secrets', 'folders', 'create', '--name', INVITE.path.slice(1), '--path', '/']);
      r = set();
    }
    if (r.status !== 0) throw new Error('Infisical 저장 실패');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function readInvite() {
  const r = infisical(['secrets', 'get', INVITE.key, '--path', INVITE.path, '--plain', '--expand=false', '--include-imports=false']);
  if (/backup/i.test(r.stderr ?? '')) throw new Error('Infisical 오프라인');
  return r.status === 0 ? r.stdout.trim() : '';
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
      term = orcaJson(['terminal', 'create', ...scope, '--worktree', `id:${w.id}`, '--title', 'orca-invite', '--command', command]).terminal;
      break;
    } catch (error) { lastError = error.message; }
  }
  if (!term) throw new Error(lastError);
  try {
    for (let i = 0; i < 30; i++) {
      sleep(1000);
      const read = orcaJson(['terminal', 'read', ...scope, '--terminal', term.handle]);
      const code = pairingUrlFromOutput(strings(read).join('\n'));
      if (code) return code;
    }
    throw new Error('코드를 30초 안에 받지 못함');
  } finally {
    sh(orcaBin(), ['terminal', 'close', ...scope, '--terminal', term.handle, '--tab', '--json']);
  }
}

function issue() {
  const servers = [];
  const failed = [];
  const ip = selfIp();
  const local = sh('/usr/sbin/scutil', ['--get', 'ComputerName']).stdout?.trim();
  if (ip) {
    try {
      const code = orcaJson(['pair', '--address', ip, '--rotate']).pairingUrl;
      if (lastPairingUrl(code) !== code) throw new Error('코드 형식 오류');
      servers.push({ name: local || 'local', endpoint: `ws://${ip}:6768`, code });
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
  const { invite, error } = parseInvite(text);
  if (error) {
    deleteInvite();
    throw new Error(`연결 코드 사용 안 함: ${error}`);
  }
  const plan = planJoin(invite.servers, savedEnvironments().map(e => e.endpoint), selfIp());
  const failed = [];
  for (const s of plan) {
    if (s.skip) { console.log(`${s.name}: 건너뜀 (${s.skip})`); continue; }
    const r = sh(orcaBin(), ['environment', 'add', '--name', s.name, '--pairing-code', s.code, '--json']);
    let body = null;
    try { body = JSON.parse(r.stdout); } catch {}
    if (r.status === 0 && body?.ok) console.log(`${s.name}: 연결됨`);
    else { failed.push(s.name); console.log(`${s.name}: 실패 (${body?.error?.message ?? r.error?.code ?? r.status})`); }
  }
  // 한 번 쓴 코드는 다시 못 쓰고, 실패한 서버는 issue를 다시 실행해야 하므로 결과와 관계없이 지운다.
  if (!deleteInvite()) console.log('Infisical의 ORCA_INVITE를 지우지 못함. 직접 지우세요');
  if (failed.length) { console.log(`실패한 서버는 연결된 기기에서 issue를 다시 실행한 뒤 join`); return 2; }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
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
