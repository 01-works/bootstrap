import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  ORCA_SERVICE_LABEL,
  apply,
  parseServicePlist,
  parseTailscaleIpv4,
  plistPath,
  withTelemetryDisabled,
} from './orca-serve.mjs';

const samplePlist = (ip, extraEnv = '') => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${ORCA_SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/orca</string>
    <string>serve</string>
    <string>--supervise</string>
    <string>--no-pairing</string>
    <string>--bind</string>
    <string>${ip}</string>
    <string>--pairing-address</string>
    <string>${ip}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/bin:/bin</string>${extraEnv}
  </dict>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`;

const tsJson = (state, ips = ['100.64.1.20', 'fd7a:115c:a1e0::1']) => JSON.stringify({
  BackendState: state,
  Self: { TailscaleIPs: ips },
});

function fixture(t, { tsStatus = { status: 0, stdout: tsJson('Running') }, installResult } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'orca-serve-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls = [];
  let loaded = false;
  let running = false;
  let liveTelemetry = null;
  let liveBind = null;
  let bootoutDelay = 0;
  const file = plistPath({ home });
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === '/mock/tailscale') return { stderr: '', ...tsStatus };
    if (cmd === 'orca') {
      if (installResult) return { stdout: '', stderr: '', ...installResult };
      const bindIdx = args.indexOf('--bind');
      const ip = bindIdx >= 0 ? args[bindIdx + 1] : '127.0.0.1';
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, samplePlist(ip), 'utf8');
      loaded = true;
      running = true;
      liveTelemetry = false;
      liveBind = ip;
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === '/bin/launchctl') {
      if (args[0] === 'print') {
        if (bootoutDelay > 0) {
          bootoutDelay--;
          if (bootoutDelay === 0) { loaded = false; running = false; liveTelemetry = null; liveBind = null; }
        }
        if (!loaded) return { status: 113, stdout: '', stderr: 'not found' };
        const argsSection = liveBind === null ? ''
          : `\targuments = {\n\t\t/opt/homebrew/bin/orca\n\t\tserve\n\t\t--bind\n\t\t${liveBind}\n\t\t--pairing-address\n\t\t${liveBind}\n\t}\n`;
        const envSection = liveTelemetry === null ? ''
          : `\tenvironment = {\n\t\tPATH => /opt/homebrew/bin\n${liveTelemetry ? '\t\tORCA_TELEMETRY_DISABLED => 1\n' : ''}\t}\n`;
        return {
          status: 0,
          stdout: `${running ? '\tstate = running\n\tpid = 4242\n' : '\tstate = not running\n'}${argsSection}${envSection}`,
          stderr: '',
        };
      }
      if (args[0] === 'bootout') {
        if (bootoutDelay === 0) { loaded = false; running = false; liveTelemetry = null; liveBind = null; }
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'bootstrap') {
        const parsed = existsSync(file) ? parseServicePlist(readFileSync(file, 'utf8')) : null;
        loaded = true;
        running = true;
        liveTelemetry = parsed?.telemetryDisabled === true;
        liveBind = parsed?.bind ?? null;
        return { status: 0, stdout: '', stderr: '' };
      }
    }
    throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`);
  };
  return {
    home,
    file,
    calls,
    setLoaded: (v, r = v, tFlag = null, bind = null) => { loaded = v; running = r; liveTelemetry = tFlag; liveBind = bind; },
    setBootoutDelay: n => { bootoutDelay = n; },
    options: { home, uid: 501, run, tailscaleCli: '/mock/tailscale', orcaCommand: 'orca', wait: () => {} },
  };
}

test('parseTailscaleIpv4는 Running 상태의 IPv4만 돌려준다', () => {
  assert.deepEqual(parseTailscaleIpv4(tsJson('Running', ['fd7a::1', '100.88.1.9'])), { ip: '100.88.1.9' });
  assert.match(parseTailscaleIpv4(tsJson('NeedsLogin')).code, /NeedsLogin/);
  assert.match(parseTailscaleIpv4(tsJson('Running', ['fd7a::1'])).code, /IPv4/);
  assert.match(parseTailscaleIpv4('not-json').code, /읽지 못함/);
});

test('parseServicePlist와 withTelemetryDisabled가 plist를 읽고 ORCA_TELEMETRY_DISABLED=1을 넣는다', () => {
  const xml = samplePlist('100.64.1.20');
  const before = parseServicePlist(xml);
  assert.equal(before.bind, '100.64.1.20');
  assert.equal(before.pairingAddress, '100.64.1.20');
  assert.equal(before.telemetryDisabled, false);

  const patched = withTelemetryDisabled(xml);
  const after = parseServicePlist(patched);
  assert.equal(after.bind, '100.64.1.20');
  assert.equal(after.telemetryDisabled, true);
  assert.equal(after.env.PATH, '/opt/homebrew/bin:/usr/bin:/bin');

  // 이미 값이 0이면 1로 갱신
  const updated = withTelemetryDisabled(samplePlist('100.64.1.20', '\n    <key>ORCA_TELEMETRY_DISABLED</key>\n    <string>0</string>'));
  assert.equal(parseServicePlist(updated).telemetryDisabled, true);

  // EnvironmentVariables가 아예 없으면 새로 추가
  const noEnv = xml.replace(/  <key>EnvironmentVariables<\/key>[\s\S]*?<\/dict>\n/, '');
  assert.equal(parseServicePlist(withTelemetryDisabled(noEnv)).telemetryDisabled, true);
});

test('노트북은 Remote Orca Server를 등록하지 않고 바로 0으로 끝난다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: true }), 0);
  assert.deepEqual(f.calls, []);
});

test('Tailscale이 없거나 미연결이면 수동 작업 대기(2)를 돌려준다', t => {
  const missing = fixture(t, { tsStatus: { error: { code: 'ENOENT' } } });
  assert.equal(apply({ ...missing.options, laptop: false }), 2);

  const loggedOut = fixture(t, { tsStatus: { status: 0, stdout: tsJson('NeedsLogin') } });
  assert.equal(apply({ ...loggedOut.options, laptop: false }), 2);
  assert.equal(apply({ ...loggedOut.options, laptop: false, check: true }), 2);
});

test('데스크톱 최초 등록: Tailscale IP로 서비스 설치 후 텔레메트리를 끄고 재로드한다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false, check: true }), 1);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.ok(existsSync(f.file));
  const xml = readFileSync(f.file, 'utf8');
  if (process.platform === 'darwin') execFileSync('/usr/bin/plutil', ['-lint', f.file]);
  assert.match(xml, /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
  const parsed = parseServicePlist(xml);
  assert.equal(parsed.bind, '100.64.1.20');
  assert.equal(parsed.pairingAddress, '100.64.1.20');
  assert.equal(parsed.telemetryDisabled, true);
  assert.ok(f.calls.some(c => c[0] === 'orca' && c.includes('--bind') && c.includes('100.64.1.20')));
  assert.ok(f.calls.some(c => c[0] === '/bin/launchctl' && c[1] === 'bootout'));
  assert.ok(f.calls.some(c => c[0] === '/bin/launchctl' && c[1] === 'bootstrap'));

  // 이미 일치하면 다시 실행해도 재시작하지 않고 0
  const inode = statSync(f.file).ino;
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false, check: true }), 0);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(statSync(f.file).ino, inode);
  assert.ok(!f.calls.some(c => c[0] === 'orca'));
  assert.ok(!f.calls.some(c => c[0] === '/bin/launchctl' && (c[1] === 'bootout' || c[1] === 'bootstrap')));
});

test('실행 중에는 ProcessType만 파일에 맞추고 검사와 dry-run에서는 쓰지 않는다', t => {
  const f = fixture(t);
  mkdirSync(dirname(f.file), { recursive: true });
  const xml = withTelemetryDisabled(samplePlist('100.64.1.20', '<key>ProcessType</key><string>env</string>'));
  f.setLoaded(true, true, true, '100.64.1.20');
  const options = { ...f.options, laptop: false, noRestart: true };
  for (const before of [xml, xml.replace('<dict>', '<dict><key>ProcessType</key><string>Background</string>')]) {
    writeFileSync(f.file, before);
    assert.equal(apply({ ...options, check: true }), 0);
    assert.equal(apply({ ...options, dryRun: true }), 0);
    assert.equal(readFileSync(f.file, 'utf8'), before);
    assert.equal(apply(options), 0);
    const after = readFileSync(f.file, 'utf8');
    assert.equal(parseServicePlist(after).env.ProcessType, 'env');
    assert.equal(after.match(/<key>ProcessType<\/key>/g).length, 2);
    assert.match(after, /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
  }
  assert.ok(!f.calls.some(c => c[0] === 'orca' || (c[0] === '/bin/launchctl' && c[1] !== 'print')));
});

test('실행 중인 서비스에 변경이 필요할 때 --no-restart면 끊지 않고 대기(2)로 남긴다', t => {
  const f = fixture(t);
  mkdirSync(dirname(f.file), { recursive: true });
  writeFileSync(f.file, samplePlist('100.64.1.20'), 'utf8'); // ORCA_TELEMETRY_DISABLED 누락
  f.setLoaded(true, true);

  assert.equal(apply({ ...f.options, laptop: false, noRestart: true }), 2);
  assert.equal(parseServicePlist(readFileSync(f.file, 'utf8')).telemetryDisabled, false);
  assert.ok(!f.calls.some(c => c[0] === '/bin/launchctl' && c[1] === 'bootout'));

  // 터미널 실행(--no-restart 없음)에서는 orca 재설치 없이 텔레메트리만 패치하고 재로드
  f.calls.length = 0;
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(parseServicePlist(readFileSync(f.file, 'utf8')).telemetryDisabled, true);
  assert.ok(!f.calls.some(c => c[0] === 'orca'));
  assert.ok(f.calls.some(c => c[0] === '/bin/launchctl' && c[1] === 'bootstrap'));
});

test('Tailscale IP가 바뀌면 새 주소로 재설치하고 텔레메트리를 다시 끈다', t => {
  const f = fixture(t, { tsStatus: { status: 0, stdout: tsJson('Running', ['100.64.9.99']) } });
  mkdirSync(dirname(f.file), { recursive: true });
  writeFileSync(
    f.file,
    withTelemetryDisabled(samplePlist('100.64.1.20')),
    'utf8',
  );
  f.setLoaded(true, false);

  assert.equal(apply({ ...f.options, laptop: false, check: true }), 1);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  const parsed = parseServicePlist(readFileSync(f.file, 'utf8'));
  assert.equal(parsed.bind, '100.64.9.99');
  assert.equal(parsed.telemetryDisabled, true);
});

test('dry-run은 명령을 실행하거나 파일을 쓰지 않는다', t => {
  const f = fixture(t);
  assert.equal(apply({ ...f.options, laptop: false, dryRun: true }), 0);
  assert.equal(existsSync(f.file), false);
  assert.ok(!f.calls.some(c => c[0] === 'orca'));
});

test('원격 첫 실행 시간 초과(ETIMEDOUT)는 수동 작업 대기(2)로 안내한다', t => {
  const f = fixture(t, { installResult: { error: { code: 'ETIMEDOUT' } } });
  assert.equal(apply({ ...f.options, laptop: false }), 2);
});

test('등록돼 있지만 중단된(running=false) 서비스는 실패로 감지하고 재로드로 복구한다', t => {
  const f = fixture(t);
  mkdirSync(dirname(f.file), { recursive: true });
  writeFileSync(f.file, withTelemetryDisabled(samplePlist('100.64.1.20')), 'utf8');
  f.setLoaded(true, false, true);

  assert.equal(apply({ ...f.options, laptop: false, check: true }), 1);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.ok(f.calls.some(c => c[0] === '/bin/launchctl' && c[1] === 'bootstrap'));
  assert.equal(apply({ ...f.options, laptop: false, check: true }), 0);
});

test('디스크 plist에는 텔레메트리 차단이 있어도 실행 중 환경에 미반영이면 감지하고 재로드한다', t => {
  const f = fixture(t);
  mkdirSync(dirname(f.file), { recursive: true });
  writeFileSync(f.file, withTelemetryDisabled(samplePlist('100.64.1.20')), 'utf8');
  f.setLoaded(true, true, false, '100.64.1.20');

  assert.equal(apply({ ...f.options, laptop: false, check: true }), 1);
  assert.equal(apply({ ...f.options, laptop: false, noRestart: true }), 2);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(apply({ ...f.options, laptop: false, check: true }), 0);
});

test('디스크 plist와 달리 실행 중 서비스의 --bind 주소가 예전 값이면 감지하고 재로드한다', t => {
  const f = fixture(t);
  mkdirSync(dirname(f.file), { recursive: true });
  writeFileSync(f.file, withTelemetryDisabled(samplePlist('100.64.1.20')), 'utf8');
  f.setLoaded(true, true, true, '0.0.0.0');

  assert.equal(apply({ ...f.options, laptop: false, check: true }), 1);
  assert.equal(apply({ ...f.options, laptop: false, noRestart: true }), 2);
  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(apply({ ...f.options, laptop: false, check: true }), 0);
});

test('launchctl bootout이 비동기로 잠시 남아 있어도 해제까지 기다린 뒤 bootstrap한다', t => {
  const f = fixture(t);
  mkdirSync(dirname(f.file), { recursive: true });
  writeFileSync(f.file, samplePlist('100.64.1.20'), 'utf8');
  f.setLoaded(true, true, false, '100.64.1.20');
  f.setBootoutDelay(3);

  assert.equal(apply({ ...f.options, laptop: false }), 0);
  assert.equal(apply({ ...f.options, laptop: false, check: true }), 0);
});
