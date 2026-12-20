// Orca 플러그인 목록(agents/orca-plugins.json)을 기기 역할(공통·호스팅)에 맞춰 멱등적으로 확인·설치한다 (agents/orca.md#플러그인).
// 이미 설치된 플러그인은 건너뛰고, orca CLI가 없거나 Orca 런타임이 꺼져 있으면 실패로 bootstrap을 깨지 않고 안내 후 건너뛴다.
// trusted-worker 플러그인은 자동 승인하지 않고, orca plugin install의 approval_required(종료 3) 결과를 보여 준 뒤 수동 작업 대기(2)로 남긴다.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const MANIFEST_PATH = join(root, 'agents/orca-plugins.json');
export const ORCA_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca';
export const LIST_TIMEOUT_MS = 15_000;
export const INSTALL_TIMEOUT_MS = 60_000;

const VALID_KINDS = new Set(['marketplace', 'git']);
const VALID_SCOPES = new Set(['all', 'hosting']);
const RUNTIME_OFF_RE = /econnrefused|econnreset|enotfound|not running|cannot connect|failed to connect|connect\s|socket|offline|unavailable|unreachable|no local orca|start orca/i;

export function validateManifest(manifest) {
  if (!manifest || !Array.isArray(manifest.plugins)) {
    throw new Error('plugins는 배열이어야 합니다');
  }
  const keys = new Set();
  for (const plugin of manifest.plugins) {
    if (!plugin || typeof plugin !== 'object') throw new Error('플러그인 항목이 객체가 아닙니다');
    for (const field of ['key', 'source', 'kind', 'repository', 'scope']) {
      if (typeof plugin[field] !== 'string' || !plugin[field].trim()) {
        throw new Error(`플러그인에 ${field}가 필요합니다`);
      }
    }
    if (keys.has(plugin.key)) throw new Error(`플러그인 key가 중복됩니다: ${plugin.key}`);
    keys.add(plugin.key);
    if (!VALID_KINDS.has(plugin.kind)) throw new Error(`${plugin.key}: 지원하지 않는 kind입니다 (${plugin.kind})`);
    if (!VALID_SCOPES.has(plugin.scope)) throw new Error(`${plugin.key}: 지원하지 않는 scope입니다 (${plugin.scope})`);
  }
  return manifest;
}

// 호스팅 기기 판별: 명시적 표시 파일(~/.config/bootstrap/hosting)이 있거나
// ~/.cloudflared/에 Cloudflare Tunnel 설정 파일(*.yml, *.yaml)이 있으면 호스팅 기기로 본다.
// 디렉터리와 Cloudflare Access 클라이언트 토큰(*-jwks, *-token)은 제외한다.
export function isHostingMachine({
  home = homedir(),
  configHome = process.env.XDG_CONFIG_HOME || join(home, '.config'),
} = {}) {
  if (existsSync(join(configHome, 'bootstrap', 'hosting'))) return true;
  const cloudflaredDir = join(home, '.cloudflared');
  if (!existsSync(cloudflaredDir)) return false;
  try {
    return readdirSync(cloudflaredDir, { withFileTypes: true }).some(entry => {
      if (!/\.ya?ml$/i.test(entry.name)) return false;
      if (entry.isFile()) return true;
      if (entry.isSymbolicLink()) {
        try { return statSync(join(cloudflaredDir, entry.name)).isFile(); } catch { return false; }
      }
      return false;
    });
  } catch {
    return false;
  }
}

export function selectPlugins(manifest, { hosting = false } = {}) {
  validateManifest(manifest);
  return manifest.plugins.filter(plugin => plugin.scope === 'all' || (plugin.scope === 'hosting' && hosting));
}

export function parseInstalledPlugins(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!parsed || parsed.ok !== true || !Array.isArray(parsed.result?.plugins)) {
    return null;
  }
  return new Map(parsed.result.plugins.map(plugin => [plugin.pluginKey, plugin]));
}

function formatGrantItems(items) {
  if (!items) return [];
  if (Array.isArray(items)) {
    return items.map(item => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        const label = item.kind || item.id || item.name || item.type;
        if (label && item.description) return `${label} (${item.description})`;
        return label || item.title || item.description || null;
      }
      return null;
    }).filter(Boolean);
  }
  if (typeof items === 'object') {
    const out = [];
    for (const [group, value] of Object.entries(items)) {
      if (Array.isArray(value) && value.length > 0) {
        const names = formatGrantItems(value);
        out.push(names.length > 0 ? `${group}: ${names.join(', ')}` : `${group}(${value.length})`);
      } else if (typeof value === 'number' && value > 0) {
        out.push(`${group}(${value})`);
      } else if (typeof value === 'string' && value.trim()) {
        out.push(`${group}: ${value.trim()}`);
      } else if (value === true) {
        out.push(group);
      }
    }
    return out;
  }
  return [];
}

export function parseApprovalDetails(stdout, stderr, source) {
  const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
  let parsed = null;
  for (const chunk of [stdout, stderr]) {
    if (!chunk) continue;
    try {
      parsed = JSON.parse(chunk);
      break;
    } catch {}
  }
  const data = parsed?.error?.data ?? parsed?.data ?? parsed?.result ?? parsed ?? {};
  const grants = data?.grants && typeof data.grants === 'object' ? data.grants : null;
  const execution = grants?.execution ?? data?.execution ?? null;
  const capabilities = formatGrantItems(grants?.capabilities ?? data?.capabilities);
  const contributions = formatGrantItems(grants?.contributions ?? data?.contributions);
  const fingerprint = data?.approvalFingerprint ?? data?.fingerprint ?? data?.consentFingerprint ?? null;
  const providedCommand = data?.command ?? data?.approveCommand ?? data?.retryCommand;
  const command = typeof providedCommand === 'string' && providedCommand.trim()
    ? (/--environment(?:=|\s|$)/.test(providedCommand)
      ? providedCommand.trim()
      : `${providedCommand.trim()} --environment local`)
    : (fingerprint
      ? `orca plugin install ${source} --environment local --approve ${fingerprint}`
      : `orca plugin install ${source} --environment local`);
  const code = parsed?.error?.code ?? parsed?.code ?? 'approval_required';
  const message = (parsed?.error?.message ?? parsed?.message ?? '').trim();
  return { code, fingerprint, command, message, execution, capabilities, contributions, raw: combined };
}

function isListRuntimeUnavailable(listed) {
  if (listed.error?.code === 'ETIMEDOUT') return true;
  const text = `${listed.error?.message || ''}\n${listed.stderr || ''}\n${listed.stdout || ''}`;
  if (RUNTIME_OFF_RE.test(text)) return true;
  try {
    const parsed = JSON.parse(listed.stdout || '');
    const code = `${parsed?.error?.code ?? ''}`;
    if (/unavailable|offline|connect|not_running|daemon|runtime/i.test(code)) return true;
  } catch {}
  return false;
}

function runOrca(run, { orcaCommand, fallbackCli = ORCA_CLI }, args, timeout) {
  const first = run(orcaCommand, args, { encoding: 'utf8', timeout });
  if (first.error?.code === 'ENOENT' && orcaCommand === 'orca' && fallbackCli && existsSync(fallbackCli)) {
    return run(fallbackCli, args, { encoding: 'utf8', timeout });
  }
  return first;
}

export function syncPlugins({
  manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')),
  home = homedir(),
  configHome = process.env.XDG_CONFIG_HOME || join(home, '.config'),
  hosting = isHostingMachine({ home, configHome }),
  dryRun = false,
  check = false,
  approveMap = new Map(),
  orcaCommand = 'orca',
  fallbackCli = ORCA_CLI,
  run = spawnSync,
  log = console.log,
  warn = console.error,
  listTimeoutMs = LIST_TIMEOUT_MS,
  installTimeoutMs = INSTALL_TIMEOUT_MS,
} = {}) {
  const wanted = selectPlugins(manifest, { hosting });
  const listed = runOrca(run, { orcaCommand, fallbackCli }, ['plugin', 'list', '--environment', 'local', '--json'], listTimeoutMs);

  if (listed.error?.code === 'ENOENT') {
    log('Orca CLI 없음: Orca 플러그인 동기화를 건너뜁니다');
    return { status: check ? 3 : 0, skipped: 'no-cli', wanted };
  }
  if (listed.error || listed.status !== 0) {
    const detail = (listed.error?.message || listed.stderr || listed.stdout || '').trim().split('\n')[0] || '';
    const suffix = detail ? ` (${detail})` : '';
    if (isListRuntimeUnavailable(listed)) {
      log(`Orca 런타임이 꺼져 있거나 응답하지 않아 플러그인 동기화를 건너뜁니다${suffix}. Orca를 실행한 뒤 ./bootstrap.sh --only orca로 다시 확인하세요`);
      return { status: check ? 3 : 0, skipped: 'runtime-unavailable', wanted };
    }
    warn(`Orca 플러그인 목록 조회 실패${suffix}`);
    return { status: 1, skipped: null, wanted };
  }

  const installed = parseInstalledPlugins(listed.stdout || '');
  if (!installed) {
    warn('Orca 플러그인 목록 응답 형식이 올바르지 않습니다 (orca plugin list --environment local --json 확인 필요)');
    return { status: 1, skipped: null, wanted };
  }

  let pending = false;
  let failed = false;
  const actions = [];

  for (const plugin of wanted) {
    const current = installed.get(plugin.key);
    if (current) {
      if (current.needsReconsent || current.status === 'pending') {
        warn(`Orca 플러그인 승인 필요: ${plugin.key} (상태: ${current.status ?? 'pending'}) → orca plugin enable ${plugin.key} --environment local`);
        pending = true;
        actions.push({ key: plugin.key, action: 'reconsent' });
      } else if (current.status === 'disabled') {
        log(`Orca 플러그인 설치됨(비활성): ${plugin.key} (켜기: orca plugin enable ${plugin.key} --environment local)`);
        actions.push({ key: plugin.key, action: 'disabled' });
      } else {
        log(`Orca 플러그인 설치됨: ${plugin.key} (${current.status ?? 'ok'})`);
        actions.push({ key: plugin.key, action: 'present' });
      }
      continue;
    }

    if (check) {
      warn(`Orca 플러그인 미설치: ${plugin.key} (${plugin.source})`);
      pending = true;
      actions.push({ key: plugin.key, action: 'missing' });
      continue;
    }

    const approve = approveMap.get(plugin.key);
    const installArgs = ['plugin', 'install', plugin.source, '--environment', 'local'];
    if (approve) installArgs.push('--approve', approve);

    if (dryRun) {
      log(`[dry-run] orca ${installArgs.join(' ')}`);
      actions.push({ key: plugin.key, action: 'dry-run' });
      continue;
    }

    const res = runOrca(run, { orcaCommand, fallbackCli }, [...installArgs, '--json'], installTimeoutMs);
    if (!res.error && res.status === 0) {
      log(`Orca 플러그인 설치됨: ${plugin.key}`);
      actions.push({ key: plugin.key, action: 'installed' });
      continue;
    }

    if (!res.error && res.status === 3) {
      const details = parseApprovalDetails(res.stdout || '', res.stderr || '', plugin.source);
      warn(`Orca 플러그인 승인 필요(${details.code}): ${plugin.key} (${plugin.repository})`);
      let showedGrant = false;
      if (details.execution) {
        warn(`  실행 수준: ${details.execution}`);
        showedGrant = true;
      }
      if (details.capabilities.length > 0) {
        warn(`  요청 권한: ${details.capabilities.join(', ')}`);
        showedGrant = true;
      }
      if (details.contributions.length > 0) {
        warn(`  기여 항목: ${details.contributions.join(', ')}`);
        showedGrant = true;
      }
      if (!showedGrant && details.message) {
        warn(`  안내: ${details.message}`);
      }
      warn(`  권한 확인 후 실행: ${details.command}`);
      pending = true;
      actions.push({ key: plugin.key, action: 'approval-required', command: details.command, fingerprint: details.fingerprint });
      continue;
    }

    if (res.error?.code === 'ETIMEDOUT') {
      warn(`Orca 플러그인 설치 시간 초과: ${plugin.key} (${installTimeoutMs}ms)`);
      failed = true;
      actions.push({ key: plugin.key, action: 'failed', detail: 'ETIMEDOUT' });
      continue;
    }

    const errDetail = (res.error?.message || res.stderr || res.stdout || '').trim().split('\n')[0] || `종료 ${res.status}`;
    warn(`Orca 플러그인 설치 실패: ${plugin.key} (${errDetail})`);
    failed = true;
    actions.push({ key: plugin.key, action: 'failed', detail: errDetail });
  }

  return { status: failed ? 1 : pending ? 2 : 0, skipped: null, wanted, actions };
}

export function parseCliArgs(args) {
  let check = false;
  let dryRun = false;
  let hosting;
  const approveMap = new Map();

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check') check = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--hosting') hosting = true;
    else if (arg === '--no-hosting') hosting = false;
    else if (arg === '--approve' || arg.startsWith('--approve=')) {
      const value = arg === '--approve' ? args[++i] : arg.slice('--approve='.length);
      const eq = value ? value.indexOf('=') : -1;
      if (eq <= 0 || eq === value.length - 1) {
        throw new Error('--approve는 <plugin-key>=<fingerprint> 형식이어야 합니다');
      }
      approveMap.set(value.slice(0, eq), value.slice(eq + 1));
    } else {
      throw new Error(`알 수 없는 인자: ${arg}`);
    }
  }
  return { check, dryRun, hosting, approveMap };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    const result = syncPlugins({
      check: parsed.check,
      dryRun: parsed.dryRun || process.env.DRY_RUN === '1',
      hosting: parsed.hosting,
      approveMap: parsed.approveMap,
    });
    process.exitCode = result.status;
  } catch (error) {
    console.error(`Orca 플러그인: ${error.message}`);
    process.exitCode = 1;
  }
}
