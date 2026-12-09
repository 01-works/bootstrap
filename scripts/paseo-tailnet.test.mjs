import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dockAutohide, dockAutohideFile, isShared, parseTailscale } from './paseo-tailnet.mjs';
import { connectionFor, planHosts } from './paseo-tailnet-client.mjs';

const status = (extra = {}) => JSON.stringify({
  BackendState: 'Running',
  Self: { TailscaleIPs: ['100.64.0.1', 'fd7a::1'] },
  Peer: {
    a: { HostName: 'mac-a', OS: 'macOS', Online: true, TailscaleIPs: ['100.64.0.2', 'fd7a::2'] },
    b: { HostName: 'mac-b', OS: 'macOS', Online: false, TailscaleIPs: ['100.64.0.3'] },
    c: { HostName: 'phone', OS: 'iOS', Online: true, TailscaleIPs: ['100.64.0.4'] },
    d: { HostName: '', DNSName: 'mac-d.tail.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['100.64.0.5'] }
  },
  ...extra
});

test('Tailscale 상태: 온라인 Mac의 IPv4만 고르고, 연결 안 됨은 코드로', () => {
  assert.deepEqual(parseTailscale(status()), {
    selfIp: '100.64.0.1',
    peers: [{ ip: '100.64.0.2', name: 'mac-a' }, { ip: '100.64.0.5', name: 'mac-d' }]
  });
  assert.deepEqual(parseTailscale(status({ BackendState: 'NeedsLogin' })), { code: 'Tailscale NeedsLogin' });
  assert.deepEqual(parseTailscale('not json'), { code: 'Tailscale 상태를 읽지 못함' });
});

test('Dock 자동 숨김은 이 기기 work에 ui가 있거나 dock-autohide 기기일 때만, 다를 때만 쓴다', () => {
  const writes = [];
  const write = on => writes.push(on);
  assert.equal(dockAutohide('ui,product', () => '0', write, false), 'Dock 자동 숨김 켬 (ui 기기)');
  assert.equal(dockAutohide('ui', () => '1', write, false), null);
  assert.equal(dockAutohide('product', () => '1', write, false), 'Dock 자동 숨김 끔 (ui 아님)');
  assert.equal(dockAutohide('build-ui', () => '', write, false), null, 'ui는 쉼표로 나눈 값 하나와 같아야 한다');
  assert.equal(dockAutohide(undefined, () => '', write, false), null, '배치표에 없는 기기는 기본(보임)');
  assert.equal(dockAutohide(undefined, () => '0', write, true), 'Dock 자동 숨김 켬 (dock-autohide 기기)', '배치표에 없어도 파일이 있으면 숨김');
  assert.equal(dockAutohide('product', () => '1', write, true), null, '파일이 있으면 ui가 아니어도 끄지 않는다');
  assert.deepEqual(writes, [true, false, true]);
});

test('dock-autohide 파일 위치는 XDG_CONFIG_HOME을 따른다', () => {
  const before = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = '/tmp/xdg-test';
  try { assert.equal(dockAutohideFile(), '/tmp/xdg-test/bootstrap/dock-autohide'); }
  finally { if (before === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = before; }
});

test('host 계획: 배치표 기기만 등록하고, 기존 등록은 연결만 바꾸며, 중복은 정리한다', () => {
  const table = { srv_a: 'product', srv_b: '외주', srv_c: '실험', srv_self: 'ui' };
  const reachable = [
    { ip: '100.64.0.2', name: 'a', serverId: 'srv_a' },      // 새 기기 → 등록
    { ip: '100.64.0.3', name: 'b', serverId: 'srv_b' },      // relay로 등록됨 → 연결 교체
    { ip: '100.64.0.4', name: 'c', serverId: 'srv_c' },      // 이미 Tailscale + 중복 relay → 중복 정리
    { ip: '100.64.0.5', name: 'x', serverId: 'srv_other' },  // 배치표에 없음 → 등록 안 함
    { ip: '100.64.0.1', name: 'self', serverId: 'srv_self' } // 자기 자신 → 등록 안 함
  ];
  const hosts = [
    { registrationId: 'r_b', serverId: 'srv_b', targetDescription: 'relay srv_b', status: 'online' },
    { registrationId: 'r_c1', serverId: 'srv_c', targetDescription: 'tcp 100.64.0.4:6767', status: 'online' },
    { registrationId: 'r_c2', serverId: 'srv_c', targetDescription: 'relay srv_c', status: 'offline' }
  ];
  const actions = planHosts(hosts, reachable, table, 'srv_self');
  assert.deepEqual(actions.map(a => [a.kind, a.host?.registrationId ?? a.peer.serverId, a.work]), [
    ['add', 'srv_a', 'product'],
    ['update', 'r_b', undefined],
    ['remove', 'r_c2', undefined]
  ]);
  assert.deepEqual(planHosts(hosts.slice(1, 2), reachable.slice(2, 3), table, 'srv_self'), [], '이미 맞으면 할 일 없음');
  const broken = [{ ...hosts[1], status: 'error' }];
  assert.deepEqual(planHosts(broken, reachable.slice(2, 3), table, 'srv_self').map(a => a.kind), ['update'], '오류 상태면 연결을 다시 쓴다');
});

test('연결 문자열은 비밀번호를 URL 인코딩한다', () => {
  assert.equal(connectionFor('100.64.0.2', 'a/b+c'), 'tcp://100.64.0.2:6767?password=a%2Fb%2Bc');
});

test('공용 기기 구분: work 값 하나가 공용과 같을 때만', () => {
  assert.equal(isShared('외주,공용'), true);
  assert.equal(isShared('외주'), false);
  assert.equal(isShared(undefined), false);
});
