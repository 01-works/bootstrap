#!/usr/bin/env node
// slack-search: 개인 Mac에서 사람이 직접 자기 Slack 메시지를 찾는 일시적·읽기 전용 검색(README "Slack 개인 검색").
// Slack 공식 실시간 검색 API(assistant.search.context)를 본인 사용자 토큰(xoxp-)으로 https://slack.com/api 에만 보낸다.
//
//   slack-search setup --team <T…> --user <U…>   기기마다 처음 한 번. Infisical에서 토큰을 가져와 로그인 키체인에 저장
//   slack-search [--in public,private,im,mpim] [--limit 1~20] [--context]
//   slack-search forget                            키체인의 등록을 지움(그 뒤에만 setup을 다시 할 수 있음)
//
// - Infisical은 setup에서만, 키체인에 등록이 없음을 확인한 뒤에만 읽는다. 검색·재시작·오류·등록 없음에서는 읽지 않는다.
// - 토큰은 로그인 키체인(서비스 SERVICE, 고정 계정 ACCOUNT, 주석 "<팀>:<사용자>")에 확인 없이 읽을 앱 없이(-T "") 넣어 읽을 때 macOS 확인 창이
//   뜨게 한다. 사람이 "항상 허용"을 누르면 그 뒤로는 확인 없이 읽히므로 매번 확인을 보장하지는 않는다.
//   넣을 때는 `security -i`의 stdin(16진수 -X)으로만 넘겨 인자·셸 기록·파일에 남지 않는다.
// - 검색어 입력과 결과는 macOS 대화상자(osascript, 스크립트는 stdin)에만 보인다. 터미널에는 검색어·결과를 쓰지 않고
//   화면을 지우는 제어 문자도 보내지 않는다. 검색어·결과는 파일·로그에 남지 않는다.
// - 매 검색마다 auth.test로 팀·사용자·사용자 토큰과 x-oauth-scopes(읽기 범위 네 개와 정확히 같음)를 확인한다.
// 패키지 없음, Node 18+.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVICE = 'bootstrap.slack-search';
const TIMEOUTS = { setup: 90_000, cleanup: 30_000, read: 120_000, lock: 15 };  // setup의 Infisical 조회 전체, 개인값 뒤 백업 덮기, 토큰 읽기(확인 창), 키체인 잠금 대기(초)
export const SECRET = { path: '/slack', key: 'SLACK_PERSONAL_USER_TOKEN' };
export const SLACK_API = 'https://slack.com/api/';
export const SCOPES = ['search:read.im', 'search:read.mpim', 'search:read.private', 'search:read.public'];
const TOOLS = { security: '/usr/bin/security', osascript: '/usr/bin/osascript', lockf: '/usr/bin/lockf' };
const CHANNEL_TYPES = { public: 'public_channel', private: 'private_channel', im: 'im', mpim: 'mpim' };
const TEAM = /^T[A-Z0-9]{2,20}$/, USER = /^[UW][A-Z0-9]{2,20}$/, TOKEN = /^xoxp-[A-Za-z0-9-]{10,250}$/;
const NOT_FOUND = 44;  // security: 항목 없음
// 계정 이름을 고정해 키체인이 서비스·계정당 한 항목만 받게 한다. 팀·사용자는 주석(-j)에 둔다.
// setup은 Infisical을 읽기 전에 예약 항목을 먼저 넣어, 동시에 시작한 setup 중 하나만 진행한다.
export const ACCOUNT = 'registration', PENDING = 'setup-pending';
// 두 항목의 주석은 "<팀>:<사용자>:<그 setup의 표식>"이다. setup은 표식이 자기 것인 항목만 지운다.
const COMMENT = /^\s*"icmt"<blob>="([^":]*):([^":]*):([0-9a-f]{16})"\s*$/m;
const parseComment = attrs => COMMENT.exec(attrs ?? '')?.slice(1) ?? [];
const USAGE = `개인 Mac에서 내 Slack 메시지를 찾는다(읽기 전용, 검색어·결과는 대화상자에만).
  slack-search setup --team <T…> --user <U…>   처음 한 번: Infisical 개인 override의 토큰을 로그인 키체인에 저장
  slack-search [--in public,private,im,mpim] [--limit 1~20] [--context]
                                               키체인 확인 창이 뜨면 허용한 뒤 대화상자에 검색어 입력
  slack-search forget                          키체인 등록을 지움(다시 가져오려면 그 뒤 setup)
  slack-search -h | --help`;

export class Refused extends Error {}

const keychain = home => join(home, 'Library/Keychains/login.keychain-db');

/** 자식 하나. 끝나거나 시간이 지나면 정리한다. 신호로 끝낼 때 같이 멈추도록 children에 둔다. */
const children = new Set();
let stopInfisical = () => {};  // setup이 infisical.mjs를 불러온 뒤에만 그 그룹 정리로 바뀐다(검색은 불러오지 않음)
const stopAll = () => { stopInfisical(); for (const c of children) c.kill('SIGTERM'); };
let releasePending = null;  // setup이 예약을 잡은 동안만: 신호로 끝날 때 그 예약을 지운다
const exitOnSignal = () => { stopAll(); releasePending?.(); process.exit(130); };
// setup의 개인값 조회부터 CLI 백업 덮기까지는 신호를 미뤘다가 덮은 뒤 끝낸다.
const deferred = { active: false, signaled: false, interrupt: false };  // interrupt: 미루는 동안에도 신호가 오면 하위 명령(다시 읽기)을 끊는다
function exec(command, args, { input, timeout = 30_000, detached = false } = {}) {
  return new Promise(resolve => {
    let stdout = '', stderr = '', timedOut = false;
    let child;
    try { child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], detached }); }
    catch { return resolve({ error: true }); }
    children.add(child);
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeout);
    child.stdout.setEncoding('utf8').on('data', c => { stdout += c; });
    child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
    child.stdin.on('error', () => {});
    child.on('error', () => { clearTimeout(timer); children.delete(child); resolve({ error: true }); });
    child.on('close', (status, signal) => { clearTimeout(timer); children.delete(child); resolve({ status, signal, stdout, stderr, timedOut }); });
    child.stdin.end(input ?? '');
  });
}

// security가 정상일 때도 stderr에 내는 줄(삭제 확인·항목 없음, Apple Security SecurityTool/macOS/keychain_find.c).
// 이것 말고 남은 줄은 지정한 키체인을 열지 못해 다른 키체인을 건드렸을 수 있다는 경고로 본다.
const NORMAL = /^password has been deleted\.$|could not be found in the keychain\.?$/;
const warned = stderr => stderr.split('\n').some(l => l.trim() && !NORMAL.test(l.trim()));

/** 고정 계정 항목의 속성(비밀값을 읽지 않아 확인 창 없음). 없으면 null. 조회 실패는 Refused. */
async function attributes(tools, home, account, comment) {
  const match = comment === undefined ? [] : ['-j', comment];
  const r = await exec(tools.security, ['find-generic-password', '-s', SERVICE, '-a', account, ...match, keychain(home)], { timeout: 15_000 });
  if (r.error || r.timedOut) throw new Refused('키체인 등록 상태를 확인하지 못했습니다.');
  if (r.status === NOT_FOUND && !warned(r.stderr)) return null;
  if (r.status !== 0 || warned(r.stderr)) throw new Refused(`키체인 등록 상태를 확인하지 못했습니다(종료 ${r.status}).`);
  return r.stdout;
}

/** 키체인 등록 상태. { team, user, mark } · { none } · { pending }(setup 진행 중이거나 중단) · { broken }(팀·사용자 기록이 다름).
 *  예약이 있으면 등록이 있어도 setup이 아직 확인하지 않은 것일 수 있어 pending이다. 등록을 먼저 보고 예약을 본다
 *  (setup은 예약을 잡은 뒤에만 등록을 넣고, 확인하지 못한 등록은 예약을 풀기 전에 지운다).
 *  이 서비스의 다른 계정 항목은 보지 않는다. */
export async function registration(tools, home) {
  const attrs = await attributes(tools, home, ACCOUNT);
  if (await attributes(tools, home, PENDING) !== null) return { pending: true };
  if (attrs === null) return { none: true };
  // 두 조회 사이에 forget이 등록을 지웠을 수 있다(forget은 등록부터 지운다). 등록을 한 번 더 보고 같을 때만 쓴다.
  if (await attributes(tools, home, ACCOUNT) !== attrs) return { pending: true };
  const [team, user, mark] = parseComment(attrs);
  return TEAM.test(team ?? '') && USER.test(user ?? '') ? { team, user, mark } : { broken: true };
}

/** setup·검색 전에 등록 상태를 확인한다. */
function usable(reg) {
  if (reg.broken) throw new Refused('키체인 등록의 팀·사용자 기록이 다릅니다. slack-search forget으로 지운 뒤 setup을 다시 하세요.');
  if (reg.pending) throw new Refused('다른 setup이 진행 중이거나 중단되었습니다. 진행 중인 setup이 없으면 slack-search forget 뒤 다시 하세요. Infisical은 읽지 않았습니다.');
  return reg;
}

/** security -i 한 줄로 고정 계정 항목을 넣는다(값은 16진, 인자·기록에 남지 않음). -T "": 확인 없이 읽을 앱을 두지 않는다.
 *  -U 없음: 같은 계정 항목이 있으면 덮어쓰지 않고 'exists'. */
async function addItem(tools, home, account, comment, value) {
  const hex = Buffer.from(value, 'utf8').toString('hex');
  const r = await exec(tools.security, ['-i'], { input: `add-generic-password -s ${SERVICE} -a ${account} -j ${comment} -T "" -X ${hex} ${keychain(home)}\n`, timeout: 120_000 });
  // 대화형 모드는 명령이 실패해도 0으로 끝날 수 있어 stderr가 조금이라도 있으면 실패로 본다.
  if (!r.error && !r.timedOut && r.status === 0 && !r.stderr.trim()) return 'ok';
  return !r.error && !r.timedOut && /already exists/i.test(r.stderr) ? 'exists' : 'failed';
}

/** 고정 계정 항목 하나를 정확히 지운다. comment를 주면 주석까지 같은 항목(그 setup의 것)만 한 명령으로 지운다. 'ok' · 'none' · 'failed'. */
const deleteArgs = (home, account, comment) => ['delete-generic-password', '-s', SERVICE, '-a', account, ...(comment === undefined ? [] : ['-j', comment]), keychain(home)];
async function removeItem(tools, home, account, comment) {
  const r = await exec(tools.security, deleteArgs(home, account, comment), { timeout: 120_000 });
  return r.error || r.timedOut || warned(r.stderr) ? 'failed' : r.status === 0 ? 'ok' : r.status === NOT_FOUND ? 'none' : 'failed';
}

/** 토큰 읽기. 확인 없이 읽을 앱이 없으면 macOS 확인 창에서 사람이 허용해야 한다(최대 2분). "항상 허용" 뒤에는 창이 뜨지 않는다. */
async function readToken(tools, home, timeout = TIMEOUTS.read) {
  const r = await exec(tools.security, ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w', keychain(home)], { timeout });
  if (r.error || r.timedOut) throw new Refused('키체인 확인이 끝나지 않았습니다. 다시 실행하세요.');
  if (r.status !== 0 || r.stderr.trim()) throw new Refused(`키체인에서 토큰을 읽지 못했습니다(종료 ${r.status}). 확인 창에서 거부했으면 다시 실행하세요.`);
  const token = r.stdout.replace(/\n$/, '');
  if (!TOKEN.test(token)) throw new Refused('키체인의 값이 Slack 사용자 토큰 형식이 아닙니다. forget 뒤 setup을 다시 하세요.');
  return token;
}

const REASONS = {
  invalid_auth: 'Slack 연결이 만료되었거나 취소되었습니다. 다시 승인한 뒤 forget·setup을 하세요.',
  not_authed: 'Slack 토큰이 전달되지 않았습니다.',
  token_revoked: 'Slack 연결이 취소되었습니다. 다시 승인한 뒤 forget·setup을 하세요.',
  token_expired: 'Slack 토큰이 만료되었습니다(토큰 회전은 끄고 승인하세요).',
  account_inactive: 'Slack 계정이 비활성입니다.',
  missing_scope: '승인한 범위에 이 검색 대상이 없습니다.',
  not_allowed_token_type: '사용자 토큰이 아닙니다.',
  team_access_not_granted: '이 워크스페이스 접근이 승인되지 않았습니다.',
  restricted_action: 'Slack 관리자 설정이 이 검색을 막았습니다.',
  feature_not_enabled: '이 워크스페이스에서 실시간 검색 API를 쓸 수 없습니다.',
  ratelimited: 'Slack 한도에 걸렸습니다. 잠시 뒤 다시 시도하세요.',
  rate_limited: 'Slack 한도에 걸렸습니다. 잠시 뒤 다시 시도하세요.',
};
const code = v => String(v ?? '').replace(/[^\w.:,-]/g, '').slice(0, 60) || 'unknown';

/** 토큰의 권한 범위가 읽기 범위 네 개와 정확히 같은지(공식 x-oauth-scopes 헤더). 초과·누락·없음이면 Refused. */
export function checkScopes(header) {
  if (typeof header !== 'string' || !header.trim()) throw new Refused('Slack 응답에 권한 범위(x-oauth-scopes)가 없어 확인할 수 없습니다. 검색하지 않았습니다.');
  const got = [...new Set(header.split(',').map(s => s.trim()).filter(Boolean))].sort();
  const extra = got.filter(s => !SCOPES.includes(s)), missing = SCOPES.filter(s => !got.includes(s));
  if (extra.length || missing.length) {
    throw new Refused(`토큰 권한 범위가 읽기 범위와 다릅니다(${[...extra.map(s => `초과 ${code(s)}`), ...missing.map(s => `누락 ${s}`)].join(', ')}). 검색하지 않았습니다.`);
  }
}

/** Slack Web API 한 번. 주소는 SLACK_API 고정. 실패는 이유 한 줄(본문·토큰 없음). */
async function call(fetchImpl, method, token, body) {
  let res;
  try {
    res = await fetchImpl(`${SLACK_API}${method}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(e?.name === 'TimeoutError' ? 'Slack 응답이 없습니다(시간 초과).' : 'Slack에 연결하지 못했습니다.');
  }
  if (res.status === 429) {
    const after = Number(res.headers.get('retry-after'));
    throw new Error(`Slack 한도에 걸렸습니다. ${Number.isInteger(after) && after > 0 ? `${after}초 뒤` : '잠시 뒤'} 다시 시도하세요.`);
  }
  let json;
  try { json = await res.json(); } catch { json = null; }
  if (!json || typeof json !== 'object') throw new Error(`Slack 응답을 읽지 못했습니다(HTTP ${res.status}).`);
  if (json.ok !== true) {
    const c = code(json.error);
    throw new Error(REASONS[c] ?? `Slack ${method} 실패(${json.error ? c : `HTTP ${res.status}`}).`);
  }
  if (!res.ok) throw new Error(`Slack 응답이 올바르지 않습니다(HTTP ${res.status}).`);
  checkScopes(res.headers.get('x-oauth-scopes'));
  return json;
}

/** auth.test: 고정한 팀·사용자의 사용자 토큰이고 권한 범위가 맞는지. 아니면 검색 전에 멈춘다. */
export async function verifyOwner(fetchImpl, { token, team, user }) {
  if (!TOKEN.test(token)) throw new Refused('Slack 사용자 토큰(xoxp-)만 씁니다.');
  const who = await call(fetchImpl, 'auth.test', token, {});
  if (who.bot_id || who.team_id !== team || who.user_id !== user) throw new Refused('Slack 연결의 팀이나 사용자가 고정한 값과 다릅니다. 검색하지 않았습니다.');
}

export function channelTypes(spec) {
  if (spec === undefined) return Object.values(CHANNEL_TYPES);
  // 빈 값을 준 --in은 전체로 넓히지 않고 거절한다.
  const names = String(spec).split(',').map(s => s.trim()).filter(Boolean);
  if (!names.length) throw new Refused(`--in은 ${Object.keys(CHANNEL_TYPES).join(',')} 중에서 고릅니다.`);
  return [...new Set(names.map(n => {
    if (!Object.hasOwn(CHANNEL_TYPES, n)) throw new Refused(`--in은 ${Object.keys(CHANNEL_TYPES).join(',')} 중에서 고릅니다.`);
    return CHANNEL_TYPES[n];
  }))];
}

/** 확인 뒤 한 쪽(최대 20건) 검색. 결과는 메모리에만. */
export async function search(fetchImpl, creds, { query, types, limit = 10, context = false, ready = async () => {} }) {
  const q = String(query ?? '').trim();
  if (!q) throw new Refused('검색어가 비었습니다.');
  if (q.length > 500) throw new Refused('검색어는 500자까지입니다.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Refused('--limit은 1~20입니다.');
  await verifyOwner(fetchImpl, creds);
  await ready();  // 확인하는 사이 철회됐으면 검색어를 보내지 않는다
  const json = await call(fetchImpl, 'assistant.search.context', creds.token, {
    query: q, channel_types: types ?? channelTypes(), content_types: ['messages'], limit,
    include_bots: false, include_context_messages: Boolean(context), sort: 'score', sort_dir: 'desc',
  });
  const messages = json.results?.messages;
  if (!Array.isArray(messages)) throw new Error('Slack 응답에 메시지 목록이 없습니다.');
  const warnings = [json.warning, ...(Array.isArray(json.response_metadata?.warnings) ? json.response_metadata.warnings : [])]
    .filter(w => typeof w === 'string').flatMap(w => w.split(',')).map(code);
  return { messages, warnings, more: Boolean(json.response_metadata?.next_cursor) };
}

const clean = v => (typeof v === 'string' ? v : '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, '');
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const kst = ts => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? `${new Date(n * 1000 + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')} KST` : '';
};

/** 대화상자 쪽 목록(한 쪽 1,500자 안팎). */
export function render({ messages, warnings, more }) {
  const blocks = messages.map((m, i) => {
    const head = [m.channel_name ? `#${clean(m.channel_name)}` : clean(m.channel_id), clean(m.author_name || m.author_user_id), kst(m.message_ts)].filter(Boolean);
    const ctx = (list, mark) => (Array.isArray(list) ? list : []).map(c => `${mark} ${clip(clean(c?.text), 200)}`);
    return [`[${i + 1}] ${head.join(' · ')}`, ...ctx(m.context_messages?.before, '↑'), clip(clean(m.content), 600),
      ...ctx(m.context_messages?.after, '↓'), ...(typeof m.permalink === 'string' && /^https:\/\//.test(m.permalink) ? [clean(m.permalink)] : [])].join('\n');
  });
  const tail = [more ? '더 있는 결과는 검색어를 좁혀 찾으세요.' : '', warnings.length ? `Slack 경고: ${warnings.join(', ')}` : ''].filter(Boolean).join('\n');
  if (!blocks.length) return [['찾은 메시지가 없습니다.', tail].filter(Boolean).join('\n\n')];
  const pages = [];
  let cur = '';
  for (const b of blocks) {
    if (cur && cur.length + b.length > 1500) { pages.push(cur); cur = ''; }
    cur = cur ? `${cur}\n\n${b}` : b;
  }
  pages.push(tail ? `${cur}\n\n${tail}` : cur);
  return pages;
}

// 대화상자 스크립트는 stdin으로 넘긴다(인자·파일에 검색어·결과를 남기지 않음). 10분 뒤 저절로 닫힌다.
const ASK = `function run() {
  const app = Application.currentApplication(); app.includeStandardAdditions = true;
  const r = app.displayDialog('찾을 말을 입력하세요. 검색어와 결과는 이 대화상자에만 보입니다.', { withTitle: 'Slack 검색', defaultAnswer: '',
    buttons: ['취소', '검색'], defaultButton: '검색', cancelButton: '취소', givingUpAfter: 600 });
  return r.gaveUp ? '!' : '=' + r.textReturned;
}`;
const SHOW = pages => `function run() {
  const app = Application.currentApplication(); app.includeStandardAdditions = true;
  const pages = ${JSON.stringify(pages)};
  for (let i = 0; i < pages.length;) {
    const last = i === pages.length - 1;
    const r = app.displayDialog(pages[i], { withTitle: 'Slack 검색 ' + (i + 1) + '/' + pages.length + ' (닫으면 사라짐)',
      buttons: last ? ['닫기'] : ['닫기', '다음'], defaultButton: last ? '닫기' : '다음', givingUpAfter: 600 });
    if (r.gaveUp || r.buttonReturned !== '다음') break;
    i += 1;
  }
  return '';
}`;
// 실행 실패를 취소·표시 성공으로 보지 않는다. 오류에는 osascript 출력(검색어·결과가 섞일 수 있음)을 싣지 않는다.
const CANCELED = /\(-128\)\s*$/m;  // 사용자 취소(문구는 언어마다 달라 번호로 본다)
const failure = r => (r.error ? '실행 실패' : r.timedOut ? '시간 초과' : r.status === null ? '신호로 종료' : `종료 ${r.status}`);
/** { query } · { closed: 이유 }(사람이 취소했거나 대화상자가 스스로 닫힘). 그 밖은 Error. */
async function ask(tools) {
  const r = await exec(tools.osascript, ['-l', 'JavaScript', '-'], { input: ASK, timeout: 660_000 });
  const ran = !r.error && !r.timedOut;
  if (ran && r.status === 1 && CANCELED.test(r.stderr)) return { closed: '취소했습니다.' };
  if (!ran || r.status !== 0) throw new Error(`검색어 대화상자를 띄우지 못했습니다(${failure(r)}).`);
  if (r.stdout.startsWith('=')) return { query: r.stdout.slice(1).replace(/\n$/, '') };
  if (r.stdout === '!\n') return { closed: '10분 동안 입력이 없어 닫혔습니다.' };
  throw new Error('검색어 대화상자 응답을 알 수 없습니다.');
}
async function show(tools, pages) {
  // 쪽마다 600초까지 기다리므로 전체 기한도 쪽 수만큼 준다.
  const r = await exec(tools.osascript, ['-l', 'JavaScript', '-'], { input: SHOW(pages), timeout: 60_000 + 600_000 * pages.length });
  const ran = !r.error && !r.timedOut;
  if (ran && (r.status === 0 || (r.status === 1 && CANCELED.test(r.stderr)))) return;
  throw new Error(`결과 대화상자를 띄우지 못했습니다(${failure(r)}).`);
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '--context') out.context = true;
    else if (['--in', '--limit', '--team', '--user'].includes(a)) {
      if (argv[i + 1] === undefined) throw new Refused(`${a}에 값이 필요합니다.`);
      out[a.slice(2)] = argv[++i];
    } else if (a.startsWith('-')) throw new Refused(`모르는 옵션: ${a}`);
    else out._.push(a);
  }
  return out;
}

const isTerminal = (stdin, stdout) => Boolean(stdin.isTTY && stdout.isTTY);

/** setup: 등록이 없을 때만, 개인 Mac에서, 공유값 disabled 확인 뒤 개인값을 읽어 키체인에 넣는다. */
async function setup({ home, team, user, tools, fetchImpl, write, timeouts }) {
  if (!TEAM.test(team ?? '') || !USER.test(user ?? '')) throw new Refused('setup --team T… --user U…(Slack 팀 ID와 본인 멤버 ID)가 필요합니다.');
  if (/\s/.test(keychain(home))) throw new Refused('홈 경로에 공백이 있어 키체인 명령을 안전하게 만들 수 없습니다.');
  const reg = usable(await registration(tools, home));
  if (!reg.none) throw new Refused(`이미 등록되어 있습니다(${reg.team}:${reg.user}). 다시 가져오려면 먼저 slack-search forget을 하세요. Infisical은 읽지 않았습니다.`);
  const { hostId } = await import('./sites-cli.mjs');
  const { id } = hostId(home);
  if (!id) throw new Refused('이 기기의 ID를 정하지 못했습니다(README "01 Sites"의 host-id). Infisical은 읽지 않았습니다.');
  const acct = `${team}:${user}`, mark = randomBytes(8).toString('hex'), comment = `${acct}:${mark}`;
  // 신호 종료: 자기 예약만 지운다(주석까지 맞는 항목만 지우는 한 명령). 예약을 넣는 도중에 끊겨도 지우도록 먼저 건다.
  releasePending = () => spawnSync(tools.security, deleteArgs(home, PENDING, comment), { stdio: 'ignore', timeout: 15_000 });
  const reserved = await addItem(tools, home, PENDING, comment, 'pending');
  if (reserved !== 'ok') {
    releasePending = null;
    if (reserved === 'exists') usable({ pending: true });
    await removeItem(tools, home, PENDING, comment);  // 실패로 끝나도 써졌을 수 있다
    throw new Refused('키체인에 setup 예약을 넣지 못했습니다. Infisical은 읽지 않았습니다.');
  }
  let stored = '', verified = false;  // 넣은 토큰, 다시 읽어 같음을 확인했는지
  const state = { writing: false };  // 등록 쓰기를 시작했는지(실패로 끝나도 써졌을 수 있다)
  try {
    // 확인과 예약 사이에 다른 setup이 등록을 마쳤을 수 있다.
    if (await attributes(tools, home, ACCOUNT) !== null) throw new Refused('이미 등록되어 있습니다. 다시 가져오려면 먼저 slack-search forget을 하세요. Infisical은 읽지 않았습니다.');
    stored = await fetchAndStore({ home, team, user, comment, id, tools, fetchImpl, timeouts, state });
    // 다시 읽기까지 예약·되돌리기 보호 안에서 한다. 확인 창을 기다리는 중 신호가 오면 읽기를 끊고 되돌린다.
    write('키체인에 넣었습니다. macOS 확인 창이 뜨면 "허용"을 누르세요. 창이 뜨지 않으면 확인 없이 읽히는 상태이니 forget 하세요.\n');
    deferred.interrupt = true;
    // 넣는 사이 이미 신호가 왔으면 확인 창을 띄우지 않고 바로 되돌린다.
    if (!deferred.signaled) verified = await readToken(tools, home, timeouts.read).catch(() => '') === stored;
  } finally {
    try {
      deferred.interrupt = false;
      releasePending = null;
      // 확인하지 못한 등록(쓰기가 실패로 끝났어도 써졌을 수 있다, 다시 읽기 거부·시간 초과·불일치, 신호로 중단)은 예약을 풀기 전에 지워
      // 검색이 예약 없는 미확인 등록을 보지 않게 한다. 자기 예약이 없어졌으면(지워졌거나 다른 setup의 새 예약) 그 사이 forget이
      // 실행된 것이라 그 뒤에 지운다. 어느 경우든 자기 등록(주석까지 같은 항목)만 지운다.
      const unverified = state.writing && (!verified || deferred.signaled);
      const undone = unverified ? await removeItem(tools, home, ACCOUNT, comment) : null;
      // 되돌리지 못했으면 예약을 남겨 검색·새 setup이 그 등록을 쓰지 않게 한다(forget은 등록부터 지운다).
      const released = undone === 'failed' ? 'kept' : await removeItem(tools, home, PENDING, comment);
      if (unverified || (state.writing && released !== 'ok')) {
        if ((undone ?? await removeItem(tools, home, ACCOUNT, comment)) === 'failed') {
          throw new Refused('setup을 끝내지 못했고 방금 넣은 키체인 등록도 지우지 못했습니다. slack-search forget을 다시 하세요.');
        }
        if (stored && !deferred.signaled) {
          throw new Refused(released === 'failed' ? 'setup 예약을 정리하지 못해 방금 넣은 등록을 지웠습니다. slack-search forget 뒤 다시 하세요.'
            : released === 'none' ? 'setup 도중 forget이 실행되어 방금 넣은 등록을 지웠습니다. 필요하면 setup을 다시 하세요.'
            : '다시 읽은 값을 확인하지 못해(확인 창 거부·시간 초과·값 다름) 방금 넣은 등록을 지웠습니다. 필요하면 setup을 다시 하세요.');
        }
      }
    } finally {
      deferred.active = false;
    }
  }
  if (deferred.signaled) exitOnSignal();
  write([`등록했습니다: ${acct}. 이후 검색은 Infisical을 읽지 않습니다.`,
    `이제 Infisical ${SECRET.path} ${SECRET.key}의 개인 override 값을 지우세요(공유값 disabled는 그대로).`,
    '키체인 확인 창에서는 "허용"만 누르세요. "항상 허용"을 누르면 그 뒤 검색은 확인 없이 토큰을 읽습니다.', ''].join('\n'));
}

/** 예약이 아직 이 setup의 것인지 본다. forget으로 지워졌으면(다른 setup의 새 예약 포함) 그 단계부터 멈춘다. */
async function stillMine(tools, home, comment, note) {
  if (await attributes(tools, home, PENDING, comment) === null) {
    throw new Refused(`setup 도중 forget이 실행되어 등록하지 않았습니다. ${note ? `${note} ` : ''}필요하면 setup을 다시 하세요.`);
  }
}

/** 예약을 잡은 setup의 Infisical 조회·확인·저장. 넣은 토큰을 돌려준다. */
async function fetchAndStore({ home, team, user, comment, id, tools, fetchImpl, timeouts, state }) {
  const { parseHosts, personalHosts } = await import('./host-table.mjs');
  const { openSecrets, runGroup, killGroups } = await import('./infisical.mjs');
  stopInfisical = killGroups;
  let deadline = Date.now() + timeouts.setup;
  const opened = await openSecrets((command, argv, options = {}) => runGroup(command, argv, options, deadline));
  if (opened.code) throw new Refused(`Infisical을 쓸 수 없습니다(${opened.code}).`);
  const table = await opened.get('HOST_WORK');
  if (table.code) throw new Refused(`배치표를 읽지 못했습니다(${table.code}).`);
  let hosts;
  try { hosts = personalHosts(parseHosts(table.text)); } catch { throw new Refused('배치표 형식이 맞지 않습니다.'); }
  if (!hosts.has(id)) throw new Refused('배치표에서 공용이 아닌 개인 기기로 등록된 Mac에서만 setup합니다.');
  const shared = await opened.get(SECRET.key, false, SECRET.path);
  if (shared.code === '키 없음') throw new Refused(`Infisical ${SECRET.path}에 ${SECRET.key} 항목이 없습니다(공유값 disabled로 만드세요).`);
  if (shared.code) throw new Refused(`공유값을 읽지 못했습니다(${shared.code}).`);
  if (shared.text.trim() !== 'disabled') throw new Refused(`${SECRET.key}의 공유값이 disabled가 아닙니다. 개인값은 읽지 않았습니다.`);
  // 배치표·공유값을 읽는 사이 forget으로 철회됐으면 개인값을 읽지 않는다.
  await stillMine(tools, home, comment, '개인값은 읽지 않았습니다.');
  // Infisical CLI는 로그인 세션으로 읽을 때마다 그 경로의 응답을 ~/.infisical/secrets-backup에 암호화해 남기고, 파일 이름에
  // 개인 override 여부를 넣지 않는다(v0.45 packages/util/secrets.go). 같은 경로를 공유값으로 다시 읽어 개인값 없는 내용으로 덮는다.
  // 그 사이 Ctrl+C·터미널 닫기·SIGTERM은 미룬다(조회는 분리된 그룹이라 터미널 신호를 받지 않고, 위 기한 안에 끝난다).
  let personal, scrub;
  deferred.active = true;
  try {
    personal = await opened.get(SECRET.key, true, SECRET.path);
    deadline = Date.now() + timeouts.cleanup;  // 개인값 조회가 기한을 다 써도 덮기는 따로 시간을 받는다
    scrub = await opened.get(SECRET.key, false, SECRET.path);
  } finally {
    deferred.active = false;
  }
  // 덮지 못했으면 미룬 신호보다 먼저 알린다.
  if (scrub.code || scrub.text.trim() !== 'disabled') {
    throw new Refused(`개인값을 읽은 뒤 Infisical CLI 백업을 공유값으로 덮지 못했습니다(${scrub.code ?? '공유값 다름'}). 키체인에 넣지 않았습니다. 온라인에서 setup을 다시 하세요.`);
  }
  if (deferred.signaled) exitOnSignal();
  if (personal.code) throw new Refused(`개인값을 읽지 못했습니다(${personal.code}).`);
  const token = personal.text.trim();
  if (token === 'disabled') throw new Refused(`${SECRET.key}에 본인 개인 override가 없습니다.`);
  if (!TOKEN.test(token)) throw new Refused(`${SECRET.key} 개인값이 Slack 사용자 토큰(xoxp-) 형식이 아닙니다.`);
  // 개인값을 읽는 사이(백업은 위에서 덮었다) 철회됐으면 Slack에 보내지 않는다.
  await stillMine(tools, home, comment, 'Slack에 보내지 않았습니다.');
  await verifyOwner(fetchImpl, { token, team, user });
  // 등록을 넣고 다시 읽어 확인한 뒤 예약을 정리(또는 되돌리기)할 때까지 신호를 미룬다.
  // 예약 확인 → 넣기 → 넣은 직후 확인은 forget의 삭제와 같은 잠금 안에서 한다(lockedStep 'publish').
  deferred.active = true;
  state.writing = true;  // 넣기가 실패·중단으로 끝나도 써졌을 수 있다
  const r = await locked(tools, home, timeouts, 'publish', { comment }, `${token}\n`);
  if (r.busy) throw new Refused('다른 slack-search가 키체인을 바꾸는 중이라 잠금을 얻지 못했습니다. 등록하지 않았습니다. 잠시 뒤 setup을 다시 하세요.');
  if (r.step === 'revoked') throw new Refused('setup 도중 forget이 실행되어 등록하지 않았습니다. 필요하면 setup을 다시 하세요.');
  if (r.step !== 'ok') throw new Refused(r.message ?? '키체인에 넣지 못했습니다. 아무것도 덮어쓰지 않았습니다.');
  return token;
}

/** 키체인을 바꾸는 짧은 구간을 커널 파일 잠금(/usr/bin/lockf, flock) 아래 자식 node로 한다. setup의 마지막 예약 확인부터 넣기·직후 확인과
 *  forget의 삭제가 서로 끼어들지 않는다. 자식은 분리된 그룹이라 터미널 신호를 받지 않고, 부모가 강제 종료돼도 끝까지 하고 잠금을 푼다.
 *  잠금 안에서는 네트워크나 사람 응답을 기다리지 않는다. 잠금을 timeouts.lock초 안에 얻지 못하면 { busy }. */
async function locked(tools, home, timeouts, step, args, input = '') {
  const lock = join(home, '.local', 'state', 'bootstrap', 'slack-search.lock');
  try { mkdirSync(dirname(lock), { recursive: true, mode: 0o700 }); } catch { /* lockf가 만들지 못하면 아래에서 실패 */ }
  const code = `const { lockedStep } = await import(${JSON.stringify(import.meta.url)}); await lockedStep(process.argv[1], JSON.parse(process.argv[2]));`;
  const r = await exec(tools.lockf, ['-k', '-s', '-t', String(timeouts.lock ?? TIMEOUTS.lock), lock, process.execPath, '--input-type=module', '-e', code,
    step, JSON.stringify({ ...args, tools, home })], { input, timeout: ((timeouts.lock ?? TIMEOUTS.lock) + 300) * 1000, detached: true });
  if (r.status === 75) return { busy: true };  // EX_TEMPFAIL: 다른 실행이 잠금을 쥐고 있다
  try { return JSON.parse(r.stdout); } catch { return { step: 'error' }; }
}

/** locked()의 자식에서만 실행한다. 결과는 stdout에 JSON 한 줄. 토큰은 stdin으로만 받는다. */
export async function lockedStep(step, { tools, home, comment }) {
  const out = o => process.stdout.write(`${JSON.stringify(o)}\n`);
  if (step === 'forget') {
    // 등록 먼저, 예약 나중: 등록을 지우지 못하면 예약이 남아 검색·새 setup이 남은 등록을 쓰지 않는다.
    // 지정한 키체인을 열지 못하면 security가 다른 키체인으로 넘어갈 수 있어, 잠금 안에서 지우기 직전마다 경고 없는 조회로 확인한다.
    const results = [];
    try {
      for (const account of [ACCOUNT, PENDING]) {
        await attributes(tools, home, account);
        results.push(await removeItem(tools, home, account));
        if (results.at(-1) === 'failed') break;
      }
    } catch (e) { return out({ results, message: e instanceof Refused ? e.message : undefined }); }
    return out({ results });
  }
  if (step !== 'publish') return out({ step: 'error' });
  let written = false;
  try {
    if (await attributes(tools, home, PENDING, comment) === null) return out({ step: 'revoked' });
    const token = (await new Promise(res => { let t = ''; process.stdin.setEncoding('utf8').on('data', c => { t += c; }).on('end', () => res(t)); })).trim();
    written = true;
    if (await addItem(tools, home, ACCOUNT, comment, token) === 'ok') return out({ step: 'ok' });
    // 실패로 끝나도 써졌을 수 있다. 부모가 없어도 자기 등록(주석 일치)을 지운다.
    return out({ step: 'failed', undo: await removeItem(tools, home, ACCOUNT, comment) });
  } catch (e) {
    if (written) await removeItem(tools, home, ACCOUNT, comment).catch(() => {});
    return out({ step: 'error', message: e instanceof Refused ? e.message : undefined });
  }
}

async function forget({ home, tools, write, timeouts }) {
  // 삭제는 setup의 예약 확인·넣기와 같은 잠금 안에서 한다. 진행 중인 setup은 예약이 없어진 것을 보고 멈추거나 자기 등록을 지운다.
  // 이 서비스의 다른 계정 항목은 건드리지 않는다.
  const r = await locked(tools, home, timeouts, 'forget', {});
  if (r.busy) throw new Refused('다른 slack-search가 키체인을 바꾸는 중이라 잠금을 얻지 못했습니다. 지우지 않았습니다. 잠시 뒤 forget을 다시 하세요.');
  const results = Array.isArray(r.results) ? r.results : ['failed'];
  if (r.message) throw new Refused(`${r.message}${results.includes('ok') ? ' 등록은 지웠지만 예약은 남았습니다. forget을 다시 하세요.' : ' 지우지 않았습니다.'}`);
  if (results.includes('failed')) throw new Refused('키체인에서 지우지 못했습니다.');
  if (!results.includes('ok')) { write('등록이 없습니다.\n'); return; }
  write('이 기기의 키체인 등록을 지웠습니다. Slack 쪽 승인 취소는 앱 설정에서 하세요.\n');
}

async function find({ home, tools, fetchImpl, write, types, limit, context }) {
  const reg = usable(await registration(tools, home));
  if (reg.none) throw new Refused('이 기기에 등록이 없습니다. 사람이 터미널에서 slack-search setup을 한 번 실행하세요. Infisical은 읽지 않았습니다.');
  write('키체인 확인 창이 뜨면 허용하세요. 그다음 검색어 대화상자가 뜹니다.\n');
  // 읽는 사이·검색어를 받는 사이 등록이 바뀌었으면(forget, 그 뒤 새 setup 등) 읽은 값을 쓰지 않는다.
  const unchanged = async () => {
    if ((await registration(tools, home)).mark !== reg.mark) throw new Refused('키체인 등록이 바뀌어 검색하지 않았습니다. 필요하면 다시 실행하세요.');
  };
  const token = await readToken(tools, home);
  await unchanged();
  const asked = await ask(tools);
  if (asked.closed) { write(`${asked.closed} 검색하지 않았습니다.\n`); return; }
  if (!asked.query.trim()) { write('검색어가 비어 검색하지 않았습니다.\n'); return; }
  await unchanged();
  const pages = render(await search(fetchImpl, { token, team: reg.team, user: reg.user }, { query: asked.query, types, limit, context, ready: unchanged }));
  await show(tools, pages);
  write('끝났습니다.\n');
}

/**
 * 실행. 주소(SLACK_API)·도구 경로는 고정이다. 시험만 opts로 fetchImpl·tools·platform을 바꾼다(가짜 Slack이 받은 주소를 확인).
 * 반환값은 종료 코드.
 */
export async function cli(argv, { home = homedir(), stdin = process.stdin, stdout = process.stdout, stderr = process.stderr,
  fetchImpl = fetch, tools = TOOLS, platform = process.platform, timeouts = TIMEOUTS } = {}) {
  const write = s => stdout.write(s);
  const onSignal = () => {
    if (!deferred.active) exitOnSignal();
    deferred.signaled = true;
    if (deferred.interrupt) stopAll();
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const s of signals) process.on(s, onSignal);
  try {
    const o = args(argv);
    if (o.help) { write(`${USAGE}\n`); return 0; }
    if (platform !== 'darwin') throw new Refused('macOS 로그인 키체인이 있는 개인 Mac에서만 씁니다.');
    if (!isTerminal(stdin, stdout)) throw new Refused('사람이 연 터미널에서만 실행합니다(입력·출력이 파이프이면 거절).');
    const [cmd, ...rest] = o._;
    if (cmd === 'setup' && !rest.length) { await setup({ home, team: o.team, user: o.user, tools, fetchImpl, write, timeouts }); return 0; }
    if (cmd === 'forget' && !rest.length) { await forget({ home, tools, write, timeouts }); return 0; }
    if (o._.length) throw new Refused('검색어는 인자로 받지 않습니다(셸 기록에 남음). 인자 없이 실행하면 대화상자에서 입력합니다.');
    if (o.team || o.user) throw new Refused('--team·--user는 setup에서만 씁니다.');
    const types = channelTypes(o.in);
    const limit = o.limit === undefined ? 10 : Number(o.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Refused('--limit은 1~20입니다.');
    await find({ home, tools, fetchImpl, write, types, limit, context: Boolean(o.context) });
    return 0;
  } catch (e) {
    stderr.write(`slack-search: ${e instanceof Error ? e.message : '실패했습니다.'}\n`);
    return e instanceof Refused ? 2 : 1;
  } finally {
    stopAll();
    for (const s of signals) process.off(s, onSignal);
  }
}

// ~/.local/bin/slack-search 같은 링크로 실행해도 본체로 알아본다(링크를 따라간 실제 경로로 비교).
const invoked = (() => { try { return realpathSync(process.argv[1] ?? '') === fileURLToPath(import.meta.url); } catch { return false; } })();
if (invoked) process.exit(await cli(process.argv.slice(2)));
