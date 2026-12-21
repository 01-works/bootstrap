// HOST_WORK의 개인 Mac만 대상이다. Infisical 개인 값은 등록에만 쓰고,
// 기기 키는 각 Mac에서 만든다. 서버에는 증명과 기기 키의 해시만 보낸다.
// 초기 설정에서만 직접 실행한다. 이전 갱신 작업의 --auto 호출은 무시한다.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_ID, parseHosts, personalHosts } from './host-table.mjs';
import { readSecret, runGroup } from './infisical.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const TIMEOUT_MS = 20_000;
const origin = 'https://sites.01.software';
// 이 Mac이 01 Sites 서버이면 여기에 운영자 계정과 기기 roster가 있다. roster는 24시간 안에 갱신하지 않으면 자동 인증이 멈춘다.
const SERVER_DATA = 'Library/Application Support/01-sites/hosted/data';
function save(path, value) {
  const tmp = path + '.' + randomBytes(8).toString('hex');
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
}

// 자동으로 만든 키만 참. 없거나 읽을 수 없는 파일은 사람이 만든 것일 수 있어 지우지 않는다.
function enrolledByBootstrap(path) {
  try { return JSON.parse(readFileSync(path, 'utf8'))?.bootstrap === true; } catch { return false; }
}

export async function syncSites(home, self, table, secret, request = fetch) {
  const dir = join(home, '.01-sites');
  const file = join(dir, 'cli.json'), pending = file + '.pending';
  const server = join(home, SERVER_DATA);
  const owner = join(server, '.env.cli-owner');
  if (!table.has(self)) {
    for (const path of [file, pending]) if (enrolledByBootstrap(path)) rmSync(path);
    if (existsSync(owner)) rmSync(join(server, '.env.cli-roster.json'), { force: true });
    return;
  }
  const enroll = !existsSync(file) && !existsSync(join(dir, 'agent.json'));
  if (!enroll && !existsSync(owner)) return;
  const seed = await secret();
  if (!/^[a-f0-9]{64}$/.test(seed)) return;
  const proof = id => createHmac('sha256', seed).update('sites-cli-v1:' + id).digest('hex');
  if (existsSync(owner)) {
    const account = readFileSync(owner, 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(account)) throw Error('account');
    const devices = {};
    for (const [id, { label }] of table) {
      devices[digest(proof(id))] = label || 'Mac ' + digest(id).slice(0, 6);
    }
    save(join(server, '.env.cli-roster.json'), { account, devices, expires: Date.now() + 86400000 });
  }
  if (!enroll) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // 응답을 못 받은 경우 같은 키로 재시도한다. 연결 전에는 기존 CLI 인증을 가리지 않는다.
  if (!existsSync(pending))
    writeFileSync(pending, JSON.stringify({ origin, token: randomBytes(32).toString('hex'), bootstrap: true }), { mode: 0o600, flag: 'wx' });
  const key = JSON.parse(readFileSync(pending, 'utf8'));
  if (key.bootstrap !== true || key.origin !== origin || !/^[a-f0-9]{64}$/.test(key.token)) throw Error('key');
  const res = await request(origin + '/api/device/connect', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'cli', proof: proof(self), hash: digest(key.token) }),
  });
  if (res.ok && (await res.json()).connected === true) {
    renameSync(pending, file);
    return 'Sites CLI 연결됨';
  }
  return res.status === 409 ? 'Sites CLI 등록이 이미 사용되었거나 해제됨' : 'Sites CLI 등록 대기';
}

// 기기 ID 파일: 없으면 undefined, 일반 파일이면 내용(빈 값 포함), 그 밖(디렉터리·링크 등)은 null. 링크는 따라가지 않는다.
function readId(path) {
  try {
    return lstatSync(path).isFile() ? readFileSync(path, 'utf8').trim() : null;
  } catch (error) {
    return error?.code === 'ENOENT' ? undefined : null;
  }
}
const hostIdFile = home => join(home, '.config/bootstrap/host-id');

// 배치표에서 이 기기를 찾는 ID (README "01 Sites"): { id } | { id: null, reason? }.
// 사람이 만든 host-id를 쓰고 고치지 않는다. 초기 등록과 Slack 설정이 같은 파일을 보도록 XDG_CONFIG_HOME과 관계없이 ~/.config에 둔다.
// 비거나 일반 파일이 아닌 host-id는 고치지 않고 건너뛴다.
export function hostId(home) {
  const host = readId(hostIdFile(home));
  if (host === null) return { id: null, reason: 'host-id가 일반 파일이 아님' };
  if (host === undefined) return { id: null };
  return SERVER_ID.test(host) ? { id: host } : { id: null, reason: 'host-id 형식 오류' };
}

async function sync(home) {
  const { id: self, reason } = hostId(home);
  if (!self) return { skipped: `기기 ID 없음${reason ? `: ${reason}` : ''} (README "01 Sites")` };
  const deadline = Date.now() + TIMEOUT_MS;
  const run = (command, args, options = {}) => runGroup(command, args, options, deadline);
  const { text, code } = await readSecret(run);
  if (code) return { skipped: `배치표 조회 안 됨 (${code})` };
  let table;
  try { table = parseHosts(text); } catch (error) { return { skipped: `배치표 형식 오류 (${error.message})` }; }
  if (!table.size) return { skipped: '배치표가 비어 있음' };
  const message = await syncSites(home, self, personalHosts(table), async () => {
    const key = 'SITES_CLI_ENROLLMENT';
    // 공유값은 비활성 표식만 허용한다. 개인 override가 없는 프로필은 등록하지 않는다.
    const [shared, personal] = await Promise.all([readSecret(run, key), readSecret(run, key, true)]);
    if (shared.text?.trim() === 'disabled') return personal.text?.trim();
  });
  return { message };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--auto')) process.exit(0);
  try {
    const home = homedir();
    const { message, skipped } = await sync(home);
    if (message) console.log(message);
    // 서버 Mac은 건너뛰면 roster가 갱신되지 않아 24시간 뒤 모든 기기의 자동 인증이 멈춘다. 초기 설정에서 알린다.
    const serverMac = existsSync(join(home, SERVER_DATA, '.env.cli-owner'));
    if (skipped && serverMac) console.log(`Sites CLI 연결 건너뜀: ${skipped}. 이 Mac은 Sites 서버라 24시간 유효한 배치표가 만료되면 기기 자동 인증이 멈춥니다`);
    else if (skipped) console.log(`Sites CLI 연결 건너뜀: ${skipped}`);
  } catch { console.log('Sites CLI 연결 확인 실패. 초기 설정을 확인하세요'); }
}
