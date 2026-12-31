# 모델 선택 근거

Orca 워커의 역할별 모델을 고른 근거다(예전 Paseo 프로필도 같은 근거로 정했다). 2026-11-23에 자체 비교와 외부 조사로 정리했다. Orca 워커 라우팅은 `yw-model-routing` 스킬을 따른다. 이 문서는 근거와 다시 볼 조건만 적는다.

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

위 두 비교는 케이스 목록과 정답이 남지 않아 같은 조건으로 다시 돌릴 수 없었다. 그래서 다시 돌릴 수 있는 [고정 모델 비교 세트](model-eval.md)(결함 찾기 5건, 구현 2건)를 만들고 GPT-6.3 Astra와 Gemini 4 Neon을 케이스당 한 번 돌렸다.

| 모델 | 결함 찾기 지적 수 | 구현 (숨은 테스트) |
|---|---|---|
| GPT-6.3 Astra (medium) | 18 | 2/2 |
| Gemini 4 Neon (medium) | 8 | 2/2 |
| GPT-6.3 Astra (high, 추가 측정) | 31 | 재지 않음 |

- 결함 찾기 잠정 정답 수(사람 채점 전)는 5건 중 Astra medium 1, Neon 0이고, 결함 찾기 실행 시간은 Astra medium 33~67초, Neon 153~353초였다. 잠정 정답 수는 사람이 응답 원문으로 채점하면 확정값으로 바꾼다.
- 구현은 두 모델 모두 숨은 테스트를 통과했고, I2의 root 순회도 코드에서 확인했다. Astra는 Codex 샌드박스에서 `ps`가 막혀 I1 전체 테스트를 직접 돌리지 못했고, Neon은 돌렸다. 측정 뒤 I1 테스트 파일 전체(119개)를 두 결과에 돌려 모두 통과했다.
- 2026-12-21 Gemini Helium(medium)을 같은 세트로 케이스당 한 번 측정했다. 구현 숨은 테스트는 2/2 통과했고, 7건의 실행 시간 합계는 Helium 800초, Neon 1,915초였다. Helium의 결함 찾기는 미채점이다.
- 측정 한계는 [비교 세트](model-eval.md#한계)에 둔다.

## 고정 배정 (2026-12-20)

소유자 결정으로 소진 속도에 따른 조건부 배정을 없애고 역할별 고정 배정으로 바꿨으며(조건부 표현이 판단을 흐렸고, 소유자 판단으로 Codex Pro 5계정의 여유가 크다), 당시 Builder·Explorer와 에셋 생성(이미지·3D 모델·도트 픽셀)을 GPT-6.3 Astra에 맡겼다.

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

소유자 결정으로 Gemini 4 Neon을 Builder 병행(긴 문맥 구현)과 읽기 전용 탐색(Explorer)으로 넓혔다가, 2026-12-20 [고정 배정](#고정-배정-2026-12-20)으로 대체했다.

## 탐색과 세션 운영

Antigravity 구독은 2계정이다. 긴 로그와 넓은 탐색을 Antigravity의 Opus 5.5에 맡기고 코디네이터는 결론만 받는다. 2026-12-31 소유자 결정으로 남는 사용량을 구현과 리뷰에도 쓴다. 다만 권한 확인을 생략하고 macOS에서 [읽기 격리 self-test](security-audit.md)를 통과하지 못해 구현은 [역할표](skills/yw-model-routing/SKILL.md#상황별-선택)의 좁은 범위로 제한하고 push와 PR은 다른 워커가 맡는다. 비밀값·인증·고객 자료가 있는 저장소에서는 대체로도 쓰지 않는다.

프롬프트 캐시 적중률(97%)을 유지하기 위해 세션 안에서 모델과 노력을 고정한다. 같은 PR·역할의 짧은 후속 작업은 [세션 운영 기준](skills/yw-model-routing/SKILL.md#기본-워크플로우)에 따라 이어 간다.

## 역할별 근거

Opus의 WebDev Arena 순위와 자체 비교 결과는 5.5 기준이다. 5.6으로 배정을 갱신하면서 성능은 다시 측정하지 않았다.

| 프로필 / 역할 | 모델 | 근거 | 약점과 대응 |
|---|---|---|---|
| Advanced Builder | Claude Opus 5.6 | 2026-12-20 [고정 배정](#고정-배정-2026-12-20). 고난도 구현, 설계 판단이 필요한 구현과 돈·권한·보안을 맡는다(2026-12-14부터 Opus, 그 전에는 GPT-6.2 Sol) | 12월 14일 배정 결정 당시 구현 능력은 자체 비교로 재지 않았다. Claude 구독 한도를 나눠 쓴다 |
| 단순 Builder | GPT-6.3 Astra (low) | 단순 구현에만 Pi의 Astra와 DeepSeek V4.1 Flash를 차례로 대체 후보에 둔다 | DeepSeek은 2026-11-23 비교에서 코드를 잘못 읽은 적이 있다 |
| 일반 Builder | GPT-6.3 Astra | 2026-12-20 [고정 배정](#고정-배정-2026-12-20). 일반 구현·리뷰 반영·CI·후속 회차·에셋 생성을 맡는다. [고정 세트 비교](#고정-세트-비교-2026-12-20) 구현 2/2(표본 2건뿐이다). 선택지인 Antigravity의 Gemini 4 Neon도 같은 세트에서 2/2라 로직 고침과 시험 보강에 쓴다 | 한도·용량 오류 시 기다린다. 두 구현 케이스는 모두 스크립트였고, 문서 작업은 비교 기록이 없다 |
| Frontend Builder | Claude Opus 5.6 | WebDev Arena 디자인 부문 1위(2026-11-11 기준). 이 순위는 5.5의 것이라 선택지인 Antigravity의 Claude Opus 5.5를 화면 고침에 쓴다 | Arena는 사용자 투표라 실제 화면은 브라우저로 검증한다. Antigravity에서 Opus의 구현은 따로 재지 않았다 |
| Explorer | Antigravity의 Claude Opus 5.5 | 읽기 전용 탐색을 분리한다. Antigravity 금지 저장소는 처음부터 Astra가 맡는다 | 탐색 품질은 따로 재지 않았다 |
| Logic Reviewer | GPT-6.3 Astra | 2026-12-22 소유자 결정으로 구현 모델과 관계없이 1차 리뷰의 기본을 맡는다. 구현과 다른 계열이면 Antigravity의 Opus 5.5(자체 비교 7/23)와 Neon(10/23)도 쓴다 | 구현과 리뷰에 같은 모델을 쓰면 맹점이 겹칠 수 있다. 세션 배정은 [yw-model-routing](skills/yw-model-routing/SKILL.md)을 따른다 |
| Architect / Deep Review | Claude Opus 5.6 | 주요 설계 결정과 심층 리뷰를 맡는다. Opus는 자체 비교에서 근거를 따져 후보를 걸러 냈다 | 설계 품질과 확정 정밀도는 재지 않았다. 대체 시 돈·권한·보안, Antigravity 금지 저장소, Antigravity의 Claude 구현은 Astra, 그 밖의 비민감 설계 판단·심층 리뷰는 Antigravity의 Opus 5.5가 맡는다 |
| Policy Reviewer | GPT-6.3 Astra | Fable을 기본·자동 대체 배정에서 제외해 Astra가 정책 리뷰를 맡는다 | 기존 비교에서 Fable의 작업당 비용이 약 6배였다. `fableWeekly`와 공용 `weekly`의 한도 공유 여부를 확인할 때까지 수동으로만 선택한다 |
| Scan Reviewer | Gemini 4 Neon | 자체 비교 10/23으로 가장 많이 찾음. 구독 쿼터라 추가 비용이 없다 | 결과는 후보로만 쓴다. 선택적 스캔만 생략할 수 있다 |
| Cross-check | Gemini 4 Neon | Claude·GPT와 다른 계열로 반례와 빠진 맥락을 찾는다. Claude 계열이 아닌 구현에는 자체 비교에서 후보를 걸러 낸 Antigravity의 Opus 5.5도 쓴다. 큰 변경은 Neon을 쓸 수 없어도 허용된 모델로 별도 세션에서 교차검증한다 | 심각도를 높게 잡고 기존 결정을 새 발견처럼 내는 경향이 있다 |

## 쓰지 않는 모델·용도

- **DeepSeek V4.1 Flash의 결함 찾기**(이전 Scan Reviewer): 가장 적게 찾고 코드를 잘못 읽었다.
- **DeepSeek V4.1 Flash의 읽기 전용 잡무**(이전 Helper): 로그 분석·중복 정리·코드 지도 시험에서는 Sol과 비슷했지만(로그 5/5 대 5/5, 묶기 20묶음 중 18 대 19), 사용자 결정으로 프로필을 없앴다(2026-12-13). 이런 탐색은 Explorer가 맡는다.
- **Kimi K3.1 Pro**(이전 Bug Hunter): bootstrap 2/13으로 가장 적게 찾아 역할을 없앴다. 넓게 찾는 역할은 Neon이 맡는다.
- **Gemini 4 Argon**(2026-11-21~23 Scan Reviewer): 찾은 수는 상위권이지만 이 계정에서 7케이스 만에 주간 한도가 차, 여러 세션을 동시에 돌리는 스캔에는 맞지 않는다고 봤다.

## 다시 볼 조건

- Antigravity의 3p 한도가 빨리 차면 Explorer 기본 모델을 `claude-sonnet-5-5` 또는 Codex의 `gpt-6.3-astra`로 조정할 수 있다. 현재 자동 대체 순서는 [역할표](skills/yw-model-routing/SKILL.md)를 따른다.
- 모델 품질이나 한도 때문에 선택을 다시 보거나 새 모델이 나오면 [고정 모델 비교 세트](model-eval.md)로 새 모델과 기준 모델 하나만 돌린다.
- Scan Reviewer·Cross-check가 Gemini 한도 오류로 자주 막히면 스캔 모델을 다시 비교한다.

## 출처

- 코드 리뷰: [Kodus](https://kodus.io/en/best-llms-for-code-review/), [Macroscope](https://macroscope.com/content/ai-code-review-benchmark-best-models)
- 모델별: [Claude Opus 5.5](https://www.digitalapplied.com/blog/claude-opus-5-5-launch-pricing-benchmarks-2026), [GPT-6.2 Sol·Astra](https://www.datacamp.com/blog/gpt-6-2-astra-and-sol), [Astra vs Fable 5.2](https://www.datacamp.com/blog/gpt-6-2-astra-vs-claude-fable-5-2), [Astra vs Fable 5.2 비용](https://kingy.ai/blog/gpt-6-2-astra-vs-claude-fable-5-2/), [Gemini 4 Neon 리뷰](https://www.eesel.ai/blog/gemini-4-neon-review)
- 프론트엔드: [WebDev Arena 디자인 부문](https://arena.ai/leaderboard/code/webdev/reference-based-design)
