import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, statSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { personalHosts } from './host-table.mjs';
import { PASEO_APP_CLI, hostId, syncSites } from './sites-cli.mjs';

// 실제 스크립트 실행은 앱 안의 Paseo CLI도 본다. Paseo 앱이 남은 기기에서는 'Paseo 없음' 경우를 재현할 수 없다.
const paseoApp = existsSync(PASEO_APP_CLI) && 'Paseo 앱이 설치된 기기';

test('개인 Mac만 등록하고 응답 유실 때 같은 키를 쓴다. 공용 전환 때 등록을 거둔다', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sites-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const server = join(home, 'Library/Application Support/01-sites/hosted/data');
  mkdirSync(server, { recursive: true });
  writeFileSync(join(server, '.env.cli-owner'), 'b'.repeat(64));
  const hosts = new Map([['mine', { work: 'ui' }], ['other', { work: 'ui,공용' }]]);
  const table = () => personalHosts(hosts);
  const path = join(home, '.01-sites/cli.json');
  const roster = join(server, '.env.cli-roster.json');
  for (const id of ['other', 'unknown']) await syncSites(home, id, table(), assert.fail, assert.fail);
  await syncSites(home, 'mine', table(), () => 'disabled', assert.fail);
  assert.equal(existsSync(path), false);
  const digest = s => createHash('sha256').update(s).digest('hex');
  const seed = () => 'a'.repeat(64);
  let first;
  await assert.rejects(syncSites(home, 'mine', table(), seed, (_, options) => {
    first = JSON.parse(options.body);
    throw Error('timeout');
  }));
  assert.equal(existsSync(path), false);
  await syncSites(home, 'mine', table(), seed, (_, options) => {
    assert.deepEqual(JSON.parse(options.body), first);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(roster)).devices), [digest(first.proof)]);
    return Response.json({ connected: true });
  });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(digest(JSON.parse(readFileSync(path)).token), first.hash);
  await syncSites(home, 'mine', table(), seed, assert.fail);
  hosts.get('mine').work = '공용';
  await syncSites(home, 'mine', table(), assert.fail, assert.fail);
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(roster), false);
});

test('기기 ID: host-id를 쓴다. 예전 Paseo 기기는 Paseo가 남아 있을 때만 기본 home의 server-id를 host-id로 옮긴다. 값이 다르면 고르지 않고, 잘못된 값은 없는 것으로 본다', t => {
  const home = mkdtempSync(join(tmpdir(), 'sites-cli-id-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin'), host = join(home, '.config/bootstrap/host-id'), server = join(home, '.paseo/server-id');
  for (const dir of [bin, join(home, '.paseo')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'paseo'), '#!/bin/sh\n', { mode: 0o755 });
  const none = join(home, 'no-app/paseo'), app = join(bin, 'paseo');
  const orca = { PATH: '/nonexistent' }, paseo = { PATH: bin };
  assert.deepEqual(hostId(home, paseo, none), { id: null });
  writeFileSync(server, 'srv_a\n');
  assert.deepEqual(hostId(home, orca, none), { id: null }, 'Paseo를 지운 기기에 남은 server-id는 쓰지 않는다');
  assert.equal(existsSync(host), false);
  assert.deepEqual(hostId(home, { ...paseo, PASEO_HOME: join(home, 'other') }, none), { id: null }, '다른 Paseo home');
  assert.equal(existsSync(host), false);
  assert.deepEqual(hostId(home, orca, app), { id: 'srv_a' }, 'PATH에 없어도 앱 안의 CLI가 있으면 옮긴다');
  assert.equal(readFileSync(host, 'utf8'), 'srv_a\n');
  rmSync(join(home, '.config'), { recursive: true });
  mkdirSync(join(home, 'linked'));
  symlinkSync(app, join(home, 'linked/paseo'));
  assert.deepEqual(hostId(home, { PATH: join(home, 'linked') }, none), { id: 'srv_a' }, '링크된 CLI');
  assert.equal(readFileSync(host, 'utf8'), 'srv_a\n');
  rmSync(join(home, '.paseo'), { recursive: true });
  assert.deepEqual(hostId(home, orca, none), { id: 'srv_a' }, 'Paseo와 server-id를 지운 뒤에도 옮긴 host-id를 쓴다');
  assert.deepEqual(hostId(home, { ...orca, XDG_CONFIG_HOME: join(home, 'xdg') }, none), { id: 'srv_a' }, 'XDG_CONFIG_HOME과 관계없이 같은 파일');
  mkdirSync(join(home, '.paseo'));
  writeFileSync(server, 'srv_a\n');
  writeFileSync(host, 'ORCA-1\n');
  for (const [env, cli] of [[orca, none], [paseo, app]]) assert.deepEqual(hostId(home, env, cli), { conflict: true });
  assert.equal(readFileSync(host, 'utf8'), 'ORCA-1\n', '다르면 덮어쓰지 않는다');
  rmSync(host);
  for (const bad of ['', 'a b', '../x']) {
    writeFileSync(server, bad);
    assert.deepEqual(hostId(home, paseo, app), { id: null }, bad);
    assert.equal(existsSync(host), false, bad);
  }
});

test('철회: cli.json이 손상돼도 pending과 서버 roster를 정리하고, 손상 파일과 수동 키는 남긴다', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sites-cli-revoke-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const server = join(home, 'Library/Application Support/01-sites/hosted/data');
  for (const dir of [server, join(home, '.01-sites')]) mkdirSync(dir, { recursive: true });
  const file = join(home, '.01-sites/cli.json'), roster = join(server, '.env.cli-roster.json');
  writeFileSync(join(server, '.env.cli-owner'), 'b'.repeat(64));
  for (const content of ['{"bootstrap": tr', 'null', '{"token":"manual"}']) {
    writeFileSync(file, content);
    writeFileSync(file + '.pending', '{"bootstrap":true}');
    writeFileSync(roster, '{}');
    await syncSites(home, 'gone', new Map([['other', {}]]), assert.fail, assert.fail);
    assert.equal(readFileSync(file, 'utf8'), content);
    assert.equal(existsSync(file + '.pending'), false, content);
    assert.equal(existsSync(roster), false, content);
  }
});

// 실제 스크립트를 가짜 infisical과 fetch로 실행한다. paseo를 켜지 않으면 PATH에 paseo가 없다.
function cli(t, { paseo = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sites-cli-run-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), bin = join(root, 'bin');
  for (const dir of [join(home, '.config/bootstrap'), bin]) mkdirSync(dir, { recursive: true });
  const at = name => JSON.stringify(join(root, name));
  writeFileSync(join(bin, 'infisical'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(${at('calls')}, args.slice(0, 3).join(' ') + (args.includes('--secret-overriding=true') ? ' personal' : '') + '\\n');
if (fs.existsSync(${at('logged-out')})) process.exit(1);
if (args[0] === 'profile') console.log('p');
if (args[0] === 'secrets') {
  if (args[2] === 'HOST_WORK') process.stdout.write(fs.readFileSync(${at('table')}, 'utf8'));
  else console.log(args.includes('--secret-overriding=true') ? 'a'.repeat(64) : 'disabled');
}
`, { mode: 0o755 });
  if (paseo) writeFileSync(join(bin, 'paseo'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(root, 'fetch.mjs'), `import { appendFileSync } from 'node:fs';
globalThis.fetch = async url => { appendFileSync(${at('requests')}, url + '\\n'); return Response.json({ connected: true }); };\n`);
  const env = { HOME: home, PATH: bin };
  const read = name => existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8') : '';
  return {
    root, home, read, key: join(home, '.01-sites/cli.json'),
    table: text => writeFileSync(join(root, 'table'), text),
    id: text => writeFileSync(join(home, '.config/bootstrap/host-id'), text),
    serverId(text) { mkdirSync(join(home, '.paseo'), { recursive: true }); writeFileSync(join(home, '.paseo/server-id'), text); },
    // 자동으로 만든 키·pending과 서버 roster를 두고, 그대로인지 확인하는 함수를 돌려준다.
    enrolled() {
      const server = join(home, 'Library/Application Support/01-sites/hosted/data');
      for (const dir of [server, join(home, '.01-sites')]) mkdirSync(dir, { recursive: true });
      writeFileSync(join(server, '.env.cli-owner'), 'b'.repeat(64));
      const files = [join(home, '.01-sites/cli.json'), join(home, '.01-sites/cli.json.pending'), join(server, '.env.cli-roster.json')];
      for (const file of files) writeFileSync(file, '{"bootstrap":true}');
      return () => { for (const file of files) assert.equal(readFileSync(file, 'utf8'), '{"bootstrap":true}', file); };
    },
    run(...args) {
      const r = spawnSync(process.execPath, ['--import', new URL('file://' + join(root, 'fetch.mjs')).href,
        new URL('./sites-cli.mjs', import.meta.url).pathname, ...args], { env, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    },
  };
}

test('CLI: Paseo 없는 개인 Mac은 host-id로 연결하고, 공용·미등록으로 바뀌면 등록을 거둔다', t => {
  const f = cli(t);
  f.table('ORCA-1 ui 맥\n');
  f.id('ORCA-1\n');
  assert.equal(f.run('--auto'), 'Sites CLI 연결됨\n');
  assert.equal(f.read('requests'), 'https://sites.01.software/api/device/connect\n');
  assert.equal(existsSync(f.key), true);
  assert.equal(f.run('--auto'), '', '이미 연결됐으면 조용하다');
  for (const table of ['ORCA-1 ui,공용\n', 'other ui\n']) {
    writeFileSync(f.key, JSON.stringify({ bootstrap: true }));
    rmSync(join(f.root, 'calls'));
    f.table(table);
    assert.equal(f.run('--auto'), '');
    assert.equal(existsSync(f.key), false, table);
    assert.doesNotMatch(f.read('calls'), /SITES_CLI_ENROLLMENT/, '대상이 아니면 등록 값을 요청하지 않는다');
  }
  assert.equal(f.read('requests').split('\n').length, 2, '더 요청하지 않는다');
});

test('CLI: 기기 ID 없음·미로그인·빈 표·형식 오류는 기존 연결을 건드리지 않고, 이유는 터미널 실행에서만 알린다', t => {
  const f = cli(t);
  mkdirSync(join(f.home, '.01-sites'));
  writeFileSync(f.key, JSON.stringify({ bootstrap: true }));
  f.table('other ui\n');
  const skipped = (reason, label) => {
    assert.equal(f.run('--auto'), '', label);
    assert.match(f.run(), reason, label);
    assert.equal(existsSync(f.key), true, label);
  };
  skipped(/^Sites CLI 연결 건너뜀: 기기 ID 없음/, '기기 ID 없음');
  assert.equal(f.read('calls'), '', 'ID가 없으면 Infisical도 부르지 않는다');
  f.id('ORCA-1\n');
  f.table('# 주석\n');
  skipped(/배치표가 비어 있음/, '빈 표');
  f.table('ORCA-1\n');
  skipped(/배치표 형식 오류/, '형식 오류');
  writeFileSync(join(f.root, 'logged-out'), '');
  skipped(/infisical 미로그인/, '미로그인');
});

for (const directory of [false, true]) {
  test(`CLI: Paseo를 지운 기기에 남은 server-id가 배치표에 없어도 자동 키와 roster를 보존한다${directory ? ' (PATH에 paseo 디렉터리만 있음)' : ''}`, { skip: paseoApp }, t => {
    const f = cli(t);
    if (directory) mkdirSync(join(f.root, 'bin/paseo'));
    const unchanged = f.enrolled();
    f.serverId('srv_old\n');
    f.table('other ui\n');
    assert.equal(f.run('--auto'), '');
    assert.match(f.run(), /기기 ID 없음/);
    unchanged();
    assert.equal(f.read('calls'), '');
  });
}

for (const paseo of [true, false]) {
  test(`CLI: server-id와 host-id가 다르면 Paseo CLI가 ${paseo ? '있어도' : '없어도'} 연결·해제를 보류하고 자동 갱신에서도 경고한다`, t => {
    const f = cli(t, { paseo });
    const unchanged = f.enrolled();
    f.serverId('srv_a\n');
    f.id('ORCA-1\n');
    for (const table of ['other ui\n', 'srv_a ui\n', 'ORCA-1 ui\n']) {
      f.table(table);
      assert.match(f.run('--auto'), /^Sites CLI 연결 보류: .*server-id.*host-id/);
      unchanged();
    }
    assert.equal(f.read('calls') + f.read('requests'), '');
  });
}

test('CLI: 예전 Paseo 기기는 server-id를 host-id로 옮겨 찾고 배치표에서 빠지면 기존처럼 등록을 거둔다', t => {
  const f = cli(t, { paseo: true });
  f.serverId('srv_a\n');
  f.table('srv_a ui\n');
  assert.equal(f.run('--auto'), 'Sites CLI 연결됨\n');
  assert.equal(readFileSync(join(f.home, '.config/bootstrap/host-id'), 'utf8'), 'srv_a\n');
  f.table('other ui\n');
  assert.equal(f.run('--auto'), '');
  assert.equal(existsSync(f.key), false);
});
