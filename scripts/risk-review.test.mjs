import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { CONTEXT, MAX_ATTEMPTS, appJwt, RISK_FILE, blocking, globToRegExp, parseRiskPaths, paths, prompt, reviewBody, reviewRules, riskyFiles, tick } from './risk-review.mjs';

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

test('review rules come from the AGENTS.md section only', () => {
  assert.equal(reviewRules('# A\n## Code Review Rules\n- money\n- auth\n## Other\nx'), '- money\n- auth');
  assert.equal(reviewRules('## Code Review Rules\nlast'), 'last');
  assert.equal(reviewRules(null), '');
  assert.match(prompt({ diffPath: '/t/pr.diff', risky: ['a'], rules: '- money' }), /target branch\):\n- money$/);
  assert.doesNotMatch(prompt({ diffPath: '/t/pr.diff', risky: ['a'], rules: '' }), /target branch/);
});

// gh·git·codex를 흉내 낸다. 호출 기록을 남기고 PR별 파일 목록과 Codex 결과를 돌려준다.
function fixture({ prs, files, riskText = 'secure/\n', agentsMd = null, app, installed = true, extra = {}, codex = { summary: 'ok', findings: [] }, codexFails = false, head, claude, claudeOut }) {
  const home = mkdtempSync(join(tmpdir(), 'risk-review-'));
  const env = { XDG_CONFIG_HOME: join(home, 'c'), XDG_STATE_HOME: join(home, 's') };
  const p = paths({ home, env });
  mkdirSync(dirname(p.config), { recursive: true });
  writeFileSync(p.config, JSON.stringify({ repos: ['o/r'], ...app ? { app } : {}, ...claude ? { claude } : {} }));
  const calls = [];
  const fail = { status: null };
  const open = { list: prs };
  let fetched;
  const ok = stdout => ({ status: 0, stdout, stderr: '' });
  const notFound = { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
  const tokens = [];
  const opts_ = [];
  const run = (cmd, args, opts = {}) => {
    calls.push([cmd, ...args]);
    if (cmd === 'claude') { opts_.push(opts); return claudeOut === null ? { status: 1, stdout: '', stderr: 'limit' } : ok(JSON.stringify(claudeOut)); }
    const a = args.join(' ');
    if (cmd === 'curl') {
      if (a.includes('/app/installations/42/access_tokens')) return ok('{"token":"ghs_app"}\n201');
      if (a.includes('/installation')) return installed ? ok('{"id":42}\n200') : ok('{}\n404');
    }
    if (cmd === 'gh' && /statuses|reviews/.test(a)) tokens.push(opts.env?.GH_TOKEN ?? null);
    if (cmd === 'gh' && a.includes(`/contents/${RISK_FILE}`)) return riskText === null ? notFound : ok(riskText);
    for (const [file, text] of Object.entries(extra)) if (cmd === 'gh' && a.includes(`/contents/${file}?`)) return text === null ? notFound : ok(text);
    if (cmd === 'gh' && a.includes('/contents/AGENTS.md')) {
      if (fail.agents) return { status: 1, stdout: '', stderr: 'HTTP 502' };
      return agentsMd == null ? notFound : ok(agentsMd);
    }
    if (cmd === 'gh' && a.includes('/pulls?state=open')) {
      return ok(open.list.map(pr => JSON.stringify({ number: pr.number, draft: pr.draft, sha: pr.sha, headRepo: pr.headRepo || 'o/r', base: 'main' })).join('\n'));
    }
    if (cmd === 'gh' && a.includes('/reviews')) return ok(JSON.stringify({ html_url: 'https://x/review' }));
    if (cmd === 'gh' && a.includes('/statuses/')) return fail.status && fail.status(a) ? { status: 1, stdout: '', stderr: 'HTTP 502' } : ok('{}');
    if (cmd === 'gh' && args[0] === 'repo') { mkdirSync(join(args[3], '.git'), { recursive: true }); return ok(''); }
    if (cmd === 'git' && args.includes('fetch')) { fetched = Number(a.match(/refs\/pull\/(\d+)\/head/)[1]); return ok(''); }
    if (cmd === 'git' && args.includes('rev-parse')) return ok(`${head ?? prs.find(pr => pr.number === fetched).sha}\n`);
    if (cmd === 'git' && args.includes('merge-base')) return ok(`${'b'.repeat(40)}\n`);
    if (cmd === 'git' && args.includes('--name-only')) return ok(`${files[fetched].join('\0')}\0`);
    if (cmd === 'git' && args.includes('diff')) return ok('diff --git a/x b/x\n');
    if (cmd === 'git') return ok('');
    if (cmd === 'codex') {
      if (codexFails) return { status: 1, stdout: '', stderr: 'usage limit' };
      writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify(codex));
      return ok('');
    }
    throw new Error(`unexpected ${cmd} ${a}`);
  };
  const statuses = () => calls.filter(c => c.join(' ').includes('/statuses/'))
    .map(c => ({ state: c.find(x => x.startsWith('state=')).slice(6), context: c.find(x => x.startsWith('context=')).slice(8) }));
  const count = cmd => calls.filter(c => c[0] === cmd || c.join(' ').includes(cmd)).length;
  return { p, calls, opts: opts_, fail, open, tokens, statuses, count, state: () => JSON.parse(readFileSync(p.stateFile, 'utf8')),
    setApp: a => writeFileSync(p.config, JSON.stringify({ repos: ['o/r'], app: a })),
    go: (o = {}) => tick({ home, env, run, log: () => {}, ...o }) };
}
const pr = (number, sha, extra = {}) => ({ number, draft: false, sha, ...extra });

test('a PR without risk paths gets success once, without running Codex', () => {
  const f = fixture({ prs: [pr(1, '1'.repeat(40))], files: { 1: ['README.md'] } });
  assert.equal(f.go(), 0);
  assert.deepEqual(f.statuses(), [{ state: 'success', context: CONTEXT }]);
  assert.equal(f.count('codex'), 0);
  f.calls.length = 0;
  assert.equal(f.go(), 0);
  assert.equal(f.count('fetch'), 0, '같은 SHA는 다시 보지 않음');
});

test('a risky PR is reviewed read-only with the diff file and base review rules, and blocked on P1', () => {
  const f = fixture({ prs: [pr(2, '2'.repeat(40))], files: { 2: ['secure/key.ts'] }, agentsMd: '## Code Review Rules\n- 결제 금액\n',
    codex: { summary: 's', findings: [{ severity: 'P1', file: 'secure/key.ts', line: 3, title: 't', detail: 'd' }] } });
  assert.equal(f.go(), 0);
  assert.deepEqual(f.statuses().map(s => s.state), ['pending', 'failure']);
  const codex = f.calls.find(c => c[0] === 'codex');
  assert.deepEqual(codex.slice(1, 4), ['exec', '-s', 'read-only']);
  assert.ok(codex.includes('project_doc_max_bytes=0'), 'PR의 AGENTS.md를 읽지 않음');
  assert.match(codex.at(-1), /pr\.diff/);
  assert.match(codex.at(-1), /- 결제 금액/);
  assert.ok(f.calls.some(c => c.join(' ').includes('event=COMMENT')));
  assert.equal(f.state()[`o/r@main@${'2'.repeat(40)}`].result, 'block');
});

test('renames count as delete+add so moving a file out of a risk path is risky', () => {
  const f = fixture({ prs: [pr(3, '3'.repeat(40))], files: { 3: ['public/key.ts', 'secure/key.ts'] } });
  f.go();
  assert.ok(f.calls.some(c => c[0] === 'git' && c.includes('--name-only') && c.includes('--no-renames') && c.includes('-z')));
  assert.deepEqual(f.statuses().map(s => s.state), ['pending', 'success']);
});

test('non-ASCII file names match risk paths', () => {
  const f = fixture({ prs: [pr(14, '1'.repeat(39) + '4')], files: { 14: ['secure/결제.ts'] } });
  f.go();
  assert.deepEqual(f.statuses().map(s => s.state), ['pending', 'success']);
  assert.equal(f.count('codex'), 1);
});

test('git failures while preparing the review do not count as review attempts', () => {
  const f = fixture({ prs: [pr(15, '1'.repeat(39) + '5')], files: { 15: ['secure/a'] }, agentsMd: undefined });
  f.fail.agents = true;
  for (let i = 0; i < MAX_ATTEMPTS + 1; i++) assert.equal(f.go(), 1);
  assert.equal(f.count('codex'), 0);
  assert.equal(f.statuses().filter(s => s.state === 'error').length, 0);
  f.fail.agents = false;
  assert.equal(f.go(), 0);
  assert.equal(f.count('codex'), 1);
});

test('drafts, forks and repos without a risk list get no status', () => {
  const f = fixture({ prs: [pr(4, '4'.repeat(40), { draft: true }), pr(5, '5'.repeat(40), { headRepo: 'x/r' })], files: { 4: ['secure/a'], 5: ['secure/a'] } });
  f.go();
  assert.deepEqual(f.statuses(), []);
  const g = fixture({ prs: [pr(6, '6'.repeat(40))], files: { 6: ['secure/a'] }, riskText: null });
  assert.equal(g.go(), 0);
  assert.deepEqual(g.statuses(), []);
});

test('a push after listing skips the old SHA without a status', () => {
  const f = fixture({ prs: [pr(7, '7'.repeat(40))], files: { 7: ['secure/a'] }, head: 'f'.repeat(40) });
  assert.equal(f.go(), 0);
  assert.deepEqual(f.statuses(), []);
  assert.equal(f.count('codex'), 0);
});

test('Codex failures retry on the next tick and end in error after the limit', () => {
  const f = fixture({ prs: [pr(8, '8'.repeat(40))], files: { 8: ['secure/a'] }, codexFails: true });
  for (let i = 0; i < MAX_ATTEMPTS + 1; i++) f.go();
  const states = f.statuses().map(s => s.state);
  assert.equal(f.count('codex'), MAX_ATTEMPTS);
  assert.equal(states.at(-1), 'error');
});

test('a failed final status is retried without re-running Codex or re-posting the review', () => {
  const f = fixture({ prs: [pr(9, '9'.repeat(40))], files: { 9: ['secure/a'] } });
  f.fail.status = a => !a.includes('state=pending');
  assert.equal(f.go(), 1);
  assert.equal(f.state()[`o/r@main@${'9'.repeat(40)}`].result, 'pass', '리뷰 결과는 저장');
  assert.equal(f.state()[`o/r@main@${'9'.repeat(40)}`].done, undefined);
  f.fail.status = null;
  assert.equal(f.go(), 0);
  assert.equal(f.count('codex'), 1);
  assert.equal(f.count('/reviews'), 1);
  assert.deepEqual(f.statuses().map(s => s.state), ['pending', 'success', 'success']);
  assert.equal(f.state()[`o/r@main@${'9'.repeat(40)}`].done, true);
});

test('GitHub failures before the review do not count as review attempts', () => {
  const f = fixture({ prs: [pr(10, 'a'.repeat(40))], files: { 10: ['secure/a'] } });
  f.fail.status = () => true;
  for (let i = 0; i < MAX_ATTEMPTS + 1; i++) assert.equal(f.go(), 1);
  assert.equal(f.count('codex'), 0);
  f.fail.status = null;
  assert.equal(f.go(), 0);
  assert.equal(f.count('codex'), 1);
});

test('closed PRs drop out of the state, and dry-run posts nothing', () => {
  const f = fixture({ prs: [pr(12, 'd'.repeat(40))], files: { 12: ['README.md'] } });
  f.go();
  assert.ok(f.state()[`o/r@main@${'d'.repeat(40)}`]);
  f.open.list = [];
  f.go();
  assert.deepEqual(f.state(), {});
  const g = fixture({ prs: [pr(13, 'e'.repeat(40))], files: { 13: ['secure/a'] } });
  g.go({ dryRun: true });
  assert.deepEqual(g.statuses(), []);
  assert.equal(g.count('codex'), 0);
});

test('missing config exits 1', () => {
  const home = mkdtempSync(join(tmpdir(), 'risk-review-'));
  assert.equal(tick({ home, env: { XDG_CONFIG_HOME: join(home, 'none') }, run: () => { throw new Error('no'); }, log: () => {} }), 1);
});

test('App JWT is RS256 signed with the App ID as issuer', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwt = appJwt({ appId: 7, key: privateKey.export({ type: 'pkcs1', format: 'pem' }), now: () => 1_000_000_000_000 });
  const [h, b, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(b, 'base64url')), { iat: 1_000_000_000 - 60, exp: 1_000_000_000 + 540, iss: '7' });
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, sig, 'base64url'));
});

test('with an installed App, statuses and reviews are posted with the installation token', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const dir = mkdtempSync(join(tmpdir(), 'risk-review-key-'));
  writeFileSync(join(dir, 'key.pem'), privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const f = fixture({ prs: [pr(20, '2'.repeat(39) + '0')], files: { 20: ['secure/a'] }, app: { id: 7, keyFile: join(dir, 'key.pem') } });
  assert.equal(f.go(), 0);
  assert.deepEqual(f.tokens, ['ghs_app', 'ghs_app', 'ghs_app'], 'pending·review·final 모두 App 토큰');
  assert.ok(f.calls.find(c => c[0] === 'curl').some(x => /^Authorization: Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(x)));
  const g = fixture({ prs: [pr(21, '2'.repeat(39) + '1')], files: { 21: ['README.md'] }, app: { id: 7, keyFile: join(dir, 'key.pem') }, installed: false });
  assert.equal(g.go(), 0);
  assert.deepEqual(g.tokens, [null], '설치 안 된 저장소는 gh 로그인');
  const h = fixture({ prs: [pr(22, '2'.repeat(39) + '2')], files: { 22: ['README.md'] }, app: { id: 7, keyFile: join(dir, 'missing.pem') } });
  assert.equal(h.go(), 1);
  assert.deepEqual(h.statuses(), [], '키를 못 읽으면 gh 로그인으로 대신 올리지 않음');
});

test('include pulls paths from a file on the target branch, and the included file itself is risky', () => {
  const f = fixture({ prs: [pr(30, '3'.repeat(39) + '0'), pr(31, '3'.repeat(39) + '1'), pr(32, '3'.repeat(39) + '2')],
    files: { 30: ['docs/evidence.txt'], 31: ['tests/contract.test.ts'], 32: ['README.md'] },
    riskText: 'secure/\ninclude docs/evidence.txt\n', extra: { 'docs/evidence.txt': '# 증거\ntests/contract.test.ts\ninclude nested.txt\n' } });
  assert.equal(f.go(), 0);
  assert.equal(f.count('codex'), 2, '포함 파일 변경과 포함된 경로 변경');
  assert.equal(f.calls.some(c => c.join(' ').includes('nested.txt')), false, '한 단계만 펼침');
  const g = fixture({ prs: [pr(33, '3'.repeat(39) + '3')], files: { 33: ['README.md'] }, riskText: 'include missing.txt\n', extra: { 'missing.txt': null } });
  assert.equal(g.go(), 1);
  assert.deepEqual(g.statuses(), []);
});

test('switching to the App re-posts stored verdicts under the App without re-reviewing', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const dir = mkdtempSync(join(tmpdir(), 'risk-review-key-'));
  writeFileSync(join(dir, 'key.pem'), privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const f = fixture({ prs: [pr(40, '4'.repeat(39) + '0'), pr(41, '4'.repeat(39) + '1')], files: { 40: ['secure/a'], 41: ['README.md'] } });
  f.go();
  assert.equal(f.count('codex'), 1);
  f.setApp({ id: 7, keyFile: join(dir, 'key.pem') });
  f.tokens.length = 0;
  assert.equal(f.go(), 0);
  assert.equal(f.count('codex'), 1, '다시 리뷰하지 않음');
  assert.equal(f.count('/reviews'), 1, '코멘트도 다시 달지 않음');
  assert.deepEqual(f.tokens, ['ghs_app', 'ghs_app'], '두 PR의 최종 상태를 App으로 다시 올림');
  assert.ok(f.calls.filter(c => c.includes('--name-only')).length >= 3, '위험 경로 없음 판정은 지금 목록으로 다시 계산');
  assert.ok(Object.values(f.state()).every(e => e.by === 'app:7'));
  f.tokens.length = 0;
  f.go();
  assert.deepEqual(f.tokens, [], '그 뒤로는 건너뜀');
});

test('the installation token is refreshed after 50 minutes', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const dir = mkdtempSync(join(tmpdir(), 'risk-review-key-'));
  writeFileSync(join(dir, 'key.pem'), privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const f = fixture({ prs: [pr(50, '5'.repeat(39) + '0'), pr(51, '5'.repeat(39) + '1')], files: { 50: ['secure/a'], 51: ['secure/b'] },
    app: { id: 7, keyFile: join(dir, 'key.pem') } });
  let t = 0;
  // 한 번 부를 때마다 20분이 지난다고 본다.
  assert.equal(f.go({ now: () => (t += 20 * 60 * 1000) }), 0);
  assert.ok(f.calls.filter(c => c[0] === 'curl' && c.at(-1).includes('access_tokens')).length >= 2);
});

test('include paths may contain spaces, and legacy failed records re-post error without re-reviewing', () => {
  const f = fixture({ prs: [pr(60, '6'.repeat(39) + '0')], files: { 60: ['docs/my list.txt'] },
    riskText: 'include docs/my list.txt\n', extra: { 'docs/my%20list.txt': 'x/\n' } });
  f.go();
  assert.equal(f.count('codex'), 1, '포함 파일 자체 변경은 위험 경로');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const dir = mkdtempSync(join(tmpdir(), 'risk-review-key-'));
  writeFileSync(join(dir, 'key.pem'), privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const g = fixture({ prs: [pr(61, '6'.repeat(39) + '1')], files: { 61: ['secure/a'] } });
  mkdirSync(g.p.state, { recursive: true });
  writeFileSync(g.p.stateFile, JSON.stringify({ [`o/r@main@${'6'.repeat(39)}1`]: { done: true, attempts: MAX_ATTEMPTS, at: new Date().toISOString() } }));
  g.setApp({ id: 7, keyFile: join(dir, 'key.pem') });
  assert.equal(g.go(), 0);
  assert.equal(g.count('codex'), 0);
  assert.deepEqual(g.statuses().map(s => s.state), ['error']);
});

test('a not-risky verdict is re-judged when the risk list changes, including legacy records without a list', () => {
  const sha = '7'.repeat(39) + '0';
  const f = fixture({ prs: [pr(70, sha)], files: { 70: ['docs/a.md'] } });
  mkdirSync(f.p.state, { recursive: true });
  writeFileSync(f.p.stateFile, JSON.stringify({ [`o/r@main@${sha}`]: { result: 'not-risky', done: true, by: 'gh', at: new Date().toISOString() } }));
  f.go();
  assert.equal(f.count('--name-only'), 1, '목록 기록 없는 예전 판정은 다시 계산');
  f.calls.length = 0;
  f.go();
  assert.equal(f.count('--name-only'), 0, '같은 목록이면 재사용');
});

test('when Codex fails, a configured Claude fallback reviews outside the checkout with read-only tools', () => {
  const finding = { severity: 'P1', file: 'secure/a', line: 3, title: 'leak', detail: 'token printed' };
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  const f = fixture({ prs: [pr(80, '8'.repeat(39) + '0')], files: { 80: ['secure/a'] }, codexFails: true,
    claude: { configDir: '~/.claude-x' }, claudeOut: { is_error: false, structured_output: { summary: 's', findings: [finding] } } });
  assert.equal(f.go(), 0);
  assert.deepEqual(f.statuses().map(s => s.state), ['pending', 'failure']);
  const c = f.calls.find(c => c[0] === 'claude');
  assert.equal(c[c.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.ok(c.includes('--setting-sources') && !c.includes('--bare'), '구독 로그인, 사용자 설정만');
  const wt = c[c.indexOf('--add-dir') + 1];
  const cwd = f.opts[0].cwd;
  assert.ok(!cwd.startsWith(wt) && !wt.startsWith(cwd), 'checkout과 나란한 폴더에서 실행');
  assert.equal(f.opts[0].env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, '0');
  assert.equal('ANTHROPIC_API_KEY' in f.opts[0].env, false, '구독 로그인만');
  delete process.env.ANTHROPIC_API_KEY;
  assert.ok(c.at(-1).includes(join(cwd, 'pr.diff')), 'diff는 작업 폴더에 복사');
  assert.ok(f.opts[0].env.CLAUDE_CONFIG_DIR.endsWith('/.claude-x') && !f.opts[0].env.CLAUDE_CONFIG_DIR.startsWith('~'));
  const body = f.calls.find(c => c.join(' ').includes('/reviews')).find(x => x.startsWith('body='));
  assert.ok(body.includes('이 기기의 Claude 읽기 전용 리뷰'));
  const g = fixture({ prs: [pr(81, '8'.repeat(39) + '1')], files: { 81: ['secure/a'] }, codexFails: true, claude: {}, claudeOut: null });
  assert.equal(g.go(), 1);
  assert.equal(g.state()[`o/r@main@${'8'.repeat(39)}1`].attempts, 1, '둘 다 실패하면 한 번으로 센다');
  const h = fixture({ prs: [pr(82, '8'.repeat(39) + '2')], files: { 82: ['secure/a'] }, codexFails: true });
  h.go();
  assert.equal(h.count('claude'), 0, '설정이 없으면 예비를 쓰지 않음');
});
