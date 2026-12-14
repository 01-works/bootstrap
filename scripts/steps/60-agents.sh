#!/usr/bin/env bash
# 코딩 에이전트 CLI. 모두 공식 문서가 기본으로 안내하는 설치 스크립트를 쓰고 스스로 업데이트된다. 근거: TOOLS.md
# claude·codex는 ~/.local/bin, opencode는 ~/.opencode/bin에 설치된다. opencode 설치기는 셸 설정을 고치지 않게 하고 PATH는 .zprofile이 맡는다.
# pi만 공식 문서의 npm 대안으로 fnm 기본 Node에 설치한다(공식 설치 스크립트는 대화형). 그래서 runtimes 단계 뒤에 온다.
# 앱(Claude, ChatGPT, Paseo)은 Brewfile에서 설치된다. 로그인 안내는 auth 단계가 모아서 보여 준다.
set -euo pipefail
source "$BOOTSTRAP_ROOT/scripts/lib.sh"

export CODEX_NON_INTERACTIVE=1  # Codex 설치 끝에 "지금 실행할까요?"를 묻지 않게 한다

failed=0

# installed <명령>: 이미 있으면 실행되는지 확인하고 성공(0), 없으면 1. 실행되지 않는 기존 설치는 덮어쓰지 않는다.
installed() {
  has "$1" || return 1
  if cli_works "$1"; then
    ok "$1 $("$1" --version 2>/dev/null | head -1)"
  else
    warn "$1 실행 실패: $(command -v "$1"). 기존 설치는 유지합니다. TOOLS.md의 공식 설치 방법으로 복구하세요"
    failed=1
  fi
}

# install_cli <명령> <설치 스크립트 주소> <실행할 셸> [설치 스크립트 인자...]
# curl | sh는 받기에 실패해도 성공으로 끝나므로, 먼저 받아 두고 확인한 뒤 실행한다. 하나가 실패해도 다른 하나는 설치한다.
install_cli() {
  local cmd="$1" url="$2" shell="$3" script
  shift 3
  ! installed "$cmd" || return 0
  if [[ "$DRY_RUN" == 1 ]]; then
    info "[dry-run] $url 을 받아서 $shell 로 실행"
    return 0
  fi
  if script="$(curl -fsSL "$url")" && printf '%s\n' "$script" | "$shell" -s -- "$@" && cli_works "$cmd"; then
    ok "$cmd 설치됨"
  else
    warn "$cmd 설치 실패. 다시: ./bootstrap.sh --only agents"
    failed=1
  fi
}

install_cli claude https://claude.ai/install.sh bash
install_cli codex https://chatgpt.com/codex/install.sh sh
install_cli opencode https://opencode.ai/v2/install bash --no-modify-path  # v2 설치기. 예전 opencode.ai/install은 v1만 설치한다
# Paseo는 OpenCode v2를 2.0.10 이상부터 받는다. 실행되기만 하는 오래된 v2를 성공으로 넘기지 않는다.
if [[ "$DRY_RUN" != 1 ]] && has opencode; then
  oc_version="$(opencode --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"
  if [[ "$oc_version" =~ ^2\.0\.([0-9]+)$ ]] && (( BASH_REMATCH[1] < 10 )); then
    warn "opencode $oc_version: Paseo는 v2를 2.0.10 이상부터 받습니다. opencode upgrade로 올리세요"
    failed=1
  fi
fi

# Pi: Paseo의 DeepSeek (Pi) 프로필용. 공식 문서의 npm 설치이며 Node 22.19 이상이 필요하다(runtimes 단계의 Node 24).
if ! installed pi; then
  if [[ "$DRY_RUN" == 1 ]]; then
    info "[dry-run] npm install -g --ignore-scripts @earendil-works/pi-coding-agent"
  elif has npm && npm install -g --ignore-scripts @earendil-works/pi-coding-agent && cli_works pi; then
    ok "pi 설치됨"
  else
    warn "pi 설치 실패. Node가 없으면 ./bootstrap.sh --only runtimes 후 다시: ./bootstrap.sh --only agents"
    failed=1
  fi
fi

# 로컬 메모리는 기기마다 달라지므로 끄고, 예전에 넣은 Claude 자동 요약 창 값을 지운다 (agents/README.md#메모리, agents/claude-code.md#자동-요약). 설치가 실패한 CLI는 위에서 이미 알렸다.
if has node && cli_works claude && cli_works codex; then
  # shellcheck disable=SC2046
  node "$BOOTSTRAP_ROOT/scripts/agent-memory.mjs" $([[ "$DRY_RUN" != 1 ]] || printf %s --dry-run) || failed=1
fi

exit "$failed"
