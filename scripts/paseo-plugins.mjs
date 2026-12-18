// Paseo 기본 플러그인의 버전·설정을 맞추고 목록에서 은퇴시킨 플러그인은 지운다.
// 개발용 폴더 설치와 다른 소스 설치는 건드리지 않는다.
// 설치·갱신은 실행 중인 데몬이 한다. 데몬이 꺼져 있으면 마지막 동기화 이후 목록이 바뀐 경우에만 데몬을 켠다.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { appRuntime, runAppScript } from './paseo-skills.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifestPath = join(root, 'agents/paseo-plugins.json');
const settingsClient = fileURLToPath(new URL('./paseo-plugins-settings-client.mjs', import.meta.url));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// github:owner/repo:path → Paseo가 기록하는 git 원격과 플러그인 경로. 레지스트리(owner/slug)는 null.
export function gitSource(source) {
  const match = /^github:([^/:]+\/[^/:]+):(.+)$/.exec(source);
  return match ? { remote: `https://github.com/${match[1]}.git`, pluginPath: match[2] } : null;
}

const sourceForm = source => gitSource(source) || /^[^/:\s]+\/[^/:\s]+$/.test(source);

// 설치 기록(identity)이 목록의 소스에서 온 것인지. 레지스트리는 npm·git 배포 모두 registry.id로 본다.
function sameSource(identity, source) {
  const git = gitSource(source);
  return git ? identity?.kind === 'git' && !identity.registry && identity.remote === git.remote && identity.pluginPath === git.pluginPath
    : identity?.registry?.id === source;
}

// 레지스트리 검토 버전: npm 배포는 version, git 배포는 commit.
export const reviewedTarget = target => target?.version ?? target?.commit;
const followsLatest = plugin => plugin.ref === 'latest' || plugin.version === 'latest';

export function validate(manifest) {
  if (!Array.isArray(manifest.plugins)) throw new Error('plugins는 배열이어야 합니다');
  if (manifest.retired !== undefined && !Array.isArray(manifest.retired)) throw new Error('retired는 배열이어야 합니다');
  const ids = new Set();
  for (const plugin of manifest.plugins) {
    if (!plugin || typeof plugin.id !== 'string' || !plugin.id || typeof plugin.source !== 'string' || !plugin.source) {
      throw new Error('플러그인에 id, source가 필요합니다');
    }
    if (ids.has(plugin.id)) throw new Error(`플러그인 id가 중복됩니다: ${plugin.id}`);
    ids.add(plugin.id);
    if (gitSource(plugin.source)) {
      if (plugin.ref !== 'latest' && !/^[0-9a-f]{40}$/.test(plugin.ref ?? '')) throw new Error(`${plugin.id}: git 소스는 ref에 latest 또는 커밋 전체 해시가 필요합니다`);
      if (plugin.version !== undefined) throw new Error(`${plugin.id}: git 소스에는 version 대신 ref를 씁니다`);
    } else if (plugin.ref !== undefined) {
      throw new Error(`${plugin.id}: 레지스트리 소스에는 ref 대신 version을 씁니다`);
    } else if (!sourceForm(plugin.source)) {
      throw new Error(`${plugin.id}: 지원하지 않는 소스입니다 (github:owner/repo:path 또는 레지스트리 owner/slug)`);
    } else if (typeof plugin.version !== 'string' || !plugin.version) {
      throw new Error(`${plugin.id}: 레지스트리 소스는 version이 필요합니다`);
    }
    if (plugin.settings === undefined) continue;
    if (!isObject(plugin.settings)) throw new Error(`${plugin.id}: settings는 객체여야 합니다`);
    for (const [id, values] of Object.entries(plugin.settings)) {
      if (!/^[a-z][a-z0-9_-]*$/.test(id) || !isObject(values) || !Object.keys(values).length) {
        throw new Error(`${plugin.id}: settings.${id}는 비어 있지 않은 키·값 객체여야 합니다`);
      }
    }
  }
  for (const plugin of manifest.retired ?? []) {
    if (!plugin || typeof plugin.id !== 'string' || !plugin.id || typeof plugin.source !== 'string' || !sourceForm(plugin.source)) {
      throw new Error('retired 항목에 id와 지원하는 source가 필요합니다');
    }
    if (ids.has(plugin.id)) throw new Error(`플러그인 id가 중복됩니다: ${plugin.id}`);
    ids.add(plugin.id);
  }
}

// 데몬에 저장된 플러그인 설정 값(Paseo의 plugin-settings/<플러그인>/<설정>.json). 없으면 빈 값, 읽을 수 없으면 null.
export function storedSettings(home, pluginId, settingsId) {
  try {
    const stored = JSON.parse(readFileSync(join(home, 'plugin-settings', pluginId, `${settingsId}.json`), 'utf8'));
    return isObject(stored?.values) ? stored.values : null;
  } catch (error) {
    return error.code === 'ENOENT' ? {} : null;
  }
}

// 목록이 정한 설정 키 중 저장값과 다른 것. 목록의 소스에서 설치되어 실행 중인 플러그인만 본다(설정은 실행 중인 플러그인이 받는다).
// 목록에 없는 키는 앱에서 바꾼 값을 그대로 둔다.
export function settingsDrift(manifest, listed, read) {
  if (!listed) return [];
  const drift = [];
  for (const plugin of manifest.plugins) {
    if (!plugin.settings) continue;
    const current = listed.find(item => item.id === plugin.id);
    if (!current || current.enabled === false || current.status !== 'running' || !sameSource(current.installation?.identity, plugin.source)) continue;
    for (const [id, values] of Object.entries(plugin.settings)) {
      const stored = read(plugin.id, id) ?? {};
      const keys = Object.keys(values).filter(key => !isDeepStrictEqual(stored[key], values[key]));
      if (keys.length) drift.push({ plugin: plugin.id, id, values, keys });
    }
  }
  return drift;
}

// 설정을 맞춰야 하는데 실행 중이 아닌 플러그인(목록의 소스, 켜짐). 데몬을 막 켠 직후에는 아직 시작하지 않았을 수 있다.
export function settingsNotRunning(manifest, listed) {
  return manifest.plugins.filter(plugin => {
    const current = plugin.settings && listed.find(item => item.id === plugin.id);
    return current && current.enabled !== false && current.status !== 'running' && sameSource(current.installation?.identity, plugin.source);
  }).map(plugin => plugin.id);
}

// listed: 데몬의 `paseo plugin ls --json` 결과. 데몬이 꺼져 있으면 null이고 설정의 ID만으로 판단한다.
export function planPlugins(config, manifest, listed) {
  validate(manifest);
  const installed = new Map(listed
    ? listed.map(plugin => [plugin.id, plugin])
    : Object.entries(config.plugins ?? {}).map(([id, plugin]) => [id, { id, enabled: plugin?.enabled !== false }]));
  const plan = { enable: config.pluginsEnabled !== true, install: [], update: [], remove: [], dev: [], foreign: [], disabled: [], stopped: [], retiredKept: [] };
  for (const wanted of manifest.plugins) {
    const current = installed.get(wanted.id);
    if (!current) {
      plan.install.push(wanted);
      continue;
    }
    if (current.enabled === false) plan.disabled.push(wanted.id);
    else if (listed && current.status !== 'running') plan.stopped.push({ id: wanted.id, status: current.status, error: current.error });
    if (!listed) continue;
    const identity = current.installation?.identity;
    const revision = current.installation?.currentRevision;
    if (identity?.kind === 'directory') plan.dev.push({ id: wanted.id, path: identity.path });
    else if (sameSource(identity, wanted.source)) {
      const target = wanted.ref ?? wanted.version;
      if (!followsLatest(wanted) && revision !== target) plan.update.push({ plugin: wanted, from: revision ?? '?' });
    } else plan.foreign.push({ id: wanted.id, source: current.source ?? identity?.kind ?? '?' });
  }
  // 은퇴한 플러그인은 목록의 소스에서 설치된 것만 지운다. 데몬이 꺼져 있으면 소스를 알 수 없어 판단하지 않는다.
  for (const retired of manifest.retired ?? []) {
    const current = listed && installed.get(retired.id);
    if (!current) continue;
    const identity = current.installation?.identity;
    if (sameSource(identity, retired.source)) plan.remove.push(retired);
    else plan.retiredKept.push({ id: retired.id, source: identity?.kind === 'directory' ? identity.path : current.source ?? identity?.kind ?? '?' });
  }
  return plan;
}

function paseo(args, options = {}) {
  const result = spawnSync('paseo', args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

function json(result) {
  try { return JSON.parse(result.stdout); } catch { return null; }
}

// 실행 중인 데몬의 플러그인 목록. 데몬이 꺼져 있으면 null.
function listPlugins(home) {
  const result = paseo(['plugin', 'ls', '--json', '--home', home]);
  if (result.status !== 0 && /DAEMON_NOT_RUNNING/.test(result.stdout + result.stderr)) return null;
  const list = result.status === 0 ? json(result) : null;
  if (!Array.isArray(list)) {
    const listTimedOut = /No response to plugin\.list\.request/.test(result.stdout + result.stderr);
    throw Object.assign(new Error(`플러그인 목록 확인 실패: ${listTimedOut ? 'plugin.list 시간 초과' : (result.stderr || result.stdout).trim().slice(0, 300)}`), { listTimedOut });
  }
  return list;
}

// Paseo가 관리형 설치마다 만드는 폴더 이름(UUID, 예전 git 설치는 앞에 커밋 12자리). 어느 홈이든 plugins/<id>/<설치 ID>에 둔다.
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const managedLayout = new RegExp(`/plugins/[^/]+/(?:[0-9a-f]{12}-)?${uuid}(?:/|$)`, 'i');
const inside = (root, path) => path === root || path.startsWith(root + sep);

// Paseo 설치 기록(plugins/sources.json의 항목)과 설치 경로가 서로 맞을 때만 소스를 돌려준다. 어긋나면 던진다.
function recordedIdentity(home, id, plugin, record) {
  const path = plugin?.path;
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path) throw new Error('path');
  if (plugin.enabled !== undefined && typeof plugin.enabled !== 'boolean') throw new Error('enabled');
  const managed = join(home, 'plugins');
  const real = realpathSync(path);
  if (!statSync(real).isDirectory()) throw new Error('directory');
  if (record === undefined) {
    // 기록이 없는 폴더 설치는 Paseo 관리 폴더 밖에 있어야 한다. 다른 홈의 관리형 경로도 출처를 알 수 없으므로 개발용으로 보지 않는다.
    if (managedLayout.test(path) || managedLayout.test(real) || inside(managed, path) || (existsSync(managed) && inside(realpathSync(managed), real))) throw new Error('unrecorded');
    return { kind: 'directory', path };
  }
  // <홈>/plugins/<id>/<설치 ID>/checkout/<플러그인 경로> 또는 .../node_modules/<패키지>/<플러그인 경로>
  // Paseo는 kind가 생략된 예전 기록만 git으로 읽는다.
  const { kind = 'git', remote, registry } = record;
  const git = kind === 'git' && typeof remote === 'string' && remote.trim() !== '';
  if (!git && kind !== 'npm') throw new Error('record');
  const layout = git ? `^(?:[0-9a-f]{12}-)?${uuid}/checkout(?:/(.+))?$` : `^${uuid}/node_modules/(?:@[^/]+/)?[^@/][^/]*(?:/|$)`;
  const match = new RegExp(layout).exec(relative(join(managed, id), path));
  // 실제 경로는 실제 관리 루트 아래 그 구조 그대로여야 한다. 중간 어디든 링크로 다른 곳을 가리키면 기록과 다른 설치일 수 있다.
  if (!match || real !== join(realpathSync(managed), relative(managed, path))) throw new Error('layout');
  if (registry !== undefined && typeof registry?.id !== 'string') throw new Error('registry');
  return git ? { kind: 'git', registry, remote, pluginPath: match[1] ?? '.' } : { kind: 'npm', registry };
}

// 데몬의 plugin.list는 플러그인마다 git rev-parse를 공용 git 대기열에 넣어, 대기열이 밀리면 CLI 제한(60초)을 넘긴다.
// 그때 git을 쓰지 않는 카탈로그와 설치 기록으로 "이미 목록과 일치함"만 확인한다 (agents/paseo.md#플러그인-목록-시간-초과).
// 하나라도 확인할 수 없거나 바꿀 것이 있으면 던진다. 파일·RPC 오류 원문에는 비밀값이 섞일 수 있어 출력하지 않는다.
function verifyFromCatalog(home, manifest) {
  let matched = false;
  try {
    const runtime = appRuntime();
    const result = runtime && runAppScript(runtime, settingsClient, home, { BOOTSTRAP_PLUGIN_CATALOG: '1' });
    const running = result?.status === 0 ? json(result) : null;
    const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    const sources = join(home, 'plugins/sources.json');
    const records = existsSync(sources) ? JSON.parse(readFileSync(sources, 'utf8')) : {};
    if (Array.isArray(running) && isObject(config.plugins) && isObject(records)) {
      const ids = [...manifest.plugins, ...manifest.retired ?? []].map(plugin => plugin.id);
      const listed = ids.filter(id => Object.hasOwn(config.plugins, id)).map(id => ({
        id,
        enabled: config.plugins[id]?.enabled !== false,
        status: running.includes(id) ? 'running' : 'failed',
        installation: { identity: recordedIdentity(home, id, config.plugins[id], Object.hasOwn(records, id) ? records[id] : undefined) }
      }));
      const plan = planPlugins(config, manifest, listed);
      const drift = settingsDrift(manifest, listed, (plugin, id) => storedSettings(home, plugin, id));
      // 설정에 없는데 실행 중이면 데몬과 파일이 어긋난 것이다.
      const unknown = ids.some(id => running.includes(id) && !listed.some(plugin => plugin.id === id));
      matched = !unknown && !pending(plan) && !drift.length && !plan.foreign.length && !plan.disabled.length && !plan.stopped.length;
    }
  } catch { /* 아래의 고정 메시지로 실패한다 */ }
  if (!matched) throw new Error('플러그인 목록 확인 실패: plugin.list 시간 초과. 대신 쓴 조회로는 목록과 일치하는지 확인하지 못했습니다(바꿀 것이 있거나 기록·RPC를 확인할 수 없음). 아무것도 바꾸지 않았습니다');
}

function requireList(home) {
  const list = listPlugins(home);
  if (!list) throw new Error('Paseo 데몬에 연결할 수 없습니다');
  return list;
}

function report(plan) {
  if (plan.enable) console.log('켜기: 플러그인 사용 (pluginsEnabled)');
  for (const plugin of plan.install) console.log(`설치 필요: ${plugin.id} (${plugin.source})`);
  for (const { plugin, from } of plan.update) console.log(`버전 맞춤 필요: ${plugin.id} ${from} → ${plugin.ref ?? plugin.version}`);
  for (const plugin of plan.remove) console.log(`제거 필요 (목록에서 은퇴): ${plugin.id}`);
  for (const { id, source } of plan.retiredKept) console.log(`은퇴했지만 다른 소스 설치 (유지): ${id} ${source}`);
  for (const { id, path } of plan.dev) console.log(`개발 중 (폴더 설치, 유지): ${id} ${path}`);
  for (const { id, source } of plan.foreign) console.log(`다른 소스 설치 (유지): ${id} ${source}`);
  for (const id of plan.disabled) console.log(`꺼진 상태 (유지): ${id}`);
  for (const { id, status, error } of plan.stopped) console.log(`실행 안 됨: ${id} (${status}${error ? `: ${error}` : ''})`);
}

const pending = plan => plan.enable || plan.install.length || plan.update.length || plan.remove.length;
const reportDrift = drift => drift.forEach(({ plugin, id, keys }) => console.log(`설정 맞춤 필요: ${plugin} ${id} (${keys.join(', ')})`));

// 앱의 Node 런타임으로 설정 RPC를 부른다. 결과는 호출한 쪽이 저장값을 다시 읽어 확인한다.
// 앱 CLI가 아니면(npm 설치) 맞출 수 없으므로 false: 알리기만 하고 실패로 치지 않는다(doctor는 차이를 계속 경고한다).
function applySettings(home, drift) {
  const runtime = appRuntime();
  if (!runtime) {
    console.log('설정 맞춤 불가: PATH의 paseo가 Paseo 앱 안의 CLI가 아닙니다. 앱의 플러그인 설정에서 맞추세요');
    return false;
  }
  const result = runAppScript(runtime, settingsClient, home, {
    BOOTSTRAP_PLUGIN_SETTINGS: JSON.stringify(drift.map(({ plugin, id, values }) => ({ plugin, id, values })))
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (output) console.log(output.slice(0, 1000));
  if (result.status !== 0) console.log(`설정 클라이언트 실패: 종료 ${result.status ?? result.signal}${result.error ? ` (${result.error.message})` : ''}`);
  return true;
}

function syncedPath(home) {
  const state = process.env.XDG_STATE_HOME || join(homedir(), '.local/state');
  return join(state, 'bootstrap/paseo-plugins', createHash('sha256').update(home).digest('hex').slice(0, 16));
}

// 레지스트리는 검토된 버전만 준다. 그 버전이 목록에서 승인한 버전일 때만 받는다.
// 결과: 'ok' 갱신함, 'kept' 검토 버전이 달라 유지, 'failed' 확인·갱신 실패.
function updateRegistry(home, plugin) {
  const result = paseo(['plugin', 'update', plugin.id, '--check', '--json', '--home', home]);
  const preview = json(result)?.[0];
  if (result.status !== 0 || !preview || preview.outcome === 'error') {
    console.log(`레지스트리 확인 실패: ${plugin.id} ${preview?.error ?? (result.stderr || result.stdout).trim().slice(0, 200)}`);
    return 'failed';
  }
  const target = reviewedTarget(preview.target);
  if (target !== plugin.version) {
    console.log(`유지: ${plugin.id} 레지스트리 검토 버전(${target ?? preview.outcome})이 목록의 ${plugin.version}과 다릅니다`);
    return 'kept';
  }
  return paseo(['plugin', 'update', plugin.id, '--yes', '--home', home], { stdio: 'inherit' }).status === 0 ? 'ok' : 'failed';
}

function apply(home, config, manifest) {
  const failed = new Set();
  const kept = new Set();
  const touched = new Set();
  let enabled = config.pluginsEnabled === true;
  let plan = planPlugins(config, manifest, requireList(home));
  if (plan.enable) {
    enabled = paseo(['daemon', 'config', 'set', 'pluginsEnabled', 'true', '--home', home], { stdio: 'inherit' }).status === 0;
    if (!enabled) failed.add('pluginsEnabled');
  }
  for (const plugin of plan.install) {
    console.log(`설치: ${plugin.id}`);
    touched.add(plugin.id);
    const ref = plugin.ref && !followsLatest(plugin) ? ['--ref', plugin.ref] : [];
    if (paseo(['plugin', 'install', plugin.source, '--id', plugin.id, ...ref, '--home', home], { stdio: 'inherit' }).status !== 0) failed.add(plugin.id);
  }
  for (const plugin of plan.remove) {
    console.log(`제거: ${plugin.id} (목록에서 은퇴)`);
    if (paseo(['plugin', 'remove', plugin.id, '--home', home], { stdio: 'inherit' }).status !== 0) failed.add(plugin.id);
  }
  // 레지스트리 설치는 그때의 검토 버전이 들어오므로 다시 보고 맞춘다.
  if (plan.install.length) plan = planPlugins({ ...config, pluginsEnabled: enabled }, manifest, requireList(home));
  for (const { plugin } of plan.update) {
    console.log(`버전 맞춤: ${plugin.id} → ${plugin.ref ?? plugin.version}`);
    touched.add(plugin.id);
    if (plugin.ref) {
      if (paseo(['plugin', 'update', plugin.id, '--ref', plugin.ref, '--home', home], { stdio: 'inherit' }).status !== 0) failed.add(plugin.id);
    } else {
      const outcome = updateRegistry(home, plugin);
      if (outcome === 'failed') failed.add(plugin.id);
      if (outcome === 'kept') kept.add(plugin.id);
    }
  }
  // 명령의 종료 코드만 믿지 않고 결과를 다시 읽어 확인한다.
  // 설정은 실행 중인 플러그인이 받으므로, 데몬을 막 켰거나 방금 설치해 아직 실행 중이 아니면 잠시(10초) 기다린다.
  let list = requireList(home);
  for (let waited = 0; settingsNotRunning(manifest, list).length && waited < 10; waited++) {
    spawnSync('sleep', ['1']);
    list = requireList(home);
  }
  const after = planPlugins({ ...config, pluginsEnabled: enabled }, manifest, list);
  const read = (plugin, id) => storedSettings(home, plugin, id);
  const drift = settingsDrift(manifest, list, read);
  const settingsApplied = !drift.length || applySettings(home, drift);
  if (settingsApplied) for (const { plugin, id } of settingsDrift(manifest, list, read)) failed.add(`${plugin} 설정 ${id}`);
  // 설정을 확인하지 못한 채로 동기화 기록을 남기면, 데몬이 꺼진 다음 실행이 다시 맞추지 않는다.
  const unverified = settingsNotRunning(manifest, list);
  for (const id of unverified) console.log(`설정 확인 못 함: ${id} 실행 중 아님. 다음 실행에서 다시 맞춥니다`);
  for (const plugin of after.install) failed.add(plugin.id);
  for (const { plugin } of after.update) if (!kept.has(plugin.id)) failed.add(plugin.id);
  for (const plugin of after.remove) failed.add(plugin.id);
  for (const { id, status } of after.stopped) if (touched.has(id)) failed.add(`${id}(${status})`);
  if (failed.size) throw new Error(`실패: ${[...failed].join(', ')}. paseo plugin ls·paseo plugin logs <id> 로 원인을 확인하고 다시 실행하세요`);
  return settingsApplied && !unverified.length;
}

// 자체 플러그인은 그 폴더를 마지막으로 바꾼 main의 커밋(그 커밋의 CI가 하나 이상 있고 모두 성공일 때),
// 레지스트리는 이 기기에서 본 검토 버전으로 목록을 올린다.
function bump(home, manifest) {
  let changed = false;
  const gh = args => spawnSync('gh', ['api', ...args], { encoding: 'utf8' });
  for (const plugin of manifest.plugins) {
    if (followsLatest(plugin)) continue;
    const git = gitSource(plugin.source);
    let target;
    if (git) {
      const repo = git.remote.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
      const last = gh([`repos/${repo}/commits?sha=main&path=${encodeURIComponent(git.pluginPath)}&per_page=1`, '--jq', '.[0].sha']);
      target = last.status === 0 ? last.stdout.trim() : '';
      if (!/^[0-9a-f]{40}$/.test(target)) { console.log(`건너뜀: ${plugin.id} 변경 기록 확인 실패 (gh 로그인 확인)`); continue; }
      if (target === plugin.ref) { console.log(`최신: ${plugin.id}`); continue; }
      const runs = gh([`repos/${repo}/commits/${target}/check-runs`, '--jq', '.check_runs[] | .status + " " + (.conclusion // "")']);
      if (runs.status !== 0) { console.log(`건너뜀: ${plugin.id} CI 결과 확인 실패 (gh 로그인 확인)`); continue; }
      const lines = runs.stdout.split('\n').filter(Boolean);
      const bad = lines.filter(line => !/^completed (success|skipped|neutral)$/.test(line));
      if (!lines.length || bad.length) {
        console.log(`건너뜀: ${plugin.id} ${target.slice(0, 7)}의 CI가 없거나 끝나지 않았거나 실패 (${bad.join(', ') || '기록 없음'})`);
        continue;
      }
      plugin.ref = target;
    } else {
      const result = paseo(['plugin', 'update', plugin.id, '--check', '--json', '--home', home]);
      const preview = json(result)?.[0];
      target = reviewedTarget(preview?.target) ?? (preview?.outcome === 'current' ? preview?.current?.currentRevision : undefined);
      if (!target) {
        console.log(`건너뜀: ${plugin.id} 레지스트리 검토 버전 확인 실패 (데몬이 켜져 있고 이 기기에 레지스트리로 설치되어 있어야 함)`);
        continue;
      }
      if (target === plugin.version) { console.log(`최신: ${plugin.id}`); continue; }
      plugin.version = target;
    }
    console.log(`올림: ${plugin.id} → ${target}`);
    changed = true;
  }
  if (!changed) return;
  const line = plugin => `{ ${Object.entries(plugin).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(', ')} }`;
  const list = (key, items) => `  "${key}": [\n${items.map(plugin => `    ${line(plugin)}`).join(',\n')}\n  ]`;
  const sections = [list('plugins', manifest.plugins), ...(manifest.retired?.length ? [list('retired', manifest.retired)] : [])];
  writeFileSync(manifestPath, `{\n${sections.join(',\n')}\n}\n`);
  console.log('agents/paseo-plugins.json을 고쳤습니다. 커밋·push하면 자동 갱신으로 모든 기기에 적용됩니다.');
}

function main() {
  const args = process.argv.slice(2);
  let home = process.env.PASEO_HOME || join(homedir(), '.paseo');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--home' && args[i + 1] && !args[i + 1].startsWith('--')) home = args[++i];
    else if (!['--check', '--dry-run', '--bump'].includes(args[i])) throw new Error(`알 수 없는 인자: ${args[i]}`);
  }
  home = resolve(home);
  const check = args.includes('--check');
  const dryRun = args.includes('--dry-run') || process.env.DRY_RUN === '1';
  const raw = readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  validate(manifest);
  if (args.includes('--bump')) return bump(home, manifest);
  const configPath = join(home, 'config.json');
  if (!existsSync(configPath)) {
    console.log('Paseo 설정 없음: ./bootstrap.sh --only paseo 가 첫 설정을 합니다.');
    if (!dryRun) process.exitCode = 2;
    return;
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Paseo 설정은 객체여야 합니다');
  const digest = createHash('sha256').update(raw).digest('hex');
  const synced = syncedPath(home);
  const inSync = existsSync(synced) && readFileSync(synced, 'utf8').trim() === digest;
  let listed;
  try { listed = listPlugins(home); }
  catch (error) {
    // 고정 버전은 설치된 커밋을 비교해야 하므로 대신 조회하지 않는다.
    if (!error.listTimedOut || !manifest.plugins.every(followsLatest)) throw error;
    verifyFromCatalog(home, manifest);
    console.log('경고: plugin.list 시간 초과로 git을 쓰지 않는 조회를 썼습니다. 설치된 커밋은 확인하지 못했습니다.');
    console.log('Paseo 플러그인이 저장소 목록과 일치합니다.');
    if (!check && !dryRun && !inSync) writeSynced(synced, digest);
    return;
  }
  const plan = planPlugins(config, manifest, listed);
  const drift = settingsDrift(manifest, listed, (plugin, id) => storedSettings(home, plugin, id));
  report(plan);
  reportDrift(drift);

  if (check) {
    const offline = !listed && !inSync;
    if (offline) console.log('데몬이 꺼져 있고 마지막으로 맞춘 뒤 목록이 바뀌었습니다.');
    if (pending(plan) || drift.length || offline || plan.foreign.length || plan.disabled.length || plan.stopped.length) process.exitCode = 1;
    else console.log(`Paseo 플러그인이 저장소 목록과 일치합니다${listed ? '' : ' (데몬이 꺼져 있어 버전·실행 상태는 확인 못 함)'}.`);
    return;
  }
  // 데몬이 꺼져 있으면 이 기기에서 마지막으로 맞춘 기록만 본다. 그 뒤 목록이 바뀌었을 때만 데몬을 잠시 켠다.
  if (!listed && inSync) {
    console.log('데몬이 꺼져 있고 마지막으로 맞춘 뒤 목록이 바뀌지 않았습니다.');
    return;
  }
  if (listed && !pending(plan) && !drift.length) {
    console.log('맞출 플러그인이 없습니다.');
    if (!inSync && !dryRun) writeSynced(synced, digest);
    return;
  }
  if (dryRun) {
    console.log(`[dry-run] Paseo CLI로 맞출 예정${listed ? '' : ' (데몬을 잠시 켜서 확인)'}`);
    return;
  }
  if (!listed) {
    // 데몬이 이 실행의 환경을 물려받지 않게 한다 (65-paseo.sh의 onboard와 같은 이유).
    console.log('플러그인을 맞추려고 Paseo 데몬을 잠시 켭니다.');
    const env = { ...process.env };
    for (const key of ['BOOTSTRAP_UNATTENDED', 'BOOTSTRAP_LOCKED', 'BOOTSTRAP_RESULTS']) delete env[key];
    const started = paseo(['daemon', 'start', '--home', home, '--timeout', '120'], { stdio: ['ignore', 'inherit', 'inherit'], env });
    if (started.status !== 0) throw new Error('Paseo 데몬 시작 실패');
  }
  try {
    if (apply(home, config, manifest)) writeSynced(synced, digest);
  } finally {
    // 꺼져 있던 데몬은 다시 끈다. 켜 둔 채 두면 백그라운드 실행에서 띄운 데몬이 계속 남는다.
    if (!listed && paseo(['daemon', 'stop', '--home', home], { stdio: ['ignore', 'inherit', 'inherit'] }).status !== 0) {
      console.log('경고: 잠시 켠 Paseo 데몬을 끄지 못했습니다 (paseo daemon stop)');
    }
  }
}

function writeSynced(path, digest) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${digest}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) { console.error(`Paseo 플러그인: ${error.message}`); process.exitCode = 1; }
}
