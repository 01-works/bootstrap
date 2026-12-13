# Paseo

AI 코딩 에이전트를 돌리는 데몬과 앱.

## 설치

`Brewfile`의 `cask "paseo"`. 앱은 `/Applications/Paseo.app`, CLI는 Apple Silicon의 `/opt/homebrew/bin/paseo`, Intel의 `/usr/local/bin/paseo`에 링크된다. 데몬은 앱 안에 들어 있고, 앱과 별개로 실행된다. 앱은 데몬에 붙어서 보는 화면이다. 앱을 Homebrew 밖에서 설치한 기기(직접 받은 경우)는 이 링크가 없을 수 있어, `paseo` 단계가 `paseo` 명령이 없으면 앱 안의 CLI를 `~/.local/bin/paseo`에 연결한다.

앱 없이 서버에서 CLI와 데몬만 쓸 때는 공식 문서의 npm 패키지(`@getpaseo/cli`)를 쓴다 ([공식 문서](https://paseo.sh/docs)).

## 설정

- `~/.paseo/`: 데몬 설정, 키, 에이전트 기록, 로그가 섞여 있어서 저장소에 넣지 않는다.
- 예외적으로 공유할 프로필의 기본값만 [paseo-profiles.json](paseo-profiles.json)에 보관한다. `config.json` 전체를 복사하거나 링크하지 않는다.
- 에이전트에 Paseo 도구를 제공하는 설정(`daemon.mcp.injectIntoAgents`, 앱의 Enable Paseo tools)은 `paseo` 단계가 켠다. Supervisor가 작업자를 만들 때 필요하다.
- 머지된 워크스페이스 자동 아카이브(`daemon.autoArchiveAfterMerge`)는 `paseo` 단계가 끈다. 이전에 켜진 기기도 다음 `paseo` 단계(자동 갱신 포함)에서 꺼진다. 병합 뒤 워크스페이스는 수동으로 아카이브한다. 에이전트·workspace 정리 전에는 [archive 전 공통 안전 대조](skills/yw-supervisor/SKILL.md#archive-전-공통-안전-대조)를 따른다.
- 기본 스킬: Paseo가 `~/.claude/skills/paseo*`(Claude Code)와 `~/.agents/skills/paseo*`에 설치한다. 각 폴더의 `.paseo-managed-files.json`이 Paseo가 관리한다는 표시다. 저장소에 넣지 않는다. 데몬은 이미 설치된 스킬만 자동 갱신하고 처음 설치는 앱 설정(Orchestration skills)에서 해야 해서, `paseo` 단계가 하나도 없을 때만 데몬에 설치를 요청한다(`scripts/paseo-skills.mjs`). 앱의 내부 모듈을 쓰므로 Paseo 버전이 바뀌어 실패하면 앱 설정에서 설치한다. 앱에서 스킬을 하나도 고르지 않은 기기는 그대로 둔다. 앱의 제거(Uninstall)만 하면 다음 `paseo` 단계가 다시 설치하므로, 빼려면 선택을 비운다.
- 사용자 스킬: [yw-supervisor](skills/yw-supervisor/SKILL.md), [yw-chief-supervisor](skills/yw-chief-supervisor/SKILL.md), [yw-paseo-cleanup](skills/yw-paseo-cleanup/SKILL.md), [yw-workspace](skills/yw-workspace/SKILL.md)(workspace 기록·일정 CLI `ws`)은 이 저장소에서 관리한다. `paseo` 단계가 각 스킬의 같은 원본 폴더를 `~/.agents/skills/<스킬 이름>`과 `~/.claude/skills/<스킬 이름>`에 연결한다. `~/.codex/skills`에는 중복 설치하지 않는다. 다른 내용의 같은 이름 스킬이나 Codex 중복 경로가 있으면 덮어쓰지 않고 중단한다.

## Antigravity (Gemini·Opus)

Gemini 모델과 `Opus (agy)`는 Paseo 내장 Antigravity provider로 쓴다. `Brewfile`의 `cask "antigravity-cli"`가 `agy`를 설치하고, Paseo 설정은 따로 하지 않는다. 기기마다 사용자가 터미널에서 `agy`를 한 번 실행해 Google 계정으로 로그인한다. 확인은 `paseo provider diagnostic antigravity`(Ready)와 `agy models`. 모델 목록은 계정에 따라 다르다. 구독 쿼터는 Gemini 모델 묶음(Neon 등), Claude·GPT 묶음(Opus 5.5 등), Gemini 4 Argon이 따로 계산된다.

Paseo 0.20.2는 설정된 MCP 서버를 agy에 전달한다. 2026-11-21 점검에서는 Paseo 도구와 이 저장소의 스킬이 보이지 않았고, Claude·Codex의 공통 지시와 `browser-use` 스킬도 적용되지 않았다. agy 프로필에는 감독·브라우저 작업을 맡기지 않고, 필요한 규칙은 지시문에 적는다.

Gemini CLI(`gemini --acp`)를 ACP provider로 붙이는 방법은 쓰지 않는다. 2026-11-21 기준 개인 Google 계정 로그인이 "no longer supported for Gemini Code Assist for individuals"로 거부되고 Antigravity로 이전하라고 안내한다. 공식 문서: [Antigravity provider](https://paseo.sh/docs/supported-providers/antigravity.md).

### Antigravity 사용량 확인

Paseo의 **Usage → Antigravity**에서 새로고침하거나 터미널에서 `agy -p /usage`를 실행해 모델 그룹별 사용량을 확인한다. 공식 ZeroSub v1.35.0의 Antigravity 계정 추가는 Linux용이다. macOS에서는 [ZeroSub macOS 패치](zerosub-macos.md)를 쓴다.

## OpenRouter 모델 (OpenCode)

Helper는 Paseo 내장 OpenCode provider로 OpenRouter 모델을 쓴다. `agents` 단계가 OpenCode v2 공식 설치 스크립트로 `~/.opencode/bin`에 설치하고, 자동 갱신이 하루에 한 번 `opencode upgrade`를 실행한다. 아래는 기기마다 한 번 한다.

**OpenRouter 가져오기**는 Infisical `/ai`의 `OPENROUTER_API_KEY`를 한 번 읽어 이 Mac의 OpenCode에 등록하고 Paseo의 OpenCode provider(기본값 꺼짐)를 켜는 작업이다.

> 이 Mac에 OpenRouter 가져와 줘.

1. Infisical에 로그인한 뒤 bootstrap 저장소 루트에서 실행한다.

   ```sh
   python3 scripts/paseo-api-key.py --openrouter
   ```

   OpenCode는 키를 터미널 입력으로만 받아서, 스크립트가 가상 터미널로 `opencode auth login openrouter`에 키를 넣는다. 키는 명령 인자·환경변수·출력에 남지 않고 OpenCode 데이터(`~/.local/share/opencode`)에만 저장된다. 다시 로그인하면 OpenCode가 계정을 하나 더 만들어서, OpenRouter가 이미 등록돼 있으면 등록은 건너뛰고 provider만 켠다. 키를 바꿀 때는 `opencode auth logout openrouter` 후 다시 실행한다. Infisical 없이 하려면 `opencode auth login`에서 OpenRouter를 고르고 키를 넣은 뒤 Paseo 앱 Settings → 호스트 → Providers에서 OpenCode를 켠다.
2. 확인: `paseo provider diagnostic opencode`(Ready), `paseo provider models opencode`에 프로필의 모델 ID가 있는지.

새 모델이 목록에 없으면 `opencode models --refresh` 후 `paseo reload`한다. 로그인이나 CLI가 없는 기기에서도 OpenCode·Antigravity 프로필은 공유 프로필로 추가되지만 실행이 실패한다(Antigravity 프로필은 agy 로그인 필요). OpenCode 계정은 OpenCode에서 관리한다.

## Claude API 키와 프로필

### Infisical에서 직접 API 프로필 가져오기

**Paseo API 대체 프로필**은 Infisical의 직접 API 키로 실행하는 Claude·GPT 프로필을 통칭한다. “Paseo API 대체 프로필 가져와 줘”는 Paseo 호스트에 아래 명령으로 이 프로필들을 등록해 달라는 뜻이다.

bootstrap의 `paseo` 단계와 자동 갱신(10분마다)은 Infisical CLI, Claude Code, Codex CLI가 있으면 로그인과 프로젝트 접근을 확인한 뒤 프로필을 맞춘다. 준비되지 않은 기기는 건너뛴다.

처음 연결할 Mac에서 Infisical CLI에 로그인한다. 초기 Paseo 설정을 마친 뒤 bootstrap 저장소 루트에서 다음 명령을 실행한다.

```sh
infisical login  # CLI는 Brewfile이 설치한다
./bootstrap.sh --only paseo
```

바로 맞추려면 `python3 scripts/paseo-api-key.py --infisical`을 실행한다. Infisical Cloud 로그인에는 `default` 프로젝트의 `prod` 환경 `/ai` 경로 읽기 권한이 필요하다.

키 목록은 저장소에 두지 않고 Infisical `/ai`의 이름에서 정한다. 키를 추가·삭제하면 다음 주기에 프로필도 생기거나 지워진다(이 스크립트가 만든 provider만).

| Infisical 키 이름 | 새 에이전트 모델 선택기의 **Profiles** | OpenCode 계정 |
| --- | --- | --- |
| `ANTHROPIC_API_KEY_<이름>` | Claude API (<이름>) | Anthropic · Claude <이름> |
| `GPT_API_KEY_<이름>` | GPT API (<이름>) | OpenAI · GPT <이름> |

`<이름>`은 영문 대문자·숫자이고 `sk-`로 시작하지 않는 값은 건너뛴다.

Paseo 프로필은 실행 파일만 Paseo home에 복사하고 키 이름만 저장한다. 각 프로필로 새 에이전트를 시작하면 해당 키 하나를 Infisical에서 읽어 Anthropic 또는 OpenAI 공식 API에 연결하므로, 키를 교체하면 다음 실행부터 반영된다. 로그인이 만료되면 `infisical login`을 다시 실행하고, 다른 로그인 프로필로 바꿨다면 가져오기 명령도 다시 실행한다.

OpenCode는 키를 이 기기에 저장한다(Infisical 로그인이 만료돼도 쓸 수 있다). 같은 주기에 저장된 계정을 Infisical 값에 맞춰 추가·교체·로그아웃한다. 쓰던 계정의 키를 교체하면 그 계정을 다시 고른다. 대상은 bootstrap이 넣은 계정(ID `cred_bootstrap_…`)뿐이고, `opencode auth login`으로 직접 넣은 계정은 건드리지 않는다. 계정 전환은 `opencode auth switch anthropic "Claude <이름>"`.

**Paseo 음성**(받아쓰기·음성 모드)도 같은 주기에 맞춘다. 키는 `GPT_API_KEY_KDNHYK` → `GPT_API_KEY_OFFICE` → `GPT_API_KEY_K` 순서다. 음성 제공자를 정한 적 없는 기기에서는 두 기능을 켜고 인식·말하기를 OpenAI, 인식 언어를 한국어로 설정한다. 그 뒤에는 OpenAI를 쓰는 곳의 키만 Infisical 값으로 맞추므로, **Settings → Voice**에서 끄거나 로컬 모델·다른 서버 주소로 바꾼 설정은 유지된다. Paseo는 음성 키를 Infisical에서 바로 읽지 못해 이 기기의 `config.json`(권한 600)에 저장한다. 음성 요청이 크레딧 소진으로 실패한 기록이 데몬 로그에 있으면 다음 주기에 앞에서부터 실제로 되는 키로 바꾼다. 실패가 없으면 확인 요청을 보내지 않고 쓰던 키를 유지한다. 순서는 `scripts/paseo-api-key.py`의 `VOICE_SECRETS`에서 고친다. [Paseo 음성 설정](https://paseo.sh/docs/voice.md)

등록과 API 호출은 별개다. Claude Console에 사용 가능한 잔액이 필요하다. ChatGPT에 연결된 월간 API 크레딧 혜택을 이용하는 조직은 일반 OpenAI Responses API가 성공해도 Codex의 API 키 요청이 거절될 수 있다. [OpenAI의 API 크레딧 혜택 안내](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions)

### Claude API 키를 ZeroSub에 한 번 가져오기

**ZeroSub Claude API 가져오기**는 Infisical의 Office·K·Y·HI 키를 한 번 읽어 이 Mac의 ZeroSub 계정으로 등록하는 작업이다.

> 이 Mac에 ZeroSub Claude API 키 가져와 줘.

이 기기에서 Paseo 앱과 ZeroSub를 켜고 Infisical에 로그인한 뒤 bootstrap 저장소 루트에서 실행한다.

```sh
python3 scripts/paseo-api-key.py --zerosub
```

**Accounts (ZeroSub) → Claude**에서 `office api`, `k api`, `y api`, `hi api`를 선택할 수 있다. 동일 키가 이미 등록돼 있으면 기존 계정을 사용한다. **GPT API (Office/K)**는 Paseo **Profiles**에서 사용한다.

가져오기가 끝나면 해당 Claude 계정과 중복되는 bootstrap 프로필을 제거한다. 이후에도 ZeroSub 계정이 활성 상태인 동안 `paseo` 단계는 해당 프로필의 자동 등록을 건너뛴다. 이 기기의 Paseo home에 있는 `bootstrap-zerosub-claude.json`은 계정 연결만 기록한다. 프로필로 돌아가려면 그 파일을 지운 뒤 `python3 scripts/paseo-api-key.py --infisical`을 실행한다.

ZeroSub에 저장한 키는 이 기기에 남으므로 실행할 때 Infisical에 다시 로그인할 필요가 없다. 키를 교체하면 ZeroSub의 해당 계정에서 키도 교체한다. 다른 기기에서는 필요할 때 그 기기에서 가져오기 명령을 한 번 실행한다. 등록한 Claude API 계정은 계정 선택에서 직접 바꾼다.

### 로컬에 키를 입력하는 방식

기존 `claude-api` provider의 키를 바꾸려면 터미널에서 실행한다.

```sh
python3 ~/dev/bootstrap/scripts/paseo-api-key.py
```

새 키를 숨김 입력으로 받아 로컬 Paseo의 `config.json`에서 해당 provider의 `ANTHROPIC_API_KEY`만 교체한다. 다른 설정을 보존하고 파일 권한을 600으로 설정한 뒤 `paseo reload`를 실행한다. 새 키는 해당 API provider로 새 에이전트를 시작해서 사용한다. 키를 명령 인자나 저장소에 넣지 않는다.

키를 병행하려면 별도 provider와 선택용 프로필을 함께 만든다. 아래 명령은 두 번째 키를 입력받은 뒤에만 저장한다. 기존 `claude-api`의 키와 프로필은 유지된다.

```sh
python3 ~/dev/bootstrap/scripts/paseo-api-key.py --create --provider claude-api-2 --profile-name 'Claude API 2'
```

Paseo의 새 에이전트 모델 선택기에서 각 프로필을 고르면 해당 키를 사용한다. 새 프로필은 모델·모드·추론 수준을 고정하지 않으므로 생성 화면에서 선택한다. 이후 두 번째 키를 교체할 때는 `--provider claude-api-2`만 지정한다. 기존 provider에도 `--profile-name '원하는 이름'`을 붙이면 선택용 프로필을 추가할 수 있고, 이미 있는 프로필의 모델·모드 등은 보존한다. 같은 이름이 다른 provider에 쓰이면 중단한다.

기본 home은 `PASEO_HOME`, 없으면 `~/.paseo`다. 다른 로컬 home은 `--home <경로>`, 파일만 저장하려면 `--no-reload`를 쓴다. reload 실패 시 키는 저장된 상태로 남으며 스크립트가 실패를 알린다. 이 스크립트는 수동 실행용이며 bootstrap 설치·자동 갱신 과정에서 키를 요구하지 않는다. 키와 개인 API 프로필은 각 기기에만 저장하며 공유 프로필 manifest에는 넣지 않는다. ZeroSub 구독 계정 전환과는 별개로, API 키 사이의 자동 전환은 [Paseo 음성](#infisical에서-직접-api-프로필-가져오기)에서만 한다.

검증: `python3 scripts/paseo-api-key.test.py` (가짜 키·임시 home·reload 대역만 사용).

## 프로필

작업에 필요한 역할만 배정한다. 일반 감독·총괄과 주요 설계 결정, 일상 리뷰는 Astra에 맡긴다. 일반 구현은 Sol이 맡고, 큰 변경의 리뷰와 복잡한 분석은 Opus가 맡는다. 넓은 결함 후보 탐색은 Neon에 맡기고 결함은 코드와 실행 근거로 확인한다. [모델 선택 근거와 다시 볼 조건](model-selection.md)을 참고한다.

역할마다 프로필이 하나이고 모델 대체 프로필은 두지 않는다. 예외로 `Opus (agy)`는 역할 없이 사용자가 직접 고르는 선택용 프로필이며 Supervisor는 자동으로 고르지 않는다. Policy Reviewer 프로필(비싼 Fable 5.2와 GPT-6.3 Astra)은 저장소와 관계없이 사람과 에이전트가 일하는 방식을 바꾸는 워크플로 정책 변경의 Policy Reviewer와 총괄 스킬의 새 운영 정책 설계에만 쓴다. 예: 이 저장소의 에이전트·모델 설정과 지시문·자동 갱신, 비공개 제품 저장소의 git 브랜치·머지·릴리스 규칙과 CI·배포 흐름, 권한·보안 설정. 제품 기능 코드 리뷰, 운영 방식이 그대로인 설명·문구·오타 수정, 일상 감사에는 쓰지 않는다. 정책 변경은 작성 모델과 다른 계열의 Policy Reviewer 하나가 한 차례 검토하고, 큰 새 정책 설계나 논쟁적인 지적에만 둘 다 쓴다. [yw-chief-supervisor](skills/yw-chief-supervisor/SKILL.md#독립-검토와-조치)의 교차 모델 합의 구성은 그 스킬이 원장이다.

| 프로필 | 기본 모델 | 추론 | 모드 | 맡길 일 |
|---|---|---|---|---|
| Supervisor | GPT-6.3 Astra | high | full-access | 일반 lane 감독과 총괄의 감사·조율 |
| Builder | GPT-6.2 Sol | high | full-access | 일반 구현·수정·테스트 |
| Frontend Builder | Claude Opus 5.5 | high | bypassPermissions | 시각적 완성도가 중요한 UI 구현과 브라우저 검증 |
| Reviewer | GPT-6.3 Astra | medium | auto-review + plan | 일상 변경의 독립 1차 리뷰 |
| Architect | GPT-6.3 Astra | xhigh | auto-review + plan | 주요 아키텍처 결정과 설계 |
| Deep Reviewer | Claude Opus 5.5 | high | bypassPermissions | 규모가 크거나 판단이 필요한 Sol 변경의 1차 리뷰, 복잡한 원인 분석·설계 대안 검토, 심층 리뷰와 돈·권한 경계, 중대 지적·근거 충돌 검토 |
| Policy Reviewer (Fable) | Claude Fable 5.2 | high | bypassPermissions | GPT가 작성한 운영 정책 검토 |
| Policy Reviewer (Astra) | GPT-6.3 Astra | xhigh | auto-review | Claude가 작성한 운영 정책 검토 |
| Scan Reviewer | Gemini 4 Neon High (Antigravity) | 모델에 포함 | full-access | 넓은 코드 범위를 나눠 결함 후보 탐색 |
| Helper | DeepSeek V4.1 Flash 1017 (OpenRouter) | 모델 기본값 | OpenCode plan | 민감정보 없는 로그 분류·중복 정리 |
| Gemini Cross-check | Gemini 4 Neon High (Antigravity) | 모델에 포함 | full-access | 다른 계열에서 반례·누락 탐색 |
| Opus (agy) | Claude Opus 5.5 High (Antigravity) | 모델에 포함 | full-access | 사용자가 직접 선택할 때만 사용 |

- Supervisor는 일반 lane 감독과 총괄이 함께 쓴다. 화면·문구·동선을 판단하는 UX 감독은 새 세션을 만들 때 Claude Opus 5.5(high, `bypassPermissions`)를 직접 선택한다. UX 감독은 수정 작업을 Frontend Builder에 맡긴다. Supervisor는 여러 작업·프로젝트의 우선순위·의존성·할당·진행·검증·완료를 관리한다. 직접 구현하지 않고 수정·테스트·통합과 큰 탐색은 Paseo 작업자에게 맡긴다. 내장 서브에이전트는 짧은 읽기 전용 확인에만 쓴다.
- 기본 흐름: Builder 구현 → 새 세션에서 독립 리뷰 → Supervisor가 결과 확인. Sol 구현물 중 규모가 크거나 동작·설계 판단이 필요한 변경의 1차 리뷰와 복잡한 원인 분석·설계 대안 검토는 Deep Reviewer가 맡는다. 리뷰 좌석 수와 추가 리뷰는 [yw-supervisor의 진행과 검증](skills/yw-supervisor/SKILL.md#진행과-검증)을 따른다.
- 같은 모델이 작성했더라도 독립 리뷰가 가능하다. 리뷰에는 요구사항·diff·관련 코드·검증 결과를 전달하고, 지적은 코드 근거·발생 조건·영향·재현 방법으로 검증한다.
- 다른 계열 검토가 필요하면 작성 모델과 계열이 다른 리뷰 프로필에서 고른다.
- Claude 프로필은 모두 권한 확인 없이 실행한다(`bypassPermissions`). Claude plan 모드는 ZeroSub 계정 폴더의 공유 plans 링크 때문에 plan 파일을 쓸 때마다 권한을 묻기 때문이다. Claude 리뷰 프로필의 읽기 전용은 지시문으로만 지켜진다. Codex 감독·구현은 `full-access`, Codex 리뷰·설계는 auto-review + plan을 쓴다. Policy Reviewer (Astra)는 plan을 끈다. 수정 금지 지시를 받은 검토가 plan을 마칠 때 뜨는 구현 승인이 통과된 뒤 파일을 고친 적이 있어서다. 그래서 Astra의 읽기 전용도 Claude 리뷰 프로필처럼 지시문으로만 지켜진다.
- 프로필 변경은 이후 선택에 적용된다. 이미 실행 중인 에이전트의 모델은 바뀌지 않는다.
- Scan Reviewer·Gemini Cross-check는 결함 후보를 넓게 찾는 보조 리뷰다. 결함 확정은 Reviewer·Deep Reviewer가 근거를 확인해 한다. Scan Reviewer는 큰 코드를 범위별로 나눠 여러 세션을 동시에 띄우는 용도이고, 같은 모델의 Gemini Cross-check와 Gemini 쿼터를 나눠 쓴다. 모델별 선택 근거와 바꿀 때 다시 볼 조건은 [모델 선택 근거](model-selection.md).
- Helper는 CI·검증 실패 로그 분석, 리뷰 지적 중복 정리, 수정 전 코드 지도처럼 맡긴 쪽이 결과를 확인하는 읽기 전용 잡무를 싸게 맡는다. 결함 찾기·리뷰·확정에는 쓰지 않는다.
- 세 프로필 모두 읽기 전용이 강제되지 않는다. OpenCode plan은 편집 도구만 막고 셸 명령을 허용하며, Antigravity는 권한 확인 없이만 실행된다. 지시문에 파일·git 상태를 바꾸지 말라고 명시하고 끝난 뒤 `git status`로 확인한다. Scan Reviewer와 Helper는 비밀값이 있는 저장소에 쓰지 않고, Helper에는 토큰·개인정보가 남아 있을 수 있는 로그·자료도 넘기지 않는다. `auto_accept`를 켜지 않아 OpenCode의 `.env` 읽기 확인은 남는다.

### 사용량과 한도 대응

사용자 지정을 우선한다. 사용량이 비어 있거나 잔여량이 0%로 보여도 Paseo에서 배정한 프로필로 실행한다. `list_profiles`나 CLI 조회만으로 소진을 단정하거나 보고하지 않는다. Claude·ChatGPT 구독 계정 전환은 ZeroSub에 맡긴다.

실제로 한도·용량 오류로 막히면 [배정](skills/yw-supervisor/SKILL.md#배정)과 [이어받은 작업자 확인 절차](skills/yw-supervisor/SKILL.md#진행과-검증)에 따라 원 세션의 회복 여부와 같은 workspace의 후임을 먼저 확인한다. 후임이 있으면 마지막 담당을 확인해 중복 실행을 피한다. 대체할 때는 해당 작업만 옮기고 이유와 담당 ID를 기록한다.

| 막힌 역할 | 대응 |
|---|---|
| Builder(Sol)·Reviewer(Astra) | Claude Opus 5.5를 직접 선택하고 1차 리뷰는 독립된 새 세션에 맡긴다. 다른 계열 리뷰가 필요한 자리라면 Gemini Cross-check를 쓰고 리뷰 인정 여부는 대상 저장소 기준을 따른다. |
| 일반 감독·총괄·UX 감독, 설계·UI 구현·심층 리뷰 | 진행 상태를 보존하고 원래 배정으로 재개한다. 다른 모델로 인계하려면 [예산·대체 결정](skills/yw-supervisor/SKILL.md#에스컬레이션-계약)을 따른다. |
| 정책 검토·총괄 합의 | 필요한 상대 계열을 유지한다. 지정된 검토자가 없으면 [미합의로 남기거나 사용자 지정 구성을 쓴다](skills/yw-chief-supervisor/SKILL.md#독립-검토와-조치). |
| Scan Reviewer·Gemini Cross-check·Helper | 선택 작업이면 독립적으로 진행 가능한 본 작업을 계속한다. 두 Gemini 프로필은 같은 쿼터를 쓰며 필수 검토가 남으면 완료 처리하지 않는다. |

표에 없는 모델 대체나 유료 API 전환은 사용자 결정에 따른다. 계정·한도 전환 후 총괄이 여러 lane을 재개할 때는 같은 호스트·프로필에서 한 건이 성공한 뒤 나머지를 재개한다.

## 작업 배치

프로필은 맡을 역할을 정하고, 작업을 실행할 기기는 작업 종류로 정한다.

| 작업 종류 | `work` 값 | 기준 |
|---|---|---|
| 외주(고객사 프로젝트) | `외주` | 모든 외주를 기기 한 대에 모은다. |
| 비공개 제품 저장소 | 배치표의 제품 저장소 값 | 리소스를 가장 많이 쓰는 주력 SaaS. heavy(빌드·전체 테스트·push)는 이 값이 붙은 기기에서 하고, 검증 기기 제한은 해당 저장소 runbook을 따른다. |
| 그 밖의 내부 서비스·실험 | `실험` | 실험용 기기나 사람이 쓰는 기기에서 한다. |
| 화면을 보며 확인하는 UI/UX | `ui` | 사용자가 직접 화면을 보는 메인 기기. 배치표의 저장소 값과 함께 붙인다. |
| 검증 | `verifier` | `role add verifier`를 켠 기기([verifier](../README.md#verifier)). 전용 역할이면 heavy는 검증 루프만 하고, 공유 역할이면 함께 붙은 값의 작업도 받는다([공용 heavy 대기열](heavy-queue.md)). |

- 기기 이름과 배치는 이 저장소에 쓰지 않는다. 배치표는 Infisical `bootstrap` 프로젝트 `prod` `/paseo-hosts`의 `HOST_WORK`(줄마다 `serverId work값 [이름]`, `#` 주석)에 두고, 자동 갱신이 각 감독 기기 데몬에 등록된 host 중 표에 있는 것의 Paseo metadata `work`를 맞춘다. 이름을 적은 기기는 등록 host의 라벨(Paseo에 보이는 기기 이름)도 모든 기기에서 그 이름으로 맞춘다. 이름은 공백 없이 한글·영숫자·`_`·`.`·`-` 64자 이하이고, 적지 않으면 라벨을 건드리지 않는다(처음 등록할 때의 그 Mac 이름). 값이 여러 개면 쉼표로 잇는다(예를 들어 제품 저장소 값이 `product`라면 `외주,product`는 두 작업이 그 기기의 [`yw-heavy` 대기열](heavy-queue.md)을 나눠 쓴다).
- UI/UX 변경을 포함하거나 실제 화면 확인이 완료 조건인 작업은 같은 저장소의 `ui` 기기로 보낸다. 나머지는 `ui` 기기를 포함해 같은 저장소의 기기에 나눠 보낸다.
- 화면을 묶어 리뷰할 때([UX 선진행](skills/yw-supervisor/SKILL.md#에스컬레이션-계약))는 비공개 제품 저장소의 `apps/ui-review`를 쓰고 실행·등록은 그 README를 따른다. 모든 저장소의 사용자 결정은 화면 유무와 관계없이 이 도구(검토함)로 올린다([에스컬레이션 계약](skills/yw-supervisor/SKILL.md#에스컬레이션-계약)). 고객 자료는 사용자가 허용한 범위만 올린다. ui-review 앱 자체를 바꿀 때는 별도 시안 단계 없이 바로 구현해 반영한다(다른 화면의 변경 절차가 아니다). 검토함 서버가 있는 기기에는 `ui-review` 명령이 있고, 그 기기의 에이전트는 바로 실행한다. 다른 기기에서는 서버 기기에 띄운 작업자에게 맡기고(제품 저장소의 `ui` 기기), 결정은 물어본 세션이 답을 받도록 `--asker <전체 agentId>@<serverId>`를 붙이게 한다. 검토함을 쓸 수 없으면 그 사실을 사용자에게 알리고 영향받는 작업만 보류한다. 다른 저장소의 화면은 사용자가 허용한 범위에서 등록한다.
- 사용자가 답하면 검토함 서버가 `scripts/ui-review-deliver.mjs`로 물어본 에이전트에게 알린다. 보내기 직전에 보관 여부를 확인해 보관된 에이전트에는 보내지 않는다.
- 감독 자신의 기기(`list_hosts`의 `self`)에는 metadata가 없다. 사용자가 정한 그 기기의 `work` 값을 lane 기록에 남기고 후보에 넣으며, `serverId`를 생략해 띄운다.
- 감독은 `list_hosts`의 등록 host 중 `metadata.work`에 해당 값이 있는 기기의 `serverId`로 작업자를 띄운다. 사용자가 지정한 기기가 우선하지만, heavy는 그 기기도 역할·저장소 runbook상 허용돼야 한다. 허용된 후보가 없으면 yw-supervisor의 실행 기기 보류 절차를 따른다.
- 배치는 `HOST_WORK`를 고쳐 바꾼다. Infisical 로그인과 읽기 권한이 없는 기기는 건너뛴다. work 밖 metadata가 있는 host도 건너뛴다(Paseo가 metadata 전체를 바꿔 그 키를 되돌릴 수 있다. 조회와 쓰기 사이 경합은 수동 `host update`와 같다). 결과: `~/.local/state/bootstrap/update/host-work`.
- 표에서 행을 지워도 work는 남는다. 원래 값이 있었으면 표에 되돌리고, 없었으면 그 host를 등록한 각 데몬에서 `paseo host update <등록 ID> --remove-meta work` 후 `paseo host inspect`로 확인한다. work 밖 metadata 때문에 자동 갱신이 건너뛴 host도 각 데몬에서 수동으로 맞춘다.

예를 들어 감독 기기의 디스크가 부족하면, 새 worktree가 필요하거나 패키지 설치·전체 빌드를 하는 작업은 기존 배치 기준이 허용하고 디스크 여유가 있는 실행 호스트에 workspace를 만들고 그곳에 작업자를 띄운다. 기존 로컬 체크아웃에서 설치 없이 돌릴 수 있는 단일 테스트 등 가벼운 확인은 배치 기준이 허용하는 범위에서 로컬 작업자에게 맡긴다.

## Tailscale 연결

기기 사이 Paseo 연결은 모두 Tailscale로 한다. relay와 연결 링크(`paseo daemon pair`)는 쓰지 않는다. `paseo` 단계와 자동 갱신(10분마다)이 `scripts/paseo-tailnet.mjs`로 맞춘다.

1. 이 기기 데몬
   - 데몬 비밀번호를 Infisical `bootstrap` 프로젝트 `prod` `/paseo-hosts`의 `PASEO_DAEMON_PASSWORD`와 같게 둔다. 모든 기기가 같은 값을 쓴다. tailnet에 다른 사람 기기가 있어도 비밀번호 없이는 데몬에 붙지 못한다.
   - Tailscale 주소(`<Tailscale IP>:6767`)에서도 접속을 받게 한다. 앱 Settings → 호스트 → Devices의 Tailscale과 같은 설정이다. `127.0.0.1:6767`은 그대로 둔다.
   - relay를 끈다.
2. 다른 기기 등록: tailnet에서 온라인인 Mac마다 Tailscale 주소로 비밀번호를 넣어 붙어 serverId를 읽는다. [배치표](#작업-배치)(`HOST_WORK`)에 있는 기기만 `tcp://<Tailscale IP>:6767?password=…` 연결로 host 등록하고 metadata `work`도 함께 넣는다. 라벨은 배치표의 이름, 없으면 그 Mac의 이름이다. 이미 등록된 기기(예전 연결 링크 등)는 등록 ID와 metadata를 유지한 채 연결만 바꾸고, 같은 기기의 중복 등록은 지운다. 배치표에 없는 기기는 등록하지 않는다. 새 기기는 배치표에 한 줄 넣으면 다음 주기에 모든 기기에 등록된다.
3. Dock: 배치표에서 이 기기의 work에 `ui`가 있는 메인 작업 기기는 Dock을 자동으로 숨기고, 나머지는 화면 공유로 바로 보이게 늘 보이게 한다. 사람이 직접 앉아 다른 기기를 원격으로 다루는 기기(배치표에 없어도 된다)는 `touch ~/.config/bootstrap/dock-autohide`로 표시하면 숨긴다. 이 파일은 저장소에 넣지 않으며, 지우면 다음 주기에 배치표 기준으로 돌아간다.
4. 공용 기기: 이 기기의 work에 `공용`이 있으면 2를 하지 않는다([공용 기기 규칙](../README.md#작업-기기를-paseo-host로-등록-처음-한-번)).

- Tailscale 앱 로그인, Infisical 로그인과 `/paseo-hosts` 읽기 권한, Paseo 앱이 준비되지 않은 기기는 건너뛴다. 결과는 `~/.local/state/bootstrap/update/tailnet`. 비밀번호·주소·serverId는 출력과 기록에 남기지 않는다.
- 다른 기기 데몬에 CLI `--host tcp://<Tailscale IP>:6767`로 붙을 때는 같은 `PASEO_DAEMON_PASSWORD`를 그 명령에만 `PASEO_PASSWORD` 환경변수로 넘긴다. 없으면 `AUTH_REQUIRED`로 거절되고, `--host`의 `?password=`는 CLI가 받지 않는다.
- 휴대폰 앱: Tailscale을 켜고 Settings → Add host → Direct connection에서 Host에 기기의 Tailscale IP, Port `6767`, Use SSL 끔, 데몬 비밀번호를 넣는다 ([Paseo Connectivity](https://paseo.sh/docs/connectivity.md)).
- 비밀번호 교체: Infisical 값을 바꾸면 각 기기가 다음 주기에 자기 데몬 비밀번호를 바꾸고, 예전 비밀번호로 저장된 host 등록(오류 상태)의 연결을 새 값으로 다시 쓴다. 휴대폰 앱은 직접 고친다.
- Tailscale 주소는 기기마다 고정이라 바뀌지 않는다. 기기를 tailnet에서 지웠다 다시 넣어 주소가 바뀌면 다음 주기에 연결을 다시 쓴다.

## 총괄 운영 스킬

작업 대화에서 `yw-supervisor 스킬로 <목표와 완료 조건>을 총괄해줘`라고 요청한다.
감독은 저장소 지침이 이 스킬을 지정한 저장소의 작업에 쓰고, 그 밖의 작업은 기본으로 감독 없이 작업 대화 하나로 진행한다.

감독 복귀는 Better Paseo Tasks의 자식 카드 Open parent를 쓴다.

lane 이름·`tasks.md`·감독 ID·인계·승인·종료는 [감독 계약](skills/yw-supervisor/SKILL.md#시작과-기록)을 따른다. 작업자·리뷰어는 코드 worktree의 `workspaceId`를 명시한다. 도구가 없으면 `./bootstrap.sh --only paseo` 후 새 에이전트를 연다.

여러 감독 세션을 함께 감사할 때는 [yw-chief-supervisor](skills/yw-chief-supervisor/SKILL.md)를 쓴다.

> yw-chief-supervisor 스킬로 여러 감독의 lane 현황과 규칙 준수를 감사해줘. 다른 모델 계열의 독립 검토자와 지적·조치에 합의하고, 소유 감독에게 전달한 조치와 내 결정이 필요한 항목을 보고해줘.

총괄은 진행 중인 다른 lane을 인수·중단·정리하거나 작업자에게 직접 지시하지 않는다. 순찰·재개는 스킬 조건을 따르고 누적 사용자 목표의 완료를 교차 모델로 판정한 세션만 안전 대조 뒤 archive한다. `tasks.md`는 현재 상태, `log.md`는 경과이며 직접 배정한 작업의 소유 기록은 `-chief` 없는 폴더에 따로 둔다. local workspace archive 뒤에도 기록 폴더는 보존한다. 세부 발견·합의·정리·인계는 [총괄 스킬](skills/yw-chief-supervisor/SKILL.md)을 따른다.

Frontend Builder는 새 화면·레이아웃·타이포그래피·모션처럼 시각적 선택이 중요한 작업에 사용한다. API 연결·상태 관리·확정된 디자인의 단순 수정, 보이는 결과를 바꾸지 않는 컴포넌트 교체·라이브러리 이전은 Builder가 기본이다. 시각 작업과 기능 작업은 나누는 것이 유익할 때만 분리하고, 한 작업자로 충분한 작은 작업을 억지로 쪼개지 않는다. 같은 파일을 동시에 수정하지 않도록 독립 worktree 또는 순차 작업으로 배정한다. 디자인 방향이 없으면 작업자가 기존 제품에서 근거를 찾거나 중요한 선택을 질문하게 하고, 불필요한 재디자인은 피한다. UI 완료 근거에는 실제 브라우저에서 확인한 렌더링·반응형·키보드 조작·주요 흐름이 포함되어야 한다.

이 배정은 사용자 선호를 반영한 초기 운영 기준이며, Opus가 모든 프론트엔드에서 Sol보다 우수하다는 비교 결과를 뜻하지 않는다. [Anthropic의 Opus 5.5 가이드](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#frontend-design-defaults)도 구체적인 디자인 방향이 없으면 기본 스타일로 흐른다고 설명한다. 기존 디자인 시스템과 참고 화면을 함께 전달하고 결과로 배정을 조정한다.

## 기기 정리 스킬

이 기기에 쌓인 Paseo 세션·workspace·연결이 끊긴 worktree를 한 번에 정리할 때는 [yw-paseo-cleanup](skills/yw-paseo-cleanup/SKILL.md)을 쓴다.

이 스킬 폴더와 이 절도 [감독 스킬의 변경 창구·교훈 포착 규칙](skills/yw-supervisor/SKILL.md)에 따라 총괄 감독 lane의 PR로 바꾸고, 교훈은 개별 `skill-lesson` 이슈로 접수한다.

> yw-paseo-cleanup 스킬로 이 기기의 Paseo 세션과 workspace를 정리해줘. 실행 중이거나 기다리는 건 남기고, 정리 계획을 먼저 보여줘.

- 스킬 폴더의 `scan.mjs`가 저장 레코드·git·gh·감독 기록을 읽기만 해서 분류 초안을 만든다. 실행 기록은 `${XDG_STATE_HOME:-$HOME/.local/state}/yw-paseo-cleanup/<실행 ID>/`에 남는다.
- status만으로 판단하지 않는다. closed는 끝남이 아니고, 질문·백그라운드·heartbeat를 기다리는 세션도 idle로 보인다. 완료 근거가 확인된 것만 정리 후보가 된다.
- 배치 승인 후보와 항목별 결정을 나눈 계획을 먼저 보여 주고, 승인받은 범위만 실행한다. archive 안전 규칙은 [archive 전 공통 안전 대조](skills/yw-supervisor/SKILL.md#archive-전-공통-안전-대조)를 따른다.
- 감독 lane은 그 감독이나 yw-chief-supervisor가 정리한다. 이 스킬은 lane 밖 잔재와, 명시적 완료 판정이 있고 지금 다른 감독·chief가 관리하지 않는 잔재만 다룬다.

## 설치와 갱신

`paseo` 단계는 먼저 사용자 스킬을 연결하고, `$PASEO_HOME/config.json`(기본 `~/.paseo/config.json`)의 `daemon.agentProfiles`에 없는 프로필만 추가하며, Paseo 도구 제공은 켜고 머지된 워크스페이스 자동 아카이브는 끈다. 이름 또는 ID가 일치하는 기존 프로필과 개인 프로필은 유지한다. 예전 `Cross Reviewer`는 `Deep Reviewer`의 이전 이름으로 인식한다. Paseo 설정이 아직 없어도 스킬은 연결된다.

```sh
./bootstrap.sh --only paseo --dry-run
./bootstrap.sh --only paseo
```

기존 프로필에도 저장소의 최신 모델·모드·추론·notes를 반영하려면 명시적으로 갱신한다. ID·아이콘·색상은 유지하고, 이전 제공자의 기능 설정은 교체한다. 이때 `renames`의 이전 이름을 새 이름으로 바꾸고 `removed`의 프로필을 지운다. `removed` 항목은 모든 기기가 갱신된 뒤 manifest에서 뺀다.

```sh
node scripts/paseo-profiles.mjs --update --dry-run
node scripts/paseo-profiles.mjs --update
```

변경 전 전체 설정을 `~/.local/state/bootstrap/backup/paseo-*/config.json`에 권한 600으로 백업한다(`XDG_STATE_HOME` 지정 시 해당 경로 사용). Paseo CLI가 설정을 검증·저장하고 실행 중인 데몬에 reload한다. 재시작은 하지 않는다. CLI가 `saved; not applied`를 보고하면 다음 데몬 시작 때 적용되며, reload 실패 시 원인을 해결한 뒤 `paseo reload`한다.

자동 갱신([변경 전파](../README.md#변경-전파))은 `agents/paseo-profiles.json`이 바뀐 커밋을 받으면 `--update`까지 실행한다. 그래서 기본값을 고쳐 push하면 모든 기기의 기존 프로필이 함께 바뀐다.

`doctor`는 프로필·도구 설정의 누락·차이를 경고만 하고, 사용자 스킬 연결 누락·충돌은 실패로 표시한다. 스킬만 설치하거나 검사하려면 `node scripts/agent-skills.mjs` 또는 `node scripts/agent-skills.mjs --check`를 쓴다. 자동 갱신을 끈 기기는 기본값을 바꾼 뒤 위 `--update` 명령으로 갱신한다. 모델과 추론 옵션이 해당 기기에서 지원되는지는 Paseo 모델 선택기에서 확인한다.

공식 문서: [프로필](https://paseo.sh/docs/agent-profiles.md), [설정과 reload](https://paseo.sh/docs/configuration.md).

## 플러그인

모든 기기에 설치하는 기본 플러그인과 갱신 정책은 [paseo-plugins.json](paseo-plugins.json)에 있다. 직접 만든 플러그인의 코드·개발·CI는 [01-works/paseo-plugin](https://github.com/01-works/paseo-plugin)에서 관리한다.

| 플러그인 | 기능 | 소스 | 버전 |
|---|---|---|---|
| mac-monitor | 시스템 지표·상위 앱·프로세스 종료·정리 검사 | `github:01-works/paseo-plugin:mac-monitor` | Git 기본 브랜치 최신 커밋 |
| Better Paseo | 채팅 타임라인 재구성, 호스트 전체 에이전트 Tasks 보드 (RoundRedDot 배포) | `roundreddot/better-paseo` (Paseo 레지스트리) | 레지스트리 최신 검토 커밋 |
| ZeroSub | Claude·ChatGPT 구독 계정 선택·한도 도달 시 전환 (Kapybara 배포) | `kapybara-org/zerosub` (Paseo 레지스트리) | 레지스트리 최신 검토 버전 |

agent-list는 Better Paseo로 대체해 은퇴했다(`retired`). Better Paseo의 기능·데이터 흐름은 [paseo-plugin의 안내](https://github.com/01-works/paseo-plugin/blob/main/docs/plugins/better-paseo.md).

### 플러그인 설정

목록 항목의 `settings`에 플러그인의 설정 문서(`settings.<설정 ID>`)별로 맞출 키와 값을 적는다. 적은 키만 맞추고, 적지 않은 키는 앱에서 바꾼 값을 그대로 둔다. 설정은 기기(호스트)마다 데몬에 저장되므로(`~/.paseo/plugin-settings/<플러그인>/<설정 ID>.json`) 이 목록이 모든 기기의 기준이다. 바꾸려면 앱이 아니라 목록을 고친다. 앱에서 바꾼 값은 `doctor`가 경고하고 다음 `paseo` 단계가 되돌린다.

| 플러그인 | 설정 | 값 | 이유 |
|---|---|---|---|
| Better Paseo | `title-generation` | `afterFirstReply: true`, `customModel: true`, `provider: claude`, `model: claude-haiku-5-5`, `disableThinking: true`, `prompt`: 기본 프롬프트에서 언어 문장만 "한국어 대화면 한국어로"로 바꾼 것 | 이름 없이 시작한 대화의 제목을 첫 턴에 만든다. 이미 이름이 있는 대화(감독이 만든 작업자 등)는 바꾸지 않는다. 2026-11-17 실측(대화 4개, 미리보기)에서 Haiku 5.5(추론 off)가 GPT-6-Luna보다 빠르고(평균 4.3초 대 5.3초) 대화 전체 목표를 더 잘 잡았다. 플러그인은 UI 언어를 영어·중국어로만 판정해 한국어 앱을 영어로 보고 기본 프롬프트를 "영어 우선"으로 바꾼다(실측에서 전부 영어 제목). 프롬프트를 바꾸면 그 지시가 언어를 정하므로 한국어를 명시한다 |

- 목록의 소스에서 설치되어 실행 중인 플러그인만 맞춘다. 개발용 폴더 설치와 꺼진 플러그인은 건드리지 않는다. 데몬을 막 켰거나 방금 설치한 플러그인은 실행될 때까지 10초 기다리고, 그래도 실행 중이 아니면 동기화 기록을 남기지 않아 다음 실행에서 다시 맞춘다.
- 앱의 플러그인 설정 화면과 같은 설정 RPC(`settings.<ID>.read`/`write`)를 Paseo 앱의 Node 런타임과 앱에 든 `@getpaseo/client`(`./node`)로 부른다(`scripts/paseo-plugins-settings-client.mjs`, 연결은 `scripts/paseo-app-connect.mjs`). 공개 CLI가 아니어서 Paseo 버전에 따라 깨질 수 있다. 실패하면 저장값을 다시 읽어 실패로 남기므로, 그때는 앱의 플러그인 설정에서 맞추고 스크립트를 고친다. PATH의 `paseo`가 앱 CLI가 아닌 기기(npm 설치)는 맞추지 못하고 알린다.
- 모델 ID는 `paseo provider models <provider>`로 확인한다. 그 기기에 provider가 없거나 모델이 사라지면 설정은 저장되지만 제목 생성이 실패한다(Tasks 카드에 오류 표시).

`paseo` 단계가 하는 일:

- 플러그인 사용(`pluginsEnabled`, 앱의 Enable plugins)이 꺼져 있으면 켠다. bootstrap 기기는 이 목록의 플러그인을 쓰기로 이미 정한 기기로 본다.
- 없는 플러그인을 설치한다. 목록에 있는 플러그인을 기기에서 지우면 다음에 이 단계가 돌 때 다시 설치된다. 빼려면 목록에서 뺀다.
- `ref` 또는 `version`이 `latest`인 플러그인은 초기 설치 시 레지스트리 최신 검토본이나 Git 기본 브랜치의 최신 커밋을 받는다. 설치 뒤 버전 변경은 아래 수동 갱신 절차를 따른다. 저장소에서 버전을 관리할 항목은 `latest` 대신 Git의 커밋 전체 해시 또는 레지스트리의 패키지 버전·커밋 해시를 지정한다.
- 목록에서 빼기만 한 플러그인은 기기에서 지우지 않는다. 모든 기기에서 지우려면 `plugins`에서 빼고 `retired`에 `{ "id", "source" }`로 옮긴다. 그 소스에서 설치된 것만 `paseo plugin remove`로 지우고(플러그인 데이터도 함께 지워진다), 폴더·다른 소스 설치는 유지하고 알린다. 모든 기기가 갱신된 뒤에도 남겨 두면 나중에 맞추는 기기에서도 지운다.
- 맞춘 뒤 목록을 다시 읽어, 버전이 맞지 않거나 이번에 설치·갱신한 플러그인이 실행되지 않으면 실패로 남긴다(자동 갱신 알림·재시도 대상).
- 폴더에서 설치한 플러그인(개발 중)과 다른 소스에서 설치한 플러그인은 그대로 두고 알리기만 한다. 꺼 둔 플러그인도 켜지 않는다.
- 설치·갱신은 실행 중인 데몬이 한다. 데몬이 꺼져 있으면 이 기기에서 마지막으로 맞춘 기록만 본다. 그 뒤 목록이 바뀌었으면 데몬을 잠시 켜서 맞추고 다시 끈다. 기록은 `~/.local/state/bootstrap/paseo-plugins/`.

`doctor`는 설치 누락, 버전 차이, 은퇴한 플러그인의 잔류, 설정 차이, 꺼짐, 실행 안 됨, 다른 소스를 경고한다. 개발 중인 폴더 설치는 표시만 한다.

### 플러그인 갱신

플러그인 코드는 데몬 권한으로 실행된다. 터미널에서 `paseo plugin update --all --check`로 후보 버전과 리뷰 링크를 볼 수 있다. `paseo plugin update zerosub` 또는 `paseo plugin update --all`은 후보를 다시 표시하고 승인한 버전을 적용한다. [Paseo CLI 문서](https://paseo.sh/docs/plugins/reference#cli-reference)

고정된 플러그인만 `node scripts/paseo-plugins.mjs --bump`로 새 버전을 확인하고 목록을 갱신한다. 변경을 bootstrap main에 반영하면 다른 기기에도 적용된다.

### 플러그인 개발

개발 중에는 폴더에서 설치한다. 폴더 설치는 bootstrap이 건드리지 않는다. 절차는 [paseo-plugin의 개발 안내](https://github.com/01-works/paseo-plugin#개발). ZeroSub의 계정 로그인·전환 설정은 [ZeroSub 안내](https://github.com/01-works/paseo-plugin/blob/main/docs/plugins/zerosub.md).

### Paseo 새 버전

노트북은 앱이 스스로 업데이트한다(정식은 36시간에 걸쳐 단계 배포). 앱의 업데이트 확인은 앱 화면이 켜져 있을 때만 돌아서, 앱 없이 데몬만 띄우는 데스크톱은 따로 올린다. `paseo` 단계가 등록한 LaunchAgent(`local.bootstrap.paseo-upgrade`)가 한 시간마다 `./bootstrap.sh paseo-upgrade --auto`를 실행한다 (`scripts/paseo-upgrade.sh`).

- 하루에 한 번 Homebrew cask의 최신 버전과 그 GitHub 릴리스 공개 시각을 확인한다. 공개 시각은 `gh`에 로그인된 토큰으로 받고, 안 되면 로그인 없이 받는다(IP마다 시간당 60회라 같은 IP의 다른 도구와 나눠 쓰다 막힌다). 못 받으면 한 시간 뒤 다시 확인한다. 공개 뒤 36시간(공식 단계 배포 기간)이 지난 버전만 올린다. 이틀 사이에 핫픽스가 이어지는 경우가 있어서다.
- 실행 중(running)인 에이전트가 있으면 올리지 않고 한 시간 뒤 다시 본다. 하루 넘게 못 올리면 한 번 알리고(`doctor`에도 대기로 표시), 한가할 때 터미널에서 `./bootstrap.sh paseo-upgrade --force`로 올린다. `--force`는 36시간 대기와 실행 중 에이전트 확인을 건너뛰고, 진행 중인 작업은 끊긴다.
- `brew upgrade --cask paseo`는 cask 제거 단계에서 데몬을 멈춘다(`paseo daemon stop --force`). 자동 복구는 bootstrap 잠금을 얻을 때까지 쉬고, 업그레이드가 잠금을 가진 채 CLI로 데몬을 띄워 새 버전 응답을 확인한다. 실패하면 옛 버전으로라도 다시 띄우고 실패로 알린다.
- 앱이 스스로 새 버전이 됐는데 데몬이 옛 버전이면 데몬만 멈췄다가 시작한다. `paseo daemon restart`는 supervisor를 바꾸지 않아 버전이 바뀌지 않는다 ([CLI 문서](https://paseo.sh/docs/cli.md)).
- 앱 화면이 켜져 있거나 앱을 Homebrew 밖에서 설치했으면 앱은 앱의 자동 업데이트에 맡기고 데몬 버전만 맞춘다.
- Paseo 에이전트 안에서는 실행하지 않는다. 데몬을 멈추면 그 에이전트도 끝나기 때문이다. 미리 보기는 `--dry-run`. 기록은 `~/.local/state/bootstrap/paseo-upgrade/` (`upgrade.log`, `status`).
- 끄기: `launchctl bootout gui/$(id -u)/local.bootstrap.paseo-upgrade` 후 `~/Library/LaunchAgents/local.bootstrap.paseo-upgrade.plist`를 지운다.

플러그인의 요구 버전(`paseo-plugin.json`의 `requirements.paseo`)은 데몬이 설치·시작·reload 때, 앱이 client 실행 전에 각자 검사해서, 범위를 벗어나면 업데이트된 기기마다 플러그인이 멈춘다.

- 자체 플러그인은 최소 버전만 적고 상한을 두지 않는다. 새 Paseo가 나와도 미리 할 일은 없다.
- paseo-plugin의 [Paseo 새 버전 검사](https://github.com/01-works/paseo-plugin/blob/main/.github/workflows/paseo-next.yml)가 `latest`·`beta` SDK로 조기 경보를 낸다. 정식 전 발견이나 실제 호스트 동작을 보장하지는 않는다. 실패하거나 새 마이너가 나오면 [paseo-plugin의 대응 절차](https://github.com/01-works/paseo-plugin#paseo-새-버전)를 따르고 [플러그인 갱신](#플러그인-갱신) 절차로 수정본을 적용한다.
- 이미 올라간 기기에서 깨지면 상한을 붙인 버전은 그 기기에서 거부되므로 수정본을 배포한다. `doctor`는 데몬 쪽 실행 실패만 경고하고, 앱 화면의 실패는 잡지 못한다.

## 새 기기에서

`paseo` 단계가 설정이 없으면 앱의 첫 실행 화면 대신 공식 CLI로 첫 설정을 하고 데몬을 띄운다: `paseo onboard --no-relay --voice disable`. 고정값은 relay 끔, 음성 기능 끔이다(로컬 음성 모델을 받지 않는다. Infisical이 준비되면 [OpenAI 음성](#infisical에서-직접-api-프로필-가져오기)으로 켠다). 이어서 같은 단계에서 프로필과 Paseo 도구 설정, [Tailscale 연결](#tailscale-연결)까지 끝난다. 기기 사이 연결과 휴대폰 앱은 relay·연결 링크 대신 Tailscale로 붙는다. 데몬 비밀번호를 아는 사람은 그 데몬의 전체 권한(owner)을 받고, 앱은 그 데몬에 host로 등록된 기기도 `via <serverId>` 경유 연결로 추가해 함께 조작하게 한다(사람별 권한 없음). 다른 사람도 연결하는 기기는 README의 공용 기기 규칙을 따른다 ([원격 접속](../macos/system-settings.md#원격-접속)).

macOS에서 `paseo` 단계는 `~/Library/Application Support/Paseo/desktop-settings.json`의 `settings.daemon.keepRunningAfterQuit`와 `migrations.daemonStopOnQuitDefaultApplied`를 `true`로 저장한다. Desktop이 관리하는 데몬도 앱을 닫을 때 계속 실행된다. 실행 중인 앱은 설정을 캐시하므로 파일 변경은 다음 앱 시작부터 적용된다. 현재 앱에서 적용하려면 Settings의 **Keep daemon running after quit**를 켠다. 파일은 `./bootstrap.sh doctor`에서 확인하고 `./bootstrap.sh --only paseo --dry-run`으로 보정 내용을 미리 볼 수 있다. Desktop 앱 업데이트 중에는 Desktop이 관리하는 데몬이 교체될 수 있으므로 에이전트가 한가할 때 한다. [Paseo 배포 모델](https://github.com/getpaseo/paseo/blob/main/docs/architecture.md#deployment-models)

늘 켜두는 기기(배터리 없음)에서 `local.bootstrap.paseo`는 로그인할 때와 60초마다 로컬 데몬 상태를 확인한다. bootstrap 잠금을 얻고 데몬이 멈췄다고 확인된 경우에만 `paseo daemon start`로 독립 데몬을 띄운다. 설치·갱신 중 잠금이 잡혀 있거나 시작에 실패하면 다음 주기에 확인한다. 자동 갱신이나 Paseo 에이전트 안에서 기존 등록 내용이 바뀌면 재등록을 보류한다. 데몬이 멈춘 상태에서 터미널로 `./bootstrap.sh --only paseo`를 실행하면 새 등록을 적용할 수 있다.

데스크톱에서 데몬을 계획적으로 멈출 때는 자동 복구부터 끈다. `launchctl bootout gui/$(id -u)/local.bootstrap.paseo` 후 `~/Library/LaunchAgents/local.bootstrap.paseo.plist`를 지우면 다음 로그인에도 시작하지 않는다. 노트북에는 이 등록을 만들지 않는다. 설치한 스킬이 현재 세션에 보이지 않으면 새 에이전트를 연다.

작업자의 브라우저 작업은 [브라우저 작업](browser.md)의 운영 규칙(Chrome 선택과 인계, 작업자별 owner·창, 탭 반납)을, 네이티브 GUI 작업은 [기기 GUI 작업](computer-use.md)을 따른다. Paseo 작업자의 Computer Use 지원은 확인되지 않았으므로 GUI 작업을 기본으로 배정하지 않는다.
