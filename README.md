# bootstrap

새 Mac을 받아서 내 작업 환경으로 만드는 저장소. macOS 초기 설정, 개발 도구, 코딩 에이전트까지.

사내 업무 앱과 자사 제품의 용도·접속 방법은 [서비스 이름](home/claude/.claude/CLAUDE.md#서비스-이름)에서 확인한다.

## 새 Mac에서

고를 것 없이 정해진 값으로 진행한다. 사람이 할 일은 본인 확인(비밀번호·로그인·macOS 권한 허용)뿐이다. 순서와 값은 [macos/initial-setup.md](macos/initial-setup.md).

1. **첫 부팅**: 언어, Wi-Fi, Apple 계정, FileVault(노트북만. [늘 켜두는 노트북](macos/system-settings.md#늘-켜두는-노트북)은 제외) (5분)
2. **한 줄 설치**: Apple Silicon·Intel Mac 모두 같은 한 줄을 터미널에 붙여 넣는다. 처음에 관리자 비밀번호를 한 번 묻고, 끝날 때 GitHub 로그인을 연다 (20~30분)

   ```sh
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/01-works/bootstrap/main/install.sh)"
   ```

3. **로그인**: 설치가 끝나며 열어 준 앱(Orca·Tailscale 포함)에 로그인(Chrome Beta에는 직접 로그인하지 않는다), 터미널에서 `claude`·`codex` 첫 실행, [Orca](agents/orca.md) 계정 등록(`orca account add --agent claude|codex`). 늘 켜두는 기기는 Tailscale 로그인 후 `~/dev/bootstrap/bootstrap.sh --only orca`로 Remote Orca Server를 등록한다. 새 클라이언트는 이미 연결된 기기의 `node scripts/orca-invite.mjs issue`와 새 기기의 `join`으로 서버 전체에 연결한다([Orca](agents/orca.md)). [Infisical](#infisical-변수-찾기)이 필요한 기기는 초기 환경 변수 복사, Antigravity 에이전트를 쓸 기기는 `agy` 첫 실행, Pi를 쓸 기기는 Pi 설치와 [DeepSeek 가져오기](agents/orca.md#deepseek-가져오기-pi), workspace 기록을 남길 기기는 `ws login <workspace 주소>` (10분)
4. **화면 설정**: 새 터미널에서 `~/dev/bootstrap/bootstrap.sh doctor`. 실패·대기를 해결하고 마지막의 "직접 확인할 것"을 처리한다 (5분)

한 줄 설치는 Xcode 명령줄 도구(설치 창 없이)부터 저장소 받기(`~/dev/bootstrap`), 모든 단계, 최종 doctor까지 이어서 한다. 중간에 멈추면 같은 한 줄을 다시 실행한다. 이미 받은 기기에서는 저장소를 갱신(fast-forward)한 뒤 실행한다. 할 일만 보려면 끝에 ` install --dry-run`, 다른 위치에 받으려면 앞에 `BOOTSTRAP_DIR=<경로>`를 붙인다.

**01 Sites**는 `agents` 단계에서 설치한다. `sites --help`로 설치를, `sites orgs`로 조직 접근을 확인한다. 기존 ‘내 컴퓨터’ 연결이 있으면 그 계정을 먼저 쓴다. 없으면 Sites 계정 메뉴 ‘내 컴퓨터’에서 명령을 받아 직접 연결한다.

기존 배치표 방식은 초기 설정 때만 `node scripts/sites-cli.mjs`로 직접 실행한다. 자동·수동 bootstrap 갱신은 Infisical을 조회하거나 Sites 연결을 바꾸지 않는다. 배치표로 등록한 기기는 서버 배치표가 만료되면 기존 인증도 중단되므로 ‘내 컴퓨터’에서 직접 연결한다.

- 배치표: Infisical `bootstrap` 프로젝트 `prod` `/hosts`의 `HOST_WORK`. 줄마다 `<기기 ID> <work 값> [이름]`이고 `#`부터 줄 끝은 주석이다. work 값은 쉼표로 잇는다(뜻은 [Orca 서버](agents/orca.md#서버-늘-켜두는-기기)). 다른 사람도 연결하는 공용 기기는 work에 `공용`을 붙인다. 기기 이름·주소·키·비밀번호는 이 공개 저장소에 기록하지 않는다.
- 배치표에서 이 기기를 찾는 ID는 `~/.config/bootstrap/host-id`다. `XDG_CONFIG_HOME`과 관계없이 이 경로에 둔다. ID가 없으면 등록을 건너뛴다.
  - 처음 등록하는 Mac은 `mkdir -p ~/.config/bootstrap && uuidgen > ~/.config/bootstrap/host-id`로 한 번 만들고, 그 값과 work 값을 배치표에 한 줄 넣는다.
  - 예전에 Paseo를 쓰던 Mac은 `~/.paseo/server-id` 값이 배치표의 ID다. 새 ID를 만들지 말고 그 값으로 `host-id`를 한 번 만든다.
  - `host-id`가 비었거나 일반 파일이 아니면 연결과 해제를 모두 보류한다. 배치표에 있는 ID로 맞춘다.
- 등록에는 `HOST_WORK`와 같은 위치의 `SITES_CLI_ENROLLMENT` 개인 override가 필요하다. 공유값은 `disabled`다. 공용·미등록 Mac은 등록 대상에서 제외한다. 개인 override를 가진 Infisical 프로필은 공용 Mac에 로그인하지 않는다.
- 서버 Mac의 운영자가 지정한 계정에만 연결한다. 서버 Mac에서 초기 등록을 실행하면 배치표에 있는 모든 대상 기기의 등록 증명 해시를 다시 만들고 기존 기기를 포함해 인증 기한을 실행 시점부터 24시간으로 다시 설정한다. 다른 Mac의 배치표 등록도 이 기간에만 가능하다. 만료 후에는 ‘내 컴퓨터’에서 직접 연결한다. 기기 키는 각 Mac의 `~/.01-sites/cli.json`에만 둔다. Sites ‘내 컴퓨터’에서 해제하면 같은 등록 증명으로 다시 연결되지 않는다.
- 새 프로젝트 등록과 최초 선언은 [자사 서비스 공통 기준](#자사-서비스-공통-기준)을 따른다.

도구별 공식 문서와 설치 방법을 고른 이유는 [TOOLS.md](TOOLS.md). 설치가 실패하면 여기부터 본다.

브라우저 작업은 [Orca 내장 브라우저](agents/browser.md), 네이티브 앱 GUI 작업은 [Computer Use](agents/computer-use.md)를 쓴다. Computer Use는 앱 설치와 별개로 기기마다 활성화·권한 설정이 필요하다.

## 외장 디스크 백업 (선택)

Brewfile의 [restic](https://restic.readthedocs.io/)으로 여러 원본을 전용 저장소 하나에 보관한다. 서비스마다 고유한 태그 하나를 쓴다. 중복 자료가 줄지만 저장소 손상은 여러 서비스에 영향을 준다. [빈 암호](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html#repositories-with-empty-password)를 사용하므로 디스크를 읽을 수 있는 사람이면 누구나 복원할 수 있다. 별도 장소의 사본도 유지한다. bootstrap은 예약 작업이나 저장소를 만들지 않는다.

### 소유자가 처음 한 번

1. 저장소 밖 `~/.config/bootstrap/service-backup.json.pending`에 로컬 설정을 준비한다. 예시는 아래와 같다. `volume`에는 실제 마운트 경로, `uuid`에는 `diskutil info`의 Volume UUID, `repository`에는 볼륨 바로 아래 전용 폴더 이름을 넣는다. 각 원본은 절대 경로로 지정한다.

   ```json
   {
     "volume": "/Volumes/REPLACE", "uuid": "REPLACE", "repository": "backups",
     "sources": {
       "sample": {"path": "/absolute/example"},
       "copy": {"path": "/absolute/archive", "latest": "*.snapshot"}
     }
   }
   ```

   폴더 전체 또는 수정 시각 기준 36시간 이내의 최신 완료 파일을 쓴다. 활성 SQLite는 원본에 넣지 말고 온라인 백업 사본을 준비한다. 일일 폴더는 `daily`에 날짜 형식, `revision`·`dump`·`data`·`usage`에 폴더 안의 상대 경로를 지정한다. 버전 기록에 usage 줄이 있으면 추가 사본도 있어야 한다.

2. 아래 경로를 설정에 맞게 바꾼다. 연결된 디스크의 마운트 경로와 UUID를 직접 대조한 뒤에만 초기화한다.

   ```sh
   repo=/Volumes/REPLACE/backups
   mkdir -m 700 "$repo" && restic -r "$repo" --insecure-no-password init
   ```

   SSD를 버리거나 남에게 줄 때는 지운다.

3. 검토와 승인 뒤 설정을 활성화하고 수동 실행한다. 외장 볼륨·알림 권한은 소유자가 확인한다.

   ```sh
   cd ~/dev/bootstrap
   mv -n ~/.config/bootstrap/service-backup.json.pending ~/.config/bootstrap/service-backup.json
   nice /usr/bin/python3 -I scripts/service-backup.py && echo 정상
   /usr/bin/python3 -I scripts/service-backup.py --status && echo 정상  # 첫 시험 복원과 평문 삭제는 아래 ‘새 기기에서 복구’ 절을 따른다.
   ```

4. 복원까지 확인한 다음 로그인 뒤 하루 한 번 실행할 작업을 별도로 등록한다. 절대 경로의 스크립트, Homebrew를 포함한 PATH, 내장 디스크의 로그 경로를 지정한다. 재부팅 후 무인 실행과 분리 시 실패 알림을 확인한다. 백업 상태 알림을 받으려면 자동 갱신 작업도 켜 둔다.

`lockf`로 중복 실행을 막고 기본 `restic unlock`으로 오래된 잠금만 정리한다. 서비스별 백업이 성공해야 해당 태그의 `forget --keep-daily 7 --keep-weekly 4`를 실행한다. 전체 작업 뒤 `prune`은 한 번만 실행하고, 실패해도 각 백업의 성공 시각은 유지한다. 일간·주간이 겹치므로 합계가 11개보다 적을 수 있다. 첫 실행과 마지막 검사 성공 7일 뒤 전체 `check --read-data`를 한다. 실패한 단계와 코드는 stderr에 남고 마지막에 실패를 알린다. `~/.local/state/bootstrap/service-backup/`의 태그별 파일 수정 시각으로 백업 성공 시각을 기록한다. `latest`는 원본 파일의 수정 시각을 쓴다. 원본이 36시간보다 오래됐거나 현재보다 60초 넘게 앞서면 거부하고, 60초 이내로 앞서면 현재 시각을 쓴다.

`--status`는 백업 디스크에 접근하지 않고 다음 중 하나라도 해당하면 실패한다. 자동 갱신 작업은 문제가 해소될 때까지 하루마다 알린다.

- 서비스별 백업 성공 기록이 없거나 48시간이 넘었다(`latest`는 원본 시각 기준).
- 저장소 정리(`prune`)나 검사(`check`)가 실패했다. 각 단계의 실패 기록은 해당 단계가 성공해야 지워진다.
- 마지막 검사 성공 후 14일이 넘었다. 검사 기록이 없으면 업데이트 후 첫 백업 시도 전까지만 유예한다.

백업 종료 코드 3은 일부 파일을 읽지 못했다는 뜻이다. 불완전한 스냅샷도 보존 개수에 포함될 수 있으므로 원인을 해결하고 백업을 다시 실행한 뒤 복원할 날짜를 확인한다. `check` 실패 시 [restic 공식 복구 절차](https://restic.readthedocs.io/en/stable/077_troubleshooting.html)를 따른다.

### 원격 완료본 받기 (선택)

원본별로 `{"ssh":"user@example","identity":"/absolute/key","export":"copy","sqlite":"*.db"}`처럼 계정과 호스트, 전용 키 절대 경로, 요청 이름과 검사할 SQLite 파일 패턴 하나를 지정한다. SSH 설정 파일과 에이전트를 쓰지 않는다. 호스트 키를 별도 경로로 대조해 known_hosts에 등록한다. 송신 측에서 수신 기기 IPv4와 강제 명령으로 제한한 키만 사용한다. 강제 명령은 정확히 허용한 이름만 받아 표준 입력을 무시하고 tar를 보낸다. 첫 항목은 `index.json`으로 원본 시각(Unix 초)과 상대 경로별 SHA-256을 `{"at":0,"files":{"sample.db":"..."}}` 형식으로 담는다. 나머지는 목록에 있는 일반 파일만 보낸다.

로컬 백업 뒤 원본마다 전체를 받는다. 전송은 각각 30분으로 제한한다. 내장 디스크의 상태 폴더에 원본과 압축 해제한 DB, 여유 공간 1GiB를 확보한다. 36시간 이내의 목록과 모든 파일의 SHA-256, SQLite 무결성을 확인하고 원본 시각을 성공 기록에 쓴다. 임시 사본은 성공·오류 시 지운다. 강제 종료로 남은 전용 폴더는 다음 백업 시작 때 잠금 안에서 정리한다. 첫 복원은 아래 절차로 검증한다.

### 새 기기에서 복구

restic을 설치하고 디스크를 연결한다. 새 마운트 위치에 맞게 저장소 경로를 지정한다. 목록에서 원하는 스냅샷 ID를 골라 빈 비공개 폴더에 복원하고 내용을 확인한 뒤 운영 복구 절차를 따른다.

```sh
brew install restic
repo=/Volumes/REPLACE/backups
restic -r "$repo" --insecure-no-password snapshots
restic -r "$repo" --insecure-no-password check --read-data
target=$(mktemp -d)
restic -r "$repo" --insecure-no-password restore SNAPSHOT_ID --target "$target" --verify
```

복구를 마치면 이번에 만든 평문 임시 폴더를 확인하고 삭제한다.

## 자사 서비스 공통 기준

새로 만드는 자사 웹 서비스와 사내 업무 앱에 적용하되, UI 설계는 기존 내부 서비스에도 적용한다. 고객 프로젝트와 화면 없는 API·CLI는 이 체크리스트의 대상에서 제외한다. 기존 제품은 해당 저장소의 UI·권한·배포 지침을 먼저 확인하고, 공통 기준과 다른 선택과 이유를 제품 문서나 이슈에 남긴다.

### 시작 체크리스트

명령과 옵션은 `sites --help`, 선언·SDK·재촬영의 상세 절차는 01 Sites 저장소의 최신 CLI 문서에서 확인한다.

- [ ] **공통 모듈** — 비공개 workspace 저장소의 `packages/service-kit/README.md`를 먼저 읽고 이미 있는 모듈은 재사용한다.
- [ ] **등록과 선언** — `sites orgs`와 `sites`로 소속 조직과 기존 프로젝트를 찾는다. 프로젝트가 없으면 `sites project create <조직ID> <이름> --login <이메일>`로 주소 없이도 시작한다. 조직도 새로 만들 때만 `sites org create <이름> --login <이메일>`을 먼저 쓴다. 프로젝트 관리자가 핵심 화면·상태·흐름을 `sites declaration <프로젝트ID> --set new < sites.json`으로 처음 저장한다. 기존 선언은 `sites declaration <프로젝트>`로 읽고 반환된 기준값으로 갱신한다.
- [ ] **UI 설계** — 내부 서비스는 신규·기존 모두 Astryx 공식 페이지 템플릿에서 가까운 흐름을 골라 Neutral 테마와 기본 컴포넌트를 직접 쓴다. 공개 홈페이지와 게임·3D 화면, 소유자가 정한 예외는 제외한다. 목록 순서 변경은 드래그를 기본으로 하고 위·아래 단추를 따로 두지 않으며, 끌기 손잡이는 키보드로도 조작할 수 있어야 한다.
- [ ] **화면 검수** — [브라우저 확인과 리뷰](agents/skills/yw-model-routing/SKILL.md)를 거치고 사용자가 확인할 화면은 `sites candidate add`로 올린다. `sites feedback`으로 미해결 의견을 확인하고 수정·검증 뒤 `sites reply`와 `sites resolve`로 처리한다.
- [ ] **앱 안 피드백** — 피드백 SDK를 허용된 사용자에게만 제공한다. 앱에서 대상 권한을 확인하고 Sites에서 프로젝트와 정확한 원본을 허용한다. 저장에는 본인의 Sites 프로젝트 피드백 권한이 필요하다. 복사 길게 누르기는 별도 일회 허가가 필요하다. 민감한 영역은 선택에서 제외한다.
- [ ] **배포 후 자동 갱신** — 배포 성공 뒤 같은 빌드의 합성 데이터 예시로 `sites deployed`를 실행한다. 선언한 화면을 1280·768·390 폭으로 다시 찍고 누락·실패는 배포를 되돌리지 않고 재시도한다. 자동 갱신과 사용자 화면 확인은 별개다.

## 모든 기기가 같은 세팅

직접 쓰는 노트북이든 늘 켜두는 데스크톱이든 같은 것을 설치하고 같은 설정 파일을 연결한다. 기기마다 다른 것은 다섯 가지뿐이다. 늘 켜두는 노트북은 `~/.config/bootstrap/always-on` 파일로 지정하면 아래 데스크톱 기준을 따른다([늘 켜두는 노트북](macos/system-settings.md#늘-켜두는-노트북)).

- 전원: `power` 단계가 배터리 유무와 위 지정으로 판단해서, 노트북은 충전 중에만 잠들지 않게 하고 데스크톱은 늘 켜둔다(화면은 가만히 있으면 끈다).
- 자동 시작: 데스크톱은 로그인할 때 Remote Orca Server(`com.stablyai.orca.serve`)와 에이전트 Chrome을 띄운다. 노트북은 필요할 때 시작한다.
- 재시동 복구: 데스크톱은 FileVault를 끄고 자동 로그인을 켜서 정전 뒤에도 혼자 켜지고 로그인한다. 노트북은 FileVault를 켠다. FileVault를 끈 기기는 분실·도난 때 디스크의 자료가 노출될 수 있다.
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
| orca | 사용자 스킬 연결, Orca orchestration 스킬 설치, Orca CLI 연결, Fleet Monitor 확인·설치(Fleet Jobs와 Hosted Domains는 선택 설치), 데스크톱은 Tailscale 주소로 Remote Orca Server 자동 등록과 사용 통계 전송 끄기 | [agents/orca.md](agents/orca.md) |
| auth | GitHub 로그인, 데스크톱 자동 로그인, 남은 로그인 안내와 로그인할 앱 열기 | [development/git.md](development/git.md) |
| autoupdate | 저장소 자동 갱신 등록 (로그인할 때와 10분마다) | 아래 "변경 전파" |
| roles | 이 기기에 켠 역할만 저장된 값으로 다시 맞춤. 켠 역할이 없으면 아무것도 안 함 | 아래 "기기 역할" |

## 자주 쓰는 명령

```sh
./bootstrap.sh --only dotfiles     # 한 단계만
./bootstrap.sh --only dotfiles --migrate-claude-settings  # Claude Code를 모두 종료한 뒤 기존 설정 링크 전환
./bootstrap.sh update              # 저장소를 받아 바뀐 부분만 적용 (수동 작업 대기 처리)
./bootstrap.sh doctor              # 세팅 상태 검증
./bootstrap.sh role status         # 기기 역할 상태 (켜기·끄기: role add|remove verifier)
./bootstrap.sh snapshot            # 이 Mac에는 있는데 저장소에 없는 것 찾기
./bootstrap.sh --list              # 단계 목록
```

`./bootstrap.sh` 대신 어느 폴더에서나 `bootstrap`으로 실행할 수 있다 (예: `bootstrap update`). dotfiles 단계가 `~/.local/bin/bootstrap`을 저장소의 `bootstrap.sh`에 연결한다.

새 도구를 설치했으면 `snapshot`으로 확인하고 Brewfile에 옮겨 적는다. 그래야 다음 기기에도 깔린다. [선택 앱](agents/README.md#데스크톱-앱-선택)은 옮겨 적지 않는다.

## 변경 전파

아무 기기에서나 고쳐서 push하면 다른 기기가 따라온다. `autoupdate` 단계가 등록한 LaunchAgent(`local.bootstrap.update`)가 로그인할 때와 10분마다 `./bootstrap.sh update --auto`를 실행한다. 잠들어 있던 기기는 깨어난 뒤 따라온다. 공개 저장소라 받을 때 로그인이 필요 없다.

- 받기: fetch 후 fast-forward만 한다. 커밋 안 된 변경이 있거나 이 기기의 커밋과 갈라졌으면 받지 않고 "보류"로 알린다. push·merge는 하지 않는다. 고치는 중인 기기(커밋 안 된 변경만 있고 새 커밋 없음)는 건드리지 않는다. 단, 키 순서·들여쓰기만 바뀐 JSON은 스테이징한 변경이 없으면 새 커밋을 받을 때 작업 파일만 되돌린다. 실제 값 변경은 보존한다.
- 적용: 이 기기에 마지막으로 적용한 커밋부터 바뀐 파일을 쓰는 단계만 실행한다. 예: `home/` → dotfiles, `Brewfile` → homebrew(없는 것만 설치, 업그레이드 안 함), `scripts/steps/<번호>-<이름>.sh` → 그 단계, `bootstrap.sh`·`scripts/lib.sh` → 전 단계. 문서·테스트만 바뀌면 실행하지 않는다. 전체 대응은 `scripts/update.sh`의 `steps_for_paths`. 적용 기록이 없으면 전 단계를 확인하고, 전체 설치가 실패 없이 끝나면 기록을 남긴다.
- 사람이 필요한 일: 자동 갱신은 관리자 비밀번호(전원 설정·자동 로그인·Homebrew 설치), 설치 창(Xcode 명령줄 도구), GitHub 로그인, 배경화면 제어 허용 창을 띄우지 않고 "수동 작업 대기"로 남긴다. 터미널에서 `./bootstrap.sh update`를 실행하면 대기 단계까지 다시 실행한다. 관리자 비밀번호가 필요한 cask는 자동 갱신에서 실패로 표시된다.
- 실패: 적용 기록은 앞으로 옮기고, 실패한 단계만 `status`의 `failed`에 남겨 다음 실행 때 다시 실행한다. 자동 갱신은 같은 커밋이면 한 시간 뒤, 새 커밋이 오면 바로 다시 시도한다. 전체 설치(`./bootstrap.sh`)의 실패·대기도 같은 상태에 남아 `./bootstrap.sh update`가 이어서 실행한다. 전체 설치는 실패가 있으면 적용 기록을 옮기지 않는다.
- CLI: 저장소와 별개로 Claude Code·Codex CLI·Cloudflare CLI(`cloudflare`)를 공식 업데이트 명령(`claude update`, `codex update`, `cloudflare self-update`)으로 올린다. 자동 갱신은 하루에 한 번, 터미널의 `./bootstrap.sh update`는 매번 확인한다. 저장소가 보류 상태여도 올리고, 네트워크가 없으면 건너뛴다. Claude Code·Codex는 새 버전을 따로 설치하고 링크만 바꾸므로 실행 중인 세션은 그대로 쓴다. 실패해도 저장소 반영은 계속하고 `update.log`에 남기며, 한 시간 뒤 다시 시도한다. 단계보다 먼저 올리므로 새 CLI가 필요한 변경도 같은 실행에서 적용된다. 버전이 바뀐 때만 기록한다.
- 알림: 결과가 바뀔 때 한 번 macOS 알림을 띄운다. 새 터미널은 실패·대기·보류이거나 하루 넘게 저장소를 확인하지 못했을 때 한 줄 보여 주고, `doctor`도 같은 상태를 검사한다. 기록은 `~/.local/state/bootstrap/update/` (`update.log`, `status`, `applied`).
- 휴대폰 알림(선택): `~/.config/bootstrap/notify-url`에 주소 한 줄(예: [ntfy](https://docs.ntfy.sh/publish/)의 `https://ntfy.sh/<추측하기 어려운 주제>`)을 두면 실패·대기·보류를 보낸다. 기기 이름과 단계 이름이 그 서비스로 나간다. 주제는 아는 사람 누구나 구독할 수 있으므로 비밀값처럼 다루고(권한 600) 저장소에 넣지 않는다.
- 주의: `main`에 push한 내용은 모든 기기에서 사용자 권한으로 자동 실행된다. 관리자 권한은 쓰지 않는다. 그래서 `main`은 PR로 바꾸고, 최종 커밋의 `test`, 돌았다면 `macos`, 위험 경로 PR이면 `risk-review`가 통과한 것을 확인한 뒤 병합한다. 에이전트도 병합할 수 있다. ruleset이 `main`의 직접 push·force push·삭제를 막는다. 이 확인들의 통과는 강제하지 않으므로(러너를 못 받아 시작하지 못하는 경우가 있다) 병합하는 쪽이 확인한다.
- 끄기: `launchctl bootout gui/$(id -u)/local.bootstrap.update` 후 `~/Library/LaunchAgents/local.bootstrap.update.plist`를 지운다.

## 기기 역할

bootstrap으로 세팅한 모든 기기는 기본적으로 **작업 기기**다. 별도 `worker` 역할은 없다. `role add verifier`를 켠 기기만 검증 기기다.

일부 기기에만 필요한 설정을 역할로 켠다. 켜고 끄는 것은 사람이 하고, 켠 뒤에는 `roles` 단계가 저장된 값으로 다시 맞춘다(역할 코드가 바뀌면 자동 갱신이 전한다). 상태는 `~/.config/bootstrap/roles/<역할>`(권한 600)에 남는다(`XDG_CONFIG_HOME` 지정 시 해당 경로 사용). 역할은 특정 프로젝트를 알지 않는다.

### verifier

무거운 검증을 맡는 기기. 다른 기기가 결과 로그만 읽어 간다.

이 역할이 켜지면 에이전트 Chrome 자동 시작을 끄고, 로그 디렉터리와 읽기 전용 SSH를 준비한다.

작업 기기가 검증도 맡으면 `--shared`로 켠다. 상태 파일에 `shared=1`을 기록하고, 다시 적용할 때도 저장된 값을 쓴다. `--dedicated`로 전용으로 되돌린다. 공유 역할은 에이전트 Chrome 자동 시작을 끄지 않고 이 기기 종류의 원래 등록을 유지한다. 재적용은 실행 중인 등록을 내렸다 올리지 않는다. 내용이 바뀌었으면 수동 작업 대기로 알리고 browser 단계에 맡긴다.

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
- 자동 시작 끄기(`--shared`면 유지): 에이전트 Chrome을 등록하지 않고 있으면 내린다. 실행 중인 에이전트 Chrome은 끄지 않는다. 끝내거나 다음 로그인부터 꺼진다.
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

1. `pgrep -f nightly-local-check`(PID만 출력)로 실행이 없는지 확인한다.
2. 새 run이 시작되지 않도록 `launchctl bootout "gui/$(id -u)/<verifier-loop 라벨>"`로 loop를 내린다. 내리는 사이 실행이 시작됐을 수 있으므로 프로세스 종료도 다시 확인한다.
3. 제품 저장소 verifier runbook의 `termination-unconfirmed` 복구 절을 확인한다. marker가 있으면 lane·프로세스 종료 확인과 복구 조건을 따른다. 살아 있거나 소유자를 모르는 작업은 정리하지 않는다.
4. `docker --host "unix://${COLIMA_HOME:-$HOME/.colima}/default/docker.sock" ps`로 남은 `console-<uuid>-*` lane 컨테이너를 확인하고, 종료된 run의 잔여물임을 확인한 이름만 같은 소켓의 `docker rm -f <확인한 컨테이너 이름...>`로 삭제한다.
5. `fseventsd` 메모리가 큰 경우 `sudo killall fseventsd`로 재시작한다. 사람이 직접 실행하며 관리자 인증이 필요하다.
6. swap 대부분을 colima VM이 차지하면(`top -o cmprs`에서 `com.apple.Virtualization.VirtualMachine`) `brew services restart colima`로 VM을 다시 띄운다. 오래 켜 둔 VM은 게스트 메모리를 놓지 않아 호스트에서 압축·swap으로 쌓인다. 데이터 볼륨은 유지되며, 같은 VM의 다른 컨테이너도 잠시 멈췄다가 다시 뜬다.
7. `launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/<verifier-loop 라벨>.plist"`로 loop를 다시 올린다.

**`~/Library/Caches/pnpm`은 지우지 않는다.** 이 절차의 정리 대상이 아니며 다음 run에서 의존성을 다시 받는 부담을 만든다. nightly 실행·복구·대기열의 자세한 절차는 위 runbook을 따른다.

## 새 기기 없이 시험하기

설정 병합·파일 보존·실패 판정은 `node --test scripts/*.test.mjs`로 검사하고, Python 스크립트는 `python3 -I scripts/<이름>.test.py`(`api-credits`, `pi-api-key`, `service-backup`)로 검사한다. GitHub Actions(`.github/workflows/test.yml`)는 PR마다 Ubuntu에서 전체 테스트를 실행하고, macOS 전용 테스트에 관련된 파일이 바뀌면 macOS에서도 실행한다. 테스트는 임시 경로와 외부 명령 대역을 사용하며 실제 홈·브라우저·인증을 바꾸지 않는다. 새 Mac의 전체 설치나 실제 브라우저 연결은 별도 검증이다.

전체 설치 검증에는 별도 Mac이나 macOS 가상 머신을 사용한다. `HOME`만 임시 경로로 바꾸는 방식은 외부 설치 프로그램의 시스템 변경까지 격리하지 못한다.

`doctor`의 Brewfile 검사는 Homebrew 등록 상태도 확인한다. Homebrew 밖에서 설치한 앱은 검사에서 빼고 "유지"로 표시한다. Homebrew 관리로 옮기는 방법은 [Homebrew 문서](development/homebrew.md#기존-앱-옮기기).

## 설정 파일

- `home/<묶음>/`은 `~`과 같은 구조다. 파일 단위로 심볼릭 링크하므로 `~/.zshrc`를 고치면 바로 저장소에 반영된다 (`git diff`로 보임).
- `.seed`로 끝나는 파일은 대상이 없을 때만 복사하고 기존 일반 파일은 그대로 둔다. 도구가 스스로 고쳐 쓰는 파일(Codex `config.toml`)용. Claude Code는 예외 경로 `home/claude/.claude/settings.json`을 같은 방식으로 처리한다. 저장소의 `settings.json`은 새 기기 초기값이며 링크하지 않는다. 전환 이후 변경은 기기 로컬에만 남으며 기기 사이 자동 설정 동기화는 끝난다. 기존 파일에 적용하는 값은 [메모리 끄기](agents/README.md#메모리), 예전 [자동 요약](agents/claude-code.md#자동-요약) 창 값 지우기, [기록 보존](agents/claude-code.md#기록-보존) 기간이다.
- 기존 Claude Code `settings.json` 링크는 자동 갱신·일반 설치·기본 `--only dotfiles`에서 교체하지 않고 수동 작업 대기(pending)로 남긴다. 다른 단계와 갱신은 계속한다. 기존 기기는 Claude Code를 모두 종료하고 새로 실행하지 않는 동안 `./bootstrap.sh --only dotfiles --migrate-claude-settings`를 한 번 실행해야 한다. 명령은 `claude` 프로세스가 있거나 프로세스 조회에 실패하면 거부한다. 같은 디렉터리의 임시 파일에 현재 내용을 복사하고 아래 백업 경로에 보존한 뒤 링크와 내용을 재확인해 교체하며, 전환 후 내용도 검증한다. 전환 후 `./bootstrap.sh update`로 남은 pending을 정리한다. 전환 전에는 링크를 통한 설정 저장 때문에 갱신 보류가 다시 생길 수 있고, 같은 저장소 파일의 원격 값 변경도 기존 링크에 반영된다. 백업을 로컬 파일에 복사하면 내용을 복구할 수 있다 ([상세·실행 조건·롤백](agents/claude-code.md#설정)).
- 같은 내용을 두 도구가 쓰는 파일은 저장소 안에서 링크한다. Codex `AGENTS.md`와 Pi `~/.pi/agent/AGENTS.md`는 Claude Code `CLAUDE.md`를 가리킨다.
- 직접 만든 스킬은 `agents/skills/`에서 관리한다. `orca` 단계가 Claude(`~/.claude/skills`)·Codex(`~/.agents/skills`) 검색 경로에 같은 원본을 연결한다. 도구가 관리하는 기본 스킬과 구분해 `yw-` 접두사를 사용한다. 같은 이름의 다른 스킬이 있으면 덮어쓰지 않고 멈춘다. Orca의 `orchestration` 스킬은 같은 단계가 `orca skills install --skill orchestration`으로 설치하며, 이미 있는 다른 스킬은 `--force` 없이 보존한다.
- 기존 파일은 `~/.local/state/bootstrap/backup/<시각>-<번호>/`로 옮긴 뒤 연결한다. 되돌리려면 링크(`~/.zshrc` 등)를 지우고 백업 폴더의 파일을 제자리로 옮긴다.
- 기기마다 다른 설정은 `~/.zshrc.local`, `~/.gitconfig.local`에 둔다. 저장소에 넣지 않는다.
- API 키 같은 비밀값은 `~/.zsh_secrets`에 `export`로 두고 권한은 600으로 한다. `.zshrc`가 있으면 읽는다. 저장소에는 넣지 않고, 커밋 전에 gitleaks가 한 번 더 검사한다. 새 기기에서는 [Infisical 변수 찾기](#infisical-변수-찾기)를 보고 필요한 값만 초기 설정 때 한 번 복사한다.
- 넣지 않는 것: 인증 파일(`auth.json`, gh `hosts.yml`), SSH 개인키, 각 도구의 세션·캐시·기록, 도구가 설치해 주는 스킬·플러그인(그 도구가 관리한다).

## Infisical 변수 찾기

[공통 지침](home/claude/.claude/CLAUDE.md)에 따라 Infisical에서 환경 변수를 가져오는 작업은 초기 설정 1회로 제한한다. Infisical 로그인도 그때만 필요하다. 이후에는 로컬에 둔 값(기존 환경 변수, [Slack 개인 검색](#slack-개인-검색)은 로그인 키체인)을 쓴다. 앱 시작·재시작이나 실행 중에 다시 조회하지 않으며 요청별 조회와 자동 동기화도 금지한다.

두 프로젝트 모두 환경은 `prod`다. 변수 이름이나 서비스 이름으로 이 표를 검색한다. `*`는 계정이나 기기별 접미사를 뜻한다.

**`services` · 서비스 연동과 AI**

| 경로 | 변수 | 용도 |
|---|---|---|
| `/ai` | `GPT_API_KEY_*`, `ANTHROPIC_API_KEY_*` | 일반 API 호출. GPT 키는 Codex에서 거절되는 계정이 있어 Pi 등 일반 API로 부른다([risk-review](agents/risk-review.md)) |
| `/ai` | `DEEPSEEK_API_KEY` | [Pi에 DeepSeek 등록](agents/orca.md#deepseek-가져오기-pi) |
| `/ai` | `ELEVENLABS_API_KEY`, `FAL_AI_API_KEY`, `FIRECRAWL_API_KEY`, `FIREWORKS_API_KEY`, `TRIPO_API_KEY` | 각 서비스 API |
| `/ai-admin` | `GPT_ADMIN_KEY_*`, `ANTHROPIC_ADMIN_KEY_*`, `CREDIT_META` | 초기 설정 때만 가져온다. `scripts/api-credits.py`는 해당 환경 변수가 하나라도 있으면 환경만, 없으면 로그인 키체인의 서비스 `bootstrap.api-credits`·계정 `sync`에 등록한 이름→문자열 값 JSON만 사용한다. `CREDIT_META`는 계정별 기준액과 집계 시작일이다. 모든 계정에 둘 다 있어야 전송하고, 계정을 없앨 때는 키와 함께 그 항목도 지운다(남아 있으면 전송하지 않음). `*`는 대문자·숫자·밑줄 1~60자이며 어긋난 이름이 있으면 조회·전송하지 않는다 |
| `/cloudflare` | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Cloudflare 계정과 API 접근 |
| `/figma` | `ADMIN_TOKEN`, `COMMENT_READ_TOKEN` | Figma 관리와 댓글 조회 |
| `/npm` | `NPM_TOKEN` | npm 인증 |
| `/resend` | `RESEND_API_KEY` | 메일 발송 |
| `/sentry` | `SENTRY_API_KEY`, `SENTRY_INTERNAL_INTEGRATION_TOKEN` | Sentry API와 내부 연동 |

**`bootstrap` · 기기 설정과 운영**

| 경로 | 변수 | 용도 |
|---|---|---|
| `/hosts` | `HOST_WORK` | [기기 배치표](#새-mac에서) (01 Sites 초기 등록) |
| `/hosts` | `SITES_CLI_ENROLLMENT` | 01 Sites 개인 Mac 등록용 override |
| `/slack` | `HERMES_SLACK_BOT_TOKEN` | Hermes의 Slack 봇 |
| `/slack` | `SLACK_PERSONAL_USER_TOKEN` | [Slack 개인 검색](#slack-개인-검색)의 초기 1회 가져오기. 공유값은 `disabled`, 토큰은 본인 개인 override에만 두고 가져온 뒤 지운다 |
| `/verifier` | `VERIFIER_HEARTBEAT_URL`, `VERIFIER_STATUS_TOKEN` | verifier 상태 보고 |
| `/workspace` | `WORKSPACE_MASTER_KEY_B64` | workspace 마스터 키 |

## API 사용액 전송용 로그인 키체인 초기 등록

1. 예약을 멈춘 상태에서 해당 Mac의 로그인 사용자로 진행한다. `kc`는 실제 `~/Library/Keychains/login.keychain-db`의 절대 경로다. 파일이 없거나 경로에 공백·따옴표·역슬래시가 있으면 중단한다. `/usr/bin/security find-generic-password -s bootstrap.api-credits -a sync KC`로 기존 등록을 확인하고, 항목 없음(종료 44)일 때만 진행한다. 기존 항목을 덮어쓰지 않는다.
2. `/ai-admin`에서 위 관리자 키와 `CREDIT_META`만 고른다. 관리자 키 형식과 계정 목록이 메타데이터와 일치하는지 확인하고 각 계정의 `budget`과 `since`를 검증한다. `CREDIT_META`도 공백 없는 JSON **문자열**로 넣는다. 초기 설정 프로세스에서만 로그인한 Infisical CLI로 `services` 프로젝트의 `prod`를 읽는다(`--output json --expand=false --include-imports=false --silent`). 로그인 만료·오프라인 백업·중복 이름·빈 값이면 중단한다. 응답과 키체인 명령의 stdout·stderr는 모두 프로세스 안에서 캡처한다. 값과 오류 원문을 출력하거나 명령 인자·셸 기록·파일·plist에 넣지 않는다.
3. 아래는 메모리의 이름→문자열 사전 `values`를 등록할 때 쓰는 Python 입력 구성이다. 긴 JSON은 16진수 `-X`로 두 배가 되면 잘릴 수 있다. `-w`와 값이 들어간 **한 줄 전체**를 `/usr/bin/security -i`의 표준 입력으로만 보낸다. 개행과 경로까지 포함해 3,999바이트 이상이면 쓰기 전에 중단한다. 분할하거나 잘라 넣지 않는다.

```python
import json, secrets, subprocess

service, account = "bootstrap.api-credits", "sync"
tag = "initial-" + secrets.token_hex(10)
blob = json.dumps(values, separators=(",", ":"), ensure_ascii=True)
safe = blob.replace('\\', '\\\\').replace('"', '\\"')
line = f"add-generic-password -s {service} -a {account} -j {tag} -w {safe} {kc}\n".encode()
if any(c.isspace() or c == "'" for c in safe) or len(line) >= 3999:
    raise ValueError("키체인 입력 형식이나 길이를 확인하세요")
result = subprocess.run(["/usr/bin/security", "-i"], input=line, capture_output=True, timeout=30)
```

4. 같은 서비스·계정과 이번 주석 `-j TAG`로 `find-generic-password`에 `-w KC`를 붙여 읽는다. 두 명령 모두 종료 0, stderr 없음, 읽은 stdout에서 끝 개행을 뺀 바이트가 `blob.encode()`와 같을 때만 성공이다. 중단·시간 초과·불일치 때는 `delete-generic-password -s bootstrap.api-credits -a sync -j TAG KC`로 이번 항목만 정리하고 삭제 결과를 확인한다. 예약은 검증 뒤 복원한다. 이후 실행·재시작·예약에서는 Infisical에 접근하지 않는다.

## Slack 개인 검색

`slack-search`는 개인 Mac에서 사람이 직접 자기 Slack 메시지를 찾는 읽기 전용 명령이다. dotfiles 단계가 `~/.local/bin/slack-search`로 연결한다. 공용 기기·서버·봇·에이전트에서는 쓰지 않는다.

- 준비(소유자): Slack 팀에 내부 앱을 만들고 User Token Scopes에 `search:read.public`·`search:read.private`·`search:read.im`·`search:read.mpim`만 둔다(봇 범위 없음, 토큰 회전 끔, 배포 안 함). 본인이 설치·승인한 뒤 위 표의 `SLACK_PERSONAL_USER_TOKEN` 개인 override에 User OAuth Token을 직접 넣는다.
- 초기 1회: 배치표에서 `공용`이 아닌 이 Mac의 터미널에서 `slack-search setup --team <T…> --user <본인 멤버 ID>`. Infisical 로그인과 배치표의 개인 기기 확인은 이때만 필요하다. 로그인 키체인에 등록이 없을 때만, 서비스 `bootstrap.slack-search`·계정 `setup-pending` 예약 항목을 먼저 넣은 뒤 Infisical을 읽는다(배치표 → 공유값 `disabled` 확인 → 개인값 순서). 키체인은 같은 서비스·계정을 한 항목만 받으므로 동시에 실행한 setup은 하나만 진행하고 나머지는 Infisical을 읽지 않는다. 예약은 성공·실패·Ctrl+C 때 표식까지 같은 자기 예약만 지운다(`security delete-generic-password -j`로 한 번에). Infisical CLI는 성공한 조회마다 그 경로의 값을 `~/.infisical/secrets-backup`에 암호화해 남기므로, 개인값을 읽은 직후 같은 경로를 공유값으로 다시 읽어 그 백업을 덮는다. 그 사이 Ctrl+C·터미널 닫기는 덮은 뒤에 처리하고, 덮지 못하면 키체인에 넣지 않고 멈춘다. `auth.test`로 팀·사용자와 권한 범위를 확인한 뒤, 로그인 키체인(서비스 `bootstrap.slack-search`, 계정 `registration`, 주석에 팀:사용자와 그 setup의 무작위 표식)에 확인 없이 읽을 앱 없이 넣고 다시 읽어 같은지 확인한다. 다시 읽기가 거부·시간 초과·값 다름이거나 그때까지 중단되면 표식까지 같은 이번 등록만 지운다(지우지 못하면 그렇게 알린다). 끝나면 Infisical의 개인 override 값을 지운다.
- 검색: `slack-search [--in public,private,im,mpim] [--limit 1~20] [--context]`. 로그인 키체인의 등록만 쓰므로 Infisical 로그인이 없어도 된다. setup 예약이 남아 있으면(확인 전이거나 중단) 등록이 있어도 쓰지 않고, 토큰을 읽은 뒤, 검색어를 받은 뒤, `auth.test` 뒤에 등록이 바뀌었으면(그 사이 forget, 그 뒤 다른 setup 등) 읽은 값을 쓰지 않고 멈춘다. 키체인 확인 창이 뜨면 "허용"을 누른 뒤 검색어 대화상자에 입력하고, 결과도 대화상자에만 보인다. 대화상자 취소·시간 초과는 검색하지 않고 끝나며, 대화상자를 띄우지 못하면 오류(종료 1)로 끝난다. 검색어와 결과는 터미널·파일·로그에 남지 않고, 검색은 Infisical을 읽지 않는다. 검색 전에 팀·사용자, 사용자 토큰 여부, 권한 범위(`x-oauth-scopes`가 위 네 개와 같은지)를 확인하고 다르면 멈춘다. 요청은 `https://slack.com/api`로만 보낸다.
- 철회: `slack-search forget`으로 키체인 항목(계정 `setup-pending`·`registration` 두 개만)을 등록 먼저, 예약 나중에 지우고, Slack 앱 설정에서 토큰을 취소한다. 등록을 지우지 못하면 예약을 남겨 검색이 남은 등록을 쓰지 않으며, setup이 확인 못 한 등록을 되돌리지 못한 경우도 예약을 남긴다. forget의 삭제와 setup의 마지막 예약 확인부터 등록 쓰기까지는 macOS `lockf`(커널 파일 잠금, `~/.local/state/bootstrap/slack-search.lock`, 빈 파일) 아래 자식 프로세스가 하므로 서로 끼어들지 않고, setup 본체가 강제 종료돼도 쓰기를 끝낸 뒤 잠금을 푼다(예약이 남아 검색은 막히고 forget 한 번이면 미등록). 잠금 안에서는 네트워크·확인 창을 기다리지 않으며, 15초 안에 잠금을 얻지 못하면 지우거나 등록하지 않고 실패로 알린다. 같은 서비스의 다른 계정 항목은 건드리지 않고, 잠금 안에서 지우기 직전마다 로그인 키체인을 경고 없이 열지 못하면 지우지 않는다. 진행 중인 setup에 forget하면 그 setup은 자기 예약이 없어진 것을 보고 그 단계에서 멈춘다(공유값 확인 뒤에는 개인값을 읽지 않고, 개인값을 읽은 뒤에는 백업을 덮은 다음 Slack에 보내지 않고 등록하지 않는다). 이미 넣었으면 자기 등록만 지우고 끝난다(그 사이 Ctrl+C는 지운 뒤에 처리하고, 지우지 못하면 그렇다고 알리며 forget을 다시 한다). 강제 종료로 예약이 남아 setup이 거절되면 forget 한 번 뒤 다시 한다. 다시 가져오려면 forget한 뒤 개인 override를 다시 넣고 setup한다.
- 한계: 백업 덮기는 Infisical CLI v0.45의 백업 파일 이름 규칙에 기대며, 덮기 전 내용이 디스크 블록에 남을 수 있다(백업 암호화 키는 로그인 키체인에 있다). 그 사이 강제 종료·전원 차단이 있으면 백업에 개인값이 남으므로, 온라인에서 setup을 다시 해 덮는다. 개인 override가 남아 있는 동안에는 같은 Infisical 계정으로 로그인한 다른 기기·프로세스도 그 값을 읽을 수 있다. 확인 창은 키체인 접근 목록에 따른 것이라 검색마다 본인 확인을 보장하지 않는다. "항상 허용"을 한 번 누르면 그 뒤로는 이 명령과 같은 사용자의 다른 프로세스도 확인 없이 읽을 수 있으므로, 그랬다면 forget 뒤 다시 setup한다. 실제 키체인에서 확인 창이 뜨는지는 시험하지 않았다(첫 setup의 다시 읽기에서 확인한다). 대화상자는 화면 캡처·공유에 보인다. Slack API 약관에 따라 결과를 저장·색인·학습에 쓰지 않는다.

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
scripts/orca-serve.mjs  늘 켜두는 기기의 Remote Orca Server 자동 등록·텔레메트리 차단·검사 (orca 단계·doctor)
scripts/orca-plugins.mjs  Orca 플러그인(agents/orca-plugins.json) 멱등적 확인·설치 (orca 단계·doctor)
scripts/security-audit-skill.mjs  외부 security-audit 스킬을 고정 커밋으로 설치 (orca 단계·doctor)
scripts/sites-cli.mjs  개인 Mac의 01 Sites CLI 초기 등록 (수동 실행)
scripts/pi-api-key.py  Infisical의 DeepSeek 키를 Pi에 등록
scripts/ws.mjs        workspace 기록·일정 CLI (dotfiles 단계가 ~/.local/bin/ws로 연결)
scripts/slack-search.mjs  개인 Mac의 Slack 읽기 전용 검색 (dotfiles 단계가 ~/.local/bin/slack-search로 연결)
scripts/api-credits.py  API 사용액을 조회해 workspace 설정 › AI › 사용량에 반영 (check는 조회만, push는 반영까지)
scripts/role.sh       기기 역할 (./bootstrap.sh role, roles 단계)
scripts/yw-heavy.sh   여러 세션이 같이 쓰는 무거운 작업 대기열 (자동 설치 안 함. 쓰는 기기의 ~/.local/bin/yw-heavy에 직접 복사)
scripts/verifier-logs.sh  verifier 기기의 읽기 전용 SSH 강제 명령
scripts/doctor.sh     검증
scripts/snapshot.sh   저장소에 빠진 것 찾기
macos/                첫 부팅, 시스템 설정
development/          Homebrew, Node, git, 터미널, 컨테이너
agents/               코딩 에이전트별 설치·설정, 브라우저·GUI 작업
agents/skills/        직접 만든 스킬 (yw-*)
.githooks/            커밋 전 비밀값 검사
```
