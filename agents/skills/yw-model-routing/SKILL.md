---
name: yw-model-routing
description: Orca 봇·에이전트가 `orca orchestration` 워커를 배정하거나 작업 성격에 맞는 `--agent`·`--model`·`--effort`를 고를 때 쓰는 상황별 모델 선택표다. 구현·수정, 읽기 전용 탐색, UI와 브라우저 검증, 설계·보안·통합, 1차 코드 리뷰, 심층·적대적 리뷰, 넓은 범위 스캔과 교차검증, 워크플로·정책 변경 리뷰에 어떤 워커를 띄울지 정할 때 쓴다.
---

# YW Model Routing

`orca orchestration`으로 워커를 배정하기 전에 `orca skills get orchestration`을 읽고, 아래 표대로 `worker-start`에 `--agent`·`--model`·`--effort`를 넘긴다. 원본 표는 `agents/orca.md`의 `역할별 모델과 워크플로우`이며, 충돌하면 그쪽을 우선한다.

## 상황별 선택

역할은 특수 역할(Frontend Builder / Advanced Builder)을 먼저 고르고, 그 밖의 일반 구현은 파일 수보다 문맥 필요도를 우선해 고르고, 구독 모델을 먼저 쓰며 사용량 요금제인 `deepseek/deepseek-flash`는 Codex 소진이 느리지 않을 때의 보조로 둔다.

| 상황 | 역할 | `--agent` | `--model` | `--effort` |
|---|---|---|---|---|
| 작업 분해, 워커 배정, 리뷰·병합 판단 | 코디네이터 | `claude` | `claude-opus-5-5` | `medium` |
| 문맥 파악 부담이 적은 단순 구현·수정, 리뷰 반영, CI 수정 (Codex 소진이 느릴 때) | Builder | `codex` | `gpt-6.3-astra` | `medium` *(단순 작업 `low`)* |
| 문맥 파악 부담이 적은 단순 구현·수정, 리뷰 반영, CI 수정 (그 밖) | Builder | `pi` | `deepseek/deepseek-flash` | `high` *(단순 수정 `low`, `medium` 없음)* |
| 긴 문맥 파악이 중요한 일반 구현·수정, 리뷰 반영, CI 수정 | Builder | `codex` | `gpt-6.3-astra` | `medium` *(복잡 시 `high`)* |
| Codex 소진이 빠를 때의 탐색·긴 문맥 구현, 또는 Astra가 문맥 한도로 실패한 초장문 작업 | Builder / Explorer | `antigravity` | `gemini-4-neon` | `medium` *(복잡 시 `high`)* |
| 시각 완성도가 중요한 UI 구현 + Orca 내장 브라우저(`orca tab`·`snapshot`) 검증 | Frontend Builder | `claude` | `claude-opus-5-5` | `medium` |
| 범위가 모호하거나 설계 판단이 필요한 구현, 돈·권한·보안, 통합 구현 | Advanced Builder | `claude` | `claude-opus-5-5` | `medium` *(복잡 시 `high`)* |
| Advanced Builder 대상 중 테스트로 검증 가능한 로직·백엔드 구현(설계 판단·돈·권한·보안 경계 아님), Claude 한도가 부족하거나 Codex 소진이 느릴 때 | Advanced Builder (Astra) | `codex` | `gpt-6.3-astra` | `medium` |
| 읽기 전용 탐색(로그 분석·코드 지도·복잡 탐색) | Explorer | `codex` | `gpt-6.3-astra` | `medium` |
| 1차 코드·로직·회귀 리뷰 (매 회차 새 읽기 전용 세션) | Logic Reviewer | `codex` | `gpt-6.3-astra` | `medium` *(경미 시 `low`)* |
| 주요 설계 결정, 중대 지적, 과설계·적대적 심층 리뷰, 돈·권한 경계 심층 리뷰(작은 권한·결제 변경 포함) | Architect / Deep Review | `codex` / `claude` | `gpt-6.3-astra` / `claude-opus-5-5` | `high` |
| 넓은 범위 결함 후보 스캔, 타 계열 반례·누락 교차검증 | Scan Reviewer / Cross-check | `antigravity` | `gemini-4-neon` | `high` *(가벼운 확인 `medium`)* |
| 워크플로·정책 변경 리뷰 | Policy Reviewer | `claude` / `codex` | `claude-fable-5-2` / `gpt-6.3-astra` | `high` *(Fable 비용 주의)* |

소진 속도는 주간 사용률이 주간 경과율보다 30%p 이상 낮으면 느림, 20%p 이상 높으면 빠름이며, 판단은 Resource Ops가 매일 Director에게 알리는 신호를 따른다. Astra 구현·탐색(Builder·Advanced Builder·Explorer)는 Logic Reviewer·Architect와 Codex 한도를 나눠 쓰므로, Codex 소진이 빠르거나 남은 한도가 부족하면 리뷰를 우선하고, 탐색과 긴 문맥 구현은 Neon으로, 단순 구현은 DeepSeek으로, Advanced Builder는 Claude 한도가 허용할 때 Opus로 되돌린다.

## 기본 워크플로우

- **일반 작업:** 특수 역할에 해당하지 않으면 `Builder`를 쓰고, 파일 수보다 문맥 필요도를 우선해 긴 문맥 파악이 필요하면 `codex/gpt-6.3-astra`(`medium`, 복잡 시 `high`), 문맥 파악 부담이 적으면 Codex 소진이 느릴 때 `codex/gpt-6.3-astra`(`medium`, 단순 작업 `low`), 아니면 `pi/deepseek-flash`(`high`, 단순 수정 `low`)를 고른다. `Builder` 구현 → `Logic Reviewer(codex/gpt-6.3-astra, medium)` 1차 리뷰 → `Builder` 지적 반영 → PR.
- **읽기 전용 탐색:** `Explorer(codex/gpt-6.3-astra, medium)`가 로그 분석·코드 지도·복잡 탐색을 맡고, 그 결과를 바탕으로 구현은 `Builder` 또는 `Advanced Builder`가 이어 맡는다.
- **UI 포함 작업:** `Frontend Builder(claude/opus-5-5, medium)` 구현과 Orca 내장 브라우저 확인 → `Logic Reviewer(codex/gpt-6.3-astra, medium)` 로직 리뷰 → 수정 → PR
- **큰 변경:** `Advanced Builder(claude/opus-5-5, medium, 복잡 시 high)` 구현 → `Logic Reviewer(codex/gpt-6.3-astra, medium)` 1차 리뷰 → `Architect / Deep Review(codex/gpt-6.3-astra 또는 claude/opus-5-5, high)` 심층 리뷰와 **별도 세션 교차검증(필수)** → 수정 → PR. 교차검증을 `Scan Reviewer / Cross-check(antigravity/gemini-4-neon, high)`로 할지는 쿼터 소진 속도를 보고 선택한다. 워크플로·정책 변경이면 `Policy Reviewer(claude/fable-5-2 또는 codex/gpt-6.3-astra, high)`를 더한다.
- **후속 회차:** UI가 아닌 리뷰 반영·병합·배포 같은 후속 회차는 같은 일을 이어 쓰는 Orca 기본 동작보다 우선해 원래 구현 워커를 이어 쓰지 않고 역할표의 Builder로 새로 띄우며, 시각 확인이 필요한 UI 수정만 Frontend Builder를 이어 쓴다.
- **1차 리뷰:** 매 회차 새 읽기 전용 세션으로 띄우고 사용자 명시 배정이 있으면 그것을 우선한다.
- **코디네이터 봇(선택):** 작업 접수 창구로 상주 봇 1개를 둘 때는 `claude` / `claude-opus-5-5` / `medium`으로 만들고, `SOUL.md`에 직접 구현·리뷰하지 않고 이 역할표대로 `orca orchestration` 워커를 띄우도록 적는다.
- **봇 맥락:** 기본은 무맥락이다. `SOUL.md`에 역할만 적고 프로젝트 정보는 넣지 않으며, 메모리는 쓰지 않는다고 적는다. 맥락이 필요한 기기에서만 그 봇의 `SOUL.md`에 읽을 저장소 지침의 경로를 한 줄 적는다. 내용은 복사하지 않는다.

## 제약과 주의

- `deepseek/deepseek-flash`에는 `medium`이 없고 `off`·`low`·`high`·`max`만 있다. 기본은 `high`, 단순 수정은 `low`를 쓴다.
- `gemini-4-neon`(antigravity)은 구독 쿼터라 추가 API 과금이 없고, 구독 1계정의 쿼터를 스캔/교차검증·초장문 구현·Codex 대체에서 나눠 쓰므로 한도 소진 속도를 보며 비중을 조절한다. 스캔·교차검증 결과는 결함 후보로 다룬다.
- `claude-fable-5-2`는 작업당 비용이 커서 워크플로·정책 변경 리뷰에만 쓴다.
- Codex·Claude 구독 한도를 나눠 쓰므로 표에 적힌 상황 밖에서 `high`나 심층 리뷰를 남발하지 않는다.
