import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { message, parseInput, pickTarget } from './ui-review-deliver.mjs';

const script = new URL('./ui-review-deliver.mjs', import.meta.url).pathname;
const AGENT = '11111111-2222-3333-4444-555555555555';
const input = (serverId = 'srv_self', more = {}) => ({ decisionId: 'dec_1', answerSeq: 12, asker: { agentId: AGENT, serverId }, ...more });
const host = (more = {}) => ({ serverId: 'srv_far', enabled: true, status: 'online', targetDescription: 'tcp://100.64.0.9:6767', ...more });

// 임시 HOME과 가짜 paseo·infisical. 호출 인자와 비밀번호가 환경변수로 왔는지만 기록한다. 실제 데몬·Infisical은 건드리지 않는다.
function fixture(t, { archived = false, missing = false, hosts = [], sendFails = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-ui-review-deliver-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'bin')); mkdirSync(join(root, '.paseo'));
  writeFileSync(join(root, '.paseo/server-id'), 'srv_self\n');
  const log = join(root, 'calls');
  const fake = (name, body) => { writeFileSync(join(root, 'bin', name), `#!${process.execPath}\n${body}`); chmodSync(join(root, 'bin', name), 0o755); };
  fake('paseo', `
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, password: process.env.PASEO_PASSWORD ?? null, agent: process.env.PASEO_AGENT_ID ?? null }) + '\\n');
if (args[0] === 'host') console.log(${JSON.stringify(JSON.stringify(hosts))});
else if (args[0] === 'agent') {
  if (${missing}) { console.error(JSON.stringify({ error: { code: 'AGENT_NOT_FOUND' } })); process.exit(1); }
  console.log(JSON.stringify({ Id: args[2], Archived: ${archived} }));
} else if (${sendFails}) { console.error(JSON.stringify({ error: { code: 'DAEMON_NOT_RUNNING' } })); process.exit(1); }
`);
  fake('infisical', `
const args = process.argv.slice(2);
if (args[0] === 'profile') console.log('me');
if (args[0] === 'secrets') console.log('s3cret-pw');
`);
  const run = body => {
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8', input: typeof body === 'string' ? body : JSON.stringify(body),
      env: { HOME: root, PATH: `${join(root, 'bin')}:/usr/bin:/bin`, PASEO_AGENT_ID: 'someone-else' } });
    return { ...result, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [] };
  };
  return run;
}
const sends = calls => calls.filter(call => call.args[0] === 'send');

test('같은 기기: 비밀번호와 주소 없이 대기열로 한 번 보내고, 다른 에이전트가 보낸 것처럼 하지 않는다', t => {
  const result = fixture(t)(input());
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.map(call => call.args[0]), ['agent', 'send']);
  const [send] = sends(result.calls);
  assert.deepEqual(send.args, ['send', AGENT, message(input()), '--behavior', 'queue', '--no-wait', '--json']);
  assert.ok(result.calls.every(call => call.password === null && call.agent === null));
});

test('다른 기기: 등록된 주소로 보내고 비밀번호는 환경변수로만 넘긴다', t => {
  const result = fixture(t, { hosts: [host(), host({ serverId: 'srv_other' })] })(input('srv_far'));
  assert.equal(result.status, 0, result.stderr);
  const [send] = sends(result.calls);
  assert.equal(send.args[send.args.indexOf('--host') + 1], 'tcp://100.64.0.9:6767');
  assert.equal(send.password, 's3cret-pw');
  assert.ok(!JSON.stringify(result.calls.map(call => call.args)).includes('s3cret-pw'));
  assert.ok(!`${result.stdout}${result.stderr}`.includes('s3cret-pw'));
});

test('보관된 에이전트와 없는 에이전트에는 보내지 않고 3으로 끝난다', t => {
  for (const options of [{ archived: true }, { missing: true }]) {
    const result = fixture(t, options)(input());
    assert.equal(result.status, 3);
    assert.equal(sends(result.calls).length, 0);
  }
});

test('연결이 끊긴 기기와 전송 실패는 1로 끝나 나중에 다시 한다', t => {
  const offline = fixture(t, { hosts: [host({ status: 'offline' })] })(input('srv_far'));
  assert.equal(offline.status, 1);
  assert.equal(sends(offline.calls).length, 0);
  assert.ok(!offline.stderr.includes('srv_far'));
  assert.equal(fixture(t, { sendFails: true })(input()).status, 1);
});

test('받는 기기: 켜져 있고 연결된 등록 하나만 쓴다', () => {
  assert.equal(pickTarget([host({ enabled: false }), host()], 'srv_far'), 'tcp://100.64.0.9:6767');
  assert.throws(() => pickTarget([], 'srv_far'), /연결되어 있지 않음/);
  assert.throws(() => pickTarget([host(), host()], 'srv_far'), /여러 개/);
  assert.throws(() => pickTarget([host({ targetDescription: 'relay' })], 'srv_far'), /Tailscale/);
});

test('입력: ID 앞부분·옵션처럼 보이는 값·틀린 번호는 3으로 거절한다', t => {
  for (const bad of [{ asker: { agentId: '11111111', serverId: 'srv_self' } }, { asker: { agentId: '--host', serverId: 'srv_self' } },
    { asker: { agentId: AGENT, serverId: '-x' } }, { answerSeq: 0 }, { decisionId: 'a b' }, { asker: null }]) {
    assert.throws(() => parseInput(JSON.stringify(input('srv_self', bad))), error => error.code === 3);
  }
  const result = fixture(t)('아님');
  assert.equal(result.status, 3);
  assert.equal(result.calls.length, 0);
});
