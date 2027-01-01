import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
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

function originalFile(home, kind, record, body) {
  const file = join(home, kind + '.json');
  writeFileSync(file, JSON.stringify({ kind, record, untrusted_text: { body } }));
  return file;
}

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

test('알림: task·edit-task의 --remind-at과 reminders 요청, 빈 값은 해제', async (t) => {
  const reminder = { remind_at: '2026-12-23T00:00:00.000Z', remind_at_kst: '2026-12-23 09:00', fired_at: null, outcome: null };
  const { url, requests } = await withServer(t, (req, res) => json(res, { ok: true, data: req.body.op === 'reminders'
    ? { count: 1, reminders: [{ task_id: 8, title: '할 일', ...reminder }] }
    : { id: 8, title: '할 일', due_date: null, labels: [], reminder: req.body.remind_at ? reminder : null } }));
  const home = makeHome(t);
  setUrl(home, url);
  const made = await runWs(['task', '3', '휙 담당자에게 전화', '2026-12-24', '--remind-at', 'due-1d'], { home });
  assert.equal(made.code, 0, made.stderr);
  assert.deepEqual(requests[0].body, { op: 'task', project_id: '3', title: '휙 담당자에게 전화', due_date: '2026-12-24', remind_at: 'due-1d' });
  const at = await runWs(['edit-task', '8', '--remind-at', '2026-12-23 15:00', '--expect-remind-at', 'none'], { home });
  assert.equal(at.code, 0, at.stderr);
  assert.deepEqual(requests[1].body, { op: 'task_edit_fields', task_id: '8', remind_at: '2026-12-23 15:00', expect_remind_at: null });
  const clear = await runWs(['edit-task', '8', '--remind-at', '', '--expect-remind-at', reminder.remind_at], { home });
  assert.equal(clear.code, 0, clear.stderr);
  assert.deepEqual(requests[2].body, { op: 'task_edit_fields', task_id: '8', remind_at: '', expect_remind_at: reminder.remind_at });
  const list = await runWs(['reminders'], { home });
  assert.equal(list.code, 0, list.stderr);
  assert.equal(JSON.parse(list.stdout).reminders[0].web_url, `${url}/?m=tasks&id=8`);
  const one = await runWs(['reminders', '--all', '--task', '8'], { home });
  assert.equal(one.code, 0, one.stderr);
  assert.deepEqual(requests.slice(3).map((r) => r.body), [{ op: 'reminders' }, { op: 'reminders', all: true, task_id: '8' }]);
  const count = requests.length;
  for (const bad of [['reminders', '--task', 'x'], ['reminders', 'extra'], ['edit-task', '8', '--remind-at']]) {
    const r = await runWs(bad, { home });
    assert.equal(r.code, 1, bad.join(' '));
  }
  assert.equal(requests.length, count, '잘못된 사용은 서버로 보내지 않는다');
  assert.match((await runWs(['help'], { home })).stdout, /--remind-at/);
});

test('알림: remind_at을 모르는 예전 서버면 일부만 처리됐다고 알리고 1로 끝난다', async (t) => {
  const { url } = await withServer(t, (_, res) => json(res, { ok: true, data: { id: 8 } }));
  const home = makeHome(t);
  setUrl(home, url);
  const r = await runWs(['task', '3', '전화', '--remind-at', 'due'], { home });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /일부만 처리됨/);
  assert.equal(JSON.parse(r.stdout).id, 8, '저장된 할 일은 그대로 출력한다');
});

test('상태 변경은 조회 시점의 완료 시각까지 보내고 충돌하면 다시 쓰지 않는다', async (t) => {
  const record = { id: 8, title: '원제', status: 'done', completed_at: '2026-12-01T09:00:00Z' };
  const { url, requests } = await withServer(t, ({ body }, res) => {
    if (body.op === 'get') return json(res, { ok: true, data: { kind: 'task', record } });
    if (body.op === 'tasks') return json(res, { ok: true, data: { tasks: [{ id: 9, status: 'doing', completed_at: null }] } });
    json(res, { ok: false, message: '다른 곳에서 먼저 바뀌어 저장하지 않았습니다.' });
  });
  const home = makeHome(t);
  setUrl(home, url);
  const tasks = await runWs(['tasks'], { home });
  assert.equal(JSON.parse(tasks.stdout).tasks[0].status_value, 'doing:null');
  const get = await runWs(['get', 'task', '8'], { home });
  const value = JSON.parse(get.stdout).record.status_value;
  assert.equal(value, 'done:2026-12-01T09:00:00Z');
  const file = join(home, '원본.json');
  writeFileSync(file, get.stdout);
  const edit = await runWs(['edit-task', '8', '--status', 'todo', '--expect-file', file, '--title', '수정'], { home });
  assert.equal(edit.code, 1);
  assert.match(edit.stderr, /먼저 바뀌어/);
  assert.deepEqual(requests.slice(2).map((r) => r.body), [
    { op: 'task_edit_fields', task_id: '8', status: 'todo', expect_status: value, title: '수정', expect_title: '원제' },
  ]);
});

test('contracts: 갱신·연체 필터를 보내고 계약 번호·사유·기한만 출력한다', async (t) => {
  const { url, requests } = await withServer(t, ({ body }, res) =>
    json(res, { ok: true, data: [{ contract_id: 1, reason: body.filter, due_date: '2026-12-01' }] }));
  const home = makeHome(t);
  setUrl(home, url);
  for (const filter of ['renewal', 'overdue']) {
    const got = await runWs(['contracts', filter], { home });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(requests.at(-1).body, { op: 'contracts', filter });
    assert.deepEqual(JSON.parse(got.stdout), [{ contract_id: 1, reason: filter, due_date: '2026-12-01' }]);
  }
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

  const done = await runWs(['edit-task', '8', '--status', 'done', '--expect-status', 'todo:null'], { home });
  assert.equal(done.code, 0, done.stderr);
  assert.deepEqual(requests[0].body, { op: 'task_edit_fields', task_id: '8', status: 'done', expect_status: 'todo:null' });
  const data = JSON.parse(done.stdout);
  assert.equal(data.status, 'done');
  assert.equal(data.web_url, `${url}/?m=tasks&id=8`);

  const args = ['edit-task', '8', '--expect-file', originalFile(home, 'task', { id: 8 }), '--body'];
  const quotedBody = '설명에 …(잘림) 표식을 인용한 본문';
  const quoted = await runWs([...args, quotedBody], { home });
  assert.equal(quoted.code, 0, quoted.stderr);
  assert.deepEqual(requests.at(-1).body, { op: 'task_edit_fields', task_id: '8', replace_body: quotedBody, expect_body: '' });

  const count = requests.length;
  const cut = await runWs([...args, '앞은 저장됨…(잘림)'], { home });
  assert.equal(cut.code, 1);
  assert.match(cut.stderr, /잘림/);
  const cutStdin = await runWs([...args, '-'], { home, input: '본문…(잘림)\n' });
  assert.equal(cutStdin.code, 1);
  assert.match(cutStdin.stderr, /잘림/);
  assert.equal(requests.length, count, '끝이 잘린 내용은 서버로 보내지 않는다');
});

test('edit-task: 편집 원문을 그대로 보내고 충돌하면 재조회·재시도 없이 메시지를 표시한다', async (t) => {
  const { url, requests } = await withServer(t, ({ body }, res) => {
    if (body.expect_body === '') return json(res, { ok: true, data: { id: 8 } });
    res.writeHead(422);
    res.end(JSON.stringify({ ok: false, message: '다른 사람이 본문을 수정했습니다.' }));
  });
  const home = makeHome(t);
  setUrl(home, url);
  const path = join(home, '원문.txt');
  const args = ['edit-task', '8', '--expect-body-file', path];
  const missing = await runWs([...args, '--body', '수정'], { home });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /원문 파일/);
  const original = '  첫 줄\r\n마지막 줄  \n';
  writeFileSync(path, original);
  const noBody = await runWs([...args, '--status', 'done', '--expect-status', 'todo:null'], { home });
  assert.equal(noBody.code, 1);
  assert.equal(requests.length, 0);

  const conflict = await runWs([...args, '--body', '-'], { home, input: '수정\n' });
  assert.equal(conflict.code, 1);
  assert.match(conflict.stderr, /다른 사람이 본문을 수정했습니다/);
  assert.deepEqual(requests.map((r) => r.body), [{ op: 'task_edit_fields', task_id: '8', replace_body: '수정\n', expect_body: original }]);

  writeFileSync(path, '');
  const first = await runWs([...args, '--body', '첫 본문'], { home });
  assert.equal(first.code, 0, first.stderr);
  assert.equal(requests[1].body.expect_body, '');

  const plain = await runWs(['edit-task', '8', '--body', '수정'], { home });
  assert.equal(plain.code, 1, plain.stderr);
  assert.match(plain.stderr, /ws get task 8 > 조회본.json/);
  assert.match(plain.stderr, /ws edit-task 8 --expect-file 조회본\.json --body - < 수정본-8\.txt/);
  assert.equal(requests.length, 2);
});

test('편집 안내는 본문을 인용하지 않고 수정본 파일에서 한 번만 읽도록 한다', async t => {
  const home = makeHome(t);
  const body = "비공개첫줄 '인용'\n비공개끝줄";
  for (const [args, flags] of [
    [['--body', body, '--title', '새 제목'], "--title '새 제목' --expect-file 조회본.json"],
    [['--title', '--body', '--body', '첫본문', '--body', body], '--title --body --expect-file 조회본.json'],
    [['--body', body, '--remind-at', 'due'], '--remind-at due --expect-file 조회본.json --expect-remind-at "$remind_at"'],
    [['--body', '-'], '--expect-file 조회본.json'],
  ]) {
    const r = await runWs(['edit-task', '8', ...args], { home, input: body });
    assert.equal(r.code, 1);
    assert.equal(r.stdout, '');
    assert.doesNotMatch(r.stderr, /비공개|첫본문/);
    assert.match(r.stderr, /이 할 일의 새 본문을 수정본-8\.txt에 저장하세요\.[\s\S]*ws edit-task 8/);
    assert.equal(r.stderr.trimEnd().split('\n').at(-1), `ws edit-task 8 ${flags} --body - < 수정본-8.txt`);
  }
});

test('알림 비교값이 빠져도 해당 할 일 번호로 본문 파일을 안내하고 덮어쓴 경로 인수는 숨긴다', async t => {
  const home = makeHome(t);
  const file = originalFile(home, 'task', { id: 987654321012 });
  const r = await runWs(['edit-task', '987654321012', '--expect-file', '비공개원본', '--expect-file', file, '--body', '비공개', '--remind-at', 'due'], { home });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.stderr, /비공개|ws get/);
  assert.ok(r.stderr.includes(file));
  assert.match(r.stderr, /새 본문을 수정본-987654321012\.txt에 저장하세요\.[\s\S]*--expect-remind-at "\$remind_at" --body - < 수정본-987654321012\.txt\n$/);
});

test('파일 경로 자리에 넣은 원문은 읽기 오류와 비교값 누락 안내에 나오지 않는다', async t => {
  const home = makeHome(t);
  const text = '{"private":"draft"}';
  for (const args of [
    ['quote', 'create', '7', text],
    ['portfolio', 'edit', text, '--revision', '3'],
    ['edit-task', '8', '--expect-body-file', text, '--body', '수정'],
    ['edit-task', '8', '--expect-body-file', text, '--body', '수정', '--title', '제목'],
    ['edit-task', '8', '--expect-file', text, '--remind-at', 'due'],
  ]) {
    const r = await runWs(args, { home });
    assert.equal(r.code, 1);
    assert.doesNotMatch(r.stderr, /private|draft/);
    assert.match(r.stderr, /파일 경로/);
  }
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

test('search 옵션은 검색어에서 분리하고 서버의 truncated를 보존한다', async (t) => {
  const home = makeHome(t);
  const { url, requests } = await withServer(t, (_, res) => json(res, { ok: true, data: { results: {}, truncated: ['tasks'] } }));
  setUrl(home, url);
  const r = await runWs(['search', '두', '단어', '--limit', '30', '--kinds', 'task,project'], { home });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(requests[0].body, { op: 'search', query: '두 단어', limit: 30, kinds: ['task', 'project'] });
  assert.deepEqual(JSON.parse(r.stdout).truncated, ['tasks']);
  for (const args of [['--limit', '3'], ['x', '--limit', '0'], ['x', '--limit', '31'], ['x', '--kinds', 'task,other']]) {
    assert.equal((await runWs(['search', ...args], { home })).code, 1);
  }
  assert.equal(requests.length, 1);
});

test('get org는 --contacts를 지정한 경우에만 연락처를 요청한다', async (t) => {
  const home = makeHome(t);
  const { url, requests } = await withServer(t, (_, res) => json(res, { ok: true, data: {} }));
  setUrl(home, url);
  const args = ['get', 'org', '7'];
  assert.equal((await runWs(args, { home })).code, 0);
  assert.equal((await runWs([...args, '--contacts'], { home })).code, 0);
  assert.equal((await runWs(['get', 'task', '7', '--contacts'], { home })).code, 1);
  assert.equal((await runWs(['get', 'org', '--contacts'], { home })).code, 1);
  const base = { op: 'get', kind: 'org', id: 7 };
  assert.deepEqual(requests.map(r => r.body), [base, { ...base, include_contacts: true }]);
});

test('task 시작일을 지정하고 edit-task에서 마감일과 함께 옮기거나 시작일만 지운다', async (t) => {
  const home = makeHome(t);
  const { url, requests } = await withServer(t, (_, res) => json(res, { ok: true, data: {} }));
  const file = originalFile(home, 'task', { id: 2, start_date: null, due_date: '2030-01-10' });
  setUrl(home, url);
  for (const args of [
    ['task', '1', '예시', '2030-01-10', '--start', '2030-01-08'],
    ['edit-task', '2', '--expect-file', file, '--start', '2030-01-01', '--due', '2030-01-03'],
    ['edit-task', '2', '--expect-file', file, '--start', ''],
  ]) {
    const r = await runWs(args, { home });
    assert.equal(r.code, 0, r.stderr);
  }
  assert.equal((await runWs(['task', '1', '예시', '--start', ''], { home })).code, 1);
  assert.deepEqual(requests.map(r => r.body), [
    { op: 'task', project_id: '1', title: '예시', start_date: '2030-01-08', due_date: '2030-01-10' },
    { op: 'task_edit_fields', task_id: '2', expect_start_date: null, expect_due_date: '2030-01-10', start_date: '2030-01-01', due_date: '2030-01-03' },
    { op: 'task_edit_fields', task_id: '2', expect_start_date: null, expect_due_date: '2030-01-10', start_date: '' },
  ]);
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
    ['edit-task', '8', '--status', 'done'],
    ['edit-task', '8', '--status', 'done', '--expect-status', ''],
    ['edit-task', '8', '--title', '제목', '--expect-status', 'doing:null'],
    ['contracts'], ['contracts', 'all'], ['contracts', 'overdue', 'extra'],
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

test('줄바꿈이 섞인 로그인 토큰은 조회·저장·Drive 모두 요청 전에 원문 없이 거절한다', async t => {
  const { url, requests } = await withServer(t, (_, res) => res.end());
  const home = makeHome(t);
  setUrl(home, url);
  writeFileSync(join(home, 'bin/cloudflared'), "#!/bin/sh\nprintf 'private-first\\nprivate-last'\n");
  const dir = mediaDir(home, { 'a.jpg': 'ok' });
  for (const args of [['tasks'], ['note', '1', '메모'], [...driveArgs, dir]]) {
    const r = await runWs(args, { home, env: { WS_DRIVE_RETRY_MS: '1' } });
    assert.equal(r.code, 2);
    assert.doesNotMatch(r.stdout + r.stderr, /private|TypeError/);
    assert.match(r.stderr, /토큰.*ws login/);
  }
  assert.equal(requests.length, 0);
});

test('일반 요청과 Drive는 fetch 예외에서 원인 코드만 표시한다', async t => {
  const home = makeHome(t);
  setUrl(home, 'private invalid url');
  const dir = mediaDir(home, { 'a.jpg': 'ok' });
  for (const [args, write] of [[['tasks'], false], [[...driveArgs, '--dry-run', dir], false], [[...driveArgs, dir], true]]) {
    const r = await runWs(args, { home, env: { WS_DRIVE_RETRY_MS: '1' } });
    assert.equal(r.code, 1);
    assert.doesNotMatch(r.stderr, /private|TypeError/);
    assert.match(r.stderr, /\(ERR_INVALID_URL\).*네트워크와 서버 주소/);
    assert.equal(r.stderr.includes('저장됐을 수 있으니 조회 후 재시도'), write);
  }
});

test('연결 오류는 대문자·숫자·밑줄로만 된 cause.code를 허용하고 예외 원문을 숨긴다', async t => {
  const home = makeHome(t);
  setUrl(home, 'https://workspace.invalid');
  const preload = join(home, 'fetch.cjs');
  writeFileSync(preload, `global.fetch = async () => {
    throw Object.assign(new Error('private'), { code: 'OUTER', cause: { code: process.env.TEST_CODE } });
  };`);
  for (const code of ['ENOTFOUND', 'ERR_TLS_CERT_ALTNAME_INVALID', 'TLS_1', 'BAD-CODE', 'BAD\nTOKEN', 'lowercase', '']) {
    const r = await runWs(['tasks'], { home, env: { NODE_OPTIONS: `--require="${preload}"`, TEST_CODE: code } });
    assert.equal(r.code, 1);
    const suffix = ['ENOTFOUND', 'ERR_TLS_CERT_ALTNAME_INVALID', 'TLS_1'].includes(code) ? `(${code})` : '';
    assert.equal(r.stderr, `ws: workspace에 연결하지 못했습니다${suffix}. 네트워크와 서버 주소를 확인하세요.\n`);
  }
});

test('응답 도중 연결이 끊기면 쓰기에만 조회 후 재시도를 안내하고 다시 보내지 않는다', async t => {
  const { url, requests } = await withServer(t, (_, res) => {
    res.writeHead(200);
    res.write('{"ok":', () => res.destroy());
  });
  const home = makeHome(t);
  setUrl(home, url);
  const file = join(home, 'a.jpg');
  writeFileSync(file, 'picture');
  for (const args of [['tasks'], ['note', '1', '메모'], ['edit-task', '8', '--status', 'done', '--expect-status', 'todo:null'], ['portfolio', 'upload', file]]) {
    const r = await runWs(args, { home });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /\((UND_ERR_SOCKET|ECONNRESET)\)/);
    assert.equal(r.stderr.includes('저장됐을 수 있으니 조회 후 재시도'), args[0] !== 'tasks');
  }
  assert.equal(requests.length, 4);
});

test('쓰기 명령의 HTTP 응답 시간 초과는 저장 여부 안내, 읽기는 일반 시간 초과', async (t) => {
  const { url, requests } = await withServer(t, () => { /* 응답하지 않고 시간 초과를 기다린다 */ });
  const home = makeHome(t);
  setUrl(home, url);

  const writes = [
    ['note', '1', '메모'],
    ['milestone', '1', '마일스톤', '2026-12-20'],
    ['task', '1', '할 일'],
    ['edit-task', '9', '--status', 'done', '--expect-status', 'doing:null'],
    ['comment', '9', '댓글'],
  ];
  for (const args of writes) {
    const got = await runWs(args, { home, env: { WS_HTTP_TIMEOUT_MS: '120' } });
    assert.equal(got.code, 1, `${args[0]}: ${got.stderr}`);
    assert.match(got.stderr, /저장됐을 수 있으니 조회 후 재시도/, args[0]);
  }
  assert.deepEqual(requests.map((r) => r.body.op), ['note', 'milestone', 'task', 'task_edit_fields', 'comment']);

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
  for (const word of ['ws tasks', '--due', '--work', '--status', 'web_url', 'ws credits', '--usable', 'ws estimating', 'ws relations', 'ws profile', 'ws quote render', '--contract', '--revision']) assert.ok(help.stdout.includes(word), word);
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

const creditAccount = (over = {}) => ({
  secretName: 'GPT_ADMIN_KEY_X', provider: 'OpenAI', label: 'X', since: '2026-01-01',
  budgetUsd: 200, usedUsd: 285.255, remainingUsd: 0, status: '소진 추정', error: null, ...over,
});
const creditSnapshot = (over = {}) => ({ checkedAt: '2026-12-18T00:00:00Z', accounts: [creditAccount()], ...over });

test('credits-sync: 온전한 현황을 그대로 보내고 시간 초과는 저장 여부를 알린다', async (t) => {
  let hang = false;
  const { url, requests } = await withServer(t, (req, res) => { if (!hang) json(res, { ok: true, data: { count: 1 } }); });
  const home = makeHome(t);
  setUrl(home, url);
  const snapshot = creditSnapshot({ accounts: [creditAccount(), creditAccount({
    secretName: 'ANTHROPIC_ADMIN_KEY_X', provider: 'Anthropic', budgetUsd: 0.3, usedUsd: 0.1, remainingUsd: 0.2, status: 'OK' })] });
  const sent = await runWs(['credits-sync'], { home, input: JSON.stringify(snapshot) });
  assert.equal(sent.code, 0, sent.stderr);
  assert.equal(sent.stdout, '{"checkedAt":"2026-12-18T00:00:00Z","count":2}\n');
  assert.deepEqual(requests.map((r) => r.body), [{ op: 'credits_sync', snapshot }]);
  assert.equal((await runWs(['credits-sync', 'x'], { home, input: JSON.stringify(snapshot) })).code, 1);
  assert.equal(requests.length, 1);

  hang = true;
  const slow = await runWs(['credits-sync'], { home, input: JSON.stringify(snapshot), env: { WS_HTTP_TIMEOUT_MS: '120' } });
  assert.equal(slow.code, 1);
  assert.match(slow.stderr, /저장됐을 수 있으니/);
});

test('credits-sync: 허용하지 않은 필드·값·실패 계정은 보내지 않고 입력을 되풀이하지 않는다', async (t) => {
  const { url, requests } = await withServer(t, (req, res) => json(res, { ok: true, data: {} }));
  const home = makeHome(t);
  setUrl(home, url);
  const key = ['sk', 'admin', 'fixture-secret-0001'].join('-');
  const account = (over) => creditSnapshot({ accounts: [creditAccount(), creditAccount({ secretName: 'GPT_ADMIN_KEY_Y', label: 'Y', ...over })] });
  const { error: _error, ...noError } = creditAccount();
  const cases = {
    '빈 입력': '', '깨진 JSON': `{"${key}`, null: null, 배열: [], '빈 객체': {}, '빈 목록': creditSnapshot({ accounts: [] }),
    '목록 아님': creditSnapshot({ accounts: { 0: creditAccount() } }), '계정이 문자열': creditSnapshot({ accounts: [key] }),
    '계정이 null': creditSnapshot({ accounts: [null] }), '계정 중첩': creditSnapshot({ accounts: [[creditAccount()]] }),
    '최상위 임의 필드': creditSnapshot({ key }), '계정 임의 필드': account({ key }), '빠진 필드': creditSnapshot({ accounts: [noError] }),
    '__proto__ 필드': JSON.stringify(creditSnapshot()).replace('{', `{"__proto__":{"key":"${key}"},`),
    '이름에 키': account({ secretName: key }), '이름 중첩': account({ secretName: ['GPT_ADMIN_KEY_Y'] }),
    '라벨에 키': account({ label: key }), '라벨 중첩': account({ label: { key } }), '제공사 불일치': account({ provider: 'Anthropic' }),
    '시작일에 키': account({ since: key }), '없는 날짜': account({ since: '2026-02-30' }), '시작일 중첩': account({ since: ['2026-01-01'] }),
    '상태에 키': account({ status: key }), '상태 중첩': account({ status: ['OK'] }),
    '조회 시각에 키': creditSnapshot({ checkedAt: key }), '조회 시각 형식': creditSnapshot({ checkedAt: '2026-12-18' }),
    '조회 시각 중첩': creditSnapshot({ checkedAt: ['2026-12-18T00:00:00Z'] }),
    '금액 문자열': account({ budgetUsd: '200' }), '금액 음수': account({ usedUsd: -1, remainingUsd: 200 }), '금액 중첩': account({ budgetUsd: [200] }),
    '한도 1센트 초과': account({ usedUsd: 1000000000.01 }), '기준액 한도 초과': account({ budgetUsd: 1000000000.01, usedUsd: 0.01, remainingUsd: 1e9 }),
    '5e13': account({ usedUsd: 5e13 }), '유한하지만 큰 금액': account({ usedUsd: 1e307 }),
    '계정 101개': creditSnapshot({ accounts: Array.from({ length: 101 }, (_, i) => creditAccount({ secretName: `GPT_ADMIN_KEY_${i}`, label: String(i) })) }),
    '무한대 금액': JSON.stringify(creditSnapshot()).replace('285.255', '1e999'), '잔액 불일치': account({ remainingUsd: 200 }),
    '1센트 큰 잔액': account({ budgetUsd: 400, usedUsd: 20, remainingUsd: 380.01, status: 'OK' }),
    '1센트 작은 잔액': account({ budgetUsd: 400, usedUsd: 20, remainingUsd: 379.99, status: 'OK' }),
    '0.1센트 큰 잔액': account({ budgetUsd: 400, usedUsd: 20, remainingUsd: 380.001, status: 'OK' }),
    '실패한 계정': account({ error: '조회 실패' }), '오류에 키': account({ error: key }), '빈 오류': account({ error: '' }),
    '사용액 없음': account({ usedUsd: null }), '모든 계정 실패': creditSnapshot({ accounts: [creditAccount({ usedUsd: null, error: 'x' })] }),
    '같은 계정 두 번': creditSnapshot({ accounts: [creditAccount(), creditAccount()] }),
  };
  await Promise.all(Object.entries(cases).map(async ([name, value]) => {
    const got = await runWs(['credits-sync'], { home, input: typeof value === 'string' ? value : JSON.stringify(value) });
    assert.equal(got.code, 1, name);
    assert.match(got.stderr, /보내지 않았습니다/, name);
    assert.ok(!`${got.stdout}${got.stderr}`.includes('fixture-secret'), name);
  }));
  assert.equal(requests.length, 0);
});

test('credits-sync: 소수 금액의 부동소수점 오차는 받는다', async (t) => {
  const { url, requests } = await withServer(t, (req, res) => json(res, { ok: true, data: {} }));
  const home = makeHome(t);
  setUrl(home, url);
  // api-credits.py가 십진수로 계산해 보내는 값(JS의 뺄셈과 마지막 자리가 다를 수 있다).
  const amounts = [[400, 20, 380, 'OK'], [0.3, 0.1, 0.2, 'OK'], [300, 285.255, 14.745, '잔액 적음'],
    [200, 0.0000123, 199.9999877, 'OK'], [1.1, 1, 0.1, '잔액 적음'], [0.7, 0.63, 0.07, '잔액 적음'],
    [999999999.99, 0.07, 999999999.92, 'OK'], [999999999.99, 123456789.123456, 876543210.866544, 'OK'],
    [200, 200.004, 0, '소진 추정'], [200, 199.995, 0.005, '잔액 적음'], [1e9, 999999999.99, 0.01, '잔액 적음'],
    [1e9, 0.01, 999999999.99, 'OK'], [1e9, 0, 1e9, 'OK'], [0, 1e9, 0, '소진 추정']];
  while (amounts.length < 100) amounts.push([1e9, 0.01, 999999999.99, 'OK']); // the largest number of accounts
  const accounts = amounts.map(([budgetUsd, usedUsd, remainingUsd, status], i) => creditAccount({
    secretName: `GPT_ADMIN_KEY_${i}`, label: String(i), budgetUsd, usedUsd, remainingUsd, status }));
  assert.ok(amounts.some(([b, u, r]) => b > u && b - u !== r));
  const sent = await runWs(['credits-sync'], { home, input: JSON.stringify(creditSnapshot({ accounts })) });
  assert.equal(sent.code, 0, sent.stderr);
  assert.deepEqual(requests[0].body.snapshot.accounts, accounts);

  // The limit is judged on the double that is sent: this text reads as exactly 1e9, the next double is refused.
  const top = JSON.stringify(creditSnapshot());
  assert.equal((await runWs(['credits-sync'], { home, input: top.replace('285.255', '1000000000.0000000001') })).code, 0);
  assert.equal(requests.at(-1).body.snapshot.accounts[0].usedUsd, 1e9);
  assert.equal((await runWs(['credits-sync'], { home, input: top.replace('285.255', '1000000000.0000002') })).code, 1);
  assert.equal(requests.length, 2);
});

test('credits-sync: 상태는 저장될 센트에서 나오고, 금액과 맞지 않으면 인증·전송 전에 거절한다', async (t) => {
  const { url, requests } = await withServer(t, (req, res) => json(res, { ok: true, data: {} }));
  const home = makeHome(t);
  setUrl(home, url);
  writeFileSync(join(home, 'bin/cloudflared'), '#!/bin/sh\ntouch "$HOME/token-asked"\nprintf test-token\n');
  const row = ([budgetUsd, usedUsd, remainingUsd, status], i = 0) => creditAccount({
    secretName: `GPT_ADMIN_KEY_${i}`, label: String(i), budgetUsd, usedUsd, remainingUsd, status });
  const send = (rows) => runWs(['credits-sync'], { home, input: JSON.stringify(creditSnapshot({ accounts: rows.map(row) })) });
  // 서버는 금액을 센트로 반올림해 저장하고 상태는 받은 그대로 둔다. 저장될 잔액이 0센트면 소진 추정,
  // min($20, 기준액의 10%) 이하면(경계 포함) 잔액 적음이다.
  const fine = [[200, 200, 0, '소진 추정'], [200, 250, 0, '소진 추정'], [0, 0, 0, '소진 추정'], [200, 10, 190, 'OK'],
    [200, 195, 5, '잔액 적음'], [200, 180, 20, '잔액 적음'], [200, 179.99, 20.01, 'OK'], [100, 90, 10, '잔액 적음'],
    [100, 89.99, 10.01, 'OK'], [1000, 980, 20, '잔액 적음'], [1000, 979.99, 20.01, 'OK'],
    // 0센트로 저장될 잔액, 경계 센트로 저장될 잔액, 반 센트는 올린다
    [200, 199.9999999, 1e-7, '소진 추정'], [200, 199.996, 0.004, '소진 추정'], [200, 199.995, 0.005, '잔액 적음'],
    [1000, 979.996, 20.004, '잔액 적음'], [100, 89.996, 10.004, '잔액 적음'], [1000, 979.994, 20.006, 'OK'],
    [1000, 979.995, 20.005, 'OK'], [100, 89.995, 10.005, 'OK'], [0.05, 0.045, 0.005, 'OK']];
  const wrong = [[200, 200, 0, 'OK'], [200, 250, 0, 'OK'], [200, 195, 5, 'OK'], [200, 10, 190, '소진 추정'],
    [100, 50, 50, '잔액 적음'], [0, 0, 0, 'OK'], [200, 180, 20, 'OK'], [200, 179.99, 20.01, '잔액 적음'],
    // 다 쓰거나 넘겨 쓴 계정의 양수 잔액, 남은 계정의 0 잔액
    [200, 250, 9e-7, 'OK'], [200, 250, 9e-7, '잔액 적음'], [200, 200, 9e-7, '잔액 적음'], [200, 200, 9e-7, '소진 추정'],
    [200, 199.9999999, 0, '소진 추정'],
    // 저장될 센트와 맞지 않는 상태(199.99999999999999를 1e-14 잔액·잔액 적음으로 보내 0·잔액 적음으로 저장되던 경우 포함)
    [200, 199.9999999, 1e-7, '잔액 적음'], [200, 199.99999999999, 1e-11, '잔액 적음'], [200, 199.996, 0.004, '잔액 적음'],
    [1000, 979.996, 20.004, 'OK'], [100, 89.996, 10.004, 'OK'], [200, 199.995, 0.005, '소진 추정'],
    [1000, 979.995, 20.005, '잔액 적음'], [100, 89.995, 10.005, '잔액 적음'], [0.05, 0.045, 0.005, '잔액 적음']];
  for (const r of wrong) {
    const got = await send([fine[0], r]);
    assert.equal(got.code, 1, JSON.stringify(r));
    assert.match(got.stderr, /보내지 않았습니다/);
  }
  assert.equal(requests.length, 0);
  assert.ok(!existsSync(join(home, 'token-asked')));
  const ok = await send(fine);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(requests.length, 1);

  // 10% 경계는 센트 정수로 비교한다. 0.7 / 10 같은 나눗셈 오차로 경계의 잔액 적음을 OK로 보지 않는다.
  const edges = [];
  for (let c = 10; c <= 20000 && edges.length < 100; c += 10) { // 10%가 센트로 떨어지는 기준액
    const b = c / 100; const tenth = Number(`${c}e-3`);
    if (b / 10 !== tenth) edges.push([b, Number(`${9 * c}e-3`), tenth, '잔액 적음']);
  }
  assert.equal(edges.length, 100);
  const low = await send(edges);
  assert.equal(low.code, 0, low.stderr);
  assert.equal((await send(edges.map(([b, u, r]) => [b, u, r, 'OK']))).code, 1);
  assert.equal(requests.length, 2);
});

test('credits-sync: HTTP 200과 ok:true만 성공이고, 서버 문구를 옮기거나 다시 보내지 않는다', async (t) => {
  let reply;
  const { url, requests } = await withServer(t, (req, res) => {
    if (!reply) return res.destroy();
    res.writeHead(reply[0], { 'content-type': 'application/json' });
    res.end(typeof reply[1] === 'string' ? reply[1] : JSON.stringify(reply[1]));
  });
  const home = makeHome(t);
  setUrl(home, url);
  const leak = 'server-echo-0001';
  const input = JSON.stringify(creditSnapshot());
  const replies = [[422, { ok: true, data: { leak } }], [422, { ok: false, message: leak }], [200, { ok: false, message: leak }],
    [200, { ok: leak }], [200, leak], [200, 'null'], [201, { ok: true }], [403, leak], [500, { ok: true }], [503, leak], null];
  for (reply of replies) {
    const before = requests.length;
    const got = await runWs(['credits-sync'], { home, input });
    assert.equal(got.code, 1, JSON.stringify(reply));
    assert.equal(got.stdout, '');
    if (reply) assert.match(got.stderr, /^ws: 크레딧 현황이 저장됐는지 확인하지 못했습니다\(HTTP \d+\)\.\n$/);
    else assert.match(got.stderr, /^ws: workspace에 연결하지 못했습니다(\([A-Z0-9_]+\))?\. 네트워크와 서버 주소를 확인하세요\. 저장됐을 수 있으니 조회 후 재시도하세요\.\n$/);
    assert.equal(requests.length, before + 1, '한 번만 보낸다');
  }
  for (const status of [302, 401]) {
    reply = [status, { ok: true, message: leak }];
    const got = await runWs(['credits-sync'], { home, input });
    assert.equal(got.code, 2);
    assert.ok(!`${got.stdout}${got.stderr}`.includes(leak));
  }
  reply = [200, { ok: true, data: { leak, count: leak } }];
  const ok = await runWs(['credits-sync'], { home, input });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout, '{"checkedAt":"2026-12-18T00:00:00Z","count":1}\n');

  writeFileSync(join(home, 'bin/cloudflared'), `#!/bin/sh\nprintf '${leak}\\n${leak}'\n`); // a token fetch refuses and quotes
  const bad = await runWs(['credits-sync'], { home, input });
  assert.equal(bad.code, 2);
  assert.ok(!bad.stderr.includes(leak), bad.stderr);
});

test('다른 명령은 서버 message와 상태 코드 처리를 그대로 둔다', async (t) => {
  let reply;
  const { url } = await withServer(t, (req, res) => { res.writeHead(reply[0]); res.end(JSON.stringify(reply[1])); });
  const home = makeHome(t);
  setUrl(home, url);
  reply = [422, { ok: false, message: '서버 안내' }];
  const refused = await runWs(['note', '1', '메모'], { home });
  assert.deepEqual([refused.code, refused.stderr], [1, 'ws: 서버 안내\n']);
  reply = [422, { ok: true, data: { id: 1 } }];
  const kept = await runWs(['note', '1', '메모'], { home });
  assert.deepEqual([kept.code, kept.stdout], [0, '{"id":1}\n']);
});

test('credits-sync: cloudflared에 다른 토큰을 넘기지 않고, 다른 명령의 환경은 그대로 둔다', async (t) => {
  const { url } = await withServer(t, (req, res) => json(res, { ok: true, data: {} }));
  const home = makeHome(t);
  setUrl(home, url);
  writeFileSync(join(home, 'bin/cloudflared'), '#!/bin/sh\nenv > "$HOME/child-env"\nprintf test-token\n');
  const env = { GH_TOKEN: 'planted', OPENAI_API_KEY: 'planted', HTTPS_PROXY: 'planted' };
  const sent = await runWs(['credits-sync'], { home, env, input: JSON.stringify(creditSnapshot()) });
  assert.equal(sent.code, 0, sent.stderr);
  const seen = readFileSync(join(home, 'child-env'), 'utf8');
  assert.ok(seen.includes(`HOME=${home}`));
  assert.ok(!seen.includes('planted'), seen);
  assert.equal((await runWs(['search', 'x'], { home, env })).code, 0);
  assert.match(readFileSync(join(home, 'child-env'), 'utf8'), /HTTPS_PROXY=planted/);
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
test('drive-upload: 로그인이 필요하면 파일을 읽기 전에 멈춘다', async (t) => {
  const { url, log } = await withDriveServer(t);
  const home = makeHome(t, { cloudflared: 'login' });
  setUrl(home, url);
  const dir = mediaDir(home, { 'G.MOV': pattern(2000, 1) });
  chmodSync(join(dir, 'G.MOV'), 0o000); // reading it first would fail with exit code 1
  const r = await runWs([...driveArgs, dir], { home });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /ws login/);
  assert.doesNotMatch(r.stderr, /MD5/);
  assert.equal(log.length, 0);
});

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

test('drive-upload 403은 JSON 사유를 표시하고 평문 응답이면 기존 안내를 쓴다', async (t) => {
  const home = makeHome(t);
  const dir = mediaDir(home, { x: 'test' });
  const message = '접근 권한이 없습니다.';
  for (const [body, expected] of [[JSON.stringify({ ok: false, message }), message], ['Forbidden', '관리자가 아닙니다(403)']]) {
    const { url, requests } = await withServer(t, (_, res) => { res.writeHead(403); res.end(body); });
    setUrl(home, url);
    const r = await runWs([...driveArgs, dir], { home, env: driveEnv });
    assert.equal(r.code, 1);
    assert.ok(r.stderr.includes(expected), r.stderr);
    assert.equal(requests.length, 1);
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

test('quote: 명령별 요청 본문, 파일·stdin 입력, 프로젝트 링크, 잘못된 인자는 요청 없이 거절', async (t) => {
  const { url, requests } = await withServer(t, (req, res) => {
    if (req.body.op === 'quote_list') json(res, { ok: true, data: { count: 1, quotes: [{ id: 3, project_id: 7, version: 1 }] } });
    else json(res, { ok: true, data: { id: 3, project_id: 7, status: 'draft' } });
  });
  const home = makeHome(t);
  setUrl(home, url);
  const file = join(home, 'q.json');
  writeFileSync(file, '{"client":"고객"}');

  const list = await runWs(['quote', 'list', '--project', '7', '--status', 'sent'], { home });
  assert.equal(list.code, 0, list.stderr);
  assert.deepEqual(requests[0].body, { op: 'quote_list', project_id: '7', status: 'sent' });
  assert.equal(JSON.parse(list.stdout).quotes[0].web_url, `${url}/?m=projects&id=7`);
  const runs = [
    [['quote', 'get', '3'], { op: 'quote_get', id: '3' }],
    [['quote', 'create', '7', file], { op: 'quote_create', project_id: '7', quote: { client: '고객' } }],
    [['quote', 'edit', '3', '-', '--revision', '2'], { op: 'quote_edit', id: '3', revision: '2', quote: { client: '표준입력' } }, '{"client":"표준입력"}'],
    [['quote', 'copy', '3'], { op: 'quote_copy', id: '3' }],
    [['quote', 'status', '3', 'sent', '--revision', '2'], { op: 'quote_status', id: '3', status: 'sent', revision: '2' }],
    [['quote', 'status', '3', 'accepted', '--contract', '15'], { op: 'quote_status', id: '3', status: 'accepted', contract_id: '15' }],
    [['quote', 'status', '3', 'canceled'], { op: 'quote_status', id: '3', status: 'canceled' }],
  ];
  for (const [args, body, input] of runs) {
    const r = await runWs(args, { home, input });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(requests.at(-1).body, body);
    assert.equal(JSON.parse(r.stdout).web_url, `${url}/?m=projects&id=7`);
  }
  const sent = requests.length;
  writeFileSync(join(home, 'plain'), '');
  for (const args of [['quote'], ['quote', 'drop'], ['quote', 'get', 'x'], ['quote', 'get', '0'], ['quote', 'status', '3', 'won'], ['quote', 'list', '--status', 'won'],
    ['quote', 'create', '7', join(home, 'missing.json')], ['quote', 'render', '3', '--out', join(home, 'nowhere')],
    ['quote', 'edit', '3', file], ['quote', 'status', '3', 'sent'], ['quote', 'status', '3', 'draft'], ['quote', 'status', '3', 'sent', '--contract', '15', '--revision', '1'],
    ['quote', 'status', '3', 'canceled', '--contract', '15'], ['quote', 'status', '3', 'accepted', '--revision', '1'],
    ['quote', 'render', '3', '--out', join(home, 'plain')], ['quote', 'render', '3', '--out', join(home, 'plain', 'sub')]]) {
    const r = await runWs(args, { home });
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, /^ws: [^\n]*\n$/, `one line, no stack: ${args.join(' ')}`);
  }
  writeFileSync(file, '{broken');
  assert.match((await runWs(['quote', 'create', '7', file], { home })).stderr, /JSON이 아닙니다/);
  assert.equal(requests.length, sent);
});

test('견적·포트폴리오 JSON 오류는 파일이나 표준 입력의 일부도 인용하지 않는다', async t => {
  const home = makeHome(t);
  const input = 'private-draft';
  const file = join(home, 'draft.json');
  writeFileSync(file, input);
  for (const args of [
    ['quote', 'create', '7', file],
    ['portfolio', 'edit', '-', '--revision', '3'],
    ['portfolio', 'preview', 'p1', '--edits', '-', '--out', join(home, 'out.jpg')],
  ]) {
    const r = await runWs(args, { home, input });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /JSON이 아닙니다/);
    assert.match(r.stderr, /jq empty <파일>/);
    assert.doesNotMatch(r.stderr, /private/);
  }
});

test('견적·포트폴리오 JSON은 빈 입력과 문법 오류를 구별하고 줄·칸만 표시한다', async t => {
  const home = makeHome(t);
  const file = join(home, 'draft.json');
  const broken = '{\n"private": 1,\n}';
  let location = /jq empty <파일>/; // Older Node versions omit the line and column.
  try { JSON.parse(broken); } catch (e) { if (e.message.endsWith('(line 3 column 1)')) location = /3줄 1칸/; }
  for (const input of ['', ' \n\t', broken]) {
    writeFileSync(file, input);
    for (const args of [['quote', 'create', '7', file], ['portfolio', 'edit', '-', '--revision', '3']]) {
      const r = await runWs(args, { home, input });
      assert.equal(r.code, 1);
      assert.doesNotMatch(r.stderr, /private|draft|position|SyntaxError/);
      assert.match(r.stderr, input.trim() ? location : /비었습니다/);
    }
  }
});

test('portfolio: 명령별 요청 본문, 사진 올리기와 미리보기 파일, 잘못된 인자는 요청 없이 거절', async (t) => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const { url, requests } = await withServer(t, (req, res) => json(res, { ok: true, data: req.body?.op === 'portfolio_preview' ? { jpeg: jpeg.toString('base64'), problems: ['넘침'] } : { revision: 4 } }));
  const home = makeHome(t); setUrl(home, url);
  const file = join(home, 'e.json'); writeFileSync(file, '[{"op":"remove","at":"about"}]'); const edits = [{ op: 'remove', at: 'about' }];
  for (const [args, body, input] of [
    [['get'], { op: 'portfolio_get' }], [['history'], { op: 'portfolio_history' }],
    [['edit', file, '--revision', '3', '--publish'], { op: 'portfolio_edit', revision: 3, edits, publish: true }],
    [['edit', '-', '--revision', '3'], { op: 'portfolio_edit', revision: 3, edits }, JSON.stringify(edits)],
    [['publish', '--revision', '3'], { op: 'portfolio_publish', revision: 3 }],
    [['undo', '3', '2'], { op: 'portfolio_undo', undo: [3, 2] }],
  ]) {
    const r = await runWs(['portfolio', ...args], { home, input });
    assert.equal(r.code, 0, r.stderr); assert.deepEqual(requests.at(-1).body, body); assert.deepEqual(JSON.parse(r.stdout), { revision: 4 });
  }
  const out = join(home, 'p.jpg'); const drawn = await runWs(['portfolio', 'preview', 'p1', '--out', out, '--edits', file], { home });
  assert.equal(drawn.code, 0, drawn.stderr); assert.deepEqual(requests.at(-1).body, { op: 'portfolio_preview', slide: 'p1', edits }); assert.deepEqual(readFileSync(out), jpeg); assert.deepEqual(JSON.parse(drawn.stdout), { path: out, problems: ['넘침'] });
  const photo = join(home, 'a.png'); writeFileSync(photo, jpeg);
  const up = await runWs(['portfolio', 'upload', photo], { home }); assert.equal(up.code, 0, up.stderr); assert.equal(requests.at(-1).headers['content-type'], 'application/octet-stream');
  const sent = requests.length;
  const big = join(home, 'big.png'); writeFileSync(big, ''); truncateSync(big, 20 * 1024 * 1024 + 1);
  const over = await runWs(['portfolio', 'upload', big], { home }); assert.equal(over.code, 1); assert.match(over.stderr, /20MB까지/);
  for (const args of [['upload', home], [], ['drop'], ['get', 'x'], ['edit', file], ['edit', file, '--revision', 'x'], ['publish'], ['undo'], ['undo', 'x'], ['undo', '3', '--publish'], ['preview', 'p1'], ['preview', 'p1', '--out', out], ['upload'], ['upload', join(home, 'none.png')], ['get', '--publish']]) {
    const r = await runWs(['portfolio', ...args], { home }); assert.equal(r.code, 1, args.join(' ')); assert.match(r.stderr, /^ws: [^\n]*\n$/, args.join(' '));
  }
  assert.equal(requests.length, sent);
});

test('quote render: 서버 PDF를 해시 확인 후 폴더에 저장하고, 있는 파일은 --force로만 바꾸며, 검사 문제는 종료 코드 1', async (t) => {
  const pdf = Buffer.from('%PDF-1.4 test');
  const sha256 = createHash('sha256').update(pdf).digest('hex');
  let problems = [];
  let badHash = false;
  let names = ['../../견적서_261220.pdf'];
  const { url, requests } = await withServer(t, (_req, res) => json(res, { ok: true, data: {
    id: 3, project_id: 7, version: 1, revision: 2, problems,
    files: names.map((name) => ({ kind: 'quote', name, bytes: pdf.length, sha256: badHash ? '0'.repeat(64) : sha256, pdf_base64: pdf.toString('base64') })),
  } }));
  const home = makeHome(t);
  setUrl(home, url);
  const out = join(home, 'out');
  mkdirSync(out);

  const r = await runWs(['quote', 'render', '3', '--out', out], { home });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(requests[0].body, { op: 'quote_render', id: '3' });
  const printed = JSON.parse(r.stdout);
  assert.deepEqual(printed.files, [{ kind: 'quote', path: join(out, '견적서_261220.pdf'), bytes: pdf.length }]);
  assert.deepEqual([printed.revision, printed.web_url], [2, `${url}/?m=projects&id=7`]);
  assert.ok(!r.stdout.includes('pdf_base64'));
  assert.deepEqual(readFileSync(join(out, '견적서_261220.pdf')), pdf);
  assert.equal(statSync(join(out, '견적서_261220.pdf')).mode & 0o777, 0o600, 'private file');
  assert.ok(!existsSync(join(home, '견적서_261220.pdf')), 'the server cannot choose the folder');

  const again = await runWs(['quote', 'render', '3', '--out', out], { home });
  assert.equal(again.code, 1);
  assert.match(again.stderr, /--force/);
  problems = ['quote: 1쪽: 내용이 A4 아래 여백을 넘습니다'];
  const forced = await runWs(['quote', 'render', '3', '--out', out, '--force'], { home });
  assert.equal(forced.code, 1);
  assert.match(forced.stderr, /확인 필요: quote: 1쪽/);
  assert.ok(forced.stdout.includes('견적서_261220.pdf'), 'saved anyway');
  problems = [];

  // A dangling link has the name: no new file is written through it, and --force replaces the link itself.
  const target = join(home, 'elsewhere.pdf');
  names = ['링크_261220.pdf'];
  symlinkSync(target, join(out, '링크_261220.pdf'));
  assert.match((await runWs(['quote', 'render', '3', '--out', out], { home })).stderr, /이미 있는 파일/);
  assert.ok(!existsSync(target));
  assert.equal((await runWs(['quote', 'render', '3', '--out', out, '--force'], { home })).code, 0);
  assert.ok(!existsSync(target), 'not written through the link');
  assert.ok(!lstatSync(join(out, '링크_261220.pdf')).isSymbolicLink());
  assert.deepEqual(readdirSync(out).filter((n) => n.endsWith('.tmp')), []);

  // Two documents under one name (or one name in two cases): nothing is written rather than one over the other.
  for (const pair of [['같은_261220.pdf', '같은_261220.pdf'], ['Case_261220.pdf', 'case_261220.pdf']]) {
    names = pair;
    const dup = await runWs(['quote', 'render', '3', '--out', out], { home });
    assert.equal(dup.code, 1);
    assert.match(dup.stderr, /같은 이름의 PDF/);
    assert.ok(!existsSync(join(out, pair[0])));
  }
  names = ['견적서_새_261220.pdf'];

  // A linked folder (macOS /tmp is one) is a folder; a folder it cannot write is a one-line failure.
  const linked = join(home, 'linked');
  symlinkSync(out, linked);
  assert.equal((await runWs(['quote', 'render', '3', '--out', linked], { home })).code, 0);
  if (process.getuid?.() !== 0) {
    const locked = join(home, 'locked');
    mkdirSync(locked, { mode: 0o555 });
    const denied = await runWs(['quote', 'render', '3', '--out', locked], { home });
    assert.equal(denied.code, 1);
    assert.match(denied.stderr, /^ws: PDF를 쓰지 못했습니다: .*EACCES\)\n$/);
  }
  badHash = true;
  const bad = await runWs(['quote', 'render', '3', '--out', out, '--force'], { home });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /온전하지 않습니다/);
});

test('project·edit-project는 지정한 필드만 보내고 프로젝트 링크를 붙인다', async t => {
  const { url, requests } = await withServer(t, (_, res) => json(res, { ok: true, data: { id: 12 } }));
  const home = makeHome(t);
  const file = originalFile(home, 'project', { id: 12, title: '원래 이름', status: 'proposal', org_id: null, start_date: '2026-01-01', end_date: null });
  setUrl(home, url);
  const flags = ['--org', '9', '--status', 'active', '--start', '2027-01-01', '--end', '2027-01-31'];
  const fields = { org_id: '9', status: 'active', start_date: '2027-01-01', end_date: '2027-01-31' };
  for (const [args, body] of [
    [['project', '회사운영'], { op: 'project', title: '회사운영' }],
    [['project', '외부 업무', ...flags], { op: 'project', title: '외부 업무', ...fields }],
    [['edit-project', '12', '--expect-file', file, '--title', '수정', ...flags], { op: 'project_edit_checked', project_id: '12', title: '수정', ...fields,
      expect_title: '원래 이름', expect_status: 'proposal', expect_org_id: null, expect_start_date: '2026-01-01', expect_end_date: null }],
    [['edit-project', '12', '--expect-file', file, '--org', '', '--start', '', '--end', ''], { op: 'project_edit_checked', project_id: '12', org_id: '', start_date: '', end_date: '',
      expect_org_id: null, expect_start_date: '2026-01-01', expect_end_date: null }],
  ]) {
    const r = await runWs(args, { home });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(requests.at(-1).body, body);
    assert.deepEqual(JSON.parse(r.stdout), { id: 12, web_url: url + '/?m=projects&id=12' });
  }
  for (const args of [['project'], ['project', '--status', 'active'], ['edit-project', '12'], ['edit-project', '12', '--title', '']]) {
    assert.equal((await runWs(args, { home })).code, 1);
  }
  assert.equal(requests.length, 4);
});

test('명시적인 none으로 프로젝트 없는 할 일을 만들고 찾는다', async t => {
  const { url, requests } = await withServer(t, (_, res) => json(res, { ok: true, data: { id: 7, project_id: null } }));
  const home = makeHome(t);
  setUrl(home, url);
  const made = await runWs(['task', 'none', '정리'], { home });
  assert.equal(made.code, 0, made.stderr);
  assert.equal(JSON.parse(made.stdout).web_url, url + '/?m=tasks&id=7');
  assert.equal((await runWs(['tasks', '--project', 'none'], { home })).code, 0);
  assert.deepEqual(requests.map(r => r.body), [{ op: 'task', project_id: 'none', title: '정리' }, { op: 'tasks', project_id: 'none' }]);
  for (const args of [['task', '정리'], ['task', '정리', '2027-01-01'], ['task', 'none', '정리', '--milestone', '3'], ['tasks', '--project']]) {
    assert.equal((await runWs(args, { home })).code, 1);
  }
  assert.equal(requests.length, 2);
});

test('담당 한 명 지정과 마일스톤 날짜·완료·완료 취소에 원래 값을 보낸다', async (t) => {
  const { url, requests } = await withServer(t, (req, res) => json(res, { ok: true, data: { id: 7, project_id: 4 } }));
  const home = makeHome(t);
  setUrl(home, url);
  const edit = async (...args) => {
    const result = await runWs(args, { home });
    assert.equal(result.code, 0, result.stderr);
    return requests.at(-1).body;
  };
  assert.deepEqual(await edit('edit-task', '7', '--assignee', '담당 가', '--expect-assignee', ''),
    { op: 'task_edit_fields', task_id: '7', assignee: '담당 가', expect_assignee: '' });
  assert.deepEqual(await edit('edit-task', '7', '--assignee', '담당 나', '--expect-assignee', '가,  나', '--status', 'doing', '--expect-status', 'todo:null'),
    { op: 'task_edit_fields', task_id: '7', assignee: '담당 나', expect_assignee: '가,  나', status: 'doing', expect_status: 'todo:null' });
  const base = { op: 'milestone_edit', milestone_id: '987654321012' };
  assert.deepEqual(await edit('edit-milestone', '987654321012', '--date', '2027-02-01', '--expect', '2027-01-31'),
    { ...base, field: 'date', value: '2027-02-01', expect: '2027-01-31' });
  assert.deepEqual(await edit('edit-milestone', '987654321012', '--done-on', '2020-01-01', '--expect', 'none'),
    { ...base, field: 'done_on', value: '2020-01-01', expect: '' });
  assert.deepEqual(await edit('edit-milestone', '987654321012', '--done-on', 'none', '--expect', '2020-01-01'),
    { ...base, field: 'done_on', value: '', expect: '2020-01-01' });
  for (const args of [
    ['edit-task', '7', '--assignee', '가', '--assignee', '나', '--expect-assignee', ''],
    ['edit-task', '7', '--assignee', '가'],
    ['edit-task', '7', '--title', '수정', '--expect-assignee', '가'],
    ['edit-task', '7', '--assignee', '가', '--expect-assignee', '', '--expect-assignee', '나'],
    ['edit-task', '7', '--assignee', ' '],
    ['edit-milestone', '7', '--date', '2027-01-01'],
    ['edit-milestone', '7', '--date', 'none', '--expect', '2027-01-01'],
    ['edit-milestone', '7', '--date', '2027-01-01', '--done-on', 'none', '--expect', 'none'],
  ]) assert.equal((await runWs(args, { home })).code, 1);
  assert.equal(requests.length, 5);
});

test('edit-task는 바꾸는 항목만 비교하고 원래 라벨 순서와 공백, 날짜 쌍, 빈 알림을 보낸다', async t => {
  const record = { id: 987654321012, title: ' 제목 ', labels: ['Web', '  가 ', 'api'], start_date: '2027-01-01' };
  const { url, requests } = await withServer(t, (_, res) => json(res, { ok: true, data: { id: record.id, reminder: null } }));
  const home = makeHome(t);
  setUrl(home, url);
  const file = originalFile(home, 'task', record);
  const r = await runWs(['edit-task', String(record.id), '--expect-file', file, '--label', '가', '--title', '수정', '--due', '',
    '--remind-at', 'none', '--expect-remind-at', 'none'], { home });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(requests.map(r => r.body), [
    { op: 'task_edit_fields', task_id: '987654321012', labels: ['가'], expect_labels: record.labels, title: '수정', expect_title: record.title,
      due_date: '', expect_start_date: record.start_date, expect_due_date: null, remind_at: 'none', expect_remind_at: null },
  ]);
});

test('판단에 쓴 get 결과와 명시한 원문이 있으면 다시 읽지 않고 422로 끝낸다', async t => {
  const { url, requests } = await withServer(t, (_, res) => {
    res.writeHead(422);
    res.end(JSON.stringify({ ok: false, message: '다른 곳에서 바뀌었습니다.' }));
  });
  const home = makeHome(t);
  setUrl(home, url);
  const file = join(home, 'get.json');
  const original = join(home, 'body.txt');
  writeFileSync(original, '원문\n');
  const reminder = '2027-01-01T00:00:00.000Z';
  for (const [kind, fields, args, expected] of [
    ['task', { title: '이전' }, ['--title', '수정', '--label', '가', '--body', '수정', '--expect-body-file', original,
      '--remind-at', 'none', '--expect-remind-at', reminder, '--status', 'doing', '--expect-status', 'todo:null'],
    { op: 'task_edit_fields', task_id: '987654321012', title: '수정', expect_title: '이전', labels: ['가'], expect_labels: [],
      replace_body: '수정', expect_body: '원문\n', remind_at: 'none', expect_remind_at: reminder, status: 'doing', expect_status: 'todo:null' }],
    ['project', { org_id: 123456789012, end_date: '2027-01-02' }, ['--org', '', '--end', ''],
    { op: 'project_edit_checked', project_id: '987654321012', org_id: '', expect_org_id: 123456789012, end_date: '', expect_end_date: '2027-01-02', expect_start_date: null }],
  ]) {
    writeFileSync(file, JSON.stringify({ kind, record: { id: 987654321012, ...fields }, untrusted_text: { body: '사본' } }));
    const r = await runWs(['edit-' + kind, '987654321012', ...args, '--expect-file', file], { home });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /다른 곳에서 바뀌었습니다/);
    assert.deepEqual(requests.at(-1).body, expected);
  }
  assert.equal(requests.length, 2);
});

test('원본 파일·비교값이 없거나 대상이 다르면 인증 전에 거절하고 실행할 명령을 안내한다', async t => {
  const home = makeHome(t, { cloudflared: 'login' }); // no URL: even reaching base() would exit 2
  const file = originalFile(home, 'task', { id: 8, title: '처음' });
  for (const args of [
    ['edit-task', '7', '--title', 'x', '--expect-file', file],
    ['edit-project', '8', '--title', 'x', '--expect-file', file],
    ['edit-project', '8', '--expect-file', file],
    ['edit-task', '8', '--title', 'x', '--expect-remind-at', 'none'],
  ]) assert.equal((await runWs(args, { home })).code, 1);
  for (const [kind, flag, value] of [
    ['task', '--title', '새 제목'], ['task', '--label', '개발'], ['task', '--due', ''], ['task', '--start', ''],
    ['task', '--status', 'done'], ['task', '--assignee', '담당'],
    ['project', '--title', '제목'], ['project', '--status', 'hold'], ['project', '--org', ''], ['project', '--end', ''],
  ]) {
    const r = await runWs(['edit-' + kind, '8', flag, value], { home });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^ws: 처음 읽은 파일이 있으면 --expect-file .*다시 실행하세요\. 파일이 없을 때만 새로 읽으세요\./);
    assert.ok(r.stderr.includes(`ws get ${kind} 8 > 조회본.json`), r.stderr);
    assert.ok(r.stderr.includes(`ws edit-${kind} 8 ${flag} `), r.stderr);
    assert.ok(r.stderr.trimEnd().endsWith(' --expect-file 조회본.json'), r.stderr);
  }
  const mixed = await runWs(['edit-task', '8', '--title', "a'b $x", '--due', '', '--remind-at', 'due'], { home });
  assert.equal(mixed.code, 1);
  assert.match(mixed.stderr, /ws reminders --task 8 --all/);
  assert.ok(mixed.stderr.includes("ws edit-task 8 --title 'a'\\''b $x' --due '' --remind-at due --expect-file 조회본.json --expect-remind-at"), mixed.stderr);
  const reminder = await runWs(['edit-task', '8', '--expect-file', file, '--remind-at', 'none'], { home });
  assert.equal(reminder.code, 1);
  assert.match(reminder.stderr, /--expect-remind-at/);
});

test('이전 서버의 op 목록이 오면 ws 화면을 안내하고 이전 명령으로 재시도하지 않는다', async t => {
  const { url, requests } = await withServer(t, (_, res) => {
    res.writeHead(422);
    res.end(JSON.stringify({ ok: false, message: 'op는 search, get, project_edit, task_edit, milestone_edit 중 하나입니다.' }));
  });
  const home = makeHome(t);
  setUrl(home, url);
  for (const kind of ['task', 'project']) {
    const file = originalFile(home, kind, { id: 8, title: '처음' });
    const r = await runWs(['edit-' + kind, '8', '--title', '새 제목', '--expect-file', file], { home });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /이전 버전.*ws 화면/);
  }
  assert.deepEqual(requests.map(r => r.body.op), ['task_edit_fields', 'project_edit_checked']);
});

for (const [kind, field, flag, original, changed, next] of [
  ['task', 'body', '--body', ' 원문\r\n', '다른 본문', '수정'],
  ['task', 'labels', '--label', ['Web', 'API'], ['API', 'web'], '기획'],
  ['task', 'title', '--title', '처음', '다른 제목', '수정'],
  ['task', 'due_date', '--due', '2027-01-01', '2027-01-02', '2027-01-03'],
  ['task', 'assignee', '--assignee', ' 가, 나 ', '가', '나'],
  ['project', 'title', '--title', '처음', '다른 제목', '수정'],
  ['project', 'status', '--status', 'active', 'hold', 'done'],
  ['project', 'org_id', '--org', 4, 5, '6'],
  ['project', 'end_date', '--end', '2027-01-01', '2027-01-02', '2027-01-03'],
  ['task', 'remind_at', '--remind-at', '2027-01-01T00:00:00Z', '2027-01-02T00:00:00Z', 'none'],
]) test(`${kind} 조회 뒤 ${field} 변경 시 처음 읽은 값으로 한 번만 저장을 요청한다`, async t => {
  let current = original;
  const { url, requests } = await withServer(t, ({ body }, res) => {
    if (body.op === 'reminders') return json(res, { ok: true, data: { reminders: [{ task_id: 8, remind_at: current }] } });
    if (body.op === 'get') return json(res, { ok: true, data: field === 'body'
      ? { kind, record: { id: 8 }, untrusted_text: { body: current } }
      : { kind, record: { id: 8, [field]: current } } });
    if (JSON.stringify(body['expect_' + field]) === JSON.stringify(current)) return json(res, { ok: true, data: {} });
    res.writeHead(422);
    res.end(JSON.stringify({ ok: false, message: '다른 곳에서 먼저 바뀌었습니다.' }));
  });
  const home = makeHome(t);
  setUrl(home, url);
  const reminder = field === 'remind_at';
  const read = await runWs(reminder ? ['reminders', '--task', '8', '--all'] : ['get', kind, '8'], { home });
  assert.equal(read.code, 0, read.stderr);
  const file = join(home, '원본.json');
  writeFileSync(file, read.stdout);
  const expected = reminder ? ['--expect-remind-at', JSON.parse(read.stdout).reminders[0].remind_at] : ['--expect-file', file];
  current = changed;
  const r = await runWs(['edit-' + kind, '8', flag, next, ...expected], { home });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /먼저 바뀌었습니다/);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].body['expect_' + field], original);
});
