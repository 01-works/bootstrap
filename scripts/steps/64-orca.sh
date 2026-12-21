#!/usr/bin/env bash
# 사용자 스킬 연결, 고정 커밋 외부 스킬(security-audit) 설치, Orca orchestration 스킬 설치와 Orca 설정 (agents/orca.md).
# Homebrew 밖에서 설치한 Orca 앱의 CLI를 연결하고, 늘 켜두는 기기(데스크톱)는 Remote Orca Server를 Tailscale 주소로 등록하며 사용 통계 전송을 끈다.
# 예전 paseo 단계가 만든 Paseo CLI 링크는 지운다. Paseo 앱·데몬·데이터는 건드리지 않는다.
set -euo pipefail
source "$BOOTSTRAP_ROOT/scripts/lib.sh"

if ! has node; then
  if [[ "$DRY_RUN" == 1 ]]; then
    info '[dry-run] Node 설치 후 사용자 스킬 연결, security-audit 스킬 설치, Orca 설정'
    exit 0
  fi
  die 'Node 없음. ./bootstrap.sh --only runtimes,orca 로 다시 실행하세요'
fi

# 스킬 연결이 실패해도(경로 충돌 등) Orca 설정은 계속하고, 끝에서 실패로 알린다.
links=0
node "$BOOTSTRAP_ROOT/scripts/agent-skills.mjs" || links=1
# 같은 커밋이 이미 있으면 네트워크 없이 끝난다 (agents/security-audit.md). 받지 못해도 나머지는 계속한다.
node "$BOOTSTRAP_ROOT/scripts/security-audit-skill.mjs" || links=1

# Homebrew 밖에서 설치한 앱은 CLI 연결이 없을 수 있다. 앱 안의 CLI를 ~/.local/bin(PATH에 있음)에 연결한다.
orca_cli=/Applications/Orca.app/Contents/Resources/bin/orca
orca_link="$HOME/.local/bin/orca"
if ! has orca && [[ -x "$orca_cli" ]]; then
  if [[ -e "$orca_link" && ! -L "$orca_link" ]]; then
    warn "$(pretty "$orca_link")가 링크가 아닌 파일이라 그대로 둡니다"
  else
    run mkdir -p "$(dirname "$orca_link")"
    run ln -sfn "$orca_cli" "$orca_link"
    ok "Orca CLI 연결 ($(pretty "$orca_link"))"
  fi
fi

# 예전 paseo 단계가 Paseo 앱 안의 CLI에 연결한 링크만 지운다. 다른 곳을 가리키는 링크와 일반 파일은 그대로 둔다.
paseo_link="$HOME/.local/bin/paseo"
if [[ -L "$paseo_link" && "$(readlink "$paseo_link")" == /Applications/Paseo.app/Contents/Resources/bin/paseo ]]; then
  run rm -f "$paseo_link"
  ok "예전 Paseo CLI 링크 정리 ($(pretty "$paseo_link"))"
fi

if ! has orca; then
  warn 'orca 없음 (Brewfile의 cask "stablyai/orca/orca" 확인)'
  [[ "$DRY_RUN" == 1 && "$links" == 0 ]] && exit 0
  exit 1
fi

# Orca 기본 orchestration 스킬을 설치한다. 같은 이름의 다른 스킬은 --force 없이 보존된다.
skills=0
run orca skills install --skill orchestration || skills=1

serve=0
# shellcheck disable=SC2046
node "$BOOTSTRAP_ROOT/scripts/orca-serve.mjs" "$(device_flag)" $(no_restart_flag) || serve=$?

plugins=0
node "$BOOTSTRAP_ROOT/scripts/orca-plugins.mjs" || plugins=$?

st=0
for s in "$links" "$skills" "$serve" "$plugins"; do
  [[ "$s" == 0 || "$s" == 2 ]] || exit 1
  [[ "$s" == 0 ]] || st=2
done
exit "$st"
