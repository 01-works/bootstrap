// paseo-skills-client.mjs·paseo-plugins-settings-client.mjs·paseo-zerosub-client.mjs가 Paseo 앱의 Node 런타임 안에서 쓴다.
// 로컬 데몬에 앱 CLI와 같은 방식으로 붙는다: paseo.pid의 listen 주소와 local-credential 토큰.
// 클라이언트는 앱에 든 @getpaseo/client의 공개 진입점 `./node`(createHostClient)를 쓴다.
// 0.20부터 CLI가 번들로 묶여 예전 내부 모듈(@getpaseo/cli/dist/utils/client.js)이 없어졌다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

function readListen(home) {
  try {
    const { listen } = JSON.parse(readFileSync(join(home, 'paseo.pid'), 'utf8'));
    return typeof listen === 'string' && listen ? listen : null;
  } catch { return null; }
}

function readCredential(home) {
  try {
    const token = readFileSync(join(home, 'local-credential'), 'utf8').trim();
    return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  } catch { return null; }
}

// 막 띄운 데몬은 listen을 기록하기까지 잠시 걸린다. timeout 안에서 기다린다.
export async function connectLocal(home, { timeout = 30_000 } = {}) {
  const { createHostClient } = await import(process.env.BOOTSTRAP_PASEO_CLIENT);
  const deadline = Date.now() + timeout;
  let listen = readListen(home);
  while (!listen && Date.now() < deadline) {
    await sleep(200);
    listen = readListen(home);
  }
  if (!listen) throw new Error(`Paseo 데몬 주소를 찾지 못했습니다: ${join(home, 'paseo.pid')}`);
  const token = readCredential(home);
  const client = createHostClient(listen, {
    clientId: 'bootstrap',
    clientType: 'cli',
    ...(token ? { localCredential: () => token } : {})
  });
  await client.connect();
  return client;
}
