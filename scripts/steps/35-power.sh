#!/usr/bin/env bash
# 전원 설정. 노트북은 충전 중에만 잠들지 않게 하고(배터리 설정은 그대로), 늘 켜두는 기기(데스크톱·지정한 노트북)는 배터리에서도 잠들지 않되 화면은 가만히 있으면 끈다.
# 데스크톱은 정전 뒤 스스로 켜지게 하고, 늘 켜두는 기기는 모두 원격 접속을 확인한다. 자동 로그인은 비밀번호를 물으므로 뒤의 auth 단계에서 한다.
# 노트북인지는 배터리 유무와 always-on 지정으로 판단한다 (lib.sh, macos/system-settings.md#늘-켜두는-노트북).
set -euo pipefail
source "$BOOTSTRAP_ROOT/scripts/lib.sh"

if is_laptop; then
  if power_ok; then
    ok "$(power_label)"
  elif needs_person '전원 설정 변경 (관리자 비밀번호)'; then
    exit 2
  else
    info "충전 중에는 잠들지 않게 합니다 (sudo 비밀번호 필요). 배터리 설정은 그대로입니다"
    run sudo pmset -c sleep 0
    ok "$(power_label)"
  fi
  exit 0
fi

if power_ok; then
  ok "$(power_label)"
elif needs_person '전원 설정 변경 (관리자 비밀번호)'; then
  exit 2
else
  info "전원 설정을 바꿉니다 (sudo 비밀번호 필요)"
  settings=(sleep 0 displaysleep "$DISPLAY_SLEEP_MINUTES" womp 1)
  has_battery || settings+=(autorestart 1)  # 노트북 하드웨어는 지원하지 않는다
  run sudo pmset -a "${settings[@]}"
  ok "$(power_label)"
fi

# 원격 로그인/화면 공유는 최신 macOS에서 명령어로 켜기 까다로워 시스템 설정에서 직접 켠다.
for svc in com.openssh.sshd:원격\ 로그인 com.apple.screensharing:화면\ 공유; do
  label="${svc#*:}"
  if sharing_enabled "${svc%%:*}"; then
    ok "$label"
  else
    warn "$label 꺼짐 → 시스템 설정 > 일반 > 공유에서 켜기"
  fi
done
