#!/usr/bin/env node
// ws: workspace 기록을 다른 기기에서 찾고 남기는 CLI. 서버 쪽 API·권한은 workspace 저장소 docs/workspace/cli.md.
// workspace 주소는 공개 저장소에 두지 않고, 사람이 `ws login <주소>`로 이 기기에 한 번 저장한다(~/.config/ws/url).
// 인증은 이 기기에서 Cloudflare Access에 로그인한 사람의 토큰(`cloudflared access token`)이다. 패키지 없음, Node 18+.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const CONFIG = join(homedir(), '.config', 'ws', 'url');
const USAGE = `workspace(프로젝트·할 일·계약·공고·거래처)의 기록과 일정을 찾고 남긴다.
  ws search <검색어…> [--limit <1~30>] [--kinds notice,project,contract,task,org]
                                               종류별 기본 8건. truncated에 표시된 목록은 일부만 반환됨. 결과의 id가 번호
  ws get <kind> <id> [--contacts]              연락처는 org만. kind: project task contract notice org payment milestone
  ws tasks [--due today|week|YYYY-MM-DD] [--project <번호|none>] [--assignee <이름>] [--status open|all|todo|doing|done|canceled] [--limit <건수>]
                                               할 일 목록(기본 열린 할 일, 50건까지). --due week는 오늘+7일
  ws contracts renewal|overdue                갱신 판단·연체 수금의 계약 번호, 사유, 기한(계약별 가장 이른 날)
  ws schedule [시작일 [끝일]] [검색어…] [--work] 날짜순 업무 일정(마일스톤·할 일 마감·계약·결제·캘린더 일정). 기본 오늘부터 30일
                                               --work는 Google 캘린더 일정을 빼고 업무 항목만
  ws project "<이름>" [--org <거래처 번호>] [--status proposal|active|hold|done|dropped] [--start <날짜>] [--end <날짜>]
                                               이름만 주면 거래처 없이 제안 중으로 생성. 같은 이름은 기존 번호를 확인
  edit-project·edit-task 공통: --expect-file <처음 읽은 ws get 결과 JSON 파일>
                                               제목·기간·라벨·거래처는 파일 필수. 담당·상태(할 일)·본문은 항목별 원문 옵션도 가능
  ws edit-project <번호> --expect-file <원본.json> [--title <이름>] [--org <거래처 번호>] [--status <상태>] [--start <날짜>] [--end <날짜>]
                                               상태는 project와 같음. 거래처·시작일·종료일은 ""로 지움
  ws note <프로젝트 번호> <내용…>               프로젝트 메모 끝에 "- YYYY-MM-DD 내용" 한 줄
  ws edit-milestone <번호> --date <새 날짜> --expect <원래 날짜>
  ws edit-milestone <번호> --done-on <완료일|none> --expect <원래 완료일|none>
                                               ws get milestone의 date 또는 done_on 사용. 날짜는 YYYY-MM-DD, none은 미완료.
                                               Google 일정 내보내기가 켜져 있으면 Google 일정도 바뀔 수 있습니다.
  ws milestone <프로젝트 번호> "<이름>" <YYYY-MM-DD>
  ws task <프로젝트 번호|none> "<제목>" [마감일] [--start <날짜>] [--milestone <마일스톤 번호>] [--label <이름>]… [--body <내용>] [--remind-at <시각>]
                                               ws task none "<제목>"은 프로젝트 없이 생성(마일스톤 불가). ws tasks --project none으로 조회
  ws edit-task <할 일 번호> [--expect-file <원본.json>] [--assignee <이름> [--expect-assignee <원래 담당>]] [--title <제목>] [--start <날짜>] [--due <날짜>] [--label <이름>]… [--status todo|doing|done|canceled] [--body <내용> [--expect-body-file <원문 파일>]] [--remind-at <시각> --expect-remind-at <UTC|none>]
                                               제목·시작일과 마감일(""는 지움)·라벨 전체·상태·내용 전체·알림을 새 값으로
                                               --assignee: 이 할 일을 볼 수 있는 활성 계정 한 명의 정확한 이름. 배정 시 화면 알림 가능.
                                               --expect-assignee: ws get task의 record.assignee 또는 ws tasks의 assignee 전체. null이면 "". 충돌 시 전체 편집 취소.
                                               --expect-status: ws get task의 record.status_value 또는 ws tasks에서 읽은 status_value. 충돌하면 전체 변경 취소
                                               --expect-body-file: 편집에 쓴 원문 그대로(끝 개행 포함). 원문이 달라지면 저장 거절
                                               --remind-at: 이 계정에만 보이는 1회 알림(workspace 화면의 알림, 누르면 할 일로).
                                               "YYYY-MM-DD HH:MM"(한국 시간), YYYY-MM-DD(그날 09:00), due(마감일 09:00),
                                               due-1d(마감 하루 전 09:00), ""·none(해제). 마감일과 별개, 마감 없어도 됨
                                               --expect-remind-at: ws reminders --task <번호> --all의 remind_at(UTC), 없으면 none
  ws reminders [--all] [--task <할 일 번호>]    내 할 일 알림(기본 아직 안 온 것, 빠른 순). --all은 지난 것도
  ws comment <할 일 번호> <내용…>               할 일에 댓글(진행 기록·수정 메모)
                                               task·edit-task의 --body와 comment의 -는 stdin에서 읽음(마크다운)
  ws estimating                                견적 산정 공통 기준
  ws relations                                 프로젝트 별칭·연관관계 기준
  ws profile                                   회사 공개 업무 프로필 요약
  ws style                                     보낼 문구(메일·슬랙·카톡)에 쓸 사용자 말투 안내(workspace 서버의 Hermes 파일)
  ws credits [--provider openai|anthropic] [--usable]
                                               AI API 키별 크레딧(예산·사용·추정 잔액, 마지막 동기화 시각). 키 값은 없음
                                               --usable은 조회 오류 없이 잔액이 남은 키만 잔액 큰 순으로
  ws credits-sync                              stdin의 API 크레딧 현황 JSON을 workspace(설정 › AI › 사용량)에 반영(scripts/api-credits.py가 씀)
  ws drive-upload --account <Drive 계정 이메일> --to "<폴더/경로>" [--dry-run] <파일 또는 폴더…>
                                               workspace에 연결된 Drive 계정의 내 드라이브 비공개 폴더로 큰 파일을 나눠 올림.
                                               최대 1000개, 폴더 안의 숨김 파일·하위 폴더·심볼릭 링크 제외. 직접 지정한 링크는 거절.
                                               같은 이름·내용이 이미 있으면 건너뛰고, 끊기면 같은 명령을 다시 실행해 이어 올림.
                                               --dry-run은 계정·폴더·용량·파일 상태만 확인(아무것도 만들거나 올리지 않음)
  ws quote list [--project <번호>] [--org <번호>] [--status draft|sent|accepted|canceled]
                                               견적 목록(관리자). 제안가(공급가액)와 연결 계약(체결가)
  ws quote get <견적 번호>                     견적 하나, 입력 JSON(input, 합계는 input.quote.totals), 수정 번호(revision)
  ws quote create <프로젝트 번호> <JSON 파일 또는 ->
  ws quote edit <견적 번호> <JSON 파일 또는 -> --revision <번호>
                                               초안 전체를 바꿈(get이 준 revision일 때만). 발송 뒤에는 copy로 새 버전
                                               입력은 quote-sheet 형식. quote.totals가 있으면 서버 계산과 같아야 저장
  ws quote copy <견적 번호>                    같은 견적의 다음 버전 초안(내용만, 상태·계약·메모는 비움)
  ws quote status <견적 번호> sent --revision <번호>
                                               발송 표시(get·render가 준 revision일 때만)
  ws quote status <견적 번호> accepted [--contract <계약 번호>]
                                               체결. --contract는 체결가로 쓸 같은 프로젝트·거래처의 수주 계약
  ws quote status <견적 번호> canceled          취소(연결 계약은 풀림)
  ws quote render <견적 번호> [--out <폴더>] [--force]
                                               서버에서 견적서(부록 포함) PDF 한 파일을 만들어 폴더(기본 현재 폴더)에 저장.
                                               같은 이름 파일은 --force일 때만 바꿈. 검사에 걸리면 저장하고 종료 코드 1
  ws portfolio get                             회사 포트폴리오(관리자). 장마다 이름·at(고칠 곳)·내용, revision, 공개 링크가 최신인지, edits 형식(help)
  ws portfolio edit <edits JSON 파일 또는 -> --revision <번호> [--publish]
                                               모두 적용하거나 모두 적용하지 않음. 바뀐 곳의 전/후를 보임. --publish면 공개 링크까지
  ws portfolio publish --revision <번호>       저장된 내용을 게시(고객 링크가 켜져 있을 때만)
  ws portfolio history                         최근 저장마다 바뀐 곳과 revision
  ws portfolio undo <revision…>                고른 저장만 되돌림. 그 뒤 같은 곳이 바뀌었으면 되돌리지 않음. 게시는 get으로 확인한 뒤 publish로
  ws portfolio preview <장 id> --out <파일.jpg> [--edits <JSON 파일 또는 ->]
                                               한 장을 그림으로 저장(edits는 저장하지 않고 그려 봄). 있는 파일은 바꾸지 않음
  ws portfolio upload <사진 파일>               사진(JPG·PNG·WebP·GIF, 20MB)을 올려 사진 칸에 넣을 값을 받음
날짜는 YYYY-MM-DD.
결과는 stdout의 JSON(파이프면 들여쓰기 없는 한 줄, 터미널이면 보기 좋게). 레코드 번호가 있는 결과에는
workspace 웹 링크(web_url)가 붙는다. 실패는 stderr 안내와 종료 코드 1, 사람이 로그인해야 하면 2.
  ws login <workspace 주소>                    사람이 기기마다 한 번(세션이 끝나면 다시) 브라우저로 로그인`;
const fail = (message, code = 1) => { process.stderr.write(`ws: ${message}\n`); process.exit(code); };
// Exit 2: only a person can fix it (a browser sign-in), so an agent asks the user instead of retrying.
const LOGIN = '로그인이 필요합니다. 사람이 이 기기에서 `ws login <workspace 주소>`를 실행해 브라우저로 로그인해야 합니다.';
const envMs = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const TOKEN_TIMEOUT = envMs('WS_CLOUDFLARED_TIMEOUT_MS', 15_000);
const HTTP_TIMEOUT = envMs('WS_HTTP_TIMEOUT_MS', 30_000);
const EDIT_OPS = new Map([['task_edit', 'task_edit_fields'], ['project_edit', 'project_edit_checked']]);
const WRITE_OPS = new Set([...EDIT_OPS.keys(), 'project', 'note', 'milestone', 'milestone_edit', 'task', 'comment', 'credits_sync', 'quote_create', 'quote_edit', 'quote_copy', 'quote_status',
  'portfolio_edit', 'portfolio_publish', 'portfolio_undo', 'portfolio_upload']);
const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'canceled'];
// What `ws quote status` may move a quote to: a quote is a draft only when made (create, copy).
const QUOTE_MOVES = ['sent', 'accepted', 'canceled'];
// A quote's PDFs are printed in Chrome on the server: a longer wait than other requests.
const RENDER_TIMEOUT = envMs('WS_RENDER_TIMEOUT_MS', 120_000);
// 포트폴리오 waits for Chrome too: the public page, or a slide drawn.
const SLOW_OPS = new Set(['quote_render', 'portfolio_edit', 'portfolio_publish', 'portfolio_undo', 'portfolio_preview', 'portfolio_upload']);
const PICTURE_MAX = 20 * 1024 * 1024;
const TASK_STATUSES = ['todo', 'doing', 'done', 'canceled'];
const TASK_FILTERS = ['open', 'all', ...TASK_STATUSES];
const URL_MODULE = { project: 'projects', task: 'tasks', contract: 'contracts', notice: 'notices', org: 'orgs' };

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
const localDay = (offset = 0) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Options after the positional arguments, one `--name value` pair at a time from the left (so a value may look like
// an option), and the arguments left over. A named option with no value, or an empty one, is a usage error
// (empty dates, reminders and project orgs clear the field). A name in `many` may repeat and collects a list.
function options(rest, names, usage, many = []) {
  const opts = {}; const left = [];
  for (let i = 0; i < rest.length; i += 1) {
    const name = rest[i];
    if (!names.includes(name)) { left.push(name); continue; }
    const value = rest[i += 1];
    if (value === undefined || (value === '' && !['--start', '--end', '--org', '--due', '--remind-at', '--expect-assignee'].includes(name))) fail(usage);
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
// credits-sync: the server replaces the whole snapshot, so only a complete one goes out. Every field is checked by name
// and value, so nothing but an account name ([A-Z0-9_]) is free text and a pasted key cannot travel in it.
const hasOnly = (v, names) => !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === names.length && names.every((name) => Object.hasOwn(v, name));
const isStamp = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v)
  && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v.replace('Z', '.000Z');
// At most 1e9 USD an account and 100 accounts (MAX_ACCOUNTS in the server's ai-credits.ts): every amount and total, up to
// 1e11, then keeps its cents as a double. The limit applies to the double that is sent, so 1000000000.0000000001 is 1e9
// and passes. scripts/api-credits.py has the same limits.
const isUsd = (v) => typeof v === 'number' && v >= 0 && v <= 1e9;
// The server keeps status as sent and each amount as Math.round(n * 100) / 100 (ai-credits.ts), so status must follow from
// the stored cents: none left, at most min($20, 10% of the budget), or more. Integer cents avoid 0.7 / 10 < 0.07.
// status_of in scripts/api-credits.py is the same rule.
function creditStatus(remaining, budget) {
  const left = Math.round(remaining * 100);
  if (left === 0) return '소진 추정';
  return left <= 2000 && left * 10 <= Math.round(budget * 100) ? '잔액 적음' : 'OK';
}
function isCreditAccount(a) {
  if (!hasOnly(a, ['secretName', 'provider', 'label', 'since', 'budgetUsd', 'usedUsd', 'remainingUsd', 'status', 'error'])) return false;
  const [, tag, label] = (typeof a.secretName === 'string' && /^(GPT|ANTHROPIC)_ADMIN_KEY_([A-Z0-9_]{1,60})$/.exec(a.secretName)) || [];
  return !!tag && a.provider === (tag === 'GPT' ? 'OpenAI' : 'Anthropic') && a.label === label
    && typeof a.since === 'string' && isStamp(`${a.since}T00:00:00Z`)
    && [a.budgetUsd, a.usedUsd, a.remainingUsd].every(isUsd)
    // Spent or over budget leaves exactly 0; otherwise a positive balance off by float error only, never a cent.
    && (a.usedUsd >= a.budgetUsd ? a.remainingUsd === 0
      : a.remainingUsd > 0 && Math.abs(a.remainingUsd - (a.budgetUsd - a.usedUsd)) < 1e-6)
    && a.status === creditStatus(a.remainingUsd, a.budgetUsd) && a.error === null;
}
function isCreditsSnapshot(s) {
  return hasOnly(s, ['checkedAt', 'accounts']) && isStamp(s.checkedAt)
    && Array.isArray(s.accounts) && s.accounts.length > 0 && s.accounts.length <= 100 && s.accounts.every(isCreditAccount)
    && new Set(s.accounts.map((a) => a.secretName)).size === s.accounts.length;
}
const ID = /^[1-9]\d{0,11}$/;
/** A quote file (or `-`, stdin) parsed here, so a broken file fails before any request. */
function quoteFile(path, usage) {
  if (!path) fail(usage);
  let text;
  try { text = readFileSync(path === '-' ? 0 : path, 'utf8'); }
  catch { fail('JSON 파일을 읽지 못했습니다. 내용은 표준 입력(-)으로 보내거나 파일 경로를 지정하세요.'); }
  if (!text.trim()) fail('JSON 입력이 비었습니다.');
  try { return JSON.parse(text); } catch (e) {
    // Node may quote the input. Keep only a trailing line and column.
    const at = /\(line (\d+) column (\d+)\)$/.exec(e.message);
    fail(at ? `JSON이 아닙니다. ${at[1]}줄 ${at[2]}칸을 확인하세요.` : 'JSON이 아닙니다. jq empty <파일>로 오류 위치를 확인하세요.');
  }
}
function quoteRequest(sub, args) {
  const usage = {
    list: 'ws quote list [--project <번호>] [--org <번호>] [--status draft|sent|accepted|canceled]',
    get: 'ws quote get <견적 번호>',
    create: 'ws quote create <프로젝트 번호> <JSON 파일 또는 ->',
    edit: 'ws quote edit <견적 번호> <JSON 파일 또는 -> --revision <번호>',
    copy: 'ws quote copy <견적 번호>',
    status: 'ws quote status <견적 번호> sent --revision <번호> | accepted [--contract <계약 번호>] | canceled',
    render: 'ws quote render <견적 번호> [--out <폴더>] [--force]',
  }[sub];
  if (!usage) fail('ws quote list|get|create|edit|copy|status|render (ws help)');
  switch (sub) {
    case 'list': {
      const { opts, left } = options(args, ['--project', '--org', '--status'], usage);
      if (left.length || [opts.project, opts.org].some((v) => v !== undefined && !ID.test(v)) || (opts.status !== undefined && !QUOTE_STATUSES.includes(opts.status))) fail(usage);
      return { op: 'quote_list', ...(opts.project ? { project_id: opts.project } : {}), ...(opts.org ? { org_id: opts.org } : {}), ...(opts.status ? { status: opts.status } : {}) };
    }
    case 'get':
    case 'copy':
      if (args.length !== 1 || !ID.test(args[0])) fail(usage);
      return { op: `quote_${sub}`, id: args[0] };
    case 'create':
      if (args.length !== 2 || !ID.test(args[0])) fail(usage);
      return { op: 'quote_create', project_id: args[0], quote: quoteFile(args[1], usage) };
    case 'edit': {
      const { opts, left } = options(args, ['--revision'], usage);
      if (left.length !== 2 || !ID.test(left[0]) || !ID.test(opts.revision ?? '')) fail(usage);
      return { op: 'quote_edit', id: left[0], revision: opts.revision, quote: quoteFile(left[1], usage) };
    }
    case 'status': {
      const { opts, left } = options(args, ['--contract', '--revision'], usage);
      const [id, status] = left;
      if (left.length !== 2 || !ID.test(id) || !QUOTE_MOVES.includes(status)) fail(usage);
      if (status === 'sent' ? !ID.test(opts.revision ?? '') || opts.contract !== undefined : opts.revision !== undefined) fail(usage);
      if (opts.contract !== undefined && (status !== 'accepted' || !ID.test(opts.contract))) fail(usage);
      return { op: 'quote_status', id, status, ...(opts.revision ? { revision: opts.revision } : {}), ...(opts.contract ? { contract_id: opts.contract } : {}) };
    }
    default: {
      const force = args.includes('--force');
      const { opts, left } = options(args.filter((a) => a !== '--force'), ['--out'], usage);
      if (left.length !== 1 || !ID.test(left[0])) fail(usage);
      const out = resolve(opts.out ?? '.');
      // stat, not lstat: a linked folder (macOS /tmp, /var) is a folder too.
      let dir;
      try { dir = statSync(out).isDirectory(); } catch (e) { fail(e.code === 'ENOENT' ? `폴더가 없습니다: ${out}` : `출력 폴더를 확인하지 못했습니다: ${out} (${e.code ?? e.message})`); }
      if (!dir) fail(`--out은 폴더여야 합니다: ${out}`);
      return { op: 'quote_render', id: left[0], out, force };
    }
  }
}

function portfolioRequest(sub, args) {
  const usage = {
    get: 'ws portfolio get',
    history: 'ws portfolio history',
    edit: 'ws portfolio edit <edits JSON 파일 또는 -> --revision <번호> [--publish]',
    publish: 'ws portfolio publish --revision <번호>',
    undo: 'ws portfolio undo <revision…>',
    preview: 'ws portfolio preview <장 id> --out <파일.jpg> [--edits <JSON 파일 또는 ->]',
    upload: 'ws portfolio upload <사진 파일>',
  }[sub];
  if (!usage) fail('ws portfolio get|edit|publish|history|undo|preview|upload (ws help)');
  // Not undo: it names no current revision, so publishing with it could make public a save nobody looked at.
  const publish = sub === 'edit' && args.includes('--publish');
  const { opts, left } = options(publish ? args.filter((a) => a !== '--publish') : args, { edit: ['--revision'], publish: ['--revision'], preview: ['--out', '--edits'] }[sub] ?? [], usage);
  if (left.some((a) => a.startsWith('--'))) fail(usage);
  const count = { get: 0, history: 0, publish: 0, edit: 1, preview: 1, upload: 1 }[sub];
  if (count === undefined ? !left.length || !left.every((n) => ID.test(n)) : left.length !== count) fail(usage);
  if ((sub === 'edit' || sub === 'publish') && !ID.test(opts.revision ?? '')) fail(usage);
  const op = `portfolio_${sub}`; const more = publish ? { publish: true } : {};
  switch (sub) {
    case 'edit': return { op, revision: Number(opts.revision), edits: quoteFile(left[0], usage), ...more };
    case 'publish': return { op, revision: Number(opts.revision) };
    case 'undo': return { op, undo: left.map(Number) };
    case 'preview': {
      if (!opts.out) fail(usage);
      const out = resolve(opts.out);
      if (present(out)) fail(`이미 있는 파일입니다: ${out}`);
      return { op, slide: left[0], ...(opts.edits ? { edits: quoteFile(opts.edits, usage) } : {}), out };
    }
    case 'upload':
      try {
        const info = statSync(left[0]); // before reading: a camera original can be far larger than the server takes
        if (!info.isFile()) fail(`파일이 아닙니다: ${left[0]}`);
        if (info.size > PICTURE_MAX) fail(`사진은 20MB까지 올릴 수 있습니다: ${left[0]}`);
        return { op, bytes: readFileSync(left[0]) };
      } catch (e) { fail(`파일을 읽지 못했습니다: ${left[0]} (${e.code ?? e.message})`); }
    default: return { op };
  }
}
/** The slide the server drew, written as a file; the JSON printed has its path. */
function savePreview({ out }, { jpeg, ...rest }) {
  const bytes = Buffer.from(String(jpeg ?? ''), 'base64');
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) fail('받은 그림이 온전하지 않습니다. 다시 실행해 주세요.');
  try { writeFileSync(out, bytes, { flag: 'wx', mode: 0o600 }); } catch (e) { fail(`그림을 쓰지 못했습니다: ${out} (${e.code ?? e.message})`); }
  return { path: out, ...rest };
}

// quote render: the server's PDFs, checked against their SHA-256 and written as files; the JSON printed has paths,
// not bytes. A name is the server's, reduced to its last path part (never a path the server chose). A new file is
// created only if nothing (not even a dangling link) has that name; --force writes a temporary file beside it and
// renames it over, which replaces a link rather than writing through it. Files are private (0600).
const present = (path) => { try { lstatSync(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
function saveRendered(body, data) {
  const files = Array.isArray(data?.files) ? data.files : [];
  if (!files.length) fail('서버가 PDF를 보내지 않았습니다.');
  const planned = files.map((f) => {
    const name = basename(String(f.name ?? '')).replace(/^\.+/, '');
    const bytes = Buffer.from(String(f.pdf_base64 ?? ''), 'base64');
    if (!name.toLowerCase().endsWith('.pdf') || bytes.subarray(0, 5).toString() !== '%PDF-' || createHash('sha256').update(bytes).digest('hex') !== f.sha256) {
      fail(`받은 PDF가 온전하지 않습니다(${name || '이름 없음'}). 다시 실행해 주세요.`);
    }
    return { kind: f.kind, name, path: join(body.out, name), bytes };
  });
  // Two documents under one name (a folder that ignores case counts) would leave only the second.
  const names = planned.map((f) => f.name.normalize('NFC').toLowerCase());
  if (new Set(names).size !== names.length) fail(`서버가 같은 이름의 PDF를 두 번 보냈습니다: ${planned.map((f) => f.name).join(', ')}. 저장하지 않았습니다.`);
  let taken;
  try { taken = planned.filter((f) => present(f.path)); } catch (e) { fail(`출력 폴더를 확인하지 못했습니다: ${body.out} (${e.code ?? e.message})`); }
  if (taken.length && !body.force) fail(`이미 있는 파일입니다(바꾸려면 --force): ${taken.map((f) => f.path).join(', ')}`);
  const saved = [];
  for (const f of planned) {
    try {
      if (body.force) {
        const temp = join(body.out, `.${f.name}.${process.pid}.tmp`);
        writeFileSync(temp, f.bytes, { flag: 'wx', mode: 0o600 });
        try { renameSync(temp, f.path); } catch (e) { rmSync(temp, { force: true }); throw e; }
      } else writeFileSync(f.path, f.bytes, { flag: 'wx', mode: 0o600 });
    } catch (e) {
      fail(`PDF를 쓰지 못했습니다: ${f.path} (${e.code ?? e.message})${saved.length ? `. 저장된 것: ${saved.join(', ')}` : ''}`);
    }
    saved.push(f.path);
  }
  const { files: _, ...rest } = data;
  return { ...rest, files: planned.map((f) => ({ kind: f.kind, path: f.path, bytes: f.bytes.length })) };
}

// Compare only against the caller's original read, never a fresh read at save time.
function editExpectations(kind, args, opts) {
  const id = args[0];
  const file = opts['expect-file'];
  // Check paths before including them in a retry command: a caller may have pasted the contents.
  let data, originalBody;
  if (file) {
    try { data = JSON.parse(readFileSync(file, 'utf8')); }
    catch { fail('--expect-file에서 ws get 결과를 읽지 못했습니다. 결과를 저장한 파일 경로를 지정하세요.'); }
  }
  if (opts['expect-body-file']) {
    try { originalBody = readFileSync(opts['expect-body-file'], 'utf8'); }
    catch { fail('원문 파일을 읽지 못했습니다. --expect-body-file에 원문을 저장한 파일 경로를 지정하세요.'); }
  }
  const task = kind === 'task';
  const dates = opts.start !== undefined || opts.due !== undefined || opts.end !== undefined;
  const missing = !file && (!task || opts.title || opts.label || dates ||
    (opts.status && !opts['expect-status']) || (opts.assignee && !opts['expect-assignee']) || (opts.body && !opts['expect-body-file']));
  const reminder = opts['remind-at'] !== undefined && !opts['expect-remind-at'];
  if (missing || reminder) {
    const quote = v => /^[\p{L}\p{N}._:/-]+$/u.test(v) ? v : `'${v.replaceAll("'", "'\\''")}'`;
    const steps = [missing
      ? '처음 읽은 파일이 있으면 --expect-file <파일>을 붙여 다시 실행하세요. 파일이 없을 때만 새로 읽으세요.'
      : '편집 원본이 필요합니다.'];
    if (missing) steps.push(`ws get ${kind} ${id} > 조회본.json`);
    if (reminder) steps.push(`remind_at=$(ws reminders --task ${id} --all | jq -er '.reminders | if . == [] then "none" else .[0].remind_at end') && echo "$remind_at"`);
    const retry = [`ws edit-${kind}`, id];
    // Walk validated option pairs: a value can itself look like a flag. Never echo a body to stderr.
    for (let i = 1; i < args.length; i += 2) {
      if (['--expect-file', '--expect-body-file'].includes(args[i]) && args[i + 1] !== opts[args[i].slice(2)]) continue;
      if (args[i] !== '--body') retry.push(args[i], quote(args[i + 1]));
    }
    if (missing) retry.push('--expect-file 조회본.json');
    if (reminder) retry.push('--expect-remind-at "$remind_at"');
    if (opts.body !== undefined) {
      steps.push(`이 할 일의 새 본문을 수정본-${id}.txt에 저장하세요.`);
      retry.push(`--body - < 수정본-${id}.txt`);
    }
    steps.push('원본과 수정 내용을 대조한 뒤 실행하세요.', retry.join(' '));
    fail(steps.join('\n'));
  }
  const record = fieldOf(data ?? {}, 'record');
  if (file && (data?.kind !== kind || String(record?.id) !== id)) fail(`ws get ${kind} ${id} 결과를 확인해 주세요.`);
  const expected = {};
  if (opts.title) {
    if (typeof record.title !== 'string') fail('원래 제목을 읽지 못했습니다.');
    expected.expect_title = record.title;
  }
  if (dates) {
    expected.expect_start_date = record.start_date ?? null;
    if (task) expected.expect_due_date = record.due_date ?? null;
    else expected.expect_end_date = record.end_date ?? null;
  }
  if (opts.org !== undefined) expected.expect_org_id = record.org_id ?? null;
  if (opts.status) {
    expected.expect_status = opts['expect-status'] ?? (task ? record.status_value : record.status);
    if (!expected.expect_status) fail('원래 상태를 읽지 못했습니다.');
  }
  if (opts.label) {
    if (record.labels != null && !Array.isArray(record.labels)) fail('원래 라벨을 읽지 못했습니다.');
    expected.expect_labels = record.labels ?? [];
  }
  if (opts.assignee) expected.expect_assignee = opts['expect-assignee']?.[0] ?? record.assignee ?? '';
  if (opts.body) expected.expect_body = originalBody ?? data.untrusted_text?.body ?? '';
  return expected;
}

function request(cmd, args) {
  switch (cmd) {
    case 'quote':
      return quoteRequest(args[0], args.slice(1));
    case 'portfolio':
      return portfolioRequest(args[0], args.slice(1));
    case 'login':
      return login(args[0]);
    case 'search': {
      const usage = 'ws search <검색어…> [--limit <1~30>] [--kinds notice,project,contract,task,org]';
      const { opts, left } = options(args, ['--limit', '--kinds'], usage);
      if (!left.length) fail('검색어를 적어 주세요.');
      const limit = Number(opts.limit);
      if (opts.limit !== undefined && (!/^\d+$/.test(opts.limit) || limit < 1 || limit > 30)) fail(usage);
      const kinds = opts.kinds?.split(',').map(k => k.trim());
      if (kinds?.some(k => !['notice', 'project', 'contract', 'task', 'org'].includes(k))) fail(usage);
      return { op: 'search', query: left.join(' '), ...(limit ? { limit } : {}), ...(kinds ? { kinds } : {}) };
    }
    case 'get': {
      const contacts = args[0] === 'org' && args.length === 3 && args[2] === '--contacts';
      if (args[1] === '--contacts' || (!contacts && args.length !== 2)) fail('ws get <kind> <id> [--contacts] (org만)');
      return { op: 'get', kind: args[0], id: /^\d+$/.test(args[1]) ? Number(args[1]) : args[1], ...(contacts ? { include_contacts: true } : {}) };
    }
    case 'tasks': {
      const usage = 'ws tasks [--due today|week|YYYY-MM-DD] [--project <번호|none>] [--assignee <이름>] [--status open|all|todo|doing|done|canceled] [--limit <건수>]';
      const { opts, left } = options(args, ['--due', '--project', '--assignee', '--status', '--limit'], usage);
      if (left.length) fail(usage);
      if (opts.status !== undefined && !TASK_FILTERS.includes(opts.status)) fail(usage);
      if (opts.limit !== undefined && (!/^\d+$/.test(opts.limit) || Number(opts.limit) < 1)) fail(usage);
      let dueBy = opts.due;
      if (dueBy === 'today') dueBy = localDay();
      else if (dueBy === 'week') dueBy = localDay(7);
      else if (dueBy !== undefined && !DAY.test(dueBy)) fail(usage);
      return {
        op: 'tasks', ...(opts.status ? { status: opts.status } : {}), ...(dueBy ? { due_by: dueBy } : {}),
        ...(opts.project ? { project_id: opts.project } : {}), ...(opts.assignee ? { assignee: opts.assignee } : {}),
        ...(opts.limit ? { limit: opts.limit } : {}),
      };
    }
    case 'note':
      if (args.length < 2) fail('ws note <프로젝트 번호> <내용…>');
      return { op: 'note', project_id: args[0], text: args.slice(1).join(' ') };
    case 'edit-milestone': {
      const usage = 'ws edit-milestone <번호> (--date <YYYY-MM-DD> | --done-on <YYYY-MM-DD|none>) --expect <원래 날짜|none>';
      const { opts, left } = options(args.slice(1), ['--date', '--done-on', '--expect'], usage);
      const done = opts['done-on'] !== undefined;
      const value = done ? opts['done-on'] : opts.date;
      const valid = (v) => DAY.test(v) || (done && v === 'none');
      if (args.length !== 5 || left.length || !/^[1-9]\d*$/.test(args[0]) || !valid(value) || !valid(opts.expect)) fail(usage);
      return { op: 'milestone_edit', milestone_id: args[0], field: done ? 'done_on' : 'date',
        value: value === 'none' ? '' : value, expect: opts.expect === 'none' ? '' : opts.expect };
    }
    case 'milestone':
      if (args.length !== 3) fail('ws milestone <프로젝트 번호> <이름> <YYYY-MM-DD> (이름에 공백이 있으면 따옴표로)');
      return { op: 'milestone', project_id: args[0], title: args[1], date: args[2] };
    case 'contracts':
      if (args.length !== 1 || !['renewal', 'overdue'].includes(args[0])) fail('ws contracts renewal|overdue');
      return { op: 'contracts', filter: args[0] };
    case 'schedule': {
      // Up to two leading dates, then the query: in `ws schedule 납품 2026-12-18` the date is part of the query.
      args = args.filter((a) => a !== '--work');
      const dates = [];
      while (dates.length < 2 && DAY.test(args[0] ?? '')) dates.push(args.shift());
      const [from, to] = dates;
      const query = args.join(' ');
      return { op: 'schedule', ...(from ? { from } : {}), ...(to ? { to } : {}), ...(query ? { query } : {}) };
    }
    case 'project':
    case 'edit-project': {
      const edit = cmd === 'edit-project';
      const usage = edit ? 'ws edit-project <번호> --expect-file <원본.json> [--title <이름>] [--org <번호>] [--status <상태>] [--start <날짜>] [--end <날짜>]'
        : 'ws project "<이름>" [--org <번호>] [--status <상태>] [--start <날짜>] [--end <날짜>]';
      const names = ['--org', '--status', '--start', '--end'];
      if (edit) names.push('--title', '--expect-file');
      const { opts, left } = options(args.slice(1), names, usage);
      if (left.length || (edit ? !ID.test(args[0]) || !Object.keys(opts).some(k => k !== 'expect-file') : !args[0]?.trim() || args[0].startsWith('--'))) fail(usage);
      if (opts.org && !ID.test(opts.org)) fail(usage);
      if ([opts.start, opts.end].some(v => v && !DAY.test(v))) fail(usage);
      return { ...(edit ? { op: 'project_edit', ...editExpectations('project', args, opts), project_id: args[0], title: opts.title } : { op: 'project', title: args[0] }),
        org_id: opts.org, status: opts.status, start_date: opts.start, end_date: opts.end };
    }
    case 'task': {
      const usage = 'ws task <프로젝트 번호|none> "<제목>" [YYYY-MM-DD] [--start <YYYY-MM-DD>] [--milestone <번호>] [--label <이름>]… [--body <내용 또는 ->] [--remind-at <"YYYY-MM-DD HH:MM"|due|due-1d>] (제목에 공백이 있으면 따옴표로)';
      const { opts, left } = options(args.slice(2), ['--start', '--milestone', '--label', '--body', '--remind-at'], usage, ['--label']); // after the title, so a title may be anything
      if (opts.start !== undefined && !DAY.test(opts.start)) fail(usage);
      if (args[0] === 'none' ? opts.milestone !== undefined : !ID.test(args[0])) fail(usage);
      const milestone = opts.milestone;
      const labels = opts.label;
      const body = bodyOf(opts.body, usage);
      args = [...args.slice(0, 2), ...left];
      if (args.length < 2 || args.length > 3) fail(usage);
      // The server reads the time (Korean time unless a zone is written) and refuses a past one; '' sets none.
      const remind = opts['remind-at'];
      return { op: 'task', project_id: args[0], title: args[1], ...(opts.start ? { start_date: opts.start } : {}), ...(args[2] ? { due_date: args[2] } : {}), ...(milestone ? { milestone_id: milestone } : {}), ...(labels ? { labels } : {}), ...(body ? { body } : {}), ...(remind ? { remind_at: remind } : {}) };
    }
    case 'edit-task': {
      const usage = 'ws edit-task <할 일 번호> [--expect-file <원본.json>] [--assignee <이름> [--expect-assignee <원래 담당>]] [--title <제목>] [--start <YYYY-MM-DD 또는 "">] [--due <YYYY-MM-DD 또는 "">] [--label <이름>]… [--status todo|doing|done|canceled [--expect-status <조회한 status_value>]] [--body <내용 또는 -> [--expect-body-file <원문 파일>]] [--remind-at <"YYYY-MM-DD HH:MM"|due|due-1d|none 또는 ""> --expect-remind-at <UTC|none>] (라벨은 전체를 바꿈)';
      const { opts, left } = options(args.slice(1), ['--assignee', '--expect-assignee', '--title', '--start', '--due', '--label', '--status', '--expect-status', '--body', '--expect-body-file', '--remind-at', '--expect-file', '--expect-remind-at'], usage, ['--label', '--assignee', '--expect-assignee']);
      const assignee = opts.assignee?.[0]?.trim();
      if (opts.assignee && (opts.assignee.length !== 1 || !assignee)) fail(usage);
      const expectedAssignees = opts['expect-assignee'];
      if (expectedAssignees && (!assignee || expectedAssignees.length !== 1)) fail(usage);
      const { title, start, due, label: labels, status } = opts;
      if (start && !DAY.test(start)) fail(usage);
      const remind = opts['remind-at'];
      const expectReminder = opts['expect-remind-at'];
      if (expectReminder !== undefined && remind === undefined) fail(usage);
      if (status !== undefined && !TASK_STATUSES.includes(status)) fail(usage);
      const expectStatus = opts['expect-status'];
      if (expectStatus !== undefined && (!status || !expectStatus.trim())) fail(usage);
      if (opts['expect-body-file'] && opts.body === undefined) fail(usage);
      if (!ID.test(args[0]) || left.length || [assignee, title, start, due, labels, status, opts.body, remind].every((v) => v === undefined)) fail(usage);
      const expected = editExpectations('task', args, opts); // before reading stdin
      const body = bodyOf(opts.body, usage);
      // A truncated read (`ws get task` from an older server) must not be saved back over the whole body.
      if (body?.trimEnd().endsWith('…(잘림)')) fail('잘린 내용은 저장하지 않습니다(…(잘림)). ws get task <할 일 번호>로 전체 내용을 다시 읽어 고쳐 주세요.');
      return { op: 'task_edit', task_id: args[0], ...expected, title, start_date: start, due_date: due, labels, status,
        assignee, replace_body: body, remind_at: remind, expect_remind_at: expectReminder === 'none' ? null : expectReminder };
    }
    case 'reminders': {
      const usage = 'ws reminders [--all] [--task <할 일 번호>]';
      const all = args.includes('--all');
      const { opts, left } = options(args.filter((a) => a !== '--all'), ['--task'], usage);
      if (left.length || (opts.task !== undefined && !/^\d+$/.test(opts.task))) fail(usage);
      return { op: 'reminders', ...(all ? { all: true } : {}), ...(opts.task ? { task_id: opts.task } : {}) };
    }
    case 'style':
    case 'estimating':
    case 'relations':
    case 'profile':
      if (args.length) fail(`ws ${cmd}`);
      return { op: cmd };
    case 'credits': {
      const usage = 'ws credits [--provider openai|anthropic] [--usable]';
      const usable = args.includes('--usable');
      const { opts, left } = options(args.filter((a) => a !== '--usable'), ['--provider'], usage);
      if (left.length || (opts.provider !== undefined && !['openai', 'anthropic'].includes(opts.provider))) fail(usage);
      return { op: 'credits', ...(opts.provider ? { provider: opts.provider } : {}), ...(usable ? { usable: true } : {}) };
    }
    case 'credits-sync': {
      if (args.length) fail('ws credits-sync (JSON은 stdin으로)');
      let snapshot;
      try { snapshot = JSON.parse(readFileSync(0, 'utf8')); } catch { /* reported below */ }
      if (!isCreditsSnapshot(snapshot)) fail('크레딧 현황이 허용된 형식이 아니거나 조회에 실패한 계정이 있어 보내지 않았습니다.'); // never echoes the input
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

function token(url, env) {
  const r = spawnSync('cloudflared', ['access', 'token', `-app=${url}`], { encoding: 'utf8', timeout: TOKEN_TIMEOUT, env });
  if (r.error?.code === 'ENOENT') fail(`cloudflared가 없습니다(brew install cloudflared). ${LOGIN}`, 2);
  if (r.error?.code === 'ETIMEDOUT') fail('cloudflared access token 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.');
  if (r.error) fail(`cloudflared를 실행하지 못했습니다(${r.error.code ?? r.error.message}).`);
  const t = r.status === 0 ? r.stdout.trim() : '';
  if (!t) fail(LOGIN, 2);
  if (/[^\x21-\x7e]/.test(t)) fail('로그인 토큰 형식이 잘못되었습니다. ws login <workspace 주소>로 다시 로그인하세요.', 2);
  return t;
}

const page = (baseUrl, module, id) => (id === undefined || id === null || id === ''
  ? undefined
  : `${baseUrl}/?m=${module}&id=${encodeURIComponent(String(id))}`);
function recordLink(baseUrl, kind, record) {
  if (!record) return undefined;
  if (URL_MODULE[kind]) return page(baseUrl, URL_MODULE[kind], record.id);
  if (kind === 'milestone') return page(baseUrl, 'projects', record.project_id);
  if (kind === 'payment') return page(baseUrl, 'contracts', record.contract_id);
  return undefined;
}
function withLink(baseUrl, kind, record) {
  // Match taskStatusValue on the server, using only the snapshot the caller actually read.
  if (kind === 'task' && record?.status && Object.hasOwn(record, 'completed_at')) {
    record = { ...record, status_value: `${record.status}:${record.completed_at}` };
  }
  const web_url = recordLink(baseUrl, kind, record);
  return web_url ? { ...record, web_url } : record;
}
const isGoogleItem = (i) => i?.record_kind === 'google' || (typeof i?.kind === 'string' && i.kind.toLowerCase().includes('google'));
// The server puts free text under `untrusted_text` (e.g. schedule items, record fields), so read and replace a field
// at the top level or in that wrapper without changing the response shape.
function fieldOf(data, key) {
  if (Object.hasOwn(data, key)) return data[key];
  const untrusted = data.untrusted_text;
  return untrusted && typeof untrusted === 'object' && !Array.isArray(untrusted) ? untrusted[key] : undefined;
}
function replaceField(data, key, value) {
  if (Object.hasOwn(data, key)) return { ...data, [key]: value };
  return { ...data, untrusted_text: { ...data.untrusted_text, [key]: value } };
}
// Adds workspace web links (`web_url`) to records with a known route and filters `schedule --work` on the server's response.
function decorate(baseUrl, body, data, workOnly) {
  if (!data || typeof data !== 'object') return data;
  if (body.op === 'search') {
    const current = fieldOf(data, 'results');
    if (current && typeof current === 'object') {
      const kindOf = { notices: 'notice', projects: 'project', contracts: 'contract', tasks: 'task', orgs: 'org' };
      const results = {};
      for (const [key, items] of Object.entries(current)) {
        const kind = kindOf[key];
        results[key] = Array.isArray(items) && kind ? items.map((r) => withLink(baseUrl, kind, r)) : items;
      }
      return replaceField(data, 'results', results);
    }
    return data;
  }
  if (body.op === 'get') {
    const record = fieldOf(data, 'record');
    if (record && typeof record === 'object') return replaceField(data, 'record', withLink(baseUrl, data.kind ?? body.kind, record));
    return data;
  }
  if (body.op === 'milestone_edit') return withLink(baseUrl, 'milestone', data);
  if (body.op === 'tasks') {
    const tasks = fieldOf(data, 'tasks');
    if (Array.isArray(tasks)) return replaceField(data, 'tasks', tasks.map((t) => withLink(baseUrl, 'task', t)));
    return data;
  }
  if (body.op === 'project' || body.op === 'project_edit') return withLink(baseUrl, 'project', data);
  if (body.op === 'task' || body.op === 'task_edit') return withLink(baseUrl, 'task', data);
  if (body.op === 'reminders') {
    return Array.isArray(data.reminders) ? { ...data, reminders: data.reminders.map((r) => (r?.task_id ? { ...r, web_url: page(baseUrl, 'tasks', r.task_id) } : r)) } : data;
  }
  // A quote shows in its project's detail.
  const quoteLink = (q) => (q && typeof q === 'object' && q.project_id ? { ...q, web_url: page(baseUrl, 'projects', q.project_id) } : q);
  if (body.op === 'quote_list') return Array.isArray(data.quotes) ? { ...data, quotes: data.quotes.map(quoteLink) } : data;
  if (body.op.startsWith('quote_') && body.op !== 'quote_render') return quoteLink(data);
  if (body.op === 'schedule') {
    // list_calendar puts its items under `untrusted_text.items` (free-text material); older servers sent `data.items`.
    const current = fieldOf(data, 'items');
    if (!Array.isArray(current)) return data;
    const items = (workOnly ? current.filter((i) => !isGoogleItem(i)) : current).map((i) => {
      const mod = URL_MODULE[i?.record_kind];
      const web_url = mod ? page(baseUrl, mod, i.record_id) : undefined;
      return web_url ? { ...i, web_url } : i;
    });
    // When the server truncated before filtering, the work-only total is unknown: keep its count and `truncated`.
    const updated = replaceField(data, 'items', items);
    return workOnly && !data.truncated ? { ...updated, count: items.length } : updated;
  }
  return data;
}

const isTimeout = (e) => e?.name === 'TimeoutError'
  || [e?.code, e?.cause?.code].some((c) => c === 'UND_ERR_CONNECT_TIMEOUT' || c === 'UND_ERR_HEADERS_TIMEOUT' || c === 'UND_ERR_BODY_TIMEOUT');
const CHECK_SAVE = '저장됐을 수 있으니 조회 후 재시도하세요.';
function connectionError(e) {
  // Fetch messages can include the token. Keep only a machine-readable cause code.
  const code = e.cause?.code;
  const suffix = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? `(${code})` : '';
  return isTimeout(e) ? `응답 시간이 초과되었습니다${suffix}` : `workspace에 연결하지 못했습니다${suffix}. 네트워크와 서버 주소를 확인하세요`;
}

// ---- drive-upload ----------------------------------------------------------------------------------------------
// The server (workspace docs/workspace/drive.md §7.1) checks the account, the private folder, the quota and duplicates,
// and holds Google's upload session; this side hashes the files, sends one chunk at a time from a single reused buffer,
// and resumes from the offset the server reports. The session address never comes here.
const DRIVE_USAGE = 'ws drive-upload --account <Drive 계정 이메일> --to "<폴더/경로>" [--dry-run] <파일 또는 폴더…>';
const DRIVE_TIMEOUT = envMs('WS_DRIVE_TIMEOUT_MS', 120_000);
const CHUNK_TIMEOUT = envMs('WS_DRIVE_CHUNK_TIMEOUT_MS', 300_000);
const RETRY_MS = envMs('WS_DRIVE_RETRY_MS', 5_000);
const RETRIES = 8;
const MIME = {
  mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  heic: 'image/heic', heif: 'image/heif', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', zip: 'application/zip',
};
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const gb = (n) => `${(n / 1e9).toFixed(2)} GB`;
const note = (line) => process.stderr.write(`${line}\n`);
/** Writes the JSON result and exits once it is flushed (a pipe on macOS is written asynchronously). */
const finishWith = (value, code) => process.stdout.write(`${JSON.stringify(value, null, process.stdout.isTTY ? 2 : 0)}\n`, () => process.exit(code));

/** The files to send: each argument, or a folder's own regular, non-hidden files in name order. */
function driveFiles(paths) {
  const out = [];
  const names = new Set();
  const inspect = (path) => {
    try { return lstatSync(path, { bigint: true }); } catch { fail(`파일을 확인하지 못했습니다: ${path}`); }
  };
  function add(path, st) {
    if (!st.isFile()) fail(`일반 파일이나 폴더만 지정해 주세요(심볼릭 링크 제외): ${path}`);
    if (out.length >= 1000) fail('한 번에 파일을 1000개까지만 올릴 수 있습니다.');
    const name = basename(path).normalize('NFC');
    if (name !== name.trim() || /\p{Cc}/u.test(name)) fail('파일 이름에 앞뒤 공백이나 제어 문자를 쓸 수 없습니다.');
    if (names.has(name)) fail(`같은 이름의 파일이 둘 이상입니다: ${name}`);
    names.add(name);
    if (st.size === 0n) fail(`빈 파일은 올리지 않습니다: ${path}`);
    const ext = name.split('.').pop().toLowerCase();
    out.push({ path, name, size: Number(st.size), st, mime: MIME[ext] ?? 'application/octet-stream' });
  }
  for (const arg of paths) {
    // A trailing slash or /. would make lstat follow a link to a directory.
    const path = arg.replace(/(?:\/\.?)+$/, '') || (arg ? '/' : '');
    const st = inspect(path);
    if (!st.isDirectory()) { add(path, st); continue; }
    let entries;
    try { entries = readdirSync(path); } catch { fail(`폴더를 읽지 못했습니다: ${path}`); }
    for (const entry of entries.sort()) {
      if (entry.startsWith('.')) continue;
      const file = `${path}/${entry}`;
      const child = inspect(file);
      if (child.isFile()) add(file, child);
    }
    const after = inspect(path);
    if (after.dev !== st.dev || after.ino !== st.ino) fail(`폴더가 바뀌었습니다: ${path}`);
  }
  if (!out.length) fail(`올릴 파일이 없습니다. ${DRIVE_USAGE}`);
  return out;
}

async function checkFile(handle, f) {
  const now = await handle.stat({ bigint: true });
  const st = f.st;
  if (!now.isFile() || now.dev !== st.dev || now.ino !== st.ino || now.size !== st.size || now.mtimeNs !== st.mtimeNs) {
    fail(`파일이 바뀌었습니다: ${f.name}. 다시 실행해 주세요.`);
  }
}

async function openFile(f) {
  let handle;
  try {
    // O_NONBLOCK also prevents a FIFO swapped in after lstat from hanging open().
    handle = await open(f.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch { fail(`파일이 바뀌었거나 열 수 없습니다: ${f.name}`); }
  await checkFile(handle, f);
  return handle;
}

async function md5File(f) {
  const handle = await openFile(f);
  try {
    const h = createHash('md5');
    for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 4 * 1024 * 1024 })) h.update(chunk);
    await checkFile(handle, f);
    return h.digest('hex');
  } finally { await handle.close(); }
}

/** A workspace token, read again every 10 minutes during a long upload. */
function tokenSource(url) {
  let t = ''; let at = 0;
  return () => { if (!t || Date.now() - at > 600_000) { t = token(url); at = Date.now(); } return t; };
}

/** A failed PUT may already have reached Drive. The caller probes drive_upload before resending bytes. */
async function driveRequest(url, tok, body, chunk) {
  const suffix = chunk ? `/drive-chunk?u=${encodeURIComponent(chunk.upload)}&offset=${chunk.offset}` : '';
  let res; let text;
  try {
    res = await fetch(`${url}/api/cli${suffix}`, {
      method: chunk ? 'PUT' : 'POST', redirect: 'manual',
      headers: { 'cf-access-token': tok(), 'content-type': chunk ? 'application/octet-stream' : 'application/json', 'x-workspace-cli': '1' },
      body: chunk ? body : JSON.stringify(body), signal: AbortSignal.timeout(chunk ? CHUNK_TIMEOUT : DRIVE_TIMEOUT),
    });
    if (res.status === 401 || (res.status >= 300 && res.status < 400)) fail(LOGIN, 2);
    text = await res.text();
  } catch (e) {
    return { retry: true, message: connectionError(e), checkSave: body.create !== false };
  }
  let out;
  try { out = JSON.parse(text); } catch { /* proxy error page */ }
  if (res.status === 403) fail(out?.message ?? '이 계정은 workspace 관리자가 아닙니다(403).');
  if (res.ok && out?.ok === true && out.data) {
    const { name, late, warning } = out.data;
    if (late || warning) note(`경고: ${name ? name + ': ' : ''}${warning || 'Drive 변경 사항을 workspace에 기록하지 못했습니다.'}`);
    return { data: out.data };
  }
  const message = out?.message ?? `서버 응답 오류(${res.status})`;
  if (chunk && res.status === 409 && Number.isSafeInteger(out?.offset) && out.retry !== false) return { retry: true, message, offset: out.offset };
  if (out?.retry !== false && ([408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524].includes(res.status)
    || (chunk && res.status === 410) || (res.status === 400 && out?.retry === true))) return { retry: true, message };
  fail(message);
}

async function waitForRetry(failures, message, checkSave = false) {
  if (failures > RETRIES) fail(`${message}. ${checkSave ? CHECK_SAVE + ' ' : ''}같은 명령을 다시 실행하면 이어 올립니다.`);
  note(`${message} — 잠시 뒤 이어 올립니다(${failures}/${RETRIES}).`);
  await sleep(RETRY_MS * failures);
}

async function drivePlan(url, tok, target, files) {
  for (let failures = 0; ; failures++) {
    const r = await driveRequest(url, tok, { op: 'drive_plan', ...target, files });
    if (r.retry) { await waitForRetry(failures + 1, r.message, r.checkSave); continue; }
    const rows = r.data.files;
    const expected = new Set(files.map((f) => f.name));
    if (!Array.isArray(rows) || rows.length !== files.length
      || !rows.every((row) => expected.delete(row?.name) && ['missing', 'present', 'conflict'].includes(row.status))) {
      fail('서버 확인 목록의 파일 이름·건수 또는 상태가 요청과 맞지 않습니다.');
    }
    return r.data;
  }
}

async function readAt(handle, buf, len, offset) {
  let got = 0;
  while (got < len) {
    const { bytesRead } = await handle.read(buf, got, len - got, offset + got);
    if (!bytesRead) fail('파일이 올리는 중에 짧아졌습니다. 파일을 확인하고 다시 실행해 주세요.');
    got += bytesRead;
  }
  return buf.subarray(0, len);
}

/** Uploads one file, resuming where the server says; returns the verified result. */
async function uploadOne(url, tok, target, f) {
  const start = { op: 'drive_upload', account: target.account, path: target.path, name: f.name, size: f.size, md5: f.md5, mime: f.mime };
  let handle; let buf; let failures = 0; let shown = 0; let furthest = 0;
  try {
    for (;;) {
      const s = await driveRequest(url, tok, start);
      if (s.retry) { await waitForRetry(++failures, `${f.name}: ${s.message}`, s.checkSave); continue; }
      let d = s.data;
      while (d.status === 'upload') {
        if (!Number.isSafeInteger(d.offset) || d.offset < 0 || d.offset >= f.size
          || !Number.isSafeInteger(d.chunk) || d.chunk <= 0 || !d.upload) fail(`${f.name}: 잘못된 조각 위치 또는 크기입니다.`);
        if (d.offset > furthest) {
          furthest = d.offset;
          failures = 0;
        }
        handle ??= await openFile(f);
        const len = Math.min(d.chunk, f.size - d.offset);
        if (!buf || buf.length < len) buf = Buffer.allocUnsafe(len);
        const bytes = await readAt(handle, buf, len, d.offset);
        await checkFile(handle, f);
        const r = await driveRequest(url, tok, bytes, d);
        if (r.retry) {
          if (r.offset === undefined || r.offset <= furthest) {
            await waitForRetry(++failures, `${f.name}: ${r.message}`, r.checkSave);
          }
          if (r.offset === undefined) break;
          d.offset = r.offset;
          continue;
        }
        const next = r.data;
        // Google 308 arrives as status "upload". Replaying old bytes after a reset is not new progress.
        if (next.status === 'upload' && (!Number.isSafeInteger(next.offset) || next.offset <= d.offset)) {
          await waitForRetry(++failures, `${f.name}: 서버 수신 위치가 전진하지 않았습니다`);
          break;
        }
        d = next.status === 'upload' ? { ...d, ...next } : next;
        if (Date.now() - shown > 2000 || d.status !== 'upload') {
          shown = Date.now();
          const received = d.status === 'upload' ? d.offset : f.size;
          note(`${f.name} ${gb(received)} / ${gb(f.size)} (${Math.floor(received / f.size * 100)}%)`);
        }
      }
      if (d.status === 'upload') continue;
      if (d.status !== 'done' && d.status !== 'present') fail(`${f.name}: 알 수 없는 업로드 상태입니다.`);
      if (d.size !== f.size || d.md5 !== f.md5 || d.verified !== true) fail(`${f.name}: 서버가 확인한 크기·MD5가 원본과 다릅니다.`);
      return { name: f.name, size: f.size, md5: f.md5, id: d.id, status: d.status === 'done' ? 'uploaded' : 'present', ...(d.late ? { late: true } : {}),
        ...(d.warning ? { warning: d.warning } : {}) };
    }
  } finally { await handle?.close(); }
}

async function driveUpload(args) {
  const { opts, left } = options(args.filter((a) => a !== '--dry-run'), ['--account', '--to'], DRIVE_USAGE);
  const dryRun = args.includes('--dry-run');
  if (!opts.account) fail(`올릴 Drive 계정을 --account로 명시해 주세요. ${DRIVE_USAGE}`);
  if (!opts.to) fail(`올릴 폴더 경로를 --to로 명시해 주세요(내 드라이브 최상위부터, 예: 상위/하위). ${DRIVE_USAGE}`);
  if (!left.length || left.some((a) => a.startsWith('--'))) fail(DRIVE_USAGE);
  const url = base();
  const tok = tokenSource(url);
  const files = driveFiles(left);
  const total = files.reduce((n, f) => n + f.size, 0);
  tok(); // 로그인이 안 되어 있으면 큰 파일을 읽기 전에 멈춘다.
  note(`${files.length}개 파일 ${gb(total)}의 MD5를 계산합니다.`);
  for (const f of files) f.md5 = await md5File(f);
  const want = files.map(({ name, size, md5 }) => ({ name, size, md5 }));
  const plan = await drivePlan(url, tok, { account: opts.account, path: opts.to, create: !dryRun }, want);
  const conflicts = plan.files.filter((f) => f.status === 'conflict').map((f) => f.name);
  const report = { account: plan.account, path: plan.path, folder: plan.folder, quota: plan.quota, need_bytes: plan.need_bytes, fits: plan.fits };
  if (dryRun) {
    return finishWith({ dry_run: true, ...report, ...(plan.missing_folders ? { missing_folders: plan.missing_folders } : {}), files: plan.files }, conflicts.length || !plan.fits ? 1 : 0);
  }
  if (conflicts.length) fail(`폴더에 이름이 같고 내용이 다른 파일이 있어 올리지 않았습니다: ${conflicts.join(', ')}`);
  if (!plan.fits) fail(`Drive 남은 용량(${gb(plan.quota.free)})이 올릴 파일(${gb(plan.need_bytes)})보다 작습니다.`);
  if (plan.created_folders?.length) note(`폴더를 만들었습니다: ${plan.created_folders.join(', ')}`);
  const target = { account: plan.account, path: plan.path };
  const results = [];
  for (const f of files) {
    const before = plan.files.find((p) => p.name === f.name);
    if (before?.status === 'present') { results.push({ name: f.name, size: f.size, md5: f.md5, id: before.id, status: 'present' }); continue; }
    results.push(await uploadOne(url, tok, target, f));
  }
  // The server's own listing, once everything is sent: every file there with the same size and MD5.
  const check = await drivePlan(url, tok, target, want);
  const missing = check.files.filter((f) => f.status !== 'present').map((f) => f.name);
  if (missing.length) fail(`올린 뒤 확인에서 빠졌거나 다른 파일이 있습니다: ${missing.join(', ')}`);
  return finishWith({ ...report, folder: check.folder, quota: check.quota, verified: true, files: results }, 0);
}

const [cmd, ...rest] = process.argv.slice(2);
// drive-upload ends the process itself once its result is written; it never reaches the single request below.
if (cmd === 'drive-upload') { await driveUpload(rest); await new Promise(() => {}); }
const workOnly = cmd === 'schedule' && rest.includes('--work');
const body = request(cmd, rest);
const url = base();
// credits-sync may be run from a shell that holds other tokens: cloudflared gets only what it needs.
const childEnv = body.op === 'credits_sync'
  ? Object.fromEntries(['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR'].filter((k) => k in process.env).map((k) => [k, process.env[k]]))
  : process.env;
let res; let text;
try {
  // `out` is where this computer keeps the picture; the server does not hear of it. A picture goes up as its bytes.
  const { out: _out, bytes, ...sent } = body;
  sent.op = EDIT_OPS.get(body.op) ?? body.op;
  res = await fetch(`${url}/api/cli${bytes ? '/portfolio-image' : ''}`, {
    method: bytes ? 'PUT' : 'POST', redirect: 'manual',
    headers: { 'cf-access-token': token(url, childEnv), 'content-type': bytes ? 'application/octet-stream' : 'application/json', 'x-workspace-cli': '1' },
    body: bytes ?? JSON.stringify(body.op === 'quote_render' ? { op: body.op, id: body.id } : sent),
    signal: AbortSignal.timeout(SLOW_OPS.has(body.op) ? RENDER_TIMEOUT : HTTP_TIMEOUT),
  });
  // Access answers an ended session with a redirect to its login page, the app with 401.
  if ((res.status >= 300 && res.status < 400) || res.status === 401) fail(LOGIN, 2);
  text = await res.text();
} catch (e) {
  fail(`${connectionError(e)}.${WRITE_OPS.has(body.op) ? ' ' + CHECK_SAVE : ''}`);
}
let out;
if (body.op === 'credits_sync') {
  // Only HTTP 200 with ok:true is a save. Nothing the server wrote is printed, and nothing is sent again.
  try { out = JSON.parse(text); } catch { /* reported below */ }
  if (res.status !== 200 || out?.ok !== true) fail(`크레딧 현황이 저장됐는지 확인하지 못했습니다(HTTP ${res.status}).`);
  process.stdout.write(`${JSON.stringify({ checkedAt: body.snapshot.checkedAt, count: body.snapshot.accounts.length })}\n`);
  process.exit(0);
}
try { out = JSON.parse(text); } catch { fail(res.status === 403 ? '이 계정은 workspace 관리자가 아닙니다(403).' : `응답을 읽지 못했습니다(${res.status}).`); }
if (!out?.ok) {
  if (EDIT_OPS.has(body.op) && /^(op는 |unknown op|알 수 없는 op)/i.test(out?.message)) {
    fail('이전 버전의 ws 서버는 이 편집을 지원하지 않습니다. ws 화면에서 고쳐 주세요.');
  }
  fail(out?.message ?? `실패했습니다(${res.status}).`);
}
if (body.op === 'quote_render') {
  const saved = saveRendered(body, out.data);
  if (saved.problems?.length) process.stderr.write(`${saved.problems.map((p) => `ws: 확인 필요: ${p}`).join('\n')}\n`);
  finishWith(saved.project_id ? { ...saved, web_url: page(url, 'projects', saved.project_id) } : saved, saved.problems?.length ? 1 : 0);
} else if (body.op === 'portfolio_preview') {
  finishWith(savePreview(body, out.data), 0);
} else if (body.op === 'task' && body.remind_at !== undefined && !Object.hasOwn(out.data ?? {}, 'reminder')) {
  // A server from before 할 일 알림 ignores remind_at: the rest was saved, the reminder was not. Said, and exit 1.
  process.stderr.write('ws: 일부만 처리됨: 할 일은 저장됐지만 이 workspace 서버는 알림(--remind-at)을 지원하지 않아 알림은 정해지지 않았습니다. ws 화면에서 알림을 정해 주세요.\n');
  finishWith(decorate(url, body, out.data, workOnly), 1);
} else {
  process.stdout.write(`${JSON.stringify(decorate(url, body, out.data, workOnly), null, process.stdout.isTTY ? 2 : 0)}\n`);
}
