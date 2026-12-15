import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, statSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { personalHosts } from './paseo-host-work.mjs';
import { syncSites } from './sites-cli.mjs';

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
