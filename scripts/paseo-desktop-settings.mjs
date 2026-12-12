// Paseo Desktop이 다음 시작 때 읽을 설정을 맞춘다.
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const file = join(homedir(), 'Library/Application Support/Paseo/desktop-settings.json');
const label = 'Paseo Desktop 종료 후 데몬 유지';

function readSettings() {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('desktop-settings.json을 일반 파일로 읽을 수 없습니다');
  return stat ? readFileSync(file, 'utf8') : null;
}

function object(value, name) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`desktop-settings.json의 ${name}이 객체여야 합니다`);
  }
  return value;
}

function main() {
  const [mode = '', ...rest] = process.argv.slice(2);
  if (rest.length || !['', '--check', '--dry-run'].includes(mode)) {
    throw new Error('사용법: node scripts/paseo-desktop-settings.mjs [--check|--dry-run]');
  }
  const before = readSettings();
  let document;
  try {
    document = before === null ? { version: 1 } : JSON.parse(before);
  } catch {
    throw new Error('desktop-settings.json을 JSON으로 읽을 수 없습니다');
  }
  object(document, '최상위 값');
  const settings = object(document.settings === undefined ? {} : document.settings, 'settings');
  const daemon = object(settings.daemon === undefined ? {} : settings.daemon, 'settings.daemon');
  const migrations = object(document.migrations === undefined ? {} : document.migrations, 'migrations');
  if (daemon.keepRunningAfterQuit === true && migrations.daemonStopOnQuitDefaultApplied === true) {
    console.log(`  ✓ ${label} 설정됨`);
    return;
  }
  if (mode === '--check') throw new Error('설정 필요 → ./bootstrap.sh --only paseo');
  if (mode === '--dry-run' || process.env.DRY_RUN === '1') {
    console.log(`    [dry-run] ${label} 설정: ${file}`);
    return;
  }

  const next = {
    ...document,
    settings: { ...settings, daemon: { ...daemon, keepRunningAfterQuit: true } },
    migrations: { ...migrations, daemonStopOnQuitDefaultApplied: true },
  };
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.bootstrap.${randomUUID()}`;
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    if (readSettings() !== before) throw new Error('설정이 동시에 바뀌었습니다. 다시 실행하세요');
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  console.log(`  ✓ ${label} 저장됨 (다음 앱 시작부터)`);
}

try { main(); }
catch (error) { console.error(`  ! ${label}: ${error.message}`); process.exitCode = 1; }
