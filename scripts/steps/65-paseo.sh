#!/usr/bin/env bash
# 사용자 스킬 연결, Paseo 데몬 첫 설정(앱 없이), 빠진 프로필 추가와 에이전트용 Paseo 도구 켜기·머지 후 자동 아카이브 끄기, 기본 플러그인 설치·버전 맞춤, 기본 스킬 첫 설치,
# Tailscale 연결(데몬 비밀번호·Tailscale 주소·relay 끄기, 배치표 기기 host 등록, ui 기기 Dock 숨김. scripts/paseo-tailnet.mjs).
# Desktop 종료 후 데몬 유지 설정을 저장한다. 늘 켜두는 기기는 멈춘 데몬을 자동으로 띄우고 한 시간마다 새 버전을 확인한다.
# 기존 프로필 수정은 --update.
set -euo pipefail
source "$BOOTSTRAP_ROOT/scripts/lib.sh"

if ! has node; then
  if [[ "$DRY_RUN" == 1 ]]; then
    info '[dry-run] Node 설치 후 사용자 스킬 연결, Paseo 프로필·도구 설정'
    exit 0
  fi
  die 'Node 없음. ./bootstrap.sh --only runtimes,paseo 로 다시 실행하세요'
fi
# 스킬 연결이 실패해도(경로 충돌 등) 데몬 등록·프로필·플러그인 작업은 계속하고, 끝에서 실패로 알린다.
links=0
node "$BOOTSTRAP_ROOT/scripts/agent-skills.mjs" || links=1
# Homebrew 밖에서 설치한 앱은 CLI 연결이 없을 수 있다. 앱 안의 CLI를 ~/.local/bin(PATH에 있음)에 연결한다.
paseo_cli=/Applications/Paseo.app/Contents/Resources/bin/paseo
paseo_link="$HOME/.local/bin/paseo"
if ! has paseo && [[ -x "$paseo_cli" ]]; then
  if [[ -e "$paseo_link" && ! -L "$paseo_link" ]]; then
    warn "$(pretty "$paseo_link")가 링크가 아닌 파일이라 그대로 둡니다"
  else
    run mkdir -p "$(dirname "$paseo_link")"
    run ln -sfn "$paseo_cli" "$paseo_link"
    ok "Paseo CLI 연결 ($(pretty "$paseo_link"))"
  fi
fi
# 새 기기는 Paseo 대신 Orca를 쓴다 (agents/orca.md). Paseo가 없으면 사용자 스킬 연결만 하고 Paseo 설정은 건너뛴다.
if ! has paseo; then
  info 'Paseo 없음: Paseo 설정을 건너뜁니다 (에이전트 관리는 Orca, agents/orca.md)'
  # Paseo를 지운 기기에 남은 자동 시작 등록은 내린다 (launch-agents.mjs가 Paseo CLI가 없으면 내림).
  for name in paseo paseo-upgrade; do
    node "$BOOTSTRAP_ROOT/scripts/launch-agents.mjs" --only "$name" "$(device_flag)" $(no_restart_flag) || links=1
  done
  exit "$links"
fi
desktop_settings=0
if [[ "$(uname -s)" == Darwin ]]; then
  node "$BOOTSTRAP_ROOT/scripts/paseo-desktop-settings.mjs" || desktop_settings=1
fi

# 첫 설정: 앱의 첫 실행 화면 대신 공식 CLI로 설정을 만들고 데몬을 띄운다.
# 고정값: relay 끔(기기 연결은 Tailscale로, 아래 paseo-tailnet.mjs), 음성 기능 끔(아래 paseo-api-key.py가 OpenAI 음성으로 켠다). 이미 설정이 있으면 건드리지 않는다.
paseo_home="${PASEO_HOME:-$HOME/.paseo}"
if [[ -f "$paseo_home/config.json" ]]; then
  ok "Paseo 설정 ($(pretty "$paseo_home"))"
else
  # 데몬이 이 실행의 환경을 물려받지 않게 한다. 데몬이 띄운 에이전트가 bootstrap을 자동 갱신으로 착각하지 않도록.
  run env -u BOOTSTRAP_UNATTENDED -u BOOTSTRAP_LOCKED -u BOOTSTRAP_RESULTS \
    paseo onboard --home "$paseo_home" --no-relay --voice disable --timeout 600 </dev/null
fi

# 자동 시작 등록이 실패해도 프로필 설정은 계속한다. 실패(1)가 수동 작업 대기(2)보다 우선한다.
# 자동 갱신 중이거나 데몬이 멈췄다고 확인하지 못했으면 기존 등록의 재로딩을 보류한다.
daemon_restart="$(no_restart_flag)"
[[ -z "${PASEO_AGENT_ID:-}" ]] || daemon_restart=--no-restart
if [[ -z "$daemon_restart" && "$DRY_RUN" != 1 ]] && ! is_laptop; then
  if ! status="$(paseo daemon status --home "$paseo_home" --json 2>/dev/null)" ||
    [[ "$(plutil -extract localDaemon raw -o - - <<<"$status" 2>/dev/null)" != stopped ]]; then
    daemon_restart=--no-restart
  fi
fi
autostart=0
# 자동 갱신에서만 legacy Paseo 등록 교체를 허용한다. Paseo 에이전트 안이나 수동 실행에는 넘기지 않는다.
paseo_migrate=''
if unattended && [[ -z "${PASEO_AGENT_ID:-}" ]]; then paseo_migrate=--auto-migrate-paseo; fi
# shellcheck disable=SC2086
node "$BOOTSTRAP_ROOT/scripts/launch-agents.mjs" --only paseo "$(device_flag)" $daemon_restart $paseo_migrate || autostart=$?
if [[ "$autostart" == 2 ]]; then
  warn 'Paseo 데몬 자동 복구 등록 대기. 데몬이 멈춘 상태에서 터미널로 ./bootstrap.sh --only paseo'
fi
upgrade=0
# shellcheck disable=SC2046
node "$BOOTSTRAP_ROOT/scripts/launch-agents.mjs" --only paseo-upgrade "$(device_flag)" $(no_restart_flag) || upgrade=$?
profiles=0
node "$BOOTSTRAP_ROOT/scripts/paseo-profiles.mjs" || profiles=$?
plugins=0
node "$BOOTSTRAP_ROOT/scripts/paseo-plugins.mjs" || plugins=$?
skills=0
node "$BOOTSTRAP_ROOT/scripts/paseo-skills.mjs" || skills=$?
api_keys=0
# 예전 bootstrap이 만든 Paseo API provider·프로필을 지우고, Infisical이 준비됐으면 음성 키를 맞춘다(scripts/paseo-api-key.py).
if has python3; then
  run python3 "$BOOTSTRAP_ROOT/scripts/paseo-api-key.py" --infisical --if-ready --home "$paseo_home" </dev/null || api_keys=$?
fi
# Tailscale 연결: Tailscale·Infisical·Paseo 앱이 준비되지 않은 기기는 건너뛴다(안내만). 실패·남은 일은 수동 작업 대기로 알린다.
tailnet=0
if [[ "$DRY_RUN" == 1 ]]; then
  info '[dry-run] Paseo Tailscale 연결: 데몬 비밀번호·Tailscale 주소·relay 끄기, 배치표 기기 host 등록, ui 기기 Dock 숨김'
else
  while IFS= read -r line; do
    case "$line" in
      'Tailscale 연결 실패'* | 'Tailscale 연결 남음'*) warn "$line"; tailnet=2 ;;
      *) info "$line" ;;
    esac
  done < <(node "$BOOTSTRAP_ROOT/scripts/paseo-tailnet.mjs" 2>&1 || echo 'Tailscale 연결 실패: 스크립트 오류')
fi
st=0
for s in "$links" "$desktop_settings" "$autostart" "$upgrade" "$profiles" "$plugins" "$skills" "$api_keys" "$tailnet"; do
  [[ "$s" == 0 || "$s" == 2 ]] || exit 1
  [[ "$s" == 0 ]] || st=2
done
# 자동 갱신이 등록 작업만 다음 주기에 재확인할 수 있게, 대기 사유가 Paseo 자동 시작 등록 하나뿐일 때만 표시한다.
if [[ -n "${BOOTSTRAP_RESULTS:-}" && "$DRY_RUN" != 1 ]]; then
  marker="$BOOTSTRAP_RESULTS.paseo-launch"
  if [[ "$autostart" == 2 && "$links" == 0 && "$desktop_settings" == 0 && "$upgrade" == 0 &&
    "$profiles" == 0 && "$plugins" == 0 && "$skills" == 0 && "$api_keys" == 0 && "$tailnet" == 0 ]]; then
    : >"$marker"
  else
    rm -f "$marker"
  fi
fi
exit "$st"
