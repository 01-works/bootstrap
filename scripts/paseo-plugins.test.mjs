import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, symlinkSync, readFileSync, realpathSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitSource, planPlugins, reviewedTarget, settingsDrift, settingsNotRunning, storedSettings, validate } from './paseo-plugins.mjs';

const manifest = JSON.parse(readFileSync(new URL('../agents/paseo-plugins.json', import.meta.url), 'utf8'));
const script = new URL('./paseo-plugins.mjs', import.meta.url).pathname;

const sha = /^[0-9a-f]{40}$/;

// 데몬이 보고하는 형태의 설치 기록. 레지스트리는 git 커밋 배포(버전이 커밋)와 npm 배포를 구분한다.
function installed(plugin, revision, extra = {}) {
  const git = gitSource(plugin.source);
  const registry = { url: 'https://plugins.paseo.sh', id: plugin.source };
  const identity = git ? { kind: 'git', ...git }
    : sha.test(plugin.version ?? '') ? { kind: 'git', registry, remote: 'https://github.com/x/y.git', pluginPath: '.' }
      : { kind: 'npm', registry };
  return { id: plugin.id, enabled: true, status: 'running', installation: { identity, currentRevision: revision }, ...extra };
}

test('목록 검증: git은 커밋 전체 해시, 레지스트리는 version, 은퇴 목록은 id·소스', () => {
  validate(manifest);
  assert.ok(manifest.plugins.some(plugin => plugin.ref === 'latest'));
  assert.ok(manifest.plugins.some(plugin => plugin.version === 'latest'));
  assert.throws(() => validate({ plugins: [], retired: {} }));
  assert.throws(() => validate({ plugins: [], retired: [{ id: 'a', source: 'npm:a' }] }));
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'o/a', version: '1' }], retired: [{ id: 'a', source: 'github:o/r:a' }] }));
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'o/a', version: '1', ref: 'a'.repeat(40) }] }), /ref 대신 version/);
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'github:o/r:a', ref: 'a'.repeat(40), version: '1' }] }), /version 대신 ref/);
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'o/a', version: '1', settings: [] }] }));
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'o/a', version: '1', settings: { Bad: { x: 1 } } }] }));
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'o/a', version: '1', settings: { ok: {} } }] }));
  assert.equal(reviewedTarget({ kind: 'npm', version: '1.0.0' }), '1.0.0');
  assert.equal(reviewedTarget({ kind: 'git', commit: 'c'.repeat(40) }), 'c'.repeat(40));
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'github:o/r:a', ref: 'main' }] }));
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'o/a' }] }));
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'npm:a', version: '1' }] }));
  assert.throws(() => validate({ plugins: [{ id: 'a', source: 'o/a', version: '1' }, { id: 'a', source: 'o/b', version: '1' }] }));
});

test('계획: 버전 차이만 맞추고 은퇴한 것은 지우며, 개발용 폴더·다른 소스·꺼진 플러그인은 유지', () => {
  const fixture = {
    plugins: [
      { id: 'mine', source: 'github:o/r:mine', ref: 'a'.repeat(40) },
      { id: 'dev', source: 'github:o/r:dev', ref: 'b'.repeat(40) },
      { id: 'npm', source: 'o/npm', version: '1.0.0' },
      { id: 'gitreg', source: 'o/gitreg', version: 'c'.repeat(40) },
      { id: 'missing', source: 'o/missing', version: '2.0.0' }
    ],
    retired: [{ id: 'old', source: 'github:o/r:old' }, { id: 'olddev', source: 'github:o/r:olddev' }, { id: 'gone', source: 'o/gone' }]
  };
  const [mine, , npm, gitreg, missing] = fixture.plugins;
  const [old] = fixture.retired;
  const listed = [
    installed(mine, '0'.repeat(40)),
    { id: 'dev', enabled: true, status: 'running', installation: { identity: { kind: 'directory', path: '/dev/x' } } },
    installed(npm, npm.version, { enabled: false, status: 'disabled' }),
    installed(gitreg, 'd'.repeat(40)),
    installed(old, 'e'.repeat(40)),
    { id: 'olddev', enabled: true, status: 'running', installation: { identity: { kind: 'directory', path: '/dev/old' } } }
  ];
  const plan = planPlugins({ pluginsEnabled: true }, fixture, listed);
  assert.deepEqual(plan.update.map(item => item.plugin.id), ['mine', 'gitreg']);
  assert.deepEqual(plan.dev.map(item => item.id), ['dev']);
  assert.deepEqual(plan.disabled, ['npm']);
  assert.deepEqual(plan.install, [missing]);
  assert.deepEqual(plan.remove, [old]);
  assert.deepEqual(plan.retiredKept, [{ id: 'olddev', source: '/dev/old' }]);

  // 같은 id라도 소스가 다르면 맞추거나 지우지 않는다. 레지스트리 git 배포는 github: 소스와 다르다.
  const foreign = planPlugins({ pluginsEnabled: true }, fixture, [
    installed({ ...mine, source: 'github:fork/repo:x' }, mine.ref),
    installed({ ...old, source: 'o/old', version: 'f'.repeat(40) }, 'f'.repeat(40))
  ]);
  assert.deepEqual(foreign.foreign.map(item => item.id), ['mine']);
  assert.deepEqual(foreign.update, []);
  assert.deepEqual(foreign.remove, []);
  assert.deepEqual(foreign.retiredKept.map(item => item.id), ['old']);

  // 데몬이 꺼져 있으면 설정의 ID만 보고, 소스를 모르니 지울지 판단하지 않는다.
  const offline = planPlugins({ plugins: { mine: { enabled: true }, old: { enabled: true } } }, fixture, null);
  assert.equal(offline.enable, true);
  assert.deepEqual(offline.install.map(p => p.id), ['dev', 'npm', 'gitreg', 'missing']);
  assert.deepEqual(offline.update, []);
  assert.deepEqual(offline.remove, []);

  const supervision = manifest.retired.find(plugin => plugin.id === 'supervision');
  assert.ok(supervision, 'supervision은 설치 목록이 아닌 은퇴 목록에 둔다');
  assert.deepEqual(planPlugins({ pluginsEnabled: true }, manifest, [installed(supervision, 'b'.repeat(40))]).remove, [supervision]);
});

test('설정: 목록이 정한 키만 비교하고, 목록의 소스에서 설치되어 실행 중인 플러그인만 맞춘다', () => {
  const fixture = { plugins: [
    { id: 'p', source: 'o/p', version: '1', settings: { main: { on: true, model: 'm' } } },
    { id: 'q', source: 'o/q', version: '1', settings: { main: { on: true } } }
  ] };
  const [p, q] = fixture.plugins;
  const stored = { 'p/main': { on: true, model: 'old', prompt: '내 값' }, 'q/main': {} };
  const read = (plugin, id) => stored[`${plugin}/${id}`];
  assert.deepEqual(settingsDrift(fixture, [installed(p, '1'), installed(q, '1')], read).map(({ plugin, keys }) => [plugin, keys]), [['p', ['model']], ['q', ['on']]]);
  assert.deepEqual(settingsDrift(fixture, null, read), [], '데몬이 꺼져 있으면 보지 않는다');
  assert.deepEqual(settingsDrift(fixture, [
    installed(p, '1', { status: 'error' }),
    { id: 'q', enabled: true, status: 'running', installation: { identity: { kind: 'directory', path: '/dev/q' } } }
  ], read), [], '실행 안 됨·개발용 폴더 설치는 건드리지 않는다');
  stored['p/main'].model = 'm';
  assert.deepEqual(settingsDrift(fixture, [installed(p, '1')], read), []);
  // 객체 값은 키 순서가 아니라 내용으로 비교한다.
  const nested = { plugins: [{ id: 'p', source: 'o/p', version: '1', settings: { main: { obj: { a: 1, b: 2 } } } }] };
  assert.deepEqual(settingsDrift(nested, [installed(p, '1')], () => ({ obj: { b: 2, a: 1 } })), []);
  // 설정을 맞출 플러그인이 아직 실행 중이 아니면 확인하지 못한 것으로 본다(꺼진 것·다른 소스는 제외).
  assert.deepEqual(settingsNotRunning(fixture, [installed(p, '1', { status: 'failed' }), installed(q, '1', { enabled: false, status: 'disabled' })]), ['p']);
  assert.deepEqual(settingsNotRunning(fixture, [installed(p, '1'), installed(q, '1')]), []);

  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-paseo-settings-test-'));
  try {
    assert.deepEqual(storedSettings(dir, 'p', 'main'), {});
    mkdirSync(join(dir, 'plugin-settings/p'), { recursive: true });
    writeFileSync(join(dir, 'plugin-settings/p/main.json'), JSON.stringify({ version: 1, values: { on: true } }));
    assert.deepEqual(storedSettings(dir, 'p', 'main'), { on: true });
    writeFileSync(join(dir, 'plugin-settings/p/main.json'), '{');
    assert.equal(storedSettings(dir, 'p', 'main'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: 데몬 꺼짐이면 목록이 바뀐 경우에만 잠시 켜고, 결과를 다시 읽어 실패를 잡고, 재실행은 무변경', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-paseo-plugins-test-'));
  try {
    const home = join(dir, 'paseo');
    // Paseo 앱 구조: PATH의 paseo가 앱 안의 CLI라야 설정을 앱의 Node 런타임(Helper)과 내부 클라이언트 모듈로 맞춘다.
    const resources = join(dir, 'Paseo.app/Contents/Resources');
    const bin = join(resources, 'bin');
    const helper = join(resources, '../Frameworks/Paseo Helper.app/Contents/MacOS/Paseo Helper');
    const clientModule = join(resources, 'app.asar/node_modules/@getpaseo/client/dist/node/index.js');
    mkdirSync(home); mkdirSync(bin, { recursive: true });
    // 클라이언트는 데몬이 기록한 listen 주소로 붙는다.
    writeFileSync(join(home, 'paseo.pid'), JSON.stringify({ listen: '127.0.0.1:6767' }));
    mkdirSync(dirname(helper), { recursive: true });
    mkdirSync(dirname(clientModule), { recursive: true });
    mkdirSync(join(resources, 'app.asar.unpacked/dist/daemon'), { recursive: true });
    writeFileSync(join(resources, 'app.asar.unpacked/dist/daemon/node-entrypoint-runner.js'), '');
    writeFileSync(helper, `#!/usr/bin/env node
if (process.env.ELECTRON_RUN_AS_NODE !== '1' || process.argv.at(-2) !== 'node-script') process.exit(9);
import(require('node:url').pathToFileURL(process.argv.at(-1)).href);
`, { mode: 0o755 });
    // 설정 RPC 대역: 저장 형식과 revision 충돌 검사는 Paseo의 PluginSettingsStore와 같다.
    writeFileSync(clientModule, `const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
// 실제 createHostClient는 listen 주소로 붙는다. 대역은 BOOTSTRAP_PASEO_HOME의 파일을 쓴다.
const target = { home: process.env.BOOTSTRAP_PASEO_HOME };
exports.createHostClient = () => ({
  async connect() {},
  async invokePluginRpc(plugin, method, input) {
    const [, id, op] = /^settings\\.(.+)\\.(read|write)$/.exec(method);
    const file = path.join(target.home, 'plugin-settings', plugin, id + '.json');
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const revision = raw === null ? 'missing' : createHash('sha256').update(raw).digest('hex');
    if (op === 'read') return { status: 'ready', revision, values: raw === null ? {} : JSON.parse(raw).values };
    if (process.env.SETTINGS_CONFLICT || input.revision !== revision) return { status: 'conflict', error: 'changed' };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, values: input.values }));
    return { status: 'saved', revision: 'next', values: input.values };
  },
  async close() {}
});
`);
    const configPath = join(home, 'config.json');
    const calls = join(dir, 'calls');
    const daemon = join(dir, 'daemon-running');
    // CLI 호출 계약만 대역으로 검증. 데몬 대신 config.json의 plugins에 설치 기록을 둔다.
    writeFileSync(join(bin, 'paseo'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const opt = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const target = path.join(opt('--home'), 'config.json');
const config = JSON.parse(fs.readFileSync(target, 'utf8'));
const plugins = config.plugins ??= {};
const save = () => fs.writeFileSync(target, JSON.stringify(config));
fs.appendFileSync(${JSON.stringify(calls)}, args.filter(a => a !== '--home' && a !== opt('--home')).join(' ') + '\\n');
const up = fs.existsSync(${JSON.stringify(daemon)});
if (args[0] === 'daemon' && args[1] === 'start') { fs.writeFileSync(${JSON.stringify(daemon)}, ''); process.exit(0); }
if (args[0] === 'daemon' && args[1] === 'stop') { fs.rmSync(${JSON.stringify(daemon)}, { force: true }); process.exit(0); }
if (args.slice(0, 4).join(' ') === 'daemon config set pluginsEnabled') { config.pluginsEnabled = JSON.parse(args[4]); save(); process.exit(0); }
if (!up) { console.log(JSON.stringify({ error: { code: 'DAEMON_NOT_RUNNING' } })); process.exit(1); }
const pin = id => JSON.parse(process.env.REGISTRY_PINS ?? '{}')[id];
const reviewed = id => /^[0-9a-f]{40}$/.test(pin(id) ?? '') ? { kind: 'git', commit: pin(id) } : { kind: 'npm', version: pin(id) };
if (args[1] === 'ls') {
  console.log(JSON.stringify(Object.entries(plugins).map(([id, p]) => ({ id, enabled: true, status: process.env.BROKEN_ID === id ? 'error' : 'running', installation: p.installation }))));
} else if (args[1] === 'install') {
  const id = opt('--id');
  if (process.env.FAIL_ID === id) process.exit(1);
  const m = /^github:([^:]+):(.+)$/.exec(args[2]);
  plugins[id] = { installation: m
    ? { identity: { kind: 'git', remote: 'https://github.com/' + m[1] + '.git', pluginPath: m[2] }, currentRevision: opt('--ref') ?? 'head' }
    : { identity: reviewed(id).kind === 'git' ? { kind: 'git', registry: { id: args[2] }, remote: 'https://github.com/x/y.git', pluginPath: '.' } : { kind: 'npm', registry: { id: args[2] } }, currentRevision: pin(id) } };
  save();
} else if (args[1] === 'remove') {
  if (!process.env.SILENT_REMOVE) delete plugins[args[2]];
  save();
} else if (args[1] === 'update' && args.includes('--check')) {
  if (process.env.CHECK_FAIL) { console.log(JSON.stringify([{ id: args[2], outcome: 'error', error: 'registry down' }])); process.exit(1); }
  console.log(JSON.stringify([{ id: args[2], outcome: 'update', target: reviewed(args[2]) }]));
} else if (args[1] === 'update') {
  if (process.env.SILENT_UPDATE) process.exit(0);
  plugins[args[2]].installation.currentRevision = opt('--ref') ?? pin(args[2]);
  save();
} else process.exit(9);
`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, PASEO_HOME: home, XDG_STATE_HOME: join(dir, 'state'), DRY_RUN: '0' };
    const pinnedRoot = join(dir, 'pinned');
    mkdirSync(join(pinnedRoot, 'agents'), { recursive: true });
    mkdirSync(join(pinnedRoot, 'scripts'));
    for (const name of ['paseo-plugins.mjs', 'paseo-skills.mjs', 'paseo-plugins-settings-client.mjs', 'paseo-app-connect.mjs']) {
      copyFileSync(new URL(name, import.meta.url), join(pinnedRoot, 'scripts', name));
    }
    const pinned = structuredClone(manifest);
    const revisions = { 'mac-monitor': 'a'.repeat(40), 'better-paseo': 'b'.repeat(40), zerosub: '1.5.1' };
    for (const plugin of pinned.plugins) plugin[plugin.ref ? 'ref' : 'version'] = revisions[plugin.id];
    writeFileSync(join(pinnedRoot, 'agents/paseo-plugins.json'), JSON.stringify(pinned));
    const pinnedScript = realpathSync(join(pinnedRoot, 'scripts/paseo-plugins.mjs'));
    const run = (args = [], extra = {}) => spawnSync(process.execPath, [pinnedScript, ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
    const registryPlugins = pinned.plugins.filter(plugin => !gitSource(plugin.source));
    // 실제 목록이 레지스트리 git 배포·npm 배포·은퇴 항목을 모두 가져야 이 시나리오가 성립한다.
    const missing = registryPlugins.find(plugin => sha.test(plugin.version));
    const registry = registryPlugins.find(plugin => !sha.test(plugin.version));
    const [retired] = manifest.retired;
    assert.ok(missing && registry && retired);
    const pins = JSON.stringify(Object.fromEntries(registryPlugins.map(plugin => [plugin.id, plugin.version])));
    const stalePins = JSON.stringify({ [registry.id]: '0.0.1', [missing.id]: missing.version });
    const old = pinned.plugins.find(plugin => gitSource(plugin.source));
    const configured = manifest.plugins.find(plugin => plugin.settings);
    const [[settingsId, wantedSettings]] = Object.entries(configured.settings);
    const settingsFile = join(home, 'plugin-settings', configured.id, `${settingsId}.json`);
    // 목록에 없는 키는 사용자가 앱에서 바꾼 값으로 남아야 한다.
    mkdirSync(dirname(settingsFile), { recursive: true });
    writeFileSync(settingsFile, JSON.stringify({ version: 1, values: { userOnly: '내 값' } }));
    writeFileSync(configPath, JSON.stringify({
      daemon: {},
      plugins: {
        [old.id]: installed(old, '0'.repeat(40)),
        [retired.id]: installed(retired, '9'.repeat(40))
      }
    }));
    const initial = readFileSync(configPath, 'utf8');
    assert.equal(run(['--dry-run']).status, 0);
    assert.equal(run(['--check']).status, 1);
    assert.equal(readFileSync(configPath, 'utf8'), initial);
    assert.equal(existsSync(daemon), false, 'check·dry-run은 데몬을 켜지 않는다');

    const callList = () => readFileSync(calls, 'utf8').trim().split('\n');
    const synced = () => existsSync(join(dir, 'state/bootstrap/paseo-plugins'));

    // 꺼져 있던 데몬은 잠시 켰다가 끈다. 레지스트리 검토 버전이 승인 버전과 다르면 유지하고 알리기만 한다.
    rmSync(calls, { force: true });
    const failed = run([], { FAIL_ID: missing.id, REGISTRY_PINS: stalePins });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, new RegExp(missing.id));
    assert.match(failed.stdout, /레지스트리 검토 버전\(0\.0\.1\)/);
    assert.ok(callList().includes('daemon start --timeout 120') && callList().at(-1) === 'daemon stop');
    assert.equal(existsSync(daemon), false, '켰던 데몬을 다시 끈다');
    const afterFail = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.equal(afterFail.pluginsEnabled, true);
    assert.equal(afterFail.plugins[old.id].installation.currentRevision, old.ref);
    assert.equal(afterFail.plugins[retired.id], undefined, '은퇴한 플러그인을 지운다');
    assert.equal(synced(), false, '실패하면 동기화 기록을 남기지 않는다');

    // 레지스트리 확인 실패와 설치 후 실행 안 됨은 실패로 보고한다.
    const broken = run([], { CHECK_FAIL: '1', BROKEN_ID: missing.id, REGISTRY_PINS: pins });
    assert.equal(broken.status, 1);
    assert.match(broken.stdout, /레지스트리 확인 실패/);
    assert.match(broken.stderr, new RegExp(`${missing.id}\\(error\\)`));
    assert.match(broken.stderr, new RegExp(`[ ,]${registry.id}[,.]`));
    assert.equal(synced(), false);

    const applied = run([], { REGISTRY_PINS: pins });
    assert.equal(applied.status, 0, applied.stdout + applied.stderr);
    const final = JSON.parse(readFileSync(configPath, 'utf8')).plugins;
    for (const plugin of pinned.plugins) assert.equal(final[plugin.id].installation.currentRevision, plugin.ref ?? plugin.version);
    assert.equal(final[retired.id], undefined);
    assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')).values, { userOnly: '내 값', ...wantedSettings });
    assert.equal(synced(), true);

    // 동기화한 목록 그대로면 데몬이 꺼져 있어도 켜지 않고 끝난다.
    rmSync(calls);
    assert.equal(run().status, 0);
    assert.equal(run(['--check']).status, 0);
    assert.deepEqual(callList(), ['plugin ls --json', 'plugin ls --json']);

    // 명령이 성공해도 버전이 안 바뀌었으면 실패다.
    writeFileSync(daemon, '');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.plugins[old.id].installation.currentRevision = '0'.repeat(40);
    writeFileSync(configPath, JSON.stringify(config));
    assert.equal(run(['--check']).status, 1);
    assert.equal(run([], { SILENT_UPDATE: '1' }).status, 1);
    // 은퇴한 플러그인이 다시 보이면 지우고, 지운 뒤에도 남아 있으면 실패다.
    const again = JSON.parse(readFileSync(configPath, 'utf8'));
    again.plugins[retired.id] = installed(retired, '9'.repeat(40));
    writeFileSync(configPath, JSON.stringify(again));
    assert.equal(run(['--check']).status, 1);
    assert.equal(run([], { SILENT_REMOVE: '1' }).status, 1);
    // 목록이 정한 설정 키를 앱에서 바꾸면 doctor가 알리고, 다음 실행이 되돌린다. 저장이 거절되면 실패다.
    const changed = JSON.parse(readFileSync(settingsFile, 'utf8'));
    const [firstKey] = Object.keys(wantedSettings);
    changed.values[firstKey] = 'changed-in-app';
    writeFileSync(settingsFile, JSON.stringify(changed));
    const drifted = run(['--check']);
    assert.equal(drifted.status, 1);
    assert.match(drifted.stdout, new RegExp(`설정 맞춤 필요: ${configured.id} ${settingsId} \\(${firstKey}\\)`));
    const conflict = run([], { SETTINGS_CONFLICT: '1' });
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, new RegExp(`${configured.id} 설정 ${settingsId}`));
    assert.match(conflict.stdout, /설정 맞춤: .* → conflict/);
    // 앱 CLI가 아니면(npm 설치) 설정을 맞추지 못한다고 알리기만 하고 실패로 치지 않는다. doctor는 계속 경고한다.
    const runtimeHelper = readFileSync(helper);
    rmSync(helper);
    const noRuntime = run();
    assert.equal(noRuntime.status, 0, noRuntime.stdout + noRuntime.stderr);
    assert.match(noRuntime.stdout, /설정 맞춤 불가/);
    assert.equal(run(['--check']).status, 1);
    writeFileSync(helper, runtimeHelper, { mode: 0o755 });
    rmSync(calls);
    assert.equal(run().status, 0);
    assert.equal(existsSync(daemon), true);
    assert.equal(callList().includes('daemon stop'), false);
    assert.equal(run(['--check']).status, 0);
    // 다른 Paseo 홈은 따로 기록한다.
    assert.equal(run(['--home', join(dir, 'missing')]).status, 2);
    assert.equal(existsSync(join(dir, 'missing')), false);

    // latest는 누락된 설치에 적용하고 기존 설치는 수동으로만 갱신한다.
    const latest = { ...revisions, [registry.id]: '2.0.0' };
    const runLatest = () => spawnSync(process.execPath, [script], {
      env: { ...env, REGISTRY_PINS: JSON.stringify(latest) }, encoding: 'utf8'
    });
    rmSync(calls);
    assert.equal(runLatest().status, 0);
    assert.deepEqual(callList(), ['plugin ls --json']);
    const latestConfig = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.equal(latestConfig.plugins[registry.id].installation.currentRevision, registry.version);
    delete latestConfig.plugins[old.id];
    writeFileSync(configPath, JSON.stringify(latestConfig));
    rmSync(calls);
    assert.equal(runLatest().status, 0);
    assert.ok(callList().includes(`plugin install ${old.source} --id ${old.id}`));
    assert.ok(callList().every(call => !call.startsWith('plugin update')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('plugin.list 시간 초과: 일치가 온전히 확인될 때만 성공하고, 아니면 변경·동기화 기록·오류 원문 없이 실패한다', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bootstrap-paseo-list-timeout-')));
  try {
    const home = join(dir, 'paseo');
    const resources = join(dir, 'Paseo.app/Contents/Resources');
    const helper = join(resources, '../Frameworks/Paseo Helper.app/Contents/MacOS/Paseo Helper');
    const clientModule = join(resources, 'app.asar/node_modules/@getpaseo/client/dist/node/index.js');
    const runner = join(resources, 'app.asar.unpacked/dist/daemon/node-entrypoint-runner.js');
    const calls = join(dir, 'calls');
    const root = join(dir, 'repo');
    for (const path of [join(resources, 'bin/paseo'), helper, clientModule, runner, join(root, 'agents/x'), join(root, 'scripts/x')]) mkdirSync(dirname(path), { recursive: true });
    writeFileSync(runner, '');
    writeFileSync(helper, `#!/usr/bin/env node
import(require('node:url').pathToFileURL(process.argv.at(-1)).href);
`, { mode: 0o755 });
    const secret = 'mock-secret-value';
    writeFileSync(clientModule, `exports.createHostClient = () => ({
  async connect() { if (process.env.CATALOG_FAIL) throw new Error('rpc ${secret}'); },
  async getPluginCatalog() { return JSON.parse(process.env.RUNNING).map(id => ({ id, clientBundle: 'x' })); },
  async close() {}
});
`);
    // 변경 명령은 성공하는 척한다. 부르기만 해도 calls에 남는다.
    writeFileSync(join(resources, 'bin/paseo'), `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2, 4).join(' ') + '\\n');
if (process.argv[3] !== 'ls') process.exit(0);
console.error(JSON.stringify({ error: { code: 'DAEMON_REQUEST_TIMEOUT', message: process.env.LS_ERROR ?? 'No response to plugin.list.request after 60000ms ${secret}' } }));
process.exit(1);
`, { mode: 0o755 });
    for (const name of ['paseo-plugins.mjs', 'paseo-skills.mjs', 'paseo-plugins-settings-client.mjs', 'paseo-app-connect.mjs']) {
      copyFileSync(new URL(name, import.meta.url), join(root, 'scripts', name));
    }
    const entry = join(root, 'scripts/paseo-plugins.mjs');
    const uuid = '7ebeb308-fdfb-4261-aeac-357e405497e5';
    const devPath = join(dir, 'dev/reg');
    const otherHome = join(dir, 'other-home/plugins/npm', uuid, 'node_modules/pkg');
    const base = () => ({
      running: ['mine', 'reg', 'npm', 'dev', 'builtin'],
      manifest: { plugins: [
        { id: 'mine', source: 'github:o/r:sub/mine', ref: 'latest' },
        { id: 'reg', source: 'o/reg', version: 'latest' },
        { id: 'npm', source: 'o/npm', version: 'latest', settings: { main: { on: true } } },
        { id: 'dev', source: 'o/dev', version: 'latest' }
      ], retired: [{ id: 'agent-list', source: 'github:o/r:agent-list' }, { id: 'old', source: 'o/old' }] },
      config: { pluginsEnabled: true, plugins: {
        mine: { path: join(home, 'plugins/mine', uuid, 'checkout/sub/mine') },
        reg: { path: join(home, 'plugins/reg', `0123456789ab-${uuid}`, 'checkout') },
        npm: { path: join(home, 'plugins/npm', uuid, 'node_modules/@s/pkg') },
        dev: { path: devPath }
      } },
      records: {
        mine: { remote: 'https://github.com/o/r.git' },
        reg: { kind: 'git', remote: 'https://github.com/x/y.git', registry: { id: 'o/reg' } },
        npm: { kind: 'npm', registry: { id: 'o/npm' } }
      },
      settings: { on: true },
      env: {}
    });
    // 상태를 새로 만들고 일반 실행과 --check를 각각 돌린다.
    const scenario = change => ['', '--check'].map(flag => {
      const state = base();
      change(state);
      for (const path of [home, join(dir, 'state'), calls]) rmSync(path, { recursive: true, force: true });
      mkdirSync(join(home, 'plugin-settings/npm'), { recursive: true });
      for (const [path, target] of Object.entries(state.links ?? {})) {
        mkdirSync(target, { recursive: true });
        mkdirSync(dirname(path), { recursive: true });
        symlinkSync(target, path);
      }
      mkdirSync(join(home, 'plugins'), { recursive: true });
      for (const path of state.files ?? []) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, secret);
      }
      for (const plugin of Object.values(state.config.plugins)) if (!state.noDirs && !state.files?.includes(plugin.path)) mkdirSync(plugin.path, { recursive: true });
      writeFileSync(join(home, 'paseo.pid'), JSON.stringify({ listen: '127.0.0.1:6767' }));
      writeFileSync(join(home, 'config.json'), JSON.stringify(state.config));
      writeFileSync(join(home, 'plugin-settings/npm/main.json'), JSON.stringify({ values: state.settings }));
      if (state.records) writeFileSync(join(home, 'plugins/sources.json'), state.rawRecords ?? JSON.stringify(state.records));
      writeFileSync(join(root, 'agents/paseo-plugins.json'), JSON.stringify(state.manifest));
      const result = spawnSync(process.execPath, [entry, ...(flag ? [flag] : [])], {
        env: { ...process.env, PATH: `${join(resources, 'bin')}:${process.env.PATH}`, PASEO_HOME: home, XDG_STATE_HOME: join(dir, 'state'), DRY_RUN: '0', RUNNING: JSON.stringify(state.running), ...state.env }, encoding: 'utf8'
      });
      assert.equal(readFileSync(calls, 'utf8'), 'plugin ls\n', '조회 말고는 아무 명령도 부르지 않는다');
      assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), JSON.stringify(state.config));
      return { flag, ...result, output: result.stdout + result.stderr, synced: existsSync(join(dir, 'state/bootstrap/paseo-plugins')) };
    });

    for (const run of scenario(() => {})) {
      assert.equal(run.status, 0, run.output);
      assert.match(run.stdout, /경고: plugin\.list 시간 초과/);
      assert.equal(run.synced, !run.flag);
    }
    // 관리형 설치 폴더가 아니면 plugins라는 폴더 아래나 UUID 폴더에 있어도 개발용이다.
    for (const path of ['src/plugins/reg', `src/${uuid}/reg`, 'src/plugins/reg/checkout']) {
      for (const run of scenario(s => { s.config.plugins.dev.path = join(dir, path); })) {
        assert.equal(run.status, 0, path + run.output);
        assert.equal(run.synced, !run.flag);
      }
    }
    mkdirSync(otherHome, { recursive: true });
    mkdirSync(join(dir, 'dev'), { recursive: true });
    symlinkSync(otherHome, join(dir, 'dev/link'));
    // enabled는 생략하거나 true·false일 수 있다. 은퇴했지만 다른 소스인 꺼진 설치는 지금처럼 유지한다.
    for (const run of scenario(s => {
      s.config.plugins.mine.enabled = true;
      s.config.plugins.old = { path: join(dir, 'dev/old'), enabled: false };
    })) {
      assert.equal(run.status, 0, run.output);
      assert.equal(run.synced, !run.flag);
    }
    // kind를 생략한 기록은 git이다(레지스트리 설치 포함). 명시한 git도 같다.
    for (const run of scenario(s => { delete s.records.reg.kind; s.records.mine.kind = 'git'; })) {
      assert.equal(run.status, 0, run.output);
      assert.equal(run.synced, !run.flag);
    }
    // 관리 루트 전체가 링크여도 그 아래 ID·설치 ID가 같으면 정상 설치다.
    for (const run of scenario(s => { s.links = { [join(home, 'plugins')]: join(dir, 'moved/plugins') }; })) {
      assert.equal(run.status, 0, run.output);
      assert.equal(run.synced, !run.flag);
    }
    // latest·npm 기록·실행 중·설정 없음인 플러그인 하나. 설치 폴더의 링크만 바꿔 본다.
    const single = links => s => {
      s.running = ['abc'];
      s.manifest = { plugins: [{ id: 'abc', source: 'a/b', version: 'latest' }] };
      s.config.plugins = { abc: { path: join(home, 'plugins/abc', uuid, 'node_modules/pkg') } };
      s.records = { abc: { kind: 'npm', registry: { id: 'a/b' } } };
      s.links = links;
    };
    for (const run of scenario(single({}))) assert.equal(run.status, 0, run.output);
    const otherUuid = '11111111-2222-4333-8444-555555555555';
    const rejected = {
      '설치 ID 폴더가 다른 홈의 다른 플러그인으로 가는 링크': single({ [join(home, 'plugins/abc', uuid)]: join(dir, 'other-home/plugins/different', uuid) }),
      '설치 ID 폴더가 다른 홈의 같은 플러그인으로 가는 링크': single({ [join(home, 'plugins/abc', uuid)]: join(dir, 'other-home/plugins/abc', uuid) }),
      '설치 ID 폴더가 같은 플러그인의 다른 설치로 가는 링크': single({ [join(home, 'plugins/abc', uuid)]: join(home, 'plugins/abc', otherUuid) }),
      '플러그인 ID 폴더가 같은 홈의 다른 플러그인으로 가는 링크': single({ [join(home, 'plugins/abc')]: join(home, 'plugins/different') }),
      '플러그인 ID 폴더가 다른 홈으로 가는 링크': single({ [join(home, 'plugins/abc')]: join(dir, 'other-home/plugins/abc') }),
      'git 플러그인 폴더가 같은 설치의 checkout 밖으로 가는 링크': s => { s.links = { [join(home, 'plugins/mine', uuid, 'checkout/sub/mine')]: join(home, 'plugins/mine', uuid, 'outside-checkout') }; },
      'git 플러그인 폴더가 같은 checkout의 다른 폴더로 가는 링크': s => { s.links = { [join(home, 'plugins/mine', uuid, 'checkout/sub/mine')]: join(home, 'plugins/mine', uuid, 'checkout/sub/other') }; },
      'git 중간 폴더가 링크': s => { s.links = { [join(home, 'plugins/mine', uuid, 'checkout/sub')]: join(home, 'plugins/mine', uuid, 'checkout/real') }; },
      'checkout 폴더가 링크': s => { s.links = { [join(home, 'plugins/mine', uuid, 'checkout')]: join(home, 'plugins/mine', uuid, 'outside-checkout') }; },
      'npm 패키지 폴더가 같은 설치의 node_modules 밖으로 가는 링크': single({ [join(home, 'plugins/abc', uuid, 'node_modules/pkg')]: join(home, 'plugins/abc', uuid, 'outside') }),
      'npm 패키지 폴더가 다른 패키지로 가는 링크': single({ [join(home, 'plugins/abc', uuid, 'node_modules/pkg')]: join(home, 'plugins/abc', uuid, 'node_modules/other') }),
      'node_modules 폴더가 링크': single({ [join(home, 'plugins/abc', uuid, 'node_modules')]: join(home, 'plugins/abc', uuid, 'outside') }),
      '패키지 이름 없는 npm 경로': s => { s.config.plugins.npm.path = join(home, 'plugins/npm', uuid, 'node_modules/@s'); },
      '패키지 폴더가 설치 폴더 밖으로 가는 링크': single({ [join(home, 'plugins/abc', uuid, 'node_modules/pkg')]: join(dir, 'dev/pkg') }),
      '카탈로그에만 있는 플러그인': s => { delete s.config.plugins.mine; },
      '카탈로그에만 있는 은퇴 플러그인': s => { s.running.push('old'); },
      '설치 누락': s => { delete s.config.plugins.mine; s.running.shift(); },
      '낡은 npm 기록과 다른 홈의 개발 경로': s => { s.config.plugins.old = { path: otherHome }; s.records.old = { kind: 'npm', registry: { id: 'o/old' } }; },
      // 기록·설정 없이 다른 홈의 관리형 경로만 남으면 개발용 폴더와 구분해야 한다.
      '기록 없는 다른 홈의 npm 경로': s => { s.config.plugins.npm.path = otherHome; delete s.records.npm; delete s.manifest.plugins[2].settings; },
      '기록 없는 다른 홈의 git 경로': s => { s.config.plugins.reg.path = join(dir, 'other-home/plugins/reg', `0123456789ab-${uuid}`, 'checkout'); delete s.records.reg; },
      '다른 홈 관리형 경로로 가는 링크': s => { s.config.plugins.dev.path = join(dir, 'dev/link'); },
      'git 상대경로': s => { s.config.plugins['agent-list'] = { path: join(home, 'plugins/checkout/agent-list') }; s.records['agent-list'] = { kind: 'git', remote: 'https://github.com/o/r.git' }; },
      '정규화되지 않은 경로': s => { s.config.plugins.dev.path = `${dir}/dev/../dev/reg`; },
      '제거할 은퇴 플러그인': s => { s.config.plugins.old = { path: join(home, 'plugins/old', uuid, 'node_modules/pkg') }; s.records.old = { kind: 'npm', registry: { id: 'o/old' } }; },
      'sources.json 누락': s => { s.records = null; },
      '깨진 sources.json': s => { s.rawRecords = `${secret} {`; },
      '항목이 깨진 sources.json': s => { s.records.mine = null; },
      ...Object.fromEntries([null, '', ' ', 'GIT', secret, 0, false, {}, ['git']].map(kind => [`기록의 kind가 ${JSON.stringify(kind)}`, s => { s.records.mine.kind = kind; }])),
      ...Object.fromEntries([undefined, null, '', ' \t\n', 0, true, {}, [secret]].map(remote => [`레지스트리 git 기록의 remote가 ${JSON.stringify(remote)}`, s => { s.records.reg.remote = remote; }])),
      'kind를 생략한 git 기록의 빈 remote': s => { s.records.reg = { remote: '', registry: { id: 'o/reg' } }; },
      '빈 카탈로그': s => { s.running = []; },
      '실행 안 됨': s => { s.running = s.running.filter(id => id !== 'reg'); },
      'git 플러그인 경로가 일반 파일': s => { s.files = [s.config.plugins.mine.path]; },
      'npm 플러그인 경로가 일반 파일': s => { s.files = [s.config.plugins.npm.path]; },
      '개발 경로가 일반 파일': s => { s.config.plugins.dev.path = join(dir, 'dev/file'); s.files = [s.config.plugins.dev.path]; },
      'enabled가 문자열 "false"': s => { s.config.plugins.reg.enabled = 'false'; },
      'enabled가 비밀값 문자열': s => { s.config.plugins.reg.enabled = secret; },
      'enabled가 null': s => { s.config.plugins.reg.enabled = null; },
      'enabled가 숫자 0': s => { s.config.plugins.reg.enabled = 0; },
      '꺼진 플러그인': s => { s.config.plugins.reg.enabled = false; },
      '플러그인 사용 꺼짐': s => { s.config.pluginsEnabled = false; },
      '다른 소스': s => { s.records.reg.registry.id = 'z/reg'; },
      '설치 폴더 없음': s => { s.noDirs = true; },
      '설정 차이': s => { s.settings = { on: false }; },
      'RPC 실패': s => { s.env.CATALOG_FAIL = '1'; }
    };
    for (const [name, change] of Object.entries(rejected)) {
      for (const run of scenario(change)) {
        const label = `${name} ${run.flag}`;
        assert.equal(run.status, 1, label + run.output);
        assert.match(run.stderr, /plugin\.list 시간 초과.*아무것도 바꾸지 않았습니다/, label);
        assert.equal(run.synced, false, label);
        assert.ok(!run.output.includes(secret), label);
      }
    }
    // 고정 버전과 다른 오류는 대신 조회하지 않고 원래 실패를 남긴다.
    for (const run of scenario(s => { s.manifest.plugins[0].ref = 'a'.repeat(40); })) {
      assert.equal(run.status, 1);
      assert.equal(run.stderr, 'Paseo 플러그인: 플러그인 목록 확인 실패: plugin.list 시간 초과\n');
      assert.ok(!run.output.includes(secret));
      assert.equal(run.synced, false);
    }
    for (const run of scenario(s => { s.env.LS_ERROR = 'Timed out waiting for connection to send message'; })) {
      assert.equal(run.status, 1);
      assert.match(run.stderr, /Timed out waiting for connection/);
      assert.equal(run.synced, false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
