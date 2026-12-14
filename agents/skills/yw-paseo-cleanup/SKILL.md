---
name: yw-paseo-cleanup
description: 이 기기(또는 사용자가 지정한 Paseo 호스트)의 끝난 에이전트 세션·workspace·연결이 끊긴 Paseo worktree와 남은 Browser Use daemon을 조사해 안전하게 정리한다. 사용자가 Paseo 세션·workspace·worktree를 한 번에 정리하거나 오래된 대화·잔재를 정돈해 달라고 할 때 쓴다. 실행 중이거나 사용자 답·백그라운드·예약을 기다리는 작업은 남긴다. 감독 lane 운영·감사(yw-supervisor, yw-chief-supervisor)와 진행 중 작업 중단에는 쓰지 않는다.
---

# YW Paseo Cleanup

기기 전체의 Paseo 자원을 조사해 **끝난 것만** 정리한다. 기본 정리 단위는 에이전트이고, workspace와 디렉터리 제거에는 조건을 더 붙인다. 조사·분류·계획은 확인 없이 진행한다. 상태를 바꾸는 일은 사용자가 승인한 계획 범위 안에서만 한다.

## 왜 status만으로 판단하지 않는가

- `closed`는 끝났다는 뜻이 아니다. 런타임이 해제됐을 뿐이다. 기본 idle cleanup이 켜져 있고 보류할 작업이 없으면, 마지막 활동 뒤 1시간이 지나 해제될 수 있다. 프롬프트를 보내면 다시 살아난다.
- 다음 세 경우 모두 `idle`로 보인다.
  - 사용자에게 질문하고 멈춘 세션. Codex의 비동기 질문은 `pendingPermissions`에만 보인다.
  - 백그라운드 하위 작업을 기다리는 세션
  - heartbeat로 감독 중인 세션
- `requiresAttention`·`attentionReason`은 "사용자가 아직 안 봄"을 나타내는 표시다. 대기 중인지의 근거가 아니다.
- 보관(`archivedAt`)은 완료가 아니다. 보관된 세션에도 pending 질문이 남아 있을 수 있다.
- 다음 셋은 어느 것도 단독으로 완료 근거가 되지 않는다: PR 병합, 오래된 `updatedAt`, 부모의 완료.
- `get_agent_activity`와 앱의 타임라인 조회는 세션을 다시 로드한다. 일괄 조사에 쓰지 않는다.

## 시작: 범위·자기 보호·기록

- **범위:** 기본은 현재 호스트다. 다른 호스트는 사용자가 지정했을 때만 같은 절차로 따로 조사한다. 원격과의 관계는 보호 판단에는 넣되, 정리 범위를 원격으로 넓히지 않는다. 원격 workspace는 미커밋 변경을 확인할 수단이 없으므로 남긴다.
- **자기 보호:** 다음은 고정 제외한다.
  - 자신의 전체 agent ID와 그 조상·후손
  - 자신의 workspace archive와 자기 cwd(런타임 경로 포함)·workspace 경로에 겹치는 디렉터리 제거. 자기 workspace의 경로가 미확인이면 디렉터리 제거를 보류한다.
  - 이번 정리에서 대상 호스트에 띄운 조사·검토 세션. 부모 라벨이 없어도 생성할 때 전체 ID를 기록하고 세션마다 `--review-agent <전체 ID>`를 넘긴다.

  동일 호스트의 자기 식별이 확인되면 같은 cwd나 workspace의 다른 세션은 기존 보호 관계와 완료 기준으로 판정한다. 자신도 백그라운드 작업을 기다리면 `idle`·`finished`로 보일 수 있다.
- **도구 제한:** 실행 환경의 상위 도구 제한을 따른다. 아래 실행 경로를 쓸 수 없으면 해당 동작을 보류하고, 보호 수준이 낮은 경로로 바꾸지 않는다.
- **실행 기록:** `${XDG_STATE_HOME:-$HOME/.local/state}/yw-paseo-cleanup/<실행 ID>/`에 남긴다. 디렉터리는 0700, 파일은 0600으로 두고 저장소에 커밋하지 않는다. 보고에 경로를 적는다. 남기는 파일은 다음과 같다.
  - 수집 결과: 처음 결과를 덮어쓰지 않는다.
  - `plan.md`: 분류, 승인 표, 계획 버전
  - `result.md`: 실행 내역과 readback
- **보호 기간:** 기본 **72시간**이다. 사용자가 실행마다 바꿀 수 있다. 기간을 바꿔도 다른 보호 조건은 그대로다.

## 읽기 전용 수집

이 폴더의 `scan.mjs`는 저장 레코드·git·gh·감독 기록·provider 이력과 전달받은 관측 파일을 읽어 분류 초안을 만든다. 데몬은 모델이 조회한다.

1. **호스트 대조:** `list_hosts`와 `paseo daemon status --json`의 `serverId`, 데몬 home과 읽을 저장소를 대조한다. 저장소 소속·완전성이 미확인이면 관계·예약도 미확인으로 둔다.
2. **MCP 조회:** `list_pending_permissions`는 별도 입력, `list_terminals(all: true)`는 모든 cwd를 관측한 입력으로 넘긴다.
3. **live 수집**
   - [공통 목록 대조](../yw-supervisor/SKILL.md#소유-확인과-목록-대조)로 수집한 두 CLI 목록을 저장 레코드와 대조한다. 비보관 에이전트의 ID별 `status`·`workspaceId`·`cwd`·`labels`를 넘긴다. 누락·불일치가 있으면 해당 항목과 영향받는 관계·workspace·경로를 보류한다.
   - `backgroundWork`는 후보 cwd의 공통 MCP `list_agents`와 후보별 `get_agent_status`에서 CLI의 ID·상태·소속을 대조해 보강한다. 수집 중 같은 호스트·cwd의 목록은 한 번 조회해 후보 간 재사용한다. CLI만 관측됐거나 필드가 빠지면 미확인이다. 양수 count나 pending은 보호한다.
   - `closed` 후보는 같은 상태의 상세 `snapshot.pendingPermissions`와 `snapshot.backgroundWork`를 기록한다. 상세는 저장값을 돌려줄 수 있다. 양수 관측을 유지하고, 상세의 명시적 `backgroundWork: null`은 0으로 바꾸지 않는다. 전역 pending과 대기·예약·감시·구독·소유 대조까지 통과해야 완료를 검토한다.
   - 매 실행에서 새로 조회하고 `node scan.mjs --help` 형식으로 실행 디렉터리에 저장한다. 입력마다 `serverId`·관측 시각·범위를, live 입력에는 `daemonVersion`도 적는다. 다른 호스트, 시각 누락, 기본 30분 초과 입력은 미확인이다.
4. **수집기 실행:**

   ```sh
   node <이 스킬 폴더>/scan.mjs --out <실행 디렉터리> --self-agent <자신의 전체 ID> --self-cwd <자신의 절대 cwd> \
     --live <live.json> --pending <pending.json> --terminals <terminals.json> --gh
   ```

   - 자기 ID를 런타임의 `PASEO_AGENT_ID`와 대조한다. 같은 호스트면 저장 레코드의 ID와 저장 또는 런타임의 cwd도 대조한다. 식별할 수 없으면 cwd와 확인된 ID의 보호를 유지하고 배치 승격을 보류한다. 조사·검토 세션 목록이 불확실해도 승격을 보류한다.
   - 다른 호스트를 지정했다면 실행 측 `PASEO_HOME`을 유지하고 대상 저장소는 `--paseo-home`으로 넘긴다. 두 저장소의 `server-id`가 다르면 기존 cwd 보호와 대상 자료에서 확인되는 관계를 적용한다. 실행 세션의 레코드가 대상에 없어도 된다.
   - **미확인:** 수집기나 입력으로 확인할 수 있었는데 확인하지 못한 조건이다. 관계·보호 자료의 `gaps`, PR 미조회, 그 cwd의 터미널 관측 없음, git 명령 실패가 해당한다. 미확인 조건이 있는 항목은 배치 승인 후보가 되지 않는다.
   - **남은 확인(`remainingChecks`):** 수집기가 원래 확인하지 않는 조건이다. 프로세스 사용, workspace script 실행 상태, teardown 내용과 영향, workspace ID 기준 터미널이 해당한다. 수집기의 터미널 판정은 cwd 기준이므로, workspace 후보에는 목록에 없더라도 workspace ID 기준 터미널 확인이 늘 남는다. 배치 승인 후보에 이 목록이 붙으며, 모델이 실행 직전에 모두 확인하기 전에는 A에 올리지 않는다.

5. **본문 발췌:** 보호와 완료 판정 상속으로 걸러 내고 남은 후보만 고른다. 고른 전체 agent ID 목록을 `--excerpt-ids`로 넘긴다. 불필요한 본문은 읽거나 저장하지 않는다. 새 출력 경로(예: `<실행 디렉터리>/excerpts`)를 주고 `--excerpts`를 붙여 다시 실행한다. 처음 결과는 그대로 둔다. 수집기는 provider 이력 파일(Claude transcript, Codex rollout)을 직접 읽는다. 찾지 못한 세션은 발췌 없음으로 남기고, `get_agent_activity`로 대신 읽지 않는다. 다른 에이전트가 보낸 요청(`<paseo-system kind="agent-message">`)도 요청으로 본다. 요청과 응답의 대응이 불확실하면 `pairUncertain`으로 표시된다.
6. **누락 확인:** 메타와 `gaps`를 확인한다. 필수 필드가 빠졌거나 형식이 다르면 영향 범위를 판단 불가로 둔다. 감독 기록의 확인된 ID·경로를 보호하고, 미확인 경로는 디렉터리 제거를 보류한다. 해석할 수 없는 `wks_` 참조와 범위를 모르는 자료 누락은 전역 보류한다. 저장 레코드에 없는 workspace 참조는 해당 ID·접두사 또는 소속 미상인 에이전트와 디렉터리 제거를 보류한다.

수집기 출력은 허용한 필드만 담는다. 경로·ID 같은 구조 값에 비밀 패턴이 있으면 출력에는 `[STRUCT_SHA256:…]`로 표시된다. 분류는 원래 값으로 끝낸 결과이며, 그런 항목을 실행할 때는 저장 레코드나 git에서 원래 경로를 다시 읽어 해시와 대조한다. `~/.paseo/agents/*` 원본에는 토큰이 있으므로 복사하거나 대화·기록에 붙이지 않는다. 발췌한 본문에도 비밀이 있을 수 있으니 보고에는 필요한 만큼만 인용한다.

## 관계와 보호 범위

관계는 두 종류로 나눠 계산한다.

- **전파 관계:** `paseo.parent-agent-id`. archive가 실제로 연쇄되는 경로이며, [archive 전 공통 안전 대조](../yw-supervisor/SKILL.md#archive-전-공통-안전-대조)의 후손 재귀 조회 대상이다.
- **보호 관계:** archive가 전파되지는 않지만 끊으면 안 되는 관계다.
  - 이어받기 체인: `zerosub.continued-from`·`handoff.from`·`agent-list.continued-from`
  - 완료 알림 구독: Paseo home의 `finish-subscriptions.json`. 라벨 없이 완료 알림만 기다리는 관계도 있다.
  - heartbeat 대상: `schedules/*.json`에서 `target.type: "agent"`인 항목. MCP `list_schedules`에는 나오지 않는다.
  - PR·MR 감시 대상: Paseo home의 `change-request-watches.json`에 있는 `watchers[].agentId`. 감시를 건 적이 없으면 파일이 없다.
  - schedule의 cwd
  - yw-supervisor 기록(`tasks.md`)의 소유 관계
  - 감독 기록의 제목 UUID와 `yw.supervisor`·`yw.role`·`yw.task` 라벨은 소유 대조에 쓸 발견 신호다.

다음 신호가 있으면 보호한다. 보호는 관계를 따라 전파되어, 보호 대상의 조상과 구독자도 보호된다. workspace에 보호 대상 구성원이 있으면 그 workspace도 보호된다. **보관된 세션도 이 대조에서 빼지 않는다.**

| 보호 사유 | 신호 |
|---|---|
| 활성 | live `running`·`initializing`, 활성 턴 |
| 사용자 대기 | `pendingPermissions`(보관된 세션 포함), 또는 현재 요청을 끝내려면 답이 필요한 질문으로 끝난 발췌 |
| 작업 대기 | 다음 중 하나: 활성·대기 중인 후손, 완료 알림 구독, live `backgroundWork.count`가 1 이상, 기록에 적힌 백그라운드 대기·재개 조건. `count`에는 heartbeat와 PR·MR 감시도 들어가고, 보관된 에이전트에는 `backgroundWork`가 나오지 않는다 |
| 예약 대기 | active 또는 paused 상태인 heartbeat·schedule의 대상, PR·MR 감시 대상 |
| 최근 | 다음 중 하나가 보호 기간 안에 있음: 기준 시각(`lastUserMessageAt`, 없으면 `lastActivityAt`), 응답·인계·작업 결과 같은 의미 있는 활동. 필요한 시각이 없거나 출처가 불확실한 경우도 포함 |
| 감독 관리 범위 | 비보관 감독(chief 포함)이 지금 소유하거나 열린 감사·정리 범위로 관리하는 lane. 그 감독이 idle·질문 대기·heartbeat 대기여도 보호한다. 과거에 언급만 된 항목은 완료나 관리 종료가 명시됐는지 확인하고, 구분할 수 없으면 보호한다 |
| 허브 | 서로 무관한 lane과 대화가 쌓인 "홈" workspace. workspace는 남기고 안의 세션만 하나씩 본다 |
| 데이터 | 미커밋·untracked 변경, OPEN PR, 어디에도 보존되지 않은 커밋, 보존 가치가 있거나 판단할 수 없는 ignored 파일 |

이어받기 체인은 같은 라벨을 끝까지 따라간다. 최신 후임이 끝나지 않았으면 옛 세션도 보호한다. 다음 경우는 판단 불가로 둔다.

- 체인에 분기나 순환이 있다.
- 체인이 다른 호스트로 이어지는데 확인할 수 없다.

## 분류와 완료 근거

에이전트·workspace·디렉터리마다 세 축을 따로 기록한다.

- **작업 상태:** 활성 / 사용자 대기 / 작업 대기 / 예약 대기 / 완료 후보 / 판단 불가
- **보존 사유:** 위 표의 사유. 여러 개일 수 있다.
- **정리 판정:** 제외 / 항목별 결정 / 배치 승인 후보. 실행 단계에서는 승인됨 / 적용 확인 / 보류 / 부분 실패를 덧붙인다.

수집기가 내는 분류는 초안이다. 초안에서 `supervisor_scope`가 붙은 항목은 review로 나오지만, 계획에서는 C(감독 관리 범위)로 옮긴다. 경계 절의 세 조건을 확인한 것만 다시 검토한다. 배치 승인 후보(A)로 올리려면 아래 완료 근거와 "자원별 정리 조건"이 **모두 확인돼야** 한다. `gaps`, 명령 오류, provider 불가 등으로 확인하지 못한 조건은 충족한 것으로 치지 않는다.

**판단 순서**

1. 전체 메타데이터와 관계로 보호 대상을 먼저 걸러 낸다.
2. 남은 후보에 완료 판정 상속을 적용한다.
3. 상속 근거가 없는 후보만 본문 발췌를 읽는다.
4. 발췌로 판단할 수 없을 때만 범위를 넓혀 확인한다. 넓히는 수단은 그 세션 하나의 provider 이력 파일 전체(첫 요청부터의 모든 요청과 응답), 소유 감독 기록, 연결된 이슈·PR이다. 이력 파일은 대화 안에서만 읽고, 기록에는 판정 근거만 요약한다. `get_agent_activity`는 쓰지 않는다.

모든 세션의 본문부터 읽지 않는다.

**완료 판정 상속**

소유 감독이나 chief가 남긴 명시적 완료 판정이 그 작업·에이전트를 포함하면, 본문을 다시 판정하지 않고 그 판정을 이어받는다. 조건은 다음과 같다.

- 기록에서 판정자, 대상, 근거, 시각, 잔여 조치, 인계 여부를 식별할 수 있다.
- 판정 뒤에 새 요청, 후속 담당, 미해결 결과가 없다.
- 지금도 pending이 없고, 아직 보관되지 않은 활성 후손이 없다.

감독 체인이 보관됐다는 사실만으로는 상속하지 않는다.
보관 시각과 마지막 활동 시각이 같아도 최근 보호를 유지한다.

**본문 판정**

상속 근거가 없는 세션은 마지막 사용자 요청과 그 대답인 마지막 응답을 함께 읽는다. 이 한 쌍은 검토의 시작점일 뿐이다. 그 응답이 앞서 남아 있던 요청·작업·백그라운드 대기까지 끝냈는지 확인한다.

- 부모 라벨이 없다고 사용자가 직접 연 대화라고 단정하지 않는다. 수동으로 만든 작업자, 분리된 세션, 라벨을 잃은 후임일 수 있다.
- 요청한 결과가 나왔고 필수 후속 조치가 없으면 **완료 후보**다. "원하시면 …" 같은 선택적 제안은 미완료로 보지 않는다.
- 요청을 끝내려면 답이 필요한 질문으로 끝났으면 **사용자 대기**다.
- 다음 경우는 범위를 넓혀 확인하고, 그래도 모르겠으면 **판단 불가**로 둔다.
  - 발췌가 잘렸다.
  - 요청과 응답의 대응이나 순서가 불확실하다.
  - 결과를 판단할 수 없다.
  - 발췌가 없다.
- 오래됐다는 이유로 판단 불가를 완료 후보로 올리지 않는다.

## 자원별 정리 조건

### 에이전트

다음을 모두 충족해야 한다.

- 완료 후보이고 보존 사유가 없다.
- [공통 안전 대조](../yw-supervisor/SKILL.md#archive-전-공통-안전-대조)의 후손 전체가 같은 계획 안에서 완료·소유 확인됐다.
- 걸려 있는 heartbeat, PR·MR 감시, 완료 알림 구독, 알림 중계가 없다.

archive하면 그 에이전트의 heartbeat에 완료 처리가 시도되고 PR·MR 감시는 지워진다. 그래서 사용자가 요청한 감시가 걸린 세션은 정리하지 않는다.

보관된 세션은 정리 대상이 아니다. 표시된 status만 보고 런타임을 끄지(kill) 않고, pending이 관측되면 사용자 대기로 보고한다.

### workspace

다음을 모두 충족해야 한다.

- [공통 안전 대조](../yw-supervisor/SKILL.md#archive-전-공통-안전-대조)의 workspace 추가 조건을 통과한다.
- 수집에서 보관된 구성원도 보호한다.
- 비보관 구성원이 모두 이번 계획에서 archive되고 readback까지 끝났다. 또는 비보관 구성원이 없다.
- 허브, schedule cwd, 감독 관리 범위가 아니다.
- 터미널과 실행 중인 workspace script가 없다. workspace archive는 cwd가 아니라 **workspaceId에 속한 터미널을 모두 종료**하며, 에이전트가 만든 터미널은 cwd와 상관없이 그 에이전트의 workspace에 속한다. 그래서 전역 `list_terminals`의 cwd 목록은 터미널이 없다는 근거가 되지 않는다. archive 직전에 workspace ID 기준(`paseo terminal ls --workspace <전체 workspace ID> --json`)으로 확인한다. 이 조회를 쓸 수 없으면 그 workspace는 보류한다.
- 제거할 실제 경로를 다른 곳에서 쓰지 않는다. realpath와 경로 포함 관계로 다음을 확인한다: 자기 작업, 다른 workspace, 에이전트, schedule, 터미널·script, 관측 가능한 프로세스.

디렉터리 처리는 workspace 종류에 따라 다르다.

- **Paseo 소유 worktree:** archive하면 설정에 따라 teardown이 실행되며, 같은 worktree를 가리키는 활성 workspace가 없으면 `git worktree remove --force`로 제거를 시도한다. Paseo는 읽을 수 있는 HEAD를 제거 전에 `refs/paseo/kept-commits/<sha>`에 보존한다. ref 쓰기에 실패하거나 teardown이 실패·시간 초과(기본 60초)되면 workspace가 보관돼도 디렉터리는 남고, teardown이 끝나지 않으면 HEAD 보존 ref도 쓰지 않고 git 등록도 남는다. 남은 디렉터리는 다음 수집에서 연결이 끊긴 worktree로 다룬다. MCP `archive_workspace`는 외부 PR 등에서 만든 workspace(`untrustedSource`)의 승인 여부를 확인하지 않고 teardown을 실행하므로, 이런 workspace에 teardown이 정의돼 있으면 보류한다. 미커밋 파일에는 이 보존이 적용되지 않으므로 아래 "디렉터리 제거 공통 조건"을 충족해야 한다.
- **local 디렉터리 workspace:** 디렉터리는 남는다. 그래서 git·HEAD 조건은 적용하지 않는다. 구성원·보호 관계·터미널 조건은 확인하고, 구성원과 터미널에 대한 archive 효과는 따로 readback한다.
- **소유 정보 불완전:** 데몬이 디스크에서 소유를 다시 확인하는 경우가 있으므로, 수집기가 worktree 소유·경로를 확정하지 못하면 `gaps`에 기록하고 archive를 보류한다.

### 연결이 끊긴 worktree

활성 workspace에 연결되지 않은 worktree가 대상이다. 수집기는 기본 위치 `<Paseo home>/worktrees/*/*`, 설정한 `worktrees.root`(Paseo처럼 `~`와 상대 경로를 해석), 프로젝트 저장소마다 `git worktree list`에 등록된 worktree(주 체크아웃·bare 제외)를 합쳐 찾는다. 두 위치 밖에 직접 만든 worktree라는 사실만으로 끝난 작업으로 보지 않는다. 다음을 모두 충족해야 한다.

- 소유 저장소의 `git worktree list --porcelain`에 등록된 정상 worktree이고 locked가 아니다.
- 경로를 다른 곳에서 쓰지 않는다. 다음 어디에서도 참조되지 않아야 한다: 비보관 에이전트의 cwd, 감독 기록, schedule, 터미널, 관측 가능한 프로세스. 비보관 에이전트의 cwd에 없다는 사실만으로 쓰지 않는다고 보지 않는다.
- 보호 기간 안에 의미 있는 수정이 없다. 루트 디렉터리 mtime이나 마지막 커밋 시각 하나만으로 판정하지 않는다. 수집기가 내는 시각은 관측한 몇 가지 시각(커밋, 루트, index, HEAD 파일) 중 가장 늦은 값일 뿐이고, 그동안 수정이 없었다는 증명은 아니다. 계획과 보고에 이 한계를 적는다. 확인할 수 없으면 판단 불가로 둔다.
- 아래 "디렉터리 제거 공통 조건"을 충족한다.

다음 디렉터리는 목록만 내고 이 스킬이 지우지 않는다.

- 깨진 worktree(gitdir 대상이 없음)
- git이 아닌 산출물 디렉터리
- 상위 저장소 안에 중첩된 경로

### Browser Use daemon

runtime 폴더(기본 `~/.config/browser-harness/runtime`)의 `bu-<이름>.pid` 경로를 `pidfile`에 넣는다. 양의 정수나 JSON 객체의 양의 정수 `pid`만 유효하다. 읽기 실패나 실행 파일 이름 불일치 시 보존한다. PID·실행 파일 이름과 해당 PID의 TCP `ESTABLISHED`만 확인한다. 이전 방식의 에이전트별 daemon이다([탭 owner](https://github.com/01-works/bootstrap/blob/main/agents/browser.md#탭-owner)).

```sh
node -e 'try {
  const raw = require("node:fs").readFileSync(process.argv[1], "utf8").trim()
  const pid = /^\d+$/.test(raw) ? Number(raw) : JSON.parse(raw)?.pid
  if (!Number.isSafeInteger(pid) || pid <= 0) process.exit(1)
  console.log(pid)
} catch { process.exit(1) }' -- "$pidfile"
```

- **A 후보:** 완료와 archive 적용을 확인한 에이전트의 전체 ID 또는 `<그 ID>-<접미사>` 이름을 가진 daemon. 이미 보관된 에이전트도 완료 근거가 있어야 한다. 근거가 없으면 B로, 비보관 에이전트의 daemon은 보존한다.
- A에는 CDP 연결이 에이전트 Chrome(9333)으로 가 있거나 연결이 없는 daemon만 넣는다. 다른 포트(개인 Chrome 9222 등)에 연결된 daemon은 B로 보낸다.
- `default`는 에이전트들이 같이 쓰는 daemon이므로 보존한다. 9333이 아닌 곳에 연결돼 있으면 B로 보고한다.
- **B:** 소유자를 모르는 이름(`personal`, 예전 작업 이름 등)은 PID 생존·시작 시각·CDP 연결을 보고한다. `personal`은 사용자에게 묻는다.
- 유효한 PID의 프로세스가 없으면 pid·socket 파일은 목록에만 넣는다. 다음 실행 때 browser-use가 다시 쓴다.
- 종료해도 그 daemon이 연 탭·창은 닫히지 않고 남는다. 남은 창은 보존하고 보고한다.

### 디렉터리 제거 공통 조건

Paseo 소유 workspace worktree와 연결이 끊긴 worktree에 모두 적용한다.

- **clean:** `GIT_OPTIONAL_LOCKS=0 git -C <경로> status --porcelain=v2 -z --untracked-files=all`이 성공하고 출력이 비어 있다. 명령이 실패하면 clean으로 보지 않는다.
- **HEAD 보존:** 다음 중 하나여야 한다.
  - HEAD가 기본 브랜치에 포함된다.
  - 그 브랜치의 MERGED PR `headRefOid`가 현재 HEAD와 같다. 병합 뒤 커밋이 더 있으면 보존된 것이 아니다.
  - DETACHED HEAD면 제거 뒤에도 남는 브랜치·태그에서 도달할 수 있다.
    `--gh`는 HEAD에 연결된 PR을 별도로 조회한다. 조회 실패는 보류한다.
- **ignored 파일:** 초안은 ignored가 있으면 보류한다. `scan.json`의 전체 목록을 저장소 기준 경로와 용도로 검토해 재생성 근거를 `plan.md`에 남긴다. 목록은 디렉터리 단위라 ignored 디렉터리는 `/`로 끝나는 한 항목이므로 그 안의 파일까지 확인한다. 이름이 `dist`라고 해서 재생성 가능하다고 보지 않는다. 전부 재생성 가능하고 나머지 조건도 충족하면 A에, 보존 파일·불명 항목·불완전한 목록은 B에 둔다.
- **teardown:** 실행 내용과 영향 범위를 확인해 계획에 넣는다. 확인할 수 없는 teardown이 걸린 workspace는 A에 넣지 않는다.

## 계획과 승인

`plan.md`에 계획 버전과 함께 다음 세 묶음을 쓴다.

**A. 배치 승인 후보**

완료와 영향 범위가 확인된 에이전트 archive, 조건을 통과한 workspace archive, 정상 worktree 제거, 끝난 에이전트의 Browser Use daemon 종료가 여기에 들어간다. 항목마다 다음을 적는다.

- 호스트와 전체 ID, 실제 경로
- 동작과 영향받는 후손·관계
- 완료 근거와 확인 시각
- 지워지는 디렉터리와 ignored 경로, 남는 브랜치·기록
- heartbeat·schedule 영향과 teardown

**B. 항목별 결정**

사용자 결정이 필요한 것을 한 표에 모아 항목마다 고르게 한다. 다음이 여기에 해당한다.

- 보존 의사가 불명확한 대화, 사용자에게 답을 기다리는 질문
- 미커밋·ignored 산출물, 고유 커밋, DETACHED HEAD
- 예약의 종료·이전, 다른 소유자의 세션 분리
- 다른 호스트의 감독 소유로 보이는 비보관 작업자 중 PR 병합·clean·보호 기간 무활동이 확인된 항목은 근거와 함께 소유 감독별로 묶어 올린다.

**C. 보존·판단 불가**

활성 lane, 감독 관리 범위, 허브, 데이터, 증거 부족 같은 사유별로 개수와 대표 ID를 적는다.

**승인 받기**

- 사용자에게 A·B를 보여 주고 승인을 받는다.
- 한 번 승인한 계획을 항목마다 다시 묻지 않는다.
- 승인 범위를 넓히지 않는다. "정리해 줘"를 데이터 폐기, 감시 종료, 진행 중 작업 중단의 승인으로 해석하지 않는다.

**B 결정의 효력**

B의 결정은 보존할지, 추가 작업을 어디까지 할지를 정하는 것이다.

- 결정으로 사실관계가 해소된 항목은 계획을 갱신하고 자원별 정리 조건을 다시 확인한다.
- B 승인만으로 A의 안전 조건을 건너뛰지 않는다.
- 이 스킬 범위를 넘는 조치는 별도 작업으로 구분한다. 미완료 작업 종료, 예약 변경, 다른 소유자의 세션 분리(detach)가 여기에 해당한다.
- 사용자가 폐기를 결정한 미완료 세션은 그 별도 작업의 결과로, "완료"가 아니라 "사용자 결정에 따른 종료"로 기록한다.

## 실행 순서와 직전 재확인

1. **실행 직전 재확인:** 새로 조회한 상태를 승인된 계획과 대조한다. 수집 때의 MCP 목록은 재사용하지 않는다.
   - 새 요청, 턴, 오류, 같은 호스트의 CLI 상태·소속과 MCP pending·backgroundWork
   - 후손·이어받기·구독의 추가와 변경
   - heartbeat·schedule, PR·MR 감시(대상과 영향받는 후손)
   - workspace 구성원과 터미널
   - git HEAD, 변경, untracked, 등록, 잠금 및 ignored 전체(`git status --ignored=traditional --porcelain=v2 -z --untracked-files=normal`). 검토한 목록과 달라졌거나 재생성 확인을 갱신할 수 없으면 보류한다.
   - teardown 정의와 내용
   - 다른 정리 주체가 이미 바꾼 상태

   안전에 영향을 주는 차이가 있으면 **그 항목과 그 항목에 의존하는 부모·workspace만** 보류한다. 대상을 조용히 늘리지 않는다.
2. **에이전트:** 승인된 잎부터 하나씩 [공통 안전 대조](../yw-supervisor/SKILL.md#archive-전-공통-안전-대조)의 archive 경로와 상태 변경 확인을 따른다.
   - 매 archive 호출 직전에, 아직 보관되지 않은 후손이 0인지 확인한다.
   - 부모 archive로 후손을 한꺼번에 정리하지 않는다.
   - 다른 소유자의 세션을 분리해서 정리를 가능하게 만들지 않는다.
   - "이미 보관됨" 응답은 공통 절에 따라 readback한 뒤 적용 확인으로 처리한다.
   - 그 밖의 거절이나 안전에 영향을 주는 상태 변화가 있으면 보존하고, 사유와 실제 상태를 `result.md`에 기록한다.
3. **workspace:** 구성원 단계가 모두 적용 확인된 workspace만 MCP `archive_workspace`로 처리한다. 호출 **직전에** git 상태(ignored 포함), 구성원, workspace ID 기준 터미널, teardown을 다시 읽는다. 구성원 조회는 [공통 안전 대조](../yw-supervisor/SKILL.md#archive-전-공통-안전-대조)의 workspace 추가 조건을 따른다. 1단계 재확인 뒤 에이전트를 처리하는 동안 바뀌었을 수 있기 때문이다. workspace archive는 구성원 archive가 하나 실패해도 계속 진행하고 디렉터리를 지울 수 있다. 그래서 구성원 확인을 먼저 끝낸다.
4. **연결이 끊긴 worktree:** 호출 직전에 git 상태(ignored 포함)와 경로 사용을 다시 읽는다. `--force` 없는 `git worktree remove`도 ignored 파일은 막지 않고 함께 지우기 때문이다. 그런 다음 `git -C <소유 저장소> worktree remove <경로>`를 `--force` 없이 실행한다. 거절되면 거기서 멈춘다. 다음 방법으로 우회하지 않는다: ignored 파일 선삭제, `--force`, `rm`, `worktree prune`.
5. **Browser Use daemon:** 호출 직전에 다음을 다시 확인한다.
   - 이름의 소유 에이전트 상태
   - 같은 방식으로 읽은 `bu-<이름>.pid`의 PID, 실행 파일 이름, 연결 대상이 계획과 같은지
   - 실행 셸에 `BH_HOME`·`BH_RUNTIME_DIR`·`BH_TMP_DIR`이 설정돼 있지 않은지. 이 값이 있으면 `--reload`가 이름과 다른 socket으로 가서 다른 daemon을 내릴 수 있다.

   그런 다음 `BU_NAME=<이름> BH_NAMED_LOCAL_DAEMON=1 browser-use --reload`로 하나씩 내린다. `BH_NAMED_LOCAL_DAEMON=1`이 없으면 그 이름의 daemon이 사라진 직후 CLI가 `default`를 내린다. 하나라도 다르면 그 항목은 보류한다. `pkill`이나 PID 지정 kill은 쓰지 않는다.

## 결과 확인과 부분 실패

- **에이전트:** 공통 절의 readback(`Archived`·`ArchivedAt`·`ParentAgentId`)을 대상과 영향받는 후손에서 확인한다. 걸려 있던 heartbeat의 실제 상태도 확인한다.
- **workspace:** 공통 목록 대조의 대상 cwd `list_workspaces`와 `workspaceId`, 구성원 각각의 보관 상태, 터미널, 디렉터리 존재 여부를 대조한다.
- **worktree:** 다음을 확인한다: 경로가 없어졌는지, `git worktree list`에서 등록이 사라졌는지, 보존하기로 한 브랜치·태그가 남았는지.
- **Browser Use daemon:** 해당 PID가 종료됐는지, `bu-<이름>.pid`·`.sock`이 사라졌는지 확인한다.

성공 반환이나 목록에서 사라진 것만으로 완료 처리하지 않는다. 적용·보류·부분 실패를 나눠 기록한다.

복구하려고 archive된 세션에 프롬프트를 자동으로 보내지 않는다. 프롬프트를 보내면 unarchive되면서 새 턴이 시작되고, 후손·heartbeat·지워진 파일은 돌아오지 않는다.

## 하지 않는 것

- running이거나 대기 중인 작업을 중단하거나 kill하지 않는다.
- 다음 명령을 쓰지 않는다: MCP `archive_agent`, `--force`, `paseo delete`, `paseo worktree archive`(브랜치까지 삭제한다).
- 저장 JSON을 직접 고치지 않는다.
- 브랜치·stash·원격 브랜치를 삭제하지 않고, PR을 닫지 않는다.
- 범위를 패턴으로 잡아 `rm`이나 `prune`을 돌리지 않는다.
- 다른 감독·chief의 lane을 인수하거나 그 작업자에게 지시하지 않는다. 다른 세션에 질문이나 재개 요청을 보내지 않는다.
- completed 상태인 schedule 이력을 지우지 않는다.

## 다른 스킬·호스트·버전과의 경계

이 스킬 폴더와 `agents/paseo.md`의 "기기 정리 스킬" 절도 [감독의 변경 창구·교훈 포착 규칙](../yw-supervisor/SKILL.md)을 따른다. 교훈은 개별 `skill-lesson` 이슈로 접수한다.

| 스킬 | 책임 |
|---|---|
| [yw-supervisor](../yw-supervisor/SKILL.md) | 자기가 맡은 작업의 운영·완료 판정과 작업 중 만든 자원 정리 |
| [yw-chief-supervisor](../yw-chief-supervisor/SKILL.md) | 여러 감독 lane의 감사, 멈춘 lane·독립 대화의 진행 요청, 완료된 감독 세션 정리 |
| yw-paseo-cleanup | 감독 lane 밖의 세션·workspace·연결이 끊긴 worktree까지 포함한 기기 전체 발견·분류·정리 |

**감독 lane**

- **정리 주체:** 감독 lane은 그 lane을 소유한 감독이나 chief가 정리한다. 이 스킬은 다음을 모두 충족할 때만 감독 lane의 잔재를 정리한다.
  - 최신 소유자와 후임을 확인했다.
  - 해당 잔재를 포함한 명시적 완료 판정이 있다.
  - 지금 다른 감독·chief의 관리 대상이 아니다.
- **읽을 기록:** 다음 기록을 모두 본다.
  - `-chief/tasks.md`(현재 관리 범위)와 `-chief/log.md`(완료 판정 근거)
  - chief가 직접 배정한 일반 `tasks.md`
  - 인계 뒤 현재 소유자가 가리키는 기록
- **겹칠 때:** 관리 중인 lane과 겹치면 그 lane은 제외하고, 조정이 필요하면 사용자에게 보고한다. 이 스킬만의 잠금은 따로 만들지 않는다.

## 버전

터미널·예약 조회는 Paseo 0.20.2에서 확인했다. 다른 버전은 수집기에 경고가 나오며, 버전에 의존하는 조건은 대상 버전에서 확인하기까지 보류한다.

동작 변경이 확인되면 문서와 수집기를 함께 고친다.

## 보고

보고에는 다음을 담는다.

- 실행 디렉터리 경로, 수집 시각, 관측한 데몬 버전과 출처
- A·B·C 집계와 대표 항목
- 사용자 결정이 필요한 B 표
- 미완료 중 멈춘 대화와 사용자 대기 목록(원 요청·근거). [chief](../yw-chief-supervisor/SKILL.md#순찰과-재개) 결정 큐나 사용자에게 넘긴다
- 실행했다면 적용·보류·부분 실패와 readback 결과
- 수집하지 못한 범위(`gaps`)

관측한 사실과 추정을 구분하고, 판단 근거로 쓴 기록의 출처를 밝힌다.
