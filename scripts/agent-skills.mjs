// 저장소의 사용자 스킬 원본을 Claude/Codex 검색 경로에 한 번씩 연결한다.
// 저장소에서 없앤 스킬을 설치기가 만들던 정확한 이름·대상 링크만 정리하고, 사용자 스킬·다른 링크는 건드리지 않는다.
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { physical, present, skillDestinations } from './skill-paths.mjs';

const sourceRoot = resolve(fileURLToPath(new URL('../agents/skills/', import.meta.url)));
const samePath = (a, b) => physical(a) === physical(b);
// 이 저장소가 예전에 연결하던 스킬 중 지금 원본 폴더가 없는 이름.
const RETIRED = ['yw-supervisor', 'yw-chief-supervisor', 'yw-paseo-cleanup'];

function main() {
  const args = process.argv.slice(2);
  let targetHome = homedir();
  let check = false;
  let dryRun = process.env.DRY_RUN === '1';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--home' && args[i + 1] && !args[i + 1].startsWith('--')) targetHome = resolve(args[++i]);
    else if (args[i] === '--check') check = true;
    else if (args[i] === '--dry-run') dryRun = true;
    else throw new Error(`알 수 없는 인자: ${args[i]}`);
  }
  const entries = readdirSync(sourceRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  const missing = [];
  // 충돌은 전체 계획을 확인한 뒤 쓰기 전에 거부한다. 개인 스킬은 덮어쓰지 않는다.
  for (const entry of entries) {
    const src = join(sourceRoot, entry.name);
    if (!existsSync(join(src, 'SKILL.md'))) throw new Error(`SKILL.md 없음: ${src}`);
    for (const dst of skillDestinations(entry.name, { home: targetHome, env: process.env })) {
      if (present(dst)) {
        if (lstatSync(dst).isSymbolicLink() && samePath(resolve(dirname(dst), readlinkSync(dst)), src)) continue;
        throw new Error(`스킬 경로 충돌: ${dst}. 기존 스킬은 유지했습니다.`);
      }
      missing.push({ src, dst });
    }
  }
  // 없앤 스킬 이름으로 설치기가 만든 절대 링크만 정리한다. 상대 링크·개인 별칭은 보존한다.
  const stale = [];
  const seenStale = new Set();
  for (const name of RETIRED) {
    if (existsSync(join(sourceRoot, name))) continue;
    const src = join(sourceRoot, name);
    for (const dst of skillDestinations(name, { home: targetHome, env: process.env, legacyCheck: false })) {
      const key = join(physical(dirname(dst)), basename(dst));
      if (seenStale.has(key)) continue;
      seenStale.add(key);
      if (!present(dst) || !lstatSync(dst).isSymbolicLink()) continue;
      if (readlinkSync(dst) === src) stale.push({ dst, src });
    }
  }
  if (!missing.length && !stale.length) { console.log('사용자 스킬 연결이 저장소와 일치합니다.'); return; }
  for (const { dst, src } of stale) {
    if (!present(dst)) continue;
    console.log(`${check ? '정리 필요' : dryRun ? '[dry-run] 정리' : '정리'}: ${dst} → ${src}`);
    if (check || dryRun) continue;
    unlinkSync(dst);
  }
  for (const { src, dst } of missing) {
    console.log(`${check ? '누락' : dryRun ? '[dry-run] 연결' : '연결'}: ${dst} → ${src}`);
    if (check || dryRun) continue;
    mkdirSync(dirname(dst), { recursive: true });
    symlinkSync(src, dst, 'dir');
  }
  if (check) process.exitCode = 1;
}

try { main(); }
catch (error) { console.error(`사용자 스킬: ${error.message}`); process.exitCode = 1; }
