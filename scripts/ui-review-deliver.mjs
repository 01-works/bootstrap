#!/usr/bin/env node
// 검토함(ui-review)의 새 답을 물어본 Paseo 에이전트에게 알린다 (agents/paseo.md "작업 배치").
// 검토함 서버나 Sites 서버가 답마다 실행하고 stdin으로 JSON {"decisionId","answerSeq","asker":{"agentId","serverId"},"tool"?}을 준다.
// tool은 받는 에이전트가 답을 확인할 명령이다: "ui-review"(없을 때 기본) 또는 "sites".
// 알림일 뿐 승인이 아니다. 질문과 답 원문은 받지도 보내지도 않고, 받는 에이전트가 장부에서 현재 답을 확인한다.
// 종료 코드: 0 상대 Paseo가 접수함, 3 보낼 수 없음(보관되었거나 없는 에이전트·잘못된 입력, 다시 보내지 않는다), 1 그 밖의 실패(나중에 다시).
// 보관된 에이전트는 메시지를 받으면 다시 깨어나므로 보내기 직전에 확인한다.
// 다른 기기의 데몬 비밀번호는 Infisical에서 읽어 그 명령의 환경변수로만 넘긴다. 주소·serverId·비밀번호는 출력하지 않는다.
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSecret, runGroup } from './paseo-host-work.mjs';

const TIMEOUT_MS = 50_000;
const AGENT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SERVER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DECISION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
// 모든 기기가 같은 데몬 비밀번호를 쓰므로 Tailscale 주소 대역(100.64.0.0/10)에만 보낸다.
const TARGET = /^tcp:\/\/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}:\d+$/;
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);

class Failure extends Error {
  constructor(message, code = 1) { super(message); this.code = code; }
}

export function parseInput(text) {
  let input;
  try { input = JSON.parse(text); } catch { throw new Failure('입력이 JSON이 아님', 3); }
  const { decisionId, answerSeq, asker, tool = 'ui-review' } = input ?? {};
  if (!matches(DECISION_ID, decisionId) || !Number.isSafeInteger(answerSeq) || answerSeq < 1
      || !matches(AGENT_ID, asker?.agentId) || !matches(SERVER_ID, asker?.serverId)
      || !Object.hasOwn(TOOLS, tool)) throw new Failure('입력 형식 오류', 3);
  return { decisionId, answerSeq, agentId: asker.agentId, serverId: asker.serverId, tool };
}

const TOOLS = {
  'ui-review': ({ decisionId, answerSeq }) =>
    `[검토함 자동 알림 · 승인 아님] 결정 ${decisionId}에 새 답이 있습니다. ui-review item ${decisionId} 로 현재 답을 확인하고, 맡은 일이면 ui-review ack ${decisionId} --answer ${answerSeq} 가 성공한 뒤에만 진행하세요. ui-review는 검토함 서버 기기에서 실행합니다. 이미 처리했거나 다른 세션에 넘긴 일이면 넘어가세요.`,
  sites: ({ decisionId, answerSeq }) =>
    `[Sites 자동 알림 · 승인 아님] 결정 ${decisionId}에 새 답이 있습니다. sites decision ${decisionId} 로 현재 답을 확인하고, 맡은 일이면 sites ack ${decisionId} --answer ${answerSeq} 가 성공한 뒤에만 진행하세요. 이미 처리했거나 다른 세션에 넘긴 일이면 넘어가세요.`,
};
export const message = input => TOOLS[input.tool ?? 'ui-review'](input);

// 등록 host 중 같은 serverId로 연결된 것 하나의 주소. 꺼짐·끊김·중복이면 실패로 둔다.
export function pickTarget(hosts, serverId) {
  const found = hosts.filter(host => host?.serverId === serverId && host.enabled !== false && host.status === 'online');
  if (found.length !== 1) throw new Failure(found.length ? '받는 기기 등록이 여러 개' : '받는 기기가 연결되어 있지 않음');
  if (!matches(TARGET, found[0].targetDescription)) throw new Failure('받는 기기가 Tailscale 연결이 아님');
  return found[0].targetDescription;
}

const errorCode = result => {
  try { return JSON.parse(result.stderr || result.stdout).error.code; } catch { return null; }
};

async function deliver(text) {
  const input = parseInput(text);
  const deadline = Date.now() + TIMEOUT_MS;
  // runGroup은 자식을 따로 묶으므로, 검토함 서버가 이 스크립트를 멈추면 실행 중인 자식도 함께 끝낸다.
  const stopping = new AbortController();
  process.once('SIGTERM', () => stopping.abort());
  const run = (command, args, options = {}) => stopping.signal.aborted ? { error: { code: 'ABORT_ERR' } }
    : runGroup(command, args, { ...options, signal: stopping.signal, killSignal: 'SIGKILL' }, deadline);
  const env = { ...process.env };
  delete env.PASEO_AGENT_ID;  // 다른 에이전트가 보낸 것처럼 보이지 않게 한다
  delete env.PASEO_PASSWORD;
  delete env.PASEO_HOST;  // 대상은 아래에서 정한다
  const paseo = async (args, what) => {
    const result = await run('paseo', args, { cwd: '/', env });
    if (!result.error && result.status === 0) {
      try { return JSON.parse(result.stdout); } catch { return null; }  // 접수된 전송을 출력 형식 때문에 다시 보내지 않는다
    }
    const code = errorCode(result);
    throw new Failure(`${what} 실패 (${code ?? result.error?.code ?? `종료 ${result.status ?? result.signal}`})`, code === 'AGENT_NOT_FOUND' ? 3 : 1);
  };

  let self;
  try { self = readFileSync(join(process.env.PASEO_HOME || join(homedir(), '.paseo'), 'server-id'), 'utf8').trim(); } catch {}
  if (!self) throw new Failure('이 기기의 server-id를 읽지 못함');
  const at = [];
  if (input.serverId !== self) {
    const hosts = await paseo(['host', 'ls', '--json'], '기기 목록');
    at.push('--host', pickTarget(Array.isArray(hosts) ? hosts : [], input.serverId));
    const password = await readSecret(run, 'PASEO_DAEMON_PASSWORD');
    if (password.code) throw new Failure(`데몬 비밀번호 조회 안 됨 (${password.code})`);
    env.PASEO_PASSWORD = password.text.trim();
  }

  const agent = await paseo(['agent', 'inspect', input.agentId, ...at, '--json'], '에이전트 확인');
  if (agent?.Id !== input.agentId || typeof agent.Archived !== 'boolean') throw new Failure('에이전트 확인 형식 오류');
  if (agent.Archived) throw new Failure('보관된 에이전트', 3);
  await paseo(['send', input.agentId, message(input), ...at, '--behavior', 'queue', '--no-wait', '--json'], '전송');
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await deliver(readFileSync(0, 'utf8'));
  } catch (error) {
    console.error(`검토함 알림: ${error instanceof Failure ? error.message : '알 수 없는 오류'}`);
    process.exitCode = error instanceof Failure ? error.code : 1;
  }
}
