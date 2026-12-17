import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_AGE_MS, codeEndpoint, endpointHost, lastPairingUrl, pairingUrlFromOutput, parseInvite, planJoin } from './orca-invite.mjs';

const codeFor = ip => `orca://pair?code=${Buffer.from(JSON.stringify({ v: 1, endpoint: `ws://${ip}:6768`, deviceToken: 't' })).toString('base64url')}`;
const code = codeFor('100.64.0.1');
const invite = (servers, createdAt = new Date().toISOString()) => JSON.stringify({ createdAt, servers });
const server = (name, ip) => ({ name, endpoint: `ws://${ip}:6768`, code: codeFor(ip) });

test('endpointHost는 ws 주소에서 호스트만 꺼낸다', () => {
  assert.equal(endpointHost('ws://100.64.0.1:6768'), '100.64.0.1');
  assert.equal(endpointHost('not a url'), null);
  assert.equal(endpointHost('ws://a;rm -rf ~:6768'), null);
  assert.equal(endpointHost('ws://host.example:6768'), null);
  assert.equal(codeEndpoint(code), 'ws://100.64.0.1:6768');
  assert.equal(codeEndpoint('orca://pair?code=***'), null);
  assert.equal(endpointHost(undefined), null);
});

test('pairingUrlFromOutput은 터미널 출력의 마지막 pairingUrl만 고른다', () => {
  const out = `$ orca pair --address 100.64.0.1 --rotate --json\n{"pairingUrl": "orca://pair?code=old"}\n{\n  "pairingUrl": "${code}",\n  "webClientUrl": "https://x/#orca://pair?code=zzz"\n}`;
  const ep = 'ws://100.64.0.1:6768';
  assert.equal(pairingUrlFromOutput(out, ep), code);
  assert.equal(pairingUrlFromOutput(out, 'ws://100.64.0.2:6768'), null);
  assert.equal(pairingUrlFromOutput('$ orca pair --address 100.64.0.1 --rotate --json', ep), null);
  assert.equal(pairingUrlFromOutput('{"pairingUrl": "orca://pair?code=a<b"}', ep), null);
  assert.equal(lastPairingUrl(`x ${code} y`), code);
});

test('parseInvite는 형식·만든 시각·하루 기한을 검사한다', () => {
  assert.deepEqual(parseInvite(invite([server('a', '100.64.0.1')])).invite.servers.length, 1);
  assert.equal(parseInvite('{').error, '형식 오류');
  assert.equal(parseInvite(invite([])).error, '서버 목록 없음');
  assert.equal(parseInvite(JSON.stringify({ servers: [server('a', '100.64.0.1')] })).error, '만든 시각 없음');
  const old = new Date(Date.now() - MAX_AGE_MS - 1000).toISOString();
  assert.match(parseInvite(invite([server('a', '100.64.0.1')], old)).error, /하루/);
  assert.equal(parseInvite(invite([{ ...server('a', '100.64.0.1'), code: `${code} --name x` }])).error, '서버 항목 형식 오류');
  assert.equal(parseInvite(invite([{ ...server('a', '100.64.0.1'), endpoint: 'nope' }])).error, '서버 항목 형식 오류');
  assert.equal(parseInvite(invite([{ ...server('a', '100.64.0.1'), endpoint: 'ws://100.64.0.9:6768' }])).error, '서버 항목 형식 오류');
  assert.equal(parseInvite(invite([{ ...server('', '100.64.0.1') }])).error, '서버 항목 형식 오류');
});

test('planJoin은 이미 저장된 주소와 이 기기 자신을 건너뛴다', () => {
  const plan = planJoin(
    [server('a', '100.64.0.1'), server('b', '100.64.0.2'), server('c', '100.64.0.3')],
    ['ws://100.64.0.2:6768', null],
    '100.64.0.3',
  );
  assert.deepEqual(plan.map(s => s.skip ?? 'add'), ['add', '이미 연결됨', '이 기기']);
});
