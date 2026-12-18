---
name: yw-model-routing
description: Orca 봇·에이전트가 `orca orchestration` 워커를 배정하거나 작업 성격에 맞는 `--agent`·`--model`·`--effort`를 고를 때 쓰는 상황별 모델 선택표다. 구현·수정, UI와 브라우저 검증, 설계·보안·통합, 1차 코드 리뷰, 심층·적대적 리뷰, 넓은 범위 스캔과 교차검증, 워크플로·정책 변경 리뷰에 어떤 워커를 띄울지 정할 때 쓴다.
---

# YW Model Routing

`orca orchestration`으로 워커를 배정하기 전에 `orca skills get orchestration`을 읽고, 아래 표대로 `worker-start`에 `--agent`·`--model`·`--effort`를 넘긴다. 원본 표는 `agents/orca.md`의 `역할별 모델과 워크플로우`이며, 충돌하면 그쪽을 우선한다.

## 상황별 선택

| 상황 | 역할 | `--agent` | `--model` | `--effort` |
|---|---|---|---|---|
| 작업 분해, 워커 배정, 리뷰·병합 판단 | 코디네이터 | `claude` | `claude-opus-5-5` | `medium` |
| 범위가 분명한 구현·수정, 리뷰 반영, CI 수정 | Builder | `pi` | `deepseek/deepseek-flash` | `high` *(단순 수정 `low`)* |
| 시각 완성도가 중요한 UI 구현 + Orca 내장 브라우저(`orca tab`·`snapshot`) 검증 | Frontend Builder | `claude` | `claude-opus-5-5` | `medium` |
| 범위 모호, 설계 판단, 돈·권한·보안, 통합 구현, 읽기 전용 탐색(로그 분석·코드 지도·복잡 탐색) | Advanced Builder | `claude` | `claude-opus-5-5` | `medium` *(복잡 시 `high`)* |
| 1차 코드·로직·회귀 리뷰 (매 회차 새 읽기 전용 세션) | Logic Reviewer | `codex` | `gpt-6.3-astra` | `medium` *(경미 시 `low`)* |
| 주요 설계 결정, 중대 지적, 과설계·적대적 심층 리뷰, 돈·권한 경계 심층 리뷰(작은 권한·결제 변경 포함) | Architect / Deep Review | `codex` / `claude` | `gpt-6.3-astra` / `claude-opus-5-5` | `high` |
| 넓은 범위 결함 후보 스캔, 타 계열 반례·누락 교차검증 | Scan Reviewer / Cross-check | `antigravity` | `gemini-4-neon` | `high` *(가벼운 확인 `medium`, 쿼터 주의)* |
| 워크플로·정책 변경 리뷰 | Policy Reviewer | `claude` / `codex` | `claude-fable-5-2` / `gpt-6.3-astra` | `high` *(Fable 비용 주의)* |

## 기본 워크플로우

- **일반 작업:** `Builder(pi/deepseek-flash, high)` 구현 → `Logic Reviewer(codex/gpt-6.3-astra, medium)` 1차 리뷰 → `Builder` 지적 반영 → PR
- **UI 포함 작업:** `Frontend Builder(claude/opus-5-5, medium)` 구현과 Orca 내장 브라우저 확인 → `Logic Reviewer(codex/gpt-6.3-astra, medium)` 로직 리뷰 → 수정 → PR
- **큰 변경 리뷰:** `Advanced Builder(claude/opus-5-5, medium, 복잡 시 high)` 구현 → `Logic Reviewer(codex/gpt-6.3-astra, medium)` 1차 리뷰 → `Architect / Deep Review(codex/gpt-6.3-astra 또는 claude/opus-5-5, high)` 심층 리뷰와 **별도 세션 교차검증(필수)** → 수정 → PR. 교차검증을 `Scan Reviewer / Cross-check(antigravity/gemini-4-neon, high)`로 할지는 선택한다. 워크플로·정책 변경이면 `Policy Reviewer(claude/fable-5-2 또는 codex/gpt-6.3-astra, high)`를 더한다.
- 1차 리뷰는 매 회차 새 읽기 전용 세션으로 띄우고 사용자 명시 배정이 있으면 그것을 우선한다.
- 큰 변경은 별도 세션 교차검증을 필수로 거치며, Gemini(`antigravity`/`gemini-4-neon`) 사용은 쿼터와 비용을 보고 선택한다.

## 제약과 주의

- `deepseek/deepseek-flash`에는 `medium`이 없고 `off`·`low`·`high`·`max`만 있다. 기본은 `high`, 단순 수정은 `low`를 쓴다.
- `gemini-4-neon`(antigravity)은 구독 쿼터가 작아 넓은 스캔과 교차검증에만 쓰고 결과는 결함 후보로 다룬다.
- `claude-fable-5-2`는 작업당 비용이 커서 워크플로·정책 변경 리뷰에만 쓴다.
- Codex·Claude 구독 한도를 나눠 쓰므로 표에 적힌 상황 밖에서 `high`나 심층 리뷰를 남발하지 않는다.
