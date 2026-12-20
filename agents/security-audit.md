# 보안 감사 스킬 (security-audit)

[cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill)의 `security-audit` 스킬로 저장소 하나를 범위를 정해 수동으로 감사한다. 매 PR 자동 리뷰는 [risk-review](risk-review.md)가 맡고, 이 스킬은 거기에 붙이지 않는다.

## 설치

`orca` 단계가 `scripts/security-audit-skill.mjs`로 고정 커밋을 받아 `~/.agents/skills/security-audit`(Codex)와 `~/.claude/skills/security-audit`(Claude, `CLAUDE_CONFIG_DIR`이 있으면 그 아래)에 설치한다. 확인은 `./bootstrap.sh doctor`.

- **고정 커밋만 설치한다.** 커밋은 스크립트의 `PINNED_SHA`에 있다. 원본 `main`을 따라가지 않으며, 올릴 때는 새 커밋의 변경을 읽고 `PINNED_SHA`를 바꾸는 PR을 낸다. 병합되면 자동 갱신이 `orca` 단계를 다시 실행해 교체한다.
- **실폴더로 복사한다.** 원본 README가 권하는 대로 링크를 풀어 복사한다(`cp -RL`). 임시 폴더에서 그 커밋만 받아 실제 HEAD가 고정 커밋인지 확인하고, 스킬 폴더 밖을 가리키는 링크가 있으면 거부한다. 두 경로 모두 같은 폴더 아래에 복사를 마친 뒤, 바꾸기 직전 상태를 다시 확인하고 rename으로 바꿔 넣는다. 하나라도 실패하면 먼저 바꾼 경로를 예전 내용으로 되돌린다. 원본 저장소 전체(벤치·컨테이너)는 설치하지 않으며 이 저장소에도 넣지 않는다.
- **같은 커밋이면 아무것도 하지 않는다.** 설치한 폴더의 `.bootstrap-source`(링크가 아닌 일반 파일, `<원본 주소>@<40자리 SHA>`)에 원본 주소와 커밋을 적는다. 두 경로 모두 고정 커밋과 같으면 네트워크 없이 끝난다.
- **다른 것은 덮어쓰지 않는다.** 같은 이름의 링크·파일, `.bootstrap-source`가 없는 폴더(직접 설치한 스킬)는 충돌로 보고 쓰기 전에 중단한다. 받지 못하면(네트워크·git 없음) 기존 설치를 그대로 두고 `orca` 단계 실패로 알린다. 다음 갱신이나 `./bootstrap.sh --only orca`가 다시 시도한다.
- [사용자 스킬](README.md#사용자-스킬) 연결(`scripts/agent-skills.mjs`)은 `agents/skills/`의 이름만 다루므로 이 폴더와 겹치지 않는다.

## 언제 쓰나

- 인증·권한·결제·외부 전송처럼 위험한 경로를 크게 바꾼 뒤, 또는 릴리스 전에 경로·하위 시스템을 정해 감사한다.
- PR diff 리뷰에는 쓰지 않는다. 그것은 [risk-review](risk-review.md)와 [역할표](orca.md#역할별-모델과-워크플로우)의 리뷰어가 한다.
- 전체 감사는 수십 개 에이전트와 한 시간 이상이 든다. 먼저 `node "$SKILL_DIR/advise.cjs" --repo <checkout>`로 단계·에이전트 수·시간을 확인해 사용자 승인을 받는다.

## 하네스

드라이버와 모든 리뷰 에이전트를 **Claude Code**(`claude`, `claude-opus-5-5`, effort `medium`)로 돌린다. 에이전트 프로세스를 띄울 때는 `delegate/run-agents.cjs --harness claude --model claude-opus-5-5 --effort medium`을 쓴다.

| 하네스 | 쓰지 않는 이유 |
|---|---|
| Antigravity(`agy`) | macOS에서 읽기 격리 self-test를 통과하지 못했다 |
| Codex(`gpt-6.3-astra`) | 감사 프롬프트를 정책상 거부하는 비율이 높다 |
| Pi | 스킬의 위임 스크립트가 지원하지 않는다 |

## 실행 가드레일

1. **감사마다 스킬 사본을 쓰고, 드라이버도 대상 저장소 밖에서 돌린다.** 대상 저장소 밖의 새 임시 폴더(`OUT`)에 설치된 스킬을 복사해 그 사본으로 실행한다. 감사 중에 자동 갱신이 스킬을 바꿔도 버전이 섞이지 않는다. 감사 드라이버(Claude Code 세션)는 `OUT` 아래 작업 폴더에서 띄우고 대상 저장소는 읽기 대상(`--repo`)으로만 넘겨, 대상 저장소의 `CLAUDE.md`·`.claude/` 설정이 드라이버 지침이 되지 않게 한다.

   ```sh
   OUT="$(mktemp -d)"
   cp -RL "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/security-audit" "$OUT/security-audit"
   SKILL_DIR="$OUT/security-audit"
   mkdir "$OUT/work" && cd "$OUT/work"   # 여기서 드라이버를 띄운다
   ```

2. **본 감사 전에 self-test를 통과시킨다.** 같은 하네스·모델·effort로 `run-agents.cjs ... --self-test`를 실행하고, 실패(종료 코드 5)나 `tool isolation unverified`면 감사를 시작하지 않는다.
3. **조용한 거부를 확인한다.** 병합 리포트 맨 위의 `thin` 경고(발견·단서 없이 짧은 메모만 남긴 리뷰어가 절반 이상)를 보고, 각 유닛 응답의 `notes`와 도구 호출 수를 확인해 JSON 안에 거부를 숨긴 유닛이 없는지 본다. 있으면 그 유닛을 다시 돌린다.
4. **산출물을 공개하지 않는다.** 고치지 않은 취약점이 담긴 `FINAL-REPORT.md`, `findings.json`, `baseline.json`, SARIF는 `OUT` 같은 저장소 밖 폴더에만 두고 공개 저장소·공개 PR·이슈에 올리지 않는다. 수정 PR에는 고친 내용만 적는다.
5. **외부 조회는 승인 후에만 한다.** 의존성 검사(OSV·레지스트리 조회)와 의존성 소스 받기는 사용자가 명시적으로 승인했을 때만 실행한다.
