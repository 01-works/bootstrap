# Orca

여러 기기의 에이전트·workspace를 한 앱에서 다루는 agent IDE ([공식 문서](https://github.com/stablyai/orca/tree/main/docs/site/content/docs)). 에이전트 관리는 Orca로 한다.

## 설치

`Brewfile`의 `tap "stablyai/orca"`와 `cask "stablyai/orca/orca"`로 설치한다. 그냥 `orca` cask는 다른 앱(Plotly)이다. `orca` CLI는 앱 안에 있고 Homebrew가 PATH에 연결한다. macOS에는 앱과 별도인 CLI 설치가 없지만, 서버로 쓰는 기기도 앱 화면을 열 필요는 없다.

처음 실행할 때 Orca가 기기 설정에 다음을 넣는다. Orca 밖에서 실행되면 아무 일도 하지 않는다.

`orca` 단계(`./bootstrap.sh --only orca`)는 `orca skills install --skill orchestration`으로 Orca 기본 `orchestration` 스킬을 설치한다. 이미 있는 다른 스킬은 `--force` 없이 보존하며, 내용은 `orca skills get orchestration`으로 읽는다.

- Claude Code: 쓰고 있는 설정 디렉터리(`CLAUDE_CONFIG_DIR`)의 `settings.json`에 훅과 `statusLine` (원본은 같은 곳의 `settings.json.bak`)
- Codex: `hooks.json` 훅과 `config.toml`의 훅 신뢰 항목 (원본은 `config.toml.bak`)
- Pi: `~/.pi/agent/extensions/orca-*.ts`
- Hermes: `~/.hermes`가 있는 기기(workspace 서버 등)에서는 `~/.hermes/plugins/orca-status`를 넣는다. workspace의 `prep-worker`는 `~/.hermes/plugins`가 비어 있지 않으면 정책 위반으로 서류 준비를 멈추므로, 해당 기기에서는 `rm -rf ~/.hermes/plugins/orca-status && chmod 555 ~/.hermes/plugins`로 재설치를 막아 둔다(Orca는 재시작 시 `EACCES` 경고만 남기고 정상 동작한다).

## 서버 (늘 켜두는 기기)

에이전트를 돌릴 기기는 Remote Orca Server로 둔다. 클라이언트(사람이 보는 기기)를 꺼도 서버의 에이전트는 계속 돈다. 원격 서버 기능은 베타다.

`orca` 단계(`./bootstrap.sh --only orca`, `scripts/steps/64-orca.sh`·`scripts/orca-serve.mjs`)가 늘 켜두는 기기(데스크톱, 전용 `verifier` 포함)에서 아래 1~2단계를 자동으로 맞춘다. Tailscale에 아직 로그인하지 않았으면 수동 작업 대기로 남기고, Tailscale 로그인 후 `./bootstrap.sh --only orca`(또는 `./bootstrap.sh update`)를 실행하면 등록된다. 이미 같은 Tailscale 주소와 `ORCA_TELEMETRY_DISABLED=1`로 등록돼 있으면 서비스를 재시작하지 않는다. `doctor`도 주소와 통계 차단을 확인한다. `ProcessType`만 다르면 plist만 고치고 다음 로그인(서비스 로드)부터 적용한다. 노트북은 클라이언트로 쓰므로 등록하지 않는다.

수동으로 실행하거나 다시 등록할 때의 명령:

1. 로그인할 때 자동으로 뜨는 서비스로 등록한다. 주소는 그 기기의 Tailscale IPv4(`tailscale ip -4`)다.

   ```sh
   orca serve service install --bind <Tailscale 주소> --pairing-address <Tailscale 주소>
   ```

2. 사용 통계 전송을 끈다. 서비스는 앱 설정의 통계 스위치를 따르지 않으므로 LaunchAgent에 환경 변수를 넣고 다시 읽힌다. CPU 부하가 클 때 서버의 우선순위가 낮아져 화면과 명령 응답이 늦어지는 것을 줄이기 위해 `ProcessType`을 `Interactive`로 지정한다. `service install`을 다시 실행하면 두 설정이 지워지므로 그때마다 다시 넣는다(`orca` 단계는 자동으로 유지).

   ```sh
   P=~/Library/LaunchAgents/com.stablyai.orca.serve.plist
   /usr/libexec/PlistBuddy -c 'Add :EnvironmentVariables:ORCA_TELEMETRY_DISABLED string 1' "$P"
   /usr/libexec/PlistBuddy -c 'Add :ProcessType string Interactive' "$P"
   launchctl bootout "gui/$(id -u)/com.stablyai.orca.serve"; launchctl bootstrap "gui/$(id -u)" "$P"
   ```

3. 클라이언트를 서버에 연결한다. 연결 링크(코드)는 한 번만 쓰이고, 서버마다 쓰지 않은 링크는 하나만 유지된다. 링크는 비밀값이라 출력·기록에 남기지 않는다.

   새 클라이언트(노트북 등)는 `scripts/orca-invite.mjs`로 서버 전체에 한 번에 연결한다. Infisical에 로그인돼 있어야 한다.

   ```sh
   # 이미 모든 서버에 연결된 기기에서: 이 기기의 서버와 저장된 원격 서버마다 새 링크를 만들어 Infisical /orca-invite에 둔다
   node scripts/orca-invite.mjs issue
   # 새 클라이언트에서 (하루 안에): 아직 없는 서버만 저장하고, Infisical 값을 지운다
   node scripts/orca-invite.mjs join
   ```

   - 원격 서버의 링크는 issue를 실행한 기기가 그 서버에 연 Orca 터미널에서 만든다. 그래서 그 기기의 연결을 서버에서 해제하면 이 링크로 연결한 클라이언트도 함께 끊긴다. 그때는 issue·join을 다시 한다.
   - issue는 서버마다 `--rotate`로 아직 쓰지 않은 이전 링크를 폐기한다. join은 같은 주소가 이미 저장된 서버와 자기 자신을 건너뛰고, 실패한 서버가 있어도 값을 지우므로 issue부터 다시 한다.
   - join 중 링크가 `orca environment add`의 명령 인자로 잠깐 보인다(CLI가 인자로만 받는다).
   - 연결 코드 안의 서버 주소를 issue·join 양쪽에서 대조한다. join하지 않으면 값이 Infisical에 남으므로(하루가 지나면 join이 쓰지 않고 지운다) 그만둘 때는 `/orca-invite`의 `ORCA_INVITE`를 지운다.
   - 서버 하나만 연결할 때는 서버에서 `orca pair --address <Tailscale 주소>`로 링크를 만들어 클라이언트의 설정 → 원격 Orca 서버 → 서버 추가에 붙여 넣는다.

- 원격 터미널로만 설치한 기기에서는 Orca를 처음 실행하면 프로세스가 CPU를 쓰지 않고 멈춰 `orca` 명령이 끝나지 않을 수 있다. 시스템 로그에는 `ASP: Security policy would not allow process`가 남는다. 사람이 그 기기 화면에 한 번 들어가면 풀리고, 그 뒤로는 화면 없이 쓴다. 격리 표시를 지우거나 다시 설치해도 풀리지 않았다.
- 등록 이름에 그 기기가 맡는 일을 붙여 둔다(예: `<기기> (외주·verifier)`). 작업 종류에 따라 기기를 자동으로 고르지 않고 표시용으로만 쓴다. 이름은 기기 배치표([README](../README.md#새-mac에서)의 `HOST_WORK`)의 work 값을 쓴다.

  | work 값 | 맡는 일 |
  |---|---|
  | `외주` | 외주(고객사 프로젝트). 모든 외주를 기기 한 대에 모은다 |
  | 제품 저장소 값 | 비공개 제품 저장소. 무거운 빌드·전체 테스트는 이 값이 붙은 기기에서 하고, 검증 기기 제한은 그 저장소 runbook을 따른다 |
  | `실험` | 그 밖의 내부 서비스·실험 |
  | `ui` | 사용자가 직접 화면을 보는 메인 기기. UI/UX 변경이나 실제 화면 확인이 완료 조건인 작업은 같은 저장소의 `ui` 기기에서 한다. 저장소 값과 함께 붙인다 |
  | `verifier` | `role add verifier`를 켠 검증 기기([verifier](../README.md#verifier)). 공유 역할이면 함께 붙은 값의 작업도 받는다 |
  | `후순위` | 다른 값과 함께 붙여, 급하지 않은 일(P3급)만 받는다. 급하거나 중요한 일은 `후순위`가 없는 기기에서 한다 |
  | `공용` | 다른 사람도 연결하는 기기. 01 Sites 배치표 등록 대상이 아니다 |

- 디스크가 부족하면 새 worktree·패키지 설치·전체 빌드가 필요한 작업은 배치 기준이 허용하고 디스크 여유가 있는 서버에서 한다.
- 클라이언트의 사이드바 한곳에 모든 서버의 workspace가 기기 표시와 함께 보인다. CLI는 `--environment <이름>`으로 서버를 고른다(`orca worktree list`는 기기별로 나온다).

## 계정과 자동 전환

- Orca는 기기마다 계정을 따로 저장한다. Claude·Codex 계정은 Orca를 쓸 기기(서버 포함)에서 `orca account add --agent claude|codex`로 로그인한다(브라우저 로그인은 사람). 등록하지 않으면 그 기기의 기본 로그인을 쓴다.
- Claude 관리형 계정을 등록할 때는 `Orca.app`을 Claude 래퍼 셸 안에서 띄우지 않고, Finder·Spotlight 또는 `CLAUDE_CONFIG_DIR`·`CLAUDE_SECURESTORAGE_CONFIG_DIR`이 비어 있는 일반 셸에서 실행한다. `CLAUDE_SECURESTORAGE_CONFIG_DIR`이 상속된 상태로 Claude 계정을 추가하면 프로필별 키체인 대신 상속된 경로의 키체인을 덮어써 관리형 계정이 인증 유실(`Sign in again`) 상태가 된다.
- 이미 등록된 Codex 계정을 다시 추가하면(`orca account add --agent codex` 등) 기존 항목을 갱신하지 않고 새 항목으로 중복 등록하며 활성 계정을 즉시 바꾼다. 계정을 전환할 때는 재추가 대신 `orca account select --agent codex --account <id|email|label>`나 UI에서 기존 계정을 고른다.
- 설정 → AI 공급자 계정 → 계정 자동 전환(베타)을 켠다. 사용 통계는 앱의 설정 → 개인정보 및 텔레메트리에서 끈다(서버는 위 2단계). 나머지 설정은 Orca 기본값을 쓴다. 오른쪽 위 기기 선택기로 서버마다 켠다. 공식 문서는 Codex만 적지만 Claude도 동작한다: 한도에 걸린 대화가 다음 계정으로 넘어가 "Continue where you left off" 메시지와 함께 이어진다.
- 상주 운영·조율 역할(예: `Fleet Ops`, `Release Ops`, 필요 시 코디네이터 봇 1개)만 기기에서 Orca bot으로 직접 만든다(봇 설정은 저장소에 두지 않는다). 실행 역할(구현·프론트엔드·리뷰·설계)은 봇으로 만들지 않고 아래 역할표를 기준으로 `orca orchestration worker-start` 일회성 워커로 띄운다.

## 역할별 모델과 워크플로우

별도 프로필 없이 `orca orchestration` 워커에 `--agent`·`--model`·`--effort`를 넘겨 실행한다. Orca 봇·에이전트는 공용 스킬 [yw-model-routing](skills/yw-model-routing/SKILL.md)을 통해 이 표를 참조한다. 역할마다 모델은 하나로 정하고, 리뷰는 구현과 별도 세션에서 진행하며, 대체 모델은 배정한 모델에서 실제로 한도·용량 오류가 났을 때만 쓴다. Frontend Builder·Advanced Builder에 해당하지 않는 구현은 Builder가 맡는다.

| 역할 | 하는 일 | `--agent` / `--model` | `--effort` | 한도·용량 오류 시 대체 |
|---|---|---|---|---|
| 코디네이터 | 작업 분해, 워커 배정, 병합 판단 | `claude` / `claude-opus-5-6` | `medium` | 기다림 |
| Builder | 일반 구현(로직·백엔드 포함), 리뷰 반영, CI, 병합·배포 후속, 에셋 생성(이미지·3D 모델·도트 픽셀 등) | `codex` / `gpt-6.3-astra` | `medium` *(단순 `low`, 복잡 `high`)* | 단순 → `pi` / `gpt-6.3-astra`(`low`) → 같은 사유로 막히면 마지막으로 `pi` / DeepSeek Flash(`low`), 그 밖 → `antigravity` / `gemini-helium` |
| Frontend Builder | UI 구현과 [Orca 내장 브라우저](browser.md)(`orca tab`·`snapshot`) 검증 | `claude` / `claude-opus-5-6` | `medium` | `codex` / `gpt-6.3-astra` |
| Advanced Builder | 고난도 구현, 설계 판단이 필요한 구현, 돈·권한·보안 | `claude` / `claude-opus-5-6` | `medium` *(복잡 `high`)* | 기다림 |
| Explorer | 읽기 전용 조사·탐색(로그 분석·코드 지도·조사) | `codex` / `gpt-6.3-astra` | `medium` | `antigravity` / `gemini-4-neon` |
| Logic Reviewer | 1차 코드·로직·회귀 리뷰(매 회차 새 읽기 전용 세션) | `codex` / `gpt-6.3-astra` | `medium` | `antigravity` / `gemini-4-neon`(Neon 구현은 기다림) |
| Architect / Deep Review | 주요 설계 결정, 중대 지적, 과설계·적대적 심층 리뷰, 규모와 무관한 돈·권한 경계 리뷰 | `claude` / `claude-opus-5-6` | `high` | `antigravity` / `gemini-4-neon`(Neon 구현은 기다림) |
| Scan Reviewer / Cross-check | 타 계열 결함 후보 스캔과 반례·누락 교차검증 | `antigravity` / `gemini-4-neon` | `high` | 생략 가능 |
| Policy Reviewer | 워크플로·정책 변경 리뷰 | `codex` / `gpt-6.3-astra` | `high` | 기다림 |

- **일반 작업:** `Builder` 구현 → `Logic Reviewer` 1차 리뷰 → `Builder` 지적 반영 → PR.
- **읽기 전용 탐색:** `Explorer`가 맡고, 그 결과를 바탕으로 구현은 `Builder` 또는 `Advanced Builder`가 이어 맡는다.
- **UI 포함 작업:** `Frontend Builder` 구현과 Orca 내장 브라우저 확인 → `Logic Reviewer` 로직 리뷰 → 수정 → PR. 완료 근거에는 실제 브라우저에서 확인한 렌더링·반응형·키보드 조작·주요 흐름을 넣는다. 사용자 화면 확인은 01 Sites에 `sites candidate add`로 올리고, 고객 자료는 사용자가 허용한 범위만 올린다. Sites에 연결되지 않은 기기는 연결된 기기의 워커에 맡기고, Sites를 쓸 수 없으면 사용자에게 알리고 영향받는 작업만 보류한다.
- **큰 변경:** `Advanced Builder` 구현 → `Logic Reviewer` 1차 리뷰 → `Architect / Deep Review` 심층 리뷰와 별도 세션 교차검증(`Scan Reviewer / Cross-check`) → 수정 → PR. 워크플로·정책 변경이면 `Policy Reviewer`를 더한다.
- **보안 감사:** 범위를 정한 수동 감사는 [security-audit](security-audit.md) 스킬을 `claude`/`claude-opus-5-6`/`medium`으로만 돌린다. PR마다 붙이지 않는다.
- **후속 회차:** UI가 아닌 리뷰 반영·병합·배포 회차는 원래 구현 워커를 이어 쓰지 않고 역할표에서 다시 고른 워커(보통 Builder)로 새로 띄운다.
- **1차 리뷰:** 매 회차 새 읽기 전용 세션으로 띄우고 사용자 명시 배정이 있으면 그것을 우선한다.
- **코디네이터 봇(선택):** 작업 접수 창구로 상주 봇 1개를 둘 때는 `claude` / `claude-opus-5-6` / `medium`으로 만들고, `SOUL.md`에 직접 구현·리뷰하지 않고 이 역할표대로 `orca orchestration` 워커를 띄우도록 적는다.
- **봇 맥락:** 기본은 무맥락이다. `SOUL.md`에 역할만 적고 프로젝트 정보는 넣지 않으며, [메모리](README.md#메모리)는 쓰지 않는다고 적는다. 맥락이 필요한 기기에서만 그 봇의 `SOUL.md`에 읽을 저장소 지침의 경로를 한 줄 적는다. 내용은 복사하지 않는다.

### 제약과 주의

- 단순 Builder의 Pi 모델은 실행 기기에서 `orca agent models --agent pi --json`으로 확인한다. Astra는 `isDefault`가 참이고 `/gpt-6.3-astra`로 끝나는 전체 ID를 `--model`에 넘긴다. DeepSeek Flash는 `deepseek/deepseek-flash`, OpenRouter만 쓰는 기기에서는 `openrouter/deepseek/deepseek-v4.1-flash`를 쓴다.
- `gemini-4-neon`은 구독 1계정이라 용량이 작다. 스캔·교차검증 결과는 결함 후보로 다룬다.
- 리뷰·스캔은 읽기 전용이다. 권한 확인 없이 도는 워커(예: `antigravity`)에는 지시문에 파일·git 상태를 바꾸지 말라고 적고 끝난 뒤 `git status`로 확인한다. `Scan Reviewer / Cross-check`는 비밀값이 있는 저장소에 쓰지 않는다.
- Fable은 기본 배정과 자동 대체에서 제외한다. 수동 선택은 가능하다.
- 표에 적힌 상황 밖에서 `high`나 심층 리뷰를 쓰지 않는다.

### DeepSeek 가져오기 (Pi)

`Builder` 대체로 `deepseek/deepseek-flash`를 쓸 기기에서 Pi를 설치([TOOLS.md](../TOOLS.md))하고 Infisical `services` 프로젝트 `prod` 환경 `/ai`의 `DEEPSEEK_API_KEY`를 `~/.pi/agent/auth.json`(권한 600)에 등록한다.

```sh
python3 scripts/pi-api-key.py --deepseek
pi update --models
```

- 확인: `pi auth check --provider deepseek`, `orca agent models --agent pi`에 `deepseek/deepseek-flash`가 있는지.

## 에이전트에서 쓸 때 주의

- 결과 확인: `orca agent show`·`read`는 실패를 드러내지 않는다(응답 없이 `done`). `orca agent send`가 준 요청 ID로 `orca agent wait <id>`를 부르면 `outcome: "failure"`가 나온다. `agent launch`의 첫 요청은 요청 ID가 없어 `wait`로 확인할 수 없다.
- 원격 서버에서 Pi는 채팅으로 열리지 않아 `--surface terminal`로 띄운다. 모델은 역할표에 따라 지정한다.
- 채팅 에이전트는 30분 동안 쉬면 멈춘다(대화는 남는다).
- 채팅 이름 분류: 봇이 새로 열거나 처음 맡은 채팅은 `orca chat rename`으로 이름 앞에 🔵 01sw · 🟣 게임(soil 포함) · ⚪ 내부 서비스(01.works·Sites·ws·Porta·Hermes 등) · 🟠 외주 · 🟡 기기·인프라·비용 중 해당 이모지 하나를 붙인다. 탭 색은 CLI로 정할 수 없어 이모지로 대신하며, 애매하면 붙이지 않고 묻는다.

## 플러그인

설치 대상 플러그인 목록은 [orca-plugins.json](orca-plugins.json)에 선언하고, `orca` 단계(`./bootstrap.sh --only orca`, `scripts/orca-plugins.mjs`)가 공통 항목만 확인·설치한다. `doctor`도 공통 항목만 검사한다.

| 플러그인 키 | 출처 / 저장소 | 적용 대상 | 역할 |
|---|---|---|---|
| `mswdev.fleet-monitor` | 마켓플레이스 `mswdev.fleet-monitor` ([mswdev/orca-fleet-monitor](https://github.com/mswdev/orca-fleet-monitor)) | 공통 (전 기기) | 로컬과 페어링된 원격 Orca 서버의 CPU·메모리(Apple Silicon P/E 코어별 부하·실 RAM·스왑·메모리 압력·온도·프로세스)를 오른쪽 사이드바와 하단 상태바에서 실시간 확인 (SSH 불필요, 읽기 전용) |
| `01-works.fleet-jobs` | Git [01-works/orca-fleet-jobs](https://github.com/01-works/orca-fleet-jobs) | 선택 | 로컬과 연결된 원격 기기의 `verifier`·`local-merge-queue`·`bootstrap`·`launchd` 작업을 오른쪽 사이드바와 하단 상태바에서 한눈에 확인 |
| `01-works.hosted-domains` | Git [01-works/orca-hosted-domains](https://github.com/01-works/orca-hosted-domains) | 선택 | 이 Mac에서 Cloudflare Tunnel로 직접 호스팅하는 도메인의 상태와 방문자·트래픽을 모니터링 |

### 선택 설치

- Fleet Monitor는 모든 기기에 설치한다. 원격 기기에도 설치해야 코어별 CPU와 실제 메모리 사용량 등 상세 지표를 볼 수 있다.
- Fleet Jobs는 작업을 확인할 기기에 설치한다. 페어링된 원격 서버의 작업을 조회하려면 해당 서버에 사용할 수 있는 Orca 작업공간과 Node가 필요하다. 서버에도 Fleet Jobs를 설치할 필요는 없다.
- Hosted Domains는 로컬 포트·터널·로그를 확인하거나 장애 알림을 받을 호스팅 기기에 설치한다. ‘다른 기기 터널 포함’을 켜면 같은 Cloudflare 계정에서 구성을 읽을 수 있는 다른 활성 터널의 도메인도 볼 수 있다. 다른 기기의 로컬 포트·로그·장애 알림은 포함되지 않는다.
- 자동 갱신과 `doctor`는 선택 항목의 설치·승인 여부를 검사하지 않는다. 기존 설치와 데이터는 그대로 두며, Cloudflare 설정 파일이나 예전 호스팅 표시 파일이 있어도 설치하지 않는다.

### 설치·승인·업데이트

- **멱등적 동기화:** `orca` 단계가 `orca plugin list --environment local --json`으로 로컬 Orca의 설치 목록을 먼저 확인해 이미 설치된 플러그인은 건너뛴다. `orca` 단계(`scripts/steps/64-orca.sh`) 자체는 `orca` CLI가 설치돼 있지 않으면 기존처럼 실패(`1`, `--dry-run`은 제외)로 알리고, `scripts/orca-plugins.mjs`는 단독 실행 시 `orca` CLI가 없거나 Orca 런타임이 꺼져 있는 환경에서 전체 bootstrap을 실패시키지 않고 안내 후 안전하게 건너뛴다.
- **`trusted-worker` 권한 승인:** 세 플러그인 모두 코드를 실행하는 `trusted-worker` 플러그인이다. `orca plugin install`은 승인 없이 설치할 때 종료 코드 `3`(`approval_required` 또는 `approval_stale`)으로 멈추고 요청 권한(`grants`: 실행 수준·권한·기여 항목)·저장소·`--approve <fingerprint>` 명령을 출력한다. `bootstrap`은 코드 실행 플러그인을 자동 승인하지 않고 수동 작업 대기(`2`)로 남긴다. 권한을 확인한 뒤 안내된 `--approve <fingerprint>` 명령을 직접 실행한다(또는 `node scripts/orca-plugins.mjs --approve <플러그인 키>=<fingerprint>`로 공통 항목과 지정한 항목을 함께 확인·설치한다).
- **수동 설치:** 첫 명령에서 권한과 fingerprint를 확인하고, 출력된 `--approve <fingerprint>` 포함 명령을 다시 실행한다.

  ```sh
  # 공통 (전 기기)
  orca plugin install mswdev.fleet-monitor --environment local

  # 선택 (필요한 항목만 실행)
  orca plugin install https://github.com/01-works/orca-fleet-jobs --environment local
  orca plugin install https://github.com/01-works/orca-hosted-domains --environment local
  ```

- **업데이트·재활성화:** 권한이 늘어나지 않은 업데이트는 `orca plugin update`가 기존 승인을 유지하고, 권한이 늘어나거나 비활성화된 플러그인을 다시 켤 때는 `--approve <fingerprint>`가 필요하다.

  ```sh
  orca plugin update --all --environment local
  orca plugin enable <플러그인 키> --environment local   # 필요 시 --approve <fingerprint>
  ```

- 원격 서버에 Fleet Monitor를 직접 설치할 때는 `--environment`를 붙인다:

  ```sh
  orca plugin install mswdev.fleet-monitor --environment '<서버 이름>'
  ```

- `Fleet Jobs`는 원격 기기의 `launchd`·상태 수집에 이미 연결된 Remote Orca Server(홈 폴더가 `repo add --kind folder`로 등록되어 있어야 함)와 기존 읽기 전용 `verifier-logs` SSH를 사용한다.
- 오류 자동 복구·Draft PR 제안이 필요하면 메인 기기에서 Orca bot(예: `Fleet Ops`)을 직접 만들어 연결한다(봇 설정은 저장소에 두지 않는다).
