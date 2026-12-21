// Infisical bootstrap 프로젝트의 값을 로그인한 CLI 프로필로 읽는다. Orca·Sites 스크립트가 함께 쓴다.
import { spawn } from 'node:child_process';

// 기본 위치는 기기 배치표다.
export const INFISICAL = { domain: 'https://app.infisical.com/api', projectId: '3ce526b3-d09b-4c7e-b116-873ce8a9cd2f', env: 'prod', path: '/hosts', key: 'HOST_WORK' };
// Infisical CLI(v0.45.13 packages/util/secrets.go)가 백업 값을 낼 때 stderr에 쓰는 경고.
const OFFLINE_BACKUP = /serving secrets from last successful fetch|Unable to fetch the latest secret/i;

// runGroup이 띄워 아직 끝나지 않은 그룹(pid). 분리된 그룹은 터미널 신호를 받지 않으므로,
// 신호로 먼저 끝나는 호출자는 killGroups()로 정리한다.
const liveGroups = new Set();
export function killGroups() {
  for (const pid of liveGroups) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
  liveGroups.clear();
}

// 자식을 새 프로세스 그룹으로 띄운다. 끝나거나 시간이 지나면 그룹 전체를 SIGKILL로 끝낸다
// (만료된 Infisical 세션이 띄우는 브라우저 재로그인 같은 손자 프로세스를 남기지 않는다).
export function runGroup(command, args, options, deadline) {
  return new Promise(resolvePromise => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) return resolvePromise({ error: { code: 'ETIMEDOUT' } });
    let stdout = '', stderr = '', timedOut = false, error = null;
    const child = spawn(command, args, { ...options, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (child.pid) liveGroups.add(child.pid);
    const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
    const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeout);
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', spawnError => { error = spawnError; clearTimeout(timer); liveGroups.delete(child.pid); resolvePromise({ error }); });
    child.on('exit', killGroup);
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      liveGroups.delete(child.pid);
      if (timedOut) resolvePromise({ error: { code: 'ETIMEDOUT' } });
      else if (error) resolvePromise({ error });
      else resolvePromise({ status, signal, stdout, stderr });
    });
  });
}

// 로그인·프로젝트 접근을 한 번 확인하고, 같은 로그인 프로필로 값을 하나씩 읽는 get을 돌려준다. { get } 또는 { code }(짧은 이유).
// 만료된 세션에서 secrets get이 재로그인을 띄우지 않게 먼저 확인한다.
export async function openSecrets(run) {
  const env = { ...process.env };
  delete env.INFISICAL_TOKEN;  // 로그인 프로필로만 읽는다
  const infisical = args => run('infisical', [...args, '--silent'], { cwd: '/', env });
  const cliCode = ({ error }) => !error ? null : error.code === 'ENOENT' ? 'infisical 없음'
    : error.code === 'ETIMEDOUT' ? '시간 초과' : `infisical 실행 실패(${error.code})`;
  const login = await infisical(['profile', 'current', '--plain']);
  if (cliCode(login)) return { code: cliCode(login) };
  const profile = login.stdout.trim();
  if (login.status !== 0 || !profile || profile.includes('\n')) return { code: 'infisical 미로그인' };
  const scope = ['--profile', profile, '--domain', INFISICAL.domain];
  const checks = [[['login', 'status'], 'infisical 미로그인'], [['secrets-manager', 'projects', 'get', INFISICAL.projectId], '프로젝트 접근 안 됨']];
  for (const [command, code] of checks) {
    const checked = await infisical([...command, ...scope]);
    if (cliCode(checked)) return { code: cliCode(checked) };
    if (checked.status !== 0) return { code };
  }
  // bootstrap 프로젝트 path(기본 /hosts)의 값 하나. { text } 또는 { code }. 키가 없으면 CLI는 종료 0에 빈 값을 낸다.
  const get = async (key, personal = false, path = INFISICAL.path) => {
    const got = await infisical(['secrets', 'get', key, ...scope, '--projectId', INFISICAL.projectId,
      '--env', INFISICAL.env, '--path', path, '--plain', '--expand=false', '--secret-overriding=' + personal, '--include-imports=false']);
    if (cliCode(got)) return { code: cliCode(got) };
    // 오프라인이면 CLI가 마지막 백업을 내고 stderr에 경고한다. 백업은 --secret-overriding·--include-imports 범위를 구분하지 않아
    // 다른 범위의 값일 수 있고, 다음 주기에 바로잡힌다는 보장도 없으므로 버린다.
    if (OFFLINE_BACKUP.test(got.stderr)) return { code: '오프라인 백업 값' };
    if (got.status !== 0) return { code: `조회 실패(종료 ${got.status ?? got.signal})` };
    return got.stdout.trim() ? { text: got.stdout } : { code: '키 없음' };
  };
  return { get };
}

// Infisical /hosts에서 값 하나를 읽는다(기본 배치표). { text } 또는 { code }(짧은 건너뜀 이유). 오프라인이면 CLI의 백업 값 대신 건너뛴다.
export async function readSecret(run, key = INFISICAL.key, personal = false) {
  const opened = await openSecrets(run);
  return opened.code ? { code: opened.code } : opened.get(key, personal);
}
