// HOST_WORK의 개인 Mac만 대상이다. Infisical 개인 값은 등록에만 쓰고,
// 기기 키는 각 Mac에서 만든다. 서버에는 증명과 기기 키의 해시만 보낸다.
// 자동 갱신(scripts/update.sh)이 매번 부른다. --auto는 건너뛴 이유를 출력하지 않는다.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_ID, parseHosts, personalHosts } from './host-table.mjs';
import { readSecret, runGroup } from './infisical.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const TIMEOUT_MS = 20_000;
const origin = 'https://sites.01.software';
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
  const server = join(home, 'Library/Application Support/01-sites/hosted/data');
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

// 배치표에서 이 기기를 찾는 ID: { id } 또는 { conflict: true } (README "01 Sites").
// 사람이 만든 host-id를 쓴다. host-id는 자동 갱신(launchd)과 터미널이 같은 파일을 보도록 XDG_CONFIG_HOME과 관계없이 ~/.config에 둔다.
// 예전 Paseo 기기: host-id가 없고 Paseo가 아직 설치돼 있으면 기본 Paseo home의 server-id(배치표에 있던 ID)를 쓰고 host-id로 남긴다.
// Paseo를 지운 기기에 남은 server-id는 쓰지 않는다. 두 파일의 값이 다르면 어느 쪽이 배치표의 ID인지 알 수 없으므로 고르지 않는다.
export const PASEO_APP_CLI = '/Applications/Paseo.app/Contents/Resources/bin/paseo';
export function hostId(home, env = process.env, paseoCli = PASEO_APP_CLI) {
  const read = path => existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
  const paseo = join(home, '.paseo');
  const hostFile = join(home, '.config/bootstrap/host-id');
  const server = read(join(paseo, 'server-id'));
  let host = read(hostFile);
  if (server && host && server !== host) return { conflict: true };
  if (!host && SERVER_ID.test(server) && hasPaseo(env, paseoCli) && (!env.PASEO_HOME || resolve(env.PASEO_HOME) === paseo)) {
    if (!existsSync(hostFile)) {
      mkdirSync(dirname(hostFile), { recursive: true });
      writeFileSync(hostFile, server + '\n', { flag: 'wx' });
    }
    host = server;
  }
  return { id: SERVER_ID.test(host) ? host : null };
}

// PATH의 paseo 또는 앱 안의 CLI. 디렉터리도 X_OK를 통과하므로 파일인지 함께 본다. 링크는 따라간다.
function hasPaseo({ PATH = '' }, paseoCli) {
  return [...PATH.split(delimiter).filter(Boolean).map(dir => join(dir, 'paseo')), paseoCli].some(path => {
    try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
  });
}

async function sync(home) {
  const { id: self, conflict } = hostId(home);
  if (conflict) return { message: 'Sites CLI 연결 보류: ~/.paseo/server-id와 ~/.config/bootstrap/host-id가 다릅니다. 배치표에 있는 ID로 맞추세요 (README "01 Sites")' };
  if (!self) return { skipped: '기기 ID 없음 (README "01 Sites")' };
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
  try {
    const { message, skipped } = await sync(homedir());
    if (message) console.log(message);
    if (skipped && !process.argv.includes('--auto')) console.log(`Sites CLI 연결 건너뜀: ${skipped}`);
  } catch { console.log('Sites CLI 연결 확인 실패. 다음 갱신에서 재시도합니다'); }
}
