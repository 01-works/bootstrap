# Orca

여러 기기의 에이전트·workspace를 한 앱에서 다루는 agent IDE ([공식 문서](https://github.com/stablyai/orca/tree/main/docs/site/content/docs)). 에이전트 관리는 Orca로 옮긴다. Paseo는 새 기기에 설치하지 않고, 이미 설치된 기기의 Paseo는 그대로 둔다([Paseo](paseo.md)).

## 설치

`Brewfile`의 `tap "stablyai/orca"`와 `cask "stablyai/orca/orca"`로 설치한다. 그냥 `orca` cask는 다른 앱(Plotly)이다. `orca` CLI는 앱 안에 있고 Homebrew가 PATH에 연결한다. macOS에는 앱과 별도인 CLI 설치가 없지만, 서버로 쓰는 기기도 앱 화면을 열 필요는 없다.

처음 실행할 때 Orca가 기기 설정에 다음을 넣는다. Orca 밖에서 실행되면 아무 일도 하지 않는다.

- Claude Code: 쓰고 있는 설정 디렉터리(`CLAUDE_CONFIG_DIR`)의 `settings.json`에 훅과 `statusLine` (원본은 같은 곳의 `settings.json.bak`)
- Codex: `hooks.json` 훅과 `config.toml`의 훅 신뢰 항목 (원본은 `config.toml.bak`)
- Pi: `~/.pi/agent/extensions/orca-*.ts`

## 서버 (늘 켜두는 기기)

에이전트를 돌릴 기기는 Remote Orca Server로 둔다. 클라이언트(사람이 보는 기기)를 꺼도 서버의 에이전트는 계속 돈다. 원격 서버 기능은 베타다.

1. 로그인할 때 자동으로 뜨는 서비스로 등록한다. 주소는 그 기기의 Tailscale IPv4(`tailscale ip -4`)다.

   ```sh
   orca serve service install --bind <Tailscale 주소> --pairing-address <Tailscale 주소>
   ```

2. 사용 통계 전송을 끈다. 서비스는 앱 설정의 통계 스위치를 따르지 않으므로 LaunchAgent에 환경 변수를 넣고 다시 읽힌다. `service install`을 다시 실행하면 이 값이 지워지므로 그때마다 다시 넣는다.

   ```sh
   P=~/Library/LaunchAgents/com.stablyai.orca.serve.plist
   /usr/libexec/PlistBuddy -c 'Add :EnvironmentVariables:ORCA_TELEMETRY_DISABLED string 1' "$P"
   launchctl bootout "gui/$(id -u)/com.stablyai.orca.serve"; launchctl bootstrap "gui/$(id -u)" "$P"
   ```

3. 연결 링크를 만든다: 서버에서 `orca pair --address <Tailscale 주소>`. 클라이언트의 설정 → 원격 Orca 서버 → 서버 추가에 붙여 넣는다. 링크는 비밀값이라 명령 인자·출력·기록에 남기지 않고, 쓴 뒤 서버에서 `orca pair --rotate`로 폐기한다.

- 원격 터미널로만 설치한 기기에서는 Orca를 처음 실행하면 프로세스가 CPU를 쓰지 않고 멈춰 `orca` 명령이 끝나지 않을 수 있다. 시스템 로그에는 `ASP: Security policy would not allow process`가 남는다. 사람이 그 기기 화면에 한 번 들어가면 풀리고, 그 뒤로는 화면 없이 쓴다. 격리 표시를 지우거나 다시 설치해도 풀리지 않았다.
- 등록 이름에 그 기기가 맡는 일을 붙여 둔다(예: `<기기> (외주·verifier)`). 작업 종류에 따라 기기를 자동으로 고르지 않고 표시용으로만 쓴다.
- 클라이언트의 사이드바 한곳에 모든 서버의 workspace가 기기 표시와 함께 보인다. CLI는 `--environment <이름>`으로 서버를 고른다(`orca worktree list`는 기기별로 나온다).

## 계정과 자동 전환

- Orca는 기기마다 계정을 따로 저장한다. Claude·Codex 계정은 Orca를 쓸 기기(서버 포함)에서 `orca account add --agent claude|codex`로 로그인한다(브라우저 로그인은 사람). 등록하지 않으면 그 기기의 기본 로그인을 쓴다. Paseo의 [ZeroSub](paseo.md#플러그인) 계정은 가져올 수 없다.
- 설정 → AI 공급자 계정 → 계정 자동 전환(베타)을 켠다. 사용 통계는 앱의 설정 → 개인정보 및 텔레메트리에서 끈다(서버는 위 2단계). 나머지 설정은 Orca 기본값을 쓴다. 오른쪽 위 기기 선택기로 서버마다 켠다. 공식 문서는 Codex만 적지만 Claude도 동작한다: 한도에 걸린 대화가 다음 계정으로 넘어가 "Continue where you left off" 메시지와 함께 이어진다.
- 역할별 모델·권한은 기기에서 Orca bot으로 직접 만든다. 저장소에는 두지 않는다.

## 에이전트에서 쓸 때 주의

- 결과 확인: `orca agent show`·`read`는 실패를 드러내지 않는다(응답 없이 `done`). `orca agent send`가 준 요청 ID로 `orca agent wait <id>`를 부르면 `outcome: "failure"`가 나온다. `agent launch`의 첫 요청은 요청 ID가 없어 `wait`로 확인할 수 없다.
- 원격 서버에서 Pi는 채팅으로 열리지 않아 `--surface terminal`로 띄운다. 모델은 `--model openrouter/<모델 id>`.
- 채팅 에이전트는 30분 동안 쉬면 멈춘다(대화는 남는다).

## 플러그인 (메인 작업 기기)

- **Fleet Jobs** ([01-works/orca-fleet-jobs](https://github.com/01-works/orca-fleet-jobs)): 로컬과 연결된 원격 기기의 `verifier`·`local-merge-queue`·`bootstrap`·`launchd` 작업을 오른쪽 사이드바와 하단 상태바에서 한눈에 본다.
- 메인 작업 기기에만 개별 설치한다(`bootstrap` 자동 배포 목록에 넣지 않으며 원격 서버에는 설치하지 않는다):

  ```sh
  orca plugin install 01-works/orca-fleet-jobs
  ```

- 원격 기기의 `launchd`·상태 수집은 이미 연결된 Remote Orca Server(홈 폴더가 `repo add --kind folder`로 등록되어 있어야 함)와 기존 읽기 전용 `verifier-logs` SSH를 사용한다.
- 오류 자동 복구·Draft PR 제안이 필요하면 메인 기기에서 Orca bot(예: `Fleet Ops`)을 직접 만들어 연결한다(봇 설정은 저장소에 두지 않는다).
