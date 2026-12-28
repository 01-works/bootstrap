# 코딩 에이전트

공식 문서 링크와 설치 방법을 고른 이유는 [TOOLS.md](../TOOLS.md). 저장소에 넣는 것과 넣지 않는 것의 원칙은 [README](../README.md#설정-파일).

| 도구 | 역할 | 설치 | 저장소에 있는 설정 | 로그인 |
|---|---|---|---|---|
| [Claude Code](claude-code.md) | 터미널·Orca 코딩 작업 | 공식 설치 스크립트 (`agents` 단계) | `CLAUDE.md` (링크), `settings.json` (초기값, 없을 때만 복사) | `claude` 실행 |
| Claude 앱 ([선택](#데스크톱-앱-선택)) | Cowork·데스크톱 Claude Code | `brew install --cask claude` | | 앱에서 |
| [Codex CLI](codex.md) | 터미널·Orca 코딩 작업 | 공식 설치 스크립트 (`agents` 단계) | `AGENTS.md` (링크), `config.toml` (seed) | `codex` 실행 |
| ChatGPT 앱 (Codex 앱, [선택](#데스크톱-앱-선택)) | Work·Codex | `brew install --cask chatgpt` | | 앱에서 |
| [Orca](orca.md) | 여러 기기의 에이전트·workspace 관리 (Remote Orca Server) | `cask "stablyai/orca/orca"`, 데스크톱 서비스·텔레메트리 차단은 `orca` 단계 | [사용자 스킬](#사용자-스킬) (`orca` 단계가 링크), Orca `orchestration` 스킬 (`orca` 단계가 강제 덮어쓰기 없이 설치). 서버 등록·계정·bot은 기기에서 관리 | 계정마다 `orca account add` |
| [위험 경로 PR 리뷰](risk-review.md) | 돈·권한 등 위험 경로를 바꾼 PR만 이 기기의 Codex로 읽기 전용 리뷰하고 커밋 상태 `risk-review`로 남김 | 설정 파일이 있는 기기 한 대 (`autoupdate` 단계, LaunchAgent) | 원본 `scripts/risk-review.mjs` | `gh`·`codex` |
| [보안 감사 스킬](security-audit.md) | 위험 경로를 크게 바꾼 뒤나 릴리스 전 범위를 정한 수동 보안 감사 (매 PR 자동 실행 안 함). Claude Code(`claude-opus-5-6`, `medium`) 고정 | 외부 스킬을 고정 커밋으로 `~/.agents/skills`·`~/.claude/skills`에 실폴더 설치 (`orca` 단계) | 고정 커밋 `scripts/security-audit-skill.mjs` | |
| [브라우저 작업](browser.md) | 기본은 Orca 내장 브라우저(계정별 인증 프로필과 비인증 프로필 분리). [Browser Use](browser-use.md)의 에이전트 Chrome·개인 Chrome은 예비 | Chrome·Chrome Beta·uv (`homebrew` 단계), Browser Use CLI·공식 스킬 (`browser` 단계) | 에이전트 Chrome 자동 시작 | [Orca 인증 프로필](browser.md#기기-준비-사용자)마다 사용자가 로그인 |

네이티브 앱 GUI 작업(Computer Use)은 앱 설치와 별개로 기기마다 활성화·권한 설정이 필요하다 → [기기 GUI 작업](computer-use.md).

## 사용자 스킬

직접 만든 스킬은 이 저장소의 `agents/skills/`에서 관리한다.

| 스킬 | 용도 |
|---|---|
| [yw-model-routing](skills/yw-model-routing/SKILL.md) | Orca 워커의 `--agent`·`--model`·`--effort` 선택 |
| [yw-workspace](skills/yw-workspace/SKILL.md) | workspace 기록·일정 CLI `ws` |

`orca` 단계가 `scripts/agent-skills.mjs`로 각 스킬의 같은 원본 폴더를 `~/.agents/skills/<스킬 이름>`과 `~/.claude/skills/<스킬 이름>`에 연결한다. `~/.codex/skills`에는 중복 설치하지 않는다. 다른 내용의 같은 이름 스킬이나 Codex 중복 경로가 있으면 덮어쓰지 않고 중단한다.

## 데스크톱 앱 (선택)

Claude 앱과 ChatGPT 앱은 기본 설치·자동 갱신·`doctor` 대상이 아니다. 이미 설치된 앱은 그대로 두고, 지운 앱은 다시 설치하지 않는다. 필요한 기기에서만 `brew install --cask claude` 또는 `brew install --cask chatgpt`로 설치한다. Orca와 독립 설치한 Claude Code·Codex CLI, 두 CLI의 로그인은 앱 없이 동작한다.

- Codex 데스크톱 앱은 2026-07부터 ChatGPT 앱에 합쳐졌다. 앱 안의 `codex`는 앱 내부용이라 터미널과 Orca에는 `agents` 단계가 설치하는 CLI를 쓴다.
- `codex app`은 앱이 없으면 설치 화면을 열므로 앱 없는 기기에서는 쓰지 않는다.

### 앱이 없을 때

| 앱 전용 기능 | 앱 없이 쓰는 방법 |
|---|---|
| ChatGPT 앱의 내장 브라우저·브라우저 확장 연결. [Codex CLI는 지원하지 않는다](https://learn.chatgpt.com/docs/browser) | [Orca 내장 브라우저](browser.md), 예비로 [Browser Use](browser-use.md) |
| ChatGPT 앱의 Computer Use | [`orca computer`](computer-use.md) |
| ChatGPT 앱의 Work 화면·앱 안 예약 작업 | 대체 없음. 필요하면 앱을 유지한다 |
| Claude 앱의 Cowork·Dispatch·데스크톱 Claude Code | 터미널·Orca의 Claude Code. Cowork·Dispatch는 대체 없음 |
| Claude 앱이 등록한 Chrome 연결(`com.anthropic.claude_browser_extension`) | Chrome 확장을 두고 `claude --chrome`을 실행하면 CLI가 자기 연결(`com.anthropic.claude_code_browser_extension`)을 등록한다. 처음에는 Chrome을 다시 시작한다 ([공식](https://code.claude.com/docs/en/chrome)) |

### 앱 제거

ChatGPT 앱은 `~/.codex/config.toml`에 앱 안의 실행 파일을 쓰는 `node_repl` MCP와 플러그인을 등록한다. 앱만 지우면 Codex CLI는 계속 동작하지만 세션마다 MCP 시작 경고가, 턴마다 `Stop` 훅 실패가 나온다(CLI 0.180.0에서 확인). 앱 안의 `cua_node`를 다른 곳에 복사해 쓰는 방법은 공식 지원 경로가 아니므로 쓰지 않는다.

기기마다 사용자가 한 대씩 한다. 한 대에서 끝까지 확인한 뒤 다음 기기로 넘어간다.

1. 위 표에서 대체가 없는 기능을 쓰지 않는지 확인하고 지울 앱을 종료한다. Chrome의 ChatGPT 확장도 앱과 함께 쓰는 기능이다. 진행 중인 세션은 종료하지 않는다. 로그인 정보를 CLI와 함께 쓸 수 있으므로 앱에서 로그아웃하지 않는다. Claude 앱만 지우면 2·3번은 건너뛴다.
2. ChatGPT 앱을 지울 때는 기본 홈과 Orca 계정별 홈의 `config.toml`을 각각 백업하고 앱 전용 항목만 지운다. `node_repl`은 앱 경로를 가리킬 때만 지운다. `notify`·훅·신뢰 기록과 다른 플러그인은 그대로 둔다.
   - `codex plugin remove`는 쓰지 않는다. `~/.codex/plugins/cache`까지 지워 실행 중인 세션의 훅과 Chrome의 ChatGPT 확장 연결이 끊긴다.
   - 아래 방식은 이미 떠 있는 세션의 앱 도구를 유지하고 새 세션에만 적용된다(CLI 0.180.0에서 확인). 실행하는 동안에는 Codex 설정을 바꾸거나 새 세션을 띄우지 않는다. 기존 세션이 끝나기 전에 MCP '다시 연결'을 누르면 앱 도구가 끊긴다.

   ```sh
   /usr/bin/python3 -I - <<'EOF'
   import glob, os, re, shutil, tempfile
   home = os.path.expanduser('~')
   apps = 'browser|chrome|unified-computer-use|computer-use|codex-app-tools'
   for path in [home + '/.codex/config.toml'] + glob.glob(home + '/Library/Application Support/orca/codex-accounts/*/home/config.toml'):
       if not os.path.isfile(path) or os.path.islink(path):
           continue
       raw = open(path, 'rb').read()
       blocks = re.split(r'(?m)^(?=[ \t]*\[)', raw.decode())
       app_repl = any(re.match(r'\s*\[mcp_servers\.node_repl\]', b) and re.search(r'''(?m)^\s*command\s*=\s*["'][^"'\n]*/ChatGPT\.app/''', b) for b in blocks)
       drop = r'''\s*\[plugins\.["'](%s)@openai-bundled["'][\].]''' % apps
       if app_repl:
           drop += r'|\s*\[mcp_servers\.node_repl[\].]'
       new = ''.join(b for b in blocks if not re.match(drop, b)).encode()
       if new != raw:
           # 여러 줄 문자열 안의 예시를 실제 표로 잘못 볼 수 있다.
           if re.search(rb'"""|\'\'\'', raw):
               print('여러 줄 문자열이 있어 바꾸지 않음, 직접 정리:', path)
               continue
           if not os.path.exists(path + '.before-app-removal'):
               shutil.copy2(path, path + '.before-app-removal')
           fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
           with os.fdopen(fd, 'wb') as f:
               f.write(new)
           shutil.copymode(path, tmp)
           if open(path, 'rb').read() != raw:
               os.unlink(tmp)
               print('그사이 바뀜, 다시 실행:', path)
               continue
           os.replace(tmp, path)
       left = re.search(r'''/ChatGPT\.app/|["'](%s)@openai-bundled["']''' % apps, new.decode())
       print('남은 항목 있음:' if left else '정리됨:', path)
   EOF
   ```

3. `남은 항목 있음`이나 `직접 정리`가 나온 파일은 `grep -nE 'ChatGPT\.app|@openai-bundled'`로 그 줄을 직접 확인한다. `직접 정리`가 나온 파일은 백업한 뒤 2번의 앱 전용 항목만 손으로 지운다. Orca로 새 Codex 세션을 띄운 뒤 2번을 다시 실행해 되살아난 항목이 없는지 확인한다. 처음 만든 백업은 덮어쓰지 않는다. 앱은 2번을 실행하기 전에 시작한 Codex 세션이 모두 끝난 뒤에 지운다. 아직 앱을 부르지 않은 세션은 아래 명령에 나오지 않는다. 지우기 직전에 이 명령이 PID를 출력하면 앱을 쓰는 프로세스가 남은 것이므로 지우지 않는다.

   ```sh
   lsof -n -P -u "$(id -un)" -Fpn 2>/dev/null | awk '/^p/ {p = substr($0, 2)} /^n.*\/ChatGPT\.app\// {print p}' | sort -u
   ```

4. 지울 앱만 `brew uninstall --cask chatgpt` 또는 `brew uninstall --cask claude`로 제거한다. 앱 데이터까지 지우는 `--zap`은 쓰지 않는다. Homebrew 밖에서 설치한 앱은 Finder에서 휴지통으로 옮긴다. 앱을 이미 손으로 지웠어도 Homebrew 기록이 남아 있으면 `brew upgrade`가 다시 설치할 수 있으므로 `brew uninstall --cask`로 기록을 지운다.
5. 새 세션에서 `codex mcp list`에 앱 경로가 없는지, `codex`·`claude`의 로그인과 Orca의 두 에이전트가 정상인지 확인하고 `./bootstrap.sh doctor`를 실행한다.

되돌리려면 앱을 다시 설치해 실행하고 `codex mcp list`와 앱의 Plugins에서 항목이 다시 등록됐는지 확인한다. 없으면 백업에서 필요한 항목만 옮긴다. 백업으로 통째로 덮으면 그 뒤에 추가된 설정이 사라진다.

## 메모리

Claude Code 자동 메모리와 Codex 메모리는 모든 기기에서 끈다. 기기마다 따로 쌓이고 두 도구가 공유하지 않아 같은 작업의 규칙이 달라진다.

- 끄기: `agents` 단계가 `scripts/agent-memory.mjs`로 `~/.claude/settings.json`의 `autoMemoryEnabled`를 `false`로 바꾸고 `codex features disable memories`를 실행한다. 이미 있는 설정 파일에서도 이 값을 바꾸고 예전에 넣은 [자동 요약](claude-code.md#자동-요약) 창 값을 지우고 Claude [기록 보존](claude-code.md#기록-보존) 기간을 184일 이상으로 올리며, Codex `config.toml`에 자동 요약 한도가 없으면 넣는다. Claude Code는 이 값이 `false`이면 메모리를 읽지도 쓰지도 않는다. 새 기기 초기값도 같다.
- 적용 시점: 새 세션부터. 다시 켜진 기기는 `doctor`가 알리고 `./bootstrap.sh --only agents`로 끈다.
- 기존 메모리 파일은 지우지 않는다. 필요한 내용은 확인해서 저장소로 옮긴다.
- Orca 봇: Orca에는 이 기능을 끄는 설정이 없어 공통 지침(`CLAUDE.md`)으로 막는다. 봇 설정의 자동 정리(Tidy-up)는 봇마다 끈다. Orca가 스스로 쓰는 `memory/journal/`은 그대로 둔다.
