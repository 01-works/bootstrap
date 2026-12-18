# 브라우저 작업

공개 정보는 HTTP fetch도 가능하다. 브라우저는 [Orca](orca.md) 내장 브라우저를 기본으로 쓴다. 사용자 로그인이 필요한 작업도 연결할 때마다 Allow를 누를 필요가 없다. 명령은 `orca skills get orca-cli --reference references/browser.md`로 읽는다. 프로필 선택과 인계는 이 문서가 우선한다. 네이티브 GUI는 [Computer Use](computer-use.md)를 따른다.

[Browser Use](browser-use.md)는 예비다. 다음 경우에만 쓰고 이유를 보고한다.

- 기기에 Orca가 없거나 `orca status`가 실패할 때(기존 Paseo 기기 등): 비인증 작업·테스트 계정만 에이전트 Chrome에서 한다.
- 로그인이 필요한 작업을 내장 브라우저로 할 수 없을 때(사이트가 내장 브라우저를 거부하거나 macOS 패스키만 받는 경우 등): 사용자에게 알리고, 사용자가 개인 Chrome을 쓰라고 한 작업만 개인 Chrome에서 한다. 스스로 전환하지 않는다.

## 프로필

기기별 설정은 그 기기의 Orca 프로필 목록이다. 실제 계정은 기기의 프로필 라벨에만 두고, 이 저장소에는 아래 라벨 형식만 둔다. 따로 설정 파일을 만들지 않는다.

| 라벨 | 용도 |
|---|---|
| `auth-<계정 메일>` (예: `auth-user@example.com`) | 그 계정으로 로그인한 작업. 계정마다 하나씩 여러 개 둘 수 있다 |
| `Default` (id `default`) | 로그인이 필요 없는 작업. 사용자 계정으로 로그인해 두지 않는다 |
| `test-<작업>` | 테스트 계정 로그인이나 저장소 격리가 필요한 작업. 작업마다 만들고 끝나면 지운다 |

- 인증 프로필 하나에는 라벨의 계정만 로그인하고 다른 계정을 추가하지 않는다. 프로필끼리는 쿠키·저장소가 분리된다.
- 프로필과 id는 Orca 호스트마다 따로다. id를 문서나 스크립트에 고정하지 않고 작업할 호스트의 `orca tab profile list --json`에서 라벨로 찾는다. 맞는 라벨이 없거나 둘 이상이면 로그인 작업을 멈추고 사용자에게 알린다.
- 어느 계정을 쓸지 작업 지시에서 정해지지 않으면, 인증 프로필이 하나뿐이어도 묻는다. 다른 계정으로 대신 시도하지 않는다.
- `orca repo set --browser-profile`에 인증 프로필을 지정하지 않는다. 프로필을 빠뜨린 탭까지 로그인 상태로 열린다.

## 운영 규칙

1. 탭은 항상 `--profile`을 명시해 새로 열고, 받은 `browserPageId`의 프로필을 확인한다. 생략하면 그 저장소나 앱 설정의 프로필로 열린다.

   ```sh
   orca tab profile list --json
   orca tab create --profile <id> --url <url> --json       # 비인증은 --profile default
   orca tab profile show --page <browserPageId> --json     # profileLabel 확인
   ```

2. 로그인 작업은 시작할 때와 인계에서 돌아왔을 때 화면에 표시된 계정이 라벨의 계정과 같은지 확인한다. 다르거나 확인할 수 없으면 조작하지 않고 보고한다. `Default`에서 사용자 계정이 로그인돼 보여도 멈추고 알린다.
3. 모든 페이지 명령에 `--page`를 붙이고 직접 연 탭과 거기서 열린 팝업만 조작한다. 사용자나 다른 에이전트의 탭은 이동·닫기·프로필 변경(`tab profile set`)을 하지 않는다. 전송·저장·삭제처럼 되돌리기 어려운 조작에는 `--expect-url`도 붙인다.
4. 결제·외부 전송·삭제·권한 부여·약관 동의는 사용자가 그 작업에서 지시한 범위만 한다. 로그인돼 있다는 것이 승인은 아니다.
5. 끝나면 직접 연 탭을 `orca tab close --page <browserPageId>`로 닫는다. 인증 프로필에서 로그아웃하거나 쿠키를 지우지 않는다. 같은 계정을 쓰는 다른 작업도 끊긴다.

테스트 계정은 에이전트가 테스트용으로 만들었거나 테스트 전용으로 지정된 계정(로컬·staging·sandbox, 테스트 결제 모드)이다. `orca tab profile create --label test-<작업> --json`으로 만든 프로필에서만 로그인하고, 끝나거나 중단되면 탭을 닫고 자기가 만든 id만 `orca tab profile delete --profile <id>`로 지운다.

### 로그인·본인 확인 인계

로그인이 풀렸거나 비밀번호·MFA·패스키·본인 확인이 필요하면 에이전트가 사용자 계정의 값을 입력하거나 요구하지 않는다.

1. 해당 탭을 `orca tab switch --page <browserPageId> --focus`로 띄우고, 프로필 라벨·사이트·할 일을 알린 뒤 기다린다. 인증 코드나 비밀번호를 채팅으로 받지 않는다.
2. macOS의 Touch ID·iCloud 키체인 패스키는 내장 브라우저에서 동작하지 않는다. 결과에 `passkeyRequest`가 있으면 `orca dialog dismiss --page <browserPageId>`로 취소해 다른 로그인 방법이 나오게 한다. USB 보안 키는 쓸 수 있다.
3. 사용자가 끝냈다고 하면 계정을 다시 확인하고 이어간다.

### 비밀정보

- 쿠키·토큰·세션 값은 출력·로그·기록 어디에도 남기지 않는다. 인증 프로필에서는 `orca cookie get`, `capture`, `network`와 쿠키·저장소를 읽는 `eval`·`exec`를 쓰지 않는다. 노출되면 값은 옮기지 말고 알린 뒤 세션 무효화·재로그인을 권한다.
- 테스트 계정의 비밀번호는 비밀 저장소에서 읽어 `orca fill --value-stdin`으로 넣는다.
- 실제 계정 메일·프로필 라벨과 로그인한 화면의 스크린샷·PDF는 공개 저장소·PR에 올리지 않는다.
- `orca cookie import`·`refresh`는 사용자가 요청했을 때만 쓰고, 승인 창은 사용자가 누른다.

## 기기 준비 (사용자)

로그인 작업을 할 Orca 호스트마다 한 번 한다. bootstrap과 doctor는 프로필을 만들거나 검사하지 않는다.

1. 설정 → Browser → Profiles에서 쓸 계정마다 `auth-<계정 메일>` 프로필을 추가한다. 명령으로는 `orca tab profile create --label 'auth-<계정 메일>'`이다.
2. 각 프로필로 연 탭에서 그 계정으로 직접 로그인한다. Google 쿠키 일부는 기기에 묶여 가져오기(import)로 옮겨지지 않고, 여러 계정이 있는 Chrome 프로필을 통째로 가져오면 계정이 섞인다.
3. 인증 프로필의 로그인을 모두 확인한 뒤 `Default`에 남은 로그인을 지운다. 설정 → Browser → Session & Cookies에서 호스트와 `Default`를 고르고 **Clear cookies…**를 누른다. 그 프로필의 모든 사이트에서 로그아웃된다.
4. 설정 → Browser의 새 탭 프로필 범위는 기본값(Shared)으로 두고, Session & Cookies의 기본 프로필은 `Default`로 둔다.

근거: [Orca 프로필](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/browser/profiles.mdx), Orca 1.4.313 CLI(2026-12-18 확인).
