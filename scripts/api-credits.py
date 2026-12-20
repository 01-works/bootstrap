#!/usr/bin/env python3
"""Infisical /ai-admin의 Admin Key로 API 사용액을 조회해 workspace(설정 › AI › 사용량)에 올린다.

  api-credits.py check   조회만 하고 결과 JSON을 출력한다
  api-credits.py push    모든 계정을 조회했을 때만 scripts/ws.mjs credits-sync로 올린다

Infisical에는 쓰지 않는다. 키 등록·수정은 Infisical 화면에서 한다. 키 값은 요청 헤더로만 쓰고 출력·오류·전송에 넣지 않는다.
workspace는 받은 현황으로 전체를 바꾸므로, 실패하거나 빠진 계정이 하나라도 있으면 올리지 않고 기존 현황을 둔다.
push하려면 모든 계정의 기준액과 시작일이 CREDIT_META에 있어야 한다. 없으면 check만 기본값으로 계산해
"checkOnly": true를 붙여 보여 준다(ws credits-sync는 이 출력을 거절한다).
계정을 없앨 때는 키와 CREDIT_META의 그 계정 항목을 함께 지운다.
종료 코드: 0 성공, 1 실패(push는 올리지 않았거나 저장 여부를 모름), 2 check에서 조회하지 못한 계정이 있음.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from datetime import datetime, timezone
from decimal import Decimal
import fcntl
from fractions import Fraction
import http.client
import json
import math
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
# 오프라인이면 CLI가 마지막 백업을 내고 stderr에만 알린다(scripts/infisical.mjs와 같은 판정).
OFFLINE_BACKUP = re.compile(r"serving secrets from last successful fetch|Unable to fetch the latest secret", re.I)

# 계정별 기준액·집계 시작일: {"GPT_ADMIN_KEY_<계정>": {"budget": "200", "since": "2026-01-01"}}.
# 기본값은 check에서만 쓴다. push에 쓰면 항목이 지워졌을 때 틀린 잔액이 맞는 값을 덮어쓴다.
META_SECRET = "CREDIT_META"
DEFAULT_BUDGET = "200"
DEFAULT_SINCE = "2026-01-01"
BUDGET = re.compile(r"[0-9]+(?:\.[0-9]{1,2})?")
DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")

# 라벨 규칙은 ws.mjs credits-sync와 같다. 이 접두사로 시작하는데 규칙에 어긋나면 버리지 않고 멈춘다.
ADMIN_PREFIXES = ("GPT_ADMIN_KEY_", "ANTHROPIC_ADMIN_KEY_")
ADMIN_SECRET = re.compile(r"(GPT|ANTHROPIC)_ADMIN_KEY_([A-Z0-9_]{1,60})")
PROVIDERS = {
    "GPT": ("OpenAI", re.compile(r"sk-admin-[A-Za-z0-9_-]{10,}")),
    "ANTHROPIC": ("Anthropic", re.compile(r"sk-ant-admin[A-Za-z0-9_-]{10,}")),
}
NUMBER = re.compile(r"-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")
# 비용 한 줄은 10^±100 자리 안에서만 받는다. 1e-999999999 같은 지수를 펼치느라 메모리를 쓰지 않으면서 정확히 더하기 위한 범위다.
MAX_DIGITS = 100
# 금액은 배정밀도 실수로 전송된다. 전송할 값이 계정마다 10억 달러 이하이고 계정이 100개(서버 ai-credits.ts의 MAX_ACCOUNTS)
# 이하면 전체 합계도 1센트 차이가 항상 구분된다(약 8.8조 달러까지 간격 0.001 미만). ws.mjs credits-sync도 같은 한도를 쓴다.
MAX_USD = 10**9
MAX_ACCOUNTS = 100
MAX_PAGES = 60
PUSH_TIMEOUT = 60  # ws.mjs의 토큰(15초)과 HTTP(30초) 제한보다 길게
CHILD_ENV = ("HOME", "PATH", "USER", "LOGNAME", "TMPDIR")


class SyncError(Exception):
    """전체를 멈추는 실패. 메시지는 그대로 출력하므로 비밀값을 넣지 않는다."""


class AccountError(Exception):
    """한 계정의 조회 실패. 메시지는 그대로 출력하므로 비밀값을 넣지 않는다."""


def child_env():
    """자식 프로세스에 넘길 환경. 셸에 있는 다른 토큰은 넘기지 않는다."""
    return {name: os.environ[name] for name in CHILD_ENV if name in os.environ}


def infisical_secrets():
    """/ai-admin 시크릿을 {이름: 값}으로 읽는다. 온전한 최신 목록이 아니면 멈춘다."""
    cli = shutil.which("infisical")
    if not cli:
        raise SyncError("Infisical CLI가 없습니다.")
    env = child_env()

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
    """조회할 계정 목록. 기준값이 잘못됐으면 멈추고, 없으면 기본값을 넣고 defaulted로 표시한다."""
    try:
        meta = json.loads(secrets.get(META_SECRET, "{}"))  # 시크릿이 없는 것과 달리 빈 값은 오류다.
    except ValueError:
        meta = None
    if not isinstance(meta, dict):
        raise SyncError(f"{META_SECRET}가 비었거나 JSON 객체가 아닙니다.")
    # 틀린 이름을 버리면 그 계정만 빠진 현황이 전체를 덮는다. 이름에 키를 붙여 넣었을 수 있어 이름은 되풀이하지 않는다.
    if any(name.startswith(ADMIN_PREFIXES) and not ADMIN_SECRET.fullmatch(name) for name in secrets):
        raise SyncError(f"Infisical {INFISICAL_PATH}에 이름 형식이 틀린 Admin Key가 있어 조회하지 않았습니다(기존 현황 유지). "
                        "이름은 GPT_ADMIN_KEY_ 또는 ANTHROPIC_ADMIN_KEY_ 뒤에 대문자·숫자·밑줄 1~60자여야 합니다.")
    accounts = []
    for name in sorted(secrets):
        match = ADMIN_SECRET.fullmatch(name)
        if not match:
            continue
        entry = meta.get(name, {})
        budget = str(entry.get("budget", DEFAULT_BUDGET)) if isinstance(entry, dict) else ""
        since = str(entry.get("since", DEFAULT_SINCE)) if isinstance(entry, dict) else ""
        try:
            valid = BUDGET.fullmatch(budget) and Decimal(budget) <= MAX_USD and DAY.fullmatch(since) and datetime.strptime(since, "%Y-%m-%d")
        except ValueError:
            valid = False
        if not valid:
            raise SyncError(f"{META_SECRET}의 {name} 기준액(budget)이나 시작일(since)이 올바르지 않습니다.")
        accounts.append({"name": name, "tag": match[1], "label": match[2], "key": secrets[name].strip(),
                         "budget": Fraction(budget), "since": since, "defaulted": not {"budget", "since"} <= set(entry)})
    if not accounts:
        raise SyncError(f"Infisical {INFISICAL_PATH}에 Admin Key가 없습니다.")
    if len(accounts) > MAX_ACCOUNTS:
        raise SyncError(f"계정이 {MAX_ACCOUNTS}개를 넘습니다.")
    missing = set(meta) - {account["name"] for account in accounts}
    if missing:
        names = ", ".join(sorted(name if ADMIN_SECRET.fullmatch(name) else "(이름 형식이 틀린 항목)" for name in missing))
        raise SyncError(f"{META_SECRET}에 있는 계정의 키가 목록에 없습니다: {names}. 없앤 계정이면 {META_SECRET}에서도 지우세요.")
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
                if response.status != 200:  # 202·206 등은 본문이 온전해 보여도 다 계산된 값이 아닐 수 있다.
                    raise AccountError(f"조회 미완료 (HTTP {response.status})")
                return json.loads(response.read(), parse_float=Decimal, parse_int=Decimal)  # 숫자 원문 그대로
        except urllib.error.HTTPError as error:
            raise AccountError(f"조회 거절 (HTTP {error.code})") from None
        except (OSError, http.client.HTTPException):  # 연결 실패·시간 초과는 한 번만 다시
            if last:
                raise AccountError("네트워크 오류 또는 시간 초과") from None
            time.sleep(2)
        except (ValueError, ArithmeticError):
            raise AccountError("응답 형식 오류") from None


def list_of(value):
    if not isinstance(value, list):
        raise ValueError
    return value


def amount_of(tag, item):
    """비용 한 줄의 USD 금액. OpenAI는 amount에 {"value": 달러, "currency"}, Anthropic은 amount에 센트 문자열과 그 옆에 currency를 준다."""
    if tag == "GPT":  # 공식 스키마에서 amount와 value가 빠질 수 있다.
        money = {} if item.get("amount") is None else item["amount"]
        value, currency, unit = money.get("value"), money.get("currency"), 1
    else:
        value, currency, unit = item["amount"], item.get("currency"), 100
    if currency is not None and str(currency).lower() != "usd":
        raise AccountError("USD가 아닌 금액")
    if tag == "GPT" and value is None:
        return Fraction(0)
    # Decimal은 1_2, 공백, 다른 문자 체계의 숫자, NaN도 받으므로 표기를 먼저 본다.
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal, str)) or not NUMBER.fullmatch(str(value)):
        raise ValueError
    number = Decimal(str(value))
    if not number:  # 0E-6176처럼 지수만 큰 0
        return Fraction(0)
    if number.adjusted() > MAX_DIGITS or number.as_tuple().exponent < -MAX_DIGITS:
        raise AccountError("금액의 자릿수가 지원 범위를 벗어남")
    return Fraction(number) / unit


def next_page_of(data):
    """다음 페이지 토큰, 마지막이면 None. has_more와 next_page가 서로 맞지 않으면 덜 읽었을 수 있으므로 실패한다."""
    more, page = data["has_more"], data.get("next_page")
    if more is True and isinstance(page, str) and page:
        return page
    if more is False and page is None:
        return None
    raise ValueError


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
    total, seen = Fraction(0), set()  # 분수로 더해 줄과 페이지의 순서에 따라 반올림이 달라지지 않는다.
    for _ in range(MAX_PAGES):
        data = http_get_json(f"{base}?{urllib.parse.urlencode(params)}", headers)
        try:
            for bucket in list_of(data["data"]):
                for item in list_of(bucket["results"]):
                    total += amount_of(tag, item)
            page = next_page_of(data)
            if page is None:  # 조정 줄은 음수일 수 있어 중간 합계가 아니라 마지막 합계로 판단한다.
                if total < 0:
                    raise AccountError("사용액 합계가 음수")
                if float(total) > MAX_USD:
                    raise AccountError("금액이 한도를 넘음")
                return total
            if page in seen:  # 같은 페이지를 다시 더하지 않는다.
                raise ValueError
            seen.add(page)
            params["page"] = page
        except (KeyError, TypeError, AttributeError, ValueError, ArithmeticError):
            raise AccountError("응답 형식 오류") from None
    raise AccountError("사용 내역이 너무 길어 끝까지 읽지 못함")


def cents_of(usd):
    """workspace가 저장하는 센트. ai-credits.ts의 Math.round(n * 100)과 같은 값이다(곱은 같은 실수 연산, 0.5는 올림)."""
    scaled = usd * 100
    whole = math.floor(scaled)
    return whole + (scaled - whole >= 0.5)


def status_of(remaining, budget):
    """workspace가 저장할 센트로 판정한다. 서버는 상태를 다시 계산하지 않고, ws.mjs credits-sync가 같은 규칙으로 검사한다.

    센트끼리 정수로 비교해 0.7 / 10 같은 나눗셈 오차가 없다.
    """
    left = cents_of(remaining)
    if left == 0:
        return "소진 추정"
    return "잔액 적음" if left <= 2000 and left * 10 <= cents_of(budget) else "OK"


def query(account):
    provider, pattern = PROVIDERS[account["tag"]]
    row = {"secretName": account["name"], "provider": provider, "label": account["label"],
           "since": account["since"], "budgetUsd": float(account["budget"])}
    try:
        if not pattern.fullmatch(account["key"]):
            raise AccountError("Admin Key 형식이 아님")
        used = cost_of(account["tag"], account["key"], account["since"])
    except AccountError as error:
        return {**row, "usedUsd": None, "remainingUsd": None, "status": "조회 실패", "error": str(error)}
    # 합계는 정확한 값으로 두고, 보내는 세 값과 상태가 서로 맞게 한다. 반올림으로 사용액이 기준액에 닿으면 잔액은 0이다.
    # 보내는 사용액이 기준액보다 작으면 정확한 잔액도 0보다 크다(반올림은 순서를 뒤집지 않는다).
    used_usd = float(used)
    remaining = float(account["budget"] - used) if used_usd < row["budgetUsd"] else 0.0
    return {**row, "usedUsd": used_usd, "remainingUsd": remaining,
            "status": status_of(remaining, row["budgetUsd"]), "error": None}


@contextmanager
def push_lock():
    """조회부터 전송까지 이 기기에서 하나만 돌게 한다. 먼저 조회한 실행이 나중 실행의 새 값을 덮어쓰지 않게 한다.

    flock이라 실패·강제 종료에도 프로세스가 끝나면 풀린다. 파일은 지우지 않는다(지우면 서로 다른 파일을 잠글 수 있다).
    셸과 launchd의 XDG_STATE_HOME이 달라도 같은 파일을 잠그도록 홈 아래로 고정한다.
    """
    state = Path.home() / ".local/state/bootstrap"
    state.mkdir(parents=True, exist_ok=True)
    with open(state / "api-credits.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SyncError("다른 동기화가 실행 중이라 조회하지 않았습니다.") from None
        yield lock


def push(snapshot, lock):
    node = shutil.which("node")
    if not node:
        raise SyncError("workspace 전송에 node가 필요합니다.")
    try:
        # 잠금을 자식도 쥐게 해서, 이 프로세스만 죽고 전송이 남아도 다음 실행이 앞지르지 않는다.
        code = subprocess.run([node, str(Path(__file__).with_name("ws.mjs")), "credits-sync"],
                              input=json.dumps(snapshot, ensure_ascii=False, allow_nan=False), stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, text=True, env=child_env(), timeout=PUSH_TIMEOUT,
                              pass_fds=[lock.fileno()]).returncode
    except subprocess.TimeoutExpired:
        raise SyncError("workspace 전송 시간이 초과됐습니다. 저장됐을 수 있습니다.") from None
    # ws의 오류에는 서버가 보낸 문구가 섞이므로 옮기지 않고 종료 코드만 쓴다.
    if code == 2:
        raise SyncError("workspace 로그인이 필요합니다. 사람이 `ws login <workspace 주소>`를 실행해야 합니다.")
    if code:
        raise SyncError(f"workspace 전송에 실패했습니다(ws 종료 코드 {code}). 저장됐을 수 있습니다.")


def sync(command):
    with push_lock() if command == "push" else nullcontext() as lock:
        accounts = accounts_of(infisical_secrets())
        defaulted = ", ".join(account["name"] for account in accounts if account["defaulted"])
        if defaulted and command == "push":
            raise SyncError(f"{META_SECRET}에 기준액(budget)이나 시작일(since)이 없는 계정이 있어 올리지 않았습니다(기존 현황 유지): {defaulted}")
        checked_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")  # 값은 적어도 이때보다 새것이다.
        with ThreadPoolExecutor(max_workers=8) as pool:
            rows = list(pool.map(query, accounts))
        failed = [f"{row['secretName']} {row['error']}" for row in rows if row["error"] is not None]
        snapshot = {"checkedAt": checked_at, "accounts": rows}  # 합계는 서버가 accounts에서 계산한다.
        if command == "check":
            if defaulted:
                snapshot["checkOnly"] = True
            print(json.dumps(snapshot, ensure_ascii=False, indent=2, allow_nan=False))
            if defaulted:
                print(f"참고: {META_SECRET}에 없는 값은 기본값(${DEFAULT_BUDGET}, {DEFAULT_SINCE})으로 계산했습니다. "
                      f"이대로는 push하지 않습니다: {defaulted}", file=sys.stderr)
        elif failed:
            raise SyncError(f"계정 {len(rows)}개 중 {len(failed)}개를 조회하지 못해 올리지 않았습니다(기존 현황 유지): {', '.join(failed)}")
        else:
            push(snapshot, lock)
            print(f"{checked_at} 계정 {len(rows)}개를 올렸습니다.")
        return 2 if failed else 0


def main(argv):
    if argv not in (["check"], ["push"]):
        # 받은 인자는 되풀이하지 않는다(키를 잘못 붙여 넣었을 수 있다).
        print("사용법: api-credits.py check|push", file=sys.stderr)
        return 1
    try:
        return sync(argv[0])
    except SyncError as error:
        print(f"오류: {error}", file=sys.stderr)
    except Exception as error:  # 예외 문구에 비밀값이 섞일 수 있어 종류만 남긴다.
        print(f"오류: 예상하지 못한 실패({type(error).__name__})", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
