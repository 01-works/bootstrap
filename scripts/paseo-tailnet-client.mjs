// paseo-tailnet.mjs가 Paseo 앱의 Node 런타임으로 실행한다(앱에 든 @getpaseo/client를 쓴다).
// 입력(stdin JSON): { password, table: { serverId: work }, labels: { serverId: 이름 }, selfIp, peers: [{ ip, name }] }. 비밀번호는 인자·출력·기록에 남기지 않는다.
// 1. 이 기기 데몬: 비밀번호를 배치표와 같은 값으로, Tailscale 주소에서도 접속을 받게, relay를 끈다.
// 2. tailnet의 다른 기기 데몬에 Tailscale 주소로 붙어 serverId를 읽고, 배치표에 있는 기기만 host로 등록한다.
//    이미 등록된 기기(relay 등)는 등록 ID와 metadata를 유지한 채 연결만 Tailscale 주소로 바꾼다.
// 출력: 한 줄 JSON 요약(건수와 짧은 코드만). serverId·주소·이름은 남기지 않는다.
import { connectLocal } from './paseo-app-connect.mjs';
import { readFileSync } from 'node:fs';

const PORT = 6767;
const PEER_TIMEOUT_MS = 4_000;

export const connectionFor = (ip, password) => `tcp://${ip}:${PORT}?password=${encodeURIComponent(password)}`;

// 등록 목록과 접속 확인 결과 → 할 일. reachable: [{ ip, name, serverId }]
export function planHosts(hosts, reachable, table, selfId) {
  const actions = [];
  for (const peer of reachable) {
    if (!peer.serverId || peer.serverId === selfId || !table[peer.serverId]) continue;
    const registered = hosts.filter(host => host.serverId === peer.serverId);
    const target = `${peer.ip}:${PORT}`;
    const good = registered.find(host => host.targetDescription?.includes(target) && host.status !== 'error');
    if (good) {
      for (const host of registered) if (host !== good) actions.push({ kind: 'remove', host });
      continue;
    }
    if (registered.length) {
      const [first, ...rest] = registered;
      actions.push({ kind: 'update', host: first, peer });
      for (const host of rest) actions.push({ kind: 'remove', host });
    } else {
      actions.push({ kind: 'add', peer, work: table[peer.serverId] });
    }
  }
  return actions;
}

const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

// 다른 기기 데몬에 비밀번호로 붙어 serverId만 읽고 끊는다. 실패는 null.
async function probe(createHostClient, peer, password) {
  const client = createHostClient(connectionFor(peer.ip, password), { clientId: 'bootstrap', clientType: 'cli' });
  try {
    await withTimeout(client.connect(), PEER_TIMEOUT_MS);
    const serverId = client.lastServerInfoMessage?.serverId;
    return typeof serverId === 'string' ? { ...peer, serverId } : null;
  } catch {
    return null;
  } finally {
    client.close().catch(() => {});
  }
}

async function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const { password, table, labels = {}, selfIp, peers } = input;
  const { createHostClient } = await import(process.env.BOOTSTRAP_PASEO_CLIENT);
  const summary = { changed: [], problems: [] };
  const client = await connectLocal(process.env.BOOTSTRAP_PASEO_HOME);
  try {
    const selfId = client.lastServerInfoMessage?.serverId;
    let status = await client.getDaemonStatus();

    // 비밀번호: 없으면 설정한다. 있으면 Tailscale 주소로 맞는지 확인하고 틀리면 바꾼다(아래 Tailscale 켠 뒤).
    if (status.passwordManagedByEnv) summary.problems.push('비밀번호가 환경변수로 관리됨');
    else if (!status.passwordConfigured) {
      await client.setDaemonPassword({ password });
      summary.changed.push('비밀번호 설정');
    }

    if (status.tailscale?.state !== 'on') {
      if (!status.tailscale?.ip) summary.problems.push('데몬이 Tailscale 주소를 찾지 못함');
      else {
        await client.setTailscaleEnabled(true);
        summary.changed.push('Tailscale 연결 켬');
      }
    }

    if (status.relay?.enabled) {
      await client.patchDaemonConfig({ relay: { enabled: false } });
      summary.changed.push('relay 끔');
    }

    status = await client.getDaemonStatus();
    if (status.tailscale?.state !== 'on') summary.problems.push(`Tailscale 연결 상태 ${status.tailscale?.state ?? '없음'}`);
    if (status.relay?.enabled) summary.problems.push('relay가 아직 켜짐(데몬 재시작 후 반영)');

    // 이미 비밀번호가 있던 데몬: 배치표 비밀번호로 자기 Tailscale 주소에 붙어 본다.
    if (status.passwordConfigured && !summary.changed.includes('비밀번호 설정') && selfIp && status.tailscale?.state === 'on') {
      const self = await probe(createHostClient, { ip: selfIp, name: 'self' }, password);
      if (!self) {
        try {
          await client.setDaemonPassword({ password });
          summary.changed.push('비밀번호 교체');
        } catch {
          summary.problems.push('다른 비밀번호가 설정돼 있어 바꾸지 못함 (paseo daemon set-password --remove 후 다시 실행)');
        }
      }
    }

    const reachable = (await Promise.all(peers.map(peer => probe(createHostClient, peer, password)))).filter(Boolean);
    const { hosts } = await client.listHosts();
    const actions = planHosts(hosts, reachable, table, selfId);
    const failed = [];
    for (const action of actions) {
      try {
        if (action.kind === 'add') {
          await client.addHost({ connection: connectionFor(action.peer.ip, password), label: labels[action.peer.serverId] ?? action.peer.name, metadata: { work: action.work } });
        } else if (action.kind === 'update') {
          await client.updateHost(action.host.registrationId, { connection: connectionFor(action.peer.ip, password) });
        } else {
          await client.removeHost(action.host.registrationId);
        }
      } catch {
        failed.push(action.kind);
      }
    }
    const done = kind => actions.filter(a => a.kind === kind).length - failed.filter(k => k === kind).length;
    if (done('add')) summary.changed.push(`host ${done('add')}개 등록`);
    if (done('update')) summary.changed.push(`host ${done('update')}개 Tailscale 연결로 교체`);
    if (done('remove')) summary.changed.push(`중복 등록 ${done('remove')}개 정리`);
    if (failed.length) summary.problems.push(`host 등록 실패 ${failed.length}개`);
    const reachableIds = new Set(reachable.map(peer => peer.serverId));
    const elsewhere = hosts.filter(host => host.serverId && !reachableIds.has(host.serverId)).length;
    summary.reachable = reachable.filter(peer => table[peer.serverId] && peer.serverId !== selfId).length;
    summary.unlisted = reachable.filter(peer => !table[peer.serverId] && peer.serverId !== selfId).length;
    summary.elsewhere = elsewhere;
  } finally {
    await client.close();
  }
  console.log(JSON.stringify(summary));
}

if (process.env.BOOTSTRAP_PASEO_CLIENT) {
  try {
    await main();
    process.exit(0);
  } catch (error) {
    // 오류 메시지에 연결 문자열이 섞일 수 있어 이름만 남긴다.
    console.log(JSON.stringify({ error: error?.name || 'Error' }));
    process.exit(1);
  }
}
