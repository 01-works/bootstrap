---
name: yw-paseo-cleanup
description: Paseo archive로 지워지지 않은 잔재만 조사해 정리한다. workspace archive가 남긴 연결 끊긴 worktree와 예전 Browser Use 이름 daemon이 대상이다. 정상 종료된 Paseo 세션·workspace 정리는 Paseo archive를 쓴다.
---

# YW Paseo Cleanup

Paseo의 workspace archive가 이미 정리한 세션·workspace·worktree는 다루지 않는다. archive로 남은 잔재만 확인하고, 사용자가 승인한 항목만 지운다.

## 연결이 끊긴 worktree

Paseo worktree가 남았지만 어떤 활성 workspace에도 속하지 않은 경우다. 다음을 모두 확인한 뒤에만 정리한다.

- 소유 저장소의 `git worktree list --porcelain`에 등록돼 있고 locked가 아니다.
- 비활성 workspace의 `cwd`, 예약·터미널·관측 가능한 프로세스가 그 경로를 쓰지 않는다.
- `GIT_OPTIONAL_LOCKS=0 git -C <경로> status --porcelain=v2 -z --untracked-files=all`이 성공하고 출력이 비어 있다. ignored 파일은 목록을 확인해 전부 재생성 가능한 것만 정리하고, 보존할 파일·불명 항목이 있으면 남긴다.
- HEAD가 기본 브랜치·브랜치·태그에서 도달 가능하거나, 그 브랜치의 MERGED PR `headRefOid`가 현재 HEAD와 같다. 확인할 수 없으면 남긴다.
- 실행 직전에 git 상태(ignored 포함)와 경로 사용을 다시 확인한다.

`git -C <소유 저장소> worktree remove <경로>`를 `--force` 없이 실행한다. 거절되면 우회하지 말고 남긴다. 브랜치·stash·원격 브랜치를 지우지 않는다.

## 예전 Browser Use 이름 daemon

에이전트마다 이름 있는 daemon(`BU_NAME`)을 쓰던 방식의 잔재다. runtime 폴더의 `bu-<이름>.pid`로 PID·실행 파일 이름·CDP 연결 대상을 확인한다.

- 이름의 주인인 에이전트가 보관됐거나 없고, 남은 작업·예약·터미널이 없을 때만 내린다.
- CDP 연결이 없는 daemon 또는 에이전트 Chrome(9333)에 붙은 daemon만 대상이다. 개인 Chrome 포트에 붙었거나 소유자를 모르는 daemon은 남긴다.
- `default`와 `personal`은 남긴다.
- 실행 직전에 pidfile·PID·실행 파일 이름·연결 대상을 다시 확인한다. 실행 셸에 `BH_HOME`·`BH_RUNTIME_DIR`·`BH_TMP_DIR`이 설정돼 있으면 다른 socket을 내릴 수 있으므로 보류한다.
- 확인한 daemon만 `BU_NAME=<이름> BH_NAMED_LOCAL_DAEMON=1 browser-use --reload`로 하나씩 내린다. `pkill`이나 PID 직접 종료를 쓰지 않는다. 남은 창·탭은 닫지 않고 보고한다.

## 하지 않는 것

- 살아 있거나 사용자 답·백그라운드·예약을 기다리는 세션·workspace를 중단·archive하지 않는다.
- Paseo 저장 JSON을 직접 고치거나 세션에 프롬프트를 보내지 않는다.
- 브랜치·stash·원격 브랜치·PR을 닫거나 지우지 않는다.
- 범위를 패턴으로 잡아 `rm`·`prune`하지 않는다.
