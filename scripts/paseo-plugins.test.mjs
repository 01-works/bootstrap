import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitSource, listWithoutRevision, planPlugins, reviewedTarget, settingsDrift, settingsNotRunning, storedSettings, validate } from './paseo-plugins.mjs';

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

test('plugin.list 시간 초과: 고정 버전이 없을 때만 git을 쓰지 않는 조회로 확인하고, 실행 안 됨·조회 실패는 숨기지 않는다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-paseo-list-timeout-'));
  try {
    const home = join(dir, 'paseo');
    const resources = join(dir, 'Paseo.app/Contents/Resources');
    const helper = join(resources, '../Frameworks/Paseo Helper.app/Contents/MacOS/Paseo Helper');
    const clientModule = join(resources, 'app.asar/node_modules/@getpaseo/client/dist/node/index.js');
    const runner = join(resources, 'app.asar.unpacked/dist/daemon/node-entrypoint-runner.js');
    const calls = join(dir, 'calls');
    for (const path of [join(resources, 'bin/paseo'), helper, clientModule, runner, join(home, 'plugins/x')]) mkdirSync(dirname(path), { recursive: true });
    writeFileSync(runner, '');
    writeFileSync(helper, `#!/usr/bin/env node
import(require('node:url').pathToFileURL(process.argv.at(-1)).href);
`, { mode: 0o755 });
    writeFileSync(clientModule, `exports.createHostClient = () => ({
  async connect() { if (process.env.CATALOG_FAIL) throw new Error('catalog down'); },
  async getPluginCatalog() { return JSON.parse(process.env.RUNNING).map(id => ({ id, clientBundle: 'x' })); },
  async close() {}
});
`);
    writeFileSync(join(resources, 'bin/paseo'), `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(calls)}, process.argv[3] + '\\n');
console.error(JSON.stringify({ error: { code: 'DAEMON_REQUEST_TIMEOUT', message: process.env.LS_ERROR ?? 'No response to plugin.list.request after 60000ms' } }));
process.exit(1);
`, { mode: 0o755 });
    writeFileSync(join(home, 'paseo.pid'), JSON.stringify({ listen: '127.0.0.1:6767' }));
    const fixture = { plugins: [
      { id: 'mine', source: 'github:o/r:sub/mine', ref: 'latest' },
      { id: 'reg', source: 'o/reg', version: 'latest' },
      { id: 'npm', source: 'o/npm', version: 'latest' },
      { id: 'dev', source: 'o/dev', version: 'latest' }
    ], retired: [{ id: 'old', source: 'o/old' }] };
    const uuid = '7ebeb308-fdfb-4261-aeac-357e405497e5';
    const config = { pluginsEnabled: true, plugins: {
      mine: { path: join(home, 'plugins/mine', uuid, 'checkout/sub/mine') },
      reg: { path: join(home, 'plugins/reg', uuid, 'checkout') },
      npm: { path: join(home, 'plugins/npm', uuid, 'node_modules/pkg') },
      dev: { path: '/dev/reg' }
    } };
    const records = {
      mine: { kind: 'git', remote: 'https://github.com/o/r.git' },
      reg: { kind: 'git', remote: 'https://github.com/x/y.git', registry: { id: 'o/reg' } },
      npm: { kind: 'npm', registry: { id: 'o/npm' } },
      old: { kind: 'npm', registry: { id: 'o/old' } }
    };
    writeFileSync(join(home, 'config.json'), JSON.stringify(config));
    writeFileSync(join(home, 'plugins/sources.json'), JSON.stringify(records));

    // 데몬 목록과 같은 판단이 나온다: 소스 일치·개발용 폴더·꺼짐·실행 안 됨·은퇴.
    const list = listWithoutRevision(home, { ...config, plugins: { ...config.plugins, old: { path: '/x' }, off: { path: '/off', enabled: false } } }, records, ['mine', 'reg', 'dev']);
    const plan = planPlugins(config, fixture, list);
    assert.deepEqual(plan.foreign, []);
    assert.deepEqual(plan.dev, [{ id: 'dev', path: '/dev/reg' }]);
    assert.deepEqual(plan.stopped.map(item => item.id), ['npm']);
    assert.deepEqual(plan.remove.map(item => item.id), ['old']);
    assert.equal(list.find(item => item.id === 'off').status, 'disabled');
    assert.ok(listWithoutRevision(home, { ...config, pluginsEnabled: false }, records, ['mine']).every(item => item.status === 'disabled'));

    const root = join(dir, 'repo');
    mkdirSync(join(root, 'agents'), { recursive: true });
    mkdirSync(join(root, 'scripts'));
    for (const name of ['paseo-plugins.mjs', 'paseo-skills.mjs', 'paseo-plugins-settings-client.mjs', 'paseo-app-connect.mjs']) {
      copyFileSync(new URL(name, import.meta.url), join(root, 'scripts', name));
    }
    const manifestFile = join(root, 'agents/paseo-plugins.json');
    writeFileSync(manifestFile, JSON.stringify(fixture));
    const entry = realpathSync(join(root, 'scripts/paseo-plugins.mjs'));
    const all = JSON.stringify(['mine', 'reg', 'npm', 'dev']);
    const run = (args = [], extra = {}) => spawnSync(process.execPath, [entry, ...args], {
      env: { ...process.env, PATH: `${join(resources, 'bin')}:${process.env.PATH}`, PASEO_HOME: home, XDG_STATE_HOME: join(dir, 'state'), DRY_RUN: '0', RUNNING: all, ...extra }, encoding: 'utf8'
    });
    const ok = run();
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /경고: .*plugin\.list.*제때 응답하지 않아/);
    assert.match(ok.stdout, /맞출 플러그인이 없습니다/);
    const stopped = run(['--check'], { RUNNING: JSON.stringify(['mine', 'npm', 'dev']) });
    assert.equal(stopped.status, 1);
    assert.match(stopped.stdout, /실행 안 됨: reg \(failed\)/);

    const down = run([], { CATALOG_FAIL: '1' });
    assert.equal(down.status, 1);
    assert.match(down.stderr, /plugin\.list 시간 초과, 대신 쓴 조회도 실패 \(catalog down\)/);
    // 다른 오류는 대신 조회하지 않는다.
    const other = run([], { LS_ERROR: 'Timed out waiting for connection to send message' });
    assert.equal(other.status, 1);
    assert.match(other.stderr, /플러그인 목록 확인 실패/);
    // 설치할 것이 있어 여러 번 조회해도 시간 초과는 한 번만 기다린다. 실패한 설치는 실패로 남는다.
    writeFileSync(manifestFile, JSON.stringify({ plugins: [...fixture.plugins, { id: 'new', source: 'o/new', version: 'latest' }] }));
    rmSync(calls);
    const install = run();
    assert.equal(install.status, 1);
    assert.match(install.stderr, /실패: new/);
    assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), ['ls', 'install']);
    // 고정 버전은 설치 커밋을 비교해야 하므로 지금처럼 실패로 남긴다.
    writeFileSync(manifestFile, JSON.stringify({ plugins: [{ id: 'mine', source: 'github:o/r:sub/mine', ref: 'a'.repeat(40) }] }));
    const pinned = run();
    assert.equal(pinned.status, 1);
    assert.match(pinned.stderr, /No response to plugin\.list\.request/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
