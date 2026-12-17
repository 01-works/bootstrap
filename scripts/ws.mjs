#!/usr/bin/env node
// ws: workspace 기록을 다른 기기에서 찾고 남기는 CLI. 서버 쪽 API·권한은 workspace 저장소 docs/workspace/cli.md.
// workspace 주소는 공개 저장소에 두지 않고, 사람이 `ws login <주소>`로 이 기기에 한 번 저장한다(~/.config/ws/url).
// 인증은 이 기기에서 Cloudflare Access에 로그인한 사람의 토큰(`cloudflared access token`)이다. 패키지 없음, Node 18+.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const CONFIG = join(homedir(), '.config', 'ws', 'url');
const USAGE = `workspace(프로젝트·할 일·계약·공고·거래처)의 기록과 일정을 찾고 남긴다.
  ws search <검색어…>                          제목·거래처 등으로 찾기. 결과의 id가 번호
  ws get <kind> <id>                           kind: project task contract notice org payment milestone
  ws schedule [시작일 [끝일]] [검색어…]          날짜순 업무 일정(마일스톤·할 일 마감·계약·결제·캘린더 일정). 기본 오늘부터 30일
  ws note <프로젝트 번호> <내용…>               프로젝트 메모 끝에 "- YYYY-MM-DD 내용" 한 줄
  ws milestone <프로젝트 번호> "<이름>" <YYYY-MM-DD>
  ws task <프로젝트 번호> "<제목>" [마감일] [--milestone <마일스톤 번호>] [--label <이름>]… [--body <내용>]
  ws edit-task <할 일 번호> [--title <제목>] [--due <날짜>] [--label <이름>]… [--body <내용>]
                                               제목·마감일(""는 지움)·라벨 전체·내용 전체를 새 값으로
  ws comment <할 일 번호> <내용…>               할 일에 댓글(진행 기록·수정 메모)
                                               task·edit-task의 --body와 comment의 -는 stdin에서 읽음(마크다운)
  ws style                                     보낼 문구(메일·슬랙·카톡)에 쓸 사용자 말투 안내(workspace 서버의 Hermes 파일)
  ws credits [openai|anthropic] [--usable]     API 키 크레딧 현황 조회(--usable은 잔액 남은 계정만 많은 순)
  ws credits-sync                              stdin의 API 크레딧 현황 JSON을 workspace(설정 › AI › 사용량)에 반영
날짜는 YYYY-MM-DD.
결과는 stdout의 JSON. 실패는 stderr 한 줄과 종료 코드 1, 사람이 로그인해야 하면 2.
  ws login <workspace 주소>                    사람이 기기마다 한 번(세션이 끝나면 다시) 브라우저로 로그인`;
const fail = (message, code = 1) => { process.stderr.write(`ws: ${message}\n`); process.exit(code); };
// Exit 2: only a person can fix it (a browser sign-in), so an agent asks the user instead of retrying.
const LOGIN = '로그인이 필요합니다. 사람이 이 기기에서 `ws login <workspace 주소>`를 실행해 브라우저로 로그인해야 합니다.';

function base() {
  let url = '';
  try { url = readFileSync(CONFIG, 'utf8').trim(); } catch { /* not set */ }
  if (!url) fail(LOGIN, 2);
  return url.replace(/\/+$/, '');
}

function login(url) {
  url = url?.replace(/\/+$/, '');
  if (!/^https:\/\/[^\s/]+$/.test(url ?? '')) fail('ws login https://<workspace 주소> (경로 없이)');
  const r = spawnSync('cloudflared', ['access', 'login', '--quiet', url], { stdio: 'inherit' }); // --quiet: no JWT on screen
  if (r.error?.code === 'ENOENT') fail('cloudflared가 없습니다(brew install cloudflared).');
  if (r.status !== 0) fail('로그인하지 못했습니다.');
  mkdirSync(dirname(CONFIG), { recursive: true });
  writeFileSync(CONFIG, `${url}\n`);
  process.stdout.write(`로그인했습니다. 주소는 ${CONFIG}에 저장했습니다.\n`);
  process.exit(0);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Options after the positional arguments, one `--name value` pair at a time from the left (so a value may look like
// an option), and the arguments left over. A named option with no value, or an empty one, is a usage error
// (`--due ""` is allowed: it clears the date). A name in `many` may repeat and collects a list.
function options(rest, names, usage, many = []) {
  const opts = {}; const left = [];
  for (let i = 0; i < rest.length; i += 1) {
    const name = rest[i];
    if (!names.includes(name)) { left.push(name); continue; }
    const value = rest[i += 1];
    if (value === undefined || (value === '' && name !== '--due')) fail(usage);
    if (many.includes(name)) (opts[name.slice(2)] ??= []).push(value);
    else opts[name.slice(2)] = value;
  }
  return { opts, left };
}
// `--body -`: markdown with quotes and newlines, from a pipe or heredoc. An empty body is refused before any write.
function bodyOf(v, usage) {
  if (v === undefined) return undefined;
  const text = v === '-' ? readFileSync(0, 'utf8') : v;
  if (!text.trim()) fail(`내용이 비었습니다. ${usage}`);
  return text;
}
function request(cmd, args) {
  switch (cmd) {
    case 'login':
      return login(args[0]);
    case 'search':
      if (!args.length) fail('검색어를 적어 주세요.');
      return { op: 'search', query: args.join(' ') };
    case 'get':
      if (args.length !== 2) fail('ws get <kind> <id>');
      return { op: 'get', kind: args[0], id: /^\d+$/.test(args[1]) ? Number(args[1]) : args[1] };
    case 'note':
      if (args.length < 2) fail('ws note <프로젝트 번호> <내용…>');
      return { op: 'note', project_id: args[0], text: args.slice(1).join(' ') };
    case 'milestone':
      if (args.length !== 3) fail('ws milestone <프로젝트 번호> <이름> <YYYY-MM-DD> (이름에 공백이 있으면 따옴표로)');
      return { op: 'milestone', project_id: args[0], title: args[1], date: args[2] };
    case 'schedule': {
      // Up to two leading dates, then the query: in `ws schedule 납품 2026-12-18` the date is part of the query.
      const dates = [];
      while (dates.length < 2 && DAY.test(args[0] ?? '')) dates.push(args.shift());
      const [from, to] = dates;
      const query = args.join(' ');
      return { op: 'schedule', ...(from ? { from } : {}), ...(to ? { to } : {}), ...(query ? { query } : {}) };
    }
    case 'task': {
      const usage = 'ws task <프로젝트 번호> "<제목>" [YYYY-MM-DD] [--milestone <번호>] [--label <이름>]… [--body <내용 또는 ->] (제목에 공백이 있으면 따옴표로)';
      const { opts, left } = options(args.slice(2), ['--milestone', '--label', '--body'], usage, ['--label']); // after the title, so a title may be anything
      const milestone = opts.milestone;
      const labels = opts.label;
      const body = bodyOf(opts.body, usage);
      args = [...args.slice(0, 2), ...left];
      if (args.length < 2 || args.length > 3) fail(usage);
      return { op: 'task', project_id: args[0], title: args[1], ...(args[2] ? { due_date: args[2] } : {}), ...(milestone ? { milestone_id: milestone } : {}), ...(labels ? { labels } : {}), ...(body ? { body } : {}) };
    }
    case 'edit-task': {
      const usage = 'ws edit-task <할 일 번호> [--title <제목>] [--due <YYYY-MM-DD 또는 "">] [--label <이름>]… [--body <내용 또는 ->] (라벨은 전체를 바꿈)';
      const { opts, left } = options(args.slice(1), ['--title', '--due', '--label', '--body'], usage, ['--label']);
      const { title, due, label: labels } = opts;
      if (args.length < 1 || left.length || [title, due, labels, opts.body].every((v) => v === undefined)) fail(usage); // before stdin is read
      const body = bodyOf(opts.body, usage);
      return { op: 'task_edit', task_id: args[0], ...(title ? { title } : {}), ...(due !== undefined ? { due_date: due } : {}), ...(labels ? { labels } : {}), ...(body ? { replace_body: body } : {}) };
    }
    case 'style':
      if (args.length) fail('ws style');
      return { op: 'style' };
    case 'credits': {
      const usage = 'ws credits [openai|anthropic] [--usable]';
      let provider; let usable = false;
      for (const a of args) {
        if (a === '--usable') usable = true;
        else if (!provider && /^(openai|anthropic)$/i.test(a)) provider = a.toLowerCase();
        else fail(usage);
      }
      return { op: 'credits', ...(provider ? { provider } : {}), ...(usable ? { usable: true } : {}) };
    }
    case 'credits-sync': {
      if (args.length) fail('ws credits-sync (stdin으로 JSON 전달)');
      let snapshot;
      try { snapshot = JSON.parse(readFileSync(0, 'utf8')); } catch { fail('stdin에서 유효한 JSON을 읽지 못했습니다.'); }
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) fail('크레딧 현황 JSON 객체가 필요합니다.');
      return { op: 'credits_sync', snapshot };
    }
    case 'comment': {
      const usage = 'ws comment <할 일 번호> <내용 또는 ->';
      // `--body -` from task habits would be posted as text; a comment that only starts with dashes (`---`, `--x y`) is fine.
      if (args.length < 2 || args[0].startsWith('-') || /^--[a-z][a-z-]*$/i.test(args[1])) fail(usage);
      return { op: 'comment', task_id: args[0], text: bodyOf(args[1] === '-' && args.length === 2 ? '-' : args.slice(1).join(' '), usage) };
    }
    default: {
      const help = cmd === 'help' || cmd === '--help' || cmd === undefined;
      (help ? process.stdout : process.stderr).write(`${USAGE}\n`);
      process.exit(help ? 0 : 1);
    }
  }
}

function token(url) {
  const r = spawnSync('cloudflared', ['access', 'token', `-app=${url}`], { encoding: 'utf8', timeout: 15_000 });
  if (r.error?.code === 'ENOENT') fail(`cloudflared가 없습니다(brew install cloudflared). ${LOGIN}`, 2);
  const t = r.status === 0 ? r.stdout.trim() : '';
  if (!t) fail(LOGIN, 2);
  return t;
}

const [cmd, ...rest] = process.argv.slice(2);
const body = request(cmd, rest);
const url = base();
const res = await fetch(`${url}/api/cli`, {
  method: 'POST', redirect: 'manual',
  headers: { 'cf-access-token': token(url), 'content-type': 'application/json', 'x-workspace-cli': '1' },
  body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
}).catch((e) => fail(`연결하지 못했습니다: ${e.cause?.code ?? e.message}`));
// Access answers an ended session with a redirect to its login page, the app with 401.
if ((res.status >= 300 && res.status < 400) || res.status === 401) fail(LOGIN, 2);
const text = await res.text();
let out;
try { out = JSON.parse(text); } catch { fail(res.status === 403 ? '이 계정은 workspace 관리자가 아닙니다(403).' : `응답을 읽지 못했습니다(${res.status}).`); }
if (!out?.ok) fail(out?.message ?? `실패했습니다(${res.status}).`);
process.stdout.write(`${JSON.stringify(out.data, null, 2)}\n`);
