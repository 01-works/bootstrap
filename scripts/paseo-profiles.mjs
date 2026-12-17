// Paseo 프로필 병합과 에이전트 도구 제공 설정. 설정 검증·저장·reload는 Paseo CLI에 맡긴다.
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fields = ['name', 'provider', 'model', 'modeId', 'thinkingOptionId', 'featureValues', 'notes'];
// 모든 기기에 적용하는 데몬 설정.
const switches = [
  ['daemon.mcp.injectIntoAgents', '에이전트에 Paseo 도구 제공', true],  // yw-supervisor가 사용
  ['daemon.autoArchiveAfterMerge', '머지된 워크스페이스 자동 아카이브', false],
];

function validate(profiles) {
  if (!Array.isArray(profiles)) throw new Error('agentProfiles는 배열이어야 합니다');
  const ids = new Set();
  const names = new Set();
  for (const profile of profiles) {
    if (!profile || !['id', 'name', 'provider'].every(key => typeof profile[key] === 'string' && profile[key])) {
      throw new Error('프로필에 id, name, provider가 필요합니다');
    }
    if (ids.has(profile.id) || names.has(profile.name)) throw new Error('프로필 id 또는 이름이 중복됩니다');
    ids.add(profile.id);
    names.add(profile.name);
  }
}

export function mergeProfiles(existing, manifest, update = false) {
  validate(existing);
  validate(manifest.profiles);
  const profiles = structuredClone(existing);
  const changes = [];
  const drift = [];
  // 다른 역할이 이전 이름을 이어받아도 저장소가 관리하는 ID는 원래 역할을 따른다.
  const managedIds = new Set(manifest.profiles.map(p => p.id));
  // 이름으로 관리하던 Claude Builder와 이전 Pi 프로필이 함께 설치된 설정도 두 ID를 유지한다.
  const renamingPiBuilder = manifest.profiles.some(p => p.id === 'bootstrap-deepseek-pi' && p.name === 'Builder') &&
    manifest.profiles.some(p => p.id === 'bootstrap-builder' && p.name === 'Advanced Builder') &&
    profiles.some(p => p.id === 'bootstrap-deepseek-pi' && p.name === 'DeepSeek (Pi)' && p.provider === 'pi');
  const legacyBuilder = renamingPiBuilder && profiles.find(p =>
    !managedIds.has(p.id) && p.name === 'Builder' && p.provider === 'claude');
  for (const wanted of manifest.profiles) {
    const matches = profiles.filter(profile => {
      if (managedIds.has(profile.id)) return profile.id === wanted.id;
      if (profile === legacyBuilder) return wanted.id === 'bootstrap-builder';
      return profile.name === wanted.name || manifest.renames?.[profile.name] === wanted.name;
    });
    if (matches.length > 1) throw new Error(`프로필 매칭이 모호합니다: ${wanted.name}`);
    const current = matches[0];
    if (!current) {
      if (!update && profiles.some(p => p.name === wanted.name)) {
        drift.push(wanted.name);
        continue;
      }
      profiles.push(structuredClone(wanted));
      changes.push(`추가: ${wanted.name}`);
    } else if (fields.some(key => !isDeepStrictEqual(current[key], wanted[key]))) {
      if (!update) {
        drift.push(wanted.name);
        continue;
      }
      // 기존 ID·아이콘·색상 등은 유지하고 실행 설정은 제공자에 맞게 교체한다.
      // 제공자가 바뀌면 이전 제공자 전용 options가 새 세션의 설정 검증을 막으므로 지운다.
      if (current.provider !== wanted.provider) delete current.options;
      for (const key of fields) {
        delete current[key];
        if (Object.hasOwn(wanted, key)) current[key] = structuredClone(wanted[key]);
      }
      changes.push(`갱신: ${wanted.name}`);
    }
  }
  // 저장소에서 없앤 프로필. 저장소가 만든 ID일 때만 명시적 갱신에서 지운다.
  // 이름만 같은 프로필은 소유가 불분명하므로 지우지 않고 차이로 알린다.
  for (const { id, name } of manifest.removed ?? []) {
    const index = profiles.findIndex(profile => profile.id === id);
    if (index >= 0 && update) {
      changes.push(`제거: ${profiles[index].name}`);
      profiles.splice(index, 1);
    } else if (index >= 0 || profiles.some(profile => profile.name === name)) {
      drift.push(name);
    }
  }
  validate(profiles);
  return { profiles, changes, drift };
}

function main() {
  const args = process.argv.slice(2);
  let home = process.env.PASEO_HOME || join(homedir(), '.paseo');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--home' && args[i + 1] && !args[i + 1].startsWith('--')) home = args[++i];
    else if (!['--check', '--dry-run', '--update'].includes(args[i])) throw new Error(`알 수 없는 인자: ${args[i]}`);
  }
  home = resolve(home);
  const configPath = join(home, 'config.json');
  if (!existsSync(configPath)) {
    console.log('Paseo 설정 없음: ./bootstrap.sh --only paseo 가 첫 설정을 합니다.');
    if (!(args.includes('--dry-run') || process.env.DRY_RUN === '1')) process.exitCode = 2;
    return;
  }
  const original = readFileSync(configPath, 'utf8');
  const config = JSON.parse(original);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Paseo 설정은 객체여야 합니다');
  const manifest = JSON.parse(readFileSync(join(root, 'agents/paseo-profiles.json'), 'utf8'));
  const { profiles, changes, drift } = mergeProfiles(config.daemon?.agentProfiles ?? [], manifest, args.includes('--update'));
  for (const change of changes) console.log(change);
  for (const name of drift) console.log(`기존 설정 유지 (저장소와 다름): ${name}`);
  // 기존 설정에 쓸 값. 프로필과 데몬 설정 모두 바뀐 것이 있을 때만.
  const settings = [];
  if (changes.length) settings.push(['daemon.agentProfiles', JSON.stringify(profiles)]);
  for (const [key, label, value] of switches) {
    if (key.split('.').reduce((node, part) => node?.[part], config) !== value) {
      console.log(`${value ? '켜기' : '끄기'}: ${label} (${key})`);
      settings.push([key, JSON.stringify(value)]);
    }
  }
  if (args.includes('--check')) {
    if (settings.length || drift.length) process.exitCode = 1;
    else console.log('Paseo 프로필·도구 설정이 저장소와 일치합니다.');
    return;
  }
  if (!settings.length) {
    console.log('추가로 저장할 설정이 없습니다.');
    return;
  }
  if (args.includes('--dry-run') || process.env.DRY_RUN === '1') {
    console.log('[dry-run] Paseo CLI로 검증·저장·reload 예정');
    return;
  }
  if (readFileSync(configPath, 'utf8') !== original) throw new Error('Paseo 설정이 변경되었습니다. 다시 실행하세요.');
  const state = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'bootstrap/backup');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const backupDir = mkdtempSync(join(state, 'paseo-'));
  const backup = join(backupDir, 'config.json');
  copyFileSync(configPath, backup);
  chmodSync(backup, 0o600);
  console.log(`기존 설정 백업: ${backup}`);
  for (const [key, value] of settings) {
    const result = spawnSync('paseo', ['daemon', 'config', 'set', key, value, '--home', home], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Paseo 설정 적용 실패 (${key}). 앞의 값은 저장되었을 수 있습니다. CLI 출력의 저장·reload 상태를 확인하고 다시 실행하세요.`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) { console.error(`Paseo 프로필: ${error.message}`); process.exitCode = 1; }
}
