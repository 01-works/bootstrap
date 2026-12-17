# 기기 GUI 작업 (Computer Use)

CLI·API·MCP로 처리할 수 있으면 그것을 우선한다. macOS 시스템 설정 작업(`pmset`, `defaults`, `networksetup`, `systemsetup` 등)도 GUI를 열기 전에 CLI 가능 여부부터 확인한다. 웹 작업은 [Browser Use](browser.md)를 쓴다. 그 밖의 네이티브 GUI는 `orca computer` CLI를 우선 쓰고, 쓸 수 없으면 아래 제품별 Computer Use를 쓴다.

앱·CLI 설치는 bootstrap이 하지만, Computer Use 활성화·OS 권한·앱 접근 승인은 기기마다 직접 한다. bootstrap·doctor 통과가 GUI 작업 준비 완료를 뜻하지 않는다.

## 제품과 실행 환경

공식 문서 및 로컬 CLI 기준 지원 조건이다(확인일 2026-12-17).

| 제품 / 실행 환경 | 경로와 조건 | macOS 권한·승인 대상 |
|---|---|---|
| Orca CLI (`orca computer`) | 로컬·원격 페어링 서버(`--environment <이름>`) 모두 지원. 무인·에이전트 실행 기본 경로 | `Orca Computer Use`: 화면 기록·손쉬운 사용(`orca computer permissions --json`으로 확인) |
| Claude Code / 대화형 CLI | macOS, Pro/Max, claude.ai 인증. 내장 `computer-use` MCP를 프로젝트별로 활성화. `-p` 비대화형은 지원하지 않음 ([공식](https://code.claude.com/docs/en/computer-use)) | CLI를 실행하는 터미널 앱: 화면 기록·손쉬운 사용 |
| Claude 앱 / Cowork·데스크톱 Claude Code | 앱에서 Computer use 활성화, Pro/Max ([공식](https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork)) | Claude 앱이 요청하는 권한; 대상 앱 접근 승인은 별도 |
| ChatGPT 앱 / Work·Codex | 지원 지역에서 Computer Use 플러그인 활성화 ([공식](https://learn.chatgpt.com/docs/computer-use)) | `Codex Computer Use`: 화면 기록·손쉬운 사용; 앱 접근 승인은 별도 |
| Codex CLI / 터미널 | 공식 문서에 CLI 지원이 명시되어 있지 않음. 실제 노출된 도구로 확인 | 미확인 |
| Paseo 작업자 | 내장 Computer Use 없음. Orca가 설치된 기기라면 `orca computer`를 쓰고, 없으면 위의 대화형 CLI·앱 경로를 안내 | 실행 경로 확인 전 가정하지 않음 |

## Orca Computer Use (기본·빠른 실행)

- **원격 실행 원칙**: 페어링된 원격 Orca 서버라면 로컬에서 `orca computer --environment <서버이름> ...`로 직접 호출하거나, 대상 기기 에이전트에 위임한다. 원격 터미널 `send-keys + sleep + capture`로 한 줄씩 중계하지 않는다(불가피할 때도 SSH 직접 실행이나 스크립트 일괄 실행을 쓴다).
- **조회·대기**:
  - `orca computer list-apps` / `list-windows --app <이름|bundle|pid:N>`
  - `orca computer get-app-state --app <app> --session <id> [--query <텍스트> | --element-index <n>] [--no-screenshot]`
  - `orca computer wait --app <app> (--text <텍스트> | --enabled <텍스트> | --window-title <텍스트>) [--timeout <ms>]`
- **조작**:
  - `orca computer click --app <app> (--element-index <n> | --x <x> --y <y>) [--click-count <n>] [--mouse-button <left|right|middle>] [--modifiers <chord>]`
  - `orca computer set-value --app <app> --element-index <n> (--value <텍스트> | --value-stdin)`
  - `orca computer press-key --app <app> --key <Return|Escape|Tab|Space|Up|Down|Left|Right|...>`
  - 그 밖에 `type-text`, `paste-text`, `hotkey`, `scroll`, `drag`, `perform-secondary-action --element-index <n> --action <이름>`
- **속도·턴 수 절약**:
  - 접근성 트리만으로 충분하면 `--no-screenshot`과 `--query`/`--element-index`를 붙여 출력과 지연을 줄인다.
  - 시각 확인이 필요할 때만 스크린샷을 찍고, `--screenshot-format jpeg --screenshot-scale 1 --screenshot-max-edge 1280`으로 크기를 줄인다.
  - 화면 전환 대기는 임의 `sleep` 대신 `orca computer wait`를 쓴다.
  - `--restore-window`는 대상 창을 앞으로 끌어와 사용자 화면을 가로채므로, 사람이 쓰는 기기에서는 먼저 알린다.
- **접근성 실패 시 빠른 전환**: macOS `시스템 설정` 같은 SwiftUI UI에서 `set-value`가 `not settable`이거나 접근성 `click`이 `suspected noop`을 돌려주면 같은 시도를 반복하지 말고 바로 좌표 클릭(`--x --y`), `perform-secondary-action`, 또는 키보드(`Tab`·`Space`·방향키·`Return`)로 전환한다.

## 늘 켜두는 기기 (맥미니 등)

설치는 bootstrap이 하고(Claude 앱, ChatGPT 앱), 활성화와 권한은 처음 한 번 손으로 한다. macOS가 화면 기록·손쉬운 사용 권한을 프로그램이 스스로 허용하지 못하게 막고, 각 앱의 켜기 스위치도 공식 설정 명령이 없기 때문이다. doctor가 마지막에 이 항목을 "직접 확인할 것"으로 보여 준다.

- Claude 앱: 설정 > 이 컴퓨터에서 Computer use 켜기. 원격에서 Dispatch로 시킬 때 이 경로를 쓴다.
- ChatGPT 앱: Plugins > Computer Use 설치·활성화.
- 시스템 설정 > 개인정보 보호 및 보안 > 손쉬운 사용·화면 녹음에서 Claude와 Codex Computer Use, Orca 서버라면 `Orca Computer Use`를 허용(`orca computer permissions --json`으로 확인).

무인으로 조작할 기기는 화면이 잠기면 안 된다. 잠긴 동안 `orca computer`는 `screen_locked`로 멈춘다. 디스플레이가 꺼지는 것은 괜찮다(꺼진 상태에서 동작 확인). 시스템 설정 > 잠금 화면 > "화면 보호기 시작 후 또는 디스플레이가 꺼진 후 암호 요구"를 "안 함"으로 둔다. 명령(`sysadminctl -screenLock off`)도 사용자 암호를 물어서 사람이 바꾼다. 사람이 직접 잠근 화면은 사람이 다시 풀어야 하고, 노트북은 덮개를 닫거나 배터리로 잠들면 멈춘다.

Claude Code CLI의 Computer Use는 대화형 세션에서만 동작하고 프로젝트마다 `/mcp`로 켜며 세션마다 앱 접근을 승인해야 해서, Paseo 작업자 같은 무인 실행에는 쓰지 않는다.

## 수동 활성화

### Claude Code 대화형 CLI

1. `claude` 대화형 세션에서 `/mcp` → `computer-use` → Enable. 프로젝트별 상태다.
2. 사용자가 시스템 설정 > 개인정보 보호 및 보안에서 해당 **터미널 앱**의 화면 기록·손쉬운 사용 권한을 켠다. 화면 기록 반영에 재시작이 필요하면 진행 중인 세션 소유자와 조율한다.
3. 대상 앱 접근은 세션마다 사용자가 승인한다. 세션 잠금은 세션이 끝날 때까지 유지될 수 있으므로 소유자와 전환 순서를 정한다.

### Claude 앱

1. 앱 설정에서 Computer use를 켠다(현재 도움말: Settings → General → Enable computer use. 버전에 따라 메뉴가 다를 수 있다).
2. 사용자가 앱이 요청하는 OS 권한과 대상 앱 접근을 확인한다. CLI의 터미널 권한과는 별개다.

### ChatGPT Work·Codex 앱

1. ChatGPT 앱에서 Work 또는 Codex를 고르고 Plugins → Computer Use를 설치·활성화한다(server와 skill 토글).
2. 사용자가 `Codex Computer Use`의 화면 기록·손쉬운 사용 권한과 Settings → Computer use의 대상 앱 접근을 확인한다.
3. `@Computer` 또는 대상 앱을 명시해 요청한다. 제공자 전용 공식 스킬은 다른 제공자에 복제하지 않는다.

## 조작 순서와 권한

- 담당자가 기기·대상 앱/창·소유자·조작 순서를 정한다. 같은 앱을 브라우저 도구와 GUI 도구가 동시에 조작하지 않게 하고, 사용자 조작과 겹치면 멈추고 조율한다.
- 제품별 세션 잠금은 OS 화면 잠금이나 도구 간 배타 제어를 보장하지 않는다.
- Chrome Allow·macOS 권한·앱 접근 승인 등 도구 자신의 권한을 GUI로 대신 승인하지 않는다. 필요하면 사용자에게 절차를 안내한다.
- 설치, 활성화·권한 설정, 실제 동작 확인을 구분해 보고한다.

## 저장소에 넣지 않는 기기 상태

다음은 각 기기에서 제품이 관리하게 두고, 저장소·seed·지침에 복사하지 않는다.

- macOS TCC 권한과 앱 접근 승인 목록
- 프로젝트별 MCP 활성화 상태, 앱이 생성한 config 항목·`notify` 명령·내부 경로 ([Codex 설정](codex.md#configtoml을-링크하지-않는-이유))
- 실행 중 PID·target·socket·임시 runtime·CDP endpoint
