// HOST_WORK의 개인 Mac만 대상이다. Infisical 개인 값은 등록에만 쓰고,
// 기기 키는 각 Mac에서 만든다. 서버에는 증명과 기기 키의 해시만 보낸다.
// 자동 갱신(scripts/update.sh)이 매번 부른다. --auto는 건너뛴 이유를 출력하지 않는다.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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

// 배치표에서 이 기기를 찾는 ID (README "01 Sites"): { id, reason } | { legacy } | { conflict: true }.
// 사람이 만든 host-id를 쓰고 고치지 않는다. 자동 갱신(launchd)과 터미널이 같은 파일을 보도록 XDG_CONFIG_HOME과 관계없이 ~/.config에 둔다.
// host-id가 없고 예전 Paseo serverId(~/.paseo/server-id)만 있으면 legacy로 돌려준다. 배치표에 있는지 확인한 뒤에만 옮긴다(sync).
// 두 파일의 값이 다르면 어느 쪽이 배치표의 ID인지 알 수 없으므로 고르지 않는다. 비거나 일반 파일이 아닌 host-id는 고치지 않고 건너뛴다.
export function hostId(home) {
  const host = readId(hostIdFile(home)), server = readId(join(home, '.paseo/server-id'));
  if (host === null) return { id: null, reason: 'host-id가 일반 파일이 아님' };
  if (host !== undefined) {
    if (server && host && server !== host) return { conflict: true };
    return SERVER_ID.test(host) ? { id: host } : { id: null, reason: 'host-id 형식 오류' };
  }
  return SERVER_ID.test(server ?? '') ? { legacy: server } : { id: null };
}

async function sync(home) {
  let { id: self, legacy, conflict, reason } = hostId(home);
  if (conflict) return { message: 'Sites CLI 연결 보류: ~/.paseo/server-id와 ~/.config/bootstrap/host-id가 다릅니다. 배치표에 있는 ID로 맞추세요 (README "01 Sites")' };
  if (!self && !legacy) return { skipped: `기기 ID 없음${reason ? `: ${reason}` : ''} (README "01 Sites")` };
  const deadline = Date.now() + TIMEOUT_MS;
  const run = (command, args, options = {}) => runGroup(command, args, options, deadline);
  const { text, code } = await readSecret(run);
  if (code) return { skipped: `배치표 조회 안 됨 (${code})` };
  let table;
  try { table = parseHosts(text); } catch (error) { return { skipped: `배치표 형식 오류 (${error.message})` }; }
  if (!table.size) return { skipped: '배치표가 비어 있음' };
  // 예전 Paseo serverId는 배치표에 있을 때만 host-id로 옮긴다. 없으면 이 기기인지 알 수 없어 연결·해제 모두 하지 않는다.
  if (legacy) {
    if (!table.has(legacy)) return { skipped: '기기 ID 없음: ~/.paseo/server-id가 배치표에 없음 (README "01 Sites")' };
    mkdirSync(dirname(hostIdFile(home)), { recursive: true });
    // 그사이 생긴 파일·링크는 덮어쓰지 않는다(O_EXCL은 링크도 따라가지 않는다). 다음 갱신이 그 파일로 다시 판단한다.
    try { writeFileSync(hostIdFile(home), legacy + '\n', { flag: 'wx' }); } catch (error) {
      if (error?.code === 'EEXIST') return { skipped: 'host-id가 그사이 생김. 다음 갱신에서 다시 확인합니다' };
      throw error;
    }
    self = legacy;
  }
  const message = await syncSites(home, self, personalHosts(table), async () => {
    const key = 'SITES_CLI_ENROLLMENT';
    // 공유값은 비활성 표식만 허용한다. 개인 override가 없는 프로필은 등록하지 않는다.
    const [shared, personal] = await Promise.all([readSecret(run, key), readSecret(run, key, true)]);
    if (shared.text?.trim() === 'disabled') return personal.text?.trim();
  });
  return { message };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const home = homedir();
    const { message, skipped } = await sync(home);
    if (message) console.log(message);
    // 서버 Mac은 건너뛰면 roster가 갱신되지 않아 24시간 뒤 모든 기기의 자동 인증이 멈춘다. 자동 갱신에서도 알린다.
    const serverMac = existsSync(join(home, SERVER_DATA, '.env.cli-owner'));
    if (skipped && serverMac) console.log(`Sites CLI 연결 건너뜀: ${skipped}. 이 Mac은 Sites 서버라 24시간 안에 고치지 않으면 기기 자동 인증이 멈춥니다`);
    else if (skipped && !process.argv.includes('--auto')) console.log(`Sites CLI 연결 건너뜀: ${skipped}`);
  } catch { console.log('Sites CLI 연결 확인 실패. 다음 갱신에서 재시도합니다'); }
}
