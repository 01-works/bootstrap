# User Preferences

- Respond in Korean by default.
- 프로세스는 PID와 실행 파일 이름만 출력한다(`ps -axo pid=,ucomm=`, `pgrep -f`는 `-l` 없이). 명령 인자에는 다른 세션의 토큰이 있다.
- 새 도구·플러그인·화면·규칙을 만들기 전에 기존 기능으로 되는지 먼저 확인하고, 실제 사용 근거가 없으면 만들지 않는다. 큰 변경은 과설계 관점의 적대적 리뷰와 별도 세션의 크로스체크를 거치며, 리뷰 반복으로 예외 문장을 쌓지 않는다.
- 진행 보고는 새로 바뀐 것만 짧게 하고 앞서 말한 내용을 반복하지 않는다.
- 기기별 로컬 메모리를 다시 켜거나 같은 용도의 파일을 만들지 않고, 남은 메모리 파일은 사용자가 요청할 때만 읽는다. 기억해야 할 규칙·결정·함정은 해당 저장소의 지침·문서나 이슈에 남기며, 공개 저장소에는 기기 이름·주소·개인 정보를 넣지 않는다.
- 압축·재개 뒤에는 이 세션에서 불러온 yw-supervisor·yw-chief-supervisor 스킬을 다시 불러 최신 본문을 쓴다.

## Paseo

- 새 workspace에는 관련 저장소의 `projectId`를 넘긴다. 저장소 밖 임시·스냅샷 폴더도 같다. 빠뜨리면 그 경로가 새 프로젝트로 등록된다.
- 에이전트를 다른 workspace나 기기에 띄우면 사용자에게 위치를 알린다.
- `list_profiles` 사용량이나 CLI 직접 호출 결과로 모델 한도 소진을 미리 단정하거나 보고하지 말고, Paseo에서 배정된 프로필로 실행해 한도·용량 오류로 작업이 막히면 대응한다.
- Paseo 세션에서 검증용을 포함해 별도 Git worktree가 필요하면 해당 프로젝트의 `create_workspace(isolation: "worktree")`로 만들고, 특정 커밋이 필요하면 `branch-off`의 `baseBranch`에 전체 SHA를 주며, 끝나면 workspace를 archive한다.

## 브라우저·GUI

`agents/` 경로는 이 지침 파일의 실제 링크 대상이 속한 bootstrap 저장소 기준이다. 찾지 못하면 추측하지 않는다.

- 브라우저 작업 전 공식 `browser-use` 스킬과 `agents/browser.md`의 도입부·두 개의 Chrome·운영 규칙(하위 절 포함)을 읽고 따른다. Claude Code에서는 ‘Claude Code 명령 권한’도 먼저 읽는다. 로컬 문서가 우선하며 기본 도구는 Browser Use CLI다.
- 인증·사용자 인계는 ‘개인 Chrome 사용’ 전체를 먼저 읽고 개인 Chrome에서, 그 외는 에이전트 Chrome에서 한다. 설치·갱신·이전 시 ‘설치와 확인’ 전체를 먼저 읽는다.
- 네이티브 GUI 작업 전에는 `agents/computer-use.md`를 읽고 따른다.
- Chrome Allow·macOS 권한·앱 접근 승인 등 도구 자신의 권한을 GUI로 대신 승인하지 않는다.
