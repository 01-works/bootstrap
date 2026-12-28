# 위험 경로 PR 리뷰 (risk-review)

돈·권한·인증·외부 전송·migration처럼 실수가 비싼 경로를 바꾼 PR만 독립 리뷰를 받게 한다. 이 기기의 Codex가 구독 로그인으로(설정하면 그 전에 Pi가 OpenAI API 크레딧 키로) 읽기 전용 리뷰를 하고, 결과를 커밋 상태 `risk-review`와 PR 리뷰 코멘트로 남긴다. GitHub Actions를 쓰지 않는다. 배경은 [#309](https://github.com/01-works/bootstrap/issues/309).

## 동작

LaunchAgent `local.bootstrap.risk-review`가 5분마다 `scripts/risk-review.mjs tick`을 실행한다. 코드는 이 기기의 bootstrap checkout이 아니라 origin/main만 따라가는 전용 checkout(`~/.local/share/bootstrap/risk-review-src`)에서 읽는다. 작업용 checkout이 다른 브랜치에 있어도 리뷰 코드는 main 그대로다. 실행할 때마다 그 경로가 심볼릭 링크·linked worktree가 아닌 독립 clone이고 origin이 bootstrap 저장소인지 확인한 뒤 origin/main으로 맞춘다(로컬 변경은 덮음). 받거나 맞추거나 확인하지 못하면 그 주기는 실행하지 않는다. 병합한 리뷰 코드는 다음 주기부터 쓰인다. 이미 등록한 기기는 자동 갱신이 실행 중인 등록을 바꾸지 않으므로, 전환할 때 한 번 `node scripts/launch-agents.mjs --only risk-review --desktop`(노트북은 `--laptop`)으로 다시 등록한다.

1. 설정한 저장소의 열린 PR을 본다. 초안과 포크 PR은 건너뛰고 별도로 상태를 게시하지 않는다. 포크 PR에 같은 커밋을 쓰는 내부 PR의 상태가 보여도 포크 PR이 검토를 통과했다는 뜻은 아니다.
2. 병합 대상 브랜치의 `.github/risk-paths`를 읽는다. 없으면 그 저장소는 건너뛴다. PR이 목록을 고쳐 빠져나가지 못하게, 목록 파일 자체를 바꾼 PR도 위험 경로로 본다.
3. 위험 경로를 건드리지 않았으면 바로 `success`(위험 경로 없음)를 올린다. 필수 체크로 두어도 다른 PR이 막히지 않는다.
4. 건드렸으면 `pending`을 올리고, diff를 파일로 만든 뒤 PR head를 임시 worktree로 꺼내 `codex exec -s read-only`(모델 `gpt-6.3-astra`, 추론 effort `medium`, 출력 형식 고정)로 리뷰한다. 리뷰 규칙은 병합 대상 브랜치 `AGENTS.md`의 `## Code Review Rules` 절을 넣는다. PR이 바꾼 `AGENTS.md`가 지침이 되지 않게 Codex의 프로젝트 문서 읽기는 끈다.
5. P0/P1 지적이 있으면 `failure`, 없으면 `success`. 지적 전체는 PR 리뷰 코멘트(COMMENT)로 남긴다. 통과한 코멘트에는 P2/P3 중 실제 돈·권한·데이터 유실 결함과 고객에게 바로 피해가 가는 회귀만 이번 PR에서 고치고 나머지는 남기라고 안내한다. 새 커밋을 push하면 새 SHA를 다시 리뷰한다.
6. 설정에 `"claude"`가 있으면 Codex가 실패(한도 포함)할 때 Claude Code(`opus`, effort `medium`)가 대신 리뷰한다. 작업 폴더를 checkout과 나란한 빈 폴더로 두고 checkout은 추가 폴더로만 열어 PR의 `CLAUDE.md`·`.claude/` 설정을 읽지 않고, 읽기 도구(Read·Grep·Glob)만 연다. 코멘트 끝에 리뷰한 도구가 적힌다. 01 SOFTWARE처럼 PR 작성자가 주로 Claude인 저장소에서는 같은 모델이 리뷰하는 셈이라 예비로만 쓴다.
7. 리뷰 실패(둘 다 실패한 경우)는 다음 주기에 다시 시도하고, 3번 실패하면 `error`로 남긴다. GitHub 조회·게시 실패는 횟수를 세지 않고 다음 주기에 이어서 한다. 리뷰를 마치고 상태만 못 올렸으면 리뷰를 반복하지 않고 상태만 다시 올린다.
8. 리뷰 코멘트와 최종 상태를 올리기 직전에 각각 같은 HEAD를 쓰는 모든 대상의 열린 PR·저장소·대상 브랜치·초안 여부를 다시 확인한다. 대상 브랜치만 전진했으면 새 커밋의 위험 목록·리뷰 규칙과 HEAD 기준 merge-base가 동일한지 확인하고 게시 직전에 목록을 다시 읽는다. 이 검증 중 한 번 더 전진하면 한 번 더 대조한다. 검토 입력이 바뀌었거나 확인할 수 없으면 게시를 보류하고 다음 주기에 다시 본다.

모든 저장소를 합쳐 서로 다른 PR을 최대 3개까지 동시에 리뷰한다. 같은 커밋을 여러 대상 브랜치로 보내면 GitHub 상태가 공유되므로 검토 대상이 모두 통과해야 성공으로 표시한다. 모델 호출만 병렬로 돌리고 Git 준비·정리와 상태 기록은 한 번에 하나씩 한다. 수동 실행은 `--dry-run`만 쓴다. 이미 실행 중이면 파일 잠금으로 중복 실행을 거절한다. 판정과 시도 횟수는 `~/.local/state/bootstrap/risk-review/state.json`, 로그는 같은 폴더의 `risk-review.log`, 받아 둔 저장소는 `repos/`에 있다.

각 저장소에서 필요한 보류와 기존 판정 검증을 먼저 끝낸 뒤 최신 HEAD 커밋부터 검토한다. GitHub에서 push 시각을 확인할 수 없어 현재 HEAD와 일치하는 커밋의 커미터 시각을 쓴다. 같은 시각이면 목록 순서를 유지하고 시각이 없으면 뒤로 보낸다. 실행 도중 들어온 push는 다음 주기에 반영한다.

게시 전 대조에서 대상 브랜치가 전진하고 펼친 위험 경로 목록이나 리뷰 규칙이 바뀐 것을 확인하면, 그 브랜치에는 이번 주기에 더 게시하지 않고 대기하던 검토도 다음 주기로 넘긴다. 이미 시작한 검토는 끝까지 저장하고 다음 주기에 다시 검증해, PR의 위험 파일과 규칙이 그대로면 모델 없이 게시한다. 변경 전에 이미 게시한 통과는 새 목록이 그 PR의 파일을 위험으로 만들어도 다음 주기 시작 대조에서야 보류된다. 이 시간은 보통 7분 안팎으로 추정하며, 진행 중인 검토가 시간 상한(45분)까지 가면 50분을 조금 넘을 수 있다. 다른 브랜치와 저장소는 계속 처리한다.

같은 저장소·대상 브랜치·HEAD의 리뷰 판정은 비교 기준(merge-base), 이 PR의 위험 파일 집합, 리뷰 규칙(저장소 규칙·프롬프트·판정 기준·모델 구성과 Claude 예비 사용 여부)이 모두 같을 때 재사용한다. 위험 경로 목록이 바뀌어도 이 PR의 위험 파일이 그대로면 다시 검토하지 않고, 새로 위험해진 파일이 있으면 다시 검토한다. ‘위험 경로 없음’ 판정은 목록이나 위험 파일을 고르는 코드가 바뀌면 다시 계산한다. 코드 갱신은 프롬프트·판정 기준·모델 구성을 바꿀 때만 이전 리뷰 판정을 무효로 하며, 비교값이 없거나 온전하지 않거나 판정과 차단 수가 어긋난 기록은 다시 검토한다. merge-base만 빠진 게시 기록은 게시 주체·공유 PR 전체·대상 커밋과 GitHub의 최신 판정까지 일치하고 git에서 비교 기준이 하나로 확정될 때만 보완한다. #393 이전의 URL만 있는 리뷰는 당시 diff와 규칙을 확인할 수 없어 다시 검토한다. 이때 기존 성공은 보류되며 이전 댓글만으로 통과시키지 않는다.

대상 브랜치가 전진해 기존 판정을 git으로 대조할 때는, 받아 둔 저장소의 pack 색인을 주기마다 한 번 하나로 묶는다(`git multi-pack-index write`). blob 없이 받은 저장소의 pack은 git 자동 정리로 합쳐지지 않아 수천 개가 되면 git 명령마다 몇 초씩 걸리기 때문이다. 색인을 쓰는 동안 pack이 지워지지 않도록 받아 둔 저장소를 다루는 명령에서만 git 자동 정리를 끈다(`maintenance.auto=false`·`gc.auto=0`). pack과 객체는 바꾸지 않으며, 실패하면 로그만 남기고 그대로 대조한다.

같은 HEAD에서 차단된 PR이 닫히면 GitHub의 최신 차단 ID를 게시 당시 저장한 ID와 대조한다. 두 ID가 다르거나 하나라도 없으면 남은 대상의 이전 통과를 폐기하고 다시 검토한다.

## `.github/risk-paths`

줄마다 저장소 루트 기준 glob 하나. `#`은 주석, `*`는 폴더 안, `**`는 폴더를 넘어서 맞추고 `/`로 끝나면 그 아래 전부다.

```text
# 결제
apps/*/billing/
**/migrations/**
# 저장소가 이미 관리하는 경로 목록(한 줄에 경로 하나)을 그대로 더한다. 그 파일 자체도 위험 경로가 된다.
include docs/evidence-paths.txt
```

`include`는 같은 브랜치의 파일을 한 단계만 펼친다. 파일이 없으면 그 저장소는 상태를 올리지 않고 다음 주기에 다시 본다.

## 켜기

리뷰를 돌릴 기기 **한 대**에서만 켠다. 여러 대에서 켜면 같은 PR을 중복 리뷰한다. 그 기기에는 `gh`·`codex` 로그인이 있어야 한다.

```bash
mkdir -p ~/.config/bootstrap
printf '{"repos": ["owner/name"]}\n' > ~/.config/bootstrap/risk-review.json
./bootstrap.sh --only autoupdate
node scripts/risk-review.mjs tick --dry-run   # 올리지 않고 판정만 본다
```

`"credits": true`는 리뷰마다 Infisical `/ai`를 한 번씩 다시 읽으므로 [환경 변수 사용 원칙](../README.md#infisical-변수-찾기)에 따라 사용하지 않는다. 같은 리뷰 안에서는 조회 결과를 재사용한다. 계정별 API 키(`GPT_API_KEY_<계정>`·`ANTHROPIC_API_KEY_<계정>`)를 계정 이름 순으로 먼저 쓴다. OpenAI 키는 Codex가 아니라 [Pi](../TOOLS.md)로 부른다. ChatGPT 구독의 월간 API 크레딧을 받는 조직의 키는 일반 API로는 되지만 Codex에서는 거절된다. Pi는 빈 임시 폴더에서 시작해 PR의 `.pi` 설정과 `AGENTS.md`를 읽지 않고, checkout은 경로로만 알려 준다. 도구는 `read`·`ls`만 연다(`grep`·`find`는 `rg`·`fd`가 필요한데 설치하지 않는다). 답은 전체가 JSON 객체 하나(또는 그것을 감싼 코드 울타리)이고 스키마에 맞을 때만 받는다. 키는 환경 변수로만 넘기고, Pi를 실행할 수 없으면(없음·옵션 불일치) 구독 Codex로 넘어간다. Claude 키는 Claude Code 예비가 쓴다. 인증·잔액·한도 오류나 결과 형식 오류면 다음 계정으로, 모두 실패하면 API 인증 환경 변수를 지운 구독 로그인으로 한 번 더 한다. 잔액 없음이 확인된 계정은 다음 주기와 동시에 도는 리뷰에서도 부르지 않고, 모두 잔액이 없으면 바로 구독 로그인으로 한다([되살리기](#잔액-없는-계정-되살리기)). 그 밖의 오류(시간 초과 등)는 거기서 멈춘다. PR 하나의 리뷰는 모두 합쳐 45분 안에서 끝낸다. 로그·리뷰 본문에는 키 값, 키 모양의 문자열, 개인키 블록을 지워서 남긴다. 리뷰 도구(Codex·Pi·Claude)가 checkout 밖 파일을 읽지 못하게 막는 격리는 아직 없다([#322](https://github.com/01-works/bootstrap/issues/322)).

리뷰 기기 로그인 키체인에 둔 키를 쓰려면 `"credits": {"keychain": ["GPT_API_KEY_<계정>", "ANTHROPIC_API_KEY_<계정>"]}`로 쓴다. 적은 이름만 로그인 키체인 파일(`~/Library/Keychains/login.keychain-db`)에서 서비스 `bootstrap.risk-review`, 계정 = 키 이름인 일반 암호를 `/usr/bin/security find-generic-password -w`로 읽고 Infisical은 부르지 않는다. 순서·다음 계정·구독 전환은 위와 같다. security는 지정한 키체인을 열지 못하면 경고를 stderr에 내고 기본 검색 목록의 다른 키체인 값을 종료 0으로 돌려줄 수 있어서, stderr가 있으면 값을 버린다. 조회에 실패하면 이름과 종류(항목 없음·시간 초과·경고·종료 코드)만 로그에 남기고 건너뛰며, 하나도 못 읽으면 구독 로그인으로 한다.

### 잔액 없는 계정 되살리기

잔액 없음이 확인된 계정은 상태 폴더의 `no-credit.json`에 제공자·계정 이름과 키의 짧은 SHA-256만 남는다. 시간 초과·한도·서버 오류는 기록하지 않는다. 충전했으면 리뷰 기기에서 아래 한 줄로 지운다. 다음 시도부터 다시 부르며 실행기를 재시작하지 않는다. 키를 바꾼 계정은 지우지 않아도 다시 부른다.

```bash
rm -f "${XDG_STATE_HOME:-$HOME/.local/state}/bootstrap/risk-review/no-credit.json"
```

### 키 등록

키는 리뷰 기기에서 소유자가 직접 등록한다. `add-generic-password`의 끝 `-w` 입력 창은 128바이트에서 잘라 저장하므로 쓰지 않는다. 아래 절차는 기록을 끈 새 Bash(`bash --norc --noprofile`)에 붙여 넣고 마지막 줄의 계정 이름만 바꿔 실행한다. 키는 화면에 보이지 않는 입력으로 받아 셸 내장 `printf`와 파이프로만 `security -i`에 넘기므로 인자·기록·파일에 남지 않는다(터미널 한 줄 한도 1024바이트 미만). 이름 형식, 같은 이름이 없음(항목 없음 종료 44), Enter로 끝난 입력과 키 형식, 등록 성공, 다시 읽기 성공(경고 없음)과 값 일치를 차례로 확인하고, 어느 하나라도 아니면 그 자리에서 멈춘다. 멈춰도 아무것도 지우거나 덮어쓰지 않는다(`-U`를 쓰지 않는다). 이미 있는 키를 바꾸거나 일치하지 않는 항목을 정리하는 일은 소유자가 키체인 접근 앱에서 직접 판단한다.

```bash
set +o history
risk_review_add_key() (
  set -u
  name=$1 sec=/usr/bin/security svc=bootstrap.risk-review kc="$HOME/Library/Keychains/login.keychain-db"
  stop() { echo "중단: $1 (지우거나 덮어쓴 것 없음)" >&2; exit 1; }
  [[ $name =~ ^(GPT_API_KEY_|ANTHROPIC_API_KEY_)[A-Z0-9_]+$ ]] || stop '키 이름 형식이 다름'
  [[ $kc != *[[:space:]]* ]] || stop '홈 경로에 공백이 있음'
  "$sec" find-generic-password -s "$svc" -a "$name" "$kc" >/dev/null 2>&1; rc=$?
  [[ $rc == 44 ]] || stop "같은 이름이 이미 있거나 확인 실패(종료 $rc)"
  IFS= read -rs -p '키(보이지 않음): ' key || stop '입력이 Enter로 끝나지 않음'; echo >&2
  [[ $key =~ ^sk-[A-Za-z0-9_-]{10,}$ ]] || stop '키 형식이 다름'
  printf 'add-generic-password -s %s -a %s -w %s %s\n' "$svc" "$name" "$key" "$kc" | "$sec" -i >/dev/null 2>&1 || stop '등록 실패'
  got=$("$sec" find-generic-password -s "$svc" -a "$name" -w "$kc" 2>&1) || stop '다시 읽기 실패'
  [[ $got == "$key" ]] || stop '다시 읽은 값이 입력과 다름'
  echo "등록 확인: $name (${#key}자)"
)
risk_review_add_key GPT_API_KEY_<계정>
```

`-T`·`-A`로 접근 앱을 더하지 않는다. 기본 ACL은 만든 프로그램(`/usr/bin/security`)만 확인 창 없이 읽게 하지만, 같은 사용자의 어느 프로세스든 그 프로그램을 부르면 읽을 수 있다는 뜻이다. 로그인 키체인이 잠겨 있거나(GUI 로그인 전) ACL 때문에 확인 창이 뜨면 등록·조회가 GUI 응답을 기다릴 수 있고, 리뷰는 10초 뒤 시간 초과로 그 키를 건너뛴다. 에이전트는 키체인 확인 창·잠금 해제를 대신 승인하지 않는다.

Claude 예비를 쓰려면 설정에 `"claude": {}`를 더한다. Claude Code 설정 폴더를 따로 쓰면 `"claude": {"configDir": "~/<CLAUDE_CONFIG_DIR>"}`로 알려 준다(LaunchAgent는 셸 환경 변수를 받지 않는다). `"claude": {"configDir": "orca-active"}`로 두면 구독 로그인 리뷰를 시작할 때마다 `orca account list --agent claude --json`으로 Orca에서 활성으로 고른 계정을 읽어 그 설정 폴더를 쓴다(`system`을 골랐으면 기본 로그인). 이때 상속된 `CLAUDE_CONFIG_DIR`·`CLAUDE_SECURESTORAGE_CONFIG_DIR`·`CLAUDE_CODE_OAUTH_TOKEN`·`CLAUDE_CODE_USE_*`(Bedrock·Vertex·Foundry)도 지워 다른 계정으로 돌지 않게 한다. 진행 중인 리뷰는 시작할 때의 계정으로 끝낸다. Orca가 꺼져 있거나 출력 형식·설정 폴더를 확인할 수 없으면 다른 계정으로 돌리지 않고 이유를 로그에 남긴 뒤 리뷰 실패로 처리한다. 모든 시도에서 상속된 `ANTHROPIC_API_KEY`·`ANTHROPIC_AUTH_TOKEN`·`ANTHROPIC_BASE_URL`·`OPENAI_API_KEY`·`OPENAI_BASE_URL`·`CODEX_API_KEY`를 지운다(키는 다른 주소로 새지 않게, 구독은 구독 로그인으로만). Claude 사용자 설정의 `apiKeyHelper`는 지우지 못하므로 리뷰 기기에는 두지 않는다. `--bare`는 API 키만 받아 키가 없을 때 구독으로 돌아가지 못하므로 쓰지 않는다.

끄려면 설정 파일을 지우고 `./bootstrap.sh --only autoupdate`를 다시 실행한다.

## 병합 강제

초안·포크 PR에는 상태가 붙지 않으므로, 필수 체크로 두면 포크 PR은 소유자가 직접 확인해 병합해야 한다. 외부 기여를 받는 저장소는 이 점을 정한 뒤 켠다. 위험 경로가 없는 PR도 이 기기가 `success`를 붙여야 병합되므로 늘 켜 두는 기기에서 돌린다.

상태를 `gh` 로그인 계정으로 올리면 작성 에이전트도 같은 이름의 상태를 올릴 수 있다. 그래서 리뷰 전용 GitHub App으로 올리고 ruleset 필수 체크를 그 App으로 한정한다.

- App 권한: Commit statuses 쓰기, Pull requests 쓰기, Contents·Metadata 읽기. webhook은 끈다. 저장소 소유 조직에 만들고 대상 저장소에만 설치한다(소유자 작업).
- 비밀키는 리뷰 기기에만 둔다(`chmod 600`). 설정 파일에 `"app": {"id": <App ID>, "keyFile": "~/.config/bootstrap/risk-review-app.pem"}`를 더한다.
- App이 설치된 저장소는 App 이름으로, 설치되지 않은 저장소는 `gh` 로그인으로 올린다. App 설정이 있는데 키를 못 읽거나 토큰을 못 받으면 그 저장소는 올리지 않고 다음 주기에 다시 한다.
- App을 켜면 열린 PR의 기존 판정을 다시 리뷰하지 않고 상태만 App 이름으로 다시 올린다.
- ruleset의 required status check에 `risk-review`를 그 App(integration)으로 한정해 넣는다.

같은 기기의 다른 에이전트가 비밀키 파일을 일부러 읽으면 막지 못한다. 실수나 지름길로 상태를 흉내 내는 것을 막는 장치다.
