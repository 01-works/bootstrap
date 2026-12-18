#!/usr/bin/env python3
"""Infisical /ai-admin의 Admin Key로 API 사용액을 조회해 workspace(설정 › AI › 사용량)에 올린다.

  api-credits.py check   조회만 하고 올릴 JSON을 출력한다
  api-credits.py push    조회해서 scripts/ws.mjs credits-sync로 올린다

Infisical에는 쓰지 않는다. 키 등록·수정은 Infisical 화면에서 한다. 키 값은 요청 헤더로만 쓰고 출력·오류·전송에 넣지 않는다.
종료 코드: 0 모두 조회, 2 일부 계정 조회 실패(그 계정은 오류로 표시), 1 실패(push는 올리지 못했거나 저장 여부를 모름).
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


INFISICAL_DOMAIN = "https://app.infisical.com/api"
INFISICAL_PROJECT_ID = "7cc30bec-94ce-45b0-b1c7-e1613de839fd"
INFISICAL_PATH = "/ai-admin"
# 오프라인이면 CLI가 마지막 백업을 내고 stderr에만 알린다(scripts/paseo-host-work.mjs와 같은 판정).
OFFLINE_BACKUP = re.compile(r"serving secrets from last successful fetch|Unable to fetch the latest secret", re.I)

# 계정별 기준액·집계 시작일: {"GPT_ADMIN_KEY_<계정>": {"budget": "200", "since": "2026-01-01"}}. 없으면 기본값.
META_SECRET = "CREDIT_META"
DEFAULT_BUDGET = "200"
DEFAULT_SINCE = "2026-01-01"
BUDGET = re.compile(r"[0-9]{1,9}(?:\.[0-9]{1,2})?")
DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")

ADMIN_SECRET = re.compile(r"(GPT|ANTHROPIC)_ADMIN_KEY_([A-Z0-9_]+)")
PROVIDERS = {
    "GPT": ("OpenAI", re.compile(r"sk-admin-[A-Za-z0-9_-]{10,}")),
    "ANTHROPIC": ("Anthropic", re.compile(r"sk-ant-admin[A-Za-z0-9_-]{10,}")),
}
MAX_PAGES = 60
PUSH_TIMEOUT = 60  # ws.mjs의 토큰(15초)과 HTTP(30초) 제한보다 길게


class SyncError(Exception):
    """전체를 멈추는 실패. 메시지는 그대로 출력하므로 비밀값을 넣지 않는다."""


class AccountError(Exception):
    """한 계정의 조회 실패. 메시지는 workspace에도 올라가므로 비밀값을 넣지 않는다."""


def infisical_secrets():
    """/ai-admin 시크릿을 {이름: 값}으로 읽는다. 온전한 최신 목록이 아니면 멈춘다."""
    cli = shutil.which("infisical")
    if not cli:
        raise SyncError("Infisical CLI가 없습니다.")
    env = {k: v for k, v in os.environ.items() if k != "INFISICAL_TOKEN"}

    def run(*args, timeout=10):
        return subprocess.run([cli, *args, "--silent"], cwd="/", env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=timeout)

    try:
        current = run("profile", "current", "--plain")
        profile = current.stdout.strip()
        if current.returncode or not profile or "\n" in profile:
            raise SyncError("Infisical에 로그인되어 있지 않습니다. `infisical login`이 필요합니다.")
        login = ["--profile", profile, "--domain", INFISICAL_DOMAIN]
        for command in (["login", "status"], ["secrets-manager", "projects", "get", INFISICAL_PROJECT_ID]):
            if run(*command, *login).returncode:
                raise SyncError("Infisical 로그인이 만료됐거나 프로젝트 접근 권한이 없습니다.")
        got = run("secrets", *login, "--projectId", INFISICAL_PROJECT_ID, "--env", "prod", "--path", INFISICAL_PATH,
                  "--output", "json", "--expand=false", timeout=20)
    except subprocess.TimeoutExpired:
        raise SyncError("Infisical 응답 시간이 초과됐습니다.") from None
    if got.returncode:
        raise SyncError(f"Infisical {INFISICAL_PATH} 목록을 읽지 못했습니다.")
    if OFFLINE_BACKUP.search(got.stderr):
        raise SyncError(f"Infisical {INFISICAL_PATH}의 최신 목록 대신 오프라인 백업을 받아 쓰지 않습니다.")
    try:
        secrets = {s["secretKey"]: s["secretValue"] for s in json.loads(got.stdout)}
    except (ValueError, TypeError, KeyError):
        secrets = None
    if secrets is None or not all(isinstance(text, str) for pair in secrets.items() for text in pair):
        raise SyncError(f"Infisical {INFISICAL_PATH} 목록의 형식을 읽지 못했습니다.")
    return secrets


def accounts_of(secrets):
    """조회할 계정 목록. 기준값이 잘못됐으면 기본값으로 바꿔 올리지 않고 멈춘다."""
    try:
        meta = json.loads(secrets.get(META_SECRET) or "{}")
    except ValueError:
        meta = None
    if not isinstance(meta, dict):
        raise SyncError(f"{META_SECRET}가 JSON 객체가 아닙니다.")
    accounts = []
    for name in sorted(secrets):
        match = ADMIN_SECRET.fullmatch(name)
        if not match:
            continue
        entry = meta.get(name, {})
        budget = str(entry.get("budget", DEFAULT_BUDGET)) if isinstance(entry, dict) else ""
        since = str(entry.get("since", DEFAULT_SINCE)) if isinstance(entry, dict) else ""
        try:
            valid = BUDGET.fullmatch(budget) and DAY.fullmatch(since) and datetime.strptime(since, "%Y-%m-%d")
        except ValueError:
            valid = False
        if not valid:
            raise SyncError(f"{META_SECRET}의 {name} 기준액(budget)이나 시작일(since)이 올바르지 않습니다.")
        accounts.append({"name": name, "tag": match[1], "label": match[2], "key": secrets[name].strip(),
                         "budget": Decimal(budget), "since": since})
    if not accounts:
        raise SyncError(f"Infisical {INFISICAL_PATH}에 Admin Key가 없습니다.")
    return accounts


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib은 리디렉션된 다른 호스트에도 인증 헤더를 보내므로 따라가지 않는다."""

    def redirect_request(self, *args):
        return None


def http_get_json(url, headers):
    opener = urllib.request.build_opener(NoRedirect)
    for last in (False, True):
        try:
            with opener.open(urllib.request.Request(url, headers=headers), timeout=30) as response:
                return json.loads(response.read())
        except urllib.error.HTTPError as error:
            raise AccountError(f"조회 거절 (HTTP {error.code})") from None
        except (OSError, http.client.HTTPException):  # 연결 실패·시간 초과는 한 번만 다시
            if last:
                raise AccountError("네트워크 오류 또는 시간 초과") from None
            time.sleep(2)
        except ValueError:
            raise AccountError("응답 형식 오류") from None


def cost_of(tag, key, since):
    """since 이후 총 사용액(USD). 끝까지 읽지 못하면 일부 합계를 쓰지 않고 실패한다."""
    start = datetime.strptime(since, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    if tag == "GPT":
        base = "https://api.openai.com/v1/organization/costs"
        params = {"start_time": str(int(start.timestamp())), "bucket_width": "1d", "limit": "180"}
        headers = {"Authorization": f"Bearer {key}"}
    else:
        base = "https://api.anthropic.com/v1/organizations/cost_report"
        params = {"starting_at": start.strftime("%Y-%m-%dT%H:%M:%SZ"), "bucket_width": "1d", "limit": "31"}
        headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
    total = Decimal(0)
    for _ in range(MAX_PAGES):
        data = http_get_json(f"{base}?{urllib.parse.urlencode(params)}", headers)
        try:
            for bucket in data["data"]:
                for item in bucket["results"]:
                    if tag == "GPT":  # {"value": 달러}. 공식 스키마에서 둘 다 빠질 수 있다.
                        total += Decimal(str((item.get("amount") or {}).get("value") or 0))
                    else:  # 센트 문자열
                        total += Decimal(item["amount"]) / 100
            if not total.is_finite() or total < 0:
                raise ValueError
            if not data.get("has_more"):
                return total
            if not data["next_page"]:
                raise ValueError
            params["page"] = data["next_page"]
        except (KeyError, TypeError, AttributeError, ValueError, ArithmeticError):
            raise AccountError("응답 형식 오류") from None
    raise AccountError("사용 내역이 너무 길어 끝까지 읽지 못함")


def status_of(remaining, budget):
    if remaining <= 0:
        return "소진 추정"
    return "잔액 적음" if remaining <= min(Decimal(20), budget / 10) else "OK"


def query(account):
    provider, pattern = PROVIDERS[account["tag"]]
    row = {"secretName": account["name"], "provider": provider, "label": account["label"],
           "since": account["since"], "budgetUsd": float(account["budget"])}
    try:
        if not pattern.fullmatch(account["key"]):
            raise AccountError("Admin Key 형식이 아님")
        used = cost_of(account["tag"], account["key"], account["since"])
    except AccountError as error:
        # 서버 약속: error가 있으면 잔액을 0으로 보고 쓸 수 있는 계정에서 뺀다.
        return {**row, "usedUsd": None, "remainingUsd": 0.0, "status": f"{error} (0$ 처리)", "error": str(error)}
    remaining = max(Decimal(0), account["budget"] - used)
    return {**row, "usedUsd": float(used), "remainingUsd": float(remaining),
            "status": status_of(remaining, account["budget"]), "error": None}


def push(snapshot):
    node = shutil.which("node")
    if not node:
        raise SyncError("workspace 전송에 node가 필요합니다.")
    try:
        sent = subprocess.run([node, str(Path(__file__).with_name("ws.mjs")), "credits-sync"],
                              input=json.dumps(snapshot, ensure_ascii=False), stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True, timeout=PUSH_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise SyncError("workspace 전송 시간이 초과됐습니다. 저장됐을 수 있습니다.") from None
    if sent.returncode:
        raise SyncError(f"workspace에 올리지 못했습니다. {sent.stderr.strip()}")


def main(argv):
    if argv not in (["check"], ["push"]):
        # 받은 인자는 되풀이하지 않는다(키를 잘못 붙여 넣었을 수 있다).
        print("사용법: api-credits.py check|push", file=sys.stderr)
        return 1
    try:
        accounts = accounts_of(infisical_secrets())
        with ThreadPoolExecutor(max_workers=8) as pool:
            rows = list(pool.map(query, accounts))
        failed = sum(row["error"] is not None for row in rows)
        snapshot = {"checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "accounts": rows}
        if argv == ["check"]:
            print(json.dumps(snapshot, ensure_ascii=False, indent=2))
        elif failed == len(rows):
            # 네트워크 장애 등으로 모두 실패했으면 마지막 정상 현황을 0$로 덮어쓰지 않는다.
            reasons = ", ".join(sorted({row["error"] for row in rows}))
            raise SyncError(f"모든 계정 조회에 실패해 올리지 않았습니다: {reasons}")
        else:
            push(snapshot)
            print(f"{snapshot['checkedAt']} 계정 {len(rows)}개를 올렸습니다(조회 실패 {failed}개).")
        return 2 if failed else 0
    except SyncError as error:
        print(f"오류: {error}", file=sys.stderr)
    except Exception as error:  # 예외 문구에 비밀값이 섞일 수 있어 종류만 남긴다.
        print(f"오류: 예상하지 못한 실패({type(error).__name__})", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
