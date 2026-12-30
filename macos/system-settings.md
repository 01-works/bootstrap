# 시스템 설정

기본값과 다르게 쓰는 설정만 적는다. 자동화된 것은 [scripts/steps/30-macos.sh](../scripts/steps/30-macos.sh)와 [35-power.sh](../scripts/steps/35-power.sh). 표의 "데스크톱"에는 [늘 켜두는 노트북](#늘-켜두는-노트북)도 들어간다.

| 설정 | 값 | 이유 | 자동화 |
|---|---|---|---|
| 키 반복 속도 | 빠르게 (`KeyRepeat 2`) | 터미널에서 커서 이동 | `macos` |
| 키 반복 시작 | 짧게 (`InitialKeyRepeat 15`) | 〃 | `macos` |
| 자동 대문자 | 끔 (`NSAutomaticCapitalizationEnabled`) | 명령·코드 첫 글자를 바꾸지 않게 | `macos` (앱을 다시 열면 반영) |
| 스페이스 두 번으로 마침표 | 끔 (`NSAutomaticPeriodSubstitutionEnabled`) | 〃 | `macos` (앱을 다시 열면 반영) |
| 화면 모드 | 다크 | | `macos` |
| 마우스 이동 속도 | 최대 (`com.apple.mouse.scaling 3`) | 기존 기기에서 쓰던 값 | `macos` (재로그인 후 반영) |
| 트랙패드 이동 속도 | `com.apple.trackpad.scaling 1.5` | 〃 | `macos` (재로그인 후 반영) |
| 스크롤 속도 | `com.apple.scrollwheel.scaling 1` | 〃 | `macos` (재로그인 후 반영) |
| Dock 아이콘 크기 | 42 | | `macos` |
| Dock 최근 사용한 앱 | 숨김 | 고정 항목만 보이게 | `macos` |
| Dock 자동 숨김 | `~/.config/bootstrap/dock-autohide` 파일이 있으면 켬. 없으면 기기 설정을 그대로 둠(macOS 기본값은 끔) | 메인 화면을 넓게. 아래로 마우스를 내리면 올라온다 | `macos` (`dock-autohide` 파일) |
| Dock 고정 항목 | 노트북: 앱, Google Chrome, Orca, 터미널, 시스템 설정 \| 다운로드. 데스크톱: 앱, Google Chrome, 터미널, 시스템 설정 \| 다운로드 | 데스크톱은 원격으로 쓰는 기기라 기본 앱만. Chrome Beta는 고정하지 않는다(Dock에서 띄우면 에이전트 전용 프로필이 아님) | `macos`, 처음 한 번만. 이후 직접 바꾼 Dock은 유지. 다시 적용하려면 `~/.local/state/bootstrap/dock-applied`를 지우고 `./bootstrap.sh --only macos` |
| 트랙패드 드래그 | 세 손가락으로 드래그하기 | 누른 채로 힘주지 않고 창·파일 이동 | `macos` |
| 배경화면 | 검정 단색 | | `macos` (처음 바꿀 때 System Events 제어 허용을 한 번 묻는다) |
| 디스플레이 배율 | 가장 작게 ("더 많은 공간") | 한 화면에 많이 보이게 | 손으로. 모니터마다 선택지가 달라 자동화하지 않는다 |
| 잠자기 (노트북) | 충전 중에만 끔 (`pmset -c sleep 0`). 배터리 설정은 그대로 | 충전기에 꽂아 두면 작업이 계속되게. 덮개를 닫으면 잠들 수 있다 | `power` |
| 잠자기 (데스크톱) | 끔 | 늘 켜두는 기기 | `power` |
| 화면 잠자기 (데스크톱) | 10분 (`lib.sh`의 `DISPLAY_SLEEP_MINUTES`) | 가만히 있으면 모니터를 끈다. 컴퓨터는 깨어 있어 에이전트·원격 접속은 계속된다 | `power` |
| 화면 보호기 | 사용 안 함 (`idleTime 0`) | 화면 보호기 대신 화면을 끈다 | `macos` |
| 네트워크로 깨우기 (데스크톱) | 켬 | 원격에서 깨우기 | `power` |
| 정전 후 자동 켜기 (데스크톱) | 켬 (`pmset autorestart 1`) | 전기가 돌아오면 스스로 켜진다. 노트북 하드웨어에는 없는 설정이라 적용·검사하지 않는다 | `power` |
| 원격 로그인, 화면 공유 (데스크톱) | 켬 | 원격 작업 | 손으로, `power`·doctor가 확인 ([원격 접속](#원격-접속)) |
| FileVault | 노트북 켬, 데스크톱 끔 | 데스크톱은 정전 뒤 원격 복구를 위해 끈다 ([원격 접속](#원격-접속)) | 손으로, doctor가 확인 |
| 자동 로그인 (데스크톱) | 켬 | 켜지면 바로 로그인해 Remote Orca Server·에이전트 Chrome·Tailscale이 뜬다 | `auth` (로그인 비밀번호를 한 번 물음) |
| Tailscale 키 만료 (데스크톱) | 끔 | 기본 180일 뒤 만료되면 밖에서 붙을 수 없다 | 손으로 (관리 콘솔), doctor가 확인 ([원격 접속](#원격-접속)) |
| iCloud 사진·메시지 | 끔 | 기기마다 사진·대화 기록을 받지 않는다 | 손으로 (공식 설정 명령 없음) |

## 원격 접속

밖에서는 늘 켜두는 기기(데스크톱, [지정한 노트북](#늘-켜두는-노트북))에 붙는다. 그 밖의 노트북은 붙는 쪽으로만 쓰고 원격 로그인·화면 공유를 켜지 않는다.

| 하려는 일 | 경로 |
|---|---|
| 에이전트 작업·워크스페이스·파일·터미널 | Tailscale + Remote Orca Server ([Orca 서버](../agents/orca.md#서버-늘-켜두는-기기)) |
| 화면 조작 | Tailscale + 화면 공유: Finder > 이동 > 서버에 연결(⌘K)에서 `vnc://<이 기기 Tailscale 이름>` |
| 터미널만 | Tailscale + `ssh <사용자>@<이 기기 Tailscale 이름>` ([SSH 키](../development/git.md#ssh-키)) |

어느 경로도 조회 전용이 아니다(접속한 사용자 권한으로 명령을 실행한다). 지정하지 않은 노트북을 접속 대상으로 쓰지 않는 것은 운영 원칙이고 기술적 차단은 아니다. 이 저장소에 push한 변경도 모든 기기에서 실행된다.

늘 켜두는 기기에서 한 번:

1. 시스템 설정 > 일반 > 공유에서 **원격 로그인**과 **화면 공유**를 켠다. 최신 macOS에서 명령어로 켜는 방법은 권한 제약이 있어 손으로 한다. doctor가 꺼져 있으면 수동 작업 대기로 알린다.
2. Tailscale 앱에 로그인하고 설정에서 로그인 시 실행을 켠다. doctor가 연결과 로그인 시 실행을 확인한다.
3. Tailscale 관리 콘솔 Machines에서 이 기기의 Disable key expiry를 누른다. 기기 키는 기본으로 180일 뒤 만료되어, 그대로 두면 그날부터 밖에서 붙을 수 없다. doctor가 만료가 켜져 있으면 날짜와 함께 수동 작업 대기로 알린다.

화면이 꺼져 있어도(10분 뒤) 화면 공유로 접속하면 켜진다.

정전·업데이트 뒤에도 밖에서 다시 붙을 수 있도록 늘 켜두는 기기는 다음처럼 둔다.

- 정전 후 전원이 돌아오면 자동으로 켜진다 (`pmset autorestart 1`, `power` 단계. 노트북 제외).
- FileVault를 끄고 자동 로그인을 켠다 (`auth` 단계). FileVault가 켜져 있으면 재시동 뒤 잠금 화면에서 멈추고, 그 상태에서는 Tailscale이 뜨지 않아 밖에서 접속할 수 없다. 이미 켜진 기기는 `sudo fdesetup disable`로 끄고, 복호화가 끝나면 `./bootstrap.sh --only auth`.
- 대가: 기기를 도난당하면 디스크와 그 안의 로그인 정보를 읽을 수 있다. 집·사무실처럼 물리적으로 안전한 곳에 둔 기기에만 쓴다. 로그인 비밀번호는 그대로이고, 화면이 꺼졌다 켜질 때 비밀번호를 묻는 설정도 유지한다.

## 늘 켜두는 노트북

서버처럼 늘 켜두는 노트북은 그 기기에서 파일 하나로 지정한다. 지정하지 않은 노트북은 그대로 노트북 기준(FileVault 켬)을 따른다.

```sh
config="${XDG_CONFIG_HOME:-$HOME/.config}/bootstrap" && mkdir -p "$config" && touch "$config/always-on"
sudo fdesetup disable        # FileVault가 켜져 있으면. fdesetup status가 "FileVault is Off."가 될 때까지 기다린다
./bootstrap.sh --only power,browser,orca,auth
./bootstrap.sh doctor
```

- 잠자기(배터리 포함), FileVault, 자동 로그인, Remote Orca Server·에이전트 Chrome 자동 시작, 원격 접속과 doctor 검사가 데스크톱과 같아진다. Dock은 처음 한 번만 적용하므로 이미 쓰던 기기는 바뀌지 않는다.
- FileVault를 끄면 분실·도난 때 디스크의 자료와 로그인 정보가 노출될 수 있다. 들고 다니는 노트북은 지정하지 않는다.
- 덮개를 닫으면 이 설정과 관계없이 잠든다. 열어 두거나, 충전기와 외장 디스플레이를 연결하고 닫는다.
- 배터리가 완전히 방전되어 꺼지면 스스로 켜지지 않을 수 있으니 충전기를 꽂아 둔다.
- 지정을 풀 때는 파일을 지우고 FileVault를 다시 켠다. 원격 로그인과 화면 공유가 더 필요 없으면 시스템 설정 > 일반 > 공유에서 끈다. 배터리 잠자기(`sudo pmset -b sleep 1`)와 등록된 Remote Orca Server는 자동으로 되돌리지 않는다.

## 세 손가락 드래그

`macos` 단계가 내장·외장 트랙패드 설정에 `TrackpadThreeFingerDrag=true`를 저장하고, 다른 드래그 방식인 `Dragging`·`DragLock`은 끈다. 이미 같은 값이면 건너뛴다.

이 단계만 다시 적용하려면 시스템 설정 앱을 닫고 `./bootstrap.sh --only macos`를 실행한다. 키보드·다크 모드·Dock 설정도 함께 적용된다. 로그아웃 후 다시 로그인하고 동작을 확인한다. 반영되지 않으면 재시동하거나 아래 경로에서 직접 설정한다.

수동 설정: **시스템 설정 > 손쉬운 사용 > 포인터 제어 > 트랙패드 옵션 > 드래그에 트랙패드 사용**을 켜고, 드래그 스타일을 **세 손가락으로 드래그하기**로 선택한다. macOS 버전에 따라 설정 이름이나 내부 키 동작이 달라질 수 있다. [Apple 설정 안내](https://support.apple.com/ko-kr/102341).

## 바꾸고 싶을 때

1. 시스템 설정에서 직접 바꿔 본다.
2. 어떤 값이 바뀌었는지 찾는다: 바꾸기 전후로 `defaults read > before.txt`, `defaults read > after.txt` 하고 `diff`.
3. `30-macos.sh`에 `set_default` 한 줄을 추가하고 이 표에도 적는다.
