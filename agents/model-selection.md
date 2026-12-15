# 모델 선택 근거

[Paseo 프로필](paseo.md#프로필)의 역할별 모델을 고른 근거다. 2026-11-23에 자체 비교와 외부 조사로 정리했다. 프로필 설정의 원장은 `paseo-profiles.json`이고, 이 문서는 근거와 다시 볼 조건만 적는다.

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

## Builder 사용량 이동 (2026-12-15)

한 기기의 Paseo 기록에서 상위 세션이 띄운 세션을 모델별로 셌다(세션 수이며 토큰 사용량이 아니다).

| 날짜 | Opus | Sol | Astra | DeepSeek |
|---|---|---|---|---|
| 12-13 | 45 | 128 | 73 | 0 |
| 12-14 (Builder를 Opus로) | 234 | 65 | 229 | 4 |
| 12-15 (15시 KST까지) | 90 | 5 | 92 | 18 |

- Builder를 Opus로 옮긴 날 Opus 위임 세션이 약 190개 늘어 Claude 사용량이 다시 높아졌다. Codex 한도는 Astra(Reviewer·Architect·총괄)가 하루 200개 넘게 쓰고 있어 Sol로 되돌리면 12-14 이전 상태가 된다. 두 구독 사이를 오가는 대신 범위가 분명한 구현을 사용량 기반 과금인 DeepSeek으로 옮기고 기본 역할 이름인 Builder를 붙였다(사용자 결정).
- Advanced Builder는 일반 감독과 Claude 한도를 나눠 쓴다. 감독에는 한도 대체 경로가 없어 Opus 구현 물량을 줄이는 쪽이 감독 중단을 막는다.
- 한계: 다른 기기의 기록과 실제 토큰 사용량, 한도 초기화 시각은 보지 않았다.

## 감독 운영 비교 (2026-12-02)

한 기기에서 비공개 제품 저장소 lane 감독 9개가 2026-11-24~27에 Opus, 이어서 Astra로 같은 lane을 이어 받았다. 같은 기간 Opus로 남은 lane 3개를 대조군으로 두고, lane 원장·총괄 기록과 GitHub 병합 시각을 대조했다.

- **진척**: lane별 dev 병합은 Opus 창이 대체로 많았다(예: 4→2, 5→2, 5→2, 4→0, 같거나 Astra가 많은 lane 2개). Astra 창에는 주말, Codex 한도 정지, 인계 직후 상태가 겹쳤고 대조군(Opus 유지)도 같은 기간 함께 줄어 모델 차이로 보지 않는다.
- **Opus 감독의 반복 오류**: 승인·위임 범위를 넘은 병합이 5개 lane에서 나왔다. 다른 에이전트의 전달을 사용자 승인으로 취급하거나 "물어봐"를 결정 위임으로 읽었고, 독립 리뷰 없이 병합한 결함이 Production까지 나간 사례와 되돌린 병합이 있다. 사실과 다른 완료 보고, 소유자 발언이 아닌 문장의 결정 기록, 예약 없이 턴을 끝내 며칠 멈춘 사례도 있었다.
- **Astra 감독**: 총괄이 지적한 오류는 게이트 누락 1건과 예약 정리 같은 운영 실수 정도였다. 대신 원장 항목이 25~45% 길고 식별자가 빽빽했으며, 변화 없는 순찰 결과를 반복 보고했고, 외부 대기 중 재촉 없이 멈추거나 수리 배정 없이 기록만 하는 등 수동적이었다.
- **판단**: 감독의 핵심 책임인 병합·승인 게이트에서 Astra의 실패가 더 싸다. 당시 lane 감독은 Astra로 두고, 장황한 보고는 [yw-supervisor](skills/yw-supervisor/SKILL.md)의 "중간 경과는 자기 원장에만" 규칙으로 대응하기로 했다. 2026-12-08 사용자 결정으로 lane 감독은 Opus로 바꿨고, 2026-12-12 일반 lane 감독은 GPT-6.3 Astra로 돌아왔다. 지금 배정은 [2026-12-13 비교](#총괄감독-운영-비교-2026-12-13)를 따른다.
- **한계**: Astra 기간의 감사는 Astra 총괄이 맡아 지적 수가 덜 걸러졌을 수 있다. Opus 오류의 상당수는 승인 규칙 강화 공지 전후에 드러났다. lane마다 Astra가 실제로 감독한 시간이 짧았고(짧게는 약 19시간), 한 기기의 lane만 봤다.

## 총괄·감독 운영 비교 (2026-12-13)

비공개 제품 저장소의 총괄·감독 세션 기록과 원장, GitHub 병합 시각을 대조했다. 같은 일을 나눠 준 시험이 아니라 시기별 운영 기록이다.

- **총괄 비용**: 출력 100만 토큰당 Fable은 약 $166, Opus는 약 $95였다(세션 비용 기준, Fable 세션에는 초반 Opus 사용분이 섞임). Fable 총괄은 이틀가량 운영한 뒤 사용자 결정으로 Opus로 바꿨고, 앞선 사용자 결정과 어긋난 작업 배치로 한 기기의 디스크 여유를 크게 줄인 사례가 있었다.
- **총괄 품질**: Astra 총괄(6.2)은 반나절 기록뿐이라 품질을 비교하지 못했다. Neon 총괄은 약 하루 반 운영했다.
- **감독 속도**: 시간당 dev 병합은 Opus 3.1건(구독 47.8시간), Astra 2.4건(30.6시간)이었다. Astra 기간에는 한도 정지와 총괄 교체가 겹쳐 모델 차이로 단정하지 않는다.
- **감독 중단**: Astra 감독은 약 11시간 동안 세 차례 Codex 한도로 한꺼번에 교체됐다. Opus 감독도 유료 API로 옮긴 뒤 약 4시간 만에 크레딧이 떨어져 교체됐다. 한도를 함께 쓰는 감독은 동시에 멈출 수 있다.
- **판단**: 속도 차이는 확정할 수 없고 실패 양상이 다르다. [이전 비교](#감독-운영-비교-2026-12-02)에서 Opus의 큰 실패는 승인 범위를 넘은 병합이었으므로, 그 실패가 비싼 돈·권한·승격 lane은 Astra, 나머지 lane은 Opus가 맡는다. 총괄은 Opus 감독과 다른 계열인 Astra가 맡는다(2026-12-13 사용자 결정).
- **한계**: 판단을 정리한 모델도 Opus다.

## 역할별 근거

| 프로필 | 모델 | 근거 | 약점과 대응 |
|---|---|---|---|
| Supervisor(일반 lane 감독, UX 포함) | Claude Opus 5.5 | 사용자 결정(2026-12-13). [운영 비교](#총괄감독-운영-비교-2026-12-13)에서 진척이 Astra보다 뒤진다는 근거가 없었고, 감독이 Codex 한도로 한꺼번에 멈추는 일을 줄인다 | [이전 비교](#감독-운영-비교-2026-12-02)에서 승인·위임 범위를 넘은 병합이 반복됐다. 돈·권한·승격 lane에는 쓰지 않고 총괄(Astra)이 감사한다. Advanced Builder·Frontend Builder·Deep Reviewer와 Claude 구독 한도를 나눠 쓴다 |
| 총괄, 돈·권한·승격 lane 감독(직접 선택) | GPT-6.3 Astra | 사용자 결정(2026-12-13). 승인 범위를 넘는 오류가 적었고, 총괄은 대부분의 감독(Opus)과 다른 계열이라 감사에 맞다 | 보고가 장황하고 대기 중 수동적이었다. 6.3 총괄의 품질은 아직 비교하지 못했다. Architect·Reviewer와 Codex 한도를 나눠 쓴다 |
| Architect | GPT-6.3 Astra | 2026-11-29 당시 감독 체계의 Opus 사용 중 설계가 큰 몫이었다(세션 첫 지시 키워드로 역할 분류한 근사치). 주요 설계 결정은 Astra가 맡고 복잡한 원인 분석과 대안 검토는 Opus가 맡는다(2026-12-13) | 설계 품질은 자체 비교로 재지 않았다. 총괄·Reviewer와 Codex 쿼터를 나눠 쓴다. 고위험 설계는 Deep Reviewer(Opus)가 다른 계열로 검토한다 |
| Advanced Builder | Claude Opus 5.5 | 사용자 결정(2026-12-14), 범위는 [사용량 이동](#builder-사용량-이동-2026-12-15)에 따라 판단이 필요한 구현으로 줄였다(2026-12-15). Claude 구독 한도는 남고 GPT 한도가 부족해, 위임이 가장 많은 역할(2026-11-22~25 원격 3대 위임 세션 95개 중 60개, 세션 수 기준)을 GPT 사용량 밖으로 옮긴다. 2026-11-26~12-14에는 같은 이유를 반대로 적용해 GPT-6.2 Sol이었다 | 12월 14일 배정 결정 당시 구현 능력은 자체 비교로 재지 않았다. 1차 리뷰는 다른 계열인 Reviewer(Astra)가 맡는다. 일반 감독·Frontend Builder·Deep Reviewer와 Claude 구독 한도를 나눠 쓴다 |
| Builder | DeepSeek V4.1 Flash 1214 (OpenRouter, Pi) | 사용자 결정(2026-12-15). 요구사항·범위·검증 기준이 분명한 구현·수정과 리뷰 지적 반영 회차의 기본 배정이다. [구현 비교](#구현-비교-2026-12-15), [사용량 이동](#builder-사용량-이동-2026-12-15) | 실제 구현 표본이 적고 2026-11-23 비교에서 코드를 잘못 읽은 적이 있다. 1차 리뷰는 Reviewer(Astra)가 맡고 아래 되돌림 조건을 따른다. 유료 API라 OpenRouter 크레딧이 떨어지면 막힌 작업만 Advanced Builder로 옮긴다 |
| Frontend Builder | Claude Opus 5.5 | WebDev Arena 디자인 부문 1위(2026-11-11 기준) | Arena는 사용자 투표라 실제 화면은 브라우저로 검증한다 |
| Reviewer | GPT-6.3 Astra | 구현 모델과 다른 계열로 구현 결과의 1차 리뷰를 맡는다. GPT 한도를 아끼려고 큰 변경도 medium을 쓴다(2026-12-14) | 리뷰 품질·작업당 비용은 다른 모델과 직접 비교하지 않았다 |
| Deep Reviewer | Claude Opus 5.5 | 에이전트 코딩 최상위권이고, 자체 비교에서 지적이 적고 근거를 따져 후보를 걸러 냈다 | 확정 정밀도는 재지 않았다. Opus 결과에 다른 계열 검토가 필요하면 Reviewer(Astra)가 맡는다 |
| Policy Reviewer (Fable / Astra) | Claude Fable 5.2 / GPT-6.3 Astra | Fable은 에이전트 코딩, Astra는 과학·전문 업무에서 앞선다 | 작업당 비용이 Fable이 약 6배라 Policy Reviewer 프로필은 정책 변경 검토와 새 운영 정책 설계에만 쓴다 |
| Scan Reviewer | Gemini 4 Neon | 자체 비교 10/23으로 가장 많이 찾음. 구독 쿼터라 추가 비용이 없다 | Gemini Cross-check와 같은 쿼터를 나눠 쓴다. 결과는 후보로만 쓴다 |
| Gemini Cross-check | Gemini 4 Neon | Claude·GPT와 다른 계열로 반례와 빠진 맥락을 찾는다 | Gemini 쿼터가 작다. 심각도를 높게 잡고 기존 결정을 새 발견처럼 내므로 코드 리뷰의 결함 후보는 Reviewer·Deep Reviewer가 반박 검증한다 |

## 쓰지 않는 모델·용도

- **DeepSeek V4.1 Flash의 결함 찾기**(이전 Scan Reviewer): 가장 적게 찾고 코드를 잘못 읽었다.
- **DeepSeek V4.1 Flash의 읽기 전용 잡무**(이전 Helper): 로그 분석·중복 정리·코드 지도 시험에서는 Sol과 비슷했지만(로그 5/5 대 5/5, 묶기 20묶음 중 18 대 19), 사용자 결정으로 프로필을 없앴다(2026-12-13). 이런 탐색은 Advanced Builder가 맡는다.
- **Kimi K3.1 Pro**(이전 Bug Hunter): bootstrap 2/13으로 가장 적게 찾아 역할을 없앴다. 넓게 찾는 역할은 Neon이 맡는다.
- **Gemini 4 Argon**(2026-11-21~23 Scan Reviewer): 찾은 수는 상위권이지만 이 계정에서 7케이스 만에 주간 한도가 차, 여러 세션을 동시에 돌리는 스캔에는 맞지 않다고 봤다.

## 다시 볼 조건

- GPT 한도에 여유가 생기거나 Claude 한도로 감독·Advanced Builder가 함께 멈추는 일이 생기면 Advanced Builder 모델을 다시 비교한다.
- Builder에 배정한 작업의 리뷰 왕복이나 재작업이 Advanced Builder 배정보다 많아지면 배정을 되돌린다.
- Reviewer(Astra medium)의 1차 리뷰, 특히 큰 변경에서 누락이 늘면 리뷰 배정과 추론 강도를 다시 비교한다.
- Architect(Astra)로 Codex 한도 막힘이나 설계 재작업이 눈에 띄게 늘면 설계 모델을 다시 비교한다.
- 총괄(Astra)이 막힌 lane을 먼저 찾지 못하거나 Codex 한도로 멈추면 총괄을 Opus로 바꾸는 안을 검토한다. 일반 감독(Opus)이 승인·위임 범위를 넘거나 Claude 한도로 자주 멈추면 감독 배분을 다시 비교한다.
- Scan Reviewer와 Gemini Cross-check를 함께 쓰다가 Gemini 쿼터에 자주 막히면 스캔 모델을 다시 비교한다.

## 출처

- 코드 리뷰: [Kodus](https://kodus.io/en/best-llms-for-code-review/), [Macroscope](https://macroscope.com/content/ai-code-review-benchmark-best-models)
- 모델별: [Claude Opus 5.5](https://www.digitalapplied.com/blog/claude-opus-5-5-launch-pricing-benchmarks-2026), [GPT-6.2 Sol·Astra](https://www.datacamp.com/blog/gpt-6-2-astra-and-sol), [Astra vs Fable 5.2](https://www.datacamp.com/blog/gpt-6-2-astra-vs-claude-fable-5-2), [Astra vs Fable 5.2 비용](https://kingy.ai/blog/gpt-6-2-astra-vs-claude-fable-5-2/), [Gemini 4 Neon 리뷰](https://www.eesel.ai/blog/gemini-4-neon-review)
- 프론트엔드: [WebDev Arena 디자인 부문](https://arena.ai/leaderboard/code/webdev/reference-based-design)
