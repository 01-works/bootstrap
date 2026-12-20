# User Preferences

- Respond in Korean by default.
- 프로세스는 PID와 실행 파일 이름만 출력한다(`ps -axo pid=,ucomm=`, `pgrep -f`는 `-l` 없이). 명령 인자에는 다른 세션의 토큰이 있다.
- 새 도구·플러그인·화면·규칙을 만들기 전에 기존 기능으로 되는지 먼저 확인하고, 실제 사용 근거가 없으면 만들지 않는다. 큰 변경은 과설계 관점의 적대적 리뷰와 별도 세션의 크로스체크를 거치며, 리뷰 반복으로 예외 문장을 쌓지 않는다.
- 진행 보고는 자기 담당 범위에서 새로 바뀐 것만 짧게 하고 앞서 말한 내용을 반복하지 않는다.
- 기기별 로컬 메모리를 다시 켜거나 같은 용도의 파일을 만들지 않는다. Orca 봇의 MEMORY.md·memory/에는 기록하지 않고 그 내용을 근거로 삼지 않으며, 남은 메모리 파일은 사용자가 요청할 때만 읽는다. 기억해야 할 규칙·결정·함정은 해당 저장소의 지침·문서나 이슈에 남기며, 공개 저장소에는 기기 이름·주소·개인 정보를 넣지 않는다.

## 서비스 이름

아래 이름은 따옴표가 없어도 이 서비스를 뜻한다. 쓰는 법은 진입점을 따른다.

| 이름 | 서비스 | 진입점 |
|---|---|---|
| ws | 회사 업무 앱 workspace(프로젝트·할 일·일정) | `yw-workspace` 스킬 |
| sites | 01 Sites(웹사이트 기획·검수 편집기, 새 화면 확인, 사이트별 시트) | `sites` CLI(`sites --help`), 그 저장소 README |
| review | 사용자 결정·화면 확인. 일반·운영 결정은 Orca 봇(`Needs you`), 화면 확인은 01 Sites(`sites candidate add`), 남은 항목만 예전 검토함 | `agents/orca.md`, `sites` CLI(남은 항목은 `ui-review`) |
| media | 콘텐츠 제작 파이프라인 | 그 저장소 README |
| 01sw, sw | 01 SOFTWARE 제품 | 그 저장소 AGENTS.md |

- 그냥 "workspace"는 Orca(기존 기기는 Paseo) workspace다. 메모·할 일·일정 이야기면 ws로 본다. 갈리면 묻는다.
- review는 "review에 올려·review에서 확인해"처럼 장소로 쓰면 위 표의 결정·화면 확인 장소이고, "review해·리뷰해"처럼 동사로 쓰면 코드 리뷰다. 갈리면 묻는다.

## Orca

- `orca orchestration`으로 워커를 배정하기 전에 `orca skills get orchestration`을 읽고 따르며, 역할별 `--agent`·`--model`·`--effort`와 구현·리뷰 흐름은 `agents/orca.md`의 역할표를 우선한다.

## 로컬 Next dev·build

`~/.config/next-local.py`가 있는 기기에서만 따른다. 이 제어기는 같은 환경·작업공간의 dev를 재사용하고, 같은 저장소의 build를 차례로 돌리며, 메모리 압력이 높으면 정상이 될 때까지 기다렸다 시작한다.

- 제품 문서·`package.json`이 정한 공식 명령(`corepack pnpm dev`·`build`, `predev` 검사와 `-H 127.0.0.1` 같은 옵션 포함)을 바꾸지 않고 앱 디렉터리에서 `/usr/bin/python3 -I "$HOME/.config/next-local.py"` 뒤에 붙인다. 공식 경로를 건너뛰고 `next`를 직접 부르지 않는다. 공식 명령이 `--filter`·`-C`·루트 Turbo·복합 명령이라 제어되지 않으면 그 명령을 그대로 실행한다.
- 저장소의 Node 버전 파일(01sw는 루트 `.nvmrc`)을 따라야 하면 `fnm exec --using "$(git rev-parse --show-toplevel)/.nvmrc"`처럼 실제 경로를 주고 제어기 앞(바깥)에 둔다. 제어기 뒤에 두면 제어를 건너뛴다.
- 제품 잠금(`SOFTWARE_HEAVY_LOCK_TOKEN`)이나 바깥 build 안에서는 끝나는 작업만 제어기로 부르고 오래 도는 dev를 띄우지 않는다. 제품 스크립트가 스스로 Next를 띄우는 경로(01sw console E2E 등)는 감싸지 않고 그대로 실행한다.

## Paseo

- 새 workspace에는 관련 저장소의 `projectId`를 넘긴다. 저장소 밖 임시·스냅샷 폴더도 같다. 빠뜨리면 그 경로가 새 프로젝트로 등록된다.
- 에이전트를 다른 workspace나 기기에 띄우면 사용자에게 위치를 알린다.
- Paseo CLI·MCP가 돌려주는 시각(`createdAt`·`updatedAt` 등)은 UTC다. 사용자에게는 KST나 "N분 전"으로 바꿔 말한다.
- 모델은 사용자가 부른 이름·별칭도 `list_profiles`에서 먼저 찾는다. 그 사용량이나 CLI 직접 호출 결과로 모델 한도 소진을 미리 단정하거나 보고하지 말고, Paseo에서 배정된 프로필로 실행해 한도·용량 오류로 작업이 막히면 대응한다.
- Paseo 세션에서 검증용을 포함해 별도 Git worktree가 필요하면 해당 프로젝트의 `create_workspace(isolation: "worktree")`로 만들고, 특정 커밋이 필요하면 `branch-off`의 `baseBranch`에 전체 SHA를 주며, 끝나면 workspace를 archive한다.

## 브라우저·GUI

`agents/` 경로는 이 지침 파일의 실제 링크 대상이 속한 bootstrap 저장소 기준이다. 찾지 못하면 추측하지 않는다.

- 브라우저 작업 전에는 `agents/browser.md`를 읽고 따른다. 로컬 지침이 공식 스킬보다 우선한다.
- Orca가 있는 기기는 내장 브라우저(`orca tab`·`goto`·`snapshot`)가 기본이다. `orca skills get orca-cli --reference references/browser.md`도 읽고, 탭을 열 때 프로필을 항상 명시한다. 사용자 계정 작업은 지시받은 계정의 기기별 인증 프로필(`auth-<계정 메일>`)에서만 하고, 로그인·MFA·본인 확인은 그 탭을 띄워 사용자에게 넘긴다.
- Orca가 없는 기기와 `agents/browser.md`가 정한 예외에서는 `agents/browser-use.md`와 공식 `browser-use` 스킬을 읽고 쓴다. 개인 Chrome은 사용자가 쓰라고 한 작업에만 연결한다.
- 네이티브 GUI 작업 전에는 `agents/computer-use.md`를 읽고 따른다.
- Chrome Allow·macOS 권한·앱 접근 승인 등 도구 자신의 권한을 GUI로 대신 승인하지 않는다.
