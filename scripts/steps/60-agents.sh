#!/usr/bin/env bash
# 코딩 에이전트 CLI. Claude Code와 Codex는 공식 문서가 기본으로 안내하는 설치 스크립트를 쓰고 스스로 업데이트된다. 근거: TOOLS.md
# claude·codex는 ~/.local/bin에 설치된다.
# Orca 앱은 Brewfile에서 설치된다. Claude·ChatGPT 앱은 선택이라 설치하지 않으며 CLI는 앱 없이 동작한다 (agents/README.md#데스크톱-앱-선택). 로그인 안내는 auth 단계가 모아서 보여 준다.
set -euo pipefail
source "$BOOTSTRAP_ROOT/scripts/lib.sh"

export CODEX_NON_INTERACTIVE=1  # Codex 설치 끝에 "지금 실행할까요?"를 묻지 않게 한다

failed=0

# install_cli <명령> <설치 스크립트 주소> <실행할 셸> [설치 스크립트 인자...]
# curl | sh는 받기에 실패해도 성공으로 끝나므로, 먼저 받아 두고 확인한 뒤 실행한다. 하나가 실패해도 다른 하나는 설치한다.
install_cli() {
  local cmd="$1" url="$2" shell="$3" script
  shift 3
  if has "$cmd"; then
    if cli_works "$cmd"; then
      ok "$cmd $("$cmd" --version 2>/dev/null | head -1)"
    else
      warn "$cmd 실행 실패: $(command -v "$cmd"). 기존 설치는 유지합니다. TOOLS.md의 공식 설치 방법으로 복구하세요"
      failed=1
    fi
    return 0
  fi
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

# Sites는 계정 연결 없이 --help로 실행을 확인할 수 있다.
install_sites() {
  local bin="$HOME/.local/bin" tmp checksum
  if has sites; then
    sites --help >/dev/null || return 1
    # 이전 공식 배포본만 교체한다. 직접 설치한 다른 명령과 로컬 수정은 보존한다.
    checksum="$(shasum -a 256 "$bin/sites" 2>/dev/null | cut -d' ' -f1)" || checksum=""
    if [[ "$(command -v sites)" != "$bin/sites" || -L "$bin/sites" ]] ||
       [[ "$checksum" != 244b783ee22a80a657327c69a25a498277ac43527c5e509711f07626d5eaa7a9 &&
          "$checksum" != d5bd5049b40e94e69b5da47885623cf389370892552c3e2bbf83f7f7cac3049b ]]; then
      ok "sites ($(command -v sites))"
      return 0
    fi
  elif [[ -e "$bin/sites" || -L "$bin/sites" ]]; then
    warn "기존 경로 유지: $bin/sites"
    return 1
  fi
  if [[ "$DRY_RUN" == 1 ]]; then
    info "[dry-run] Sites CLI를 $bin/sites 에 설치"
    return 0
  fi
  mkdir -p "$bin" || return 1
  tmp="$(mktemp -d "$bin/.sites.XXXXXX")" || return 1
  if curl -fsS --max-time 60 https://sites.01.software/sites.mjs -o "$tmp/sites" &&
     chmod 755 "$tmp/sites" && "$tmp/sites" --help >/dev/null &&
     mv "$tmp/sites" "$bin/sites"; then
    rmdir "$tmp"
    ok "sites 설치됨. 연결이 필요하면 Sites 계정 메뉴 ‘내 컴퓨터’에서 연결하세요"
  else
    rm -rf "$tmp"
    return 1
  fi
}
if ! install_sites; then
  warn "sites 설치 또는 실행 실패. 다시: ./bootstrap.sh --only agents"
  failed=1
fi

# 로컬 메모리는 기기마다 달라지므로 끄고, 예전에 넣은 Claude 자동 요약 창 값을 지운다 (agents/README.md#메모리, agents/claude-code.md#자동-요약). 설치가 실패한 CLI는 위에서 이미 알렸다.
if has node && cli_works claude && cli_works codex; then
  # shellcheck disable=SC2046
  node "$BOOTSTRAP_ROOT/scripts/agent-memory.mjs" $([[ "$DRY_RUN" != 1 ]] || printf %s --dry-run) || failed=1
fi

exit "$failed"
