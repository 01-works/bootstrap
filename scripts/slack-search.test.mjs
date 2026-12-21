// slack-search 시험. 가짜 Slack(127.0.0.1), 가짜 security(키체인)·osascript(대화상자)·infisical만 쓴다.
// 실제 키체인·Infisical·Slack·대화상자에는 닿지 않는다: TTY가 필요한 경로는 도구를 바꿔 넣는 시험용 진입점으로만 실행하고,
// 실제 진입점은 도움말과 거절(터미널 아님·macOS 아님) 경로만 실행한다. 터미널 경로는 python3 pty로 실제 TTY에서 돌린다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ACCOUNT, PENDING, SCOPES, SECRET, SERVICE, SLACK_API, channelTypes, checkScopes, render, search } from './slack-search.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT = join(repo, 'scripts/slack-search.mjs');
const TOKEN = 'xoxp-synthetic-test-token-0001';
const TEAM = 'T0SYNTH', USER = 'U0SYNTH';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'slack-search-')));
after(() => rmSync(root, { recursive: true, force: true }));

// 가짜 도구는 모두 같은 기록(FAKE_LOG)에 차례로 남긴다. 토큰·검색어는 기록하지 않는다(대화상자 결과만 시험용으로 남김).
const bin = join(root, 'bin');
mkdirSync(bin);
const node = `#!${process.execPath}\nconst fs = require('node:fs');\nconst note = x => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(x) + '\\n');\n`;
const hang = `fs.writeFileSync(process.env.FAKE_PID, String(process.pid)); for (const s of ['SIGINT', 'SIGHUP']) process.on(s, () => {}); setInterval(() => {}, 1000);`;
writeFileSync(join(bin, 'infisical'), `${node}
const a = process.argv.slice(2);
note({ tool: 'infisical', args: a });
const modes = (process.env.FAKE_INF_MODE || '').split(','), mode = modes[0];
if (a[0] === 'profile') { if (mode === 'nologin') process.exit(1); process.stdout.write('tester\\n'); process.exit(0); }
if (a[0] === 'login') process.exit(0);
if (a[0] === 'secrets-manager') process.exit(mode === 'noproject' ? 1 : 0);
if (a[0] === 'secrets' && a[1] === 'get' && mode === 'hang') {
  // 만료된 세션이 띄우는 재로그인처럼 손자까지 남기는 조회. 분리된 그룹이라 터미널 신호를 받지 않는다.
  const grand = require('node:child_process').spawn('/bin/sleep', ['300'], { stdio: 'ignore' });
  fs.writeFileSync(process.env.FAKE_PID + '.grand', String(grand.pid));
  ${hang}
} else if (a[0] === 'secrets' && a[1] === 'get') {
  const s = JSON.parse(process.env.FAKE_SECRETS || '{}');
  const path = a[a.indexOf('--path') + 1], over = a.find(x => x.startsWith('--secret-overriding=')).split('=')[1];
  const personalBefore = fs.readFileSync(process.env.FAKE_LOG, 'utf8').includes('"--secret-overriding=true"');
  if (modes.includes('scrubfail') && over === 'false' && personalBefore) process.exit(1);
  const value = s[path + ':' + a[2] + ':' + over] ?? '';
  // 실제 CLI(v0.45 packages/util/secrets.go)처럼 성공한 조회마다 경로별 백업을 덮어쓴다(파일 이름에 개인 override 여부가 없음).
  const backup = process.env.FAKE_INF_BACKUP, saved = fs.existsSync(backup) ? JSON.parse(fs.readFileSync(backup, 'utf8')) : {};
  fs.writeFileSync(backup, JSON.stringify({ ...saved, [path]: value }));
  const finish = () => { process.stdout.write(value); process.exit(0); };
  // slowshared: 처음 공유값 조회 중에 forget할 수 있게 1초 걸린다.
  if (modes.includes('slowshared') && over === 'false' && path === ${JSON.stringify(SECRET.path)} && !personalBefore) {
    fs.writeFileSync(process.env.FAKE_PID, String(process.pid)); setTimeout(finish, 1000);
  } else
  // slowpersonal: 개인값 조회 중에 신호를 보낼 수 있게 1초 걸린다. stuckpersonal: 백업을 남긴 뒤 응답하지 않는다(기한 초과).
  if (over === 'true' && (modes.includes('slowpersonal') || modes.includes('stuckpersonal'))) {
    fs.writeFileSync(process.env.FAKE_PID, String(process.pid));
    if (modes.includes('slowpersonal')) setTimeout(finish, 1000); else setInterval(() => {}, 1000);
  } else finish();
} else process.exit(1);
`, { mode: 0o755 });
writeFileSync(join(bin, 'security'), `${node}
const db = process.env.FAKE_KC, modes = (process.env.FAKE_KC_MODE || '').split(','), mode = modes[0];
let pause = false;  // slowadd: 등록을 쓴 뒤(잠금을 푼 뒤) 1초 멈춘다
const load = () => (fs.existsSync(db) ? JSON.parse(fs.readFileSync(db, 'utf8')) : {});
const opt = (r, f) => { const i = r.indexOf(f); return i < 0 ? undefined : r[i + 1]; };
function run(args) {
  const [cmd, ...r] = args, items = load(), svc = opt(r, '-s'), acct = opt(r, '-a'), kc = r[r.length - 1];
  // find·delete의 -j는 주석까지 같은 항목만 고른다(add의 -j는 넣을 주석).
  const j = cmd === 'add-generic-password' ? undefined : opt(r, '-j'), match = j === undefined ? {} : { match: j };
  const key = Object.keys(items).find(k => k.startsWith(svc + '|') && (!acct || k === svc + '|' + acct) && (j === undefined || items[k].comment === j));
  if (cmd === 'find-generic-password') {
    note({ tool: 'security', cmd, secret: r.includes('-w'), acct: acct ?? null, ...match, kc });
    if (mode === 'warn') process.stderr.write('security: warning\\n');
    // slowcheck: setup이 등록을 넣기 직전 예약 확인(세 번째 -j 조회: 개인값 전·Slack 전 다음)에서 1초 멈춘다(잠금 밖).
    if (modes.includes('slowcheck') && acct === ${JSON.stringify(PENDING)} && j !== undefined && !items[svc + '|' + ${JSON.stringify(ACCOUNT)}]) {
      const n = Number(fs.existsSync(db + '.checks') ? fs.readFileSync(db + '.checks', 'utf8') : 0) + 1;
      fs.writeFileSync(db + '.checks', String(n));
      if (n === 3) pause = true;
    }
    // forgetbetween: 등록을 본 뒤 예약을 보는 사이 forget이 등록을 지운 것처럼 만든다.
    if (mode === 'forgetbetween' && acct === ${JSON.stringify(PENDING)}) { delete items[svc + '|' + ${JSON.stringify(ACCOUNT)}]; fs.writeFileSync(db, JSON.stringify(items)); }
    if (r.includes('-w') && mode === 'hang') { ${hang} return null; }
    if (r.includes('-w') && mode === 'deny') { process.stderr.write('security: denied\\n'); return 51; }
    if (r.includes('-w') && mode === 'mismatch') { process.stdout.write('xoxp-synthetic-other-0000\\n'); return 0; }
    // readswap: 다시 읽기 직전 forget과 다른 setup이 끼어들어 그 setup의 등록이 들어간 것처럼 만든다.
    if (r.includes('-w') && mode === 'readswap') {
      delete items[svc + '|' + ${JSON.stringify(PENDING)}];
      items[svc + '|' + ${JSON.stringify(ACCOUNT)}] = { acct: ${JSON.stringify(ACCOUNT)}, comment: ${JSON.stringify(`${TEAM}:U0SYNTH2:fedcba9876543210`)}, value: 'xoxp-synthetic-test-token-0002' };
      fs.writeFileSync(db, JSON.stringify(items));
      process.stdout.write('xoxp-synthetic-test-token-0002\\n'); return 0;
    }
    if (!key) { process.stderr.write('security: The specified item could not be found in the keychain.\\n'); return 44; }
    if (r.includes('-w')) { process.stdout.write(items[key].value + '\\n'); return 0; }
    const it = items[key], icmt = it.raw ?? (it.comment === undefined ? '"icmt"<blob>=<NULL>' : '"icmt"<blob>="' + it.comment + '"');
    process.stdout.write('keychain: "' + kc + '"\\nclass: "genp"\\nattributes:\\n    "acct"<blob>="' + it.acct + '"\\n    ' + icmt + '\\n    "svce"<blob>="' + svc + '"\\n');
    return 0;
  }
  if (cmd === 'add-generic-password') {
    note({ tool: 'security', cmd, acct, comment: opt(r, '-j') ?? null, trusted: opt(r, '-T') ?? null, hex: Boolean(opt(r, '-X')), plain: r.includes('-w'), update: r.includes('-U'), kc });
    // addfail: 등록 쓰기 실패, reservefail: 예약 쓰기 실패(이미 있음과 다른 오류)
    if ((mode === 'addfail' && acct === ${JSON.stringify(ACCOUNT)}) || (mode === 'reservefail' && acct === ${JSON.stringify(PENDING)})) { process.stderr.write('security: write failed\\n'); return 1; }
    if (items[svc + '|' + acct]) { process.stderr.write('security: The specified item already exists in the keychain.\\n'); return 45; }
    // reservewritefail: 예약을 쓴 뒤 실패로 끝난다
    if (mode === 'reservewritefail' && acct === ${JSON.stringify(PENDING)}) {
      fs.writeFileSync(db, JSON.stringify({ ...items, [svc + '|' + acct]: { acct, comment: opt(r, '-j'), value: 'pending' } }));
      process.stderr.write('security: write interrupted\\n'); return 1;
    }
    items[svc + '|' + acct] = { acct, comment: opt(r, '-j'), value: Buffer.from(opt(r, '-X'), 'hex').toString('utf8') };
    // pendinggone: 등록을 쓴 직후 forget이 예약을 지운 것처럼 만든다.
    if (acct === ${JSON.stringify(ACCOUNT)} && modes.includes('pendinggone')) delete items[svc + '|' + ${JSON.stringify(PENDING)}];
    if (acct === ${JSON.stringify(ACCOUNT)} && modes.includes('slowadd')) pause = true;
    if (acct === ${JSON.stringify(PENDING)} && modes.includes('slowreserve')) pause = true;
    fs.writeFileSync(db, JSON.stringify(items));
    return 0;
  }
  if (cmd === 'delete-generic-password') {
    note({ tool: 'security', cmd, acct, ...match });
    if (modes.includes('deletefail') && acct === ${JSON.stringify(ACCOUNT)}) { process.stderr.write('security: delete failed\\n'); return 1; }
    if (modes.includes('deletewarn')) process.stderr.write('security: warning\\n');
    // 실제 security처럼 없음·삭제 확인도 stderr에 쓴다.
    if (!key) { process.stderr.write('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\\n'); return 44; }
    delete items[key];
    fs.writeFileSync(db, JSON.stringify(items));
    process.stderr.write('password has been deleted.\\n');
    return 0;
  }
  return 2;
}
// 실제 키체인처럼 동시에 실행돼도 항목 읽기·쓰기가 섞이지 않게 잠근다.
const lock = db + '.lock', wait = new Int32Array(new SharedArrayBuffer(4));
const locked = fn => { for (;;) { try { fs.mkdirSync(lock); break; } catch { Atomics.wait(wait, 0, 0, 5); } } try { return fn(); } finally { fs.rmdirSync(lock); } };
const a = process.argv.slice(2);
if (a[0] === '-i') {
  // 실제 security -i처럼 명령이 실패해도 0으로 끝난다(오류는 stderr).
  for (const line of fs.readFileSync(0, 'utf8').split('\\n').filter(Boolean)) {
    note({ tool: 'security', interactive: true, tokenInLine: line.includes('xoxp-') });
    locked(() => run((line.match(/"[^"]*"|\\S+/g) || []).map(t => (t.startsWith('"') ? t.slice(1, -1) : t))));
    if (pause) { fs.writeFileSync(process.env.FAKE_PID, String(process.pid)); Atomics.wait(wait, 0, 0, 1000); }
  }
  process.exit(0);
}
const status = a.includes('-w') && mode === 'hang' ? run(a) : locked(() => run(a));
if (pause) { fs.writeFileSync(process.env.FAKE_PID, String(process.pid)); Atomics.wait(wait, 0, 0, 1000); }
if (status !== null) process.exit(status);
`, { mode: 0o755 });
writeFileSync(join(bin, 'osascript'), `${node}
const script = fs.readFileSync(0, 'utf8'), mode = process.env.FAKE_OSA_MODE || '';
if (script.includes('defaultAnswer')) {
  note({ tool: 'osascript', kind: 'ask', args: process.argv.slice(2) });
  if (mode === 'hang') { ${hang} }
  else if (mode === 'cancel') { process.stderr.write('execution error: User canceled. (-128)\\n'); process.exit(1); }
  else if (mode === 'gaveup') { process.stdout.write('!\\n'); process.exit(0); }
  else if (mode === 'fail') { process.stderr.write('execution error: ' + process.env.FAKE_QUERY + ' 비밀 (-2741)\\n'); process.exit(1); }
  else if (mode === 'crash') process.kill(process.pid, 'SIGKILL');
  else if (mode === 'weird') { process.stdout.write('?\\n'); process.exit(0); }
  else if (mode === 'forget') { fs.writeFileSync(process.env.FAKE_KC, '{}'); process.stdout.write('=' + process.env.FAKE_QUERY + '\\n'); process.exit(0); }  // 입력하는 사이 다른 터미널에서 forget
  else { process.stdout.write('=' + process.env.FAKE_QUERY + '\\n'); process.exit(0); }
} else {
  const pages = JSON.parse(/const pages = (.*);\\n/.exec(script)[1]);
  note({ tool: 'osascript', kind: 'show', pages });
  if (mode === 'showfail') { process.stderr.write('execution error: ' + pages.join(' ') + ' (-1708)\\n'); process.exit(1); }
  if (mode === 'showcrash') process.kill(process.pid, 'SIGKILL');
  if (mode === 'showclose') { process.stderr.write('execution error: User canceled. (-128)\\n'); process.exit(1); }
  process.exit(0);
}
`, { mode: 0o755 });

// 시험용 진입점: 주소는 SLACK_API로 만든 그대로 받아 가짜 Slack으로 넘기고, 도구 경로만 가짜로 바꾼다. 저장소에는 두지 않는다.
const harness = join(root, 'harness.mjs');
writeFileSync(harness, `import { cli, SLACK_API } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
const fetchImpl = (url, init) => {
  if (!String(url).startsWith(SLACK_API)) throw new Error('unexpected url');
  return fetch(process.env.FAKE_SLACK + String(url).slice(SLACK_API.length), { ...init, headers: { ...init.headers, 'x-test-url': String(url) } });
};
process.exit(await cli(process.argv.slice(2), { fetchImpl, platform: 'darwin', timeouts: process.env.FAKE_TIMEOUTS ? JSON.parse(process.env.FAKE_TIMEOUTS) : undefined,
  tools: { security: ${JSON.stringify(join(bin, 'security'))}, osascript: process.env.FAKE_OSASCRIPT_PATH || ${JSON.stringify(join(bin, 'osascript'))}, lockf: '/usr/bin/lockf' } }));
`);

const seen = [];
const PREFIX = `/${randomBytes(8).toString('hex')}/api/`;
let answers = {};
let server, base;
before(async () => {
  // 이 기기의 다른 프로세스가 같은 포트를 두드려도 기록하지 않도록, 시험마다 정한 경로 아래 요청만 받는다.
  server = createServer((req, res) => {
    if (!req.url.startsWith(PREFIX)) { req.resume(); res.writeHead(404).end(); return; }
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const method = req.url.slice(PREFIX.length);
      seen.push({ method, url: req.headers['x-test-url'], auth: req.headers.authorization, type: req.headers['content-type'], body: raw ? JSON.parse(raw) : null });
      const answer = typeof answers[method] === 'function' ? answers[method](req) : answers[method];
      const [status, body, headers = { 'x-oauth-scopes': SCOPES.join(',') }] = answer ?? [404, { ok: false, error: 'unknown_method' }];
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}${PREFIX}`;
});
after(() => server?.close());
const fetchImpl = (url, init) => {
  assert.ok(String(url).startsWith(SLACK_API));
  return fetch(base + String(url).slice(SLACK_API.length), { ...init, headers: { ...init.headers, 'x-test-url': String(url) } });
};

const okAuth = { ok: true, team_id: TEAM, user_id: USER, team: 'synthetic', user: 'me' };
const CONTENT = '합성 본문 비밀계획';
const QUERY = '견적 합성';
const hits = { ok: true, warning: 'search_page_limit_reached', response_metadata: { next_cursor: 'abc' }, results: { messages: [
  { author_name: '합성 작성자', channel_name: 'synthetic-private', channel_id: 'C1', message_ts: '1766300000.000100',
    content: `${CONTENT}\x1b]0;evil-title\x07 끝`, permalink: 'https://example.invalid/archives/C1/p1',
    context_messages: { before: [{ text: '앞 합성 문맥', user_id: 'U2', ts: '1766299990.0001' }], after: [] } },
] } };
const scoped = (scopes = SCOPES.join(',')) => (scopes === null ? {} : { 'x-oauth-scopes': scopes });
const reset = (extra = {}) => { seen.length = 0; answers = { 'auth.test': [200, okAuth], 'assistant.search.context': [200, hits], ...extra }; };

let n = 0;
function fixture({ hostId = 'mine', secrets = SECRETS, registered = false, items = [], env = {} } = {}) {
  const dir = join(root, `case-${++n}`), home = join(dir, 'home');
  mkdirSync(join(home, '.config', 'bootstrap'), { recursive: true });
  if (hostId) writeFileSync(join(home, '.config', 'bootstrap', 'host-id'), hostId);
  const kc = join(dir, 'keychain.json');
  // registered: 정상 등록. items: 그 밖의 항목({ acct, comment?, raw?(주석 속성 줄), value? }).
  const all = [...(registered ? [{ acct: ACCOUNT, comment: `${TEAM}:${USER}:${MARK}` }] : []), ...items];
  if (all.length) writeFileSync(kc, JSON.stringify(Object.fromEntries(all.map(it => [`${SERVICE}|${it.acct}`, { value: TOKEN, ...it }]))));
  const e = { HOME: home, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, LANG: 'en_US.UTF-8', FAKE_SLACK: base,
    FAKE_LOG: join(dir, 'log'), FAKE_INF_BACKUP: join(dir, 'infisical-backup.json'), FAKE_KC: kc, FAKE_PID: join(dir, 'pid'), FAKE_QUERY: QUERY, FAKE_SECRETS: JSON.stringify(secrets), ...env };
  const log = () => (existsSync(e.FAKE_LOG) ? readFileSync(e.FAKE_LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
  const keychain = () => (existsSync(kc) ? JSON.parse(readFileSync(kc, 'utf8')) : {});
  return { dir, home, env: e, log, keychain, pid: e.FAKE_PID };
}
const MARK = '0123456789abcdef';  // 시험 등록의 setup 표식
const SECRETS = { '/hosts:HOST_WORK:false': 'mine ui\nshared ui,공용\n', [`${SECRET.path}:${SECRET.key}:false`]: 'disabled', [`${SECRET.path}:${SECRET.key}:true`]: TOKEN };

// 실제 TTY에서 실행. steps: ['wait', 글자] · ['file', 경로](생길 때까지) · ['send', 입력] · ['sleep', 초] · ['close'](터미널 닫기) · ['term'](CLI에만 SIGTERM) · ['kill9'](CLI 강제 종료).
const PTY = `
import base64, fcntl, json, os, pty, select, struct, sys, termios, time
cmd, steps = json.loads(sys.argv[1]), json.loads(sys.argv[2])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
buf, done, closed = b'', False, False
def pump(until, timeout):
    global buf, done
    end = time.time() + timeout
    while not done and not closed and time.time() < end and not until():
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b''
            if not data:
                done = True
            buf += data
for step in steps:
    kind = step[0]
    if kind == 'wait':
        pump(lambda: step[1].encode() in buf, 15)
    elif kind == 'file':
        end = time.time() + 15
        while not os.path.exists(step[1]) and time.time() < end:
            pump(lambda: False, 0.05)
    elif kind == 'send':
        try:
            os.write(fd, step[1].encode())
        except OSError:
            done = True
    elif kind == 'sleep':
        pump(lambda: False, step[1])
    elif kind == 'term':
        os.kill(pid, 15)
    elif kind == 'kill9':
        os.kill(pid, 9)
    elif kind == 'close':
        os.close(fd)
        closed = True
if not closed:
    pump(lambda: False, 20)
_, status = os.waitpid(pid, 0)
print(json.dumps({'status': os.waitstatus_to_exitcode(status), 'out': base64.b64encode(buf).decode()}))
`;
function tty(f, args, steps = []) {
  return new Promise((resolve, reject) => {
    execFile('python3', ['-I', '-c', PTY, JSON.stringify([process.execPath, harness, ...args]), JSON.stringify(steps)],
      { env: f.env, timeout: 90_000, maxBuffer: 1 << 22 }, (err, stdout, stderr) => {
        if (err) return reject(new Error(`${err.message}\n${stderr}`));
        const r = JSON.parse(stdout);
        resolve({ status: r.status, out: Buffer.from(r.out, 'base64').toString('utf8') });
      });
  });
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async file => {
  const pid = Number(readFileSync(file, 'utf8'));
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise(r => setTimeout(r, 50));
  return !alive(pid);
};
const tools = (f, tool) => f.log().filter(x => x.tool === tool);
const listing = dir => readdirSync(dir, { recursive: true }).map(String).sort();
// 터미널 출력에 화면·스크롤백을 지우거나 대체 화면으로 가는 제어 문자, 검색어·결과·토큰이 없다.
function cleanTerminal(out) {
  assert.ok(!out.includes('\x1b'), '터미널 제어 문자 없음(스크롤백·화면 보존)');
  for (const s of [QUERY, CONTENT, TOKEN, '앞 합성 문맥']) assert.ok(!out.includes(s), `터미널에 ${s} 없음`);
}

test('설치: 저장소 링크·실행 권한, 임시 HOME의 dotfiles 설치와 경로 별칭에서 도움말은 0, 실행은 거절(0 아님)', async () => {
  assert.equal(readlinkSync(join(repo, 'home/bootstrap/.local/bin/slack-search')), '../../../../scripts/slack-search.mjs');
  assert.ok(statSync(SCRIPT).mode & 0o111, '실행 권한');
  const dir = join(root, 'install');
  const work = join(dir, 'repo'), home = join(dir, 'home');
  for (const d of ['scripts/steps', 'home/bootstrap/.local/bin', 'bin']) mkdirSync(join(work, d), { recursive: true });
  for (const f of ['bootstrap.sh', 'scripts/lib.sh', 'scripts/steps/40-dotfiles.sh', 'scripts/slack-search.mjs', 'scripts/sites-cli.mjs', 'scripts/host-table.mjs', 'scripts/infisical.mjs']) {
    copyFileSync(join(repo, f), join(work, f));
  }
  writeFileSync(join(work, 'scripts/doctor.sh'), 'exit 0\n');
  symlinkSync('../../../../scripts/slack-search.mjs', join(work, 'home/bootstrap/.local/bin/slack-search'));
  const env = { HOME: home, XDG_STATE_HOME: join(dir, 'state'), XDG_CONFIG_HOME: join(dir, 'config'), BOOTSTRAP_ROOT: work,
    DRY_RUN: '0', ASSUME_YES: '0', PATH: `${dirname(process.execPath)}:/usr/bin:/bin` };
  // CI의 MACOS_TESTS에 있어 macOS에서 실제 dotfiles 단계로 설치한다.
  const link = join(home, '.local/bin/slack-search');
  const installed = spawnSync('/bin/bash', [join(work, 'bootstrap.sh'), '--only', 'dotfiles'], { env, encoding: 'utf8' });
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  assert.equal(readlinkSync(link), join(work, 'home/bootstrap/.local/bin/slack-search'));
  symlinkSync(join(home, '.local/bin'), join(dir, 'alias bin'));
  const alias = join(dir, 'alias bin/slack-search');
  for (const entry of [link, alias]) {
    for (const flag of ['--help', '-h']) {
      const r = spawnSync(entry, [flag], { env: { ...env, PATH: `${join(home, '.local/bin')}:${env.PATH}` }, encoding: 'utf8' });
      assert.equal(r.status, 0, `${entry} ${flag}: ${r.stderr}`);
      assert.match(r.stdout, /slack-search setup --team/);
    }
    // 실제 진입점: 파이프로 실행하면 키체인·대화상자·Infisical을 부르기 전에 거절한다(0으로 조용히 끝나지 않음).
    for (const argv of [[], ['setup', '--team', TEAM, '--user', USER], ['forget']]) {
      const r = spawnSync(entry, argv, { env, encoding: 'utf8', input: '' });
      assert.equal(r.status, 2, `${entry} ${argv.join(' ')}`);
      assert.match(r.stderr, /터미널에서만|macOS/);
    }
    const unknown = spawnSync(entry, ['--bogus'], { env, encoding: 'utf8' });
    assert.equal(unknown.status, 2);
  }
  const viaPath = spawnSync('slack-search', ['-h'], { env: { ...env, PATH: `${join(dir, 'alias bin')}:${env.PATH}` }, encoding: 'utf8' });
  assert.equal(viaPath.status, 0);
});

test('setup: 등록 없음 확인 → 배치표 → 공유값 disabled → 개인값 순서로 한 번씩 읽고, 접근 앱 없는 키체인 항목으로 넣는다', async () => {
  reset();
  const f = fixture();
  const r = await tty(f, ['setup', '--team', TEAM, '--user', USER]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /등록했습니다/);
  assert.match(r.out, /개인 override 값을 지우세요/);
  assert.match(r.out, /항상 허용/);
  assert.ok(!r.out.includes(TOKEN));
  const log = f.log();
  const kc = join(f.home, 'Library/Keychains/login.keychain-db');
  const find = (acct, secret = false) => ({ tool: 'security', cmd: 'find-generic-password', secret, acct, kc });
  const add = (acct, comment) => [{ tool: 'security', interactive: true, tokenInLine: false },
    { tool: 'security', cmd: 'add-generic-password', acct, comment, trusted: '', hex: true, plain: false, update: false, kc }];
  const comment = log.find(x => x.cmd === 'add-generic-password').comment;
  assert.match(comment, new RegExp(`^${TEAM}:${USER}:[0-9a-f]{16}$`), '주석은 팀:사용자:이 setup의 표식');
  assert.deepEqual(log.slice(0, log.findIndex(x => x.tool === 'infisical')), [find(ACCOUNT), find(PENDING), ...add(PENDING, comment), find(ACCOUNT)],
    '등록 상태 확인 → 예약 → 다시 확인 뒤에만 Infisical');
  const inf = log.filter(x => x.tool === 'infisical').map(x => x.args);
  assert.deepEqual(inf.map(a => a[0]), ['profile', 'login', 'secrets-manager', 'secrets', 'secrets', 'secrets', 'secrets'], '사전 검사 한 번, 값 네 번');
  assert.deepEqual(inf.slice(3).map(a => [a[2], a[a.indexOf('--path') + 1], a.find(x => x.startsWith('--secret-overriding='))]), [
    ['HOST_WORK', '/hosts', '--secret-overriding=false'],
    [SECRET.key, SECRET.path, '--secret-overriding=false'],
    [SECRET.key, SECRET.path, '--secret-overriding=true'],
    [SECRET.key, SECRET.path, '--secret-overriding=false'],
  ], '개인값 뒤 공유값을 다시 읽어 CLI 백업을 덮는다');
  assert.ok(!readFileSync(f.env.FAKE_INF_BACKUP, 'utf8').includes(TOKEN), 'CLI 백업에 개인값이 남지 않음');
  assert.ok(inf.flat().every(x => !x.includes('xoxp-')));
  const after = log.slice(log.findLastIndex(x => x.tool === 'infisical') + 1);
  const mine = { ...find(PENDING), match: comment };
  assert.deepEqual(after, [mine, mine, ...add(ACCOUNT, comment), find(ACCOUNT, true),
    { tool: 'security', cmd: 'delete-generic-password', acct: PENDING, match: comment }],
    '예약이 아직 자기 것인지 확인(Slack 전·잠금 안 넣기 직전) → 등록 → 다시 읽어 확인 → 주석까지 같은 자기 예약만 지움');
  const sharedAt = log.findIndex(x => x.tool === 'infisical' && x.args.includes('--secret-overriding=false') && x.args.includes(SECRET.path));
  const personalAt = log.findIndex(x => x.tool === 'infisical' && x.args.includes('--secret-overriding=true'));
  assert.deepEqual(log.slice(sharedAt + 1, personalAt), [mine], '공유값 확인 뒤, 개인값 전에 예약이 아직 자기 것인지 본다');
  assert.deepEqual(f.keychain(), { [`${SERVICE}|${ACCOUNT}`]: { acct: ACCOUNT, comment, value: TOKEN } }, '고정 계정 한 건, 예약은 지움');
  assert.deepEqual(seen.map(s => [s.url, s.auth]), [[`${SLACK_API}auth.test`, `Bearer ${TOKEN}`]], JSON.stringify(seen.map(s => [s.method, s.type])));
  const lock = '.local/state/bootstrap/slack-search.lock';
  assert.deepEqual(listing(f.home), ['.config', '.config/bootstrap', '.config/bootstrap/host-id', '.local', '.local/state', '.local/state/bootstrap', lock].sort(),
    'HOME에는 빈 키체인 잠금 파일만 만든다');
  assert.equal(readFileSync(join(f.home, lock), 'utf8'), '', '잠금 파일은 비어 있음');
});

test('setup 거절: 이미 등록·기기·공유값·개인값·로그인·팀·권한 범위를 구분하고, 필요 이상 읽거나 넣지 않는다', async () => {
  const notSecond = f => tools(f, 'infisical').every(x => !x.args.includes('--secret-overriding=true'));
  const cases = [
    ['이미 등록', { registered: true }, null, /이미 등록되어 있습니다.*forget/s, f => assert.deepEqual(tools(f, 'infisical'), [], '재조회 없음')],
    ['공용 기기', { hostId: 'shared' }, null, /개인 기기로 등록된 Mac/, notSecond],
    ['미등록 기기', { hostId: 'nobody' }, null, /개인 기기로 등록된 Mac/, notSecond],
    ['기기 ID 없음', { hostId: null }, null, /기기의 ID/, f => assert.deepEqual(tools(f, 'infisical'), [])],
    ['미로그인', { env: { FAKE_INF_MODE: 'nologin' } }, null, /Infisical을 쓸 수 없습니다\(infisical 미로그인\)/, notSecond],
    ['프로젝트 접근', { env: { FAKE_INF_MODE: 'noproject' } }, null, /프로젝트 접근 안 됨/, notSecond],
    ['공유 항목 없음', { secrets: { ...SECRETS, [`${SECRET.path}:${SECRET.key}:false`]: '' } }, null, /항목이 없습니다/, notSecond],
    ['공유값 노출', { secrets: { ...SECRETS, [`${SECRET.path}:${SECRET.key}:false`]: TOKEN } }, null, /공유값이 disabled가 아닙니다. 개인값은 읽지 않았습니다/, notSecond],
    ['개인값 없음', { secrets: { ...SECRETS, [`${SECRET.path}:${SECRET.key}:true`]: 'disabled' } }, null, /개인 override가 없습니다/],
    ['개인값 형식', { secrets: { ...SECRETS, [`${SECRET.path}:${SECRET.key}:true`]: 'xoxb-synthetic-bot-token' } }, null, /형식이 아닙니다/],
    ['다른 팀', {}, { 'auth.test': [200, { ...okAuth, team_id: 'T0OTHER' }] }, /고정한 값과 다릅니다/],
    ['다른 사용자', {}, { 'auth.test': [200, { ...okAuth, user_id: 'U0OTHER' }] }, /고정한 값과 다릅니다/],
    ['봇', {}, { 'auth.test': [200, { ...okAuth, bot_id: 'B1' }] }, /고정한 값과 다릅니다/],
    ['권한 초과', {}, { 'auth.test': [200, okAuth, scoped(`${SCOPES.join(',')},chat:write`)] }, /초과 chat:write/],
    ['권한 누락', {}, { 'auth.test': [200, okAuth, scoped(SCOPES.slice(1).join(','))] }, /누락 search:read\.im/],
    ['권한 불명', {}, { 'auth.test': [200, okAuth, scoped(null)] }, /x-oauth-scopes/],
    ['키체인 실패', { env: { FAKE_KC_MODE: 'addfail' } }, null, /키체인에 넣지 못했습니다/],
    ['예약 실패', { env: { FAKE_KC_MODE: 'reservefail' } }, null, /setup 예약을 넣지 못했습니다\. Infisical은 읽지 않았습니다/, f => assert.deepEqual(tools(f, 'infisical'), [])],
    ['예약 쓴 뒤 실패', { env: { FAKE_KC_MODE: 'reservewritefail' } }, null, /setup 예약을 넣지 못했습니다/, f => assert.deepEqual(tools(f, 'infisical'), [])],
    ['백업 덮기 실패', { env: { FAKE_INF_MODE: 'scrubfail' } }, null, /백업을 공유값으로 덮지 못했습니다.*키체인에 넣지 않았습니다/s,
      () => assert.deepEqual(seen, [], 'Slack 호출 없음')],
  ];
  for (const [name, opts, slack, re, extra] of cases) {
    reset(slack ?? {});
    const f = fixture(opts);
    const before = JSON.stringify(f.keychain());
    const r = await tty(f, ['setup', '--team', TEAM, '--user', USER]);
    assert.equal(r.status, 2, `${name}: ${r.out}`);
    assert.match(r.out, re, name);
    assert.ok(!r.out.includes(TOKEN), name);
    if (name !== '키체인 실패') assert.equal(JSON.stringify(f.keychain()), before, `${name}: 키체인 그대로`);
    else assert.deepEqual(f.keychain(), {}, '실패해도 덮어쓰지 않음');
    extra?.(f);
  }
  for (const argv of [['setup', '--team', TEAM], ['setup', '--team', 'bad', '--user', USER]]) {
    const f = fixture();
    const r = await tty(f, argv);
    assert.equal(r.status, 2);
    assert.deepEqual(f.log(), [], '인자 오류는 아무것도 부르지 않음');
  }
});

test('검색: 재시작 포함 Infisical 0회, 확인 창 뒤 대화상자에서만 입력·표시, 터미널 기록 보존', async () => {
  const f = fixture({ registered: true });
  const before = listing(f.home);
  for (const run of [1, 2]) {
    reset();
    const r = await tty(f, run === 1 ? [] : ['--in', 'private,im', '--limit', '5', '--context']);
    assert.equal(r.status, 0, r.out);
    cleanTerminal(r.out);
    assert.match(r.out, /끝났습니다/);
    assert.deepEqual(seen.map(s => s.url), [`${SLACK_API}auth.test`, `${SLACK_API}assistant.search.context`], '고정 공식 주소');
    for (const s of seen) {
      assert.equal(s.auth, `Bearer ${TOKEN}`);
      assert.match(s.type, /^application\/json/);
      assert.ok(!JSON.stringify(s.body).includes(TOKEN));
    }
    assert.deepEqual(seen[1].body, {
      query: QUERY, channel_types: run === 1 ? ['public_channel', 'private_channel', 'im', 'mpim'] : ['private_channel', 'im'],
      content_types: ['messages'], limit: run === 1 ? 10 : 5, include_bots: false, include_context_messages: run === 2, sort: 'score', sort_dir: 'desc',
    });
  }
  const log = f.log();
  assert.deepEqual(tools(f, 'infisical'), [], '런타임 Infisical 0회(두 번 실행)');
  const order = log.map(x => x.tool === 'security' ? `security:${x.secret ? 'secret' : `attrs:${x.acct}`}` : `osascript:${x.kind}`);
  const attrs = [`security:attrs:${ACCOUNT}`, `security:attrs:${PENDING}`, `security:attrs:${ACCOUNT}`];
  assert.deepEqual(order, Array(2).fill([...attrs, 'security:secret', ...attrs, 'osascript:ask', ...attrs, ...attrs, 'osascript:show']).flat(),
    '등록·예약 확인 → 토큰 읽기 → 같은 등록이고 예약이 없는지 다시 확인 → 검색어 받은 뒤·auth.test 뒤 다시 확인하고 사용');
  assert.ok(log.filter(x => x.kind).every(x => !x.args || x.args.join(' ') === '-l JavaScript -'), '스크립트는 stdin으로만');
  const shown = log.filter(x => x.kind === 'show').map(x => x.pages.join('\n'));
  assert.ok(shown.every(p => p.includes(CONTENT) && !p.includes('\x1b') && !p.includes('evil-title\x07')));
  assert.match(shown[1], /앞 합성 문맥/);
  assert.match(shown[0], /search_page_limit_reached/);
  assert.deepEqual(listing(f.home), before, '검색어·결과를 파일로 남기지 않음');
});

test('취소·종료: 대화상자 취소·시간 초과, 확인 창 거부, Ctrl+C·터미널 닫기에서 대기를 풀고 기록을 보존한다', async () => {
  const cases = [
    ['대화상자 취소', { FAKE_OSA_MODE: 'cancel' }, null, 0, /취소했습니다\. 검색하지 않았습니다/],
    ['대화상자 시간 초과', { FAKE_OSA_MODE: 'gaveup' }, null, 0, /입력이 없어 닫혔습니다\. 검색하지 않았습니다/],
    ['확인 창 거부', { FAKE_KC_MODE: 'deny' }, null, 2, /읽지 못했습니다/],
    ['대화상자 중 Ctrl+C', { FAKE_OSA_MODE: 'hang' }, 'pid', 130, null],
    ['확인 창 중 Ctrl+C', { FAKE_KC_MODE: 'hang' }, 'pid', 130, null],
    ['대화상자 중 터미널 닫기', { FAKE_OSA_MODE: 'hang' }, 'close', null, null],
  ];
  for (const [name, env, how, status, re] of cases) {
    reset();
    const f = fixture({ registered: true, env });
    const steps = how === 'pid' ? [['file', f.pid], ['sleep', 0.2], ['send', '\x03']] : how === 'close' ? [['file', f.pid], ['sleep', 0.2], ['close']] : [];
    const r = await tty(f, [], steps);
    if (status !== null) assert.equal(r.status, status, `${name}: ${r.out}`);
    else assert.notEqual(r.status, 0, name);
    if (re) assert.match(r.out, re, name);
    cleanTerminal(r.out);
    if (how) assert.ok(await gone(f.pid), `${name}: 기다리던 자식이 끝남`);
    assert.deepEqual(seen, [], `${name}: Slack 호출 없음`);
    assert.deepEqual(tools(f, 'infisical'), [], `${name}: Infisical 0회`);
  }
});

test('검색 거절: 등록 없음·경고·권한 범위·팀 불일치, 파이프·인자 검색어에서 Infisical·Slack을 부르지 않는다', async () => {
  reset();
  let f = fixture();
  let r = await tty(f, []);
  assert.equal(r.status, 2);
  assert.match(r.out, /등록이 없습니다.*Infisical은 읽지 않았습니다/s);
  assert.deepEqual(f.log().map(x => [x.cmd, x.acct, x.secret]), [['find-generic-password', ACCOUNT, false], ['find-generic-password', PENDING, false]], '등록·예약 속성만 확인');
  f = fixture({ registered: true, env: { FAKE_KC_MODE: 'warn' } });
  r = await tty(f, []);
  assert.equal(r.status, 2);
  assert.deepEqual(f.log().map(x => x.tool), ['security'], '경고가 있으면 값을 읽지 않음');
  for (const [name, slack, re, calls] of [
    ['권한 초과', { 'auth.test': [200, okAuth, scoped(`${SCOPES.join(',')},chat:write`)] }, /초과 chat:write/, ['auth.test']],
    ['권한 불명', { 'auth.test': [200, okAuth, scoped(null)] }, /x-oauth-scopes/, ['auth.test']],
    ['검색 응답 권한 다름', { 'assistant.search.context': [200, hits, scoped('search:read.public')] }, /누락/, ['auth.test', 'assistant.search.context']],
    ['다른 팀', { 'auth.test': [200, { ...okAuth, team_id: 'T0OTHER' }] }, /고정한 값과 다릅니다/, ['auth.test']],
  ]) {
    reset(slack);
    f = fixture({ registered: true });
    r = await tty(f, []);
    assert.equal(r.status, 2, name);
    assert.match(r.out, re, name);
    cleanTerminal(r.out);
    assert.deepEqual(seen.map(s => s.method), calls, name);
    assert.ok(!f.log().some(x => x.kind === 'show'), `${name}: 결과 표시 없음`);
  }
  reset();
  f = fixture({ registered: true });
  for (const argv of [[], ['견적']]) {
    const p = spawnSync(process.execPath, [harness, ...argv], { env: f.env, encoding: 'utf8', input: '견적\n' });
    assert.equal(p.status, 2);
    assert.equal(p.stdout, '');
  }
  r = await tty(f, ['견적']);
  assert.equal(r.status, 2);
  assert.match(r.out, /인자로 받지 않습니다/);
  assert.deepEqual(f.log(), []);
  assert.deepEqual(seen, []);
});

test('forget: 이 도구 항목만 지우고, 그 뒤에만 setup이 다시 Infisical을 읽는다', async () => {
  reset();
  const f = fixture({ registered: true });
  let r = await tty(f, ['forget']);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(f.keychain(), {});
  assert.deepEqual(f.log().map(x => [x.cmd, x.acct, x.secret]), [['find-generic-password', ACCOUNT, false], ['delete-generic-password', ACCOUNT, undefined],
    ['find-generic-password', PENDING, false], ['delete-generic-password', PENDING, undefined]], '잠금 안에서 지우기 직전마다 경고 없는 조회로 키체인 확인, 등록 먼저 예약 나중');
  r = await tty(f, ['forget']);
  assert.match(r.out, /등록이 없습니다/);
  // 등록을 지우지 못하면 예약을 남겨, 남은 등록을 검색이 쓰지 않는다.
  const k = fixture({ registered: true, items: [{ acct: PENDING, comment: `${TEAM}:${USER}:${MARK}`, value: 'pending' }], env: { FAKE_KC_MODE: 'deletefail' } });
  r = await tty(k, ['forget']);
  assert.equal(r.status, 2, r.out);
  assert.deepEqual(Object.keys(k.keychain()).sort(), [`${SERVICE}|${PENDING}`, `${SERVICE}|${ACCOUNT}`].sort(), '예약 유지');
  assert.match((await tty(fixture({ env: { FAKE_KC: k.env.FAKE_KC } }), [])).out, /다른 setup이 진행 중이거나 중단되었습니다/);
  assert.equal((await tty(fixture({ env: { FAKE_KC: k.env.FAKE_KC } }), ['forget'])).status, 0);
  assert.deepEqual(k.keychain(), {}, '다시 forget하면 미등록');
  // 지정한 키체인을 열지 못해 경고가 나면 다른 키체인을 지울 수 있으므로 아무것도 지우지 않는다.
  const w = fixture({ registered: true, env: { FAKE_KC_MODE: 'warn' } });
  const before = JSON.stringify(w.keychain());
  r = await tty(w, ['forget']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /키체인 등록 상태를 확인하지 못했습니다/);
  assert.ok(!w.log().some(x => x.cmd === 'delete-generic-password'), '삭제 명령 없음');
  assert.equal(JSON.stringify(w.keychain()), before);
  // 지우는 중 경고가 나도 성공으로 보고하지 않는다(정상 삭제 확인·없음 메시지는 실패가 아니다).
  const d = fixture({ registered: true, env: { FAKE_KC_MODE: 'deletewarn' } });
  r = await tty(d, ['forget']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /키체인에서 지우지 못했습니다/);
  r = await tty(f, ['setup', '--team', TEAM, '--user', USER]);
  assert.equal(r.status, 0, r.out);
  assert.ok(tools(f, 'infisical').length > 0);
});

test('기록이 다른 등록·남은 예약: 고정 계정만 forget으로 지우고, 이 서비스의 다른 항목은 건드리지 않는다', async () => {
  reset();
  const foreign = [{ acct: `${TEAM}:${USER}`, value: 'xoxp-old-format-item-0000' }, { acct: 'someone-else', value: 'other' }];
  const keep = f => Object.fromEntries(Object.entries(f.keychain()).filter(([k]) => !k.endsWith(`|${ACCOUNT}`) && !k.endsWith(`|${PENDING}`)));
  for (const [name, items, re] of [
    ['주석 다름', [{ acct: ACCOUNT, comment: 'xoxp-not-a-team' }], /팀·사용자 기록이 다릅니다\. slack-search forget/],
    ['주석 없음', [{ acct: ACCOUNT }], /팀·사용자 기록이 다릅니다/],
    ['주석 16진', [{ acct: ACCOUNT, raw: '"icmt"<blob>=0x0A41  "\\012A"' }], /팀·사용자 기록이 다릅니다/],
    ['주석 표식 없음', [{ acct: ACCOUNT, comment: `${TEAM}:${USER}` }], /팀·사용자 기록이 다릅니다/],
    ['남은 예약', [{ acct: PENDING, comment: `${TEAM}:${USER}:${MARK}`, value: 'pending' }], /다른 setup이 진행 중이거나 중단되었습니다.*forget/s],
  ]) {
    const f = fixture({ items: [...items, ...foreign] });
    const others = keep(f);
    for (const argv of [['setup', '--team', TEAM, '--user', USER], []]) {
      const r = await tty(f, argv);
      assert.equal(r.status, 2, `${name} ${argv[0]}: ${r.out}`);
      assert.match(r.out, re, name);
      assert.ok(!r.out.includes('xoxp-'), `${name}: 기록 값을 출력하지 않음`);
    }
    assert.deepEqual(tools(f, 'infisical'), [], `${name}: Infisical 0회`);
    assert.ok(!f.log().some(x => x.secret), `${name}: 비밀값을 읽지 않음`);
    let r = await tty(f, ['forget']);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(f.keychain(), others, `${name}: forget 한 번으로 고정 계정만 지움`);
    r = await tty(f, ['setup', '--team', TEAM, '--user', USER]);
    assert.equal(r.status, 0, `${name}: forget 뒤 setup: ${r.out}`);
    assert.deepEqual(keep(f), others, `${name}: 다른 항목 그대로`);
  }
});

test('setup 동시 실행: 다른 계정이어도 한 건만 등록하고, 진 쪽은 Infisical을 읽지 않으며 forget 한 번으로 미등록이 된다', async () => {
  const TOKEN2 = 'xoxp-synthetic-test-token-0002', USER2 = 'U0SYNTH2';
  reset({ 'auth.test': req => [200, { ...okAuth, user_id: req.headers.authorization === `Bearer ${TOKEN2}` ? USER2 : USER }] });
  const a = fixture({ env: { FAKE_INF_MODE: 'slowpersonal' } });
  const b = fixture({ secrets: { ...SECRETS, [`${SECRET.path}:${SECRET.key}:true`]: TOKEN2 }, env: { FAKE_INF_MODE: 'slowpersonal', FAKE_KC: a.env.FAKE_KC } });
  const [ra, rb] = await Promise.all([tty(a, ['setup', '--team', TEAM, '--user', USER]), tty(b, ['setup', '--team', TEAM, '--user', USER2])]);
  assert.equal([ra, rb].filter(r => r.status === 0).length, 1, `한 쪽만 성공: ${ra.out}\n---\n${rb.out}`);
  const [loser, lost] = ra.status === 0 ? [b, rb] : [a, ra];
  assert.equal(lost.status, 2, lost.out);
  assert.match(lost.out, /다른 setup이 진행 중이거나 중단되었습니다.*Infisical은 읽지 않았습니다/s);
  assert.deepEqual(tools(loser, 'infisical'), [], '진 쪽은 Infisical을 읽지 않음');
  assert.equal(Object.keys(a.keychain()).length, 1, `등록 한 건: ${JSON.stringify(Object.keys(a.keychain()))}`);
  let r = await tty(a, ['forget']);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(a.keychain(), {}, 'forget 한 번으로 미등록');
  r = await tty(b, []);
  assert.equal(r.status, 2);
  assert.match(r.out, /등록이 없습니다/);
});

test('forget 경합·중단·실패 뒤 재시도: 진행 중 setup에 forget하면 미등록으로 끝나고, 실패·중단 뒤에는 바로 다시 setup할 수 있다', async () => {
  const argv = ['setup', '--team', TEAM, '--user', USER];
  reset();
  let f = fixture({ env: { FAKE_INF_MODE: 'slowpersonal' } });
  const running = tty(f, argv);
  for (let i = 0; i < 200 && !existsSync(f.pid); i++) await new Promise(res => setTimeout(res, 20));
  let r = await tty(fixture({ env: { FAKE_KC: f.env.FAKE_KC } }), ['forget']);
  assert.equal(r.status, 0, r.out);
  r = await running;
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /forget이 실행되어 등록하지 않았습니다\. Slack에 보내지 않았습니다/);
  assert.deepEqual(f.keychain(), {}, 'setup 도중 forget: 미등록으로 끝남');
  assert.deepEqual(seen, [], '개인값 조회 중 철회: Slack 인증 안 함');
  assert.ok(!readFileSync(f.env.FAKE_INF_BACKUP, 'utf8').includes(TOKEN), '이미 읽은 개인값의 백업은 그대로 덮음');
  // 배치표·공유값 조회 중 철회되면 개인값을 읽지 않는다.
  reset();
  f = fixture({ env: { FAKE_INF_MODE: 'slowshared' } });
  const early = tty(f, argv);
  for (let i = 0; i < 200 && !existsSync(f.pid); i++) await new Promise(res => setTimeout(res, 20));
  assert.equal((await tty(fixture({ env: { FAKE_KC: f.env.FAKE_KC } }), ['forget'])).status, 0);
  r = await early;
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /forget이 실행되어 등록하지 않았습니다\. 개인값은 읽지 않았습니다/);
  assert.ok(!tools(f, 'infisical').some(x => x.args.includes('--secret-overriding=true')), '개인값 조회 없음');
  assert.deepEqual(seen, [], 'Slack 인증 없음');
  assert.deepEqual(f.keychain(), {});
  r = await tty(fixture({ env: { FAKE_KC: f.env.FAKE_KC } }), argv);
  assert.equal(r.status, 0, `철회 뒤 재시도: ${r.out}`);

  reset({ 'auth.test': [200, okAuth, scoped('search:read.public')] });
  f = fixture();
  r = await tty(f, argv);
  assert.equal(r.status, 2, r.out);
  assert.deepEqual(f.keychain(), {}, '실패하면 예약을 지움');
  reset();
  r = await tty(f, argv);
  assert.equal(r.status, 0, `실패 뒤 재시도: ${r.out}`);

  reset();
  f = fixture({ env: { FAKE_INF_MODE: 'slowpersonal' } });
  r = await tty(f, argv, [['file', f.pid], ['sleep', 0.2], ['send', '\x03']]);
  assert.equal(r.status, 130, r.out);
  assert.deepEqual(f.keychain(), {}, '중단하면 예약을 지움');
  r = await tty(fixture({ env: { FAKE_KC: f.env.FAKE_KC } }), argv);
  assert.equal(r.status, 0, `중단 뒤 재시도: ${r.out}`);
});

test('forget 뒤 새 setup이 예약을 잡아도 취소된 setup은 자기 등록만 되돌리고, 되돌리지 못하면 그대로 알린다', async () => {
  const TOKEN2 = 'xoxp-synthetic-test-token-0002', USER2 = 'U0SYNTH2';
  const wait = async file => { for (let i = 0; i < 200 && !existsSync(file); i++) await new Promise(res => setTimeout(res, 20)); };
  reset({ 'auth.test': req => [200, { ...okAuth, user_id: req.headers.authorization === `Bearer ${TOKEN2}` ? USER2 : USER }] });
  // A가 개인값을 읽는 동안 forget이 A의 예약을 지우고, 곧이어 B가 새 예약을 잡는다.
  const a = fixture({ env: { FAKE_INF_MODE: 'slowpersonal' } });
  const b = fixture({ secrets: { ...SECRETS, [`${SECRET.path}:${SECRET.key}:true`]: TOKEN2 }, env: { FAKE_INF_MODE: 'slowpersonal', FAKE_KC: a.env.FAKE_KC } });
  const runA = tty(a, ['setup', '--team', TEAM, '--user', USER]);
  await wait(a.pid);
  let r = await tty(fixture({ env: { FAKE_KC: a.env.FAKE_KC } }), ['forget']);
  assert.equal(r.status, 0, r.out);
  const runB = tty(b, ['setup', '--team', TEAM, '--user', USER2]);
  const [ra, rb] = await Promise.all([runA, runB]);
  assert.equal(ra.status, 2, ra.out);
  assert.match(ra.out, /forget이 실행되어 등록하지 않았습니다/);
  assert.equal(rb.status, 0, `B는 자기 예약으로 등록: ${rb.out}`);
  const kc = a.keychain();
  assert.deepEqual(Object.keys(kc), [`${SERVICE}|${ACCOUNT}`], '등록 한 건, 예약 없음');
  assert.equal(kc[`${SERVICE}|${ACCOUNT}`].value, TOKEN2, '취소된 A의 토큰은 남지 않음');

  // 등록을 쓴 직후 forget이 예약을 지우면 자기 등록만 되돌린다. 되돌리기가 실패하면 지웠다고 하지 않는다.
  for (const [extra, re, left] of [['', /forget이 실행되어 방금 넣은 등록을 지웠습니다/, false],
    [',deletefail', /방금 넣은 키체인 등록도 지우지 못했습니다\. slack-search forget을 다시 하세요/, true]]) {
    reset();
    const c = fixture({ env: { FAKE_KC_MODE: `pendinggone${extra}` } });
    r = await tty(c, ['setup', '--team', TEAM, '--user', USER]);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, re);
    assert.equal(Boolean(c.keychain()[`${SERVICE}|${ACCOUNT}`]), left, '남았으면 남았다고 알림');
    if (left) assert.doesNotMatch(r.out, /등록을 지웠습니다/);
    r = await tty(fixture({ env: { FAKE_KC: c.env.FAKE_KC } }), ['forget']);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(c.keychain(), {}, 'forget 한 번이면 미등록');
  }
  // 예약을 넣는 도중 Ctrl+C로 끝나도 자기 예약을 지워 바로 다시 setup할 수 있다.
  reset();
  const e = fixture({ env: { FAKE_KC_MODE: 'slowreserve' } });
  r = await tty(e, ['setup', '--team', TEAM, '--user', USER], [['file', e.pid], ['send', '\x03']]);
  assert.equal(r.status, 130, r.out);
  assert.deepEqual(e.keychain(), {}, '끊긴 예약도 지움');
  assert.deepEqual(tools(e, 'infisical'), []);
  r = await tty(fixture({ env: { FAKE_KC: e.env.FAKE_KC } }), ['setup', '--team', TEAM, '--user', USER]);
  assert.equal(r.status, 0, `바로 재시도: ${r.out}`);
  // 등록을 쓴 뒤 되돌리기 전에 Ctrl+C가 와도 되돌린 뒤에 끝낸다.
  reset();
  const d = fixture({ env: { FAKE_KC_MODE: 'pendinggone,slowadd' } });
  r = await tty(d, ['setup', '--team', TEAM, '--user', USER], [['file', d.pid], ['send', '\x03']]);
  assert.notEqual(r.status, 0, r.out);
  assert.deepEqual(d.keychain(), {}, '신호가 와도 forget 뒤에 등록이 남지 않음');
  // 등록 쓰기가 성공한 뒤 다시 읽기 전에 CLI만 중단돼도(예약은 그대로) 확인 못 한 등록을 되돌리고 끝내, 바로 다시 setup할 수 있다.
  reset();
  const g = fixture({ env: { FAKE_KC_MODE: 'slowadd' } });
  r = await tty(g, ['setup', '--team', TEAM, '--user', USER], [['file', g.pid], ['term']]);
  assert.equal(r.status, 130, r.out);
  assert.deepEqual(g.keychain(), {}, '확인 못 한 등록을 남기지 않음');
  r = await tty(fixture({ env: { FAKE_KC: g.env.FAKE_KC } }), ['setup', '--team', TEAM, '--user', USER]);
  assert.equal(r.status, 0, `바로 재시도: ${r.out}`);
});

test('다시 읽기 실패: 거부·시간 초과·값 다름·중단이면 이번 setup의 등록만 지워 미등록이 되고, 바로 다시 setup할 수 있다', async () => {
  const setupArgs = ['setup', '--team', TEAM, '--user', USER];
  const retry = async f => {
    const g = fixture({ env: { FAKE_KC: f.env.FAKE_KC } });
    const r = await tty(g, setupArgs);
    assert.equal(r.status, 0, `바로 재시도: ${r.out}`);
    assert.equal(tools(g, 'infisical').length > 0, true, '재시도는 setup이라 Infisical을 다시 읽는다');
    assert.deepEqual(Object.keys(f.keychain()), [`${SERVICE}|${ACCOUNT}`]);  // g.keychain()은 g 자신의 파일
    const s = fixture({ env: { FAKE_KC: f.env.FAKE_KC } });
    assert.equal((await tty(s, [])).status, 0);
    assert.deepEqual(tools(s, 'infisical'), [], '등록 뒤 검색은 Infisical을 읽지 않는다');
  };
  for (const [name, env, steps, status] of [
    ['확인 창 거부', { FAKE_KC_MODE: 'deny' }, [], 2],
    ['시간 초과', { FAKE_KC_MODE: 'hang', FAKE_TIMEOUTS: JSON.stringify({ setup: 90_000, cleanup: 30_000, read: 1000 }) }, [], 2],
    ['값 다름', { FAKE_KC_MODE: 'mismatch' }, [], 2],
    ['확인 창 대기 중 Ctrl+C', { FAKE_KC_MODE: 'hang' }, [['file', 'PID'], ['sleep', 0.2], ['send', '\x03']], 130],
    ['확인 창 대기 중 CLI에만 SIGTERM', { FAKE_KC_MODE: 'hang' }, [['file', 'PID'], ['sleep', 0.2], ['term']], 130],
  ]) {
    reset();
    const f = fixture({ env });
    const r = await tty(f, setupArgs, steps.map(s => (s[1] === 'PID' ? [s[0], f.pid] : s)));
    assert.equal(r.status, status, `${name}: ${r.out}`);
    if (status === 2) assert.match(r.out, /다시 읽은 값을 확인하지 못해\(확인 창 거부·시간 초과·값 다름\) 방금 넣은 등록을 지웠습니다/, name);
    assert.ok(!r.out.includes('xoxp-') && !r.out.includes('등록했습니다'), `${name}: 토큰·성공 안내 없음`);
    assert.deepEqual(f.keychain(), {}, `${name}: 등록·예약 모두 남지 않음`);
    await retry(f);
  }
  // 다시 읽기 직전 forget과 다른 setup이 끼어들면 그 등록은 지우지 않는다(주석 표식이 다름).
  reset();
  const o = fixture({ env: { FAKE_KC_MODE: 'readswap' } });
  let r = await tty(o, setupArgs);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /forget이 실행되어/);
  assert.deepEqual(Object.values(o.keychain()).map(x => [x.acct, x.comment]), [[ACCOUNT, `${TEAM}:U0SYNTH2:fedcba9876543210`]], '다른 setup의 등록 보존');
  assert.deepEqual(tools(o, 'security').filter(x => x.cmd === 'delete-generic-password').map(x => [x.acct, x.match?.endsWith(':U0SYNTH2:fedcba9876543210')]),
    [[ACCOUNT, false], [PENDING, false]], '자기 표식으로만 지움(확인 못 한 등록 먼저)');
  // 지우기까지 실패하면 토큰 없이 그대로 알리고, forget 한 번이면 미등록이다.
  reset();
  const d = fixture({ env: { FAKE_KC_MODE: 'deny,deletefail' } });
  r = await tty(d, setupArgs);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /setup을 끝내지 못했고 방금 넣은 키체인 등록도 지우지 못했습니다\. slack-search forget을 다시 하세요/);
  assert.ok(!r.out.includes('xoxp-'));
  assert.deepEqual(Object.keys(d.keychain()).sort(), [`${SERVICE}|${PENDING}`, `${SERVICE}|${ACCOUNT}`].sort(), '되돌리지 못하면 예약을 남김');
  const ds = fixture({ env: { FAKE_KC: d.env.FAKE_KC } });
  r = await tty(ds, []);
  assert.match(r.out, /다른 setup이 진행 중이거나 중단되었습니다/, '남은 미확인 등록을 검색이 쓰지 않음');
  assert.ok(!ds.log().some(x => x.secret));
  r = await tty(fixture({ env: { FAKE_KC: d.env.FAKE_KC } }), ['forget']);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(d.keychain(), {});
});

test('미확인 등록: setup 확인 전·검색 중 등록이 바뀌면 검색이 토큰을 읽거나 쓰지 않는다', async () => {
  // setup이 다시 읽기(확인 창)를 기다리는 동안 등록은 있지만 예약이 남아 있다.
  reset();
  const a = fixture({ env: { FAKE_KC_MODE: 'hang' } });
  const running = tty(a, ['setup', '--team', TEAM, '--user', USER], [['file', a.pid], ['sleep', 3], ['send', '\x03']]);
  for (let i = 0; i < 300 && !existsSync(a.pid); i++) await new Promise(res => setTimeout(res, 20));
  assert.ok(Object.keys(a.keychain()).includes(`${SERVICE}|${ACCOUNT}`), '확인 전 등록이 있는 상태');
  const authBefore = seen.length;
  const s = fixture({ env: { FAKE_KC: a.env.FAKE_KC } });
  let r = await tty(s, []);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /다른 setup이 진행 중이거나 중단되었습니다/);
  assert.ok(!s.log().some(x => x.secret || x.tool === 'osascript'), '토큰을 읽지 않고 대화상자도 없음');
  assert.equal(seen.length, authBefore, 'Slack 호출 없음');
  r = await running;
  assert.equal(r.status, 130, r.out);
  assert.deepEqual(a.keychain(), {}, '확인 못 한 setup은 되돌림');
  // 토큰을 읽는 사이 forget 뒤 다른 setup의 등록으로 바뀌면 읽은 값을 쓰지 않는다.
  reset();
  const f = fixture({ registered: true, env: { FAKE_KC_MODE: 'readswap' } });
  r = await tty(f, []);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /등록이 바뀌어 검색하지 않았습니다/);
  assert.ok(!f.log().some(x => x.tool === 'osascript'));
  assert.deepEqual(seen, []);
  assert.ok(!r.out.includes('xoxp-'));
  // 등록과 예약을 보는 사이 forget이 등록을 지우면 지워진 등록으로 보지 않는다.
  reset();
  const fb = fixture({ registered: true, env: { FAKE_KC_MODE: 'forgetbetween' } });
  r = await tty(fb, []);
  assert.equal(r.status, 2, r.out);
  assert.ok(!fb.log().some(x => x.secret || x.tool === 'osascript'), '토큰을 읽지 않음');
  assert.deepEqual(seen, []);
  // auth.test를 기다리는 사이 forget하면 검색어를 보내지 않는다.
  const t = fixture({ registered: true });
  reset({ 'auth.test': () => { writeFileSync(t.env.FAKE_KC, '{}'); return [200, okAuth]; } });
  r = await tty(t, []);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /등록이 바뀌어 검색하지 않았습니다/);
  assert.deepEqual(seen.map(x => x.url), [`${SLACK_API}auth.test`], '검색 요청 없음');
  // 검색어 대화상자가 열린 사이 forget하면 읽어 둔 토큰·검색어를 Slack에 보내지 않는다.
  reset();
  const q = fixture({ registered: true, env: { FAKE_OSA_MODE: 'forget' } });
  r = await tty(q, []);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /등록이 바뀌어 검색하지 않았습니다/);
  assert.deepEqual(seen, [], 'Slack 호출 없음');
  assert.ok(!q.log().some(x => x.kind === 'show'));
});

test('키체인 잠금: setup의 넣기 구간과 forget의 삭제가 끼어들지 않고, 잠금을 얻지 못하면 철회·등록을 성공으로 보고하지 않는다', async () => {
  const argv = ['setup', '--team', TEAM, '--user', USER];
  const lockOf = f => join(f.home, '.local/state/bootstrap/slack-search.lock');
  const short = { FAKE_TIMEOUTS: JSON.stringify({ setup: 90_000, cleanup: 30_000, read: 120_000, lock: 1 }) };
  const hold = async f => {
    mkdirSync(dirname(lockOf(f)), { recursive: true });
    const h = spawn('/usr/bin/lockf', ['-k', lockOf(f), '/bin/sleep', '8'], { stdio: 'ignore' });
    await new Promise(res => setTimeout(res, 300));
    return h;
  };
  // 다른 실행이 잠금을 쥐고 있으면 forget은 지우지 않고 실패로 알린다.
  reset();
  let f = fixture({ registered: true, env: short });
  let h = await hold(f);
  let r = await tty(f, ['forget']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /잠금을 얻지 못했습니다\. 지우지 않았습니다/);
  assert.deepEqual(Object.keys(f.keychain()), [`${SERVICE}|${ACCOUNT}`], '등록 그대로');
  h.kill();
  // setup도 넣지 않고, 자기 예약을 지워 미등록으로 끝나며 잠금이 풀리면 바로 다시 할 수 있다.
  f = fixture({ env: short });
  h = await hold(f);
  r = await tty(f, argv);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /잠금을 얻지 못했습니다\. 등록하지 않았습니다/);
  assert.deepEqual(f.keychain(), {});
  h.kill();
  await new Promise(res => setTimeout(res, 200));
  assert.equal((await tty(fixture({ env: { FAKE_KC: f.env.FAKE_KC } }), argv)).status, 0, '잠금이 풀린 뒤 재시도');

  // Slack 인증을 기다리는 사이 forget이 예약을 지우면 잠금 안의 넣기 직전 확인에서 멈추고 넣지 않는다.
  f = fixture();
  reset({ 'auth.test': () => { const kc = f.keychain(); delete kc[`${SERVICE}|${PENDING}`]; writeFileSync(f.env.FAKE_KC, JSON.stringify(kc)); return [200, okAuth]; } });
  r = await tty(f, argv);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /forget이 실행되어 등록하지 않았습니다/);
  assert.ok(!f.log().some(x => x.cmd === 'add-generic-password' && x.acct === ACCOUNT), '등록을 넣지 않음');
  assert.deepEqual(f.keychain(), {});
  // 넣기 직전 확인에서 setup이 멈춘 사이 forget을 하면, forget은 넣기·직후 확인이 끝난 뒤에 지운다(끼어들지 않음).
  reset();
  f = fixture({ env: { FAKE_KC_MODE: 'slowcheck' } });
  const running = tty(f, argv);
  for (let i = 0; i < 300 && !existsSync(f.pid); i++) await new Promise(res => setTimeout(res, 20));
  r = await tty(fixture({ env: { HOME: f.home, FAKE_KC: f.env.FAKE_KC, FAKE_LOG: f.env.FAKE_LOG } }), ['forget']);  // 같은 사용자(같은 HOME의 잠금)
  assert.equal(r.status, 0, r.out);
  await running;
  const log = f.log();
  const added = log.findIndex(x => x.cmd === 'add-generic-password' && x.acct === ACCOUNT);
  const forgot = log.findIndex(x => x.cmd === 'delete-generic-password' && x.match === undefined);
  assert.ok(added > 0 && forgot > added, `forget 삭제는 넣기가 끝난 뒤: ${added} ${forgot}`);
  assert.deepEqual(f.keychain(), {}, 'forget 뒤 미등록');

  // 넣는 사이 신호가 오면 확인 창(다시 읽기)을 띄우지 않고 바로 되돌린다.
  reset();
  f = fixture({ env: { FAKE_KC_MODE: 'slowcheck' } });
  r = await tty(f, argv, [['file', f.pid], ['term']]);
  assert.equal(r.status, 130, r.out);
  assert.ok(!f.log().some(x => x.secret), '다시 읽기 없음');
  assert.deepEqual(f.keychain(), {}, '넣은 등록과 예약을 되돌림');
  // 넣기 직전 확인에서 setup 본체가 강제 종료돼도 잠금 아래 자식이 넣기·직후 확인을 끝낸다. 예약이 남아 검색은 막히고, forget 한 번이면 미등록이다.
  reset();
  f = fixture({ env: { FAKE_KC_MODE: 'slowcheck' } });
  r = await tty(f, argv, [['file', f.pid], ['kill9']]);
  assert.notEqual(r.status, 0);
  for (let i = 0; i < 200 && !Object.keys(f.keychain()).includes(`${SERVICE}|${ACCOUNT}`); i++) await new Promise(res => setTimeout(res, 20));
  await new Promise(res => setTimeout(res, 300));
  assert.deepEqual(Object.keys(f.keychain()).sort(), [`${SERVICE}|${PENDING}`, `${SERVICE}|${ACCOUNT}`].sort(), '자식이 넣고, 예약은 남음');
  const s = fixture({ env: { FAKE_KC: f.env.FAKE_KC } });
  r = await tty(s, []);
  assert.match(r.out, /다른 setup이 진행 중이거나 중단되었습니다/);
  assert.ok(!s.log().some(x => x.secret), '확인 안 된 등록을 읽지 않음');
  assert.equal((await tty(fixture({ env: { FAKE_KC: f.env.FAKE_KC } }), ['forget'])).status, 0);
  assert.deepEqual(f.keychain(), {}, 'forget 한 번이면 미등록');
  assert.equal((await tty(fixture({ env: { FAKE_KC: f.env.FAKE_KC } }), argv)).status, 0, '강제 종료·forget 뒤 재시도');
});

test('HTTP·응답 오류는 이유 한 줄로, 본문·토큰·검색어 없이. 운영 주소는 고정', async () => {
  const creds = { token: TOKEN, team: TEAM, user: USER };
  const q = { query: '견적', types: channelTypes('public') };
  for (const [extra, re] of [
    [{ 'auth.test': [200, { ok: false, error: 'invalid_auth' }] }, /다시 승인/],
    [{ 'assistant.search.context': [429, { ok: false, error: 'ratelimited' }, { 'retry-after': '30' }] }, /30초 뒤/],
    [{ 'assistant.search.context': [200, { ok: false, error: 'missing_scope' }] }, /승인한 범위/],
    [{ 'assistant.search.context': [200, { ok: false, error: 'feature_not_enabled' }] }, /실시간 검색 API/],
    [{ 'assistant.search.context': [200, { ok: false, error: 'odd <b>"x"</b>' }] }, /^Slack assistant\.search\.context 실패\(oddbxb\)\.$/],
    [{ 'assistant.search.context': [502, '<html>bad gateway</html>'] }, /HTTP 502/],
    [{ 'assistant.search.context': [500, { ok: false }] }, /HTTP 500/],
    [{ 'assistant.search.context': [503, { ok: true, results: { messages: [] } }] }, /HTTP 503/],
    [{ 'assistant.search.context': [200, { ok: true, results: {} }] }, /메시지 목록이 없습니다/],
  ]) {
    reset(extra);
    await assert.rejects(search(fetchImpl, creds, q), err => re.test(err.message) && !err.message.includes(TOKEN) && !err.message.includes('견적'));
  }
  await assert.rejects(search(() => Promise.reject(new TypeError('net')), creds, q), /연결하지 못했습니다/);
  reset();
  await assert.rejects(search(fetchImpl, { ...creds, token: 'xoxb-synthetic-bot-token' }, q), /사용자 토큰/);
  for (const bad of [{ query: ' ' }, { query: 'x'.repeat(501) }, { limit: 0 }, { limit: 21 }, { limit: 1.5 }]) {
    await assert.rejects(search(fetchImpl, creds, { ...q, ...bad }));
  }
  assert.deepEqual(seen, [], '입력 오류는 아무것도 보내지 않음');
  assert.throws(() => checkScopes(' search:read.public , search:read.private,search:read.im,search:read.mpim,identify'), /초과 identify/);
  assert.doesNotThrow(() => checkScopes(' search:read.public , search:read.private,search:read.im,search:read.mpim'));
  assert.throws(() => channelTypes('public,all'), /--in/);
  for (const empty of ['', ' ', ',', ' , ']) assert.throws(() => channelTypes(empty), /--in/, `빈 --in(${JSON.stringify(empty)})은 넓히지 않고 거절`);
  assert.equal(channelTypes(undefined).length, 4, '--in을 빼면 전체');
  assert.throws(() => channelTypes('__proto__'), /--in/);
  assert.equal(SLACK_API, 'https://slack.com/api/');
  const source = readFileSync(SCRIPT, 'utf8');
  assert.doesNotMatch(source, /process\.env\.(?!HOME\b)/, '환경 변수로 주소·도구를 바꾸지 않음');
  assert.doesNotMatch(source, /writeFile|appendFile|createWriteStream|\\x1b|\\u001b\[/, '파일 쓰기·터미널 제어 문자 없음');
  assert.deepEqual(render({ messages: [], warnings: [], more: false }), ['찾은 메시지가 없습니다.']);
  assert.ok(render({ messages: [{ content: 'a\x1b[2Jb', permalink: 'javascript:alert(1)' }], warnings: [], more: false }).every(p => !p.includes('\x1b') && !p.includes('javascript')));
});

test('setup 신호 종료: 분리된 Infisical 조회 그룹(손자 포함)을 남기지 않는다', async () => {
  for (const how of ['ctrl-c', 'close']) {
    reset();
    const f = fixture({ env: { FAKE_INF_MODE: 'hang' } });
    const steps = [['file', `${f.pid}.grand`], ['file', f.pid], ['sleep', 0.2], how === 'ctrl-c' ? ['send', '\x03'] : ['close']];
    const r = await tty(f, ['setup', '--team', TEAM, '--user', USER], steps);
    if (how === 'ctrl-c') assert.equal(r.status, 130, r.out);
    assert.ok(await gone(f.pid), `${how}: Infisical 조회 종료`);
    assert.ok(await gone(`${f.pid}.grand`), `${how}: 그 손자도 종료`);
    assert.deepEqual(f.keychain(), {}, '아무것도 넣지 않음');
    assert.deepEqual(seen, [], JSON.stringify(seen.map(x => [x.method, x.url])));
  }
});

test('setup 신호 미룸: 개인값 조회 중 Ctrl+C·터미널 닫기에도 CLI 백업을 공유값으로 덮은 뒤 끝낸다', async () => {
  for (const how of ['ctrl-c', 'close']) {
    reset();
    const f = fixture({ env: { FAKE_INF_MODE: 'slowpersonal' } });
    const steps = [['file', f.pid], ['sleep', 0.2], how === 'ctrl-c' ? ['send', '\x03'] : ['close']];
    const r = await tty(f, ['setup', '--team', TEAM, '--user', USER], steps);
    if (how === 'ctrl-c') assert.equal(r.status, 130, r.out);
    assert.deepEqual(tools(f, 'infisical').filter(x => x.args[0] === 'secrets').map(x => x.args.find(y => y.startsWith('--secret-overriding=')).split('=')[1]),
      ['false', 'false', 'true', 'false'], `${how}: 개인값 뒤 공유값 조회까지 함`);
    assert.ok(!readFileSync(f.env.FAKE_INF_BACKUP, 'utf8').includes(TOKEN), `${how}: CLI 백업에 개인값이 남지 않음`);
    assert.deepEqual(f.keychain(), {}, `${how}: 키체인에 넣지 않음`);
    assert.deepEqual(seen, [], `${how}: Slack 호출 없음`);
  }
  // 덮기에 실패하면 미룬 신호보다 먼저 그 사실을 알린다.
  reset();
  let f = fixture({ env: { FAKE_INF_MODE: 'slowpersonal,scrubfail' } });
  let r = await tty(f, ['setup', '--team', TEAM, '--user', USER], [['file', f.pid], ['sleep', 0.2], ['send', '\x03']]);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /백업을 공유값으로 덮지 못했습니다.*키체인에 넣지 않았습니다/s);
  assert.deepEqual(f.keychain(), {});
  // 개인값 조회가 setup 기한을 다 써도 덮기는 따로 기한을 받는다.
  f = fixture({ env: { FAKE_INF_MODE: 'stuckpersonal', FAKE_TIMEOUTS: JSON.stringify({ setup: 2000, cleanup: 10_000 }) } });
  r = await tty(f, ['setup', '--team', TEAM, '--user', USER]);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /개인값을 읽지 못했습니다\(시간 초과\)/);
  assert.ok(await gone(f.pid), '멈춘 조회는 끝남');
  assert.ok(!readFileSync(f.env.FAKE_INF_BACKUP, 'utf8').includes(TOKEN), '기한 초과 뒤에도 CLI 백업을 덮음');
  assert.deepEqual(f.keychain(), {});
  assert.deepEqual(seen, []);
});

test('대화상자 실행 실패는 취소·표시 성공이 아니라 오류(종료 1)이고, 오류에 검색어·결과를 싣지 않는다', async () => {
  const cases = [
    ['입력창 실패', { FAKE_OSA_MODE: 'fail' }, /검색어 대화상자를 띄우지 못했습니다\(종료 1\)/, false],
    ['입력창 강제 종료', { FAKE_OSA_MODE: 'crash' }, /검색어 대화상자를 띄우지 못했습니다\(신호로 종료\)/, false],
    ['입력창 응답 형식', { FAKE_OSA_MODE: 'weird' }, /검색어 대화상자 응답을 알 수 없습니다/, false],
    ['osascript 없음', { FAKE_OSASCRIPT_PATH: join(root, 'no-such-osascript') }, /검색어 대화상자를 띄우지 못했습니다\(실행 실패\)/, false],
    ['결과창 실패', { FAKE_OSA_MODE: 'showfail' }, /결과 대화상자를 띄우지 못했습니다\(종료 1\)/, true],
    ['결과창 강제 종료', { FAKE_OSA_MODE: 'showcrash' }, /결과 대화상자를 띄우지 못했습니다\(신호로 종료\)/, true],
  ];
  for (const [name, env, re, searched] of cases) {
    reset();
    const f = fixture({ registered: true, env });
    const r = await tty(f, []);
    assert.equal(r.status, 1, `${name}: ${r.out}`);
    assert.match(r.out, re, name);
    assert.doesNotMatch(r.out, /끝났습니다|검색하지 않았습니다/, `${name}: 성공·취소로 보이지 않음`);
    cleanTerminal(r.out);
    assert.ok(!r.out.includes('비밀'), `${name}: osascript 오류 원문 없음`);
    assert.deepEqual(seen.map(s => s.method), searched ? ['auth.test', 'assistant.search.context'] : [], name);
    assert.deepEqual(tools(f, 'infisical'), [], `${name}: Infisical 0회`);
  }
  reset();
  const f = fixture({ registered: true, env: { FAKE_OSA_MODE: 'showclose' } });
  const r = await tty(f, []);
  assert.equal(r.status, 0, '결과창을 사용자가 닫은 것은 정상');
  assert.match(r.out, /끝났습니다/);
});
