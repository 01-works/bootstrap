# 모델 선택 근거

[Paseo 프로필](paseo.md#프로필)과 Orca 워커의 역할별 모델을 고른 근거다. 2026-11-23에 자체 비교와 외부 조사로 정리했다. Paseo 프로필 설정의 원장은 `paseo-profiles.json`이고, Orca 워커 라우팅은 `agents/orca.md`의 `역할별 모델과 워크플로우`를 따른다. 이 문서는 근거와 다시 볼 조건만 적는다.

## 자체 비교 (2026-11-23)

실제로 버그를 고친 커밋의 직전 코드를 git 기록 없이 주고, 정해진 파일 범위에서 결함을 찾게 했다. 정답은 그 커밋이 고친 버그다. 뒤 시점 코드에는 앞 케이스의 수정이 들어 있으므로, 모델마다 전용 폴더에 케이스를 시간순으로 하나씩만 풀었다. 모델마다 한 번씩 돌렸고 채점은 Opus가 했다.

| 모델 | bootstrap (셸, 정답 13) | 비공개 제품 저장소 (TypeScript, 정답 10) | 합계 |
|---|---|---|---|
| Gemini 4 Neon | 6 | 4 | 10/23 |
| GPT-6.2 Sol | 5 | 4 | 9/23 |
| Claude Opus 5.5 | 5 | 2 | 7/23 |
| DeepSeek V4.1 Flash | 2 | 2 | 4/23 |
| Gemini 4 Argon | 5 | 주간 한도 소진으로 못 돌림 | 5/13 |
| Kimi K3.1 Pro | 2 | 제외 | 2/13 |

- Neon과 Sol이 가장 많이 찾았다. Sol은 지적 수가 가장 많고(bootstrap 61개) 거의 모두 확신도 높음으로 매긴다.
- Opus는 지적이 적고 후보를 스스로 결함이 아니라고 걸러 내는 편이었다. 확정 정밀도는 재지 않았다.
- DeepSeek은 가장 싸지만(비공개 제품 저장소 5케이스 약 $0.22) 적게 찾았고, bootstrap에서 코드의 `-t 60`을 `-t 0`으로 잘못 읽고 실측했다고 보고했다.
- Argon은 이 계정에서 bootstrap 7케이스 만에 주간 한도가 찼다.
- 로케일 의존 해시 정렬, 깊이가 다른 관계 비교, 소유 정보 변경 금지처럼 도메인 지식이 필요한 버그는 어느 모델도 찾지 못했다. 스캔은 테스트와 리뷰를 대신하지 않는다.
- 한계: 버그 23개, 모델당 한 번 실행이라 한두 개 차이(예: Neon 10, Sol 9)는 우연일 수 있다. 채점자 Opus도 참가 모델이다. DeepSeek·Kimi는 OpenCode, Gemini는 Antigravity에서 돌아 실행 환경 차이를 분리하지 못했다. 외부 코드 리뷰 벤치마크(Kodus·Macroscope)는 DeepSeek·Kimi의 재현율을 높게 봤지만 이 비교에서는 반대였다.

## 구현 비교 (2026-12-15)

복원 로직 수정은 DeepSeek·Opus·Sol 세 구현을 diff와 테스트로 비교했다. 모두 요구사항을 충족했고 DeepSeek은 삭제된 파일을 복원 실패로 분류했다. OpenCode 제거(13개 파일)는 DeepSeek과 Opus 구현을 같은 지시문으로 별도 Policy Reviewer(Astra) 세션에서 검토했다. 두 안 모두 blocking 0·should 1·nit 2였다. PR #300의 리뷰 지적 두 건은 DeepSeek만 반영했고 요청 세션이 diff를 확인했으며 CI test가 통과했다. 별도 리뷰 과제에서 같은 PR diff의 정답 7건 중 DeepSeek은 2건, Opus는 2건과 일부, Sol은 3건, Neon은 3건과 일부를 찾았다. 이 비교만으로 일반화하지 않는다.

## 고정 세트 비교 (2026-12-20)

위 두 비교는 케이스 목록과 정답이 남지 않아 같은 조건으로 다시 돌릴 수 없었다. 그래서 다시 돌릴 수 있는 [고정 모델 비교 세트](model-eval.md)(결함 찾기 6건, 구현 2건)를 만들고 GPT-6.3 Astra와 Gemini 4 Neon을 케이스당 한 번 돌렸다. 케이스가 달라 위 표의 점수와는 직접 비교하지 않는다.

| 모델 | 결함 찾기 (정답 6) | 지적 수 | 구현 (숨은 테스트) | 실행 시간 |
|---|---|---|---|---|
| GPT-6.3 Astra (medium) | 1 (D4) | 22 | 2/2 | 결함 33~67초, 구현 67~79초 |
| GPT-6.3 Astra (high) | 1.5 (D4, D2 일부) | 31 (D3는 응답 없음) | 재지 않음 | 결함 84~147초 |
| Gemini 4 Neon (medium) | 0 | 9 | 2/2 | 결함 153~448초, 구현 202~549초 |

- 두 모델 모두 정답을 거의 찾지 못했다. 정답 6건 중 셋(D2·D3·D5)은 외부 CLI 동작이나 hook 구성을 알아야 찾을 수 있다. Astra는 지적이 많고 모두 확신도 높음으로 매겼다. Neon은 지적이 적고 D2·D4에서 "없음"을 냈다.
- 정답 밖 지적 중 두 모델이 따로 같은 것을 낸 경우가 있다(D1 터미널 집계 기준, D5 보류 해제 뒤 재시도 시각 초기화와 미리보기 로그 삭제, D6 `ws task --body -`의 인자 검사 전 표준 입력 읽기). 실제 결함인지는 확인하지 않았다.
- 구현은 두 모델 모두 숨은 동작 테스트를 통과했다. Astra는 지시 범위만 작게 고쳤고(I1 +43/−4줄, 정답 커밋 +46/−4) 빨랐다. Codex 샌드박스에서 `ps`가 막혀 I1 전체 테스트는 직접 돌리지 못했다. Neon은 테스트를 더 많이 쓰고 전체 테스트까지 돌렸지만 3~7배 느렸다.
- 한계: 표본이 작아 1점 차이는 우연일 수 있다. 공개 저장소의 커밋이라 학습 자료에 들어갔을 수 있다. 채점은 측정을 맡은 Claude Opus 5.5가 했다.

## Builder 사용량 이동 (2026-12-15)

한 기기의 Paseo 기록에서 상위 세션이 띄운 세션을 모델별로 셌다(세션 수이며 토큰 사용량이 아니다).

| 날짜 | Opus | Sol | Astra | DeepSeek |
|---|---|---|---|---|
| 12-13 | 45 | 128 | 73 | 0 |
| 12-14 (Builder를 Opus로) | 234 | 65 | 229 | 4 |
| 12-15 (15시 KST까지) | 90 | 5 | 92 | 18 |

- Builder를 Opus로 옮긴 날 Opus 위임 세션이 약 190개 늘어 Claude 사용량이 다시 높아졌다. Codex 한도는 Astra(Reviewer·Architect)가 하루 200개 넘게 쓰고 있어 Sol로 되돌리면 12-14 이전 상태가 된다. 두 구독 사이를 오가는 대신 범위가 분명한 구현을 사용량 기반 과금인 DeepSeek으로 옮기고 기본 역할 이름인 Builder를 붙였다(사용자 결정).
- 한계: 다른 기기의 기록과 실제 토큰 사용량, 한도 초기화 시각은 보지 않았다.

## Neon 확대 (2026-12-18)

소유자 결정으로 Gemini 4 Neon(`antigravity`/`gemini-4-neon`)의 사용 범위를 넓혔다. 같은 Gemini 구독 쿼터를 나눠 쓰므로 추가 API 과금은 없다. Orca 워커 라우팅에 적용하며, 기존 기기의 Paseo 프로필 원장(`paseo-profiles.json`)은 그대로 둔다.

- **Builder 병행:** 특수 역할(Frontend Builder / Advanced Builder)에 해당하지 않는 일반 구현은 파일 수보다 문맥 필요도를 우선한다. 문맥 파악 부담이 적은 단순 수정·짧은 작업은 `pi`/`deepseek/deepseek-flash`(`high`, 단순 수정 `low`)를 유지하고, 긴 문맥 파악이 중요한 일반 구현·수정(단일 파일 포함)과 리뷰 반영·CI 수정은 `antigravity`/`gemini-4-neon`(`medium`, 복잡 시 `high`)으로 분산한다.
- **읽기 전용 탐색:** 로그 분석·코드 지도·복잡 탐색을 Advanced Builder(Claude Opus 5.5)에서 `antigravity`/`gemini-4-neon`(`medium`) Explorer로 분리해 Claude 구독 한도를 아낀다. 1M 컨텍스트와 [자체 비교](#자체-비교-2026-11-23) 1위(10/23)를 활용한다. 설계 판단이 필요한 모호한 구현, 돈·권한·보안, 통합 구현은 계속 Advanced Builder가 맡는다.
- **유지:** Frontend Builder(Claude Opus 5.5, medium), Scan Reviewer / Cross-check(Gemini 4 Neon, high, 가벼운 확인 medium), Logic Reviewer, Architect / Deep Review, Policy Reviewer, 코디네이터는 그대로 둔다.
- **쿼터 모니터링:** Gemini 쿼터를 Builder 병행·읽기 전용 탐색·스캔/교차검증에서 나눠 쓰므로 한도 소진 속도를 보며 비중을 조절한다. 스캔·교차검증 결과는 결함 후보로 다룬다.

## 역할별 근거

| 프로필 / 역할 | 모델 | 근거 | 약점과 대응 |
|---|---|---|---|
| Advanced Builder | Claude Opus 5.5 | 사용자 결정(2026-12-14), 범위는 [사용량 이동](#builder-사용량-이동-2026-12-15)에 따라 판단이 필요한 구현으로 줄였고(2026-12-15), 2026-12-18에는 읽기 전용 탐색을 [Neon Explorer](#neon-확대-2026-12-18)로 분리했다. Claude 구독 한도는 남고 GPT 한도가 부족해, 위임이 가장 많은 역할(2026-11-22~25 원격 3대 위임 세션 95개 중 60개, 세션 수 기준)을 GPT 사용량 밖으로 옮겼다. 2026-11-26~12-14에는 같은 이유를 반대로 적용해 GPT-6.2 Sol이었다 | 12월 14일 배정 결정 당시 구현 능력은 자체 비교로 재지 않았다. Claude 구독 한도를 나눠 쓴다 |
| Builder | DeepSeek V4.1 Flash 1214 (Pi) / Gemini 4 Neon | 사용자 결정(2026-12-15, 2026-12-18). 요구사항·범위·검증 기준이 분명한 구현·수정과 리뷰 지적 반영 회차의 배정이다. 특수 역할에 해당하지 않는 일반 구현은 파일 수보다 문맥 필요도를 우선해, 문맥 파악 부담이 적은 단순 수정·짧은 작업은 DeepSeek 공식 API Pi(`deepseek/deepseek-flash`)를 쓰고, 긴 문맥 파악이 중요한 작업(단일 파일 포함)은 Gemini 4 Neon(`antigravity`, `medium`, 복잡 시 `high`)으로 분산한다. Paseo 프로필은 OpenRouter 경유 Pi 모델 ID다. [구현 비교](#구현-비교-2026-12-15), [사용량 이동](#builder-사용량-이동-2026-12-15), [Neon 확대](#neon-확대-2026-12-18) | DeepSeek은 실제 구현 표본이 적고 2026-11-23 비교에서 코드를 잘못 읽은 적이 있다. Neon은 Gemini 쿼터를 Explorer·스캔/교차검증과 나눠 쓴다 |
| Frontend Builder | Claude Opus 5.5 | WebDev Arena 디자인 부문 1위(2026-11-11 기준) | Arena는 사용자 투표라 실제 화면은 브라우저로 검증한다 |
| Explorer | Gemini 4 Neon | 2026-12-18 소유자 결정으로 Advanced Builder에 묶여 있던 읽기 전용 탐색(로그 분석·코드 지도·복잡 탐색)을 분리했다. 1M 컨텍스트와 [자체 비교](#자체-비교-2026-11-23) 10/23으로 가장 많이 찾은 강점을 활용해 Claude 구독 한도를 아낀다. 구독 쿼터라 추가 API 과금이 없다 | 자체 비교는 결함 스캔 위주라 탐색 품질은 따로 재지 않았다. Builder 병행·스캔/교차검증과 쿼터를 나눠 쓴다 |
| Reviewer | GPT-6.3 Astra | 코드 리뷰에서 결함을 찾는 데 쓴다. GPT 한도를 아끼려고 큰 변경도 medium을 쓴다(2026-12-14) | 리뷰 품질·작업당 비용은 다른 모델과 직접 비교하지 않았다 |
| Architect | GPT-6.3 Astra | 주요 설계 결정에 쓴다(2026-12-13) | 설계 품질은 자체 비교로 재지 않았다. Codex 쿼터를 나눠 쓴다 |
| Deep Reviewer | Claude Opus 5.5 | 에이전트 코딩 최상위권이고, 자체 비교에서 지적이 적고 근거를 따져 후보를 걸러 냈다 | 확정 정밀도는 재지 않았다 |
| Policy Reviewer (Fable / Astra) | Claude Fable 5.2 / GPT-6.3 Astra | Fable은 에이전트 코딩, Astra는 과학·전문 업무에서 앞선다 | 작업당 비용이 Fable이 약 6배다 |
| Scan Reviewer | Gemini 4 Neon | 자체 비교 10/23으로 가장 많이 찾음. 구독 쿼터라 추가 비용이 없다 | Builder 병행·Explorer·Gemini Cross-check와 같은 쿼터를 나눠 쓴다. 결과는 후보로만 쓴다 |
| Gemini Cross-check | Gemini 4 Neon | Claude·GPT와 다른 계열로 반례와 빠진 맥락을 찾는다 | Builder 병행·Explorer·Scan Reviewer와 같은 쿼터를 나눠 쓴다. 심각도를 높게 잡고 기존 결정을 새 발견처럼 내는 경향이 있다 |

## 쓰지 않는 모델·용도

- **DeepSeek V4.1 Flash의 결함 찾기**(이전 Scan Reviewer): 가장 적게 찾고 코드를 잘못 읽었다.
- **DeepSeek V4.1 Flash의 읽기 전용 잡무**(이전 Helper): 로그 분석·중복 정리·코드 지도 시험에서는 Sol과 비슷했지만(로그 5/5 대 5/5, 묶기 20묶음 중 18 대 19), 사용자 결정으로 프로필을 없앴다(2026-12-13). 이런 탐색은 2026-12-18부터 Explorer(Gemini 4 Neon, medium)가 맡는다.
- **Kimi K3.1 Pro**(이전 Bug Hunter): bootstrap 2/13으로 가장 적게 찾아 역할을 없앴다. 넓게 찾는 역할은 Neon이 맡는다.
- **Gemini 4 Argon**(2026-11-21~23 Scan Reviewer): 찾은 수는 상위권이지만 이 계정에서 7케이스 만에 주간 한도가 차, 여러 세션을 동시에 돌리는 스캔에는 맞지 않는다고 봤다.

## 다시 볼 조건

- 모델 품질이나 한도 때문에 선택을 다시 보거나 새 모델이 나오면 [고정 모델 비교 세트](model-eval.md)로 새 모델과 기준 모델 하나만 돌린다. 점수가 근소할 때만 반복한다.
- Gemini 쿼터는 Builder 병행·Explorer·Scan Reviewer·Gemini Cross-check가 나눠 쓴다. 한도 소진으로 작업이 자주 막히면 Neon 비중(Builder 병행·읽기 전용 탐색·스캔)을 조절하거나 스캔 모델을 다시 비교한다.
- Builder 병행이나 읽기 전용 탐색에서 품질 문제가 반복되면 [고정 모델 비교 세트](model-eval.md)로 Neon을 다시 측정한다.

## 출처

- 코드 리뷰: [Kodus](https://kodus.io/en/best-llms-for-code-review/), [Macroscope](https://macroscope.com/content/ai-code-review-benchmark-best-models)
- 모델별: [Claude Opus 5.5](https://www.digitalapplied.com/blog/claude-opus-5-5-launch-pricing-benchmarks-2026), [GPT-6.2 Sol·Astra](https://www.datacamp.com/blog/gpt-6-2-astra-and-sol), [Astra vs Fable 5.2](https://www.datacamp.com/blog/gpt-6-2-astra-vs-claude-fable-5-2), [Astra vs Fable 5.2 비용](https://kingy.ai/blog/gpt-6-2-astra-vs-claude-fable-5-2/), [Gemini 4 Neon 리뷰](https://www.eesel.ai/blog/gemini-4-neon-review)
- 프론트엔드: [WebDev Arena 디자인 부문](https://arena.ai/leaderboard/code/webdev/reference-based-design)
