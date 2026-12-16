import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CONTEXT, MAX_ATTEMPTS, RISK_FILE, blocking, globToRegExp, parseRiskPaths, paths, reviewBody, riskyFiles, tick } from './risk-review.mjs';

test('glob: * stays inside a directory, ** crosses, trailing / means everything below', () => {
  assert.ok(globToRegExp('scripts/*.sh').test('scripts/a.sh'));
  assert.ok(!globToRegExp('scripts/*.sh').test('scripts/steps/a.sh'));
  assert.ok(globToRegExp('scripts/**/*.sh').test('scripts/a.sh'));
  assert.ok(globToRegExp('scripts/**/*.sh').test('scripts/steps/a.sh'));
  assert.ok(globToRegExp('.github/').test('.github/workflows/test.yml'));
  assert.ok(globToRegExp('/install.sh').test('install.sh'));
  assert.ok(!globToRegExp('install.sh').test('scripts/install.sh'));
  assert.ok(globToRegExp('**/billing/**').test('apps/x/billing/a.ts'));
  assert.ok(!globToRegExp('a.b').test('axb'), '. is literal');
});

test('risk paths: comments and blanks are skipped, the list itself is always risky', () => {
  const patterns = parseRiskPaths('# 결제\n\n  apps/*/billing/  \nmigrations/**\n');
  assert.deepEqual(patterns, ['apps/*/billing/', 'migrations/**']);
  assert.deepEqual(riskyFiles(['README.md', 'apps/web/billing/a.ts', 'migrations/1.sql', 'apps/web/billing/a.ts'], patterns),
    ['apps/web/billing/a.ts', 'migrations/1.sql']);
  assert.deepEqual(riskyFiles([RISK_FILE, 'README.md'], []), [RISK_FILE]);
});

test('only P0/P1 block, and the review body escapes table cells', () => {
  const findings = [{ severity: 'P2', file: 'a', line: 1, title: 't', detail: 'd' }, { severity: 'P1', file: 'b|c', line: 2, title: 'x', detail: 'y\nz' }];
  assert.equal(blocking(findings).length, 1);
  const body = reviewBody({ result: { summary: 's', findings }, sha: 'a'.repeat(40), risky: ['b|c'] });
  assert.match(body, /차단/);
  assert.match(body, /`b\\\|c:2`/);
  assert.match(reviewBody({ result: { summary: 's', findings: [] }, sha: 'a'.repeat(40), risky: ['x'] }), /통과/);
});

// gh·git·codex를 흉내 낸다. 호출 기록을 남기고 PR별 파일 목록과 Codex 결과를 돌려준다.
function fixture({ prs, files, riskText = 'secure/\n', codex = { summary: 'ok', findings: [] }, codexFails = false }) {
  const home = mkdtempSync(join(tmpdir(), 'risk-review-'));
  const env = { XDG_CONFIG_HOME: join(home, 'c'), XDG_STATE_HOME: join(home, 's') };
  const p = paths({ home, env });
  mkdirSync(dirname(p.config), { recursive: true });
  writeFileSync(p.config, JSON.stringify({ repos: ['o/r'] }));
  const calls = [];
  const ok = stdout => ({ status: 0, stdout, stderr: '' });
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    if (cmd === 'gh' && a.includes('/contents/')) return riskText === null ? { status: 1, stdout: '', stderr: 'HTTP 404: Not Found' } : ok(riskText);
    if (cmd === 'gh' && a.startsWith('api repos/o/r/pulls?')) return ok(JSON.stringify(prs));
    if (cmd === 'gh' && a.includes('/files')) return ok(`${files[a.match(/pulls\/(\d+)\/files/)[1]].join('\n')}\n`);
    if (cmd === 'gh' && a.includes('/reviews')) return ok(JSON.stringify({ html_url: 'https://x/review' }));
    if (cmd === 'gh' && a.includes('/statuses/')) return ok('{}');
    if (cmd === 'gh' && args[0] === 'repo') { mkdirSync(join(args[3], '.git'), { recursive: true }); return ok(''); }
    if (cmd === 'git' && args.includes('rev-parse')) return ok(`${prs[0].head.sha}\n`);
    if (cmd === 'git' && args.includes('merge-base')) return ok('b'.repeat(40));
    if (cmd === 'git') return ok('');
    if (cmd === 'codex') {
      if (codexFails) return { status: 1, stdout: '', stderr: 'limit' };
      writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify(codex));
      return ok('');
    }
    throw new Error(`unexpected ${cmd} ${a}`);
  };
  const statuses = () => calls.filter(c => c.join(' ').includes('/statuses/'))
    .map(c => ({ state: c.find(x => x.startsWith('state=')).slice(6), context: c.find(x => x.startsWith('context=')).slice(8) }));
  return { home, env, p, run, calls, statuses, go: (o = {}) => tick({ home, env, run, log: () => {}, ...o }) };
}
const pr = (number, sha, extra = {}) => ({ number, draft: false, head: { sha, repo: { full_name: 'o/r' } }, base: { ref: 'main' }, ...extra });

test('a PR without risk paths gets success once, without running Codex', () => {
  const f = fixture({ prs: [pr(1, '1'.repeat(40))], files: { 1: ['README.md'] } });
  assert.equal(f.go(), 0);
  assert.deepEqual(f.statuses(), [{ state: 'success', context: CONTEXT }]);
  assert.equal(f.calls.some(c => c[0] === 'codex'), false);
  f.calls.length = 0;
  assert.equal(f.go(), 0);
  assert.equal(f.calls.filter(c => c.join(' ').includes('/files')).length, 0, '같은 SHA는 다시 보지 않음');
});

test('a risky PR is reviewed read-only and blocked on P1', () => {
  const f = fixture({ prs: [pr(2, '2'.repeat(40))], files: { 2: ['secure/key.ts'] },
    codex: { summary: 's', findings: [{ severity: 'P1', file: 'secure/key.ts', line: 3, title: 't', detail: 'd' }] } });
  assert.equal(f.go(), 0);
  assert.deepEqual(f.statuses().map(s => s.state), ['pending', 'failure']);
  const codex = f.calls.find(c => c[0] === 'codex');
  assert.deepEqual(codex.slice(1, 4), ['exec', '-s', 'read-only']);
  assert.ok(f.calls.some(c => c.join(' ').includes('event=COMMENT')));
  assert.equal(JSON.parse(readFileSync(f.p.stateFile, 'utf8'))[`o/r@${'2'.repeat(40)}`].result, 'block');
  assert.equal(existsSync(f.p.lock), false, '잠금 해제');
});

test('renaming a file out of a risk path still counts as risky', () => {
  const f = fixture({ prs: [pr(3, '3'.repeat(40))], files: { 3: ['public/key.ts', 'secure/key.ts'] } });
  f.go();
  assert.deepEqual(f.statuses().map(s => s.state), ['pending', 'success']);
});

test('drafts, forks and repos without a risk list get no status', () => {
  const f = fixture({ prs: [pr(4, '4'.repeat(40), { draft: true }), pr(5, '5'.repeat(40), { head: { sha: '5'.repeat(40), repo: { full_name: 'x/r' } } })],
    files: { 4: ['secure/a'], 5: ['secure/a'] } });
  f.go();
  assert.deepEqual(f.statuses(), []);
  const g = fixture({ prs: [pr(6, '6'.repeat(40))], files: { 6: ['secure/a'] }, riskText: null });
  assert.equal(g.go(), 0);
  assert.deepEqual(g.statuses(), []);
});

test('Codex failures retry on the next tick and end in error after the limit', () => {
  const f = fixture({ prs: [pr(7, '7'.repeat(40))], files: { 7: ['secure/a'] }, codexFails: true });
  for (let i = 0; i < MAX_ATTEMPTS + 1; i++) f.go();
  const states = f.statuses().map(s => s.state);
  assert.equal(states.filter(s => s === 'pending').length, MAX_ATTEMPTS);
  assert.equal(states.at(-1), 'error');
});

test('dry-run posts nothing and takes no lock; a live lock skips the tick', () => {
  const f = fixture({ prs: [pr(8, '8'.repeat(40))], files: { 8: ['secure/a'] } });
  f.go({ dryRun: true });
  assert.deepEqual(f.statuses(), []);
  assert.equal(f.calls.some(c => c[0] === 'codex'), false);
  mkdirSync(f.p.lock, { recursive: true });
  writeFileSync(join(f.p.lock, 'owner.json'), JSON.stringify({ pid: process.pid }));
  assert.equal(f.go(), 0);
  assert.deepEqual(f.statuses(), []);
});

test('missing config exits 1', () => {
  const home = mkdtempSync(join(tmpdir(), 'risk-review-'));
  assert.equal(tick({ home, env: { XDG_CONFIG_HOME: join(home, 'none') }, run: () => { throw new Error('no'); }, log: () => {} }), 1);
});
