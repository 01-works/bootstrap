# Codex

## 설치

`agents` 단계가 공식 문서의 기본 설치 스크립트로 설치한다. `~/.local/bin/codex`에 설치된다. Claude Code와 같은 방식이다. 자체 업데이트는 CLI를 직접 실행할 때만 돌아서 에이전트 관리 앱·`codex exec`로만 쓰는 기기에서는 한 달 넘게 멈춘 적이 있다. 새 모델은 최신 CLI에서만 열리기도 한다(구버전은 "not supported when using Codex with a ChatGPT account"로 거절된다). 그래서 자동 갱신이 하루에 한 번 `codex update`를 실행한다 ([변경 전파](../README.md#변경-전파)). Codex는 `CODEX_HOME`으로 설치 위치를 판별하는데, Orca 계정 홈처럼 `CODEX_HOME`이 `~/.codex`와 다르면 `~/.codex`의 standalone 설치를 찾지 못한다. 자동 갱신은 PATH의 `codex`가 `~/.codex`의 같은 실행 파일일 때만 `CODEX_HOME`을 지우고, 다른 홈에 따로 설치했으면 그대로 둔다. npm 전역 설치는 Node 버전별로 따로 깔려서 fnm 기본 버전을 바꾸면 사라지고, Homebrew cask는 `brew upgrade`를 해야 올라가서 쓰지 않는다 ([TOOLS.md](../TOOLS.md)).

npm이나 Homebrew로 설치한 Codex가 이미 있으면, 설치 스크립트가 `~/.zprofile`에 `# >>> Codex installer >>>` PATH 줄을 추가한다. `.zprofile`은 이 저장소 파일에 링크되므로, 기존 설치를 지운 뒤 그 줄은 빼면 된다(우리 `.zprofile`에 `~/.local/bin`이 이미 있다).

ChatGPT 앱(Codex 앱 포함)은 선택이며 CLI 실행에 필요하지 않다. 설치와 제거, 앱이 `config.toml`에 남긴 항목 정리는 [데스크톱 앱](README.md#데스크톱-앱-선택).

## 설정

| 파일 | 저장소 | 이유 |
|---|---|---|
| `~/.codex/AGENTS.md` | [링크](../home/codex/.codex/AGENTS.md) | 모든 프로젝트 공통 지시. Claude Code의 `CLAUDE.md`와 같은 파일(저장소 안 링크) |
| `~/.codex/config.toml` | [seed](../home/codex/.codex/config.toml.seed): 없을 때만 복사 | Codex가 이 파일에 계속 써넣는다 |
| `~/.codex/hooks.json` | 넣지 않음 | 훅이 부르는 도구가 기기마다 다르다 |
| `auth.json`, 세션, 기록 | 넣지 않음 | 인증·기기 상태 |

### config.toml을 링크하지 않는 이유

Codex는 새 폴더에서 실행될 때마다 신뢰 폴더 목록(`[projects."/Users/..."]`)을 이 파일에 추가한다. 그래서 기기마다 다르고, 링크하면 커밋할 때마다 의미 없는 변경이 생기고 프로젝트 경로가 저장소에 남는다. 플러그인 목록, ChatGPT 앱 내부 경로, `node_repl` MCP 설정, `notify` 명령도 앱이 관리한다. 이런 항목은 seed로 옮기지 않고, 앱을 쓰는 동안 그대로 둔다. 앱을 지울 때는 [정리한다](README.md#앱-제거).

seed에는 모델, 추론 강도, 에이전트 수, 기능 플래그, 데스크톱 설정을 넣었다.

seed를 바꿔도 이미 `config.toml`이 있는 기기에는 반영되지 않는다. 각 기기에서 직접 고친다. 예외로 메모리 끄기와, 최상위에 없을 때의 `model_auto_compact_token_limit`(200,000)은 `agents` 단계가 적용한다 ([메모리](README.md#메모리), [자동 요약](claude-code.md#자동-요약)).

### Figma MCP

OAuth 인증이 없는 환경에서 세션을 시작할 때마다 오류가 날 수 있어 Figma MCP는 필요한 경우 사용하는 Codex 설정에 직접 등록한다. [Figma의 Codex CLI 설정 안내](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/#codex-cli)

이전 seed로 만든 설정에서 OAuth 오류가 반복되면 `[mcp_servers.figma]`에 `enabled = false`를 넣고 새 Codex 세션을 시작한다. 계정별 OAuth 인증은 관련 이슈에서 다룬다. [#82](https://github.com/01-works/bootstrap/issues/82)

## 로그인

`codex`를 처음 실행하면 "Sign in with ChatGPT"를 고른다.
