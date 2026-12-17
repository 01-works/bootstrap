import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mergeProfiles } from './paseo-profiles.mjs';

const manifest = JSON.parse(readFileSync(new URL('../agents/paseo-profiles.json', import.meta.url), 'utf8'));
const script = new URL('./paseo-profiles.mjs', import.meta.url).pathname;

test('역할마다 프로필 하나: 일반 감독과 판단이 필요한 구현은 Opus, 설계·1차 리뷰는 Astra, Fable은 정책 검토·설계 전용', () => {
  for (const [name, model, modeId, thinkingOptionId] of [
    ['Supervisor', 'claude-opus-5-5', 'bypassPermissions', 'high'],
    ['Advanced Builder', 'claude-opus-5-5', 'bypassPermissions', 'high'],
    ['Reviewer', 'gpt-6.3-astra', 'auto-review', 'medium'],
    ['Architect', 'gpt-6.3-astra', 'auto-review', 'xhigh'],
    ['Deep Reviewer', 'claude-opus-5-5', 'bypassPermissions', 'high'],
    ['Policy Reviewer (Fable)', 'claude-fable-5-2', 'bypassPermissions', 'high'],
    ['Policy Reviewer (Astra)', 'gpt-6.3-astra', 'auto-review', 'xhigh'],
  ]) {
    const profile = manifest.profiles.find(p => p.name === name);
    assert.deepEqual([profile.model, profile.modeId, profile.thinkingOptionId],
      [model, modeId, thinkingOptionId], name);
  }
  const supervisor = manifest.profiles.find(p => p.name === 'Supervisor');
  assert.equal(supervisor.provider, 'claude');
  // 범위가 분명한 구현은 Builder, 판단이 필요한 구현은 Advanced Builder로 감독 notes와 Advanced Builder notes가 같은 기준을 쓴다.
  assert.match(supervisor.notes, /분명한 구현·수정과 리뷰 지적 반영 회차는 Builder, 그 밖의 구현·탐색·테스트는 Advanced Builder/);
  assert.doesNotMatch(supervisor.notes, /일반 구현[^.]*Builder/);
  const builder = manifest.profiles.find(p => p.name === 'Advanced Builder');
  assert.match(builder.notes, /설계 판단이 필요한 구현, 돈·권한·보안·워크플로 정책, Paseo 도구·브라우저/);
  assert.match(builder.notes, /분명한 구현·수정과 리뷰 지적 반영 회차는 Builder가 기본/);
  assert.match(supervisor.notes, /총괄과 돈\(결제·정산\)·권한\(보안 포함\)·운영 승격을 다루는 lane 감독은 이 프로필 대신 codex\/gpt-6\.3-astra\(high, full-access\)를 직접 선택한다/);
  // 비용 때문에 Fable은 정책 검토·설계 프로필에만, Astra는 구현 결과의 1차 리뷰, 설계와 정책 검토·설계에만 둔다. 모델 대체 프로필은 두지 않는다.
  assert.deepEqual(manifest.profiles.filter(p => /fable|astra/i.test(p.model ?? '')).map(p => p.name),
    ['Reviewer', 'Architect', 'Policy Reviewer (Fable)', 'Policy Reviewer (Astra)']);
  for (const name of ['Policy Reviewer (Fable)', 'Policy Reviewer (Astra)']) {
    const notes = manifest.profiles.find(p => p.name === name).notes;
    assert.match(notes, /에만 쓰는 읽기 전용 검토자/, name);
    assert.match(notes, /그 밖의 리뷰에는 쓰지 않는다/, name);
    assert.match(notes, /yw-chief-supervisor의 새 운영 정책 설계/, name);
  }
  for (const profile of manifest.profiles) {
    assert.doesNotMatch(profile.notes ?? '', /한도 소진|대체 프로필/, profile.name);
  }
});

test('Opus (agy)는 역할 없이 사용자가 직접 고르는 선택용 프로필이다', () => {
  const profile = manifest.profiles.find(p => p.name === 'Opus (agy)');
  assert.deepEqual([profile.provider, profile.model, profile.modeId, profile.thinkingOptionId],
    ['antigravity', 'claude-opus-5-5', 'full-access', 'high']);
  assert.match(profile.notes, /사용자가 직접 고를 때만 쓰고 Supervisor는 자동으로 고르지 않는다/);
  assert.match(profile.notes, /감독 작업과 브라우저 작업에는 쓰지 않/);
});

test('Builder는 사용자가 ds로 부르는 프로필이고 Pi에 없는 모드를 지정하지 않는다', () => {
  const profile = manifest.profiles.find(p => p.name === 'Builder');
  assert.deepEqual([profile.provider, profile.model, profile.modeId, profile.thinkingOptionId],
    ['pi', 'openrouter/deepseek/deepseek-v4.1-flash-1214', undefined, 'high']);
  assert.match(profile.notes, /사용자가 ds라고 부르면 이 프로필/);
  assert.match(profile.notes, /요구사항·범위·검증 기준이 분명한 구현·수정/);
  assert.match(profile.notes, /분명한 구현·수정과 리뷰 지적 반영 회차[^\n]*기본으로 이 프로필에 배정/);
  assert.match(profile.notes, /설계 판단이 필요한 작업/);
  assert.match(profile.notes, /Advanced Builder\(Opus\)에 맡긴다/);
  assert.match(profile.notes, /새 Reviewer\(Astra\) 세션의 1차 리뷰/);
  assert.match(profile.notes, /감독, 브라우저·UI 검증, 리뷰 결함 확정에는 쓰지 않/);
  assert.match(profile.notes, /바꾸지 말라고 적고 끝난 뒤 git status로 확인/);
  assert.match(profile.notes, /pi update --models 후 paseo reload/);
});

test('보조 리뷰 프로필은 수정하지 않는 모드로 실행하고 권한 자동 승인을 켜지 않는다', () => {
  for (const [name, provider, model, modeId, thinkingOptionId] of [
    ['Scan Reviewer', 'antigravity', 'gemini-4-neon', 'full-access', 'high'],
    ['Gemini Cross-check', 'antigravity', 'gemini-4-neon', 'full-access', 'high'],
  ]) {
    const profile = manifest.profiles.find(p => p.name === name);
    assert.deepEqual([profile.provider, profile.model, profile.modeId, profile.thinkingOptionId],
      [provider, model, modeId, thinkingOptionId], name);
    assert.equal(profile.featureValues?.auto_accept, undefined, name);
    assert.match(profile.notes, /바꾸지 말라고 명시/, name);
  }
  assert.match(manifest.profiles.find(p => p.name === 'Scan Reviewer').notes, /비밀값이 있는 저장소에는 쓰지 않/);
  // 없앤 프로필은 기기에서 지우도록 removed에만 남긴다.
  for (const { id, name } of manifest.removed ?? []) {
    assert.ok(!manifest.profiles.some(p => p.id === id || p.name === name), name);
  }
  // 이전에 설치된 Bug Hunter·Helper는 명시적 갱신에서 지워진다.
  const old = [{ id: 'bootstrap-bug-hunter', name: 'Bug Hunter', provider: 'opencode', model: 'openrouter/moonshotai/kimi-k3.1-pro' },
    { id: 'bootstrap-helper', name: 'Helper', provider: 'opencode', model: 'openrouter/deepseek/deepseek-v4.1-flash-1017' }];
  const updated = mergeProfiles(old, manifest, true);
  for (const { id, name } of old) {
    assert.ok(updated.changes.includes(`제거: ${name}`), name);
    assert.equal(updated.profiles.some(p => p.id === id), false, name);
  }
});

test('기존 Builder와 DeepSeek의 ID와 외형을 보존하고 이름을 한 번만 바꾼다', () => {
  const existing = [
    { id: 'bootstrap-builder', name: 'Builder', provider: 'claude', icon: 'hammer' },
    { id: 'bootstrap-deepseek-pi', name: 'DeepSeek (Pi)', provider: 'pi', color: 'green' }
  ];
  assert.deepEqual(mergeProfiles(existing, manifest).profiles.slice(0, 2), existing);
  const { profiles } = mergeProfiles(existing, manifest, true);
  assert.deepEqual(profiles.slice(0, 2), [
    { ...manifest.profiles.find(p => p.name === 'Advanced Builder'), icon: 'hammer' },
    { ...manifest.profiles.find(p => p.name === 'Builder'), color: 'green' }
  ]);
  assert.deepEqual(mergeProfiles(profiles, manifest, true).changes, []);
  const restored = mergeProfiles(profiles, { profiles: existing }, true);
  assert.deepEqual(restored.profiles.slice(0, 2), existing);
});

test('Pi가 없던 기기는 갱신 전까지 기존 Builder 이름을 유지한다', () => {
  const existing = [{ id: 'bootstrap-builder', name: 'Builder', provider: 'claude', model: 'custom' }];
  const pending = mergeProfiles(existing, manifest);
  assert.deepEqual(pending.drift, ['Advanced Builder', 'Builder']);
  assert.deepEqual(pending.profiles.filter(p => p.name === 'Builder'), existing);
  const { profiles } = mergeProfiles(pending.profiles, manifest, true);
  assert.equal(profiles.find(p => p.name === 'Advanced Builder').id, 'bootstrap-builder');
  assert.equal(profiles.find(p => p.name === 'Builder').provider, 'pi');
});

test('관리 ID가 없는 Claude Builder도 기존 Pi 프로필과 함께 이전한다', () => {
  const existing = [
    { id: 'legacy-id', name: 'Builder', provider: 'claude', icon: 'hammer' },
    { id: 'bootstrap-deepseek-pi', name: 'DeepSeek (Pi)', provider: 'pi', color: 'green' },
  ];
  const pending = mergeProfiles(existing, manifest);
  assert.deepEqual(pending.profiles.slice(0, 2), existing);
  assert.deepEqual(pending.drift, ['Advanced Builder', 'Builder']);
  const { profiles } = mergeProfiles(pending.profiles, manifest, true);
  assert.deepEqual(profiles.slice(0, 2), [
    { ...manifest.profiles.find(p => p.name === 'Advanced Builder'), id: 'legacy-id', icon: 'hammer' },
    { ...manifest.profiles.find(p => p.name === 'Builder'), color: 'green' },
  ]);
  assert.equal(profiles.length, manifest.profiles.length);
  assert.deepEqual(mergeProfiles(profiles, manifest, true).changes, []);

  // 이전할 자리가 이미 있거나 Claude 이외의 Builder는 임의로 바꾸지 않는다.
  assert.throws(() => mergeProfiles([...existing,
    { id: 'bootstrap-builder', name: 'Advanced Builder', provider: 'claude' },
  ], manifest, true), /모호합니다: Advanced Builder/);
  assert.throws(() => mergeProfiles([{ ...existing[0], provider: 'codex' }, existing[1]],
    manifest, true), /모호합니다: Builder/);
});

test('기존 개인 설정 유지, 누락 추가, 반복 실행 시 중복 없음', () => {
  const existing = [{ id: 'user-id', name: 'Builder', provider: 'claude', model: 'custom' },
    { id: 'personal', name: 'Personal', provider: 'codex' }];
  const result = mergeProfiles(existing, manifest);
  assert.deepEqual(result.profiles.slice(0, 2), existing);
  assert.deepEqual(result.drift, ['Builder']);
  assert.equal(result.profiles.length, manifest.profiles.length + 1);
  assert.equal(mergeProfiles(result.profiles, manifest).changes.length, 0);
});

test('명시적 갱신은 ID·외형을 보존하고 제공자 기능을 교체하며 이전 이름을 이전한다', () => {
  const existing = [
    { id: 'a', name: 'Architect', provider: 'claude', icon: 'hammer', featureValues: { effort: 'max' } },
    { id: 'b', name: 'Cross Reviewer', provider: 'claude', color: 'orange' }
  ];
  // 갱신 없이는 이전 이름을 그대로 두고 새 이름의 프로필을 따로 추가하지 않는다.
  assert.equal(mergeProfiles(existing, manifest).profiles.some(p => p.name === 'Deep Reviewer'), false);
  const result = mergeProfiles(existing, manifest, true);
  assert.equal(result.profiles.length, manifest.profiles.length);
  assert.equal(result.profiles[0].provider, 'codex');
  assert.equal(result.profiles[0].id, 'a');
  assert.equal(result.profiles[0].icon, 'hammer');
  assert.deepEqual(result.profiles[0].featureValues, { plan_mode: true });
  assert.equal(result.profiles[1].name, 'Deep Reviewer');
  assert.equal(result.profiles[1].id, 'b');
  assert.equal(result.profiles[1].color, 'orange');
  assert.deepEqual(mergeProfiles(result.profiles, manifest, true).changes, []);
});

test('명시적 갱신은 제공자가 바뀔 때만 이전 제공자 전용 options를 지운다', () => {
  const existing = [
    { id: 'bootstrap-supervisor', name: 'Supervisor', provider: 'codex', options: { service_tier: 'fast' } },
    { id: 'bootstrap-reviewer', name: 'Reviewer', provider: 'codex', options: { service_tier: 'fast' } },
  ];
  const { profiles } = mergeProfiles(existing, manifest, true);
  assert.equal(profiles[0].provider, 'claude');
  assert.equal(Object.hasOwn(profiles[0], 'options'), false);
  assert.deepEqual(profiles[1].options, { service_tier: 'fast' });
});

test('저장소에서 없앤 프로필은 저장소 ID일 때만 명시적 갱신에서 지우고, 이전 이름은 새 이름으로 이어진다', () => {
  const target = { id: 'bootstrap-new', name: 'New Reviewer', provider: 'codex', model: 'm' };
  const migration = {
    renames: { 'Old Reviewer': 'New Reviewer' },
    removed: [{ id: 'bootstrap-gone', name: 'Gone' }, { id: 'bootstrap-gone-2', name: 'Gone 2' }],
    profiles: [target],
  };
  const existing = [
    { id: 'bootstrap-gone', name: 'Gone', provider: 'codex' },
    { id: 'mine', name: 'Gone 2', provider: 'claude' },
    { id: 'y', name: 'Old Reviewer', provider: 'codex', color: 'blue' },
  ];
  const kept = mergeProfiles(existing, migration);
  assert.deepEqual(kept.profiles.slice(0, 2), existing.slice(0, 2));
  assert.ok(kept.drift.includes('Gone') && kept.drift.includes('Gone 2'));
  const result = mergeProfiles(existing, migration, true);
  assert.equal(result.profiles.some(p => p.id === 'bootstrap-gone'), false);
  assert.ok(result.changes.includes('제거: Gone'));
  // 이름만 같은 개인 프로필은 지우지 않고 차이로 알린다.
  assert.ok(result.profiles.some(p => p.id === 'mine'));
  assert.ok(result.drift.includes('Gone 2'));
  const renamed = result.profiles.find(p => p.id === 'y');
  assert.deepEqual([renamed.name, renamed.model, renamed.color], ['New Reviewer', 'm', 'blue']);
  assert.deepEqual(mergeProfiles(result.profiles, migration, true).changes, []);
});

test('중복과 모호한 이전은 쓰기 전에 거부', () => {
  assert.throws(() => mergeProfiles([{ id: 'a', name: 'Same', provider: 'codex' },
    { id: 'b', name: 'Same', provider: 'claude' }], manifest));
  assert.throws(() => mergeProfiles([{ id: 'a', name: 'Deep Reviewer', provider: 'claude' },
    { id: 'b', name: 'Cross Reviewer', provider: 'claude' }], manifest, true));
});

test('CLI 병합: dry-run·check 무변경, 백업 권한, 타 설정 보존, 재실행 무변경', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-paseo-test-'));
  try {
    const home = join(dir, 'paseo');
    const state = join(dir, 'state');
    const bin = join(dir, 'bin');
    mkdirSync(home); mkdirSync(bin);
    const configPath = join(home, 'config.json');
    const original = { version: 1, daemon: { listen: '127.0.0.1:7777', relay: { enabled: false } }, plugins: { enabled: true } };
    writeFileSync(configPath, JSON.stringify(original));
    // CLI 호출 계약만 대역으로 검증. 실제 CLI의 스키마 검증은 별도로 실행한다.
    writeFileSync(join(bin, 'paseo'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
require('node:assert/strict').deepEqual(args.slice(0, 3), ['daemon', 'config', 'set']);
const target = path.join(args[6], 'config.json');
fs.appendFileSync(path.join(path.dirname(args[6]), 'calls'), args[3] + '\\n');
if (process.env.FAIL_KEY === args[3]) process.exit(1);
const config = JSON.parse(fs.readFileSync(target, 'utf8'));
const keys = args[3].split('.');
let node = config;
for (const key of keys.slice(0, -1)) node = node[key] ??= {};
node[keys.at(-1)] = JSON.parse(args[4]);
fs.writeFileSync(target, JSON.stringify(config));
`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, PASEO_HOME: home, XDG_STATE_HOME: state, DRY_RUN: '0' };
    const run = (...args) => spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
    const initial = readFileSync(configPath, 'utf8');
    assert.equal(run('--dry-run').status, 0);
    assert.equal(run('--check').status, 1);
    assert.equal(readFileSync(configPath, 'utf8'), initial);
    assert.equal(existsSync(state), false);
    const applied = run();
    assert.equal(applied.status, 0, applied.stderr);
    const actual = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.equal(actual.daemon.agentProfiles.length, manifest.profiles.length);
    assert.equal(actual.daemon.mcp.injectIntoAgents, true);
    assert.equal(actual.daemon.autoArchiveAfterMerge, false);
    delete actual.daemon.agentProfiles;
    delete actual.daemon.mcp;
    delete actual.daemon.autoArchiveAfterMerge;
    assert.deepEqual(actual, original);
    const backupRoot = join(state, 'bootstrap/backup');
    const backups = readdirSync(backupRoot);
    assert.equal(backups.length, 1);
    const backup = join(backupRoot, backups[0], 'config.json');
    assert.equal(readFileSync(backup, 'utf8'), initial);
    assert.equal(statSync(backup).mode & 0o777, 0o600);
    assert.equal(run('--check').status, 0);
    assert.equal(run().status, 0);
    assert.equal(readdirSync(backupRoot).length, 1);
    assert.equal(run('--home', join(dir, 'missing')).status, 2);
    assert.equal(existsSync(join(dir, 'missing')), false);
    writeFileSync(configPath, '{bad json');
    assert.equal(run().status, 1);
    assert.equal(readFileSync(configPath, 'utf8'), '{bad json');

    // 프로필은 맞고 도구만 꺼진 기기: 도구 값만 저장. 저장 실패는 실패로 보고하고 재실행으로 마무리한다.
    const calls = join(dir, 'calls');
    writeFileSync(configPath, JSON.stringify({ daemon: { agentProfiles: manifest.profiles, autoArchiveAfterMerge: false } }));
    rmSync(calls, { force: true });
    assert.equal(run('--check').status, 1);
    const failed = spawnSync(process.execPath, [script], { env: { ...env, FAIL_KEY: 'daemon.mcp.injectIntoAgents' }, encoding: 'utf8' });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /injectIntoAgents/);
    assert.equal(run().status, 0);
    assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), ['daemon.mcp.injectIntoAgents', 'daemon.mcp.injectIntoAgents']);
    assert.equal(run('--check').status, 0);

    // 이전 bootstrap이 자동 아카이브를 켠 기기: 그 값만 끈다.
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.daemon.autoArchiveAfterMerge = true;
    writeFileSync(configPath, JSON.stringify(config));
    rmSync(calls, { force: true });
    assert.equal(run('--check').status, 1);
    assert.equal(run().status, 0);
    assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), ['daemon.autoArchiveAfterMerge']);
    assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).daemon.autoArchiveAfterMerge, false);
    assert.equal(run('--check').status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
