---
name: yw-model-routing
description: Orca 봇·에이전트가 `orca orchestration` 워커를 배정하거나 작업 성격에 맞는 `--agent`·`--model`·`--effort`를 고를 때 쓰는 상황별 모델 선택표다. 구현·수정, 읽기 전용 탐색, UI와 브라우저 검증, 설계·보안, 1차 코드 리뷰, 심층·적대적 리뷰, 넓은 범위 스캔과 교차검증, 워크플로·정책 변경 리뷰에 어떤 워커를 띄울지 정할 때 쓴다.
---

# YW Model Routing

봇 홈에서 워커를 띄우면 백그라운드 워커도 봇 채팅 목록에 나타난다. 봇에서 배정할 때는 홈을 가리키는 `current`나 같은 폴더를 피하고, `worker-start --worktree`로 작업 대상 저장소의 적합한 워크트리를 지정한다.

`orca orchestration`으로 워커를 배정하기 전에 `orca skills get orchestration`을 읽고, 아래 표대로 `worker-start`에 `--agent`·`--model`·`--effort`를 넘긴다.

새 항목은 `orca bot item add` 응답을 기다린 뒤 반환된 번호만 쓴다. 기존 항목을 포함해 `worker-start --item <번호>`로 배정하기 전에 `orca bot item show <번호>`로 소유 채팅과 제목이 배정 대상과 모두 일치하는지 확인한다. 번호를 추측하거나 일치 여부를 확인하지 못한 항목에 배정하지 않는다.

## 상황별 선택

역할마다 기본 모델은 하나로 정하고, 표에 ‘또는’으로 적은 모델은 한도 오류가 없어도 괄호 안의 일에 골라 쓴다. 리뷰는 구현과 별도 세션에서 진행하며, 대체 열은 실제로 한도·용량 오류가 났거나 기본 모델이 아래 계열 규칙으로 제외될 때만 쓴다. 선택지와 대체도 같은 행의 `--effort`를 쓴다. Frontend Builder·Advanced Builder에 해당하지 않는 구현은 Builder가 맡는다.

**리뷰 계열:** `antigravity`가 구현한 것은 1차·심층 리뷰, 스캔, 교차검증 등 모든 리뷰에서 구현과 같은 계열을 제외한다(`antigravity`의 Claude도 Claude 계열로 본다). 다른 구현도 ‘또는’ 리뷰 모델은 구현과 다른 계열일 때만 고른다.

**저장소와 역할부터 확인한다.** `antigravity`는 모델과 무관하게 비밀값·인증·고객 자료가 있는 저장소의 모든 배정에서 금지한다. 그 밖에서는 읽기 전용 조사·설계 판단·리뷰와, 전용 작업 폴더(worktree)에서 하는 작거나 중간 크기의 화면·로직 고침, 시험 보강, 문서에만 쓴다. 돈·권한·로그인·매장 격리의 구현과 배포·운영 작업은 맡기지 않는다. 권한 확인을 생략하며 macOS에서 읽기 격리 self-test를 통과하지 못해(bootstrap 저장소의 `agents/security-audit.md` 참고) 범위를 이렇게 좁힌다. ‘또는’으로 고른 모델이 한도·용량 오류로 막히면 아직 시도하지 않은 기본 모델, 대체 열 순서로 쓴다. 이미 실패했거나 금지·제외된 후보는 건너뛰고, 남은 후보가 없으면 기다린다.

| 역할 | 하는 일 | `--agent` / `--model` | `--effort` | 한도·용량 오류 시 대체 |
|---|---|---|---|---|
| 코디네이터 | 작업 분해, 워커 배정, 병합 판단 | `claude` / `claude-opus-5-6` | `medium` | 기다림 |
| Explorer | 읽기 전용 조사·탐색, 로그 분석, 코드 지도 | `antigravity` / `claude-opus-5-5` (금지 저장소는 처음부터 `codex` / `gpt-6.3-astra`) | `medium` | `codex` / `gpt-6.3-astra` → `antigravity` / `gemini-4-neon` (금지 저장소는 기다림) |
| 단순 Builder | 단순 구현·수정 | `codex` / `gpt-6.3-astra` | `low` | `pi` / `gpt-6.3-astra` → `pi` / DeepSeek Flash |
| 일반 Builder | 일반 구현(로직·백엔드 포함), 리뷰 반영, CI, 병합·배포 후속, 에셋 생성(이미지·3D 모델·도트 픽셀 등) | `codex` / `gpt-6.3-astra` 또는 `antigravity` / `gemini-4-neon` (작거나 중간 크기의 로직 고침·시험 보강·문서) | `medium` *(복잡 `high`)* | 기다림 |
| Frontend Builder | UI 구현과 Orca 내장 브라우저(`orca tab`·`snapshot`) 검증 | `claude` / `claude-opus-5-6` 또는 `antigravity` / `claude-opus-5-5` (작거나 중간 크기의 화면 고침) | `medium` | `codex` / `gpt-6.3-astra` |
| Advanced Builder | 고난도 구현, 설계 판단이 필요한 구현, 돈·권한·보안 | `claude` / `claude-opus-5-6` | `medium` *(복잡 `high`)* | 기다림 |
| Logic Reviewer | 1차 코드·로직·회귀 리뷰(읽기 전용) | `codex` / `gpt-6.3-astra` 또는 `antigravity` / `claude-opus-5-5`, `antigravity` / `gemini-4-neon` (비민감 리뷰) | `medium` | `antigravity` / `claude-opus-5-5` → `antigravity` / `gemini-4-neon` (`claude`의 Opus 구현은 순서를 바꿈) |
| Architect / Deep Review | 주요 설계 결정, 중대 지적, 과설계·적대적 심층 리뷰, 규모와 무관한 돈·권한·보안 리뷰 | `claude` / `claude-opus-5-6` | `high` | 금지 저장소가 아닌 곳의 비민감 설계 판단·심층 리뷰는 `antigravity` / `claude-opus-5-5`, 돈·권한·보안, 금지 저장소, `antigravity`의 Claude 구현은 `codex` / `gpt-6.3-astra` |
| Scan Reviewer / Cross-check | 타 계열 결함 후보 스캔과 반례·누락 교차검증 | `antigravity` / `gemini-4-neon` 또는 `antigravity` / `claude-opus-5-5` (반례 확인, Neon 구현의 스캔) | `high` | 선택적 스캔만 생략 가능. 큰 변경의 교차검증은 허용된 모델의 별도 세션에서 필수 |
| Policy Reviewer | 워크플로·정책 변경 리뷰 | `codex` / `gpt-6.3-astra` | `high` | 기다림 |

## 기본 워크플로우

- **일반 작업:** `Builder` 구현 → `Logic Reviewer` 1차 리뷰 → `Builder` 지적 반영 → PR.
- **Antigravity 구현:** `antigravity` 구현 → 다른 계열의 별도 세션 리뷰 → 수정 → `antigravity`가 아닌 워커가 변경 파일이 맡긴 범위 안인지 먼저 확인하고 push·PR. 구현 지시문에 맡긴 파일 범위와 push·PR 금지를 적는다.
- **읽기 전용 탐색:** 긴 로그 분석과 넓은 탐색은 `Explorer`에 맡겨 코디네이터는 결론만 받는다. 구현은 역할표에 맞는 Builder가 이어 맡는다.
- **UI 포함 작업:** `Frontend Builder` 구현과 Orca 내장 브라우저 확인 → `Logic Reviewer` 로직 리뷰 → 수정 → PR. 완료 근거에는 실제 브라우저에서 확인한 렌더링·반응형·키보드 조작·주요 흐름을 넣는다. 사용자 화면 확인은 01 Sites에 `sites candidate add`로 올리고, 고객 자료는 사용자가 허용한 범위만 올린다. Sites에 연결되지 않은 기기는 연결된 기기의 워커에 맡기고, Sites를 쓸 수 없으면 사용자에게 알리고 영향받는 작업만 보류한다.
- **큰 변경:** `Advanced Builder` 구현 → `Logic Reviewer` 1차 리뷰 → `Architect / Deep Review` 심층 리뷰와 별도 세션 교차검증(`Scan Reviewer / Cross-check`) → 수정 → PR. 저장소 제한이나 한도·용량 오류로 Neon을 쓸 수 없어도 교차검증은 별도 세션에서 진행한다. 허용된 모델 중 구현과 다른 계열을 우선한다. 워크플로·정책 변경이면 `Policy Reviewer`를 더한다.
- **보안 감사:** bootstrap 저장소의 `agents/security-audit.md`를 따른다.
- **세션 고정** — 프롬프트 캐시를 보호하기 위해 세션 도중 모델이나 `effort`를 바꾸지 않는다. 변경이 필요하면 요약을 넘겨 새 워커를 띄운다.
- **후속 회차** — 같은 PR·역할에서 앞 회차 종료 후 1시간 미만이면 기존 워커를 이어 쓴다. 주제가 바뀌거나 PR이 끝나거나 컨텍스트 압축이 반복되면 1시간 안이라도 결정과 남은 일만 Item이나 PR에 적고 다음 작업은 새 세션으로 분리한다. 다른 PR·이슈·역할이거나 1시간 이상 지났을 때도 새 워커를 띄운다.
- **1차 리뷰:** 새 PR은 새 읽기 전용 세션에서 리뷰한다. 수정 커밋 확인은 후속 회차 기준에 따라 같은 리뷰어에게 이어 맡겨도 된다. 사용자가 지정한 배정을 우선한다.
- **코디네이터 봇(선택):** 작업 접수 창구로 상주 봇 1개를 둘 때는 `claude` / `claude-opus-5-6` / `medium`으로 만들고, `SOUL.md`에 직접 구현·리뷰하지 않고 이 역할표대로 `orca orchestration` 워커를 띄우도록 적는다.
- **봇 맥락:** 기본은 무맥락이다. `SOUL.md`에 역할만 적고 프로젝트 정보는 넣지 않으며, 메모리는 쓰지 않는다고 적는다. 맥락이 필요한 기기에서만 그 봇의 `SOUL.md`에 읽을 저장소 지침의 경로를 한 줄 적는다. 내용은 복사하지 않는다.

## 제약과 주의

- 단순 Builder의 Pi 모델은 실행 기기에서 `orca agent models --agent pi --json`으로 확인한다. Astra는 `isDefault`가 참이고 `/gpt-6.3-astra`로 끝나는 전체 ID를 `--model`에 넘긴다. DeepSeek Flash는 `deepseek/deepseek-flash`, OpenRouter만 쓰는 기기에서는 `openrouter/deepseek/deepseek-v4.1-flash`를 쓴다.
- Antigravity 구독은 2계정이다. 스캔·교차검증 결과는 결함 후보로 다룬다.
- 리뷰·스캔은 읽기 전용이다. `antigravity` 등 권한 확인 없이 도는 모든 읽기 전용 워커의 지시문에 파일·git 상태 변경 금지를 명시하고 종료 후 `git status`로 확인한다.
- Fable은 수동으로만 선택한다. `fableWeekly`가 공용 `weekly`와 한도를 공유하는지 확인할 때까지 기본 배정과 자동 대체에서 제외한다.
- 표에 적힌 상황 밖에서 `high`나 심층 리뷰를 쓰지 않는다.
