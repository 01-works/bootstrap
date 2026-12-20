# bootstrap

새 Mac을 받아서 내 작업 환경으로 만드는 저장소. macOS 초기 설정, 개발 도구, 코딩 에이전트까지.

## 새 Mac에서

고를 것 없이 정해진 값으로 진행한다. 사람이 할 일은 본인 확인(비밀번호·로그인·macOS 권한 허용)뿐이다. 순서와 값은 [macos/initial-setup.md](macos/initial-setup.md).

1. **첫 부팅**: 언어, Wi-Fi, Apple 계정, FileVault(노트북만) (5분)
2. **한 줄 설치**: Apple Silicon·Intel Mac 모두 같은 한 줄을 터미널에 붙여 넣는다. 처음에 관리자 비밀번호를 한 번 묻고, 끝날 때 GitHub 로그인을 연다 (20~30분)

   ```sh
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/01-works/bootstrap/main/install.sh)"
   ```

3. **로그인**: 설치가 끝나며 열어 준 앱(Orca·Tailscale 포함)에 로그인(Chrome Beta에는 직접 로그인하지 않는다), 터미널에서 `claude`·`codex` 첫 실행, [Orca](agents/orca.md) 계정 등록(`orca account add --agent claude|codex`). 늘 켜두는 데스크톱은 Tailscale 로그인 후 `~/dev/bootstrap/bootstrap.sh --only orca`로 Remote Orca Server를 등록한다. 새 클라이언트는 이미 연결된 기기의 `node scripts/orca-invite.mjs issue`와 새 기기의 `join`으로 서버 전체에 연결한다([Orca](agents/orca.md)). [Infisical](#infisical-변수-찾기)이 필요한 기기는 `infisical login`(이미 Paseo가 설치된 기기는 `~/dev/bootstrap/bootstrap.sh --only paseo`), Antigravity 에이전트를 쓸 기기는 `agy` 첫 실행, Pi를 쓸 기기는 Pi 설치와 [DeepSeek 가져오기](agents/orca.md#deepseek-가져오기-pi), workspace 기록을 남길 기기는 `ws login <workspace 주소>` (10분)
4. **화면 설정**: 새 터미널에서 `~/dev/bootstrap/bootstrap.sh doctor`. 실패·대기를 해결하고 마지막의 "직접 확인할 것"을 처리한다 (5분)

한 줄 설치는 Xcode 명령줄 도구(설치 창 없이)부터 저장소 받기(`~/dev/bootstrap`), 모든 단계, 최종 doctor까지 이어서 한다. 중간에 멈추면 같은 한 줄을 다시 실행한다. 이미 받은 기기에서는 저장소를 갱신(fast-forward)한 뒤 실행한다. 할 일만 보려면 끝에 ` install --dry-run`, 다른 위치에 받으려면 앞에 `BOOTSTRAP_DIR=<경로>`를 붙인다.

**01 Sites**는 `agents` 단계에서 설치한다. `sites --help`로 설치를, `sites orgs`로 조직 접근을 확인한다. 자동 갱신은 Infisical에 로그인한 뒤 배치표에 등록된 개인 Mac을 CLI 전용으로 연결한다. 기존 ‘내 컴퓨터’ 연결이 있으면 그 계정을 먼저 쓴다. 자동 연결 대상이 아닌 Mac은 Sites 계정 메뉴 ‘내 컴퓨터’에서 명령을 받아 직접 연결할 수 있다.

- 배치표에서 이 기기를 찾는 ID는 Paseo가 설치된 Mac이면 serverId(`~/.paseo/server-id`), 없으면 `~/.config/bootstrap/host-id`다. `host-id`는 자동 갱신과 터미널이 같은 파일을 보도록 `XDG_CONFIG_HOME`과 관계없이 이 경로에 둔다. ID가 없으면 자동 연결을 건너뛰고, 터미널에서 실행한 `./bootstrap.sh update`가 이유를 알린다.
  - Paseo를 쓰던 Mac은 기존 ID를 다시 쓴다: `mkdir -p ~/.config/bootstrap && cp ~/.paseo/server-id ~/.config/bootstrap/host-id`. 배치표는 그대로 둔다.
  - Paseo를 쓴 적 없는 Mac은 `mkdir -p ~/.config/bootstrap && uuidgen > ~/.config/bootstrap/host-id`로 한 번 만들고, 그 값과 work 값을 배치표 [`HOST_WORK`](agents/paseo.md#작업-배치)에 한 줄 넣는다.
  - 두 파일의 값이 다르면 연결과 해제를 모두 보류하고 경고한다. 배치표에 있는 ID로 맞춘다.
- 등록에는 `HOST_WORK`와 같은 위치의 `SITES_CLI_ENROLLMENT` 개인 override가 필요하다. 공유값은 `disabled`다. 공용·미등록 Mac은 자동 연결하지 않는다. 개인 override를 가진 Infisical 프로필은 공용 Mac에 로그인하지 않는다.
- 서버 Mac의 운영자가 지정한 계정에만 연결한다. 서버는 배치표를 갱신할 때 등록 증명의 해시를 다시 만들고 24시간 동안 갱신하지 못하면 자동 인증을 중단한다. 기기 키는 각 Mac의 `~/.01-sites/cli.json`에만 둔다. Sites ‘내 컴퓨터’에서 해제하면 같은 등록 증명으로 다시 연결되지 않는다.
- `sites org create <이름> --login <이메일>`로 01 SOFTWARE 워크스페이스를 만들고 `sites project create <조직ID> <이름> --login <이메일>`으로 주소 없는 기획을 시작한다. 최초 선언은 `sites declaration <프로젝트ID> --set new < sites.json`으로 저장한다.

도구별 공식 문서와 설치 방법을 고른 이유는 [TOOLS.md](TOOLS.md). 설치가 실패하면 여기부터 본다.

브라우저 작업은 [Orca 내장 브라우저](agents/browser.md), 네이티브 앱 GUI 작업은 [Computer Use](agents/computer-use.md)를 쓴다. Computer Use는 앱 설치와 별개로 기기마다 활성화·권한 설정이 필요하다.

## 모든 기기가 같은 세팅

직접 쓰는 노트북이든 늘 켜두는 데스크톱이든 같은 것을 설치하고 같은 설정 파일을 연결한다. 기기마다 다른 것은 다섯 가지뿐이다.

- 전원: `power` 단계가 배터리 유무로 판단해서, 노트북은 충전 중에만 잠들지 않게 하고 데스크톱은 늘 켜둔다(화면은 가만히 있으면 끈다).
- 자동 시작: 데스크톱은 로그인할 때 Remote Orca Server(`com.stablyai.orca.serve`)와 에이전트 Chrome을 띄운다(기존에 Paseo가 설치된 데스크톱은 Paseo 데몬과 Paseo 새 버전 확인도 함께 유지한다). 노트북은 필요할 때 시작한다.
- 재시동 복구: 데스크톱은 FileVault를 끄고 자동 로그인을 켜서 정전 뒤에도 혼자 켜지고 로그인한다. 노트북은 FileVault를 켠다.
- 로그인하는 계정 (GitHub, Google, Claude, Codex): 기기마다 로그인한다.
- git 커밋 작성자: 다른 GitHub 계정을 쓰는 기기는 `~/.gitconfig.local`에 이름·이메일을 적는다.

예외로, 일부 기기에만 필요한 설정은 사람이 켜는 기기 역할로 둔다. 켠 역할은 기기에 남고 저장소에는 기기 목록을 두지 않는다 (아래 "기기 역할").

## 단계

`scripts/steps/`의 번호 순서대로 실행된다. 여러 번 실행해도 이미 된 것은 건너뛴다.

preflight, xcode, Homebrew 자체 설치가 실패하면 멈춘다. Brewfile 일부 항목 실패와 나머지 단계 실패는 모아 두고 다음 단계로 진행한다. 마지막에 실패한 단계와 재실행 명령을 보여 주며 최종 doctor 실패도 종료 코드에 반영한다.

종료 코드 `0`은 완료, `1`은 실패, `2`는 수동 작업 대기다. 예를 들어 데스크톱의 화면 공유가 꺼져 있거나 FileVault가 켜져 있으면 대기로 표시한다. 실패와 대기가 함께 있으면 `1`을 반환한다. 전체 실행에서는 수동 작업을 마친 뒤 최종 doctor까지 통과해야 완료다.

| 단계 | 하는 일 | 문서 |
|---|---|---|
| preflight | Apple Silicon/Intel·네트워크 확인 | |
| xcode | Xcode 명령줄 도구(git 포함), 이 저장소의 커밋 전 검사 켜기 | |
| homebrew | Homebrew 설치, Brewfile 설치, Intel용 uv 공식 바이너리 | [development/homebrew.md](development/homebrew.md) |
| macos | 키보드, 다크 모드, Dock(크기·고정 항목), 트랙패드 세 손가락 드래그, 검정 배경화면, 화면 보호기 끄기 | [macos/system-settings.md](macos/system-settings.md) |
| power | 노트북: 충전 중 잠자기 안 함. 데스크톱: 늘 켜두기(화면은 10분 뒤 끔), 정전 후 자동 켜기, 원격 접속 확인 | [macos/system-settings.md](macos/system-settings.md) |
| dotfiles | `home/`의 설정 파일을 `~`에 연결 | 아래 "설정 파일" |
| runtimes | Node(fnm) 기본 버전, pnpm, Vercel CLI, Cloudflare CLI(`cloudflare`) | [development/node.md](development/node.md) |
| agents | Claude Code, Codex CLI, Sites CLI(`sites`) 설치 | [agents/](agents/README.md) |
| browser | 예비 브라우저 도구: Browser Use CLI(uv)와 공식 스킬, 에이전트 전용 Chrome 자동 시작 | [agents/browser-use.md](agents/browser-use.md) |
| orca | 사용자 스킬 연결, Orca orchestration 스킬 설치, Orca CLI 연결, Orca 플러그인 확인·설치, 데스크톱은 Tailscale 주소로 Remote Orca Server 자동 등록과 사용 통계 전송 끄기 | [agents/orca.md](agents/orca.md) |
| paseo | 이미 Paseo가 설치된 기기만 유지 (새 기기에서는 건너뛰고 남은 Paseo 자동 시작만 정리). 사용자 스킬 연결, Paseo 데몬·프로필·플러그인·음성 키·Tailscale 연결 | [agents/paseo.md](agents/paseo.md) |
| auth | GitHub 로그인, 데스크톱 자동 로그인, 남은 로그인 안내와 로그인할 앱 열기 | [development/git.md](development/git.md) |
| autoupdate | 저장소 자동 갱신 등록 (로그인할 때와 10분마다) | 아래 "변경 전파" |
| roles | 이 기기에 켠 역할만 저장된 값으로 다시 맞춤. 켠 역할이 없으면 아무것도 안 함 | 아래 "기기 역할" |

## 자주 쓰는 명령

```sh
./bootstrap.sh --only dotfiles     # 한 단계만
./bootstrap.sh --only dotfiles --migrate-claude-settings  # Claude Code를 모두 종료한 뒤 기존 설정 링크 전환
./bootstrap.sh update              # 저장소를 받아 바뀐 부분만 적용 (수동 작업 대기 처리)
./bootstrap.sh paseo-upgrade       # (데스크톱) Paseo를 정식 최신 버전으로. 실행 중 에이전트가 있으면 --force
./bootstrap.sh doctor              # 세팅 상태 검증
./bootstrap.sh role status         # 기기 역할 상태 (켜기·끄기: role add|remove verifier)
./bootstrap.sh snapshot            # 이 Mac에는 있는데 저장소에 없는 것 찾기
./bootstrap.sh --list              # 단계 목록
```

`./bootstrap.sh` 대신 어느 폴더에서나 `bootstrap`으로 실행할 수 있다 (예: `bootstrap paseo-upgrade --force`). dotfiles 단계가 `~/.local/bin/bootstrap`을 저장소의 `bootstrap.sh`에 연결한다.

새 도구를 설치했으면 `snapshot`으로 확인하고 Brewfile에 옮겨 적는다. 그래야 다음 기기에도 깔린다.

## 변경 전파

아무 기기에서나 고쳐서 push하면 다른 기기가 따라온다. `autoupdate` 단계가 등록한 LaunchAgent(`local.bootstrap.update`)가 로그인할 때와 10분마다 `./bootstrap.sh update --auto`를 실행한다. 잠들어 있던 기기는 깨어난 뒤 따라온다. 공개 저장소라 받을 때 로그인이 필요 없다.

- 받기: fetch 후 fast-forward만 한다. 커밋 안 된 변경이 있거나 이 기기의 커밋과 갈라졌으면 받지 않고 "보류"로 알린다. push·merge는 하지 않는다. 고치는 중인 기기(커밋 안 된 변경만 있고 새 커밋 없음)는 건드리지 않는다. 단, 키 순서·들여쓰기만 바뀐 JSON은 새 커밋을 받을 때 되돌린다. 실제 값 변경은 보존한다.
- 적용: 이 기기에 마지막으로 적용한 커밋부터 바뀐 파일을 쓰는 단계만 실행한다. 예: `home/` → dotfiles, `Brewfile` → homebrew(없는 것만 설치, 업그레이드 안 함), `scripts/steps/<번호>-<이름>.sh` → 그 단계, `bootstrap.sh`·`scripts/lib.sh` → 전 단계. 문서·테스트만 바뀌면 실행하지 않는다. 전체 대응은 `scripts/update.sh`의 `steps_for_paths`. 적용 기록이 없으면 전 단계를 확인하고, 전체 설치가 실패 없이 끝나면 기록을 남긴다.
- 사람이 필요한 일: 자동 갱신은 관리자 비밀번호(전원 설정·자동 로그인·Homebrew 설치), 설치 창(Xcode 명령줄 도구), GitHub 로그인, 배경화면 제어 허용 창을 띄우지 않고 "수동 작업 대기"로 남긴다. 터미널에서 `./bootstrap.sh update`를 실행하면 대기 단계까지 다시 실행한다. 관리자 비밀번호가 필요한 cask는 자동 갱신에서 실패로 표시된다.
- 실패: 적용 기록은 앞으로 옮기고, 실패한 단계만 `status`의 `failed`에 남겨 다음 실행 때 다시 실행한다. 자동 갱신은 같은 커밋이면 한 시간 뒤, 새 커밋이 오면 바로 다시 시도한다. 전체 설치(`./bootstrap.sh`)의 실패·대기도 같은 상태에 남아 `./bootstrap.sh update`가 이어서 실행한다. 전체 설치는 실패가 있으면 적용 기록을 옮기지 않는다.
- CLI: 저장소와 별개로 Claude Code·Codex CLI·Cloudflare CLI(`cloudflare`)를 공식 업데이트 명령(`claude update`, `codex update`, `cloudflare self-update`)으로 올린다. 자동 갱신은 하루에 한 번, 터미널의 `./bootstrap.sh update`는 매번 확인한다. 저장소가 보류 상태여도 올리고, 네트워크가 없으면 건너뛴다. Claude Code·Codex는 새 버전을 따로 설치하고 링크만 바꾸므로 실행 중인 세션은 그대로 쓴다. 실패해도 저장소 반영은 계속하고 `update.log`에 남기며, 한 시간 뒤 다시 시도한다. 단계보다 먼저 올리므로 새 CLI가 필요한 프로필 변경도 같은 실행에서 적용된다. 버전이 바뀐 때만 기록한다.
- Infisical 배치표로 Paseo [Tailscale 연결](agents/paseo.md#tailscale-연결)과 host의 `work`도 매 주기 맞춘다([작업 배치](agents/paseo.md#작업-배치) 참조).
- [01 Sites](#새-mac에서) CLI 연결은 Paseo가 없는 기기에서도 매 주기 확인한다.
- Paseo 자동 시작 갱신: 자동 갱신 중 `local.bootstrap.paseo` 내용이 바뀌면 `#263` 이전 bootstrap이 만든 기존 등록과 현재 home 기준으로 정확히 같은 일반 파일이고 `launchctl print`가 그 경로의 명시적 `not running`·PID 없음을 확인하며 기본 `PASEO_HOME`이고 자동 갱신의 명시적 opt-in일 때만 등록을 내렸다 올린다. 이 갱신은 분리된 Paseo 데몬을 멈추거나 재시작하지 않으므로 PID와 세션을 보존한다. 실행 중 등록 작업·빈 출력·경로 불일치·사용자 수정본·링크(끊어진 링크 포함)·비정규 파일·미등록·별도 `PASEO_HOME`은 보류하며, 등록만 대기한 `paseo-launch`만 새 커밋 없이 다음 자동 주기에 등록 작업만 다시 확인한다. `paseo` 대기는 upgrade 등 다른 사유와 섞일 수 있어 자동 반복하지 않고 전체 paseo 단계가 예정되면 `paseo-launch`를 중복 예약하지 않으며, 교체·복구 실패 시 외부 편집을 덮지 않고 이전 등록 복구를 검증해 기존 재시도에 맡긴다.
- Paseo 플러그인: 처음 설치할 때 최신본을 받는다. 이후에는 `paseo plugin update --all`에서 후보 버전을 확인하고 승인해 갱신한다. [플러그인 갱신](agents/paseo.md#플러그인-갱신)
- 알림: 결과가 바뀔 때 한 번 macOS 알림을 띄운다. 새 터미널은 실패·대기·보류이거나 하루 넘게 저장소를 확인하지 못했을 때 한 줄 보여 주고, `doctor`도 같은 상태를 검사한다. 기록은 `~/.local/state/bootstrap/update/` (`update.log`, `status`, `applied`).
- 휴대폰 알림(선택): `~/.config/bootstrap/notify-url`에 주소 한 줄(예: [ntfy](https://docs.ntfy.sh/publish/)의 `https://ntfy.sh/<추측하기 어려운 주제>`)을 두면 실패·대기·보류를 보낸다. 기기 이름과 단계 이름이 그 서비스로 나간다. 주제는 아는 사람 누구나 구독할 수 있으므로 비밀값처럼 다루고(권한 600) 저장소에 넣지 않는다.
- 주의: `main`에 push한 내용은 모든 기기에서 사용자 권한으로 자동 실행된다. 관리자 권한은 쓰지 않는다. 그래서 `main`은 PR로 바꾸고, GitHub Actions의 macOS `test`가 통과한 뒤 병합한다. 병합 결과에서 기존 `agents/paseo.md` 본문만 바뀌면 문서 검사를, 그 외에는 전체 테스트를 거친다. 에이전트도 병합할 수 있다. ruleset이 `main`의 직접 push·force push·삭제를 막는다. `test` 통과는 강제하지 않으므로(러너를 못 받아 시작하지 못하는 경우가 있다) 병합하는 쪽이 확인한다.
- 끄기: `launchctl bootout gui/$(id -u)/local.bootstrap.update` 후 `~/Library/LaunchAgents/local.bootstrap.update.plist`를 지운다.

## 기기 역할

bootstrap으로 세팅한 모든 기기는 기본적으로 **작업 기기**다. 별도 `worker` 역할은 없다. `role add verifier`를 켠 기기만 검증 기기다.

일부 기기에만 필요한 설정을 역할로 켠다. 켜고 끄는 것은 사람이 하고, 켠 뒤에는 `roles` 단계가 저장된 값으로 다시 맞춘다(역할 코드가 바뀌면 자동 갱신이 전한다). 상태는 `~/.config/bootstrap/roles/<역할>`(권한 600)에 남는다(`XDG_CONFIG_HOME` 지정 시 해당 경로 사용). 역할은 특정 프로젝트를 알지 않는다.

### 작업 기기를 Paseo host로 등록 (처음 한 번)

기기 사이 연결은 Tailscale로 하고 자동으로 등록된다([Tailscale 연결](agents/paseo.md#tailscale-연결)). 사람이 할 일은 두 가지다.

1. 새 기기에서 Tailscale 앱과 Infisical에 로그인한다(`infisical login`). bootstrap이 데몬 비밀번호를 맞추고 Tailscale 주소를 열고 relay를 끈다.
2. 그 기기의 serverId(`paseo daemon status`)와 work 값, Paseo에 보일 이름(선택)을 배치표 `HOST_WORK`에 한 줄 넣는다. 다음 자동 갱신(10분 이내)에 tailnet의 다른 기기들이 이 기기를 host로 등록하고, 이 기기도 배치표의 다른 기기를 등록한다. `paseo host ls`로 확인한다.

다른 사람도 연결하는 공용 기기에는 다른 기기를 host로 등록하지 않고(공용 기기의 `paseo host ls`가 비어 있게) 다른 기기가 공용 기기를 등록하는 방향만 남긴다. 배치표에서 그 기기의 work에 `공용`을 붙이면 자동 등록이 그 기기에서는 다른 기기를 등록하지 않는다. 공용 기기에 연결한 사람은 그 기기에 등록된 기기까지 경유로 조작할 수 있기 때문이다([데몬 권한](agents/paseo.md#새-기기에서)). 공용 기기의 작업 결과는 세션 응답에 남긴다.

기기 이름·주소·키·비밀번호는 이 공개 저장소에 기록하지 않는다. 데몬 설치·시작과 host 등록은 별개다([Paseo](agents/paseo.md#새-기기에서)).

### verifier

무거운 검증을 맡는 기기. 다른 기기가 결과 로그만 읽어 간다.

이 역할이 켜지면 에이전트 Chrome·Paseo 데몬·Paseo 업그레이드 자동 시작을 끄고, 로그 디렉터리와 읽기 전용 SSH를 준비한다.

작업 기기가 검증도 맡으면 `--shared`로 켠다. 상태 파일에 `shared=1`을 기록하고, 다시 적용할 때도 저장된 값을 쓴다. `--dedicated`로 전용으로 되돌린다. 공유 역할은 에이전트 Chrome·Paseo 데몬·Paseo 업그레이드 자동 시작을 끄지 않고 이 기기 종류의 원래 등록을 유지한다. 재적용은 실행 중인 등록을 내렸다 올리지 않는다. 내용이 바뀌었으면 수동 작업 대기로 알리고 paseo·browser 단계에 맡긴다.

메모리는 기존 `--colima-memory`로 정한다. VM은 작업과 검증이 같이 쓰므로 `max(지금 값, 6)` 이상을 준다. 선택지 없이 처음 켜면 기본 6 GiB로 줄일 수 있다. 검증 피크는 VM 약 6 GiB, 호스트 node 최대 약 6 GiB다. 제품 저장소의 검증은 VM CPU 4개를 요구하는데 role은 `cpu:`를 바꾸지 않으므로 직접 확인한다.

```sh
./bootstrap.sh role add verifier --ssh-key <공개키 파일>   # 처음 한 번. 로그를 읽을 기기의 공개키
./bootstrap.sh role add verifier --colima-memory 8        # 값 바꾸기 (키는 저장된 것을 씀)
./bootstrap.sh role add verifier --shared                 # 작업 기기 겸용 (--dedicated로 되돌림)
./bootstrap.sh role status verifier                       # 0 준비 완료, 2 수동 작업 대기, 1 실패·꺼짐
./bootstrap.sh role remove verifier                       # 끄기
```

켜면 하는 일 (여러 번 실행해도 같다):

- colima 메모리: `~/.colima/default/colima.yaml`의 `memory:`를 기본 6 GiB로 바꾼다(`--colima-memory`로 변경). 원래 값을 기록한다. 실행 중인 VM은 다시 시작하지 않으므로 다음 시작부터 적용된다. colima 설정이 아직 없으면 `colima start --memory 6`을 한 번 실행한 뒤 다시 켠다.
- colima 자동 시작: 일반 기기는 수동 시작이 기본이다. verifier role은 `brew services start colima`로 사용자 로그인 서비스를 등록한다(sudo 사용 안 함). 이미 등록돼 있으면 start를 다시 호출하지 않는다. 상태 파일의 `colima_service=role|existing|pending`에 소유 여부를 기록한다. 등록 미시도는 `pending`으로 두고 실제 start 직전에만 `role`로 바꾼다(일부 등록 후 실패해도 복원 가능). `pending` 중 외부에서 등록한 서비스는 remove가 보존하고 재적용하면 `existing`으로 기록한다. 기존 역할 파일은 첫 관측 때 기존 서비스를 보존한다. 인스턴스 설정이 없으면 수동 준비 후 재적용할 때 등록한다. 실행 중인 VM은 재시작하지 않는다.
- guest 시계: `${COLIMA_HOME:-~/.colima}/_lima/_config/override.yaml` 한 파일에 system provision을 둔다(`LIMA_HOME`이 명시되면 그 아래 `_config/override.yaml`). Lima 전역 override이므로 **그 LIMA_HOME의 모든 Lima 인스턴스**에 적용된다. 기준 디렉터리(명시한 `LIMA_HOME`, 없으면 Colima 디렉터리)가 없으면 생성하지 않고 수동 대기(2)로 알린다. `colima start` 후 `./bootstrap.sh role add verifier`를 다시 실행한다. 파일이 없으면 원자적으로 생성하고, 내용이 같으면 쓰지 않는다. 기존 파일이 다르면 보존하고 clock 항목만 실패로 알리며 다른 role 설정은 계속한다. clock 기능은 colima.yaml을 편집하지 않는다. override는 Colima 0.10.3의 start·stop·update·delete가 덮어쓰거나 지우지 않아, 표준 delete 후 새 VM에도 provision이 적용된다. Lima/Colima home 자체를 수동 삭제한 경우에는 role을 다시 적용한다.
- guest 즉시 적용: add 때 기본 VM이 실행 중이면 `/etc/systemd/system/lima-guestagent.service.d/10-no-clock-write.conf`를 확인한다. 내용은 정확히 `[Service]\nCapabilityBoundingSet=~CAP_SYS_TIME\n`이다. 같으면 쓰기·reload·재시작 없이 "이미 적용됨"을 표시한다. 없으면 파일을 쓰고 `systemctl daemon-reload`·`systemctl try-restart lima-guestagent`를 실행한다. 다른 수동 파일은 현재 보존하지만 다음 VM 부팅 때 provision이 교체한다고 알린다. 부팅 provision은 파일이 없거나 다를 때 정해진 내용으로 맞춘 뒤에만 reload·재시작한다. 소유자의 기존 수동 조치 기기에서는 첫 add에 override와 소유 메타데이터만 추가되고, 다음부터 변화가 없다. guest marker는 만들지 않으며 VM 전체를 재시작하지 않는다.
- guest NTP: 기존 `systemd-timesyncd`를 유지하며 chrony를 설치하지 않는다. 소유자가 timesyncd active인 기기에서 이 drop-in만 적용해 역행 0을 확인했다. [upstream 원인·chrony workaround](https://github.com/lima-vm/lima/issues/5543)와 [수정 PR](https://github.com/lima-vm/lima/pull/5565)은 별개로 추적한다. 확인 기준 Lima는 2.2.0이며 수정 버전 도입 후 조치 필요성을 재평가한다. timesyncd는 작은 오차를 서서히 보정하고 큰 오차는 step하므로 장기 drift·절전 복귀·NTP 불통이면 `colima --profile default ssh -- timedatectl timesync-status`로 확인하고 chrony 필요성을 별도 판단한다. `role status`가 limactl 버전과 재평가 안내를 표시한다.
- 자동 시작 끄기(`--shared`면 유지): 에이전트 Chrome, Paseo 데몬, Paseo 업그레이드를 등록하지 않고 있으면 내린다. 이미 떠 있는 Paseo 데몬과 실행 중인 에이전트 Chrome은 끄지 않는다(이 명령을 Paseo 세션에서 실행할 수 있어서). Chrome은 끝내거나 다음 로그인부터 꺼진다.
- 로그 디렉터리: `~/.local/state/verifier/logs`(권한 700). 검증을 돌리는 쪽이 여기에 로그를 남긴다. 이 경로가 그쪽과의 약속이다.
- 읽기 전용 SSH: `~/.ssh/authorized_keys`에 `restrict,command="<홈>/.local/bin/verifier-logs" … bootstrap-role-verifier` 한 줄을 넣는다(홈은 절대 경로로 쓴다). 이 키로 접속하면 어떤 명령을 보내도 `verifier-logs`만 실행되고, 로그 디렉터리의 파일을 `ls`, `tail [-n N] <파일>`, `cat <파일>`로만 읽는다. 같은 키가 제한 없는 다른 줄에 있으면 읽기 전용이 되지 않으므로 고치지 않고 실패한다.

  ```sh
  ssh <verifier 기기> ls
  ssh <verifier 기기> tail -n 200 <파일>
  ```

override 생성 직전에 상태 파일에 `clock_override=role`을 기록한다. 이미 있던 동일 파일은 소유하지 않는다. remove는 role이 만든 override가 여전히 바이트 단위로 같을 때만 지우며, 다른 내용으로 바뀌었으면 경고와 함께 파일을 보존하고 역할 제거는 완료한다. 인스턴스가 없어도 제거할 수 있다. **guest drop-in은 지우지 않고 남긴다.** 그 파일은 VM 재생성 시 사라지며, 제거 후에는 다음 VM에 다시 설치되지 않는다. 기존 수동 파일과 role 설치 파일을 구분하는 guest 기록은 두지 않는다.

끄면 role이 등록한 colima 서비스만 `brew services stop colima`로 해제한다(서비스로 실행 중인 VM도 멈출 수 있음). 기존 서비스나 소유 기록이 없는 구버전 역할의 서비스는 보존한다. 해제 실패 시 소유 기록을 남겨 다시 실행할 수 있다. colima 값이 아직 verifier 값일 때만 원래대로 돌리고, 넣은 줄과 `verifier-logs`를 지우고, 자동 시작을 기기 종류에 맞게 다시 등록한다. 로그는 지우지 않는다(빈 디렉터리만 정리).

로그 읽기 키는 하나만 저장한다. 다른 키로 add하면 거절한다. 로그를 읽을 작업 기기를 바꾸려면 먼저 아래 [run 사이 점검·정리 절차](#run-사이-점검정리-절차)의 1·2단계로 실행이 없는지 확인하고 loop를 내린다. remove가 role이 등록한 colima 서비스를 멈춰 진행 중인 회차를 끊을 수 있기 때문이다. 그다음 `role remove verifier`(위 끄기)와 새 키로 `role add verifier --ssh-key <새 공개키 파일>`을 실행하고, `role status verifier`가 0이 된 뒤 7단계로 loop를 올린다. remove가 상태 파일을 지우므로 기본값이 아닌 `--colima-memory`·`--shared`도 함께 준다.

verifier를 다른 기기로 옮기는 순서와 작업 기기 쪽 후속 조치는 제품 저장소 verifier runbook의 기기 이전 절을 따른다.

`role status`는 **clock override·실행 중인 기본 guest의 drop-in·unit CapabilityBoundingSet**, **colima 자동 시작 설정**, **지금 Docker 응답**, **공유·전용**을 따로 보고한다. 공유 역할은 세 자동 시작이 등록돼 있는지, 전용 역할은 자동 시작이 꺼졌는지 확인한다. Docker는 현재 context·`DOCKER_HOST` 대신 기본 colima 소켓(`~/.colima/default/docker.sock`, `COLIMA_HOME` 반영)에 `docker info`로 확인한다. 종료 코드는 다음과 같다(실패 1이 대기 2보다 우선):

- **0 준비 완료**: 자동 시작 등록·소유 기록, Docker 응답과 기존 역할 검사가 모두 정상이다. 인자 없는 `role status`는 켠 역할이 없어도 기존처럼 0이다.
- **2 수동 작업 대기**: colima 인스턴스 설정이 없어 최초 준비가 필요하거나(등록 미시도 `pending` 포함), 원격 로그인이 꺼져 있거나, 실행 중인 에이전트의 등록 해제가 대기 중이다.
- **1 실패·꺼짐**: 명시한 역할이 꺼져 있거나, 서비스 조회 실패·미등록·소유 기록 누락, 인스턴스가 있는데 Docker 미응답(CLI 없음 포함), 기존 설정 어긋남이다. 등록만으로 실행 준비 완료라고 판정하지 않는다.

사용자 작업:

- macOS 원격 로그인 켜기: 시스템 설정 > 일반 > 공유 > 원격 로그인. 꺼져 있으면 `role status`가 수동 작업 대기(2)로 알린다.
- (선택) 이 기기에서 코딩 에이전트를 쓰지 않으면 Claude Code(`claude` 안에서 `/logout`)와 Codex(`codex logout`)에서 로그아웃한다.

#### run 사이 점검·정리 절차

`./bootstrap.sh role status verifier`와 verifier 역할을 켠 기기의 `./bootstrap.sh doctor`는 swap 사용량 8 GiB 이상(macOS는 swap 총량이 동적이라 비율은 저하를 나타내지 못한다), `fseventsd` RSS 2 GiB 이상을 경고한다. `nightly-local-check` 실행이 없는데 `console-<uuid>-*` 컨테이너가 2시간 넘게 실행 중이어도 경고한다. 컨테이너 검사는 기본 colima가 없거나 꺼져 있으면 건너뛴다. 이 경고는 기존 종료 코드를 바꾸지 않으며, 삭제·재시작·sudo를 자동 실행하지 않는다.

경고가 있으면 사람이 다음 순서로 점검한다. 실행 중인 run이 있으면 끝날 때까지 기다린다. 아래 `<verifier-loop 라벨>`에 넣을 실제 값은 제품 저장소 verifier runbook을 따른다.

1. Paseo Verifier 화면이나 `pgrep -f nightly-local-check`(PID만 출력)로 실행이 없는지 확인한다.
2. 새 run이 시작되지 않도록 `launchctl bootout "gui/$(id -u)/<verifier-loop 라벨>"`로 loop를 내린다. 내리는 사이 실행이 시작됐을 수 있으므로 프로세스 종료도 다시 확인한다.
3. 제품 저장소 verifier runbook의 `termination-unconfirmed` 복구 절을 확인한다. marker가 있으면 lane·프로세스 종료 확인과 복구 조건을 따른다. 살아 있거나 소유자를 모르는 작업은 정리하지 않는다.
4. `docker --host "unix://${COLIMA_HOME:-$HOME/.colima}/default/docker.sock" ps`로 남은 `console-<uuid>-*` lane 컨테이너를 확인하고, 종료된 run의 잔여물임을 확인한 이름만 같은 소켓의 `docker rm -f <확인한 컨테이너 이름...>`로 삭제한다.
5. `fseventsd` 메모리가 큰 경우 `sudo killall fseventsd`로 재시작한다. 사람이 직접 실행하며 관리자 인증이 필요하다.
6. swap 대부분을 colima VM이 차지하면(`top -o cmprs`에서 `com.apple.Virtualization.VirtualMachine`) `brew services restart colima`로 VM을 다시 띄운다. 오래 켜 둔 VM은 게스트 메모리를 놓지 않아 호스트에서 압축·swap으로 쌓인다. 데이터 볼륨은 유지되며, 같은 VM의 다른 컨테이너도 잠시 멈췄다가 다시 뜬다.
7. `launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/<verifier-loop 라벨>.plist"`로 loop를 다시 올린다.

**`~/Library/Caches/pnpm`은 지우지 않는다.** 이 절차의 정리 대상이 아니며 다음 run에서 의존성을 다시 받는 부담을 만든다. nightly 실행·복구·대기열의 자세한 절차는 위 runbook을 따른다.

## 새 기기 없이 시험하기

설정 병합·파일 보존·실패 판정은 `node --test scripts/*.test.mjs`로 검사하고, Python 스크립트는 `python3 -I scripts/<이름>.test.py`(`api-credits`, `paseo-api-key`, `pi-api-key`)로 검사한다. GitHub Actions(`.github/workflows/test.yml`)는 PR마다 macOS에서 `test`를 실행한다. 병합 결과를 첫 번째 부모인 base 커밋과 비교해 기존 일반 파일 `agents/paseo.md`의 본문만 바뀌면 `node --test scripts/agent-skills.test.mjs`와 `git diff --check`를 실행한다. 다른 파일 변경, 추가·삭제·이름 변경·파일 모드 변경 등이 있으면 전체 테스트를 실행한다. 테스트는 임시 경로와 외부 명령 대역을 사용하며 실제 홈·브라우저·인증을 바꾸지 않는다. 새 Mac의 전체 설치나 실제 브라우저 연결은 별도 검증이다.

전체 설치 검증에는 별도 Mac이나 macOS 가상 머신을 사용한다. `HOME`만 임시 경로로 바꾸는 방식은 외부 설치 프로그램의 시스템 변경까지 격리하지 못한다.

`doctor`의 Brewfile 검사는 Homebrew 등록 상태도 확인한다. Homebrew 밖에서 설치한 앱은 검사에서 빼고 "유지"로 표시한다. Homebrew 관리로 옮기는 방법은 [Homebrew 문서](development/homebrew.md#기존-앱-옮기기).

## 설정 파일

- `home/<묶음>/`은 `~`과 같은 구조다. 파일 단위로 심볼릭 링크하므로 `~/.zshrc`를 고치면 바로 저장소에 반영된다 (`git diff`로 보임).
- `.seed`로 끝나는 파일은 대상이 없을 때만 복사하고 기존 일반 파일은 그대로 둔다. 도구가 스스로 고쳐 쓰는 파일(Codex `config.toml`)용. Claude Code는 예외 경로 `home/claude/.claude/settings.json`을 같은 방식으로 처리한다. 저장소의 `settings.json`은 새 기기 초기값이며 링크하지 않는다. 전환 이후 변경은 기기 로컬에만 남으며 기기 사이 자동 설정 동기화는 끝난다. 기존 파일에 적용하는 값은 [메모리 끄기](agents/README.md#메모리)뿐이다.
- 기존 Claude Code `settings.json` 링크는 자동 갱신·일반 설치·기본 `--only dotfiles`에서 교체하지 않고 수동 작업 대기(pending)로 남긴다. 다른 단계와 갱신은 계속한다. 기존 기기는 Claude Code를 모두 종료하고 새로 실행하지 않는 동안 `./bootstrap.sh --only dotfiles --migrate-claude-settings`를 한 번 실행해야 한다. 명령은 `claude` 프로세스가 있거나 프로세스 조회에 실패하면 거부한다. 같은 디렉터리의 임시 파일에 현재 내용을 복사하고 아래 백업 경로에 보존한 뒤 링크와 내용을 재확인해 교체하며, 전환 후 내용도 검증한다. 전환 후 `./bootstrap.sh update`로 남은 pending을 정리한다. 전환 전에는 링크를 통한 설정 저장 때문에 갱신 보류가 다시 생길 수 있고, 같은 저장소 파일의 원격 값 변경도 기존 링크에 반영된다. 백업을 로컬 파일에 복사하면 내용을 복구할 수 있다 ([상세·실행 조건·롤백](agents/claude-code.md#설정)).
- 같은 내용을 두 도구가 쓰는 파일은 저장소 안에서 링크한다. Codex `AGENTS.md`와 Pi `~/.pi/agent/AGENTS.md`는 Claude Code `CLAUDE.md`를 가리킨다.
- Paseo 프로필은 `paseo` 단계에서 별도로 병합한다. 설정이 없으면 같은 단계가 앱 없이 첫 설정부터 한다([새 기기에서](agents/paseo.md#새-기기에서)). 기존 프로필 갱신은 [Paseo 문서](agents/paseo.md#설치와-갱신) 참고.
- [음성 키](agents/paseo.md#음성-키)는 Infisical 로그인이 준비된 기기에서 `paseo` 단계와 자동 갱신이 Infisical `services` 프로젝트의 `prod` 환경 `/ai`에 있는 키에 맞춘다. Paseo에 API 키를 직접 넣거나 Infisical 키로 실행하는 별도 provider·프로필은 만들지 않고(내장 provider의 인증은 해당 CLI가 관리), 예전 bootstrap이 만든 API provider·프로필은 같은 실행이 지운다.
- 직접 만든 스킬은 `agents/skills/`에서 관리한다. `orca` 단계(및 기존 `paseo` 단계)가 Claude(`~/.claude/skills`)·Codex(`~/.agents/skills`) 검색 경로에 같은 원본을 연결한다. 도구가 관리하는 기본 스킬과 구분해 `yw-` 접두사를 사용한다. 같은 이름의 다른 스킬이 있으면 덮어쓰지 않고 멈춘다. Orca의 `orchestration` 스킬은 같은 단계가 `orca skills install --skill orchestration`으로 설치하며, 이미 있는 다른 스킬은 `--force` 없이 보존한다.
- 기존 파일은 `~/.local/state/bootstrap/backup/<시각>-<번호>/`로 옮긴 뒤 연결한다. 되돌리려면 링크(`~/.zshrc` 등)를 지우고 백업 폴더의 파일을 제자리로 옮긴다.
- 기기마다 다른 설정은 `~/.zshrc.local`, `~/.gitconfig.local`에 둔다. 저장소에 넣지 않는다.
- API 키 같은 비밀값은 `~/.zsh_secrets`에 `export`로 두고 권한은 600으로 한다. `.zshrc`가 있으면 읽는다. 저장소에는 넣지 않고, 커밋 전에 gitleaks가 한 번 더 검사한다. 새 기기에서 필요한 값은 [Infisical 변수 찾기](#infisical-변수-찾기)를 보고 복사한다.
- 넣지 않는 것: 인증 파일(`auth.json`, gh `hosts.yml`), SSH 개인키, 각 도구의 세션·캐시·기록, 도구가 설치해 주는 스킬·플러그인(그 도구가 관리한다).

## Infisical 변수 찾기

두 프로젝트 모두 환경은 `prod`다. 변수 이름이나 서비스 이름으로 이 표를 검색한다. `*`는 계정이나 기기별 접미사를 뜻한다.

**`services` · 서비스 연동과 AI**

| 경로 | 변수 | 용도 |
|---|---|---|
| `/ai` | `GPT_API_KEY_*`, `ANTHROPIC_API_KEY_*` | 일반 API 호출, [Paseo 음성](agents/paseo.md#음성-키)은 GPT 키 사용. GPT 키는 Codex에서 거절되는 계정이 있어 Pi 등 일반 API로 부른다([risk-review](agents/risk-review.md)) |
| `/ai` | `DEEPSEEK_API_KEY` | [Pi에 DeepSeek 등록](agents/orca.md#deepseek-가져오기-pi) |
| `/ai` | `ELEVENLABS_API_KEY`, `FAL_AI_API_KEY`, `FIRECRAWL_API_KEY`, `FIREWORKS_API_KEY`, `TRIPO_API_KEY` | 각 서비스 API |
| `/ai-admin` | `GPT_ADMIN_KEY_*`, `ANTHROPIC_ADMIN_KEY_*`, `CREDIT_META` | 계정별 사용량 조회(`scripts/api-credits.py`, 읽기만 함). `CREDIT_META`는 계정별 기준액과 집계 시작일이다. 모든 계정에 둘 다 있어야 전송하고, 계정을 없앨 때는 키와 함께 그 항목도 지운다(남아 있으면 전송하지 않음). `*`는 대문자·숫자·밑줄 1~60자이며 어긋난 이름이 있으면 조회·전송하지 않는다 |
| `/cloudflare` | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Cloudflare 계정과 API 접근 |
| `/figma` | `ADMIN_TOKEN`, `COMMENT_READ_TOKEN` | Figma 관리와 댓글 조회 |
| `/npm` | `NPM_TOKEN` | npm 인증 |
| `/resend` | `RESEND_API_KEY` | 메일 발송 |
| `/sentry` | `SENTRY_API_KEY`, `SENTRY_INTERNAL_INTEGRATION_TOKEN` | Sentry API와 내부 연동 |

**`bootstrap` · 기기 설정과 운영**

| 경로 | 변수 | 용도 |
|---|---|---|
| `/paseo-hosts` | `HOST_WORK`, `PASEO_HOST_*`, `PASEO_DAEMON_PASSWORD` | [기기 배치](agents/paseo.md#작업-배치)와 [데몬 연결](agents/paseo.md#tailscale-연결) |
| `/paseo-hosts` | `SITES_CLI_ENROLLMENT` | 01 Sites 개인 Mac 등록용 override |
| `/slack` | `HERMES_SLACK_BOT_TOKEN` | Hermes의 Slack 봇 |
| `/verifier` | `VERIFIER_HEARTBEAT_URL`, `VERIFIER_STATUS_TOKEN` | verifier 상태 보고 |
| `/workspace` | `WORKSPACE_MASTER_KEY_B64` | workspace 마스터 키 |

## 구조

```text
install.sh            새 Mac 한 줄 설치 (저장소 받기 → bootstrap.sh)
bootstrap.sh          진입점
Brewfile              설치 목록
TOOLS.md              도구별 공식 문서 링크, 설치 방법을 고른 이유
home/                 ~에 연결할 설정 파일 (묶음별)
scripts/steps/        단계별 스크립트
scripts/*.mjs         설정 병합·스킬 배치 (같은 이름의 *.test.mjs가 테스트)
scripts/update.sh     변경 전파 (./bootstrap.sh update)
scripts/orca-serve.mjs  데스크톱 Remote Orca Server 자동 등록·텔레메트리 차단·검사 (orca 단계·doctor)
scripts/orca-plugins.mjs  Orca 플러그인(agents/orca-plugins.json) 멱등적 확인·설치 (orca 단계·doctor)
scripts/paseo-upgrade.sh  데스크톱 Paseo 새 버전 올리기 (./bootstrap.sh paseo-upgrade, 기존 Paseo 기기)
scripts/security-audit-skill.mjs  외부 security-audit 스킬을 고정 커밋으로 설치 (orca 단계·doctor)
scripts/sites-cli.mjs  개인 Mac의 01 Sites CLI 자동 연결 (자동 갱신이 매번 실행)
scripts/pi-api-key.py  Infisical의 DeepSeek 키를 Pi에 등록
scripts/ws.mjs        workspace 기록·일정 CLI (dotfiles 단계가 ~/.local/bin/ws로 연결)
scripts/api-credits.py  API 사용액을 조회해 workspace 설정 › AI › 사용량에 반영 (check는 조회만, push는 반영까지)
scripts/ui-review-deliver.mjs  결정의 새 답을 물어본 Paseo 에이전트에게 알림 (Sites·검토함 서버가 실행)
scripts/role.sh       기기 역할 (./bootstrap.sh role, roles 단계)
scripts/verifier-logs.sh  verifier 기기의 읽기 전용 SSH 강제 명령
scripts/doctor.sh     검증
scripts/snapshot.sh   저장소에 빠진 것 찾기
macos/                첫 부팅, 시스템 설정
development/          Homebrew, Node, git, 터미널, 컨테이너
agents/               코딩 에이전트별 설치·설정, 브라우저·GUI 작업
agents/skills/        직접 만든 스킬 (yw-*)
.githooks/            커밋 전 비밀값 검사
```
