#!/usr/bin/env bash
# 예전 Paseo 기기 일회성 사전점검 (읽기 전용): bash scripts/paseo-retire-check.sh
# Paseo 제거 뒤 bootstrap은 예전 Paseo 설정·링크를 자동으로 지우지 않는다. 기기마다 한 번 실행해 남은 것과 직접 할 일을 보여 준다.
# 아무것도 바꾸지 않는다. 모든 기기를 확인한 뒤 이 파일을 저장소에서 지운다.
# 결과: 0 할 일 없음, 1 확인할 항목 있음.
set -uo pipefail

found=0
item() { found=1; printf '  - %s\n' "$1"; [[ -z "${2:-}" ]] || printf '      %s\n' "$2"; }
domain="gui/$(id -u)"
agents="$HOME/Library/LaunchAgents"

echo '예전 Paseo 사전점검 (읽기 전용)'

# 1. 예전 bootstrap이 만든 자동 시작. 저장소에서 실행 파일이 없어져 실행돼도 실패로 끝나지만, 남겨 둘 이유가 없다.
#    plist 내용이 bootstrap 생성본(paseo-daemon-ensure.sh·paseo-upgrade·Paseo 앱 CLI)일 때만 지우라고 안내한다.
for label in local.bootstrap.paseo local.bootstrap.paseo-upgrade; do
  plist="$agents/$label.plist"
  printed="$(launchctl print "$domain/$label" 2>/dev/null)" && loaded=1 || loaded=0
  [[ "$loaded" == 1 || -e "$plist" || -L "$plist" ]] || continue
  if [[ -L "$plist" || ( -e "$plist" && ! -f "$plist" ) ]]; then
    item "$label: plist 자리에 링크·일반 파일이 아닌 것이 있음 ($plist)" '직접 확인한다. 지우지 말고 대상부터 본다'
    continue
  fi
  if [[ -f "$plist" ]] && ! grep -qE 'paseo-daemon-ensure\.sh|<string>paseo-upgrade</string>|/Applications/Paseo\.app/Contents/Resources/bin/paseo' "$plist"; then
    item "$label: plist가 bootstrap 생성본과 다름 ($plist)" '사용자가 만든 것일 수 있다. 내용을 확인한 뒤 직접 정한다'
    continue
  fi
  if [[ "$loaded" == 1 ]]; then
    loaded_path="$(printf '%s\n' "$printed" | sed -n 's/^[[:space:]]*path = //p' | head -1)"
    if [[ "$loaded_path" != "$plist" ]]; then
      item "$label: 다른 경로에서 로드된 등록 (${loaded_path:-경로 없음})" '이 기기의 bootstrap 등록이 아니다. 내리지 말고 확인한다'
      continue
    fi
    if printf '%s\n' "$printed" | grep -qE '^[[:space:]]*pid = [0-9]+'; then
      item "$label: 실행 중" '끝난 뒤 다시 점검한다'
      continue
    fi
    item "$label: 등록이 남아 있음" "launchctl bootout $domain/$label && rm '$plist'"
  else
    item "$label: plist만 남아 있음" "rm '$plist'"
  fi
done

# 2. 예전 paseo 단계가 만든 Paseo 앱 CLI 링크.
link="$HOME/.local/bin/paseo"
if [[ -L "$link" && "$(readlink "$link")" == /Applications/Paseo.app/Contents/Resources/bin/paseo ]]; then
  item "Paseo CLI 링크: $link" "rm '$link'"
fi

# 3. 저장소에서 없앤 yw-paseo-cleanup 스킬의 설치 링크. 같은 이름의 개인 스킬(링크가 아니거나 다른 곳을 가리킴)은 그대로 둔다.
for dir in "$HOME/.agents/skills" "$HOME/.claude/skills" ${CLAUDE_CONFIG_DIR:+"$CLAUDE_CONFIG_DIR/skills"}; do
  link="$dir/yw-paseo-cleanup"
  if [[ -L "$link" && "$(readlink "$link")" == */agents/skills/yw-paseo-cleanup ]]; then
    item "없앤 스킬 링크: $link" "rm '$link'"
  fi
done

# 4. 01 Sites 기기 ID. host-id가 없으면 자동 갱신이 server-id를 배치표에서 확인한 뒤에만 host-id로 옮긴다 (README "01 Sites").
host="$HOME/.config/bootstrap/host-id" server="$HOME/.paseo/server-id"
if [[ -s "$host" && -s "$server" && "$(tr -d '[:space:]' <"$host")" != "$(tr -d '[:space:]' <"$server")" ]]; then
  item 'Sites 기기 ID: host-id와 ~/.paseo/server-id가 다름' '배치표에 있는 ID로 host-id를 맞춘다. 맞출 때까지 Sites 연결·해제가 보류된다'
elif [[ ! -s "$host" && -s "$server" ]]; then
  item 'Sites 기기 ID: host-id 없음, ~/.paseo/server-id 있음' '배치표에 있으면 다음 자동 갱신이 host-id로 옮긴다. 없으면 연결을 건너뛴다(기존 키 유지)'
fi

# 5. bootstrap이 건드리지 않는 Paseo 앱·데이터. 쓰지 않으면 직접 정리한다(대화·설정이 들어 있다).
for path in /Applications/Paseo.app "$HOME/.paseo" "${XDG_STATE_HOME:-$HOME/.local/state}/bootstrap/paseo-upgrade" "${XDG_STATE_HOME:-$HOME/.local/state}/bootstrap/paseo-migration"; do
  [[ -e "$path" ]] && item "남은 Paseo 앱·데이터: $path" '필요 없으면 백업 여부를 정한 뒤 직접 지운다'
done
for marker in "$HOME"/.agents/skills/*/.paseo-managed-files.json "$HOME"/.claude/skills/*/.paseo-managed-files.json; do
  [[ -f "$marker" ]] && item "Paseo가 설치한 스킬: ${marker%/*}" '필요 없으면 직접 지운다'
done

if [[ "$found" == 0 ]]; then
  echo '  할 일 없음'
fi
exit "$found"
