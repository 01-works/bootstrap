# Browser Use (예비)

기본은 Orca 내장 브라우저다. [브라우저 작업](browser.md)에서 정한 예외에만 uv의 [Browser Use CLI](https://docs.browser-use.com/open-source/browser-use-cli)를 쓴다(ChatGPT Browser와 구분). 쓸 때는 공식 `browser-use` 스킬과 함께 이 문서 처음부터 ‘운영 규칙’ 끝까지 읽고, 개인 Chrome이면 ‘개인 Chrome 사용’ 전체도 읽는다. 이 문서가 공식 스킬보다 우선한다.

## 두 개의 Chrome

- 비인증·테스트 계정 작업은 개인 탭과 분리된 Google Chrome Beta(`http://127.0.0.1:9333`)에서 한다. 로컬에서 승인 없이 제어하므로 전용 프로필 `${XDG_DATA_HOME:-~/.local/share}/bootstrap/agent-chrome`과 기본 context에는 로그인 상태를 남기지 않는다. 로그인은 에이전트가 테스트용으로 만들었거나 테스트 전용으로 지정된 계정(로컬·staging·sandbox, 테스트 tenant, 테스트 결제 모드)만 작업마다 [별도 context](#별도-context)에서 한다. 비밀번호는 비밀 저장소나 실행 중 생성값에서 읽고 Chrome에 저장하거나 출력·로그·기록에 남기지 않는다.
- 사용자가 개인 Chrome을 쓰라고 한 작업만 [개인 Chrome](#개인-chrome-사용)의 기존 로그인과 사용자 Allow 승인을 쓴다.

## 운영 규칙

### 탭 owner

공유 daemon은 `BH_OWNER`별로 탭·current tab을 기억한다. 모든 호출에 작업별로 같은 고유 값(세션별 고유 이름)을 쓴다. 동시 하위 작업은 부모가 지정한 `<부모 값>-<접미사>`를 쓴다. 아래 예시의 `<세션 고유 이름>`은 실행 전에 실제 값(예: `fix-login-a1b2`)으로 바꾸고, 같은 작업의 모든 호출에 그대로 쓴다.

생략 시 부모 탭 오조작, 경고·닫기·반납 거부가 생긴다. 타 owner는 URL·제목이 숨겨지며 전환·닫기·활성화가 막힌다(`tab-taken`).

- 에이전트 Chrome에서는 `BU_NAME`과 공유 daemon의 `--reload`를 쓰지 않는다.
- `capture_screenshot()`에는 작업별 경로를 준다. 기본 `shot.png`는 다른 작업과 겹친다.

### 작업 창

- 첫 페이지와 추가 페이지는 포커스를 뺏지 않는 별도 창으로 열고 target ID를 기록한다. 뒤쪽 탭은 hidden이라 플래그와 무관하게 `requestAnimationFrame`·지연 렌더링이 멈출 수 있다.

  ```sh
  BH_OWNER="<세션 고유 이름>" browser-use <<'PY'
  tid = cdp("Target.createTarget", url="about:blank", newWindow=True, background=True)["targetId"]
  switch_tab(tid)
  goto_url("https://example.com"); wait_for_load()
  print(tid)
  PY
  ```

- 다음 호출은 current tab을 재사용한다. owner가 없는 탭도 조작 가능하므로 직접 연 target만 전환·이동·닫는다. 에이전트 Chrome의 `activate_tab`은 사용자가 요청한 작업 탭에만 쓴다.
- 종료 시 직접 연 창마다 `close_tab(tid)`를 시도하고, 이미 닫힌 창이 있어도 마지막에 `release_tabs()`한다. `release_tabs()`는 `new_tab()` 탭만 닫고 CDP 창은 남긴다. 사람만 할 수 있는 인증·동의 인계는 [개인 Chrome](#개인-chrome-사용)에 둔다. 예정된 후속 작업 창은 유지하고 owner와 창을 보고한다.
- 미호출 30분(`BH_OWNER_IDLE`) 후 다른 owner가 모든 탭을 가져갈 수 있다. 이때 current tab 외에는 반납되고 current tab은 24시간(`BH_OWNER_FORGET`) 뒤 반납된다. 유휴 반납은 창을 닫지 않는다.

### 공유 상태

- 페이지·쿠키·저장소·응답의 토큰·키·세션 값은 로컬 출력 포함 어디에도 남기지 않는다. 존재·노출 여부만 기록하고 노출 시 재발급 또는 세션 무효화·재로그인을 권한다.
- 프로필 상태는 공유된다. 같은 origin 삭제·기본 context 설정 변경은 먼저 조율한다. 전역 삭제(`Network.clearBrowserCookies`, `Storage.clearCookies` 등)는 금지한다. 자기 작업만 URL·도메인을 지정한 `Network.deleteCookies`나 `Storage.clearDataForOrigin`으로 지운다.
- 다운로드·권한 등 전역 설정(`Browser.setDownloadBehavior`, 대상 없는 `Browser.grantPermissions`·`Browser.resetPermissions` 등)은 별도 context로 한정한다. 쿠키·저장소 격리도 같은 방법을 쓰고, 작업이 끝나거나 중단되면 그 context를 dispose한다. 격리 전 [별도 context](#별도-context)를 확인한다.
- 복구 시도 전에 [실패와 복구](#실패와-복구)를 읽는다. timeout은 취소를 보장하지 않는다. 결과 불명 명령 재실행, 실행 중인 Chrome 강제 종료·재시작, 임의 연결 전환은 금지한다.
- `mac-approve` 등 자동 승인·접근성 권한 추가·보안 완화는 어떤 방식으로도 금지한다. 승인을 피하려고 `BH_OWNER`를 빼지 않는다.

## 개인 Chrome 사용

사용자가 요청한 작업에만 개인 Chrome의 [선택한 프로필](#chrome-프로필-선택과-확인)을 쓴다. 넘길 화면은 이 프로필의 작업 탭에서 열고, `activate_tab`으로 화면 맨 앞에 띄운 채 넘긴다.

- 처음 한 번: 사용자가 개인 Chrome 주소창에 `chrome://inspect/#remote-debugging`을 열고 원격 디버깅 허용을 켠다. 켠 상태는 유지된다. 에이전트가 대신 켜지 않는다.
- 에이전트 Chrome의 기본 연결과 섞이지 않게 이름 있는 daemon `personal`을 쓰고, 개인 Chrome이 연 포트에 `BU_CDP_WS`로 바로 붙는다. 포트는 아래 첫 명령으로 찾는다. 보통 9222지만 충돌하면 Chrome이 다른 포트를 고른다. 출력이 없으면 원격 디버깅이 꺼진 것이므로 사용자에게 위의 허용을 요청한다. `Google Chrome`이 아닌 프로그램의 포트로는 붙지 않는다. 모든 호출에 같은 접두어를 쓴다.

  ```sh
  lsof -nP -iTCP -sTCP:LISTEN -Fcn | awk '/^c/{c=substr($0,2)} /^n/ && c=="Google Chrome"{sub(/^n/,""); print}'   # 예: 127.0.0.1:9222
  BU_CDP_URL= BU_CDP_WS=ws://127.0.0.1:9222/devtools/browser BU_NAME=personal BH_NAMED_LOCAL_DAEMON=1 BH_OWNER="<세션 고유 이름>" browser-use <<'PY'
  print(page_info())
  PY
  ```

- 주소를 직접 주면 browser-harness가 Chrome 데이터 폴더의 `DevToolsActivePort`를 읽지 않는다. macOS가 에이전트 실행 주체의 이 폴더 접근을 막으면 browser-harness는 '원격 디버깅 꺼짐'으로 오진하고 임시 Chromium을 띄운다. 이 차단은 실행 주체를 바꿔 가며 두 기기에서 반복됐다(2026-12-11~17).
- 개인 Chrome에서는 daemon을 하나 연결할 때마다 사용자가 Allow를 승인해야 한다. 그래서 `personal` daemon은 하나만 두고, 여러 에이전트가 각자의 `BH_OWNER`와 own 창으로 동시에 쓴다. 주소로 붙은 daemon은 쉬어도 내려가지 않는다. 그래서 한 번 승인하면 Chrome이나 daemon이 끝날 때까지 다른 에이전트도 추가 Allow 없이 쓴다. 순번·반납을 기다리지 않고, 같은 사이트의 로그인 상태를 바꾸는 작업처럼 실제로 겹칠 때만 조율한다. 이미 떠 있으면 새로 연결하지 않고 그대로 쓴다(`BH_REQUIRE_EXISTING_DAEMON=1`을 붙이면 새 연결·Allow 없이 기존 daemon만 쓴다).
- `browser-mismatch`에서 기존 `personal`이 `local`로 나오면 주소 없이 연결한 이전 방식의 daemon이다. 같은 개인 Chrome이므로 끊지 않는다. 그 daemon이 끝날 때까지는 `BU_CDP_WS`를 빼고 `BH_REQUIRE_EXISTING_DAEMON=1`을 붙여 쓴다.
- 새로 연결하기 전에 Allow 창이 곧 뜬다고 사용자에게 알린다. 에이전트가 대신 누르지 않는다. 주소로 붙을 때는 승인 대기가 약 10초뿐이다(websockets 기본 연결 제한). 그 안에 못 누르면 `CDP WS handshake failed`로 끝난다. 이때는 남은 승인 창을 닫아 달라고 하고, 바로 누를 준비를 부탁한 뒤 한 번만 다시 연결한다. 개인 Chrome을 강제 종료·재실행하지 않는다.
- 사용자 탭은 탐색·이동·닫기·자동 전면 전환하지 않는다. 작업이 끝나면 확인용으로 만든 own 탭만 닫는다. `BU_NAME=personal BH_NAMED_LOCAL_DAEMON=1 browser-use --reload`는 모든 에이전트의 연결을 끊고 다음 연결에 Allow가 다시 필요하다. 그래서 다른 에이전트가 쓰지 않고 사용자가 연결을 끊으라고 할 때만 한다.

### Chrome 프로필 선택과 확인

개인 Chrome에서 로그인 상태가 필요하거나 사용자가 프로필을 지정한 경우에 적용한다.

- 우선순위는 **이번 작업에 명시한 프로필 → 기기별 기본값**이다. 둘 다 없으면 확인한다. 현재 연결이나 Chrome의 최근 사용 기록을 기본값으로 삼지 않는다.
- 기본값은 `${XDG_CONFIG_HOME:-$HOME/.config}/bootstrap/browser-profile.json`에 둔다. 필수 문자열은 `user_data_dir`(Chrome 사용자 데이터 폴더의 절대 경로), `profile_directory`(그 아래 프로필 폴더 이름), 선택 값은 `display_name`이다. 표시명은 바뀔 수 있으므로 경로로 식별한다.
- "이 프로필을 기본으로 해줘"처럼 명시적으로 요청받았을 때만 경로를 확인하고 파일을 저장한다. "이번에는 이 프로필로"는 이번 작업에만 적용한다. 모호하면 영구 변경으로 해석하지 않는다.
- 파일이 없거나 읽기·경로 확인에 실패하면 추측하지 않고 보고한다. bootstrap은 이 파일을 만들거나 검사하지 않는다. 인증 정보·endpoint·PID·target은 넣지 않는다. 이 파일은 에이전트가 읽는 선호이며 Browser Use가 자동 적용하지 않는다.

확인과 전환:

1. Chrome `Local State`의 프로필 목록은 후보 이름·폴더 확인에만 쓴다. macOS가 막아 읽을 수 없으면 연결한 own 탭에서 `chrome://profile-internals/`를 읽는다. `last_used`나 탭 목록은 작업 탭의 프로필 증거가 아니다.
2. 새 own 탭에서 `chrome://version/`의 프로필 경로를 읽어 선택한 `user_data_dir/profile_directory`와 대조한 뒤, **같은 탭**에서 작업 URL로 이동한다. 다른 탭에서 읽은 값으로 기존 탭의 프로필을 추정하지 않는다.
3. 일치하지 않거나 확인할 수 없으면 그 프로필에 의존하는 작업을 멈추고 보고한다. 사용자와 실제 전환을 조율한 뒤 다시 대조한다. 창 선택이나 프로필 이름 지정만으로 연결 대상이 바뀌었다고 보지 않는다.
4. 프로필을 확인한 뒤 사이트의 로그인 상태를 확인한다. 개인 프로필의 로그인·로그아웃을 바꾸기 전에 사용자와 조율하고, 비밀번호·MFA·동의가 필요하면 화면을 넘긴다.

## Claude Code 명령 권한

`Bash(browser-use:*)`는 파일·셸·네트워크에 접근하는 stdin Python까지 허용한다. `Bash(browser-use mac-approve:*)` deny는 해당 명령만 막는다. [Claude 권한](https://code.claude.com/docs/en/permissions)상 안전 목록 밖 환경변수 접두어는 allow와 일치하지 않아 매번 확인할 수 있다(`bypassPermissions` 제외).

## 별도 context

```python
# disposeOnDetach: daemon이 내려가면 context와 그 창도 함께 사라진다. daemon은 같이 쓰므로 끝나면 직접 정리한다.
ctx = cdp("Target.createBrowserContext", disposeOnDetach=True)["browserContextId"]
tid = cdp("Target.createTarget", url="about:blank", browserContextId=ctx, newWindow=True, background=True)["targetId"]
switch_tab(tid)
# ... 작업이 끝나거나 중단되면 반드시: cdp("Target.disposeBrowserContext", browserContextId=ctx)
```

## 실패와 복구

- `curl -fsS http://127.0.0.1:9333/json/version` 실패 시 `launchctl kickstart gui/$(id -u)/local.bootstrap.agent-chrome` 한 번 후 재확인한다.
- `daemon-outdated`는 [이전 구성](#이전-구성을-쓰던-기기)의 갱신 조건을 확인한다. `tab-closed`면 같은 context에 새 창을 연다. CDP 단절 시 daemon은 자동 종료되고 다음 호출에서 owner·탭 정보를 유지하며 재시작한다. 사라진 자기 창만 다시 연다.
- 개인 Chrome 작업에서 '원격 디버깅 꺼짐'·`DevToolsActivePort not found`·임시 Chromium이 나오면 `BU_CDP_WS` 없이 호출한 것이다. [개인 Chrome 사용](#개인-chrome-사용)의 접두어로 다시 호출한다. 임시 Chromium은 별도 daemon(`personal-chromium`)이라 공유 연결에 끼어들지 않는다. 이를 닫는 `--reload`는 공유 `personal`도 끊으므로 다른 에이전트가 쓰지 않을 때만 한다. 체크박스는 `Google Chrome`이 듣는 포트가 없을 때만 요청한다. macOS 파일 접근 권한 변경이나 Chrome 데이터 파일을 복사하는 우회는 하지 않는다.
- daemon 무응답·한 번의 복구 실패 시 원인과 미확인 항목을 보고한다. 재연결 반복·공유 daemon 재시작·다른 daemon/개인 Chrome/cloud로 임의 전환하지 않는다.

## 설치와 확인

```sh
./bootstrap.sh --only homebrew,browser
node scripts/browser-use-setup.mjs --check
node scripts/launch-agents.mjs --check --only agent-chrome --desktop   # 지정하지 않은 노트북은 --laptop
```

- uv는 Apple Silicon에서는 Brewfile, Intel에서는 `homebrew` 단계의 공식 바이너리 설치기로 준비한다 (`~/.local/bin`, 기존 CLI·셸 설정 유지).
- Browser Use가 없을 때만 `uv tool install --python 3.12 browser-use`로 설치한다. Intel Mac은 `--with 'cryptography<51'`을 붙인다. cryptography 51부터 x86_64 휠이 없어 OpenSSL 소스 빌드로 실패하기 때문이다. 이 고정은 uv에 기록되어 이후 `uv tool upgrade`에도 유지된다. 기존 CLI는 갱신하지 않는다. 다만 browser-harness가 0.1.16 미만이면(`browser-use --version`) [탭 owner](#탭-owner) 격리가 없으므로 설치·doctor가 실패로 알린다. ([공식 CLI](https://docs.browser-use.com/open-source/browser-use-cli))
- 공식 스킬(`browser-use skill` 출력)을 Codex용 `~/.agents/skills/browser-use`와 Claude용 `~/.claude/skills/browser-use`에 둔다. 다른 내용의 같은 이름 스킬이 있으면 덮어쓰지 않고 중단한다. Codex 이전 경로 `~/.codex/skills/browser-use`가 있으면 중복으로 보이므로 중단한다. 내용을 확인하고 지우거나 `~/.agents/skills`로 옮긴다.
- **에이전트 Chrome**: LaunchAgent `local.bootstrap.agent-chrome`으로 등록한다. 늘 켜두는 기기(데스크톱, [지정한 노트북](../macos/system-settings.md#늘-켜두는-노트북))는 로그인할 때 시작하고 비정상 종료 시 다시 띄운다. 노트북은 필요할 때 시작한다. 시작 명령은 `launchctl kickstart gui/$(id -u)/local.bootstrap.agent-chrome`. 자동 시작을 없애려면 `launchctl bootout gui/$(id -u)/local.bootstrap.agent-chrome` 후 `~/Library/LaunchAgents/local.bootstrap.agent-chrome.plist`를 지운다(doctor는 실패로 표시한다).
- **실행 플래그**: `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling`을 붙인다. 에이전트마다 창을 따로 쓰면 창이 서로 겹치기 때문이다. 플래그 없이 측정했을 때, 다른 창 뒤에 가려진 창은 1~2초 뒤 hidden으로 바뀌어 `requestAnimationFrame`이 멈췄다. 백그라운드 탭의 10ms 타이머는 초당 2회로 줄었다. 플래그를 넣고 같은 창 3개를 겹쳐 띄우자 모두 visible로 60fps를 유지했고 백그라운드 탭 타이머도 정상이었다. 다만 백그라운드 탭의 `requestAnimationFrame`은 플래그가 있어도 돌지 않는다. 2026-12-01, Chrome Beta 159에서 측정했다.
- **창 숨기기(선택, 수동)**: 에이전트 창이 작업 화면을 가리면 Chrome Beta를 다른 데스크탑(Space)에 둔다.
  - Mission Control에서 주 디스플레이에 데스크탑을 하나 추가하고, 그 데스크탑에서 Dock의 Chrome Beta 아이콘 → 옵션 → 할당 대상 "이 데스크탑"을 고른다. 데스크탑이 하나뿐이면 할당 메뉴가 나오지 않는다. 보조 모니터의 데스크탑은 늘 보이므로 숨김 대상이 아니다.
  - 에이전트가 창을 열 때 화면이 그 데스크탑으로 넘어가면 `defaults write com.apple.dock workspaces-auto-swoosh -bool false && killall Dock`으로 앱 전환 시 Space 이동을 끈다(모든 앱에 적용된다).
  - 다른 데스크탑에 있는 창도 visible로 약 60fps를 유지했고 스크린샷도 정상이었다(2026-12-09 측정).
- **기본 연결**: Browser Use의 `.env`(`~/.config/browser-harness/agent-workspace/.env`)에 `BU_CDP_URL=http://127.0.0.1:9333`을 넣는다. 그래서 별도 설정 없이 실행하면 에이전트 Chrome에 연결된다. 같은 파일의 다른 값은 보존하고, 다른 `BU_CDP_URL`이 있으면 덮어쓰지 않는다.
- **개인 Chrome**: bootstrap은 건드리지 않는다. 개인 Chrome의 설정 파일을 밖에서 쓰면 macOS가 막거나 Chrome 업데이트로 형식이 바뀔 수 있어서다. 처음 사용할 때 한 번 직접 켠다 ([개인 Chrome 사용](#개인-chrome-사용)).
- **포커스 보존 패치**: 설치 단계가 browser-harness daemon에 한 줄을 넣는다. 그래서 raw `cdp("Target.createTarget")` 탭·창은 늘 `background=True`로 만들어진다. 측정해 보니 `background` 없이 만든 탭·창은 사용자 앱의 포커스를 Chrome으로 가져갔다. `background=True`로 만들면 가져가지 않았다(2026-12-09, Chrome Beta 160, 경우마다 2회). `activate_tab`과 `switch_tab(activate=True)`는 그대로 앞으로 띄운다. upstream 갱신으로 패치가 빠지면 doctor가 실패로 알린다. 패치는 daemon이 새로 뜰 때 적용된다.
- 설치·doctor 검사는 사이트 로그인을 확인하지 않는다.

갱신: `uv tool upgrade browser-use` 뒤에는 `./bootstrap.sh --only browser`로 [포커스 보존 패치](#설치와-확인)를 다시 넣는다. daemon 구조가 바뀌어 패치가 실패하면 위 측정을 새 버전에서 다시 한다. `browser-use skill` 내용이 바뀌면 `node scripts/browser-use-setup.mjs --check`가 불일치한 스킬 폴더를 알린다. 그 폴더만 지우고(직접 고친 내용이 있으면 다른 곳으로 옮겨 보존한다) `./bootstrap.sh --only browser`로 다시 배치한다. Intel Mac에서 고정 없이(또는 `browser-use==버전`으로) 설치돼 upgrade가 실패하거나 멈춰 있으면 `uv tool install --force --python 3.12 browser-use --with 'cryptography<51'`로 다시 설치한다.

### 이전 구성을 쓰던 기기

- 에이전트 Chrome 프로필에 남은 로그인은 그 프로필을 쓰는 작업이 없을 때 사용자가 수동으로 로그아웃한다.
- 예전 bootstrap은 agent-browser와 그 스킬을 설치했다. `brew uninstall agent-browser`, 스킬 폴더 `~/.agents/skills/agent-browser`와 `~/.claude/skills/agent-browser`를 지운다.
- 개인 Chrome에 붙어 있던 기본 daemon은 설정을 바꿔도 그대로 재사용된다. 그 daemon을 쓰던 작업이 끝난 뒤 `browser-use --reload`로 내리면 다음 실행부터 에이전트 Chrome에 연결된다.
- 에이전트마다 이름 있는 daemon(`BU_NAME`)을 띄우던 방식에서 넘어올 때: 브라우저를 쓰는 에이전트가 없을 때 위의 갱신 절차로 browser-use를 올린다. 이전 버전의 default daemon이 남아 있으면 첫 호출이 `daemon-outdated`로 거부되므로, 그때 한 번만 `browser-use --reload`한다. 그 뒤 작업부터 [탭 owner](#탭-owner)를 쓴다. 남은 이름 있는 daemon은 그 이름을 쓰던 작업이 끝났고 남은 작업이 없으며 사용자가 승인한 것만 `BU_NAME=<이름> BH_NAMED_LOCAL_DAEMON=1 browser-use --reload`로 하나씩 내린다. 실행 직전에 runtime 폴더의 `bu-<이름>.pid`로 PID·실행 파일 이름·CDP 연결 대상을 다시 확인하고, 실행 셸에 `BH_HOME`·`BH_RUNTIME_DIR`·`BH_TMP_DIR`이 설정돼 있으면 다른 socket을 내릴 수 있으므로 보류한다. `default`·`personal`과 개인 Chrome 포트에 붙었거나 소유자를 모르는 daemon은 남기고, `pkill`이나 PID 직접 종료는 쓰지 않는다.
- 실행 플래그가 추가되면 plist가 바뀐다. 자동 갱신은 실행 중인 에이전트 Chrome을 다시 시작하지 않고 수동 작업 대기로 알린다. 브라우저를 쓰는 에이전트가 없을 때 터미널에서 `./bootstrap.sh --only browser`를 실행하면 에이전트 Chrome이 다시 시작된다. 이때 열린 탭은 닫힌다. 노트북은 자동으로 다시 뜨지 않으므로 위의 `launchctl kickstart`로 시작한다.
