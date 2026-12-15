// HOST_WORK의 개인 Mac만 대상이다. Infisical 개인 값은 등록에만 쓰고,
// 기기 키는 각 Mac에서 만든다. 서버에는 증명과 기기 키의 해시만 보낸다.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isShared } from './paseo-tailnet.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const origin = 'https://sites.01.software';
function save(path, value) {
  const tmp = path + '.' + randomBytes(8).toString('hex');
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
}

export async function syncSites(home, self, table, secret, request = fetch) {
  const dir = join(home, '.01-sites');
  const file = join(dir, 'cli.json'), pending = file + '.pending';
  const server = join(home, 'Library/Application Support/01-sites/hosted/data');
  const owner = join(server, '.env.cli-owner');
  const personal = id => table.has(id) && !isShared(table.get(id).work);
  if (!personal(self)) {
    for (const path of [file, pending]) {
      if (existsSync(path) && JSON.parse(readFileSync(path, 'utf8')).bootstrap === true)
        rmSync(path);
    }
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
      if (personal(id)) devices[digest(proof(id))] = label || 'Mac ' + digest(id).slice(0, 6);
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
