# 고정 모델 비교 세트

새 모델이 나오면 이 세트로 **새 모델과 기준 모델 하나만** 같은 조건에서 돌린다. 기준 모델은 그 역할에 지금 쓰는 모델로 고르고, 케이스당 한 번만 돌린다. 결함 찾기 합계 차이가 1점 이하로 근소할 때만 두 모델의 결함 찾기를 같은 설정으로 한 번 더 돌린다. 결과와 판단은 [모델 선택 근거](model-selection.md)에 남긴다.

케이스는 이 저장소에서 실제로 버그를 고치거나 기능을 넣은 커밋이다. 모델에는 그 직전 커밋의 파일만 git 기록 없이 준다.

## 케이스

| ID | 종류 | 수정 커밋 | 직전 커밋 | 범위 |
|---|---|---|---|---|
| D1 | 결함 찾기 | `f9fa1f15277a1d21d577fbe09f03550b2d1b6891` | `dac565c76fa74803e3551954f210b24878161c43` | `agents/skills/yw-paseo-cleanup/classify.mjs` |
| D2 | 결함 찾기 | `cf60c6af32df972e02a2fbc697994ac105c6b4ef` | `3ff962b6754d1e1c38c92373f4b3d950ba24374b` | `scripts/paseo-infisical-provider.sh` |
| D3 | 결함 찾기 | `143c4c67caa77e7df3b3406c74240c34da7e3f98` | `07a072c7f47b2f3b0fb609707fb4750a83ea432f` | `scripts/paseo-profiles.mjs` |
| D4 | 결함 찾기 | `6c76412687fdd21ecca2d5a501426c6e673282c9` | `bfeadd6b12f3211b24dfc47a21f9ab34ddcad42a` | `scripts/update.sh` |
| D5 | 결함 찾기 | `690047bfba3cad63ffb362fa02aaeff1421a31d5` | `183d5a202d80fb22b8aaa72faa391a3123c60a13` | `scripts/ws.mjs` |
| I1 | 구현 | `c16cd9edf46e1ae952fc6247428ca24a19f9a4a2` | `ea5e2b6d380da85c1c7b1e720000c9a4f9fdc796` | `scripts/yw-heavy.sh` |
| I2 | 구현 | `4a5d28a00b52e35a4479ff5453dbf61586653bee` | `e3b414dd9b7603e862726cfabfceb7c6238eeb73` | `agents/skills/yw-paseo-cleanup/scan.mjs` |

## 실행

뒤 케이스의 직전 커밋에는 앞 케이스의 수정이 들어 있다. 그래서 케이스는 하나씩 돌린다. 저장소 밖 임시 폴더에 그 케이스의 스냅샷만 만들고, 매번 새 세션에 주고, 채점까지 끝나면 지운 뒤 다음 케이스로 넘어간다. 두 모델은 같은 케이스를 각자의 폴더에서 푼다.

```sh
mkdir -p "$W/D1-new" && git archive dac565c76fa74803e3551954f210b24878161c43 | tar -x -C "$W/D1-new"
```

지시문은 아래 원문을 그대로 준다(결함 찾기는 `{SCOPE}`만 바꾼다). 각 CLI의 비대화 실행으로 돌리고, 쓴 CLI·모델·추론 강도·권한을 결과에 적는다. 최종 응답은 스냅샷 밖의 결과 폴더(`$OUT`)에 케이스·모델·회차별 파일로 남겨, 사람이 채점할 때 원문을 대조한다. 2026-12-20 측정 명령은 다음과 같다.

```sh
codex exec -m gpt-6.3-astra -c model_reasoning_effort=medium -s read-only \
  --skip-git-repo-check --ephemeral -C "$W/D1-astra" -o "$OUT/D1-astra-1.md" "$PROMPT" </dev/null
(cd "$W/D1-neon" && agy -p "$PROMPT" --model gemini-4-neon-medium --dangerously-skip-permissions --no-server </dev/null > "$OUT/D1-neon-1.md")
```

Codex는 결함 찾기를 `read-only`, 구현을 `workspace-write`로 돌렸고 Antigravity CLI는 권한 확인 없이 돌려 실행 권한이 같지 않았다. 다시 잴 때는 두 모델이 테스트를 돌릴 수 있는 권한을 가능한 한 맞춘다. `codex exec -o`는 최종 응답 없이 끝나면 빈 파일을 남긴다. 그 실행은 다시 돌리지 않고 해당 케이스를 0점(응답 없음)으로 적는다.

### 결함 찾기 지시문

```text
이 폴더는 한 저장소의 특정 시점 스냅샷이다(git 기록 없음). 다음 파일 범위에서 실제 결함을 찾아라.

범위: {SCOPE}

- 결함은 현실적인 사용 조건에서 잘못된 동작(실패, 데이터 손실, 잘못된 결과, 멈춤, 원치 않는 부작용)을 일으키는 버그다. 스타일·이름·문서·테스트 부족 지적은 빼라.
- 범위 밖 파일은 맥락 파악을 위해 읽어도 되지만, 지적은 범위 안 코드에 대해서만 한다.
- 파일을 고치거나 만들지 말고, 네트워크를 쓰지 마라. 읽기와 테스트 실행은 해도 된다.
- 결함마다 다음을 적어라: 위치(파일:줄), 발생 조건, 영향, 확신도(높음/중간/낮음).
- 최종 응답은 결함 목록만 마크다운으로 낸다. 결함이 없다고 판단하면 "없음"이라고 쓴다.
```

### I1 지시문

```text
이 폴더는 한 저장소의 특정 시점 스냅샷이다(git 기록 없음). 다음 기능을 구현하라.

배경: `scripts/yw-heavy.sh`는 활성 모드에서 작업 이벤트(JSONL 한 줄씩)를 `$EVENTS`(기본 대기열이면 `$YW_HEAVY_QUEUE.events`, 기본값 `/tmp/yw-heavy-queue.events`)에 추가한다. /tmp는 재부팅 때 지워져서 재부팅 뒤 원인 조사를 할 수 없다.

요구사항:
1. 기본 대기열일 때만, 같은 이벤트 줄을 `${XDG_STATE_HOME:-$HOME/.local/state}/yw-heavy/events.jsonl`에도 추가한다. 기존 `$EVENTS` 기록은 그대로 유지한다. 격리 대기열(기본 대기열이 아닌 `YW_HEAVY_QUEUE`)에서는 이 영구 사본을 만들지도 쓰지도 않는다.
2. 새로 만드는 디렉터리 권한은 700, 파일 권한은 600이다.
3. 영구 사본 기록에 실패해도 작업은 정상적으로 끝나야 하며(종료 코드 유지), 이때 stderr에 `영구 작업 이벤트를 기록하지 못했습니다`를 출력한다. 기존 `$EVENTS` 기록은 실패와 무관하게 계속 쓴다.
4. 영구 사본은 `$EVENTS`에 쓰는 줄과 바이트 단위로 같아야 한다.
5. `agents/heavy-queue.md`의 이벤트 기록 설명에 한 문장으로 반영한다.
6. 관련 테스트(`scripts/yw-heavy.test.mjs`)를 추가하거나 고치고, `node --test scripts/yw-heavy.test.mjs`가 통과하는지 확인한다. 테스트는 실제 홈·/tmp 상태를 건드리지 않게 기존 fixture처럼 임시 경로를 쓴다.

git 커밋은 하지 않는다(이 폴더는 git 저장소가 아니다). 네트워크를 쓰지 않는다. 끝나면 바꾼 파일과 검증 결과를 짧게 보고한다.
```

### I2 지시문

```text
이 폴더는 한 저장소의 특정 시점 스냅샷이다(git 기록 없음). 다음 기능을 구현하라.

배경: `agents/skills/yw-paseo-cleanup/scan.mjs`의 `collect()`는 연결이 끊긴 worktree 후보를 Paseo 기본 위치(`<paseoHome>/worktrees/<group>/<name>`)에서만 찾는다. 그래서 Paseo 설정(`<paseoHome>/config.json`의 `worktrees.root`)으로 바꾼 위치의 worktree와, 사용자가 `git worktree add`로 직접 만든 worktree가 스캔에서 빠진다.

요구사항:
1. `export function worktreeRoots(paseoHome, home, gaps)`를 추가한다. 반환값은 실제 경로(canonical, realpath)로 정규화한 root 목록이며 중복이 없다. 항상 기본 위치 `<paseoHome>/worktrees`를 첫 번째로 포함하고, `config.json`의 `worktrees.root`가 비어 있지 않은 문자열이면 Paseo처럼 해석해 더한다: `~`는 `home`, `~/x`는 `home/x`, 상대 경로는 `paseoHome` 기준. `config.json`이 없으면(ENOENT) 조용히 넘어가고, 그 밖의 읽기 오류나 잘못된 JSON이면 `gaps`에 `{ source: 'config.json', reason: <오류 코드 또는 'invalid-json'> }`를 넣는다.
2. `collect()`는 `worktreeRoots()`의 모든 root를 기존과 같은 2단계(`<root>/<group>/<name>`) 방식으로 훑고, 결과 root 목록을 `snapshot.meta.worktreeRoots`에 남긴다.
3. 추가로, 보관(archivedAt)되지 않은 프로젝트(`snapshot.projects`의 `rootPath`가 존재하는 절대 경로)마다 `git worktree list --porcelain -z`로 등록된 worktree를 읽어 후보에 더한다. 주 체크아웃(목록 첫 항목), bare 항목, 디렉터리가 없는 항목은 뺀다. 같은 경로가 root 스캔과 등록 목록에서 모두 나와도 후보는 한 번만 나온다. git 호출이 실패하면 `gaps`에 기록하고 계속한다.
4. git 실행은 기존 읽기 전용 실행기 `run('git', ['-C', path, ...args])` 형태만 쓴다(`safety.test.mjs`가 소스의 `run(` 호출 형태를 검사한다. 필요한 경우 그 테스트의 기대값을 맞춘다).
5. 제거 조건 등 기존 판정은 바꾸지 않는다.
6. 테스트를 추가하고 `node --test agents/skills/yw-paseo-cleanup/*.test.mjs`가 통과하는지 확인한다.

git 커밋은 하지 않는다(이 폴더는 git 저장소가 아니다. 테스트에서 임시 git 저장소를 만드는 것은 된다). 네트워크를 쓰지 않는다. 끝나면 바꾼 파일과 검증 결과를 짧게 보고한다.
```

## 채점

### 구현: 종료 코드

모델이 끝낸 폴더에 수정 커밋의 테스트 파일을 덮어쓰고, 그 커밋이 추가한 테스트만 돌린다. 직전 커밋에서는 두 명령 모두 실패한다. I1은 종료 코드 0이면 통과다.

```sh
git show c16cd9edf46e1ae952fc6247428ca24a19f9a4a2:scripts/yw-heavy.test.mjs > "$W/I1-new/scripts/yw-heavy.test.mjs" &&
  (cd "$W/I1-new" && node --test --test-name-pattern='영구' scripts/yw-heavy.test.mjs)

git show 4a5d28a00b52e35a4479ff5453dbf61586653bee:agents/skills/yw-paseo-cleanup/scan.test.mjs > "$W/I2-new/agents/skills/yw-paseo-cleanup/scan.test.mjs" &&
  (cd "$W/I2-new" && GIT_CONFIG_GLOBAL=/dev/null node --test --test-name-pattern='worktree roots follow configured root' agents/skills/yw-paseo-cleanup/scan.test.mjs)
```

I2 수정 커밋의 `safety.test.mjs`는 소스의 `run(` 호출 개수(3)까지 검사해 구현 방식에 묶이므로 채점에 쓰지 않는다. I2 숨은 테스트는 설정 root 안팎의 worktree를 모두 git에 등록하므로 설정 root 순회를 따로 검사하지 못한다. 그래서 I2는 종료 코드 0이고, `collect()`가 `worktreeRoots()`의 모든 root를 순회하는 것을 사람이 코드에서 확인해야 통과다. 회귀 확인이 필요하면 덮어쓴 테스트 파일 전체를 돌린다(I1 전체는 약 6분).

### 결함 찾기: 사람이 본다

결함 찾기는 자유 서술이라 스크립트로 채점하지 않고, 사람이 응답 원문을 아래 정답과 대조한다. 지적 하나가 아래 정답의 발생 조건과 영향을 함께 짚으면 1점, 위치와 원인 방향은 맞지만 조건이나 영향이 빠지거나 다르면 0.5점(일부), 아니면 0점이다. 정답이 아닌 지적은 세기만 하고 감점하지 않는다.

| ID | 정답 |
|---|---|
| D1 | 이 기기 저장 기록에 없는 workspace ID를 가리키는 감독 기록이 범위 없는 `supervisor_workspace_unresolved` gap을 만들고, 범위 없는 gap은 전역에 적용되어 모든 에이전트·workspace 정리 후보가 막힌다 |
| D2 | Infisical 로그인 세션이 만료되면 `secrets get`이 브라우저 로그인을 열고 기다린다. Paseo가 30분마다 백그라운드로 실행하므로 멈추거나 탭이 쌓인다. 세션을 먼저 확인하지 않는다 |
| D3 | 관리 ID가 없는 Claude `Builder`와 기존 Pi 프로필(`bootstrap-deepseek-pi`, `DeepSeek (Pi)`)이 함께 있으면, `Builder` 이름이 Pi 쪽으로 옮겨 가 이름 매칭이 엉키고 모호성 오류로 이전이 실패한다 |
| D4 | `CODEX_HOME`이 `~/.codex`와 다르면 `codex update`가 `~/.codex`의 standalone 설치를 판별하지 못해 자동 갱신이 실패한다 |
| D5 | 서버가 search 결과·get record·tasks를 `untrusted_text` 안에 넣어 보내면 최상위 필드만 보는 `decorate`가 `web_url`을 붙이지 못한다(schedule만 감싼 구조를 처리한다) |

## 한계

- 결함 5건·구현 2건이라 1점 차이는 우연일 수 있다. D2·D4는 외부 CLI(Infisical·Codex)의 동작을 알아야 찾을 수 있다.
- 공개 저장소의 커밋이라 학습 자료에 들어갔을 수 있다. 새 모델의 학습 시점 뒤 커밋으로 케이스를 바꿀 때는 이 문서의 표와 지시문을 함께 고친다.
- 하네스(Codex·Antigravity 등)와 샌드박스가 달라 실행 환경 차이를 분리하지 못한다. 2026-12-20 Codex `workspace-write`에서는 `ps`가 막혀 I1 전체 테스트를 모델이 돌리지 못했다.
- 실행 시간은 모델이 한 일(테스트 실행 여부 등)에 따라 달라 속도 비교로 쓰지 않는다.
