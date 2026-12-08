# yw-heavy 호환 모드의 구버전과 전환

[공용 heavy 대기열](heavy-queue.md)에서 분리한, 구버전이 남은 기기용 절차다.

같은 대기열을 쓰는 구현이 셋 있다. 모두 첫 필드(ID)로 줄을 읽으므로 섞여 돌아도 대기열을 읽을 수 있다.

| 구현 | 줄 | 실행 lock owner | 편집 lock | 새 도구의 처리 |
|---|---|---|---|---|
| `/tmp/cc-yw-heavy.sh` (구 bash) | 구형식 | `{"pid":<$PPID>,…}` | 디렉터리 + `{"pid":N,"task":"T"}` | 줄·실행 lock 보존(관문 닫힘), 편집 lock은 pid ESRCH면 회수 |
| 감독 세션의 zsh `heavy.sh` | 구형식 | `"PID"` 키 | 없음(잠금 없이 다시 씀) | 보존. shim으로 바꾸거나 폐기 (소유 세션 동의) |
| `/tmp/R1-heavy.py` | 구형식 | `{"pid": N, …}` (콜론 뒤 공백, `v` 없음) | 디렉터리 + `pid=N task=T` | 줄·실행 lock 보존, task는 읽음(같은 ID·release), 편집 lock은 pid ESRCH면 회수 |

- 이전 도구 `/tmp/cc-yw-heavy.sh`(bash, git 밖)의 파일 형식을 읽는다. 새 줄에는 `v=2`, 새 owner에는 `"v":2`가 붙고, 구버전은 첫 필드만 읽으므로 그대로 읽는다. 구버전 acquire가 다시 부르는 `enqueue`는 구형식 줄을 쓴다. 파일 형식 호환과 spin/backoff의 잠금 경쟁은 별개이므로 설치본 변경에는 [설치본 갱신](heavy-queue.md#설치본-갱신-spin-대기에서-backoff-대기로)의 drain 절차가 필요하다.
- `heavy` 단계는 `/tmp/cc-yw-heavy.sh`가 **없을 때만** `~/.local/bin/yw-heavy`로 가는 링크를 만든다. 일반 파일(구버전)이 있으면 그대로 둔다. 그래서 이 저장소의 병합과 자동 갱신은 실행 중인 구버전을 바꾸지 않는다. `/tmp`는 재시동 때 비워진다. 링크는 저절로 다시 생기지 않고, `heavy` 단계가 다시 돌 때(yw-heavy 변경, 전체 설치, `./bootstrap.sh --only heavy`)만 생긴다. `doctor`가 링크 없음을 알린다. 정식 경로는 `~/.local/bin/yw-heavy`다.
- 구버전이 일반 파일로 있는 기기의 전환은 감독자가 아래 절차로 따로 한다.

## 전환 (구버전이 있는 기기)

1. [설치본 갱신](heavy-queue.md#설치본-갱신-spin-대기에서-backoff-대기로) 절차에 따라 신규 제출을 중지하고 실행·대기자·구 helper를 모두 drain한다. nightly 미실행·실행 lock 부재·빈 대기열·편집 lock 부재를 확인한다. 아래 프로세스 조회는 후보 조사용이므로 소유 세션과도 대조한다.

   ```sh
   cat /tmp/yw-heavy-check.lock/owner.txt 2>/dev/null
   test ! -e /tmp/yw-heavy-queue.edit.lock
   cp /tmp/yw-heavy-queue /tmp/yw-heavy-queue.snapshot.$(date +%H%M%S)
   pgrep -f 'cc-yw-heavy.sh|heavy.sh'      # 구버전 대기자 PID 기록
   ```

2. 설치 단계를 실행한 뒤 확인한다: `cmp <저장소>/scripts/yw-heavy.sh ~/.local/bin/yw-heavy`, `./bootstrap.sh doctor`의 heavy 항목.
3. 격리 시험: `d=$(mktemp -d); YW_HEAVY_QUEUE=$d/q YW_HEAVY_EXEC_LOCK=$d/x YW_HEAVY_EDIT_LOCK=$d/e ~/.local/bin/yw-heavy run SMOKE s s -- true; echo $?` → 0. `~/.local/bin/yw-heavy status`(실제 대기열, 읽기 전용)에서 빈 대기열·실행 lock 부재와 기존 mode·pause 상태 보존을 확인한다.
4. 조건 재확인: 1번의 drain과 신규 제출 보류 조건을 전환 직전에 다시 확인한다. 하나라도 어긋나면 멈춘다.
5. 백업 후 원자적 전환:

   ```sh
   cp -p /tmp/cc-yw-heavy.sh /tmp/cc-yw-heavy.sh.pre-switch-$(date +%Y%m%d-%H%M%S)
   ln -s "$HOME/.local/bin/yw-heavy" /tmp/cc-yw-heavy.sh.switch.$$ && mv -f /tmp/cc-yw-heavy.sh.switch.$$ /tmp/cc-yw-heavy.sh
   ```

6. 확인: `readlink /tmp/cc-yw-heavy.sh`, `bash /tmp/cc-yw-heavy.sh status`, 대기열이 비어 있는지, 편집 lock이 없는지, 구버전 대기자가 새로 생기지 않았는지 확인한다.
7. 구형식 줄마다 대기자가 살아 있는지 확인한다(`pgrep -f '<ID>' >/dev/null`의 종료 코드로 대조. ID의 정규식 문자는 이스케이프한다. 예: `R1+1` → `'R1\+1'`). 대기자가 없는 고아 줄은 관문을 계속 닫아 두므로 `yw-heavy release <ID>`로 지운 뒤 소유 감독 세션에 알린다. 대기자가 살아 있거나 대조할 수 없으면 지우지 않는다.
8. `yw-heavy resume`과 호출자 쪽 제출 재개 후 관찰한다. 다음 두 번의 인계에서 release마다 다음 맨 앞 대기자가 차례를 얻는지, 회수 기록에 살아 있는 pid가 없는지 본다.

즉시 롤백하는 경우: `status`·`acquire`·`release`가 종료 코드 1이나 bash 오류를 냄, 정상 release가 아닌데 줄이 사라지거나 순서가 바뀜, 편집 lock이 2분 넘게 남음, 살아 있는 pid(시작 시각 일치)를 회수한 기록, 실행 lock owner와 실제 실행 중인 작업이 다름.

## 구버전 바이너리로 롤백

[활성화와 롤백](heavy-queue.md#활성화와-롤백)의 drain 절차를 따른다. 호환 모드라도 신규 제출을 멈추고, 실행·대기자·구버전 프로세스가 모두 끝난 뒤 상태 형식을 확인하고 원자적으로 교체한다. no-reclaim 표지만 만들고 실행 중 바이너리나 편집 표지를 바꾸는 방식은 쓰지 않는다.
