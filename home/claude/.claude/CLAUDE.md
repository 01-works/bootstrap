# User Preferences

- Respond in Korean by default.
- Infisical은 초기 설정 때 필요한 환경 변수를 한 번 가져오는 데만 쓴다. 이후에는 로컬에 둔 값(기존 환경 변수나 로그인 키체인)을 사용한다. 앱 시작·재시작 시점이나 실행 중에 Infisical을 조회하지 않으며, 요청별 조회와 자동 동기화도 금지한다.
- 프로세스는 PID와 실행 파일 이름만 출력한다(`ps -axo pid=,ucomm=`, `pgrep -f`는 `-l` 없이). 명령 인자에는 다른 세션의 토큰이 있다. 작업 중 띄운 프로세스는 시작할 때 받은 PID나 실행 세션으로만 끝내고, `pkill`·`killall`·`pgrep` 결과처럼 이름이나 패턴으로 대상을 고르지 않는다.
- zsh에서는 Git 리비전 경로를 `git show "${rev}:path"`처럼 중괄호로 감싼다(`$rev:apps`는 `:a`가 수식자로 읽혀 경로가 깨진다).
- 새 도구·플러그인·화면·규칙을 만들기 전에 기존 기능으로 되는지 먼저 확인하고, 실제 사용 근거가 없으면 만들지 않는다. 큰 변경은 과설계 관점의 적대적 리뷰와 별도 세션의 크로스체크를 거치며, 리뷰 반복으로 예외 문장을 쌓지 않는다.
- UI를 만들거나 고칠 때 모서리가 둥근 상자·카드·줄·알림의 왼쪽 등 한쪽에만 색 선(예: `border-left`)을 넣는 모양은 절대 쓰지 않는다. 인용문의 왼쪽 선처럼 둥글지 않은 본문 표시는 괜찮다.
- 진행 보고는 자기 담당 범위에서 새로 바뀐 것만 짧게 하고 앞서 말한 내용을 반복하지 않는다.
- 기기별 로컬 메모리를 다시 켜거나 같은 용도의 파일을 만들지 않는다. Orca 봇의 MEMORY.md·memory/에는 기록하지 않고 그 내용을 근거로 삼지 않으며, 남은 메모리 파일은 사용자가 요청할 때만 읽는다. 기억해야 할 규칙·결정·함정은 해당 저장소의 지침·문서나 이슈에 남기며, 공개 저장소에는 기기 이름·주소·개인 정보를 넣지 않는다.

## 새 서비스

새 서비스를 만들거나 기획해 달라는 요청을 받으면 **설계 전에 반드시** bootstrap `README.md`의 ‘자사 서비스 공통 기준’을 읽고, 적용 대상이면 체크리스트 항목을 기획·구현에 반영한다. 현재 프로젝트 밖에서도 다음 명령으로 이 전역 지침의 실제 링크 대상에서 찾는다.

```sh
guide=$(realpath ~/.claude/CLAUDE.md) &&
  LC_ALL=C awk '/^## / { show = ($0 == "## 자사 서비스 공통 기준") } show' "${guide%/home/claude/.claude/CLAUDE.md}/README.md"
```

## 서비스 이름

아래 이름은 따옴표가 없어도 이 서비스를 뜻한다. 브랜치를 따로 적지 않은 저장소는 `main`을 기준으로 한다. 접속 주소는 각 제품의 안내 문서에서 확인한다.

| 이름 | 용도 | 진입점과 로그인 |
|---|---|---|
| ws | 회사 업무 앱 workspace(프로젝트·할 일·일정, 관리자·직원용 Hermes 대화) | `01-works/workspace` README에서 앱을 연다. Cloudflare Access 인증 코드는 초대된 이메일로 온다. CLI는 `yw-workspace` 스킬과 `ws login <workspace 주소>` |
| office-watch | 사무실 매물 수집·지도·비교 | `01-works/workspace` README의 별도 앱. 회사 계정과 ws 관리자가 Cloudflare Access로 접속 |
| 01sw, sw | 01 SOFTWARE의 사이트·콘텐츠 관리와 결제 | 웹에서 Google 또는 이메일·비밀번호로 로그인 후 대시보드. 개발은 `01-office/01-software`의 `dev` 브랜치 AGENTS.md 참고 |
| sites | 01 Sites(웹사이트 기획·검수 편집기, 새 화면 확인, 사이트별 시트) | 01sw 로그인 후 조직·프로젝트 권한으로 이용. CLI는 `sites --help`, 계정 연결은 ‘내 컴퓨터’. 운영 안내는 `01-office/01-sites`의 `feat/sites-workflows` 브랜치 README |
| review | 사용자 결정·화면 확인 | 일반·운영 결정은 Orca 봇의 `Needs you`, 화면 확인은 01 Sites의 `sites candidate add`. `agents/skills/yw-model-routing/SKILL.md`와 `sites` CLI 참고 |
| media | 콘텐츠 제작 파이프라인과 영상 편집기 | `01-works/media` README ‘브라우저에서 고치기’. 새 주소에서 허용된 01sw 계정으로 로그인하면 편집기로 돌아온다. 기존 주소는 Cloudflare Access |
| music | 말로 곡 만들기·수정·비교 감상 | 이메일 인증을 마친 허용 계정으로 01sw에 로그인한 뒤 같은 브라우저에서 `01-works/media`의 `music/README.md`에 적힌 주소를 연다 |
| Porta | 3D 미팅·화면 공유 | `01-works/porta`의 `CLOUDFLARE.md`에 적힌 미팅룸에서 이메일·비밀번호로 로그인. 초대 전용 방은 초대 링크로 참여 |
| 01 Works | 회사 소개·포트폴리오 | 공개 웹은 로그인 없이 열람. 운영 웹 안내는 `01-office/01.works` 저장소 `production/works-web` 브랜치의 `apps/web/README.md` |
| 하우스 영원, 01.haus | 문화 공간 프로그램·일정 | 공개 웹은 로그인 없이 열람. 회원은 이메일·비밀번호로 로그인. 웹 안내는 `01-office/01.haus` 저장소의 `apps/web/README.md` |
| Soil | 협동 게임·맵 제작 | `01-works/soil`의 `map-editor/docs/OPERATIONS.md`에 안내된 공개 게임은 로그인 없이 플레이. 에디터는 Cloudflare Access로 접속 |
| 게임 사전 | 게임 장르 사전과 내 라이브러리 | 사전은 공개. 기존 주소의 ‘내 라이브러리’는 새 주소로 안내한다. 라이브러리는 이메일을 인증한 01sw 운영자 전용. 운영 안내는 `01-works/playground`의 `game-genre-research-web` 브랜치 `genre-atlas/README.md` 참고 |

- 그냥 "workspace"는 Orca workspace다. 메모·할 일·일정 이야기면 ws로 본다. 갈리면 묻는다.
- review는 "review에 올려·review에서 확인해"처럼 장소로 쓰면 위 표의 결정·화면 확인 장소이고, "review해·리뷰해"처럼 동사로 쓰면 코드 리뷰다. 갈리면 묻는다.

## Orca

- `orca orchestration`으로 워커를 배정하기 전에 `orca skills get orchestration`을 읽고 따르며, 역할별 `--agent`·`--model`·`--effort`와 구현·리뷰 흐름은 `yw-model-routing` 스킬의 역할표를 우선한다.
- 에이전트를 다른 workspace나 기기에 띄우면 사용자에게 위치를 알린다.
- 개발 후 고객 전달·고객 검수·일정 조율 등 대외 조치가 남을 때만 워커는 그 내용을 완료 보고에만 남기고, 사용자 대화 세션만 사용자가 맡긴 범위에서 `yw-workspace`를 따라 같은 건으로 확인된 기존 ws 할 일의 링크를 덧붙인다. 실제 인계 때 담당자 수락 여부와 확정 기한은 사용자가 확인한 내용만 적으며, 별도 지시 없이 ws 기록을 생성·수정하거나 외부에 연락하지 않고 Orca 종료에 따른 자동 종결이나 양쪽 상태 복제도 하지 않는다.
- Orca CLI 등이 돌려주는 UTC 시각(`createdAt`·`updatedAt` 등)은 사용자에게 KST나 "N분 전"으로 바꿔 말한다.
- 사용량 표시나 CLI 직접 호출 결과로 모델 한도 소진을 미리 단정하거나 보고하지 말고, 배정한 모델로 실행해 한도·용량 오류로 작업이 막히면 대응한다.

## Blender 실행 위치

- Blender는 `~/.config/bootstrap/blender-host`가 정한 기기에서만 실행한다. 값이 `local`이면 이 기기, 다른 값이면 그 이름의 Orca 환경(`--environment <값>`)이다. 파일이 없거나 비어 있으면 실행하지 않고 보류한다. 이 파일은 사용자 지시 없이 만들거나 바꾸지 않는다.
- 앱·CLI·백그라운드·버전 확인·`bpy` 모듈과, 스크립트나 다른 도구가 Blender를 부르는 간접 실행도 모두 포함한다. 새 세션·예약·자식 에이전트·재시도에도 똑같이 적용한다.
- 실행 직전에 지정 기기의 연결, Blender 설치, 메모리·부하 여유와 진행 중인 작업을 확인한다. 하나라도 안 되거나 확인하지 못하면 보류하고 보고하며, 로컬이나 다른 기기로 대체하지 않는다.
- 이 지침을 자동으로 읽지 않는 에이전트(Antigravity, Claude의 Explore·Plan 등)에 관련 작업을 맡길 때는 지시문에 이 규칙을 적는다.

## 로컬 Next dev·build

`~/.config/next-local.py`가 있는 기기에서만 따른다. 이 제어기는 같은 저장소의 build를 차례로 돌린다.

- 제품 문서·`package.json`이 정한 공식 명령(`corepack pnpm dev`·`build`, `predev` 검사와 `-H 127.0.0.1` 같은 옵션 포함)을 바꾸지 않고 앱 디렉터리에서 `/usr/bin/python3 -I "$HOME/.config/next-local.py"` 뒤에 붙인다. 공식 경로를 건너뛰고 `next`를 직접 부르지 않는다. 공식 명령이 `--filter`·`-C`·루트 Turbo·복합 명령이라 제어되지 않으면 그 명령을 그대로 실행한다.
- 저장소의 Node 버전 파일(01sw는 루트 `.nvmrc`)을 따라야 하면 `fnm exec --using "$(git rev-parse --show-toplevel)/.nvmrc"`처럼 실제 경로를 주고 제어기 앞(바깥)에 둔다.
- 제품 잠금(`SOFTWARE_HEAVY_LOCK_TOKEN`)이나 바깥 build 안에서는 끝나는 작업만 제어기로 부르고 오래 도는 dev를 띄우지 않는다. 제품 스크립트가 스스로 Next를 띄우는 경로(01sw console E2E 등)는 감싸지 않고 그대로 실행한다.

## 브라우저·GUI

`agents/` 경로는 이 지침 파일의 실제 링크 대상이 속한 bootstrap 저장소 기준이다. 찾지 못하면 추측하지 않는다.

- 브라우저 작업 전에는 `agents/browser.md`를 읽고 따른다(기본은 Orca 내장 브라우저). 로컬 지침이 공식 스킬보다 우선한다.
- 탭을 열 때 프로필을 항상 명시한다. 사용자 계정 작업은 지시받은 계정의 기기별 인증 프로필(라벨이 계정 메일)에서만 하고, 로그인·MFA·본인 확인은 그 탭을 띄워 사용자에게 넘긴다.
- Orca가 없는 기기와 `agents/browser.md`가 정한 예외에서는 `agents/browser-use.md`와 공식 `browser-use` 스킬을 읽고 쓴다. 개인 Chrome은 사용자가 쓰라고 한 작업에만 연결한다.
- 네이티브 GUI 작업 전에는 `agents/computer-use.md`를 읽고 따른다.
- Chrome Allow·macOS 권한·앱 접근 승인 등 도구 자신의 권한을 GUI로 대신 승인하지 않는다.
