import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./ws.mjs', import.meta.url));
const json = (res, value) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
const localDay = (offset = 0) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function withServer(t, handler) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { body = raw; }
      const entry = { headers: req.headers, body };
      requests.push(entry);
      handler(entry, res, req);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { url, requests };
}

function makeHome(t, { cloudflared = 'ok' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ws-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  const cf = join(bin, 'cloudflared');
  const scripts = {
    ok: '#!/bin/sh\nif [ "$1" = "access" ] && [ "$2" = "token" ]; then printf test-token; exit 0; fi\nexit 1\n',
    login: '#!/bin/sh\nexit 1\n',
    timeout: '#!/bin/sh\nexec sleep 5\n',
  };
  writeFileSync(cf, scripts[cloudflared]);
  chmodSync(cf, 0o755);
  mkdirSync(join(home, '.config/ws'), { recursive: true });
  return home;
}
const setUrl = (home, url) => writeFileSync(join(home, '.config/ws/url'), `${url}\n`);

function runWs(args, { home, env = {}, input, tty = false } = {}) {
  const nodeArgs = [];
  if (tty) {
    const preload = join(home, 'tty-preload.cjs');
    writeFileSync(preload, "Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });\n");
    nodeArgs.push('-r', preload);
  }
  nodeArgs.push(script, ...args);
  const child = spawn(process.execPath, nodeArgs, {
    env: { ...process.env, HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH ?? ''}`, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 15_000,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdin.end(input ?? '');
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

test('tasks: --due today/week 변환, 필터 요청 본문, 결과 web_url과 파이프 compact JSON', async (t) => {
  const { url, requests } = await withServer(t, (req, res) => {
    json(res, { ok: true, data: { status: req.body.status ?? 'open', count: 1, tasks: [{ id: 11, project_id: 7, title: '할 일' }] } });
  });
  const home = makeHome(t);
  setUrl(home, url);

  const today = await runWs(['tasks', '--due', 'today', '--project', '7', '--assignee', '철수', '--status', 'doing', '--limit', '5'], { home });
  assert.equal(today.code, 0, today.stderr);
  assert.deepEqual(requests[0].body, {
    op: 'tasks', status: 'doing', due_by: localDay(), project_id: '7', assignee: '철수', limit: '5',
  });
  assert.equal(requests[0].headers['cf-access-token'], 'test-token');
  assert.equal(requests[0].headers['x-workspace-cli'], '1');
  const expected = {
    status: 'doing', count: 1, tasks: [{ id: 11, project_id: 7, title: '할 일', web_url: `${url}/?m=tasks&id=11` }],
  };
  assert.equal(today.stdout, `${JSON.stringify(expected)}\n`);

  const week = await runWs(['tasks', '--due', 'week'], { home });
  assert.equal(week.code, 0, week.stderr);
  assert.deepEqual(requests[1].body, { op: 'tasks', due_by: localDay(7) });

  const plain = await runWs(['tasks'], { home });
  assert.equal(plain.code, 0, plain.stderr);
  assert.deepEqual(requests[2].body, { op: 'tasks' });
});

test('edit-task: --status 요청, 끝이 잘린 내용 거절과 본문 중간 …(잘림) 인용 허용', async (t) => {
  const { url, requests } = await withServer(t, (req, res) => {
    json(res, { ok: true, data: {
      id: 8, title: '할 일', due_date: null, labels: [],
      ...(req.body.status !== undefined ? { status: req.body.status } : {}),
      ...(req.body.replace_body !== undefined ? { body: { before: 10, after: req.body.replace_body.length } } : {}),
    } });
  });
  const home = makeHome(t);
  setUrl(home, url);

  const done = await runWs(['edit-task', '8', '--status', 'done'], { home });
  assert.equal(done.code, 0, done.stderr);
  assert.deepEqual(requests[0].body, { op: 'task_edit', task_id: '8', status: 'done' });
  const data = JSON.parse(done.stdout);
  assert.equal(data.status, 'done');
  assert.equal(data.web_url, `${url}/?m=tasks&id=8`);

  const quotedBody = '설명에 …(잘림) 표식을 인용한 본문';
  const quoted = await runWs(['edit-task', '8', '--body', quotedBody], { home });
  assert.equal(quoted.code, 0, quoted.stderr);
  assert.deepEqual(requests.at(-1).body, { op: 'task_edit', task_id: '8', replace_body: quotedBody });

  const count = requests.length;
  const cut = await runWs(['edit-task', '8', '--body', '앞은 저장됨…(잘림)'], { home });
  assert.equal(cut.code, 1);
  assert.match(cut.stderr, /잘림/);
  const cutStdin = await runWs(['edit-task', '8', '--body', '-'], { home, input: '본문…(잘림)\n' });
  assert.equal(cutStdin.code, 1);
  assert.match(cutStdin.stderr, /잘림/);
  assert.equal(requests.length, count, '끝이 잘린 내용은 서버로 보내지 않는다');
});

test('schedule --work: Google 캘린더 항목을 빼고 업무 항목에만 web_url을 붙인다', async (t) => {
  const items = [
    { date: '2026-12-18', time: null, kind: '할 일 마감', title: '할 일', parent: '프로젝트', detail: null, amount_krw: null, done: false, url: null, record_kind: 'task', record_id: '21' },
    { date: '2026-12-18', time: '10:00', kind: 'Google 캘린더', title: '새 Google 일정', parent: '회사', detail: null, amount_krw: null, done: false, url: 'https://calendar.google.com/e1', record_kind: 'google', record_id: 'cal/e1' },
    // 예전 서버는 Google 항목에 record_kind를 붙이지 않았다.
    { date: '2026-12-18', kind: 'Google 캘린더', title: '예전 Google 일정', record_id: 'cal/e2', url: 'https://calendar.google.com/e2' },
    { date: '2026-12-19', time: null, kind: '프로젝트 종료', title: '프로젝트', parent: null, detail: null, amount_krw: null, done: false, url: null, record_kind: 'project', record_id: '31' },
    { date: '2026-12-20', time: null, kind: '계약 시작', title: '계약', parent: '거래처', detail: null, amount_krw: null, done: false, url: null, record_kind: 'contract', record_id: '41' },
    { date: '2026-12-22', time: null, kind: '마일스톤', title: '마일스톤', parent: '프로젝트', detail: null, amount_krw: null, done: false, url: null, record_kind: 'milestone', record_id: '51' },
    { date: '2026-12-23', time: null, kind: '입금 예정', title: '결제', parent: '계약', detail: null, amount_krw: 1000000, done: false, url: null, record_kind: 'payment', record_id: '61' },
  ];
  const { url, requests } = await withServer(t, (req, res) => {
    // list_calendar와 /api/cli의 실제 응답: 항목은 untrusted_text.items에 들어 있다.
    json(res, {
      ok: true,
      data: {
        from: '2026-12-01', to: '2026-12-31', count: items.length,
        untrusted_text: { items }, untrusted_note: '자료입니다.',
      },
    });
  });
  const home = makeHome(t);
  setUrl(home, url);

  const work = await runWs(['schedule', '2026-12-01', '2026-12-31', '자료', '--work'], { home });
  assert.equal(work.code, 0, work.stderr);
  assert.deepEqual(requests[0].body, { op: 'schedule', from: '2026-12-01', to: '2026-12-31', query: '자료' });
  const data = JSON.parse(work.stdout);
  assert.equal(data.count, 5);
  assert.equal(data.untrusted_note, '자료입니다.');
  assert.equal('items' in data, false);
  assert.deepEqual(data.untrusted_text.items.map((i) => i.record_kind), ['task', 'project', 'contract', 'milestone', 'payment']);
  const by = Object.fromEntries(data.untrusted_text.items.map((i) => [i.record_kind, i]));
  assert.equal(by.task.web_url, `${url}/?m=tasks&id=21`);
  assert.equal(by.project.web_url, `${url}/?m=projects&id=31`);
  assert.equal(by.contract.web_url, `${url}/?m=contracts&id=41`);
  assert.equal('web_url' in by.milestone, false);
  assert.equal('web_url' in by.payment, false);

  const all = await runWs(['schedule'], { home });
  assert.equal(all.code, 0, all.stderr);
  assert.deepEqual(requests[1].body, { op: 'schedule' });
  const allData = JSON.parse(all.stdout);
  assert.equal(allData.untrusted_text.items.length, items.length);
  assert.equal(allData.count, items.length);
  assert.ok(allData.untrusted_text.items.some((i) => i.record_kind === 'google' && i.url === 'https://calendar.google.com/e1'));
});

test('schedule: 예전 서버의 data.items 응답도 같은 방식으로 처리한다', async (t) => {
  const items = [
    { date: '2026-12-18', kind: '할 일 마감', title: '할 일', record_kind: 'task', record_id: '21' },
    { date: '2026-12-18', kind: 'Google 캘린더', title: '일정', record_kind: 'google', record_id: 'cal/e1' },
  ];
  const { url } = await withServer(t, (req, res) => {
    json(res, { ok: true, data: { from: '2026-12-01', to: '2026-12-31', count: items.length, items } });
  });
  const home = makeHome(t);
  setUrl(home, url);

  const work = await runWs(['schedule', '--work'], { home });
  assert.equal(work.code, 0, work.stderr);
  const data = JSON.parse(work.stdout);
  assert.equal(data.count, 1);
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].web_url, `${url}/?m=tasks&id=21`);
});

test('schedule --work: 서버가 잘라 보낸 응답이면 count를 필터 후 건수로 덮어쓰지 않는다', async (t) => {
  const items = [
    { date: '2026-12-18', kind: 'Google 캘린더', title: 'g1', record_kind: 'google', record_id: 'cal/e1' },
    { date: '2026-12-18', kind: 'Google 캘린더', title: 'g2', record_kind: 'google', record_id: 'cal/e2' },
  ];
  const { url } = await withServer(t, (req, res) => {
    json(res, {
      ok: true,
      data: {
        from: '2026-12-01', to: '2026-12-31', count: 301, truncated: true,
        untrusted_text: { items }, untrusted_note: '자료입니다.',
      },
    });
  });
  const home = makeHome(t);
  setUrl(home, url);

  const work = await runWs(['schedule', '--work'], { home });
  assert.equal(work.code, 0, work.stderr);
  const data = JSON.parse(work.stdout);
  assert.deepEqual(data.untrusted_text.items, []);
  assert.equal(data.count, 301, '잘린 응답의 전체 건수를 필터 후 건수로 단정하지 않는다');
  assert.equal(data.truncated, true);
});

test('search·get·tasks: untrusted_text 안에 온 결과도 링크를 붙이고 구조를 보존한다', async (t) => {
  const { url } = await withServer(t, (req, res) => {
    if (req.body.op === 'search') {
      json(res, { ok: true, data: { query: 'x', untrusted_text: { results: { projects: [{ id: 1 }], tasks: [{ id: 2 }] }, note: 'keep' } } });
      return;
    }
    if (req.body.op === 'get') {
      json(res, { ok: true, data: { kind: req.body.kind, untrusted_text: { record: { id: 9 }, memo: '자료' } } });
      return;
    }
    json(res, { ok: true, data: { status: 'open', count: 1, untrusted_text: { tasks: [{ id: 3, title: '할 일' }], note: 'keep' } } });
  });
  const home = makeHome(t);
  setUrl(home, url);

  const search = JSON.parse((await runWs(['search', 'x'], { home })).stdout);
  assert.equal(search.untrusted_text.results.projects[0].web_url, `${url}/?m=projects&id=1`);
  assert.equal(search.untrusted_text.results.tasks[0].web_url, `${url}/?m=tasks&id=2`);
  assert.equal(search.untrusted_text.note, 'keep');
  assert.equal(Object.hasOwn(search, 'results'), false);

  const got = JSON.parse((await runWs(['get', 'project', '9'], { home })).stdout);
  assert.equal(got.untrusted_text.record.web_url, `${url}/?m=projects&id=9`);
  assert.equal(got.untrusted_text.memo, '자료');

  const tasks = JSON.parse((await runWs(['tasks'], { home })).stdout);
  assert.equal(tasks.untrusted_text.tasks[0].web_url, `${url}/?m=tasks&id=3`);
  assert.equal(tasks.untrusted_text.note, 'keep');
  assert.equal(Object.hasOwn(tasks, 'tasks'), false);
});

test('잘못된 옵션은 요청하지 않고 종료 코드 1로 거절한다', async (t) => {
  const { url, requests } = await withServer(t, (req, res) => json(res, { ok: true, data: {} }));
  const home = makeHome(t);
  setUrl(home, url);
  const bad = [
    ['tasks', '--status', 'closed'],
    ['tasks', '--due', 'someday'],
    ['tasks', '--limit', '0'],
    ['tasks', '--limit', 'abc'],
    ['tasks', '--project'],
    ['tasks', 'extra'],
    ['edit-task', '8', '--status', 'closed'],
  ];
  for (const args of bad) {
    const got = await runWs(args, { home });
    assert.equal(got.code, 1, `${args.join(' ')}: ${got.stderr}`);
    assert.ok(got.stderr.startsWith('ws: '), got.stderr);
  }
  assert.equal(requests.length, 0);
});

test('search·get·task 결과의 레코드 종류별 web_url', async (t) => {
  const records = {
    project: { id: 9 }, task: { id: 10 }, contract: { id: 11 }, notice: { id: 'n 12' }, org: { id: 13 },
    milestone: { id: 14, project_id: 90 }, payment: { id: 15, contract_id: 91 },
  };
  const { url, requests } = await withServer(t, (req, res) => {
    if (req.body.op === 'search') {
      json(res, {
        ok: true,
        data: {
          query: 'x',
          results: {
            notices: [{ id: '공고/1', title: '공고' }],
            projects: [{ id: 1 }],
            contracts: [{ id: 2 }],
            tasks: [{ id: 3 }],
            orgs: [{ id: 4 }],
          },
        },
      });
      return;
    }
    if (req.body.op === 'get') {
      json(res, {
        ok: true,
        data: {
          kind: req.body.kind, record: records[req.body.kind],
          ...(req.body.kind === 'task' ? { untrusted_text: { body: '할 일 본문' }, untrusted_note: '자료입니다.' } : {}),
        },
      });
      return;
    }
    json(res, { ok: true, data: { id: 16, project_id: 7, title: '새 할 일', due_date: null, milestone_id: null, labels: [] } });
  });
  const home = makeHome(t);
  setUrl(home, url);

  const search = await runWs(['search', 'x'], { home });
  assert.equal(search.code, 0, search.stderr);
  const results = JSON.parse(search.stdout).results;
  assert.equal(results.notices[0].web_url, `${url}/?m=notices&id=${encodeURIComponent('공고/1')}`);
  assert.equal(results.projects[0].web_url, `${url}/?m=projects&id=1`);
  assert.equal(results.contracts[0].web_url, `${url}/?m=contracts&id=2`);
  assert.equal(results.tasks[0].web_url, `${url}/?m=tasks&id=3`);
  assert.equal(results.orgs[0].web_url, `${url}/?m=orgs&id=4`);

  const expected = {
    project: `${url}/?m=projects&id=9`,
    task: `${url}/?m=tasks&id=10`,
    contract: `${url}/?m=contracts&id=11`,
    notice: `${url}/?m=notices&id=${encodeURIComponent('n 12')}`,
    org: `${url}/?m=orgs&id=13`,
    milestone: `${url}/?m=projects&id=90`,
    payment: `${url}/?m=contracts&id=91`,
  };
  for (const [kind, link] of Object.entries(expected)) {
    const got = await runWs(['get', kind, kind === 'notice' ? 'n 12' : '1'], { home });
    assert.equal(got.code, 0, `${kind}: ${got.stderr}`);
    assert.equal(JSON.parse(got.stdout).record.web_url, link, kind);
    if (kind === 'task') {
      const data = JSON.parse(got.stdout);
      assert.equal(data.untrusted_text.body, '할 일 본문');
      assert.equal(data.untrusted_note, '자료입니다.');
    }
  }

  const task = await runWs(['task', '7', '새 할 일'], { home });
  assert.equal(task.code, 0, task.stderr);
  assert.deepEqual(requests.at(-1).body, { op: 'task', project_id: '7', title: '새 할 일' });
  assert.equal(JSON.parse(task.stdout).web_url, `${url}/?m=tasks&id=16`);
});

test('출력 형식: 파이프는 들여쓰기 없는 JSON, TTY는 들여쓰기 JSON', async (t) => {
  const { url } = await withServer(t, (req, res) => {
    json(res, { ok: true, data: { status: 'open', count: 1, tasks: [{ id: 1, title: 'x' }] } });
  });
  const home = makeHome(t);
  setUrl(home, url);
  const expected = { status: 'open', count: 1, tasks: [{ id: 1, title: 'x', web_url: `${url}/?m=tasks&id=1` }] };

  const piped = await runWs(['tasks'], { home });
  assert.equal(piped.code, 0, piped.stderr);
  assert.equal(piped.stdout, `${JSON.stringify(expected)}\n`);
  const tty = await runWs(['tasks'], { home, tty: true });
  assert.equal(tty.code, 0, tty.stderr);
  assert.equal(tty.stdout, `${JSON.stringify(expected, null, 2)}\n`);
});

test('cloudflared 시간 초과는 종료 코드 1, 로그인 필요는 종료 코드 2', async (t) => {
  const timedHome = makeHome(t, { cloudflared: 'timeout' });
  setUrl(timedHome, 'https://workspace.invalid');
  const started = Date.now();
  const timed = await runWs(['search', 'x'], { home: timedHome, env: { WS_CLOUDFLARED_TIMEOUT_MS: '150' } });
  assert.equal(timed.code, 1, timed.stderr);
  assert.match(timed.stderr, /시간.*초과/);
  assert.doesNotMatch(timed.stderr, /로그인이 필요합니다/);
  assert.ok(Date.now() - started < 3000);

  const loginHome = makeHome(t, { cloudflared: 'login' });
  setUrl(loginHome, 'https://workspace.invalid');
  const login = await runWs(['search', 'x'], { home: loginHome });
  assert.equal(login.code, 2, login.stderr);
  assert.match(login.stderr, /로그인이 필요합니다/);
});

test('쓰기 명령의 HTTP 응답 시간 초과는 저장 여부 안내, 읽기는 일반 시간 초과', async (t) => {
  const { url, requests } = await withServer(t, () => { /* 응답하지 않고 시간 초과를 기다린다 */ });
  const home = makeHome(t);
  setUrl(home, url);

  const writes = [
    ['note', '1', '메모'],
    ['milestone', '1', '마일스톤', '2026-12-20'],
    ['task', '1', '할 일'],
    ['edit-task', '9', '--status', 'done'],
    ['comment', '9', '댓글'],
  ];
  for (const args of writes) {
    const got = await runWs(args, { home, env: { WS_HTTP_TIMEOUT_MS: '120' } });
    assert.equal(got.code, 1, `${args[0]}: ${got.stderr}`);
    assert.match(got.stderr, /저장됐을 수 있으니 조회 후 재시도/, args[0]);
  }
  assert.deepEqual(requests.map((r) => r.body.op), ['note', 'milestone', 'task', 'task_edit', 'comment']);

  const read = await runWs(['search', 'x'], { home, env: { WS_HTTP_TIMEOUT_MS: '120' } });
  assert.equal(read.code, 1, read.stderr);
  assert.match(read.stderr, /시간이 초과/);
  assert.doesNotMatch(read.stderr, /저장됐을 수 있으니/);
  assert.equal(requests.at(-1).body.op, 'search');
});

test('ws help에 새 명령·옵션·링크 안내가 있다', async (t) => {
  const home = makeHome(t);
  const help = await runWs(['help'], { home });
  assert.equal(help.code, 0, help.stderr);
  for (const word of ['ws tasks', '--due', '--work', '--status', 'web_url', 'ws credits', '--usable', 'ws estimating', 'ws relations', 'ws profile']) assert.ok(help.stdout.includes(word), word);
});

for (const op of ['style', 'estimating', 'relations', 'profile']) {
  test(`${op}: 인자 없이 조회하고 응답을 그대로 출력하며 여분 인자는 요청 전에 거절`, async (t) => {
    const data = { text: '테스트\n내용' };
    const { url, requests } = await withServer(t, (_req, res) => json(res, { ok: true, data }));
    const home = makeHome(t);
    setUrl(home, url);

    const result = await runWs([op], { home });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(requests[0].body, { op });
    assert.equal(result.stdout, `${JSON.stringify(data)}\n`);

    const bad = await runWs([op, 'extra'], { home });
    assert.equal(bad.code, 1);
    assert.equal(bad.stderr, `ws: ws ${op}\n`);
    assert.equal(requests.length, 1);
  });

  test(`${op}: 원본 누락·접근 거부 시 서버 오류만 출력`, async (t) => {
    const home = makeHome(t);
    for (const [status, message] of [[404, '원본 없음'], [403, '접근 거부']]) {
      const { url } = await withServer(t, (_req, res) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, message }));
      });
      setUrl(home, url);
      const result = await runWs([op], { home });
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, `ws: ${message}\n`);
    }
  });
}

test('credits: 공급자·--usable 필터 요청, 서버 응답을 그대로 JSON으로, 잘못된 공급자는 요청 없이 거절', async (t) => {
  const data = {
    checkedAt: '2026-12-17T16:35:41Z',
    accounts: [{ secretName: 'GPT_ADMIN_KEY_K', provider: 'OpenAI', label: 'K', since: '2026-01-01', budgetUsd: 200, usedUsd: 188.6, remainingUsd: 11.4, status: '잔액 적음', error: null }],
    totalBudgetUsd: 200, totalUsedUsd: 188.6, totalRemainingUsd: 11.4,
  };
  const { url, requests } = await withServer(t, (req, res) => json(res, { ok: true, data }));
  const home = makeHome(t);
  setUrl(home, url);

  const all = await runWs(['credits'], { home });
  assert.equal(all.code, 0, all.stderr);
  assert.deepEqual(requests[0].body, { op: 'credits' });
  assert.equal(all.stdout, `${JSON.stringify(data)}\n`);

  const openai = await runWs(['credits', '--usable', '--provider', 'openai'], { home });
  assert.equal(openai.code, 0, openai.stderr);
  assert.deepEqual(requests[1].body, { op: 'credits', provider: 'openai', usable: true });

  for (const args of [['credits', '--provider', 'gemini'], ['credits', 'openai'], ['credits', '--provider']]) {
    const bad = await runWs(args, { home });
    assert.equal(bad.code, 1, args.join(' '));
    assert.match(bad.stderr, /ws credits/);
  }
  assert.equal(requests.length, 2, '잘못된 인자는 서버로 보내지 않는다');
});

test('credits: 로그인이 끝났으면 종료 코드 2', async (t) => {
  const { url } = await withServer(t, (_req, res) => { res.writeHead(401); res.end(); });
  const home = makeHome(t);
  setUrl(home, url);
  const r = await runWs(['credits'], { home });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /로그인/);
});

// ---- drive-upload ------------------------------------------------------------------------------------------------
// A fake workspace for the Drive upload: drive_plan / drive_upload on /api/cli and raw chunks on /api/cli/drive-chunk,
// with a tiny chunk size so a small file takes several chunks. `faults` injects one-off failures by chunk number.
async function withDriveServer(t, { existing = {}, faults = {}, free = 1e12, plan, start, late, warning } = {}) {
  const md5 = (b) => createHash('md5').update(b).digest('hex');
  const stored = new Map(Object.entries(existing)); // name -> Buffer already in the folder
  const uploads = new Map();
  const log = [];
  let chunkNo = 0;
  const status = (want) => {
    const have = stored.get(want.name);
    if (!have) return { status: 'missing' };
    return have.length === want.size && md5(have) === want.md5 ? { status: 'present', id: `id-${want.name}` } : { status: 'conflict', id: `id-${want.name}` };
  };
  const server = createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(parts);
      const u = new URL(req.url, 'http://x');
      const send = (code, value) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      if (u.pathname === '/api/cli/drive-chunk') {
        chunkNo += 1;
        log.push({ kind: 'chunk', offset: Number(u.searchParams.get('offset')), length: raw.length, headers: req.headers });
        const fault = typeof faults === 'function' ? faults(chunkNo) : faults[chunkNo];
        if (fault === 'drop') { req.socket.destroy(); return; }
        if (fault === 'busy') return send(503, { ok: false, message: '다른 조각을 처리 중입니다.', retry: true });
        const up = uploads.get(u.searchParams.get('u'));
        const offset = Number(u.searchParams.get('offset'));
        if (typeof fault === 'function') return fault({ up, raw, offset, send, res });
        if (offset !== up.got.length) return send(409, { ok: false, message: '조각 위치', offset: up.got.length });
        up.got = Buffer.concat([up.got, raw]);
        if (up.got.length < up.size) return send(200, { ok: true, data: { status: 'upload', upload: up.id, offset: up.got.length, size: up.size } });
        stored.set(up.name, up.got);
        return send(200, { ok: true, data: { status: 'done', id: `id-${up.name}`, name: up.name, size: up.size, md5: md5(up.got), verified: true, late, warning } });
      }
      const body = JSON.parse(raw.toString('utf8'));
      log.push({ kind: body.op, body, headers: req.headers });
      if (body.op === 'drive_plan') {
        const files = body.files.map((f) => ({ name: f.name, size: f.size, ...status(f) }));
        plan?.(files, body);
        const need = files.filter((f) => f.status === 'missing').reduce((n, f) => n + f.size, 0);
        return send(200, { ok: true, data: { account: body.account, path: body.path, folder: { id: 'folder0001', private: true }, quota: { limit: free, usage: 0, free }, need_bytes: need, fits: need <= free, files } });
      }
      if (body.op === 'drive_upload') {
        if (start?.(send)) return;
        const s = status(body);
        if (s.status === 'present') return send(200, { ok: true, data: { status: 'present', id: s.id, name: body.name, size: body.size, md5: body.md5, verified: true } });
        const id = md5(`${body.name}|${body.md5}`);
        if (!uploads.has(id)) uploads.set(id, { id, name: body.name, size: body.size, got: Buffer.alloc(0) });
        return send(200, { ok: true, data: { status: 'upload', upload: id, offset: uploads.get(id).got.length, size: body.size, chunk: 1024 } });
      }
      return send(422, { ok: false, message: 'op' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  return { url: `http://127.0.0.1:${server.address().port}`, log, stored };
}
const driveEnv = { WS_DRIVE_RETRY_MS: '10' };
function mediaDir(home, files) {
  const dir = join(home, 'media');
  mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  writeFileSync(join(dir, '.DS_Store'), 'x');
  return dir;
}
const pattern = (len, seed) => Buffer.from(Array.from({ length: len }, (_, i) => (i * 7 + seed) & 0xff));

test('drive-upload: 계정·경로 없이는 요청하지 않고, 폴더 안 파일을 조각으로 올린 뒤 서버 목록으로 검증한다', async (t) => {
  const { url, log, stored } = await withDriveServer(t, { existing: { 'B.jpg': pattern(500, 2) } });
  const home = makeHome(t);
  setUrl(home, url);
  const dir = mediaDir(home, { 'A.MOV': pattern(3000, 1), 'B.jpg': pattern(500, 2) });

  for (const args of [['drive-upload', '--to', '코드크랍/포토부스', dir], ['drive-upload', '--account', 'me@example.com', dir], ['drive-upload', '--account', 'me@example.com', '--to', 'x']]) {
    const r = await runWs(args, { home });
    assert.equal(r.code, 1, args.join(' '));
  }
  assert.equal(log.length, 0, 'no request without an account, a path and files');

  const r = await runWs(['drive-upload', '--account', 'me@example.com', '--to', '코드크랍/포토부스/2026-12-19/영상 및 사진', dir], { home, env: driveEnv });
  assert.equal(r.code, 0, r.stderr);
  const plan = log.find((l) => l.kind === 'drive_plan');
  assert.deepEqual(plan.body.files.map((f) => f.name), ['A.MOV', 'B.jpg'], 'hidden files are left out');
  assert.equal(plan.body.create, true);
  assert.equal(plan.body.account, 'me@example.com');
  const chunks = log.filter((l) => l.kind === 'chunk');
  assert.deepEqual(chunks.map((c) => [c.offset, c.length]), [[0, 1024], [1024, 1024], [2048, 952]]);
  assert.equal(chunks[0].headers['x-workspace-cli'], '1');
  assert.equal(chunks[0].headers['content-type'], 'application/octet-stream');
  assert.equal(chunks[0].headers['cf-access-token'], 'test-token');
  assert.equal(log.filter((l) => l.kind === 'drive_upload').length, 1, 'the present file is not started again');
  assert.equal(stored.get('A.MOV').equals(pattern(3000, 1)), true);
  const out = JSON.parse(r.stdout);
  assert.equal(out.verified, true);
  assert.deepEqual(out.files.map((f) => [f.name, f.status]), [['A.MOV', 'uploaded'], ['B.jpg', 'present']]);
  assert.equal(log.at(-1).kind, 'drive_plan', 'a final listing checks the result');
  assert.equal(log.at(-1).body.create, undefined);
});

test('drive-upload: 끊긴 조각·바쁨·위치 어긋남은 서버가 알려 준 위치에서 이어 보낸다', async (t) => {
  const { url, log, stored } = await withDriveServer(t, { faults: { 2: 'drop', 3: 'busy' }, late: true });
  const home = makeHome(t);
  setUrl(home, url);
  const data = pattern(4000, 5);
  const dir = mediaDir(home, { 'C.MOV': data });
  const r = await runWs(['drive-upload', '--account', 'me@example.com', '--to', 'a/b', join(dir, 'C.MOV')], { home, env: driveEnv });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(stored.get('C.MOV').equals(data), true);
  assert.ok(log.filter((l) => l.kind === 'drive_upload').length >= 3, 'each failure asks the server where the upload stands');
  assert.match(r.stderr, /이어 올립니다/);
  assert.match(r.stderr, /경고.*workspace에 기록하지 못했습니다/);
});

test('drive-upload: --dry-run은 폴더를 만들지 않고 올리지 않으며, 내용이 다른 같은 이름 파일은 올리기 전에 멈춘다', async (t) => {
  const { url, log } = await withDriveServer(t, { existing: { 'D.MOV': pattern(10, 9) } });
  const home = makeHome(t);
  setUrl(home, url);
  const dir = mediaDir(home, { 'D.MOV': pattern(2000, 1), 'E.MOV': pattern(100, 3) });
  const dry = await runWs(['drive-upload', '--dry-run', '--account', 'me@example.com', '--to', 'a', dir], { home });
  assert.equal(dry.code, 1, 'a conflict fails the dry run too');
  const out = JSON.parse(dry.stdout);
  assert.equal(out.dry_run, true);
  assert.deepEqual(out.files.map((f) => f.status), ['conflict', 'missing']);
  assert.equal(log[0].body.create, false);
  const real = await runWs(['drive-upload', '--account', 'me@example.com', '--to', 'a', dir], { home });
  assert.equal(real.code, 1);
  assert.match(real.stderr, /이름이 같고 내용이 다른 파일.*D\.MOV/);
  assert.equal(log.filter((l) => l.kind === 'drive_upload' || l.kind === 'chunk').length, 0);
});

test('drive-upload: 용량이 모자라면 아무것도 올리지 않는다', async (t) => {
  const { url, log } = await withDriveServer(t, { free: 100 });
  const home = makeHome(t);
  setUrl(home, url);
  const dir = mediaDir(home, { 'F.MOV': pattern(2000, 1) });
  const r = await runWs(['drive-upload', '--account', 'me@example.com', '--to', 'a', dir], { home });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /남은 용량/);
  assert.equal(log.filter((l) => l.kind !== 'drive_plan').length, 0);
});

const driveArgs = ['drive-upload', '--account', 'me@example.com', '--to', 'a/b'];
test('drive-upload: 폴더의 외부·끊어진 링크를 제외하고 직접 지정한 링크는 모두 거절한다', async (t) => {
  const { url, log, stored } = await withDriveServer(t);
  const home = makeHome(t);
  setUrl(home, url);
  const dir = mediaDir(home, { 'ok.jpg': 'ok' });
  writeFileSync(join(home, 'outside'), 'secret');
  symlinkSync('../outside', join(dir, 'outside'));
  symlinkSync('../absent', join(dir, 'broken'));
  symlinkSync(dir, join(home, 'link'));
  for (const file of [join(dir, 'outside'), join(dir, 'broken'), join(home, 'link') + '/', join(home, 'link') + '/.']) {
    const r = await runWs([...driveArgs, file], { home });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /심볼릭 링크/);
  }
  assert.equal(log.length, 0);
  const r = await runWs([...driveArgs, dir], { home });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([...stored.keys()], ['ok.jpg']);
  assert.deepEqual(log[0].body.files.map((f) => f.name), ['ok.jpg']);
});

test('drive-upload: 해시·전송 직전 원본을 가리키는 링크 또는 같은 크기·시각의 다른 파일로 바꿔도 읽지 않는다', async (t) => {
  const { url, log } = await withDriveServer(t);
  const home = makeHome(t);
  setUrl(home, url);
  const preload = join(home, 'swap.cjs');
  // Swap exactly between lstat and open, even when the link points to the same inode.
  writeFileSync(preload, `
    const fs = require('node:fs');
    const open = fs.promises.open;
    let count = 0;
    fs.promises.open = function(path, ...args) {
      if (path === process.env.FILE && ++count === Number(process.env.AT)) {
        fs.renameSync(path, path + '.old');
        if (process.env.LINK === 'yes') fs.symlinkSync(path + '.old', path);
        else {
          fs.writeFileSync(path, 'bad');
          fs.utimesSync(path, 1700000000, 1700000000);
        }
      }
      return open(path, ...args);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  for (const AT of ['1', '2']) for (const LINK of ['yes', 'no']) {
    const file = join(home, AT + LINK);
    writeFileSync(file, 'abc');
    utimesSync(file, 1700000000, 1700000000);
    log.length = 0;
    const r = await runWs([...driveArgs, file], { home, env: { NODE_OPTIONS: `--require="${preload}"`, FILE: file, AT, LINK } });
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /파일이 바뀌/);
    assert.equal(log.some((l) => l.kind === 'chunk'), false);
    assert.equal(log.length === 0, AT === '1');
  }
});

test('drive-upload: 앞뒤 공백·제어 문자·NFC 중복과 1000개 초과를 요청 전에 거절하고 경계값은 허용한다', async (t) => {
  const { url, log } = await withDriveServer(t);
  const home = makeHome(t);
  setUrl(home, url);
  const dir = mediaDir(home, { '가': 'one' });
  const decomposed = join(home, '가'.normalize('NFD'));
  writeFileSync(decomposed, 'two');
  for (const name of [' a', 'b ', 'c\nd', 'e\u007ff']) {
    const file = join(home, name);
    writeFileSync(file, 'test');
    const r = await runWs([...driveArgs, file], { home });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /공백이나 제어 문자/);
  }
  const duplicate = await runWs([...driveArgs, dir, decomposed], { home });
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.stderr, /같은 이름/);
  for (let i = 0; i < 1000; i++) writeFileSync(join(dir, String(i)), 'x');
  const tooMany = await runWs([...driveArgs, dir], { home });
  assert.equal(tooMany.code, 1);
  assert.match(tooMany.stderr, /1000개/);
  assert.equal(log.length, 0);
  rmSync(join(dir, '0'));
  const r = await runWs([...driveArgs, '--dry-run', dir], { home });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(log[0].body.files.length, 1000);
  assert.ok(log[0].body.files.some((f) => f.name === '가'));
});

test('drive-upload: 계획·최종 목록에서 누락·중복·다른 이름을 성공으로 보지 않는다', async (t) => {
  const home = makeHome(t);
  const dir = mediaDir(home, { a: 'a', b: 'b' });
  for (const initial of [true, false]) {
    for (const change of [(files) => files.pop(), (files) => { files[0] = files[1]; }, (files) => { files[0].name = 'c'; }]) {
      const { url, log } = await withDriveServer(t, { plan(files, body) {
        if (Boolean(body.create) === initial) change(files);
      } });
      setUrl(home, url);
      const r = await runWs([...driveArgs, dir], { home });
      assert.equal(r.code, 1, r.stderr);
      assert.match(r.stderr, /확인 목록/);
      assert.equal(r.stdout, '');
      assert.equal(log.some((l) => l.kind === 'chunk'), !initial);
    }
  }
});

test('drive-upload: 일부만 받은 조각·409·503·429·응답 본문 시간 초과 뒤에 수신 위치부터 이어 올리고 기록 실패를 경고한다', async (t) => {
  const home = makeHome(t);
  const data = pattern(2600, 17);
  const dir = mediaDir(home, { x: data });
  let starts = 0;
  const { url, log, stored } = await withDriveServer(t, {
    late: true, warning: '서버 색인 기록 지연',
    start(send) {
      if (++starts > 1) return false;
      send(503, { ok: false, retry: true });
      return true;
    },
    faults: {
      1: ({ up, raw, send }) => {
        up.got = raw.subarray(0, 512);
        send(200, { ok: true, data: { status: 'upload', offset: 512 } });
      },
      2: ({ up, raw, send }) => {
        up.got = Buffer.concat([up.got, raw.subarray(0, 256)]);
        send(409, { ok: false, offset: 768 });
      },
      3: 'busy',
      4: ({ send }) => send(429, { ok: false }),
      5: ({ send }) => send(400, { ok: false, retry: true }),
      6: ({ send }) => send(410, { ok: false }),
      7: ({ up, raw, res }) => {
        up.got = Buffer.concat([up.got, raw]);
        res.writeHead(200);
        res.write('{"ok":');
      },
    },
  });
  setUrl(home, url);
  const r = await runWs([...driveArgs, dir], { home, env: { ...driveEnv, WS_DRIVE_CHUNK_TIMEOUT_MS: '300' } });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(stored.get('x'), data);
  assert.deepEqual(log.filter((l) => l.kind === 'chunk').map((l) => l.offset), [0, 512, 768, 768, 768, 768, 768, 1792]);
  assert.match(r.stderr, /경고.*서버 색인 기록 지연/);
  assert.equal(JSON.parse(r.stdout).files[0].warning, '서버 색인 기록 지연');
  assert.equal(JSON.parse(r.stdout).files[0].late, true);
});

for (const mode of ['409', '524', '소켓 종료']) {
  test(`drive-upload: ${mode} 뒤 수신 위치가 계속 전진하면 9회 후에도 이어 올린다`, async (t) => {
    const home = makeHome(t);
    const data = pattern(9 * 1024 + 17, 3);
    const dir = mediaDir(home, { x: data });
    const { url, log, stored } = await withDriveServer(t, {
      faults: (n) => n <= 9 && (({ up, raw, send, res }) => {
        up.got = Buffer.concat([up.got, raw]);
        if (mode === '409') send(409, { ok: false, offset: up.got.length });
        else if (mode === '524') res.writeHead(524).end('<html>Timeout</html>');
        else res.destroy();
      }),
    });
    setUrl(home, url);
    const r = await runWs([...driveArgs, dir], { home, env: driveEnv });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(stored.get('x'), data);
    assert.equal(log.filter((l) => l.kind === 'drive_upload').length, mode === '409' ? 1 : 10);
  });
}

test('drive-upload: 308 무진행·후퇴와 409·429·503·524·소켓 종료 반복은 재시도 8회 후 멈춘다', async (t) => {
  const home = makeHome(t);
  const dir = mediaDir(home, { x: pattern(3000, 1) });
  const stalled = ({ send }) => send(200, { ok: true, data: { status: 'upload', offset: 0 } });
  const rewind = ({ up, send }) => { up.got = Buffer.alloc(0); stalled({ send }); };
  for (const faults of [
    () => stalled,
    (n) => n % 2 === 0 ? rewind : undefined,
    () => ({ send }) => send(409, { ok: false, offset: 0 }),
    () => ({ send }) => send(429, { ok: false }),
    () => 'busy',
    () => ({ res }) => res.writeHead(524).end('<html>Timeout</html>'),
    () => 'drop',
  ]) {
    const { url, log } = await withDriveServer(t, { faults });
    setUrl(home, url);
    const r = await runWs([...driveArgs, dir], { home, env: { WS_DRIVE_RETRY_MS: '1' } });
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /같은 명령을 다시 실행/);
    assert.equal((r.stderr.match(/잠시 뒤/g) ?? []).length, 8);
    const count = log.filter((l) => l.kind === 'chunk').length;
    assert.ok(count === 9 || count === 18, String(count));
  }
});

test('drive-upload: 영구 조각 오류는 재시도하지 않는다', async (t) => {
  const home = makeHome(t);
  const dir = mediaDir(home, { x: 'test' });
  for (const code of [400, 401, 403, 404, 411, 413, 422, 503, 524]) {
    const { url, log } = await withDriveServer(t, { faults: { 1: ({ send }) => send(code, { ok: false, retry: false }) } });
    setUrl(home, url);
    const r = await runWs([...driveArgs, dir], { home, env: driveEnv });
    assert.equal(r.code, code === 401 ? 2 : 1, r.stderr);
    assert.deepEqual(log.map((l) => l.kind), ['drive_plan', 'drive_upload', 'chunk']);
  }
});
