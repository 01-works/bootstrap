import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, statSync, symlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sanitizeAgent, serializeSnapshot, parseOptions, parseStatus, extractTranscript, collect, inspectGit, planMarkdown, supervisorReferences, collectSupervisors } from './scan.mjs';
const observation = (kind, data) => ({ serverId: 'srv_fixture', observedAt: new Date().toISOString(), scope: kind === 'live' ? 'listed_agents' : kind === 'terminals' && data.observations ? 'cwd' : 'all', ...(kind === 'live' ? { agents: data } : kind === 'pending' ? { permissions: data } : data) });
const oldWorkspace = { createdAt: '2026-01-01', updatedAt: '2026-01-01' };

test('allowlisted agent fields and strings never emit credentials or unknown objects', () => {
  const raw = { id: 'fake', cwd: '/fake', title: 'Bearer fake-sensitive-value', config: { token: 'private' }, runtimeInfo: { secret: 'private' }, launchEnv: { SECRET: 'private' }, unknown: 'private', labels: { role: 'x'.repeat(1000), token: 'Bearer example-token' }, persistence: { sessionId: 'fake-session', metadata: { token: 'private' } } };
  const a = serializeSnapshot(sanitizeAgent(raw)), json = JSON.stringify(a);
  assert.doesNotMatch(json, /Bearer |"config"|runtimeInfo|launchEnv|persistence|private/); assert.equal(a.labels.role.length, 512);
});
test('#78 collects supervisor discovery labels without exposing credential-like values', () => {
  const labels = { 'yw.supervisor': 'owner-example', 'yw.role': 'builder', 'yw.task': 'Bearer fake-sensitive-value', 'yw.token': 'secret' };
  assert.deepEqual(serializeSnapshot(sanitizeAgent({ labels })).labels, {
    'yw.supervisor': 'owner-example', 'yw.role': 'builder', 'yw.task': '[REDACTED]',
  });
});
test('CLI input contracts validate age and unknown options', () => {
  assert.deepEqual(parseOptions(['--live', '/fake/live.json', '--pending', '/fake/pending.json', '--gh']).gh, true);
  assert.throws(() => parseOptions(['--min-age-hours', '-1'])); assert.throws(() => parseOptions(['--delete'])); assert.throws(() => parseOptions(['--out']));
});
test('porcelain parser handles rename source paths, embedded newlines and ignored entries', () => {
  const text = '1 M. N... 100644 100644 100644 abc abc file\0' + '2 R. N... 100644 100644 100644 abc abc R100 new\0? source-name\0? untracked\nname\0! node_modules/\0';
  assert.deepEqual(parseStatus(text), { dirtyCount: 2, untrackedCount: 1, ignoredCount: 1, ignoredPaths: ['node_modules/'] });
});
test('#78 ignored paths beyond the preview limit are retained for review', () => {
  const paths = [...Array.from({ length: 30 }, (_, i) => `build/output-${i}`), 'build/.env'];
  const status = parseStatus(paths.map(path => `! ${path}\0`).join(''));
  assert.equal(status.ignoredCount, 31);
  assert.deepEqual(status.ignoredPaths, paths);
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
  const plan = planMarkdown({ ...fixture, meta: { ...fixture.meta, gaps: [] },
    orphans: [{ path: '/fake/orphan', git: status }],
    classification: { orphans: [{ id: '/fake/orphan', verdict: 'review', hold: ['data'], reasons: ['ignored_present'] }] },
  });
  assert.match(plan, /ignored:31.*미리보기, 전체 목록은 scan.json/);
});

test('#78 detached HEAD observes associated PRs and proves preservation independently', async () => {
  const { classify } = await import('./classify.mjs');
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-detached-'));
  const repo = join(dir, 'repo'), tree = join(dir, 'detached'), bin = join(dir, 'bin');
  const git = (...args) => {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const oldPath = process.env.PATH;
  try {
    mkdirSync(repo); mkdirSync(bin);
    git('init', '-b', 'main');
    git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'remote.origin.url', 'https://github.com/example/project.git');
    writeFileSync(join(repo, '.gitignore'), '/build/\n');
    git('add', '.gitignore'); git('commit', '-m', 'fixture');
    const sha = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', sha);
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    git('worktree', 'add', '--detach', tree);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh
[ "$*" = "api --hostname github.com --paginate --slurp repos/example/project/commits/${sha}/pulls?per_page=100" ] || exit 2
cat ../pr-fixture.json
`, { mode: 0o700 });
    process.env.PATH = `${bin}:${oldPath}`;
    const inspect = () => inspectGit(tree, { gh: true }, [], new Map());
    const judge = git => classify({ ...fixture, orphans: [{
      path: tree, git, modifiedAt: '2026-01-01', checks: { ...fixture.fixtureChecks, prs: git.prCheck },
    }] }).orphans[0];
    const reply = data => writeFileSync(join(dir, 'pr-fixture.json'), JSON.stringify(data));
    reply([[]]);
    const closed = inspect();
    assert.equal(closed.prCheck, 'confirmed_none');
    assert.ok(closed.reachableRefs.includes('refs/heads/main'));
    assert.equal(judge(closed).verdict, 'batch_candidate', JSON.stringify(judge(closed).reasons));
    reply([[], [{ number: 1, state: 'open', head: { sha } }]]);
    const open = inspect();
    assert.equal(open.prCheck, 'present');
    assert.ok(judge(open).reasons.includes('open pull request'));
    reply([[], [{ number: 2 }]]);
    const unchecked = inspect();
    assert.equal(unchecked.prCheck, 'unchecked');
    assert.ok(judge(unchecked).reasons.includes('prs:unchecked'));
    reply([[{ number: 3, state: 'closed', head: { sha }, merged_at: '2026-01-02' }]]);
    const merged = inspect();
    assert.equal(merged.prs[0].state, 'MERGED');
    assert.ok(judge({ ...merged, reachableRefs: [] }).reasons.includes('HEAD preservation not proven'));

    mkdirSync(join(tree, 'build'));
    writeFileSync(join(tree, 'build/output'), 'generated');
    writeFileSync(join(tree, 'build/.env'), 'fixture');
    const withIgnored = inspect();
    assert.deepEqual(withIgnored.ignoredPaths, ['build/']);
    assert.ok(judge(withIgnored).reasons.includes('ignored_present'));
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
test('provider transcript extraction ignores tool results and reasoning, caps body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-transcript-'));
  try {
    const claude = join(dir, 'claude.jsonl');
    writeFileSync(claude, [
      { type: 'user', timestamp: '2026-01-01', message: { role: 'user', content: [{ type: 'text', text: 'request' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'x'.repeat(700) }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'private tool result' }] } },
    ].map(x => JSON.stringify(x)).join('\n'));
    const c = serializeSnapshot(await extractTranscript(claude, 'claude')); assert.equal(c.user.text, 'request'); assert.equal(c.assistant.text.length, 600); assert.equal(c.assistant.truncated, true); assert.doesNotMatch(JSON.stringify(c), /private/);
    const codex = join(dir, 'codex.jsonl');
    writeFileSync(codex, [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'codex request' }] } },
      { type: 'response_item', payload: { type: 'reasoning', content: [{ type: 'text', text: 'private' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'result' }] } },
    ].map(x => JSON.stringify(x)).join('\n'));
    const cdx = await extractTranscript(codex, 'codex'); assert.equal(cdx.user.text, 'codex request'); assert.equal(cdx.assistant.text, 'result'); assert.doesNotMatch(JSON.stringify(cdx), /private/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('collector records malformed schemas and strips live permission payload', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-fixture-'));
  try {
    mkdirSync(join(dir, 'agents/fake'), { recursive: true }); mkdirSync(join(dir, 'projects')); mkdirSync(join(dir, 'schedules')); mkdirSync(join(dir, 'worktrees'));
    writeFileSync(join(dir, 'agents/fake/one.json'), JSON.stringify({ id: 'fake-agent', cwd: '/fake/missing-directory', lastStatus: 'closed', labels: {}, config: { token: 'Bearer private-token' } }));
    writeFileSync(join(dir, 'agents/fake/bad.json'), '{');
    writeFileSync(join(dir, 'projects/workspaces.json'), '{}'); writeFileSync(join(dir, 'projects/projects.json'), '[]'); writeFileSync(join(dir, 'finish-subscriptions.json'), '[]');
    writeFileSync(join(dir, 'schedules/one.json'), JSON.stringify({ id: 'schedule', status: 'active', target: { type: 'new-agent', config: { cwd: '/fake/scheduled', prompt: 'private' } }, prompt: 'private' }));
    writeFileSync(join(dir, 'server-id'), 'srv_fixture');
    const live = join(dir, 'live.json'), pending = join(dir, 'pending.json');
    writeFileSync(live, JSON.stringify(observation('live', { 'fake-agent': { status: 'idle', pendingPermissions: [{ token: 'Bearer private-token' }] } }))); writeFileSync(pending, JSON.stringify(observation('pending', [{ agentId: 'fake-agent', kind: 'question', prompt: 'private' }])));
    const snapshot = await collect({ paseoHome: dir, paseoInfoPlist: join(dir, 'missing.plist'), live, pending, minAgeHours: 72 });
    assert.equal(snapshot.agents[0].pendingCount, 1); assert.equal(snapshot.agents[0].statusSource, 'live'); assert.equal(snapshot.classification.agents[0].work, 'waiting_user');
    assert.ok(snapshot.meta.gaps.some(g => g.reason === 'invalid-json')); assert.ok(snapshot.meta.gaps.some(g => g.reason === 'expected-array'));
    assert.equal(snapshot.schedules[0].cwd, '/fake/scheduled'); assert.doesNotMatch(JSON.stringify(snapshot), /Bearer |"config"|private-token|"prompt"/);
    const out = join(dir, 'out');
    const script = new URL('./scan.mjs', import.meta.url).pathname;
    const args = [script, '--paseo-home', dir, '--out', out];
    const env = { ...process.env, PASEO_HOME: dir, PASEO_AGENT_ID: '', PASEO_AGENT_CWD: dir };
    const child = spawnSync(process.execPath, args, { encoding: 'utf8', env }); assert.equal(child.status, 0, child.stderr);
    assert.equal(statSync(out).mode & 0o777, 0o700); assert.equal(statSync(join(out, 'scan.json')).mode & 0o777, 0o600); assert.equal(statSync(join(out, 'plan-draft.md')).mode & 0o777, 0o600);
    assert.notEqual(spawnSync(process.execPath, args, { env }).status, 0, 'never overwrite original scan');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('collector source restricts subprocesses to read commands, classifier has no I/O', () => {
  const source = readFileSync(new URL('./scan.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(?:rmSync|unlink|execSync|execFile|fetch)\s*\(|worktree[ '\",]+(?:remove|prune)|spawn(?:Sync)?\(['"]paseo|['"](?:kill|cancel|send|archive)['"]/);
  for (const match of source.matchAll(/run\('([^']+)'/g)) assert.ok(['git', 'gh'].includes(match[1]));
  assert.match(source, /GIT_OPTIONAL_LOCKS: '0'/);
  const classifier = readFileSync(new URL('./classify.mjs', import.meta.url), 'utf8'); assert.doesNotMatch(classifier, /\bimport\b|node:|\b(?:process|require|fetch)\b/);
});

test('real Git checks distinguish nested directories, broken gitdir, ignored data, detached refs and dirt', async () => {
  const { inspectGit } = await import('./scan.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-git-'));
  const git = (...args) => { const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1' } }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  try {
    git('init', '-b', 'main'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'Fixture');
    writeFileSync(join(dir, '.gitignore'), 'ignored/\n'); writeFileSync(join(dir, 'tracked'), 'fixture'); git('add', '.'); git('commit', '-m', 'fixture');
    git('remote', 'add', 'origin', 'https://github.com/fake-owner/fake-project.git'); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    mkdirSync(join(dir, 'ignored')); writeFileSync(join(dir, 'ignored/data'), 'fixture'); mkdirSync(join(dir, 'nested'));
    const gaps = [], good = inspectGit(dir, {}, gaps, new Map());
    assert.equal(good.registered, true); assert.equal(good.dirtyCount, 0); assert.equal(good.ignoredCount, 1); assert.equal(good.mergedIntoDefault, true); assert.deepEqual(good.errors, []); assert.equal(good.prCheck, 'unchecked');
    assert.equal(inspectGit(join(dir, 'nested'), {}, gaps, new Map()).kind, 'nested');
    const broken = join(dir, 'broken'); mkdirSync(broken); writeFileSync(join(broken, '.git'), 'gitdir: /fake/missing-gitdir'); assert.equal(inspectGit(broken, {}, gaps, new Map()).kind, 'broken');
    git('checkout', '--detach'); const detached = inspectGit(dir, {}, gaps, new Map()); assert.equal(detached.detached, true); assert.ok(detached.reachableRefs.includes('refs/heads/main'));
    writeFileSync(join(dir, 'tracked'), 'changed'); writeFileSync(join(dir, 'new-file'), 'fixture'); const dirty = inspectGit(dir, {}, gaps, new Map()); assert.equal(dirty.dirtyCount, 1); assert.equal(dirty.untrackedCount, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('large ignored trees stay bounded in scan output while counts and the ignored hold stay exact', async () => {
  const { classify } = await import('./classify.mjs');
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-ignored-scale-'));
  const git = (...args) => { const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  try {
    git('init', '-b', 'main'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'Fixture');
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n'); writeFileSync(join(dir, 'tracked'), 'fixture'); git('add', '.'); git('commit', '-m', 'fixture');
    for (let p = 0; p < 200; p++) { const pkg = join(dir, 'node_modules', `package-${p}`); mkdirSync(pkg, { recursive: true }); for (let f = 0; f < 10; f++) writeFileSync(join(pkg, `file-${f}.js`), ''); }
    mkdirSync(join(dir, 'new-dir')); for (const name of ['a', 'b', 'c']) writeFileSync(join(dir, 'new-dir', name), 'fixture');
    writeFileSync(join(dir, 'tracked'), 'changed');
    const result = inspectGit(dir, {}, [], new Map());
    assert.ok(!result.errors.some(e => e.command === 'status'), JSON.stringify(result.errors));
    assert.deepEqual([result.dirtyCount, result.untrackedCount, result.ignoredCount, result.ignoredPaths], [1, 3, 1, ['node_modules/']]);
    assert.ok(JSON.stringify(serializeSnapshot({ orphans: [{ path: dir, git: result }] })).length < 10000);
    const judged = classify({ ...fixture, orphans: [{ path: dir, git: result, modifiedAt: '2026-01-01', checks: fixture.fixtureChecks }] }).orphans[0];
    assert.ok(judged.reasons.includes('ignored_present'), JSON.stringify(judged.reasons));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('a change seen only by the ignored status query holds the worktree instead of passing it as clean', async () => {
  const { classify } = await import('./classify.mjs');
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-status-race-'));
  const repo = join(dir, 'repo'), bin = join(dir, 'bin'), realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const git = (...args) => { const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const oldPath = process.env.PATH;
  try {
    mkdirSync(repo); mkdirSync(bin);
    git('init', '-b', 'main'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'Fixture');
    git('config', 'remote.origin.url', 'https://github.com/example/project.git');
    writeFileSync(join(repo, 'tracked'), 'fixture'); git('add', '.'); git('commit', '-m', 'fixture');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD'); git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    writeFileSync(join(bin, 'git'), `#!/bin/sh
case "$*" in
  *" status --porcelain=v2 -z --untracked-files=all") exit 0 ;;
  *" status --ignored=traditional --porcelain=v2 -z --untracked-files=normal") printf '? report.txt\\0'; exit 0 ;;
esac
exec "${realGit}" "$@"
`, { mode: 0o700 });
    process.env.PATH = `${bin}:${oldPath}`;
    const result = inspectGit(repo, {}, [], new Map());
    assert.deepEqual(result.errors, [{ command: 'status', code: 'changed-between-queries' }]);
    const judged = classify({ ...fixture, orphans: [{ path: repo, git: result, modifiedAt: '2026-01-01', checks: fixture.fixtureChecks }] }).orphans[0];
    assert.notEqual(judged.verdict, 'batch_candidate');
    assert.ok(judged.reasons.includes('git information unavailable or incomplete'), JSON.stringify(judged.reasons));
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
test('P1 label allowlist drops opaque credentials and unknown keys without emitting their names', () => {
  const labels = { api_key: 'opaque_fixture_credential_0123456789', AUTH_HEADER: 'opaque-fixture', 'custom-token': 'opaque-fixture', arbitrary: 'unapproved', role: 'builder', 'paseo.parent-agent-id': 'fake-parent', issue: '123' };
  const a = sanitizeAgent({ id: 'fake', labels });
  assert.deepEqual(a.labels, { role: 'builder', 'paseo.parent-agent-id': 'fake-parent', issue: '123' }); assert.equal(a.droppedLabelCount, 4);
  assert.doesNotMatch(JSON.stringify(a), /opaque|api_key|AUTH_HEADER|custom-token|arbitrary/);
});
test('P2 transcript source hides path and native session ID; only response after last request is paired', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-pair-'));
  try {
    const file = join(dir, '11111111-1111-4111-8111-111111111111.jsonl');
    const message = (role, text, timestamp) => ({ type: role, timestamp, message: { role, content: text } });
    writeFileSync(file, [message('user', 'old request', '2026-01-01T00:00:00Z'), message('assistant', 'old answer', '2026-01-01T00:01:00Z'), message('user', 'new request', '2026-01-01T00:02:00Z')].map(JSON.stringify).join('\n'));
    let result = await extractTranscript(file, 'claude', 'zerosub-home');
    assert.equal(result.source, 'claude:zerosub-home'); assert.equal(result.user.text, 'new request'); assert.equal(result.assistant, null); assert.equal(result.pairUncertain, true); assert.doesNotMatch(JSON.stringify(result), /11111111|cleanup-pair|\.jsonl/);
    writeFileSync(file, [message('user', 'request', '2026-01-01T00:02:00Z'), message('assistant', 'out of order', '2026-01-01T00:01:00Z')].map(JSON.stringify).join('\n'));
    result = await extractTranscript(file, 'claude'); assert.equal(result.assistant, null); assert.equal(result.pairUncertain, true);
    writeFileSync(file, [message('user', 'request', '2026-01-01T00:02:00Z'), message('assistant', 'new answer', '2026-01-01T00:03:00Z')].map(JSON.stringify).join('\n'));
    result = await extractTranscript(file, 'claude'); assert.equal(result.assistant.text, 'new answer'); assert.equal(result.pairUncertain, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('P2 supervisor header variants resolve owner; absent header produces a scoped gap', async () => {
  const { collectSupervisors } = await import('./scan.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-owner-')), owner = '11111111-1111-4111-8111-111111111111', member = '22222222-2222-4222-8222-222222222222';
  try {
    const headers = ['감독:', '감독자:', '현재 소유 감독:', '소유 감독:', '- 감독:', 'owner:', 'supervisor:'];
    for (let i = 0; i < headers.length; i++) { const target = join(dir, 'yw-supervisor', `fake-${i}`); mkdirSync(target, { recursive: true }); writeFileSync(join(target, 'tasks.md'), `${headers[i]} ${owner}\nworker ${member}`); }
    const unknown = join(dir, 'yw-supervisor/unknown'); mkdirSync(unknown); writeFileSync(join(unknown, 'tasks.md'), `worker ${member}\n/tmp/fake/.paseo/worktrees/project/orphan`);
    const gaps = [], records = collectSupervisors(dir, gaps);
    for (const r of records.filter(r => r.directory !== 'unknown')) assert.deepEqual(r.ownerIds, [owner]);
    assert.equal(gaps.length, 1); assert.equal(gaps[0].reason, 'supervisor_owner_unknown'); assert.deepEqual(gaps[0].scope.agentIds, [member]); assert.deepEqual(gaps[0].scope.paths, ['/tmp/fake/.paseo/worktrees/project/orphan']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('chief log.md references do not create supervisor scope; tasks.md references do', async () => {
  const { collectSupervisors } = await import('./scan.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-chief-log-')), owner = '11111111-1111-4111-8111-111111111111', current = '22222222-2222-4222-8222-222222222222', closed = '33333333-3333-4333-8333-333333333333';
  try {
    const target = join(dir, 'yw-supervisor', `${owner}-chief`); mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'tasks.md'), `감독: claude/fake ${owner} @ srv_fake\n상태: 진행\n| lane | ${current} |`);
    writeFileSync(join(target, 'log.md'), `- 완료 판정 ${closed} wks_closedlane`);
    const gaps = [], [record] = collectSupervisors(dir, gaps);
    assert.equal(record.chief, true); assert.deepEqual(record.ownerIds, [owner]);
    assert.ok(record.agentIds.includes(current)); assert.ok(!record.agentIds.includes(closed)); assert.ok(!record.workspaceIds.includes('wks_closedlane'));
    assert.equal(gaps.length, 0);
    const { classify } = await import('./classify.mjs');
    const base = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
    const agent = id => ({ ...structuredClone(base.fixtureAgent), id });
    const result = classify({ ...structuredClone(base), agents: [agent(current), agent(closed)], supervisors: [record] });
    const hold = id => result.agents.find(r => r.id === id).hold;
    assert.ok(hold(current).includes('supervisor_scope')); assert.ok(!hold(closed).includes('supervisor_scope'));
    writeFileSync(join(target, 'tasks.md'), `감독: claude/fake ${owner} @ srv_fake\n| lane | 44444444 |`);
    assert.ok(!collectSupervisors(dir, []).at(0).agentIds.includes('44444444'), '짧은 ID는 보호 근거가 되지 않으므로 기록은 전체 ID를 써야 한다');
    const successor = '55555555-5555-4555-8555-555555555555', handedGaps = [];
    for (const block of ['', '\n```json\n{broken\n```']) {
      writeFileSync(join(target, 'tasks.md'), `감독: claude/fake ${successor} @ srv_fake\n상태: 진행${block}\n이력: ${owner} → ${successor}`);
      const handed = collectSupervisors(dir, handedGaps).at(0);
      assert.equal(handedGaps.length, 0, '같은 lane의 인계 기록은 후임 머리말로 소유를 보존한다');
      assert.deepEqual(handed.ownerIds, [successor]);
      assert.deepEqual(handed.agentIds.sort(), [owner, successor].sort());
      const ongoing = classify({ ...structuredClone(base), agents: [agent(owner), agent(successor)], supervisors: [handed] });
      for (const record of ongoing.agents) assert.ok(record.hold.includes('supervisor_scope'), '인계·기존/깨진 목표 블록만으로 이전 감독이나 후임의 완료를 상속하지 않는다');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('P1 terminal observation coverage and definitions are distinct from runtime checks', async () => {
  const { normalizeTerminals, observePath } = await import('./scan.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-observe-'));
  try {
    const canonical = (await import('node:fs')).realpathSync(dir), gaps = [];
    let observations = normalizeTerminals({ observations: [{ cwd: canonical, terminals: [] }] }, gaps);
    let r = observePath(canonical, { prCheck: 'confirmed_none' }, observations, gaps);
    assert.equal(r.checks.terminals, 'confirmed_none'); assert.equal(r.checks.processes, 'unchecked'); assert.equal(r.checks.scripts, 'unchecked'); assert.equal(r.checks.teardown, 'confirmed_none');
    assert.equal(observePath(`${canonical}/unobserved`, {}, observations, gaps).checks.terminals, 'unchecked');
    observations = normalizeTerminals({ observations: [{ cwd: canonical, terminals: [{ cwd: `${canonical}/sub`, title: 'not exported' }] }] }, gaps); assert.equal(observePath(canonical, {}, observations, gaps).checks.terminals, 'present');
    writeFileSync(join(dir, 'paseo.json'), JSON.stringify({ scripts: { dev: { command: 'opaque fixture command' } }, worktree: { teardown: ['opaque fixture teardown'] } }));
    r = observePath(canonical, { prCheck: 'unchecked' }, [], gaps);
    assert.deepEqual(r.definitions, { scripts: ['dev'], teardown: true }); assert.equal(r.checks.teardown, 'present'); assert.equal(r.checks.scripts, 'unchecked'); assert.equal(r.checks.prs, 'unchecked'); assert.doesNotMatch(JSON.stringify(r), /opaque/);
    assert.equal(normalizeTerminals({}, gaps)[0].state, 'unchecked'); assert.ok(gaps.some(g => g.reason === 'expected observations array'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P2 native provider IDs embedded in titles or message text are scrubbed without hiding agent IDs', async () => {
  const { redactSessionText } = await import('./scan.mjs');
  const nativeId = '11111111-1111-4111-8111-111111111111', agentId = '22222222-2222-4222-8222-222222222222';
  const result = redactSessionText(`provider ${nativeId}, agent ${agentId}`, new Set([nativeId]));
  assert.equal(result, `provider [PROVIDER_SESSION], agent ${agentId}`);
});

function syntheticStore() {
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-schema-'));
  for (const relative of ['agents/fake', 'projects', 'schedules', 'worktrees', 'state/yw-supervisor/fake', 'directory']) mkdirSync(join(dir, relative), { recursive: true });
  const cwd = join(dir, 'directory'), stateHome = join(dir, 'state');
  const owner = '11111111-1111-4111-8111-111111111111';
  writeFileSync(join(dir, 'server-id'), 'srv_fixture'); writeFileSync(join(dir, 'version.json'), JSON.stringify({ version: '0.16.2' }));
  writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([{ ...oldWorkspace, workspaceId: 'wks_fake', cwd, kind: 'directory' }]));
  writeFileSync(join(dir, 'projects/projects.json'), '[]'); writeFileSync(join(dir, 'finish-subscriptions.json'), '[]');
  writeFileSync(join(dir, 'agents/fake/owner.json'), JSON.stringify({ id: owner, cwd: '/fake/supervisor-owner', lastStatus: 'closed', lastActivityAt: '2026-01-01T00:00:00Z', archivedAt: '2026-01-02T00:00:00Z' }));
  writeFileSync(join(stateHome, 'yw-supervisor/fake/tasks.md'), `owner: ${owner}`);
  for (const [name, value] of [['live', {}], ['pending', []], ['terminals', { observations: [{ cwd, terminals: [] }] }]]) writeFileSync(join(dir, `${name}.json`), JSON.stringify(observation(name, value)));
  return { dir, cwd, options: { paseoHome: dir, paseoInfoPlist: join(dir, 'missing.plist'), stateHome, live: join(dir, 'live.json'), pending: join(dir, 'pending.json'), terminals: join(dir, 'terminals.json'), minAgeHours: 72 } };
}
test('CLI reconciles cleanup identities and canonical cwd before allowing batch candidates', () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const alias = join(dir, 'alias'), spare = join(dir, 'spare');
    symlinkSync(cwd, alias); mkdirSync(spare);
    const ids = ['runner', 'peer', 'review-one', 'review-two'];
    for (const id of ids) writeFileSync(join(dir, 'agents/fake', `${id}.json`), JSON.stringify({
      id, cwd, workspaceId: 'wks_fake', lastStatus: 'closed', lastActivityAt: oldWorkspace.updatedAt, labels: {},
    }));
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([
      { ...oldWorkspace, workspaceId: 'wks_fake', cwd, kind: 'directory' },
      { ...oldWorkspace, workspaceId: 'wks_spare', cwd: spare, kind: 'directory' },
    ]));
    const agents = Object.fromEntries(ids.map(id => [id, { status: 'closed', cwd, workspaceId: 'wks_fake', labels: {}, pendingPermissions: [], backgroundWork: null }]));
    writeFileSync(options.live, JSON.stringify({ ...observation('live', agents), scope: 'all', daemonVersion: '0.17.1' }));
    writeFileSync(options.terminals, JSON.stringify(observation('terminals', { terminals: [] })));
    const cli = new URL('./scan.mjs', import.meta.url).pathname;
    const scan = (name, flags, runtime = {}) => {
      const out = join(dir, name);
      const args = [cli, '--paseo-home', dir, '--out', out, '--live', options.live, '--pending', options.pending, '--terminals', options.terminals, ...flags];
      const env = { ...process.env, PASEO_HOME: dir, PASEO_AGENT_ID: 'runner', PASEO_AGENT_CWD: cwd, XDG_STATE_HOME: options.stateHome, ...runtime };
      const result = spawnSync(process.execPath, args, { encoding: 'utf8', env });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(readFileSync(join(out, 'scan.json'), 'utf8'));
    };
    const scoped = ['--self-agent', 'runner', '--self-cwd', alias, '--review-agent', 'review-one', '--review-agent', 'review-two'];
    const verified = scan('verified', scoped);
    assert.deepEqual(verified.meta.options.reviewAgentIds, ['review-one', 'review-two']);
    const agent = (snapshot, id) => snapshot.classification.agents.find(a => a.id === id);
    for (const id of ['runner', 'review-one', 'review-two']) assert.ok(agent(verified, id).hold.includes('self'), id);
    assert.equal(agent(verified, 'peer').work, 'candidate');
    assert.deepEqual(agent(verified, 'peer').hold, ['none']);
    assert.equal(verified.classification.workspaces[0].verdict, 'exclude');
    assert.equal(verified.classification.workspaces[1].verdict, 'batch_candidate');
    const nested = join(cwd, 'nested');
    mkdirSync(nested);
    const nestedCwd = scan('nested-cwd', ['--self-agent', 'runner', '--self-cwd', nested]);
    assert.ok(!nestedCwd.meta.gaps.some(g => g.source === 'self'));
    assert.equal(agent(nestedCwd, 'peer').work, 'candidate');
    assert.equal(nestedCwd.classification.workspaces[0].verdict, 'exclude');
    assert.equal(nestedCwd.classification.workspaces[1].verdict, 'batch_candidate');
    for (const [name, flags, reason] of [
      ['omitted', [], 'self_identity_unverified'],
      ['prefix', ['--self-agent', 'run', '--self-cwd', cwd], 'self_identity_unverified'],
      ['different-agent', ['--self-agent', 'peer', '--self-cwd', cwd], 'self_identity_unverified'],
      ['relative-cwd', ['--self-agent', 'runner', '--self-cwd', 'directory'], 'self_cwd_unverified'],
      ['different-cwd', ['--self-agent', 'runner', '--self-cwd', spare], 'self_cwd_unverified'],
      ['unknown-reviewer', [...scoped, '--review-agent', 'review'], 'review_agent_unverified'],
    ]) {
      const blocked = scan(name, flags);
      assert.ok(blocked.meta.gaps.some(g => g.reason === reason), name);
      assert.notEqual(blocked.classification.workspaces[1].verdict, 'batch_candidate', name);
      assert.equal(agent(blocked, 'peer').work, 'unknown', name);
      assert.ok(agent(blocked, 'runner').hold.includes('self'), name);
    }
    agents.runner.cwd = spare;
    writeFileSync(options.live, JSON.stringify({ ...observation('live', agents), scope: 'all', daemonVersion: '0.17.1' }));
    const mismatch = scan('live-mismatch', scoped);
    assert.ok(mismatch.meta.gaps.some(g => g.reason === 'live membership mismatch' && g.scope?.agentIds.includes('runner')));
    assert.ok(!mismatch.meta.gaps.some(g => g.source === 'self'));
    assert.notEqual(mismatch.classification.workspaces[1].verdict, 'batch_candidate');

    agents.runner.cwd = cwd;
    const claimed = join(dir, 'claimed');
    mkdirSync(claimed);
    const workspacesFile = join(dir, 'projects/workspaces.json');
    const workspaces = JSON.parse(readFileSync(workspacesFile, 'utf8'));
    workspaces.push({ ...oldWorkspace, workspaceId: 'wks_claimed', cwd: claimed, kind: 'directory' });
    writeFileSync(workspacesFile, JSON.stringify(workspaces));
    for (const [id, targetCwd, workspaceId, labels] of [
      ['target-child', '/fake/target-child', null, { 'paseo.parent-agent-id': 'source-runner', 'paseo.parent-server-id': 'srv_source' }],
      ['target-peer', claimed, 'wks_claimed', {}],
      ['declared-child', '/fake/declared-child', null, { 'paseo.parent-agent-id': 'target-peer' }],
    ]) {
      writeFileSync(join(dir, 'agents/fake', `${id}.json`), JSON.stringify({ id, cwd: targetCwd, workspaceId, lastStatus: 'closed', lastActivityAt: oldWorkspace.updatedAt, labels }));
      agents[id] = { status: 'closed', cwd: targetCwd, workspaceId, labels, pendingPermissions: [], backgroundWork: null };
    }
    writeFileSync(options.live, JSON.stringify({ ...observation('live', agents), scope: 'all', daemonVersion: '0.17.1' }));

    for (const [name, flags] of [['stored-cwd', scoped], ['runtime-cwd', ['--self-agent', 'runner', '--self-cwd', claimed]]]) {
      const runtimeCwd = scan(name, flags, { PASEO_AGENT_CWD: claimed });
      assert.ok(!runtimeCwd.meta.gaps.some(g => g.source === 'self'), name);
      assert.equal(agent(runtimeCwd, 'target-peer').work, 'candidate', name);
      assert.deepEqual(agent(runtimeCwd, 'target-peer').hold, ['none'], name);
      assert.equal(runtimeCwd.classification.workspaces[1].verdict, 'batch_candidate', name);
      assert.ok(runtimeCwd.classification.workspaces[2].hold.includes('self'), name);
      assert.equal(runtimeCwd.classification.workspaces[2].verdict, 'exclude', name);
    }

    const untrusted = scan('no-runtime-id', ['--self-agent', 'peer', '--self-cwd', cwd], { PASEO_AGENT_ID: '' });
    assert.ok(untrusted.meta.gaps.some(g => g.reason === 'self_identity_unverified'));
    assert.ok(agent(untrusted, 'runner').hold.includes('self'));
    assert.notEqual(untrusted.classification.workspaces[1].verdict, 'batch_candidate');

    const missingRuntimeAgent = scan('runtime-id-not-in-store', ['--self-agent', 'target-peer', '--self-cwd', cwd], { PASEO_AGENT_ID: 'source-runner' });
    assert.ok(missingRuntimeAgent.meta.gaps.some(g => g.reason === 'self_identity_unverified'));
    for (const id of ['target-peer', 'declared-child', 'target-child']) assert.ok(agent(missingRuntimeAgent, id).hold.includes('self'), id);
    assert.equal(missingRuntimeAgent.classification.workspaces[2].verdict, 'exclude');

    const source = join(dir, 'source');
    mkdirSync(source);
    const remoteFlags = ['--self-agent', 'source-runner', '--self-cwd', cwd];
    const remoteRuntime = { PASEO_HOME: source, PASEO_AGENT_ID: 'source-runner' };
    const unknownHost = scan('unverified-host', remoteFlags, remoteRuntime);
    assert.ok(unknownHost.meta.gaps.some(g => g.reason === 'self_host_unverified'));
    assert.equal(agent(unknownHost, 'declared-child').work, 'unknown');

    writeFileSync(join(source, 'server-id'), 'srv_fixture');
    const sameHost = scan('same-host-other-home', remoteFlags, remoteRuntime);
    assert.ok(sameHost.meta.gaps.some(g => g.reason === 'self_identity_unverified'));
    assert.equal(agent(sameHost, 'declared-child').work, 'unknown');

    writeFileSync(join(source, 'server-id'), 'srv_source');
    const remote = scan('verified-remote-host', remoteFlags, remoteRuntime);
    assert.ok(!remote.meta.gaps.some(g => g.source === 'self'));
    assert.equal(agent(remote, 'target-peer').work, 'candidate');
    assert.ok(agent(remote, 'target-child').hold.includes('self'));
    assert.ok(agent(remote, 'peer').hold.includes('self'));
    assert.equal(remote.classification.workspaces[0].verdict, 'exclude');
    assert.equal(remote.classification.workspaces[1].verdict, 'batch_candidate');

    const archivedRoot = join(dir, 'worktrees/sample/archived');
    mkdirSync(archivedRoot, { recursive: true });
    workspaces.push({
      ...oldWorkspace, workspaceId: 'wks_live_archived', cwd: '/fake/live-cwd', kind: 'worktree',
      isPaseoOwnedWorktree: true, worktreeRoot: archivedRoot, mainRepoRoot: '/fake/main', archivedAt: oldWorkspace.updatedAt,
    });
    writeFileSync(workspacesFile, JSON.stringify(workspaces));
    agents.runner.workspaceId = 'wks_live_archived';
    writeFileSync(options.live, JSON.stringify({ ...observation('live', agents), scope: 'all', daemonVersion: '0.17.1' }));
    const splitMembership = scan('different-resolved-workspaces', scoped);
    assert.ok(splitMembership.meta.gaps.some(g => g.reason === 'live membership mismatch'));
    assert.ok(!splitMembership.meta.gaps.some(g => g.reason === 'self_workspace_unresolved'));
    for (const w of [0, 3]) assert.ok(splitMembership.classification.workspaces[w].hold.includes('self'));
    assert.ok(splitMembership.classification.orphans[0].hold.includes('self'));
    assert.equal(agent(splitMembership, 'target-peer').work, 'candidate');
    assert.equal(splitMembership.classification.workspaces[1].verdict, 'batch_candidate');

    agents.runner.workspaceId = 'wks_missing';
    writeFileSync(join(dir, 'agents/fake/runner.json'), JSON.stringify({
      id: 'runner', cwd, workspaceId: 'wks_missing', lastStatus: 'closed', lastActivityAt: oldWorkspace.updatedAt, labels: {},
    }));
    writeFileSync(options.live, JSON.stringify({ ...observation('live', agents), scope: 'all', daemonVersion: '0.17.1' }));
    const missingWorkspace = scan('runner-workspace-record-missing', scoped);
    const gaps = missingWorkspace.meta.gaps.filter(g => g.source === 'self');
    assert.deepEqual(gaps, [{ domain: 'protection', source: 'self', reason: 'self_workspace_unresolved', workspaceId: 'wks_missing', directoryGlobal: true }]);
    assert.equal(agent(missingWorkspace, 'target-peer').work, 'candidate');
    assert.equal(missingWorkspace.classification.workspaces[1].verdict, 'batch_candidate');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
const invalidStoreCases = [
  ...[null, [], {}, false, 0, 'schema-change'].map(value => ['agents/fake/bad.json', value, 'invalid agent schema']),
  ...[null, [], {}, false, 0, 'schema-change'].map(value => ['schedules/bad.json', value, 'invalid schedule schema']),
  ...[null, {}, false, 0, 'schema-change'].map(value => ['finish-subscriptions.json', value, 'expected-array']),
  ...[null, {}, false, 0].map(value => ['projects/workspaces.json', value, 'expected-array']),
  ...[null, [], {}].map(value => ['finish-subscriptions.json', [value], 'invalid record:0']),
  ...[null, {}, 'schema-change'].map(value => ['change-request-watches.json', value, 'expected-array']),
  ...[null, [], {}].map(value => ['change-request-watches.json', [value], 'invalid record:0']),
  ['change-request-watches.json', [{ url: 'https://example.test/pr/1' }], 'invalid watchers'],
  ['change-request-watches.json', [{ url: 'https://example.test/pr/1', watchers: [{}] }], 'invalid watcher'],
];
for (const [relative, value, reason] of invalidStoreCases) test(`R3 P1 parsed ${JSON.stringify(value)} in ${relative} creates blocking schema gap`, async () => {
  const { dir, options } = syntheticStore();
  try {
    const baseline = await collect(options); assert.equal(baseline.classification.workspaces[0].verdict, 'batch_candidate');
    writeFileSync(join(dir, relative), JSON.stringify(value));
    const s = await collect(options);
    assert.ok(s.meta.gaps.some(g => g.source === join(dir, relative) && g.reason === reason));
    assert.ok(s.classification.workspaces.every(r => r.verdict !== 'batch_candidate'));
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
    const { classify } = await import('./classify.mjs');
    const r = classify({ ...fixture, meta: { ...fixture.meta, gaps: s.meta.gaps }, workspaces: [{ ...oldWorkspace, workspaceId: 'wks_other', cwd: '/fake/other', kind: 'worktree', git: fixture.fixtureGit, checks: fixture.fixtureChecks }] });
    assert.equal(r.workspaces[0].verdict, 'review', 'unknown failed scope blocks another otherwise eligible resource');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('change-request watch protects the watching agent and its workspace', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const baseline = await collect(options); assert.equal(baseline.classification.workspaces[0].verdict, 'batch_candidate', 'no watch file is not a gap');
    assert.deepEqual(baseline.watches, []);
    writeFileSync(join(dir, 'agents/fake/watcher.json'), JSON.stringify({ id: 'watcher', cwd, workspaceId: 'wks_fake', lastStatus: 'closed', lastActivityAt: '2026-01-01T00:00:00Z', lastUserMessageAt: '2026-01-01T00:00:00Z', labels: {} }));
    writeFileSync(join(dir, 'change-request-watches.json'), JSON.stringify([{ url: 'https://example.test/pr/1', snapshot: {}, seenActivity: [], watchers: [{ agentId: 'watcher' }] }]));
    const s = await collect(options);
    assert.deepEqual(s.watches, [{ agentId: 'watcher', url: 'https://example.test/pr/1' }]);
    const agent = s.classification.agents.find(r => r.id === 'watcher');
    assert.equal(agent.work, 'waiting_schedule'); assert.ok(agent.hold.includes('schedule_dependency'));
    assert.equal(s.classification.workspaces[0].verdict, 'exclude'); assert.ok(s.classification.workspaces[0].hold.includes('active_lane'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('unreadable change-request watch file is a gap, untrusted workspace with teardown is held', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const watchFile = join(dir, 'change-request-watches.json');
    mkdirSync(watchFile);
    const s = await collect(options);
    assert.ok(s.meta.gaps.some(g => g.source === watchFile && g.reason === 'EISDIR')); assert.notEqual(s.classification.workspaces[0].verdict, 'batch_candidate');
    rmSync(watchFile, { recursive: true });
    const ws = JSON.parse(readFileSync(join(dir, 'projects/workspaces.json'), 'utf8'));
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([{ ...ws[0], untrustedSource: { kind: 'pull-request' } }]));
    const trustedTeardownFree = await collect(options); assert.equal(trustedTeardownFree.classification.workspaces[0].verdict, 'batch_candidate', 'no teardown defined');
    writeFileSync(join(cwd, 'paseo.json'), JSON.stringify({ worktree: { teardown: ['echo done'] } }));
    const held = await collect(options);
    assert.ok(held.classification.workspaces[0].hold.includes('data')); assert.ok(held.classification.workspaces[0].reasons.some(x => x.includes('untrusted source with teardown')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('R3 P1 read and parse failures remain distinguishable from parsed null schema errors', async () => {
  const { dir, options } = syntheticStore(), file = join(dir, 'finish-subscriptions.json');
  try {
    for (const [content, expected] of [['{', 'invalid-json'], ['null', 'expected-array']]) {
      writeFileSync(file, content); const s = await collect(options); assert.ok(s.meta.gaps.some(g => g.source === file && g.reason === expected));
      assert.equal(s.classification.workspaces[0].verdict, 'review');
    }
    rmSync(file); const missing = await collect(options); assert.ok(missing.meta.gaps.some(g => g.source === file && g.reason === 'ENOENT'));
    assert.equal(missing.classification.workspaces[0].verdict, 'review');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('R3 P1 malformed duplicate terminal observation overrides empty success independent of row order', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const good = { cwd, terminals: [] }, bad = { cwd, terminals: 'schema-change' };
    for (const observations of [[good, bad], [bad, good], [good, { cwd, terminals: [null] }]]) {
      writeFileSync(options.terminals, JSON.stringify(observation('terminals', { observations }))); const s = await collect(options);
      assert.equal(s.workspaces[0].checks.terminals, 'unchecked'); assert.equal(s.classification.workspaces[0].verdict, 'review');
      assert.ok(s.meta.gaps.some(g => g.reason === 'invalid terminal observation' && g.scope?.paths.length === 1));
    }
    writeFileSync(options.terminals, JSON.stringify(observation('terminals', { observations: [good, { terminals: [] }] })));
    const global = await collect(options); assert.equal(global.workspaces[0].checks.terminals, 'unchecked'); assert.equal(global.classification.workspaces[0].verdict, 'review');
    assert.ok(global.meta.gaps.some(g => g.reason === 'invalid terminal observation' && !g.scope));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#78 supervisor parse gaps use known scope and keep unlocated directories protected', async () => {
  const { collectSupervisors } = await import('./scan.mjs');
  const { classify } = await import('./classify.mjs');
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-scope-')), recordDir = join(dir, 'yw-supervisor/fake');
  const member = '22222222-2222-4222-8222-222222222222', worktree = '/tmp/fake/.paseo/worktrees/project/lane';
  try {
    mkdirSync(recordDir, { recursive: true });
    writeFileSync(join(recordDir, 'tasks.md'), `agent ${member}\nworkspace wks_target\npath ${worktree}\nreview worktrees 정리\nworktrees/branches cleaned`);
    const gaps = [], supervisors = collectSupervisors(dir, gaps);
    assert.deepEqual(gaps[0].scope, { agentIds: [member], workspaceIds: ['wks_target'], paths: [worktree] });
    const workspace = (id, cwd) => ({ ...oldWorkspace, workspaceId: id, cwd, kind: 'worktree', isPaseoOwnedWorktree: true, worktreeRoot: cwd, mainRepoRoot: '/fake/main', checks: fixture.fixtureChecks, git: fixture.fixtureGit });
    const snapshot = { ...fixture, meta: { ...fixture.meta, gaps }, supervisors, workspaces: [workspace('wks_target', '/fake/target'), workspace('wks_path', worktree), workspace('wks_unrelated', '/fake/unrelated')] };
    const r = classify(snapshot); assert.equal(r.workspaces[0].verdict, 'review'); assert.equal(r.workspaces[1].verdict, 'review'); assert.equal(r.workspaces[2].verdict, 'batch_candidate');
    const unrelated = { ...fixture.fixtureAgent, id: 'other-agent', cwd: '/fake/elsewhere', workspaceId: 'wks_unrelated' };
    const scoped = { ...snapshot, agents: [{ ...fixture.fixtureAgent, id: member, workspaceId: 'wks_target' }, unrelated] };
    for (const ambiguous of ['~/.paseo/worktrees/project/lane', '${PASEO_HOME}/worktrees/project/lane', `cwd:${worktree}`]) {
      writeFileSync(join(recordDir, 'tasks.md'), `agent ${member}\n${ambiguous}`);
      const incomplete = []; const records = collectSupervisors(dir, incomplete);
      assert.equal(records[0].scopeComplete, false);
      assert.deepEqual(incomplete[0].scope.agentIds, [member]);
      const partial = classify({ ...scoped, meta: { ...fixture.meta, gaps: incomplete }, supervisors: records });
      assert.ok(partial.agents[0].reasons.includes('protection_gap:supervisor_owner_unknown'));
      assert.deepEqual(partial.agents[1].hold, ['none']);
      assert.ok(partial.workspaces.every(w => w.verdict !== 'batch_candidate'));
    }
    const global = classify({ ...scoped, meta: { ...fixture.meta, gaps: [{ source: 'tasks.md', reason: 'read-error' }] } });
    assert.ok(global.agents.every(a => a.reasons.includes('protection_gap:read-error')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#78 B2 keeps all explicit owners including the current owner beyond the first 100 lines', async () => {
  const { classify } = await import('./classify.mjs');
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-owner-')), lane = join(dir, 'yw-supervisor/example');
  const previous = '11111111-1111-4111-8111-111111111111', current = '22222222-2222-4222-8222-222222222222';
  try {
    mkdirSync(lane, { recursive: true });
    const file = join(lane, 'tasks.md');
    writeFileSync(file, `# Example lane (${previous})\n`);
    const [hint] = collectSupervisors(dir, []);
    assert.deepEqual(hint.ownerIds, [previous]);
    assert.equal(hint.ownerSource, 'title');
    writeFileSync(file, `# Example lane (${previous})\n감독: ${previous}\n${'task note\n'.repeat(105)}- **현재 소유 감독:** ${current}\n`);
    const gaps = [], [record] = collectSupervisors(dir, gaps);
    assert.deepEqual(record.ownerIds, [previous, current]);
    assert.deepEqual(record.agentIds, [previous, current]);
    assert.deepEqual(gaps, []);
    const agents = [
      { ...fixture.fixtureAgent, id: previous },
      { ...fixture.fixtureAgent, id: current, archivedAt: '2026-01-02' },
    ];
    const result = classify({ ...fixture, agents, supervisors: [record] });
    assert.ok(result.agents[0].hold.includes('supervisor_scope'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#78 B1 unparsed worktree paths make supervisor scope incomplete without matching prose', () => {
  const worktree = '/example/.paseo/worktrees/project/lane';
  for (const reference of [`위치→${worktree}`, `경로：${worktree}`, `작업 디렉터리는${worktree}`, `cwd:${worktree}`, '.paseo/worktrees/project/lane']) {
    const result = supervisorReferences(`known ${worktree}\n${reference}`);
    assert.equal(result.scopeComplete, false, reference);
    assert.deepEqual(result.paths, [worktree]);
  }
  const prose = supervisorReferences(`known ${worktree}\nreview worktrees 정리\nworktrees/branches cleaned`);
  assert.equal(prose.scopeComplete, true);
  assert.deepEqual(prose.paths, [worktree]);
});

test('#78 B3 malformed workspace reference protects an otherwise eligible local workspace and agents', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const member = { id: 'archived-member', workspaceId: 'wks_fake', cwd, lastStatus: 'closed', lastActivityAt: '2026-01-01', archivedAt: '2026-01-02' };
    writeFileSync(join(dir, 'agents/fake/member.json'), JSON.stringify(member));
    const ready = await collect(options);
    assert.equal(ready.classification.workspaces[0].verdict, 'batch_candidate');
    const file = join(options.stateHome, 'yw-supervisor/fake/tasks.md');
    const header = readFileSync(file, 'utf8');
    writeFileSync(file, `${header}\nworkspace wks_…\n`);
    const guarded = await collect(options);
    assert.ok(guarded.meta.gaps.some(g => g.reason === 'supervisor_scope_incomplete' && !g.scope && !g.directoryGlobal));
    assert.ok(guarded.classification.agents.every(a => a.reasons.includes('protection_gap:supervisor_scope_incomplete')));
    assert.notEqual(guarded.classification.workspaces[0].verdict, 'batch_candidate');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#78 supervisor home references expand only against known absolute homes', async () => {
  const home = '/example/home', paseoHome = '/example/target';
  const result = supervisorReferences('~/.paseo/worktrees/p/lane\n$PASEO_HOME/worktrees\n${PASEO_HOME}/worktrees/q/lane', { home, paseoHome });
  assert.equal(result.scopeComplete, true);
  assert.deepEqual(result.paths, [`${home}/.paseo/worktrees/p/lane`, `${paseoHome}/worktrees`, `${paseoHome}/worktrees/q/lane`]);
  assert.equal(supervisorReferences('$PASEO_HOME/worktrees', { paseoHome: 'relative/home' }).scopeComplete, false);
  assert.equal(supervisorReferences('~other/worktrees/p/lane', { home }).scopeComplete, false);
  assert.equal(supervisorReferences('$OTHER/worktrees/p/lane', { paseoHome }).scopeComplete, false);

  const { dir, options } = syntheticStore();
  try {
    const file = join(options.stateHome, 'yw-supervisor/fake/tasks.md');
    writeFileSync(file, '$PASEO_HOME/worktrees/p/lane');
    const snapshot = await collect(options);
    assert.equal(snapshot.supervisors[0].scopeComplete, true);
    assert.deepEqual(snapshot.supervisors[0].paths, [join(snapshot.meta.paseoHome, 'worktrees/p/lane')]);
    assert.ok(!snapshot.meta.gaps.some(g => g.reason.startsWith('supervisor_') && g.directoryGlobal));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#78 cleanup instructions retain workspace gap and ignored review requirements', () => {
  const skill = readFileSync(new URL('./SKILL.md', import.meta.url), 'utf8');
  const gaps = skill.split('\n').find(line => line.includes('**누락 확인:**'));
  const ignored = skill.split('\n').find(line => line.includes('**ignored 파일:**'));
  assert.match(gaps, /필수 필드가 빠졌거나 형식이 다르면/);
  assert.match(gaps, /저장 레코드에 없는 workspace/);
  assert.match(gaps, /`wks_`.*전역 보류/);
  assert.match(ignored, /저장소 기준 경로/);
  assert.match(ignored, /이름이 `dist`라고 해서 재생성 가능하다고 보지 않는다/);
});

test('R3 P2 Unicode and plus refs agree with Git and query failures stay local', async () => {
  const { validRefName, assertReadOnlyCommand, inspectGit } = await import('./scan.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-refs-')), repo = join(dir, 'repo'), bin = join(dir, 'bin');
  const originalPath = process.env.PATH;
  const git = (...args) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  try {
    mkdirSync(repo); mkdirSync(bin);
    git('init', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'tracked'), 'fixture'); git('add', 'tracked'); git('commit', '-m', 'fixture'); git('remote', 'add', 'origin', 'https://github.com/fake-owner/fake-project.git');
    const refs = ['refs/remotes/origin/release+v2', 'refs/remotes/origin/개발', 'refs/heads/emoji-🌱', 'refs/heads/@', 'refs/heads/a.lock', 'refs/heads/a..b', 'refs/heads/.hidden', 'refs/heads/a@{b', 'refs/heads/a b', 'refs/heads/a[b', 'refs/heads/a\\b', 'refs/heads/a/', 'refs/heads/a.'];
    for (const ref of refs) {
      const format = spawnSync('git', ['check-ref-format', ref]); assert.equal(validRefName(ref), format.status === 0, ref);
      if (format.status === 0) {
        assert.doesNotThrow(() => assertReadOnlyCommand('git', ['-C', repo, 'merge-base', '--is-ancestor', 'HEAD', ref]));
        git('update-ref', ref, 'HEAD'); git('symbolic-ref', 'refs/remotes/origin/HEAD', ref);
        const gaps = [], result = inspectGit(repo, {}, gaps, new Map()); assert.equal(result.mergedIntoDefault, true, ref); assert.deepEqual(result.errors, []);
      } else assert.throws(() => assertReadOnlyCommand('git', ['-C', repo, 'merge-base', '--is-ancestor', 'HEAD', ref]));
    }
    const realGit = spawnSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).stdout.trim();
    assert.ok(realGit.startsWith('/'));
    const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$3" = "symbolic-ref" ] && [ "$5" = "refs/remotes/origin/HEAD" ]; then\n  printf '%s\\n' 'refs/remotes/origin/bad..name'\n  exit 0\nfi\nexec ${quote(realGit)} "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${originalPath}`;
    const gaps = []; let affected;
    assert.doesNotThrow(() => { affected = inspectGit(repo, {}, gaps, new Map()); });
    assert.ok(affected.errors.some(e => e.command === 'merge-base' && e.code === 'read-query-rejected'));
    assert.ok(gaps.some(g => g.source === 'git' && g.path === repo));
    process.env.PATH = originalPath;
    const unaffected = inspectGit(repo, {}, [], new Map()); assert.equal(unaffected.kind, 'git'); assert.deepEqual(unaffected.errors, []);
  } finally { process.env.PATH = originalPath; rmSync(dir, { recursive: true, force: true }); }
});

test('R4 collector retains canonical archived worktreeRoot for supervisor ID-to-path protection', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([{ workspaceId: 'wks_archived', cwd, worktreeRoot: dir, kind: 'worktree', archivedAt: '2026-01-02' }]));
    writeFileSync(join(options.stateHome, 'yw-supervisor/fake/tasks.md'), 'workspace wks_archived');
    const snapshot = await collect(options), canonical = (await import('node:fs')).realpathSync(dir);
    assert.equal(snapshot.workspaces[0].worktreeRoot, canonical);
    assert.ok(!snapshot.meta.gaps.some(g => g.reason === 'supervisor_workspace_unresolved'));
    writeFileSync(join(options.stateHome, 'yw-supervisor/fake/tasks.md'), 'workspace wks_missing');
    const unresolved = await collect(options); assert.ok(unresolved.meta.gaps.some(g => g.reason === 'supervisor_workspace_unresolved' && g.directoryGlobal === true && g.scope?.workspaceIds?.[0] === 'wks_missing'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('R4 plan summary displays live and terminal coverage plus global blocker counts', async () => {
  const { planMarkdown } = await import('./scan.mjs'); const { classify } = await import('./classify.mjs');
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/base.json', import.meta.url)));
  const snapshot = { ...fixture, meta: { ...fixture.meta, gaps: [{ source: 'live', reason: 'live_missing' }] }, agents: [{ ...fixture.fixtureAgent, statusSource: 'store' }], workspaces: [{ workspaceId: 'wks_fake', cwd: '/fake/workspace', kind: 'directory', checks: { terminals: 'unchecked' } }] };
  snapshot.classification = classify(snapshot); const plan = planMarkdown(snapshot);
  assert.match(plan, /Live 관측: 0\/1 비보관 agent; 저장값 대체 1/); assert.match(plan, /터미널 관측\(고유 cwd\): 0\/1/); assert.match(plan, /unchecked=1/); assert.match(plan, /전역 차단 gap\(사유별 건수\): \{"live_missing":1\}/);
});

test('R4 deployed skill directory symlink runs CLI entry point', async () => {
  const { symlinkSync } = await import('node:fs'), { resolve } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-cli-link-'));
  try {
    const link = join(dir, 'installed-skill'); symlinkSync(resolve(new URL('.', import.meta.url).pathname), link);
    const result = spawnSync(process.execPath, [join(link, 'scan.mjs'), '--help'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /^Usage:/); assert.match(result.stdout, /--terminals/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('R6 global terminal observation confirms all absent cwd and protects listed descendants', async () => {
  const { normalizeTerminals, observePath } = await import('./scan.mjs');
  const gaps = [], collectedAt = '2026-01-01T00:00:00Z';
  let observations = normalizeTerminals({ scope: 'all', collectedAt, terminals: [] }, gaps);
  for (const cwd of ['/fake/one', '/fake/two/sub']) assert.equal(observePath(cwd, {}, observations, gaps).checks.terminals, 'confirmed_none');
  observations = normalizeTerminals({ scope: 'all', collectedAt, terminals: [{ cwd: '/fake/one/sub', title: 'private fixture text' }] }, gaps);
  assert.equal(observePath('/fake/one', {}, observations, gaps).checks.terminals, 'present');
  assert.equal(observePath('/fake/one/sub', {}, observations, gaps).checks.terminals, 'present');
  assert.equal(observePath('/fake/unrelated', {}, observations, gaps).checks.terminals, 'confirmed_none');
  assert.doesNotMatch(JSON.stringify(observations), /private fixture/); assert.deepEqual(gaps, []);
});
for (const invalid of [{ scope: 'all', terminals: [] }, { scope: 'all', collectedAt: 'invalid', terminals: [] }, { scope: 'all', collectedAt: '2026-01-01', terminals: [null] }, { scope: 'all', collectedAt: '2026-01-01', terminals: [{}] }, { scope: 'all', collectedAt: '2026-01-01', terminals: [{ cwd: 'relative' }] }, { scope: 'other', observations: [] }]) test(`R6 malformed global terminals cannot confirm absence ${JSON.stringify(invalid)}`, async () => {
  const { normalizeTerminals, observePath } = await import('./scan.mjs');
  const gaps = [], observations = normalizeTerminals(invalid, gaps);
  assert.equal(observePath('/fake/one', {}, observations, gaps).checks.terminals, 'unchecked'); assert.equal(gaps.length, 1); assert.equal(gaps[0].scope, undefined);
});
test('R6 live missing agents create a scoped gap while global terminals allow an unrelated workspace batch', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const own = join(dir, 'missing-cwd'), parentCwd = join(dir, 'parent-cwd'); mkdirSync(own); mkdirSync(parentCwd);
    const missing = '22222222-2222-4222-8222-222222222222', parent = '33333333-3333-4333-8333-333333333333';
    const agent = (id, cwd, workspaceId, labels = {}) => ({ id, cwd, workspaceId, labels, lastStatus: 'closed', lastActivityAt: '2026-01-01T00:00:00Z' });
    writeFileSync(join(dir, 'agents/fake/missing.json'), JSON.stringify(agent(missing, own, 'wks_missing', { 'paseo.parent-agent-id': parent })));
    writeFileSync(join(dir, 'agents/fake/parent.json'), JSON.stringify(agent(parent, parentCwd, 'wks_parent')));
    writeFileSync(options.live, JSON.stringify(observation('live', { [parent]: { status: 'closed', pendingPermissions: [], backgroundWork: null } })));
    writeFileSync(options.terminals, JSON.stringify(observation('terminals', { terminals: [] })));
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([{ ...oldWorkspace, workspaceId: 'wks_fake', cwd, kind: 'directory' }, { ...oldWorkspace, workspaceId: 'wks_missing', cwd: own, kind: 'directory' }, { ...oldWorkspace, workspaceId: 'wks_parent', cwd: parentCwd, kind: 'directory' }]));
    const s = await collect(options), gap = s.meta.gaps.find(g => g.reason === 'live_missing');
    assert.deepEqual(gap.scope, { agentIds: [missing] });
    assert.equal(s.agents.find(a => a.id === missing).statusSource, 'store');
    assert.equal(s.classification.agents.find(a => a.id === missing).work, 'unknown');
    assert.equal(s.classification.agents.find(a => a.id === parent).work, 'waiting_work');
    assert.notEqual(s.classification.workspaces.find(w => w.id === 'wks_missing').verdict, 'batch_candidate');
    assert.equal(s.classification.workspaces.find(w => w.id === 'wks_parent').verdict, 'exclude');
    assert.equal(s.classification.workspaces.find(w => w.id === 'wks_fake').verdict, 'batch_candidate');
    assert.ok(s.workspaces.every(w => w.checks.terminals === 'confirmed_none'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
for (const content of [undefined, '{', 'null', '[]']) test(`R6 unavailable live map stays globally blocking ${content}`, async () => {
  const { dir, options } = syntheticStore();
  try {
    if (content === undefined) delete options.live; else writeFileSync(options.live, content);
    const s = await collect(options); assert.equal(s.classification.workspaces[0].verdict, 'review');
    assert.ok(s.meta.gaps.some(g => !g.scope && (g.source === 'live' || g.source === options.live)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('R7 directories without tasks are informational and do not block otherwise eligible resources', async () => {
  const { dir, options } = syntheticStore();
  try {
    const taskDir = join(options.stateHome, 'yw-supervisor/unrelated-work'); mkdirSync(taskDir); writeFileSync(join(taskDir, 'orders.json'), '{}');
    const s = await collect(options);
    assert.deepEqual(s.meta.supervisorDirsWithoutTasks, ['unrelated-work']);
    assert.ok(!s.meta.gaps.some(g => g.source?.includes('unrelated-work')));
    assert.equal(s.supervisors.length, 1); assert.equal(s.classification.workspaces[0].verdict, 'batch_candidate');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('R7 lstat success followed by read ENOENT remains a global protection gap', async () => {
  const { dir, options } = syntheticStore();
  try {
    const taskDir = join(options.stateHome, 'yw-supervisor/disappeared'); mkdirSync(taskDir);
    const file = join(taskDir, 'tasks.md'); symlinkSync(join(dir, 'gone-after-enumeration.md'), file);
    const s = await collect(options), gap = s.meta.gaps.find(g => g.source === file);
    assert.equal(gap.reason, 'ENOENT'); assert.equal(gap.scope, undefined);
    assert.deepEqual(s.meta.supervisorDirsWithoutTasks, []);
    assert.equal(s.classification.workspaces[0].verdict, 'review');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('R7 unreadable existing tasks stay globally blocking', { skip: process.getuid?.() === 0 ? 'root bypasses Unix read permission bits' : false }, async () => {
  const { dir, options } = syntheticStore(), file = join(options.stateHome, 'yw-supervisor/fake/tasks.md');
  try {
    chmodSync(file, 0o000);
    const s = await collect(options), gap = s.meta.gaps.find(g => g.source === file);
    assert.ok(['EACCES', 'EPERM'].includes(gap.reason)); assert.equal(gap.scope, undefined);
    assert.deepEqual(s.meta.supervisorDirsWithoutTasks, []); assert.equal(s.classification.workspaces[0].verdict, 'review');
  } finally { chmodSync(file, 0o600); rmSync(dir, { recursive: true, force: true }); }
});

for (const kind of ['live', 'pending', 'terminals']) test(`#68 R3 ${kind} provenance errors fail closed at collection boundary`, async () => {
  const { dir, options } = syntheticStore();
  try {
    const valid = JSON.parse(readFileSync(options[kind], 'utf8'));
    for (const change of [{ serverId: 'srv_other' }, { observedAt: undefined }, { observedAt: '2026-01-01T00:00:00Z' }, { scope: undefined }]) {
      writeFileSync(options[kind], JSON.stringify({ ...valid, ...change }));
      const s = await collect(options); assert.equal(s.meta.inputObservations[kind].state, 'unchecked'); assert.notEqual(s.classification.workspaces[0].verdict, 'batch_candidate');
      assert.ok(s.meta.gaps.some(g => g.source === kind && g.reason.startsWith('input_')));
      if (kind === 'terminals') { assert.equal(s.workspaces[0].checks.terminals, 'unchecked'); assert.ok(!s.classification.agents[0].reasons.some(r => r.startsWith('protection_gap:input_'))); }
      else assert.ok(s.classification.workspaces[0].reasons.some(r => r.startsWith('protection_gap:input_')));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#68 R3 validated envelopes preserve input observation time separately from scan time', async () => {
  const { dir, options } = syntheticStore();
  try {
    const s = await collect(options);
    assert.equal(s.classification.workspaces[0].verdict, 'batch_candidate');
    for (const kind of ['live', 'pending', 'terminals']) { assert.equal(s.meta.inputObservations[kind].state, 'confirmed'); assert.equal(s.meta.inputObservations[kind].serverId, 'srv_fixture'); assert.equal(s.meta.inputObservations[kind].observedAt, JSON.parse(readFileSync(options[kind], 'utf8')).observedAt); }
    assert.ok(s.meta.collectedAt); assert.equal(s.meta.options.maxInputAgeMinutes, 30);
    for (const value of [null, [], false, undefined]) {
      const input = observation('live', {}); input.agents = value; writeFileSync(options.live, JSON.stringify(input));
      const bad = await collect(options); assert.notEqual(bad.classification.workspaces[0].verdict, 'batch_candidate'); assert.ok(bad.meta.gaps.some(g => g.reason === 'expected agent status map' && !g.scope));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#68 R3 legacy live pending and terminal shapes are retained as unchecked', async () => {
  const { dir, options } = syntheticStore();
  try {
    writeFileSync(options.live, '{}'); writeFileSync(options.pending, '[]'); writeFileSync(options.terminals, JSON.stringify({ observations: [{ cwd: join(dir, 'directory'), terminals: [] }] }));
    const s = await collect(options); assert.ok(Object.values(s.meta.inputObservations).every(i => i.state === 'unchecked')); assert.notEqual(s.classification.workspaces[0].verdict, 'batch_candidate'); assert.equal(s.workspaces[0].checks.terminals, 'unchecked');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('unavailable version stays null without blocking a workspace', async () => {
  const { dir, options } = syntheticStore();
  try {
    rmSync(join(dir, 'version.json'));
    const s = await collect(options);
    assert.equal(s.meta.paseoVersion, null);
    assert.equal(s.meta.paseoVersionSource, null);
    assert.equal(s.classification.workspaces[0].verdict, 'batch_candidate');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('a newer daemon version and additive record fields do not block a workspace', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const live = { ...observation('live', {}), daemonVersion: '0.16.3' };
    writeFileSync(options.live, JSON.stringify(live));
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([
      { ...oldWorkspace, workspaceId: 'wks_fake', cwd, kind: 'directory', background: false },
      { ...oldWorkspace, workspaceId: 'wks_archived', cwd, kind: 'worktree', archivedAt: '2026-01-02', head: 'refs/heads/archived' },
    ]));
    const agentFile = join(dir, 'agents/fake/owner.json');
    const agent = JSON.parse(readFileSync(agentFile, 'utf8'));
    writeFileSync(agentFile, JSON.stringify({ ...agent, controls: [], background: true, metadata: {} }));
    const observed = await collect(options);
    assert.equal(observed.meta.paseoVersion, '0.16.3');
    assert.equal(observed.meta.paseoVersionSource, 'live_observation');
    assert.ok(observed.meta.warnings.some(warning => warning.includes('0.16.3') && warning.includes('0.20.2')));
    assert.deepEqual(observed.meta.gaps.filter(g => g.source !== 'git'), []);
    assert.equal(observed.classification.workspaces[0].verdict, 'batch_candidate');

    writeFileSync(options.live, JSON.stringify({ ...live, serverId: 'srv_other' }));
    const wrongHost = await collect(options);
    assert.equal(wrongHost.meta.paseoVersion, '0.16.2');
    assert.equal(wrongHost.meta.paseoVersionSource, 'paseo_home_version');
    assert.ok(wrongHost.meta.gaps.some(g => g.reason === 'input_server_mismatch_or_missing'));
    writeFileSync(options.live, JSON.stringify({ ...live, daemonVersion: '0.20.2' }));
    assert.deepEqual((await collect(options)).meta.warnings, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('an invalid daemon version observation does not fall back to installed version metadata', async () => {
  const { dir, options } = syntheticStore();
  try {
    const installed = await collect(options);
    assert.equal(installed.meta.paseoVersion, '0.16.2');
    assert.equal(installed.meta.paseoVersionSource, 'paseo_home_version');

    writeFileSync(options.live, JSON.stringify({ ...observation('live', {}), daemonVersion: 'invalid' }));
    const invalid = await collect(options);
    assert.equal(invalid.meta.paseoVersion, null);
    assert.equal(invalid.meta.paseoVersionSource, 'live_observation');
    assert.equal(invalid.classification.workspaces[0].verdict, 'batch_candidate');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('0.16.2 live background work protects idle agents and their workspace', async () => {
  const { dir, cwd, options } = syntheticStore();
  const id = '22222222-2222-4222-8222-222222222222';
  try {
    writeFileSync(join(dir, 'agents/fake/member.json'), JSON.stringify({
      id, cwd, workspaceId: 'wks_fake', lastStatus: 'idle', lastActivityAt: '2026-01-01',
    }));
    const observe = async backgroundWork => {
      writeFileSync(options.live, JSON.stringify({
        ...observation('live', { [id]: { status: 'idle', backgroundWork } }), daemonVersion: '0.16.2',
      }));
      return collect(options);
    };
    const running = await observe({ count: 1 });
    assert.equal(running.classification.agents.find(a => a.id === id).work, 'waiting_work');
    assert.deepEqual(running.classification.agents.find(a => a.id === id).hold, ['none']);
    assert.ok(running.classification.workspaces[0].hold.includes('active_lane'));
    const finished = await observe({ count: 0 });
    assert.equal(finished.classification.agents.find(a => a.id === id).work, 'unknown');
    for (const malformed of [{}, { count: '1' }]) {
      const invalid = await observe(malformed);
      assert.ok(invalid.meta.gaps.some(g => g.reason === 'invalid backgroundWork schema' && g.scope.agentIds.includes(id)));
      assert.equal(invalid.classification.workspaces[0].verdict, 'review');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#80 CLI status and MCP protection evidence remain independent', async () => {
  const { dir, cwd, options } = syntheticStore();
  const id = 'closed-example', detail = { pendingPermissions: [], backgroundWork: null };
  const cli = { status: 'closed', cwd, workspaceId: 'wks_fake', labels: {} };
  try {
    const unrelated = join(dir, 'unrelated');
    mkdirSync(unrelated);
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([
      { ...oldWorkspace, workspaceId: 'wks_fake', cwd, kind: 'directory' },
      { ...oldWorkspace, workspaceId: 'unrelated', cwd: unrelated, kind: 'directory' },
    ]));
    writeFileSync(options.terminals, JSON.stringify(observation('terminals', { terminals: [] })));
    writeFileSync(join(dir, 'agents/fake/member.json'), JSON.stringify({
      id, cwd, workspaceId: 'wks_fake', lastStatus: 'closed', lastActivityAt: '2026-01-01',
      pendingPermissions: [], backgroundWork: { count: 0 },
    }));
    const observe = async (row, permissions = []) => {
      writeFileSync(options.live, JSON.stringify({ ...observation('live', row ? { [id]: row } : {}), scope: 'all' }));
      writeFileSync(options.pending, JSON.stringify(observation('pending', permissions)));
      const s = await collect(options);
      assert.equal(s.classification.workspaces.find(w => w.id === 'unrelated').verdict, 'batch_candidate');
      assert.notEqual(s.classification.workspaces.find(w => w.id === 'wks_fake').verdict, 'batch_candidate');
      return [s.agents.find(a => a.id === id), s.classification.agents.find(a => a.id === id), s.meta.gaps];
    };
    for (const [row, reason] of [
      [null, 'live_missing'],
      [cli, 'backgroundWork_missing'],
      [{ ...cli, ...detail, backgroundWork: undefined }, 'backgroundWork_missing'],
      [{ ...cli, status: 'idle' }, 'backgroundWork_missing'],
      [{ ...cli, status: 'idle', ...detail }, 'invalid backgroundWork schema'],
      [{ ...cli, backgroundWork: { count: 0 } }, 'closed_detail_missing'],
    ]) {
      const [agent, record, gaps] = await observe(row);
      assert.equal(record.work, 'unknown', reason);
      assert.ok(gaps.some(g => g.reason === reason && g.scope?.agentIds?.includes(id)), reason);
      if (reason !== 'closed_detail_missing') assert.equal(agent.backgroundWorkCount, undefined, reason);
      if (!row || row.status === 'closed') assert.equal(agent.pendingCount, undefined, reason);
    }
    const [agent, record] = await observe({ ...cli, ...detail });
    assert.equal(agent.backgroundWorkCount, null);
    assert.equal(agent.pendingCount, undefined);
    assert.equal(record.work, 'candidate');
    assert.equal(record.verdict, 'review');
    assert.deepEqual(record.remainingChecks, ['completion_evidence']);
    const [, missingMembership] = await observe({ ...cli, ...detail, workspaceId: undefined });
    assert.ok(missingMembership.reasons.includes('protection_gap:live membership mismatch'));
    for (const [abbreviatedCwd, cliHome] of [
      ['~', cwd],
      ['~/directory', dir],
      [`~${dir.slice(-1)}/directory`, dir.slice(0, -1)],
    ]) {
      const [, abbreviated] = await observe({ ...cli, ...detail, cwd: abbreviatedCwd });
      assert.ok(abbreviated.reasons.includes('protection_gap:live membership mismatch'));
      const [, restored] = await observe({ ...cli, ...detail, cwd: cliHome + abbreviatedCwd.slice(1) });
      assert.equal(restored.work, 'candidate');
      assert.deepEqual(restored.hold, ['none']);
    }
    assert.equal((await observe({ ...cli, backgroundWork: { count: 1 } }))[1].work, 'waiting_work');
    assert.equal((await observe({ ...cli, ...detail, pendingPermissions: [{}] }))[1].work, 'waiting_user');
    assert.equal((await observe({ ...cli, ...detail }, [{ agentId: id }]))[1].work, 'waiting_user');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#80 CLI membership gaps protect the reported workspace without blocking unrelated workspaces', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const liveCwd = join(dir, 'live-only');
    mkdirSync(liveCwd);
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([
      { ...oldWorkspace, workspaceId: 'wks_fake', cwd, kind: 'directory' },
      { ...oldWorkspace, workspaceId: 'wks_live', cwd: liveCwd, kind: 'directory' },
    ]));
    writeFileSync(options.terminals, JSON.stringify(observation('terminals', { terminals: [] })));
    const row = { cwd: liveCwd, workspaceId: 'wks_live', status: 'closed', pendingPermissions: [], backgroundWork: null };
    writeFileSync(options.live, JSON.stringify({ ...observation('live', { 'live-example': row }), scope: 'all' }));
    let s = await collect(options);
    assert.equal(s.classification.workspaces.find(w => w.id === 'wks_fake').verdict, 'batch_candidate');
    assert.ok(s.classification.workspaces.find(w => w.id === 'wks_live').reasons.includes('protection_gap:live_agent_missing_from_store'));
    writeFileSync(join(dir, 'agents/fake/member.json'), JSON.stringify({
      id: 'live-example', cwd, workspaceId: 'wks_fake', lastStatus: 'closed', lastActivityAt: '2026-01-01',
    }));
    s = await collect(options);
    assert.equal(s.classification.agents.find(a => a.id === 'live-example').work, 'unknown');
    assert.ok(s.classification.workspaces.every(w => w.reasons.includes('protection_gap:live membership mismatch')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#80 CLI-only parent relationships protect every affected ancestor', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const row = { cwd, workspaceId: 'wks_fake', status: 'closed', pendingPermissions: [], backgroundWork: null };
    const parentKey = 'paseo.parent-agent-id';
    const agents = {
      leaf: { ...row, labels: { [parentKey]: 'parent' } },
      parent: { ...row, labels: { [parentKey]: 'grandparent' } },
      grandparent: { ...row, labels: {} },
    };
    for (const id of Object.keys(agents)) {
      writeFileSync(join(dir, `agents/fake/${id}.json`), JSON.stringify({
        id, cwd, workspaceId: 'wks_fake', lastStatus: 'closed', lastActivityAt: '2026-01-01',
        labels: id === 'parent' ? { [parentKey]: 'grandparent' } : {},
      }));
    }
    writeFileSync(options.live, JSON.stringify({ ...observation('live', agents), scope: 'all' }));
    const { classification } = await collect(options);
    const agent = id => classification.agents.find(a => a.id === id);
    assert.ok(agent('leaf').reasons.includes('protection_gap:live parent mismatch'));
    assert.ok(agent('parent').reasons.includes('protection_gap:live parent mismatch'));
    assert.ok(agent('grandparent').reasons.includes('protected descendant:parent'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#80 CLI nonarchived membership conflicts with an archived store record', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const id = 'archive-conflict';
    writeFileSync(join(dir, 'agents/fake/member.json'), JSON.stringify({
      id, cwd, workspaceId: 'wks_fake', lastStatus: 'closed', lastActivityAt: '2026-01-01', archivedAt: '2026-01-02',
    }));
    const row = { cwd, workspaceId: 'wks_fake', status: 'closed', pendingPermissions: [], backgroundWork: null, labels: {} };
    writeFileSync(options.live, JSON.stringify({ ...observation('live', { [id]: row }), scope: 'all' }));
    const s = await collect(options);
    assert.notEqual(s.classification.workspaces[0].verdict, 'batch_candidate');
    assert.ok(s.classification.workspaces[0].reasons.includes('protection_gap:live archive mismatch'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#80 incomplete CLI relationships protect affected agents and leave unrelated workspaces eligible', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    const unrelated = join(dir, 'unrelated');
    mkdirSync(unrelated);
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([
      { ...oldWorkspace, workspaceId: 'wks_fake', cwd, kind: 'directory' },
      { ...oldWorkspace, workspaceId: 'unrelated', cwd: unrelated, kind: 'directory' },
    ]));
    writeFileSync(options.terminals, JSON.stringify(observation('terminals', { terminals: [] })));
    const row = { cwd, workspaceId: 'wks_fake', status: 'closed', pendingPermissions: [], backgroundWork: null, labels: {} };
    for (const key of ['zerosub.continued-from', 'handoff.from', 'agent-list.continued-from']) {
      for (const id of ['latest', 'stored-previous', 'listed-previous']) {
        writeFileSync(join(dir, `agents/fake/${id}.json`), JSON.stringify({
          id, cwd, workspaceId: 'wks_fake', lastStatus: 'closed', lastActivityAt: '2026-01-01',
          labels: id === 'latest' ? { [key]: 'stored-previous' } : {},
        }));
      }
      for (const labels of [{ [key]: 'listed-previous' }, undefined]) {
        const agents = { latest: { ...row, labels }, 'stored-previous': row, 'listed-previous': row };
        writeFileSync(options.live, JSON.stringify({ ...observation('live', agents), scope: 'all' }));
        const { classification } = await collect(options);
        const agent = id => classification.agents.find(a => a.id === id);
        const reason = labels ? 'live continuation mismatch' : 'live labels missing or invalid';
        assert.ok(agent('latest').reasons.includes(`protection_gap:${reason}`), key);
        assert.ok(agent('stored-previous').hold.includes('active_lane') || agent('stored-previous').hold.includes('data'), key);
        if (labels) assert.ok(agent('listed-previous').reasons.includes(`protection_gap:${reason}`), key);
        assert.equal(classification.workspaces.find(w => w.id === 'unrelated').verdict, 'batch_candidate');
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#68 F8 and F7 stored unknown schedule and canonical ownership fields remain visible', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([{ ...oldWorkspace, workspaceId: 'wks_fake', cwd, mainRepoRoot: join(cwd, '..'), worktreeRoot: cwd, isPaseoOwnedWorktree: true, kind: 'directory' }]));
    writeFileSync(join(dir, 'schedules/unknown.json'), JSON.stringify({ id: 'unknown', target: { type: 'new-agent', cwd }, status: 'new-version-state' }));
    const s = await collect(options); assert.equal(s.workspaces[0].worktreeRoot, s.workspaces[0].cwd); assert.ok(s.workspaces[0].mainRepoRoot.startsWith('/')); assert.ok(s.meta.gaps.some(g => g.reason === 'schedule_status_unknown')); assert.ok(s.classification.workspaces[0].hold.includes('schedule_dependency')); assert.ok(s.classification.workspaces[0].hold.includes('data'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('#68 R5 explicit and invalid selections never permit unselected excerpt reading', async () => {
  const { dir, options } = syntheticStore();
  try {
    const ids = join(dir, 'ids.json'), selected = '11111111-1111-4111-8111-111111111111';
    writeFileSync(ids, JSON.stringify([selected]));
    writeFileSync(join(dir, 'version.json'), '{"version":"0.20.2"}');
    let s = await collect({ ...options, excerptIds: ids }); assert.deepEqual(s.meta.excerptSelection, { mode: 'selected_ids', count: 1 }); assert.ok(!s.meta.warnings.length); assert.ok(s.agents[0].excerptReason, 'explicit historical target is processed');
    for (const value of [null, ['short-id'], {}]) { writeFileSync(ids, JSON.stringify(value)); s = await collect({ ...options, excerpts: true, excerptIds: ids }); assert.equal(s.meta.excerptSelection.count, 0); assert.equal(s.agents[0].excerptReason, undefined); assert.ok(s.meta.gaps.some(g => g.reason === 'excerpt_ids_invalid')); }
    s = await collect({ ...options, excerpts: true }); assert.ok(s.meta.gaps.some(g => g.reason === 'excerpt_ids_required')); assert.equal(s.meta.excerptSelection.mode, 'blocked_missing_ids'); assert.equal(s.meta.excerptSelection.count, 0); assert.equal(s.agents[0].excerptReason, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#68 F7 malformed ownership fields cannot downgrade a destructive workspace to safe local', async () => {
  const { dir, cwd, options } = syntheticStore();
  try {
    for (const change of [{ mainRepoRoot: {} }, { worktreeRoot: 1 }, { mainRepoRoot: 'relative/path' }, { isPaseoOwnedWorktree: 'yes' }, { isPaseoOwnedWorktree: undefined }, { worktreeRoot: null }, { mainRepoRoot: '' }]) {
      writeFileSync(join(dir, 'projects/workspaces.json'), JSON.stringify([{ ...oldWorkspace, workspaceId: 'wks_fake', cwd, kind: 'worktree', mainRepoRoot: cwd, worktreeRoot: cwd, isPaseoOwnedWorktree: true, ...change }]));
      const s = await collect(options); assert.ok(s.meta.gaps.some(g => g.reason === 'invalid workspace ownership schema')); assert.notEqual(s.classification.workspaces[0].verdict, 'batch_candidate');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('worktree roots follow configured root like Paseo and registered worktrees outside roots are found', async () => {
  const { worktreeRoots } = await import('./scan.mjs');
  const { dir, options } = syntheticStore();
  const { realpathSync } = await import('node:fs');
  const git = (cwd, ...args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1' } }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  try {
    const home = join(dir, 'home'); mkdirSync(join(home, 'roots'), { recursive: true }); mkdirSync(join(dir, 'alt-root'));
    let gaps = [];
    assert.deepEqual(worktreeRoots(dir, home, gaps), [realpathSync(join(dir, 'worktrees'))]);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ worktrees: { root: '~/roots' } }));
    assert.deepEqual(worktreeRoots(dir, home, gaps), [realpathSync(join(dir, 'worktrees')), realpathSync(join(home, 'roots'))]);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ worktrees: { root: 'worktrees' } }));
    assert.equal(worktreeRoots(dir, home, gaps).length, 1, 'same real path is listed once');
    writeFileSync(join(dir, 'config.json'), '{broken'); worktreeRoots(dir, home, gaps); assert.ok(gaps.some(g => g.source === 'config.json'));

    writeFileSync(join(dir, 'config.json'), JSON.stringify({ worktrees: { root: 'alt-root' } }));
    const repo = join(dir, 'repo'); mkdirSync(repo);
    git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'fixture@example.invalid'); git(repo, 'config', 'user.name', 'Fixture');
    writeFileSync(join(repo, 'tracked'), 'fixture'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'fixture');
    const inside = join(dir, 'alt-root/project/inside'), outside = join(dir, 'elsewhere/outside');
    git(repo, 'worktree', 'add', '--detach', inside); git(repo, 'worktree', 'add', '--detach', outside);
    writeFileSync(join(dir, 'projects/projects.json'), JSON.stringify([{ projectId: 'prj_fake', rootPath: repo }]));
    const snapshot = await collect(options), orphanPaths = snapshot.orphans.map(o => o.path);
    assert.ok(orphanPaths.includes(realpathSync(inside)), 'configured root is scanned');
    assert.ok(orphanPaths.includes(realpathSync(outside)), 'registered worktree outside roots is scanned');
    assert.ok(!orphanPaths.includes(realpathSync(repo)), 'main checkout is never a candidate');
    assert.equal(orphanPaths.filter(p => p === realpathSync(inside)).length, 1, 'found by root and registration only once');
    assert.ok(snapshot.orphans.find(o => o.path === realpathSync(outside)).git.registered);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
