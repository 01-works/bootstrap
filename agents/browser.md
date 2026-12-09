# 브라우저 작업

브라우저 작업은 **uv로 설치한 Browser Use CLI(`browser-use`)**를 사용한다. 먼저 설치된 공식 `browser-use` 스킬을 읽고, 이 문서의 운영 규칙을 함께 따른다. 이 문서가 스킬의 일반 지침보다 우선한다. 공개 정보의 단순 HTTP fetch에는 브라우저가 필요 없다. 다른 도구가 필요하면 이유를 알리고 사용자와 선택을 조율한다. ChatGPT Browser 플러그인과 이름이 같을 수 있으니 구분한다. 네이티브 앱의 GUI 조작은 [Computer Use](computer-use.md)를 따른다.

## 두 개의 Chrome

| | 에이전트 Chrome (기본) | 개인 Chrome (요청 시) |
|---|---|---|
| 앱 | Google Chrome Beta | Google Chrome |
| 프로필 | 전용 폴더 `${XDG_DATA_HOME:-~/.local/share}/bootstrap/agent-chrome` | 사용자의 기존 프로필 |
| 연결 | `http://127.0.0.1:9333`. 승인 창 없음 | 연결할 때마다 Chrome의 Allow를 사용자가 승인 |
| 로그인 | 에이전트가 쓸 서비스에 사용자가 한 번씩 로그인해 둔다 | 사용자의 평소 로그인 |
| 사용 | 모든 브라우저 작업의 기본 | **사용자가 명시적으로 요청한 경우만** |

에이전트 Chrome을 따로 둔 이유: 개인 Chrome은 연결할 때마다 사용자가 승인해야 해서 무인 작업에 맞지 않고, 에이전트가 개인 탭·로그인을 건드리지 않게 하기 위해서다. 앱을 Chrome Beta로 나눈 것은 같은 Chrome 앱으로 두 번째 인스턴스를 띄우면 Dock 아이콘·다른 앱의 링크가 에이전트 창으로 열릴 수 있어서다.

주의: 9333 포트는 승인 없이 열려 있으므로 이 Mac의 로컬 프로세스는 에이전트 Chrome을 조작할 수 있다. 에이전트 Chrome에는 작업에 필요한 계정만 로그인한다.

## 설치와 확인

```sh
./bootstrap.sh --only homebrew,browser
node scripts/browser-use-setup.mjs --check
node scripts/launch-agents.mjs --check --only agent-chrome --desktop   # 노트북은 --laptop
```

- uv는 Apple Silicon에서는 Brewfile, Intel에서는 `homebrew` 단계의 공식 바이너리 설치기로 준비한다 (`~/.local/bin`, 기존 CLI·셸 설정 유지).
- Browser Use가 없을 때만 `uv tool install --python 3.12 browser-use`로 설치한다. Intel Mac은 `--with 'cryptography<51'`을 붙인다. cryptography 51부터 x86_64 휠이 없어 OpenSSL 소스 빌드로 실패하기 때문이다. 이 고정은 uv에 기록되어 이후 `uv tool upgrade`에도 유지된다. 기존 CLI는 갱신하지 않는다. 다만 browser-harness가 0.1.16 미만이면(`browser-use --version`) [탭 owner](#탭-owner) 격리가 없으므로 설치·doctor가 실패로 알린다. ([공식 CLI](https://docs.browser-use.com/open-source/browser-use-cli))
- 공식 스킬(`browser-use skill` 출력)을 Codex용 `~/.agents/skills/browser-use`와 Claude용 `~/.claude/skills/browser-use`에 둔다. 다른 내용의 같은 이름 스킬이 있으면 덮어쓰지 않고 중단한다. Codex 이전 경로 `~/.codex/skills/browser-use`가 있으면 중복으로 보이므로 중단한다. 내용을 확인하고 지우거나 `~/.agents/skills`로 옮긴다.
- **에이전트 Chrome**: LaunchAgent `local.bootstrap.agent-chrome`으로 등록한다. 늘 켜두는 기기(배터리 없음)는 로그인할 때 시작하고 비정상 종료 시 다시 띄운다. 노트북은 필요할 때 시작한다. 시작 명령은 `launchctl kickstart gui/$(id -u)/local.bootstrap.agent-chrome`. 자동 시작을 없애려면 `launchctl bootout gui/$(id -u)/local.bootstrap.agent-chrome` 후 `~/Library/LaunchAgents/local.bootstrap.agent-chrome.plist`를 지운다(doctor는 실패로 표시한다).
- **실행 플래그**: `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling`을 붙인다. 에이전트마다 창을 따로 쓰면 창이 서로 겹치기 때문이다. 플래그 없이 측정했을 때, 다른 창 뒤에 가려진 창은 1~2초 뒤 hidden으로 바뀌어 `requestAnimationFrame`이 멈췄다. 백그라운드 탭의 10ms 타이머는 초당 2회로 줄었다. 플래그를 넣고 같은 창 3개를 겹쳐 띄우자 모두 visible로 60fps를 유지했고 백그라운드 탭 타이머도 정상이었다. 다만 백그라운드 탭의 `requestAnimationFrame`은 플래그가 있어도 돌지 않는다. 2026-12-01, Chrome Beta 159에서 측정했다.
- **창 숨기기(선택, 수동)**: 에이전트 창이 작업 화면을 가리면 Chrome Beta를 다른 데스크탑(Space)에 둔다.
  - Mission Control에서 주 디스플레이에 데스크탑을 하나 추가하고, 그 데스크탑에서 Dock의 Chrome Beta 아이콘 → 옵션 → 할당 대상 "이 데스크탑"을 고른다. 데스크탑이 하나뿐이면 할당 메뉴가 나오지 않는다. 보조 모니터의 데스크탑은 늘 보이므로 숨김 대상이 아니다.
  - 에이전트가 창을 열 때 화면이 그 데스크탑으로 넘어가면 `defaults write com.apple.dock workspaces-auto-swoosh -bool false && killall Dock`으로 앱 전환 시 Space 이동을 끈다(모든 앱에 적용된다).
  - 다른 데스크탑에 있는 창도 visible로 약 60fps를 유지했고 스크린샷도 정상이었다(2026-12-09 측정).
- **기본 연결**: Browser Use의 `.env`(`~/.config/browser-harness/agent-workspace/.env`)에 `BU_CDP_URL=http://127.0.0.1:9333`을 넣는다. 그래서 별도 설정 없이 실행하면 에이전트 Chrome에 연결된다. 같은 파일의 다른 값은 보존하고, 다른 `BU_CDP_URL`이 있으면 덮어쓰지 않는다.
- **개인 Chrome**: bootstrap은 건드리지 않는다. 개인 Chrome의 설정 파일을 밖에서 쓰면 macOS가 막거나 Chrome 업데이트로 형식이 바뀔 수 있어서다. 처음 사용할 때 한 번 직접 켠다 ([개인 Chrome 사용](#개인-chrome-사용-요청-시)).
- **포커스 보존 패치**: 설치 단계가 browser-harness daemon에 한 줄을 넣는다. 그래서 raw `cdp("Target.createTarget")` 탭·창은 늘 `background=True`로 만들어진다. 측정해 보니 `background` 없이 만든 탭·창은 사용자 앱의 포커스를 Chrome으로 가져갔다. `background=True`로 만들면 가져가지 않았다(2026-12-09, Chrome Beta 160, 경우마다 2회). `activate_tab`과 `switch_tab(activate=True)`는 그대로 앞으로 띄운다. upstream 갱신으로 패치가 빠지면 doctor가 실패로 알린다. 패치는 daemon이 새로 뜰 때 적용된다.
- 설치·doctor 검사는 사이트 로그인을 확인하지 않는다.

갱신: `uv tool upgrade browser-use` 뒤에는 `./bootstrap.sh --only browser`로 [포커스 보존 패치](#설치와-확인)를 다시 넣는다. daemon 구조가 바뀌어 패치가 실패하면 위 측정을 새 버전에서 다시 한다. `browser-use skill` 내용이 바뀌면 `node scripts/browser-use-setup.mjs --check`가 불일치한 스킬 폴더를 알린다. 그 폴더만 지우고(직접 고친 내용이 있으면 다른 곳으로 옮겨 보존한다) `./bootstrap.sh --only browser`로 다시 배치한다. Intel Mac에서 고정 없이(또는 `browser-use==버전`으로) 설치돼 upgrade가 실패하거나 멈춰 있으면 `uv tool install --force --python 3.12 browser-use --with 'cryptography<51'`로 다시 설치한다.

### 이전 구성을 쓰던 기기

- 예전 bootstrap은 agent-browser와 그 스킬을 설치하고 Paseo Browser(`daemon.browserTools.enabled`)를 켰다. `brew uninstall agent-browser`, 스킬 폴더 `~/.agents/skills/agent-browser`와 `~/.claude/skills/agent-browser`를 지우고, Paseo Browser가 필요 없으면 Paseo 설정에서 끈다.
- 개인 Chrome에 붙어 있던 기본 daemon은 설정을 바꿔도 그대로 재사용된다. 그 daemon을 쓰던 작업이 끝난 뒤 `browser-use --reload`로 내리면 다음 실행부터 에이전트 Chrome에 연결된다.
- 에이전트마다 이름 있는 daemon(`BU_NAME="$PASEO_AGENT_ID"`)을 띄우던 방식에서 넘어올 때: 브라우저를 쓰는 에이전트가 없을 때 위의 갱신 절차로 browser-use를 올린다. 이전 버전의 default daemon이 남아 있으면 첫 호출이 `daemon-outdated`로 거부되므로, 그때 한 번만 `browser-use --reload`한다. 그 뒤 작업부터 [탭 owner](#탭-owner)를 쓴다. 남은 이름 있는 daemon은 `yw-paseo-cleanup`이 정리한다.
- 실행 플래그가 추가되면 plist가 바뀐다. 자동 갱신은 실행 중인 에이전트 Chrome을 다시 시작하지 않고 수동 작업 대기로 알린다. 브라우저를 쓰는 에이전트가 없을 때 터미널에서 `./bootstrap.sh --only browser`를 실행하면 에이전트 Chrome이 다시 시작된다. 이때 열린 탭은 닫힌다. 로그인은 대부분 유지되지만, 세션 쿠키만 쓰는 사이트는 다시 로그인해야 할 수 있다. 노트북은 자동으로 다시 뜨지 않으므로 위의 `launchctl kickstart`로 시작한다.

## 운영 규칙

### 탭 owner

에이전트들은 default daemon 하나를 같이 쓴다. 탭은 daemon이 아니라 owner로 나뉜다. daemon이 owner마다 탭과 current tab을 따로 기억하기 때문이다.

- owner는 `BH_OWNER` 값으로 정해진다. 다른 owner의 탭은 `list_tabs()`에서 url·title이 비어 보인다. `switch_tab`·`close_tab`·`activate_tab`을 시도하면 `tab-taken`으로 거부된다.
- 2026-12-09 측정(#206): owner가 다르면 동시에 조작해도 남의 탭 조작은 0건이었고, 두 프로세스가 owner 하나를 같이 쓰면 30회 모두 상대 탭에서 실행됐다.

규칙:

- 모든 호출에 `BH_OWNER`를 붙인다.
  - Paseo 에이전트: `BH_OWNER="$PASEO_AGENT_ID"`
  - 같은 에이전트 안에서 동시에 브라우저를 쓰는 하위 작업(서브에이전트 등): `BH_OWNER="$PASEO_AGENT_ID-<접미사>"`. 접미사는 부모가 하위 작업마다 겹치지 않게 정해 준다.
  - Paseo 밖 세션: 세션마다 겹치지 않는 이름을 정한다.
- `BH_OWNER`를 빠뜨리면 두 가지 문제가 생긴다.
  - Claude 세션 id·Codex thread id가 owner가 되므로, 같은 id를 물려받은 하위 작업이 부모 탭을 조작한다.
  - Paseo가 띄운 Claude 에이전트는 하위 세션으로 취급된다. 그래서 매 호출 경고가 나오고 `close_tab`·`release_tabs`가 거부된다.

  ```sh
  BH_OWNER="$PASEO_AGENT_ID" browser-use <<'PY'
  print(page_info())
  PY
  ```

- 에이전트 Chrome 작업에는 `BU_NAME`을 붙이지 않는다. 이름 있는 daemon은 [개인 Chrome](#개인-chrome-사용-요청-시) 연결에만 쓴다.
- default daemon은 여러 에이전트가 같이 쓴다. `browser-use --reload`로 내리지 않는다.
- `capture_screenshot()`을 경로 없이 부르면 모든 호출이 같은 파일(`shot.png`)에 쓴다. 그러면 다른 에이전트의 화면을 읽을 수 있다. 항상 자기 작업 경로를 넘긴다.

### 작업 창

- 첫 작업 페이지는 자기 창에서 연다. 같은 창의 뒤쪽 탭(백그라운드 탭)은 플래그를 넣어도 hidden이라서 `requestAnimationFrame`이 돌지 않는다. 그러면 애니메이션, 지연 로딩, 렌더링을 기다리는 페이지가 멈출 수 있다. 측정에서 백그라운드 탭은 0fps, 자기 창은 60fps였고, 새 창을 열어도 사용자 앱의 포커스를 가져가지 않았다.

  ```sh
  BH_OWNER="$PASEO_AGENT_ID" browser-use <<'PY'
  tid = cdp("Target.createTarget", url="about:blank", newWindow=True, background=True)["targetId"]
  switch_tab(tid)
  goto_url("https://example.com"); wait_for_load()
  print(tid)
  PY
  ```

- 다음 호출부터는 daemon이 owner의 current tab을 기억하므로 창을 다시 만들지 않는다. 페이지가 더 필요하면 같은 방식으로 창을 하나 더 열고, 그 target ID를 기록해 둔다.
- 자기가 연 target만 `switch_tab`·이동·닫기 한다. owner가 30분 동안 호출하지 않은 탭과 원래 owner가 없는 사용자 탭은 daemon이 막지 않는다. `activate_tab`은 사용자가 보여 달라고 할 때만 쓴다.
- 끝나면 자기가 연 창을 닫고 `release_tabs()`로 나머지 탭을 반납한다. `release_tabs()`는 `new_tab()`으로 연 탭만 닫고, `Target.createTarget`으로 만든 창은 반납만 하므로 먼저 직접 닫는다.

  ```sh
  BH_OWNER="$PASEO_AGENT_ID" browser-use <<'PY'
  for tid in ["<기록한 target ID>", ...]:
      try: close_tab(tid)
      except Exception as e: print(tid, e)  # 이미 닫혔거나 반납된 창
  release_tabs()
  PY
  ```

  사용자가 화면을 봐야 하거나 정해진 후속 작업이 있으면 남겨 두고, owner 이름과 창을 보고한다. owner가 30분 동안 호출하지 않으면 current tab까지 다른 owner가 가져갈 수 있고, current tab을 뺀 탭은 반납된다. current tab은 24시간 뒤 반납된다(`BH_OWNER_IDLE`·`BH_OWNER_FORGET`). 반납된 창은 닫히지 않고 남는다.

### 공유 상태

탭은 owner별로 나뉘지만 Chrome 프로필은 하나다. 따라서 다음은 모든 에이전트에 같이 적용된다.

- 로그인·로그아웃, 같은 origin의 쿠키·저장소 삭제, 기본 context 전체에 걸리는 설정 변경은 모두 공유 상태를 바꾸므로 먼저 조율한다. 비밀번호·MFA·동의가 필요하면 사용자에게 넘긴다.
- 페이지·쿠키·저장소·네트워크 응답에서 본 토큰·키·세션 값은 로컬 출력을 포함한 모든 기록에서 빼고, 필요하면 있는지만 적는다. 이미 노출됐으면 노출 사실만 기록하고 사용자에게 키 재발급이나 세션 무효화·재로그인을 권한다.
- 전역 쿠키·저장소 삭제(`Network.clearBrowserCookies`, `Storage.clearCookies` 등)는 하지 않는다. 다른 작업의 로그인이 풀리기 때문이다. 자기 작업 것만 `Network.deleteCookies`(URL·도메인 지정)나 `Storage.clearDataForOrigin`으로 지운다(같은 origin을 쓰는 다른 작업이 있으면 조율한다).
- 브라우저 전체에 걸리는 명령(`Browser.setDownloadBehavior`, 대상을 지정하지 않은 `Browser.grantPermissions`·`Browser.resetPermissions` 등)도 다른 에이전트에 영향을 준다. 필요하면 분리된 browser context에서 한다.
- 다른 계정이 필요하거나 기존 로그인·쿠키와 섞이면 안 되는 작업은 별도 browser context를 연다. 시크릿 창처럼 쿠키·저장소가 분리된 공간이다. 측정에서 기본 context의 쿠키가 보이지 않았다. 그 안에서 한 로그인은 context를 닫으면 사라진다.

  ```python
  # disposeOnDetach: daemon이 내려가면 context와 그 창도 함께 사라진다. daemon은 같이 쓰므로 끝나면 직접 정리한다.
  ctx = cdp("Target.createBrowserContext", disposeOnDetach=True)["browserContextId"]
  tid = cdp("Target.createTarget", url="about:blank", browserContextId=ctx, newWindow=True, background=True)["targetId"]
  switch_tab(tid)
  # ... 끝나면 cdp("Target.disposeBrowserContext", browserContextId=ctx)
  ```

### 실패와 복구

- 에이전트 Chrome이 응답하지 않으면(`curl -fsS http://127.0.0.1:9333/json/version` 실패) `launchctl kickstart gui/$(id -u)/local.bootstrap.agent-chrome`를 한 번 실행하고 다시 확인한다. 실행 중인 Chrome을 강제로 종료하거나 재시작하지 않는다. 다른 에이전트의 작업이 함께 끝나기 때문이다.
- `tab-closed`는 daemon이 끊긴 게 아니라 자기 current tab이 닫힌 것이다. daemon을 내리지 말고 위 예시로 새 창을 연다.
- CDP 연결이 끊기면 daemon은 스스로 종료되고, 다음 호출에서 새 daemon이 뜬다. owner와 탭 정보는 재시작 뒤에도 유지된다. 자기 창이 사라졌으면 새 창을 연다. daemon이 응답하지 않는다는 이유로 default daemon을 `--reload`하지 않는다. 다른 에이전트의 호출이 함께 끊기기 때문이다. 보고한다.
- timeout은 취소의 증거가 아니다. 결과를 모르는 명령은 다시 실행하지 않는다. 자동 재연결을 반복하지 않는다.
- 복구가 한 번에 안 되면 반복하지 말고, 이유와 확인하지 못한 항목을 보고한다. 다른 이름의 daemon, 개인 Chrome, cloud 브라우저로 임의로 대체하지 않는다.
- 공식 스킬의 `mac-approve` 자동 클릭, 접근성 권한 추가, 보안 완화는 쓰지 않는다.

### Claude Code 명령 권한

- 공통 설정의 `Bash(browser-use:*)`는 명령 인자뿐 아니라 stdin으로 넘기는 Python 코드도 허용한다. 이 코드는 파일·셸·네트워크에 접근할 수 있다. 즉 이 규칙은 브라우저 조작이나 9333 접속만 허용하는 제한이 아니다.
- `Bash(browser-use mac-approve:*)`는 deny 규칙으로 차단한다. 해당 명령만 막는 규칙이고, Python 전체를 격리하는 샌드박스는 아니다. 위의 자동 승인·보안 완화 금지는 다른 호출 방식에도 적용된다.
- allow 규칙은 미리 정해진 안전한 변수가 아닌 환경변수 대입이 앞에 붙은 명령과는 일치하지 않는다([Claude 권한 문서](https://code.claude.com/docs/en/permissions)). 그래서 확인 모드의 세션에서는 `BH_OWNER=… browser-use` 호출마다 승인을 요청할 수 있다. Paseo 작업자 프로필(`full-access`, `bypassPermissions`)은 이 영향을 받지 않는다. 승인을 피하려고 접두어를 빼지 않는다. 빼면 다른 작업과 owner를 공유할 수 있다.

## 개인 Chrome 사용 (요청 시)

사용자가 "내 Chrome으로", "로그인된 내 계정으로"처럼 **개인 Chrome 사용을 명시적으로 요청한 경우에만** 연결한다. 에이전트 Chrome에 로그인이 없다는 이유만으로 개인 Chrome으로 바꾸지 않는다. 그럴 때는 에이전트 Chrome에 로그인해 달라고 하거나 개인 Chrome 사용 여부를 묻는다.

- 처음 한 번: 사용자가 개인 Chrome 주소창에 `chrome://inspect/#remote-debugging`을 열고 원격 디버깅 허용을 켠다. 켠 상태는 유지된다. 에이전트가 대신 켜지 않는다.
- 에이전트 Chrome의 기본 연결과 섞이지 않게 이름 있는 daemon을 쓰고 `BU_CDP_URL`을 비운다. `BH_NAMED_LOCAL_DAEMON=1`도 붙인다. 없으면 `personal` daemon이 없을 때 CLI가 이름을 `default`로 바꿔, 공유 default daemon을 쓰거나 개인 Chrome에 붙은 default를 띄운다.

  ```sh
  BU_CDP_URL= BU_NAME=personal BH_NAMED_LOCAL_DAEMON=1 BH_OWNER="$PASEO_AGENT_ID" browser-use <<'PY'
  print(page_info())
  PY
  ```

- 개인 Chrome에서는 daemon을 하나 연결할 때마다 사용자가 Allow를 승인해야 한다. 그래서 `personal` daemon 하나만 두고, 한 번에 한 에이전트만 쓴다. 다른 에이전트가 쓰고 있으면 끝날 때까지 기다리거나 사용자와 순서를 정한다.
- 처음 연결할 때 Chrome이 Allow 창을 띄운다. 사용자에게 승인을 요청하고, 원래 명령을 다시 실행하지 말고 기다린다. 개인 Chrome을 강제 종료·재실행하지 않는다.
- 사용자 탭은 탐색·이동·닫기·자동 전면 전환하지 않는다. 확인용으로 만든 own 탭만 닫는다. 작업이 끝나면 사용자에게 연결을 유지할지 묻고, 필요 없으면 `BU_NAME=personal BH_NAMED_LOCAL_DAEMON=1 browser-use --reload`로 내린다.

### Chrome 프로필 선택과 확인

개인 Chrome에서 로그인 상태가 필요하거나 사용자가 프로필을 지정한 경우에 적용한다.

- 우선순위는 **이번 작업에 명시한 프로필 → 기기별 기본값**이다. 둘 다 없으면 확인한다. 현재 연결이나 Chrome의 최근 사용 기록을 기본값으로 삼지 않는다.
- 기본값은 `${XDG_CONFIG_HOME:-$HOME/.config}/bootstrap/browser-profile.json`에 둔다. 필수 문자열은 `user_data_dir`(Chrome 사용자 데이터 폴더의 절대 경로), `profile_directory`(그 아래 프로필 폴더 이름), 선택 값은 `display_name`이다. 표시명은 바뀔 수 있으므로 경로로 식별한다.
- "이 프로필을 기본으로 해줘"처럼 명시적으로 요청받았을 때만 경로를 확인하고 파일을 저장한다. "이번에는 이 프로필로"는 이번 작업에만 적용한다. 모호하면 영구 변경으로 해석하지 않는다.
- 파일이 없거나 읽기·경로 확인에 실패하면 추측하지 않고 보고한다. bootstrap은 이 파일을 만들거나 검사하지 않는다. 인증 정보·endpoint·PID·target은 넣지 않는다. 이 파일은 에이전트가 읽는 선호이며 Browser Use가 자동 적용하지 않는다.

확인과 전환:

1. Chrome `Local State`의 프로필 목록은 후보 이름·폴더 확인에만 쓴다. `last_used`나 탭 목록은 작업 탭의 프로필 증거가 아니다.
2. 새 own 탭에서 `chrome://version/`의 프로필 경로를 읽어 선택한 `user_data_dir/profile_directory`와 대조한 뒤, **같은 탭**에서 작업 URL로 이동한다. 다른 탭에서 읽은 값으로 기존 탭의 프로필을 추정하지 않는다.
3. 일치하지 않거나 확인할 수 없으면 그 프로필에 의존하는 작업을 멈추고 보고한다. 사용자와 실제 전환을 조율한 뒤 다시 대조한다. 창 선택이나 프로필 이름 지정만으로 연결 대상이 바뀌었다고 보지 않는다.
4. 프로필 일치는 사이트 로그인 유효성의 증거가 아니다. 비밀번호·MFA·동의가 필요하면 사용자에게 넘긴다.
