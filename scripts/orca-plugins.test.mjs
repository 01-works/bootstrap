import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  MANIFEST_PATH,
  isHostingMachine,
  parseApprovalDetails,
  parseCliArgs,
  parseInstalledPlugins,
  selectPlugins,
  syncPlugins,
  validateManifest,
} from './orca-plugins.mjs';

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
const scriptPath = new URL('./orca-plugins.mjs', import.meta.url).pathname;

function okList(plugins) {
  return {
    status: 0,
    stdout: JSON.stringify({ ok: true, result: { plugins } }),
    stderr: '',
  };
}

test('agents/orca-plugins.json 매니페스트가 유효하고 공통 2개·호스팅 1개를 선언한다', () => {
  validateManifest(manifest);
  const common = selectPlugins(manifest, { hosting: false });
  const hosting = selectPlugins(manifest, { hosting: true });
  assert.deepEqual(common.map(p => p.key), ['mswdev.fleet-monitor', '01-works.fleet-jobs']);
  assert.deepEqual(hosting.map(p => p.key), ['mswdev.fleet-monitor', '01-works.fleet-jobs', '01-works.hosted-domains']);
});

test('validateManifest는 중복 키·잘못된 scope/kind·필수 필드 누락을 거부한다', () => {
  assert.throws(() => validateManifest({ plugins: null }), /배열/);
  assert.throws(() => validateManifest({
    plugins: [
      { key: 'a.b', source: 'a.b', kind: 'marketplace', repository: 'https://example.com/a', scope: 'all' },
      { key: 'a.b', source: 'a.b', kind: 'marketplace', repository: 'https://example.com/a', scope: 'all' },
    ],
  }), /중복/);
  assert.throws(() => validateManifest({
    plugins: [
      { key: 'a.b', source: 'a.b', kind: 'unknown', repository: 'https://example.com/a', scope: 'all' },
    ],
  }), /kind/);
  assert.throws(() => validateManifest({
    plugins: [
      { key: 'a.b', source: 'a.b', kind: 'git', repository: 'https://example.com/a', scope: 'laptop' },
    ],
  }), /scope/);
});

test('isHostingMachine은 ~/.config/bootstrap/hosting 또는 ~/.cloudflared/*.yml(yaml) 파일로 호스팅 기기를 판별하고 디렉터리는 제외한다', t => {
  const home = mkdtempSync(join(tmpdir(), 'bootstrap-orca-hosting-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const configHome = join(home, '.config');

  assert.equal(isHostingMachine({ home, configHome }), false, '빈 홈은 일반 기기');

  // Cloudflare Access 클라이언트 토큰과 .yml 이름의 디렉터리만 있으면 호스팅 기기가 아니다.
  mkdirSync(join(home, '.cloudflared/not-a-file.yml'), { recursive: true });
  writeFileSync(join(home, '.cloudflared/01works.cloudflareaccess.com-jwks'), '{}');
  writeFileSync(join(home, '.cloudflared/example-token'), 'tok');
  writeFileSync(join(home, '.cloudflared/tunnel-id.json'), '{}');
  assert.equal(isHostingMachine({ home, configHome }), false, 'Access 토큰·자격증명·디렉터리만으로는 호스팅 기기로 보지 않음');

  // 터널 설정 yml 일반 파일이 있으면 호스팅 기기.
  writeFileSync(join(home, '.cloudflared/ui-review.yml'), 'tunnel: test\n');
  assert.equal(isHostingMachine({ home, configHome }), true, '~/.cloudflared/*.yml 일반 파일 존재 시 호스팅 기기');

  // 명시적 마커 파일만 있어도 호스팅 기기.
  const home2 = mkdtempSync(join(tmpdir(), 'bootstrap-orca-hosting-marker-'));
  t.after(() => rmSync(home2, { recursive: true, force: true }));
  const configHome2 = join(home2, '.config');
  mkdirSync(join(configHome2, 'bootstrap'), { recursive: true });
  writeFileSync(join(configHome2, 'bootstrap/hosting'), '');
  assert.equal(isHostingMachine({ home: home2, configHome: configHome2 }), true, '~/.config/bootstrap/hosting 존재 시 호스팅 기기');
});

test('이미 설치된 플러그인은 멱등적으로 건너뛰고 install을 호출하지 않는다', () => {
  const calls = [];
  const logs = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    return okList([
      { pluginKey: 'mswdev.fleet-monitor', status: 'running', needsReconsent: false },
      { pluginKey: '01-works.fleet-jobs', status: 'running', needsReconsent: false },
      { pluginKey: '01-works.hosted-domains', status: 'running', needsReconsent: false },
    ]);
  };

  const res = syncPlugins({ manifest, hosting: true, run, log: m => logs.push(m), warn: m => logs.push(m), fallbackCli: null });
  assert.equal(res.status, 0);
  assert.equal(calls.length, 1, 'plugin list 1회만 호출하고 install은 호출하지 않는다');
  assert.deepEqual(calls[0], ['orca', 'plugin', 'list', '--environment', 'local', '--json']);
  assert.deepEqual(res.actions.map(a => a.action), ['present', 'present', 'present']);
});

test('orca CLI 부재·런타임 꺼짐은 안전하게 건너뛰고, 목록 JSON 형식 오류·알 수 없는 실패는 실패(1)로 구분한다', () => {
  const noCliLogs = [];
  const noCli = syncPlugins({
    manifest,
    hosting: false,
    fallbackCli: null,
    run: () => ({ error: Object.assign(new Error('not found'), { code: 'ENOENT' }), status: null, stdout: '', stderr: '' }),
    log: m => noCliLogs.push(m),
    warn: m => noCliLogs.push(m),
  });
  assert.equal(noCli.status, 0);
  assert.equal(noCli.skipped, 'no-cli');
  assert.match(noCliLogs.join('\n'), /Orca CLI 없음/);

  const noCliCheck = syncPlugins({
    manifest,
    hosting: false,
    check: true,
    fallbackCli: null,
    run: () => ({ error: Object.assign(new Error('not found'), { code: 'ENOENT' }), status: null, stdout: '', stderr: '' }),
    log: () => {},
    warn: () => {},
  });
  assert.equal(noCliCheck.status, 3, '--check에서는 건너뜀(3)으로 구분한다');

  const offLogs = [];
  const runtimeOff = syncPlugins({
    manifest,
    hosting: false,
    fallbackCli: null,
    run: () => ({ status: 1, stdout: '', stderr: 'connect ECONNREFUSED 127.0.0.1' }),
    log: m => offLogs.push(m),
    warn: m => offLogs.push(m),
  });
  assert.equal(runtimeOff.status, 0);
  assert.equal(runtimeOff.skipped, 'runtime-unavailable');
  assert.match(offLogs.join('\n'), /Orca 런타임이 꺼져 있거나 응답하지 않아/);

  const invalidJsonWarns = [];
  const invalidJson = syncPlugins({
    manifest,
    hosting: false,
    fallbackCli: null,
    run: () => ({ status: 0, stdout: 'not-valid-json', stderr: '' }),
    log: () => {},
    warn: m => invalidJsonWarns.push(m),
  });
  assert.equal(invalidJson.status, 1, '목록 응답 JSON 형식 오류는 실패(1)로 보고한다');
  assert.match(invalidJsonWarns.join('\n'), /응답 형식이 올바르지 않습니다/);

  const unknownListError = syncPlugins({
    manifest,
    hosting: false,
    fallbackCli: null,
    run: () => ({ status: 1, stdout: '', stderr: 'unknown flag --environment' }),
    log: () => {},
    warn: () => {},
  });
  assert.equal(unknownListError.status, 1, '런타임 꺼짐이 아닌 목록 조회 오류는 실패(1)로 보고한다');
});

test('trusted-worker 플러그인이 approval_required(종료 3)를 반환하면 error.data.grants 권한 정보와 --approve 명령을 안내하며 대기(2)를 돌려준다', () => {
  const calls = [];
  const warns = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[1] === 'list') {
      return okList([{ pluginKey: 'mswdev.fleet-monitor', status: 'running', needsReconsent: false }]);
    }
    return {
      status: 3,
      stdout: JSON.stringify({
        ok: false,
        error: {
          code: 'approval_required',
          message: 'Plugin requires approval',
          data: {
            approvalFingerprint: 'ap1-test-fingerprint',
            grants: {
              execution: 'trusted-worker',
              capabilities: [
                { kind: 'storage:own', description: 'Own storage' },
                { kind: 'notifications:show' },
              ],
              contributions: {
                panels: [{ id: 'fleet-jobs' }],
                commands: ['fleet-jobs.open'],
              },
            },
          },
        },
      }),
      stderr: '',
    };
  };

  const res = syncPlugins({ manifest, hosting: false, run, log: () => {}, warn: m => warns.push(m), fallbackCli: null });
  assert.equal(res.status, 2, '수동 작업 대기(2)');
  assert.equal(calls.length, 2, 'list 1회 + 미설치 1개 install 1회만 호출(자동 재승인 금지)');
  assert.deepEqual(calls[1], ['orca', 'plugin', 'install', 'https://github.com/01-works/orca-fleet-jobs', '--environment', 'local', '--json']);
  const output = warns.join('\n');
  assert.match(output, /approval_required/);
  assert.match(output, /실행 수준: trusted-worker/);
  assert.match(output, /요청 권한: storage:own \(Own storage\), notifications:show/);
  assert.match(output, /기여 항목: panels: fleet-jobs, commands: fleet-jobs\.open/);
  assert.match(output, /orca plugin install https:\/\/github\.com\/01-works\/orca-fleet-jobs --environment local --approve ap1-test-fingerprint/);
});

test('approval_required 응답에 grants가 없으면 error.message를 폴백으로 표시한다', () => {
  const warns = [];
  const run = (_cmd, args) => {
    if (args[1] === 'list') return okList([{ pluginKey: 'mswdev.fleet-monitor', status: 'running', needsReconsent: false }]);
    return {
      status: 3,
      stdout: JSON.stringify({
        ok: false,
        error: {
          code: 'approval_required',
          message: 'Runs trusted-worker code and adds a sidebar panel',
          data: { approvalFingerprint: 'ap1-fallback' },
        },
      }),
      stderr: '',
    };
  };

  const res = syncPlugins({ manifest, hosting: false, run, log: () => {}, warn: m => warns.push(m), fallbackCli: null });
  assert.equal(res.status, 2);
  const output = warns.join('\n');
  assert.match(output, /안내: Runs trusted-worker code and adds a sidebar panel/);
  assert.match(output, /--approve ap1-fallback/);
});

test('설치 시간 초과(ETIMEDOUT)는 건너뛰지 않고 실패(1)로 보고한다', () => {
  const warns = [];
  const run = (_cmd, args) => {
    if (args[1] === 'list') return okList([{ pluginKey: 'mswdev.fleet-monitor', status: 'running', needsReconsent: false }]);
    return { error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), status: null, stdout: '', stderr: '' };
  };
  const res = syncPlugins({ manifest, hosting: false, run, log: () => {}, warn: m => warns.push(m), fallbackCli: null });
  assert.equal(res.status, 1);
  assert.match(warns.join('\n'), /설치 시간 초과/);
});

test('--approve <key>=<fingerprint>를 명시하면 install에 --approve를 전달해 설치한다', () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[1] === 'list') return okList([]);
    return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: '' };
  };
  const approveMap = new Map([
    ['mswdev.fleet-monitor', 'ap1-monitor'],
    ['01-works.fleet-jobs', 'ap1-jobs'],
  ]);
  const res = syncPlugins({ manifest, hosting: false, approveMap, run, log: () => {}, warn: () => {}, fallbackCli: null });
  assert.equal(res.status, 0);
  assert.deepEqual(calls[1], ['orca', 'plugin', 'install', 'mswdev.fleet-monitor', '--environment', 'local', '--approve', 'ap1-monitor', '--json']);
  assert.deepEqual(calls[2], ['orca', 'plugin', 'install', 'https://github.com/01-works/orca-fleet-jobs', '--environment', 'local', '--approve', 'ap1-jobs', '--json']);
});

test('--dry-run은 미설치 플러그인에 대해 install을 실행하지 않고 예정 명령만 출력한다', () => {
  const calls = [];
  const logs = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    return okList([{ pluginKey: 'mswdev.fleet-monitor', status: 'running', needsReconsent: false }]);
  };
  const res = syncPlugins({ manifest, hosting: true, dryRun: true, run, log: m => logs.push(m), warn: () => {}, fallbackCli: null });
  assert.equal(res.status, 0);
  assert.equal(calls.length, 1, 'dry-run에서는 list만 호출하고 install은 호출하지 않는다');
  assert.match(logs.join('\n'), /\[dry-run\] orca plugin install https:\/\/github\.com\/01-works\/orca-fleet-jobs --environment local/);
  assert.match(logs.join('\n'), /\[dry-run\] orca plugin install https:\/\/github\.com\/01-works\/orca-hosted-domains --environment local/);
});

test('재승인이 필요한 기존 플러그인과 비활성 플러그인 안내에 --environment local을 명시한다', () => {
  const calls = [];
  const logs = [];
  const warns = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    return okList([
      { pluginKey: 'mswdev.fleet-monitor', status: 'disabled', needsReconsent: false },
      { pluginKey: '01-works.fleet-jobs', status: 'pending', needsReconsent: true },
    ]);
  };
  const res = syncPlugins({ manifest, hosting: false, run, log: m => logs.push(m), warn: m => warns.push(m), fallbackCli: null });
  assert.equal(res.status, 2);
  assert.equal(calls.length, 1);
  assert.match(logs.join('\n'), /orca plugin enable mswdev\.fleet-monitor --environment local/);
  assert.match(warns.join('\n'), /orca plugin enable 01-works\.fleet-jobs --environment local/);
});

test('parseCliArgs와 parseApprovalDetails·parseInstalledPlugins 경계 케이스를 처리한다', () => {
  const parsed = parseCliArgs(['--check', '--hosting', '--approve', 'mswdev.fleet-monitor=ap1-abc']);
  assert.equal(parsed.check, true);
  assert.equal(parsed.hosting, true);
  assert.equal(parsed.approveMap.get('mswdev.fleet-monitor'), 'ap1-abc');
  assert.throws(() => parseCliArgs(['--approve', 'invalid-no-equals']), /<plugin-key>=<fingerprint>/);
  assert.throws(() => parseCliArgs(['--unknown']), /알 수 없는 인자/);

  assert.equal(parseInstalledPlugins('not json'), null);
  assert.equal(parseInstalledPlugins(JSON.stringify({ ok: false })), null);

  const fallbackDetails = parseApprovalDetails('', 'approval required', 'mswdev.fleet-monitor');
  assert.equal(fallbackDetails.command, 'orca plugin install mswdev.fleet-monitor --environment local');

  const providedWithoutEnv = parseApprovalDetails(JSON.stringify({
    ok: false,
    error: {
      code: 'approval_required',
      data: {
        approvalFingerprint: 'ap1-cmd',
        command: 'orca plugin install mswdev.fleet-monitor --approve ap1-cmd',
      },
    },
  }), '', 'mswdev.fleet-monitor');
  assert.equal(providedWithoutEnv.command, 'orca plugin install mswdev.fleet-monitor --approve ap1-cmd --environment local');

  const providedWithEnv = parseApprovalDetails(JSON.stringify({
    ok: false,
    error: {
      code: 'approval_required',
      data: {
        approveCommand: 'orca plugin install mswdev.fleet-monitor --environment local --approve ap1-cmd',
      },
    },
  }), '', 'mswdev.fleet-monitor');
  assert.equal(providedWithEnv.command, 'orca plugin install mswdev.fleet-monitor --environment local --approve ap1-cmd');
});

test('모의 orca CLI로 스크립트를 직접 실행해 dry-run·approval_required·--approve 흐름을 검증한다', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-orca-cli-mock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const logFile = join(dir, 'orca-calls.log');
  mkdirSync(bin, { recursive: true });

  const mockOrca = join(bin, 'orca');
  writeFileSync(mockOrca, `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${logFile}"
if [[ "$1" == plugin && "$2" == list ]]; then
  printf '%s\\n' '{"ok":true,"result":{"plugins":[{"pluginKey":"mswdev.fleet-monitor","status":"running","needsReconsent":false}]}}'
  exit 0
fi
if [[ "$1" == plugin && "$2" == install ]]; then
  if [[ "$*" == *"--approve ap1-ok"* ]]; then
    printf '%s\\n' '{"ok":true}'
    exit 0
  fi
  printf '%s\\n' '{"ok":false,"error":{"code":"approval_required","message":"Approval needed","data":{"approvalFingerprint":"ap1-ok","grants":{"execution":"trusted-worker","capabilities":[{"kind":"storage:own"}],"contributions":{"panels":[{"id":"fleet-jobs"}]}}}}}'
  exit 3
fi
exit 1
`);
  chmodSync(mockOrca, 0o755);

  const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: join(dir, '.config'), PATH: `${bin}:${process.env.PATH}` };

  const dry = spawnSync(process.execPath, [scriptPath, '--no-hosting'], { env: { ...env, DRY_RUN: '1' }, encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /\[dry-run\] orca plugin install https:\/\/github\.com\/01-works\/orca-fleet-jobs --environment local/);

  const pending = spawnSync(process.execPath, [scriptPath, '--no-hosting'], { env, encoding: 'utf8' });
  assert.equal(pending.status, 2, pending.stdout + pending.stderr);
  assert.match(pending.stderr, /실행 수준: trusted-worker/);
  assert.match(pending.stderr, /--approve ap1-ok/);

  const approved = spawnSync(process.execPath, [scriptPath, '--no-hosting', '--approve', '01-works.fleet-jobs=ap1-ok'], { env, encoding: 'utf8' });
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.match(approved.stdout, /Orca 플러그인 설치됨: 01-works\.fleet-jobs/);
});
