#!/usr/bin/env bash
# local.bootstrap.paseo가 로그인할 때와 주기마다 실행한다.

# 업그레이드도 같은 방식으로 독립 데몬을 띄운다. 에이전트에 bootstrap 작업 환경을 넘기지 않는다.
paseo_daemon_start() {
  local cli="$1"
  shift
  env -u BOOTSTRAP_UNATTENDED -u BOOTSTRAP_LOCKED -u BOOTSTRAP_RESULTS -u BOOTSTRAP_ROOT -u DRY_RUN -u ASSUME_YES \
    -u PASEO_HOST -u PASEO_DESKTOP_MANAGED \
    PATH="$PATH:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin" "$cli" daemon start "$@" </dev/null
}

[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

cli="${BOOTSTRAP_PASEO_APP:-/Applications/Paseo.app}/Contents/Resources/bin/paseo"
[[ -x "$cli" ]] || exit 0

unset PASEO_HOST PASEO_DESKTOP_MANAGED
daemon_stopped() {
  local status state
  status="$("$cli" daemon status --json 2>/dev/null)" || return 1
  state="$(/usr/bin/plutil -extract localDaemon raw -o - - <<<"$status" 2>/dev/null)" || return 1
  [[ "$state" == stopped ]]
}

# 상태 조회만 할 때는 잠금을 차지하지 않는다. 시작 여부는 잠금을 얻은 뒤 다시 확인한다.
daemon_stopped || exit 0
unset BOOTSTRAP_LOCKED
lock_acquire || exit 0
daemon_stopped || exit 0

# 백그라운드 supervisor만 남기고 이번 확인을 끝낸다.
paseo_daemon_start "$cli" --timeout 30
