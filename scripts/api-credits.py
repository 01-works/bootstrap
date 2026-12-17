#!/usr/bin/env python3
"""Infisical /ai-admin에 OpenAI·Anthropic Admin Key를 붙여넣기로 등록하고 사용액·추정 잔액을 조회한다."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import getpass
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request


INFISICAL_DOMAIN = "https://app.infisical.com/api"
INFISICAL_PROJECT_ID = "7cc30bec-94ce-45b0-b1c7-e1613de839fd"
INFISICAL_ENV = "prod"
INFISICAL_PATH = "/ai-admin"
INFISICAL_SOURCE_PATH = "/ai"

DEFAULT_BUDGET = Decimal("200")
DEFAULT_SINCE = "2026-01-01"
META_SECRET = "CREDIT_META"
MAX_PAGES = 60

OPENAI_ADMIN_URL = "https://platform.openai.com/settings/organization/admin-keys"
ANTHROPIC_ADMIN_URL = "https://console.anthropic.com/settings/admin-keys"
OPENAI_API_URL = "https://platform.openai.com/api-keys"
ANTHROPIC_API_URL = "https://console.anthropic.com/settings/keys"
ZEROSUB_STATE_PATH = Path("~/.paseo/zerosub/state.json")

OPENAI_ADMIN_KEY = re.compile(r"^sk-admin-[A-Za-z0-9_-]{10,}$")
ANTHROPIC_ADMIN_KEY = re.compile(r"^sk-ant-admin[A-Za-z0-9_-]{10,}$")
ANTHROPIC_API_KEY = re.compile(r"^sk-ant-api[A-Za-z0-9_-]{10,}$")
OPENAI_API_KEY = re.compile(r"^sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{10,}$")
REGULAR_API_KEY = re.compile(r"^sk-[A-Za-z0-9_-]{10,}$")
ADMIN_SECRET_NAME = re.compile(r"^(GPT|ANTHROPIC)_ADMIN_KEY_([A-Z0-9_]+)$")
API_SECRET_NAME = re.compile(r"^(GPT|ANTHROPIC)_API_KEY_([A-Z0-9_]+)$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
BUDGET_RE = re.compile(r"^\$?\d+(?:\.\d{1,2})?$")


def mask_key(key):
    """키 앞뒤 일부만 남겨 마스킹한다."""
    if len(key) <= 14:
        return "***"
    return f"{key[:12]}...{key[-4:]}"


def detect_provider(key):
    """Admin Key 접두사로 제공사를 판별한다. 일반 키면 'regular', 아니면 None."""
    if ANTHROPIC_ADMIN_KEY.fullmatch(key):
        return "anthropic"
    if OPENAI_ADMIN_KEY.fullmatch(key):
        return "openai"
    if REGULAR_API_KEY.fullmatch(key):
        return "regular"
    return None


def detect_api_key_provider(key):
    """일반 API Key 접두사로 제공사를 판별한다. Admin Key면 'admin', 아니면 None."""
    if ANTHROPIC_ADMIN_KEY.fullmatch(key) or OPENAI_ADMIN_KEY.fullmatch(key):
        return "admin"
    if ANTHROPIC_API_KEY.fullmatch(key):
        return "anthropic"
    if OPENAI_API_KEY.fullmatch(key) and not key.startswith("sk-ant-") and not key.startswith("sk-or-"):
        return "openai"
    return None


def secret_prefix(provider):
    return "GPT_ADMIN_KEY_" if provider == "openai" else "ANTHROPIC_ADMIN_KEY_"


def sanitize_label(raw, provider=None):
    """계정 라벨을 대문자 영숫자·밑줄로 정규화한다."""
    text = raw.strip().upper()
    for prefix in ("GPT_ADMIN_KEY_", "ANTHROPIC_ADMIN_KEY_", "GPT_API_KEY_", "ANTHROPIC_API_KEY_"):
        if text.startswith(prefix):
            if provider == "openai" and prefix.startswith("ANTHROPIC_"):
                raise ValueError(f"키 이름({raw})과 OpenAI Admin Key가 맞지 않습니다.")
            if provider == "anthropic" and prefix.startswith("GPT_"):
                raise ValueError(f"키 이름({raw})과 Anthropic Admin Key가 맞지 않습니다.")
            text = text[len(prefix):]
            break
    label = re.sub(r"[^A-Z0-9]+", "_", text).strip("_")
    if not label:
        raise ValueError(f"유효한 계정 라벨이 아닙니다: {raw!r}")
    return label


def parse_date(text):
    if not DATE_RE.fullmatch(text):
        raise ValueError(f"날짜 형식은 YYYY-MM-DD여야 합니다: {text!r}")
    try:
        dt = datetime.strptime(text, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        raise ValueError(f"올바른 날짜가 아닙니다: {text!r}") from None
    return dt


def parse_budget(text):
    cleaned = text.strip().lstrip("$")
    try:
        value = Decimal(cleaned)
    except InvalidOperation:
        raise ValueError(f"기준액 형식이 올바르지 않습니다: {text!r}") from None
    if value < 0:
        raise ValueError(f"기준액은 0 이상이어야 합니다: {text!r}")
    return value


def parse_register_line(line, prompt_label=None):
    """붙여넣기 한 줄을 (secret_name, provider, label, key, budget, since)로 파싱한다.

    지원 형식:
      OFFICE sk-admin-...
      OFFICE=sk-admin-...
      OFFICE: sk-admin-...
      GPT_ADMIN_KEY_OFFICE=sk-admin-...
      OFFICE sk-admin-... 200 2026-01-01
      sk-admin-...  (대화형이면 라벨 입력 요청)
    """
    stripped = line.strip()
    if not stripped or stripped.startswith("#"):
        return None

    # key=value 또는 key: value 형태를 공백 토큰으로 풀어낸다.
    normalized = re.sub(r"^\s*([A-Za-z0-9_.-]+)\s*[:=,]\s*", r"\1 ", stripped)
    raw_tokens = [t.strip().strip("\"'").rstrip(",") for t in normalized.split() if t.strip()]
    if not raw_tokens:
        return None

    key_idx = None
    provider = None
    for idx, tok in enumerate(raw_tokens):
        detected = detect_provider(tok)
        if detected in ("openai", "anthropic"):
            key_idx = idx
            provider = detected
            break
        if detected == "regular":
            raise ValueError(
                "일반 API 키(sk-proj-... / sk-ant-api...)는 크레딧 조회가 안 됩니다. "
                "Admin Key(sk-admin-... 또는 sk-ant-admin...)를 넣어주세요."
            )

    if key_idx is None:
        raise ValueError("유효한 Admin Key(sk-admin-... 또는 sk-ant-admin...)를 찾지 못했습니다.")

    key = raw_tokens[key_idx]
    others = raw_tokens[:key_idx] + raw_tokens[key_idx + 1:]

    label_token = None
    budget = None
    since = None
    for tok in others:
        if DATE_RE.fullmatch(tok) and since is None:
            parse_date(tok)
            since = tok
        elif BUDGET_RE.fullmatch(tok) and budget is None:
            budget = parse_budget(tok)
        elif label_token is None:
            label_token = tok
        else:
            raise ValueError(f"해석할 수 없는 항목이 있습니다: {tok!r}")

    if label_token is None:
        if prompt_label is None:
            raise ValueError("계정 라벨이 없습니다. 예: OFFICE sk-admin-...")
        label_token = prompt_label(provider, mask_key(key))
        if not label_token or not label_token.strip():
            raise ValueError("계정 라벨이 비어 있어 건너뜁니다.")

    label = sanitize_label(label_token, provider=provider)
    secret_name = f"{secret_prefix(provider)}{label}"
    return {
        "secret_name": secret_name,
        "provider": provider,
        "label": label,
        "key": key,
        "budget": budget,
        "since": since,
    }


def infisical_env():
    env = os.environ.copy()
    env.pop("INFISICAL_TOKEN", None)
    return env


def require_infisical():
    cli = shutil.which("infisical")
    if not cli:
        raise ValueError("Infisical CLI가 없습니다. `brew install infisical/get-cli/infisical`로 설치하세요.")
    env = infisical_env()
    prof = subprocess.run(
        [cli, "profile", "current", "--plain", "--silent"],
        cwd="/", stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10, env=env,
    )
    profile = prof.stdout.strip()
    if prof.returncode or not profile or "\n" in profile:
        raise ValueError("Infisical에 로그인되어 있지 않습니다. `infisical login`을 먼저 실행하세요.")
    options = ["--profile", profile, "--domain", INFISICAL_DOMAIN, "--silent"]
    for cmd in (["login", "status"], ["secrets-manager", "projects", "get", INFISICAL_PROJECT_ID]):
        res = subprocess.run(
            [cli, *cmd, *options],
            cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=10, env=env,
        )
        if res.returncode:
            raise ValueError("Infisical 로그인 세션이 만료되었거나 프로젝트 접근 권한이 없습니다. `infisical login`을 확인하세요.")
    return cli, profile, env


def infisical_list_secrets(cli, profile, env, path):
    """지정 경로의 시크릿을 {secretKey: secretValue}로 읽는다. 폴더가 없으면 None."""
    res = subprocess.run(
        [cli, "secrets", "--profile", profile, "--domain", INFISICAL_DOMAIN,
         "--projectId", INFISICAL_PROJECT_ID, "--env", INFISICAL_ENV, "--path", path,
         "--output", "json", "--expand=false", "--silent"],
        cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, timeout=20, env=env,
    )
    if res.returncode:
        return None
    try:
        items = json.loads(res.stdout)
        return {s["secretKey"]: s["secretValue"] for s in items if isinstance(s, dict) and "secretKey" in s}
    except (ValueError, TypeError, KeyError):
        return None


def infisical_ensure_folder(cli, profile, env, path):
    """중첩 경로를 포함해 Infisical 폴더가 없으면 만든다."""
    clean = "/" + path.strip("/")
    if clean == "/":
        return
    parts = [p for p in clean.split("/") if p]
    parent = "/"
    for part in parts:
        subprocess.run(
            [cli, "secrets", "folders", "create",
             "--name", part, "--path", parent,
             "--profile", profile, "--domain", INFISICAL_DOMAIN,
             "--projectId", INFISICAL_PROJECT_ID, "--env", INFISICAL_ENV, "--silent"],
            cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=15, env=env,
        )
        parent = f"{parent.rstrip('/')}/{part}"


def format_dotenv_value(value):
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
    return f'"{escaped}"'


def infisical_set_secrets(cli, profile, env, path, mapping):
    """임시 0600 .env 파일을 통해 Infisical에 시크릿을 안전하게 저장한다."""
    if not mapping:
        return
    infisical_ensure_folder(cli, profile, env, path)
    fd, tmp_path = tempfile.mkstemp(prefix=".infisical-admin-", suffix=".env")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            os.fchmod(handle.fileno(), 0o600)
            for name, value in mapping.items():
                handle.write(f"{name}={format_dotenv_value(value)}\n")
            handle.flush()
        res = subprocess.run(
            [cli, "secrets", "set", "--file", tmp_path,
             "--profile", profile, "--domain", INFISICAL_DOMAIN,
             "--projectId", INFISICAL_PROJECT_ID, "--env", INFISICAL_ENV,
             "--path", path, "--silent"],
            cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
            text=True, timeout=30, env=env,
        )
        if res.returncode:
            raise ValueError("Infisical에 시크릿을 저장하지 못했습니다. 프로젝트 쓰기 권한과 경로를 확인하세요.")
    finally:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)


def http_get_json(url, headers, timeout=30, retries=1, retry_delay=2):
    req = urllib.request.Request(url, headers=headers, method="GET")
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                raise RuntimeError(f"인증/권한 오류 (HTTP {exc.code})") from None
            if exc.code == 429:
                raise RuntimeError("요청 한도 초과 (HTTP 429)") from None
            raise RuntimeError(f"API 오류 (HTTP {exc.code})") from None
        except (TimeoutError, socket.timeout):
            if attempt < retries:
                if retry_delay > 0:
                    time.sleep(retry_delay)
                continue
            raise RuntimeError("요청 시간 초과") from None
        except (urllib.error.URLError, OSError):
            raise RuntimeError("네트워크 연결 오류") from None
        except ValueError:
            raise RuntimeError("응답 JSON 파싱 오류") from None


def fetch_openai_cost(admin_key, since):
    """OpenAI /v1/organization/costs에서 since 이후 총 사용액(USD Decimal)을 조회한다."""
    start_ts = int(parse_date(since).timestamp())
    total = Decimal("0")
    page = None
    headers = {"Authorization": f"Bearer {admin_key}"}
    for _ in range(MAX_PAGES):
        params = {"start_time": str(start_ts), "bucket_width": "1d", "limit": "180"}
        if page:
            params["page"] = page
        url = f"https://api.openai.com/v1/organization/costs?{urllib.parse.urlencode(params)}"
        data = http_get_json(url, headers)
        for bucket in data.get("data", []):
            for item in bucket.get("results", []):
                amount = item.get("amount") if isinstance(item, dict) else None
                val = amount.get("value") if isinstance(amount, dict) else None
                if val is not None:
                    total += Decimal(str(val))
        if not data.get("has_more") or not data.get("next_page"):
            break
        page = str(data["next_page"])
    return total


def fetch_anthropic_cost(admin_key, since):
    """Anthropic /v1/organizations/cost_report에서 since 이후 총 사용액(USD Decimal)을 조회한다.

    Anthropic cost_report의 amount는 센트(USD 최소 단위) 문자열이므로 100으로 나눈다.
    """
    starting_at = parse_date(since).strftime("%Y-%m-%dT%H:%M:%SZ")
    total_cents = Decimal("0")
    page = None
    headers = {
        "x-api-key": admin_key,
        "anthropic-version": "2023-06-01",
    }
    for _ in range(MAX_PAGES):
        params = {"starting_at": starting_at, "bucket_width": "1d", "limit": "31"}
        if page:
            params["page"] = page
        url = f"https://api.anthropic.com/v1/organizations/cost_report?{urllib.parse.urlencode(params)}"
        data = http_get_json(url, headers)
        for bucket in data.get("data", []):
            for item in bucket.get("results", []):
                val = item.get("amount") if isinstance(item, dict) else None
                if val is not None:
                    total_cents += Decimal(str(val))
        if not data.get("has_more") or not data.get("next_page"):
            break
        page = str(data["next_page"])
    return total_cents / Decimal("100")


def display_width(text):
    return sum(2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1 for ch in text)


def pad_right(text, width):
    return text + " " * max(0, width - display_width(text))


def pad_left(text, width):
    return " " * max(0, width - display_width(text)) + text


def format_usd(amount):
    return f"${amount:,.2f}"


def status_label(remaining, budget):
    if remaining <= 0:
        return "소진 추정"
    low_threshold = min(Decimal("20"), budget * Decimal("0.1"))
    if remaining <= low_threshold:
        return "잔액 적음"
    return "OK"


def load_meta(raw_meta):
    if not raw_meta:
        return {}
    try:
        parsed = json.loads(raw_meta)
        return parsed if isinstance(parsed, dict) else {}
    except ValueError:
        return {}


def discover_ai_accounts(ai_secrets, admin_secrets, include_existing=False):
    """Infisical /ai의 GPT_API_KEY_*·ANTHROPIC_API_KEY_* 목록으로 등록할 Admin Key 대상을 만든다.

    제공사별로 묶어(OpenAI 먼저, 그다음 Anthropic) 브라우저 탭 전환을 줄인다.
    """
    todo = []
    existing = []
    for name in sorted(ai_secrets):
        match = API_SECRET_NAME.fullmatch(name)
        if not match:
            continue
        provider_tag, label = match.groups()
        provider = "openai" if provider_tag == "GPT" else "anthropic"
        admin_name = f"{provider_tag}_ADMIN_KEY_{label}"
        item = {
            "source_secret": name,
            "secret_name": admin_name,
            "provider": provider,
            "label": label,
            "registered": admin_name in admin_secrets and detect_provider(str(admin_secrets[admin_name]).strip()) == provider,
        }
        if item["registered"]:
            existing.append(item)
            if include_existing:
                todo.append(item)
        else:
            todo.append(item)
    order = {"openai": 0, "anthropic": 1}
    todo.sort(key=lambda x: (order[x["provider"]], x["label"]))
    existing.sort(key=lambda x: (order[x["provider"]], x["label"]))
    return todo, existing


def save_single_admin_key(cli, profile, env, path, existing_admin, secret_name, key, args):
    """하나의 Admin Key를 즉시 저장하고, 예산/시작일 옵션이 지정됐으면 CREDIT_META도 갱신한다."""
    to_save = {secret_name: key}
    meta = load_meta(existing_admin.get(META_SECRET))
    entry_meta = dict(meta.get(secret_name, {}))
    if args.budget_set:
        entry_meta["budget"] = str(args.budget)
    if args.since_set:
        entry_meta["since"] = args.since
    if entry_meta:
        meta[secret_name] = entry_meta
        raw_meta = json.dumps(meta, ensure_ascii=False, sort_keys=True)
        to_save[META_SECRET] = raw_meta
        existing_admin[META_SECRET] = raw_meta
    infisical_set_secrets(cli, profile, env, path, to_save)
    existing_admin[secret_name] = key


def guided_register(args, read_secret=None):
    """Infisical /ai의 키 목록을 보고 하나씩 안내하며 Admin Key를 붙여넣어 저장한다."""
    reader = read_secret or getpass.getpass
    cli, profile, env = require_infisical()
    ai_secrets = infisical_list_secrets(cli, profile, env, args.source_path)
    if ai_secrets is None:
        raise ValueError(f"Infisical {args.source_path} 목록을 읽지 못했습니다. 로그인과 접근 권한을 확인하세요.")
    admin_secrets = infisical_list_secrets(cli, profile, env, args.path) or {}

    todo, already = discover_ai_accounts(ai_secrets, admin_secrets, include_existing=args.all)
    total_accounts = len({item["secret_name"] for item in todo + already})
    if total_accounts == 0:
        print(f"Infisical {args.source_path}에 GPT_API_KEY_* / ANTHROPIC_API_KEY_* 키가 없습니다.", file=sys.stderr)
        print("직접 여러 줄을 등록하려면 `--bulk` 옵션을 사용하세요.", file=sys.stderr)
        return 1

    print(f"Infisical {args.source_path} 계정: 총 {total_accounts}개 (이미 등록됨 {len(already)}개, 입력 대상 {len(todo)}개)")
    if not todo:
        print("모든 계정의 Admin Key가 이미 등록되어 있습니다. 덮어쓰려면 `--all`을 붙이세요.")
        print("조회하려면: ./scripts/api-credits.py")
        return 0

    print("붙여넣은 키는 화면에 표시되지 않으며, 하나 입력할 때마다 바로 저장됩니다.")
    print("(Enter = 건너뛰기, q = 종료)\n")

    saved_count = 0
    for idx, item in enumerate(todo, 1):
        is_openai = item["provider"] == "openai"
        provider_label = "OpenAI" if is_openai else "Anthropic (Claude)"
        prefix_hint = "sk-admin-..." if is_openai else "sk-ant-admin..."
        console_url = OPENAI_ADMIN_URL if is_openai else ANTHROPIC_ADMIN_URL
        status_note = " [이미 등록됨 - 덮어쓰기]" if item["registered"] else ""

        print(f"[{idx}/{len(todo)}] {provider_label} - {item['label']} ({item['source_secret']}){status_note}")
        print(f"       발급 페이지: {console_url}")

        while True:
            try:
                raw = reader(f"       {prefix_hint} 붙여넣기: ")
            except (EOFError, KeyboardInterrupt):
                print(f"\n중단했습니다. (저장 완료: {saved_count}개)")
                return 0

            value = raw.strip().strip("\"'")
            if not value:
                print("       -> 건너뜀\n")
                break
            if value.lower() in ("q", "quit", "exit", "종료"):
                print(f"\n종료했습니다. (저장 완료: {saved_count}개)")
                return 0

            detected = detect_provider(value)
            if detected == "regular":
                print(f"       ! 일반 API 키입니다. {provider_label} Admin Key({prefix_hint})를 넣어주세요.")
                continue
            if detected is None:
                print(f"       ! 키 형식이 맞지 않습니다. {prefix_hint} 형태인지 확인하세요.")
                continue
            if detected != item["provider"]:
                other = "Anthropic" if detected == "anthropic" else "OpenAI"
                print(f"       ! {other} 키가 입력됐습니다. 지금은 {provider_label}({item['label']}) 차례입니다.")
                continue

            if args.dry_run:
                print(f"       -> [dry-run] 저장 예정: {item['secret_name']} ({mask_key(value)})\n")
            else:
                save_single_admin_key(cli, profile, env, args.path, admin_secrets, item["secret_name"], value, args)
                print(f"       -> 저장 완료: {item['secret_name']} ({mask_key(value)})\n")
            saved_count += 1
            break

    print(f"완료: 총 {saved_count}개 Admin Key를 Infisical {args.path}에 저장했습니다.")
    if saved_count and not args.dry_run:
        print("조회하려면: ./scripts/api-credits.py")
    return 0


def discover_zerosub_missing_api_keys(zerosub_state_path, ai_secrets, include_existing=False, include_disabled=False):
    """ZeroSub state.json의 Claude·Codex 계정 중 Infisical /ai에 없는 일반 API 키 대상을 찾는다."""
    path = Path(zerosub_state_path).expanduser()
    if not path.exists():
        raise ValueError(f"ZeroSub 상태 파일을 찾지 못했습니다: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ValueError(f"ZeroSub 상태 파일을 읽지 못했습니다: {path}") from None

    todo = []
    existing = []
    seen = set()
    for acc in data.get("accounts", []):
        if not isinstance(acc, dict):
            continue
        acc_id = str(acc.get("id") or "")
        if acc_id.startswith("codex-"):
            provider, tag = "openai", "GPT"
        elif acc_id.startswith("claude-"):
            provider, tag = "anthropic", "ANTHROPIC"
        else:
            continue
        if acc.get("disabled") and not include_disabled:
            continue
        raw_label = str(acc.get("label") or "").strip()
        if not raw_label:
            continue
        label = sanitize_label(raw_label)
        secret_name = f"{tag}_API_KEY_{label}"
        if secret_name in seen:
            continue
        seen.add(secret_name)
        registered = bool(str(ai_secrets.get(secret_name, "")).strip())
        item = {
            "secret_name": secret_name,
            "provider": provider,
            "label": label,
            "email": str(acc.get("email") or ""),
            "registered": registered,
        }
        if registered:
            existing.append(item)
            if include_existing:
                todo.append(item)
        else:
            todo.append(item)

    order = {"openai": 0, "anthropic": 1}
    todo.sort(key=lambda x: (order[x["provider"]], x["label"]))
    existing.sort(key=lambda x: (order[x["provider"]], x["label"]))
    return todo, existing


def cmd_register_api(args, read_secret=None):
    """ZeroSub 계정 목록을 보고 Infisical /ai에 없는 일반 API 키를 하나씩 안내하며 등록한다."""
    reader = read_secret or getpass.getpass
    cli, profile, env = require_infisical()
    ai_secrets = infisical_list_secrets(cli, profile, env, args.target_path) or {}
    todo, already = discover_zerosub_missing_api_keys(
        args.zerosub_state, ai_secrets, include_existing=args.all, include_disabled=args.include_disabled,
    )
    total = len({x["secret_name"] for x in todo + already})
    print(f"ZeroSub 계정 기준 Infisical {args.target_path}: 총 {total}개 (이미 등록됨 {len(already)}개, 입력 대상 {len(todo)}개)")
    if not todo:
        print("누락된 일반 API 키가 없습니다. 덮어쓰려면 `--all`을 붙이세요.")
        return 0

    print("붙여넣은 키는 화면에 표시되지 않으며, 하나 입력할 때마다 바로 저장됩니다.")
    print("(Enter = 건너뛰기, q = 종료)\n")

    saved_count = 0
    for idx, item in enumerate(todo, 1):
        is_openai = item["provider"] == "openai"
        provider_label = "OpenAI" if is_openai else "Anthropic (Claude)"
        prefix_hint = "sk-proj-... (일반 API 키)" if is_openai else "sk-ant-api... (일반 API 키)"
        console_url = OPENAI_API_URL if is_openai else ANTHROPIC_API_URL
        email_note = f" · {item['email']}" if item["email"] else ""
        status_note = " [이미 등록됨 - 덮어쓰기]" if item["registered"] else ""

        print(f"[{idx}/{len(todo)}] {provider_label} - {item['label']}{email_note} -> {item['secret_name']}{status_note}")
        print(f"       발급 페이지: {console_url}")

        while True:
            try:
                raw = reader(f"       {prefix_hint} 붙여넣기: ")
            except (EOFError, KeyboardInterrupt):
                print(f"\n중단했습니다. (저장 완료: {saved_count}개)")
                return 0

            value = raw.strip().strip("\"'")
            if not value:
                print("       -> 건너뜀\n")
                break
            if value.lower() in ("q", "quit", "exit", "종료"):
                print(f"\n종료했습니다. (저장 완료: {saved_count}개)")
                return 0

            detected = detect_api_key_provider(value)
            if detected == "admin":
                print(f"       ! Admin Key입니다. 여기는 일반 API 키({prefix_hint})를 넣어주세요.")
                continue
            if detected is None:
                print(f"       ! 키 형식이 맞지 않습니다. {prefix_hint} 형태인지 확인하세요.")
                continue
            if detected != item["provider"]:
                other = "Anthropic" if detected == "anthropic" else "OpenAI"
                print(f"       ! {other} 키가 입력됐습니다. 지금은 {provider_label}({item['label']}) 차례입니다.")
                continue

            if args.dry_run:
                print(f"       -> [dry-run] 저장 예정: {item['secret_name']} ({mask_key(value)})\n")
            else:
                infisical_set_secrets(cli, profile, env, args.target_path, {item["secret_name"]: value})
                print(f"       -> 저장 완료: {item['secret_name']} ({mask_key(value)})\n")
            saved_count += 1
            break

    print(f"완료: 총 {saved_count}개 일반 API 키를 Infisical {args.target_path}에 저장했습니다.")
    return 0


def cmd_register(args):
    is_tty = sys.stdin.isatty()
    if not args.file and not args.bulk and is_tty:
        return guided_register(args)

    if is_tty:
        print(f"Infisical {args.path}에 Admin Key를 일괄 등록합니다.", file=sys.stderr)
        print("형식: <계정이름> <Admin Key> [기준액] [시작일]  (예: OFFICE sk-admin-...)", file=sys.stderr)
        print("여러 줄 붙여넣은 뒤 빈 줄에 'done' (또는 Ctrl-D)을 누르세요.\n", file=sys.stderr)

    lines = []
    if args.file:
        lines = Path(args.file).read_text(encoding="utf-8").splitlines()
    else:
        for raw_line in sys.stdin:
            if is_tty and raw_line.strip().lower() in ("done", "끝", "."):
                break
            lines.append(raw_line)

    def prompt_label(provider, masked):
        if not is_tty:
            return ""
        provider_name = "OpenAI" if provider == "openai" else "Anthropic"
        try:
            with open("/dev/tty", "r", encoding="utf-8") as tty_in:
                sys.stderr.write(f"[{provider_name} {masked}] 계정 라벨 입력 (예: OFFICE): ")
                sys.stderr.flush()
                return tty_in.readline().strip()
        except OSError:
            return ""

    entries = {}
    errors = []
    for lineno, line in enumerate(lines, 1):
        try:
            parsed = parse_register_line(line, prompt_label=prompt_label if is_tty else None)
        except ValueError as exc:
            errors.append(f"  {lineno}행 건너뜀: {exc}")
            continue
        if parsed is None:
            continue
        entries[parsed["secret_name"]] = parsed

    for err in errors:
        print(err, file=sys.stderr)

    if not entries:
        print("등록할 유효한 Admin Key가 없습니다.", file=sys.stderr)
        return 1

    print(f"\n등록 대상 ({len(entries)}개) -> Infisical {args.path}:")
    for name, item in entries.items():
        budget = item["budget"] if item["budget"] is not None else args.budget
        since = item["since"] if item["since"] is not None else args.since
        print(f"  - {name} ({mask_key(item['key'])})  기준액={format_usd(budget)}  시작일={since}")

    if args.dry_run:
        print("\n--dry-run: 실제 저장하지 않았습니다.")
        return 0

    cli, profile, env = require_infisical()
    existing = infisical_list_secrets(cli, profile, env, args.path) or {}
    meta = load_meta(existing.get(META_SECRET))

    to_save = {}
    meta_changed = False
    for name, item in entries.items():
        to_save[name] = item["key"]
        entry_meta = dict(meta.get(name, {}))
        if item["budget"] is not None:
            entry_meta["budget"] = str(item["budget"])
        elif args.budget_set:
            entry_meta["budget"] = str(args.budget)
        if item["since"] is not None:
            entry_meta["since"] = item["since"]
        elif args.since_set:
            entry_meta["since"] = args.since
        if entry_meta:
            meta[name] = entry_meta
            meta_changed = True

    if meta_changed:
        to_save[META_SECRET] = json.dumps(meta, ensure_ascii=False, sort_keys=True)

    infisical_set_secrets(cli, profile, env, args.path, to_save)
    print(f"\n완료: {len(entries)}개 키를 Infisical {args.path}에 저장했습니다.")
    print("조회하려면: python3 scripts/api-credits.py")
    return 0


def query_account(secret_name, provider, label, key, budget, since):
    try:
        if provider == "openai":
            used = fetch_openai_cost(key, since)
        else:
            used = fetch_anthropic_cost(key, since)
        remaining = max(Decimal("0"), budget - used)
        return {
            "secret_name": secret_name,
            "provider": "OpenAI" if provider == "openai" else "Anthropic",
            "label": label,
            "since": since,
            "budget": budget,
            "used": used,
            "remaining": remaining,
            "status": status_label(remaining, budget),
            "error": None,
        }
    except RuntimeError as exc:
        return {
            "secret_name": secret_name,
            "provider": "OpenAI" if provider == "openai" else "Anthropic",
            "label": label,
            "since": since,
            "budget": budget,
            "used": None,
            "remaining": Decimal("0"),
            "status": f"{exc} (0$ 처리)",
            "error": str(exc),
        }


def build_snapshot(rows, checked_at=None):
    """workspace 전송·JSON 출력용 스냅샷을 만든다. 키 원문은 포함하지 않는다."""
    ts = checked_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    accounts = [
        {
            "secretName": r["secret_name"],
            "provider": r["provider"],
            "label": r["label"],
            "since": r["since"],
            "budgetUsd": float(r["budget"]),
            "usedUsd": float(r["used"]) if r["used"] is not None else None,
            "remainingUsd": float(r["remaining"]),
            "status": r["status"],
            "error": r["error"],
        }
        for r in rows
    ]
    total_budget = sum((r["budget"] for r in rows), Decimal("0"))
    total_used = sum((r["used"] for r in rows if r["used"] is not None), Decimal("0"))
    total_remaining = sum((r["remaining"] for r in rows), Decimal("0"))
    return {
        "checkedAt": ts,
        "accounts": accounts,
        "totalBudgetUsd": float(total_budget),
        "totalUsedUsd": float(total_used),
        "totalRemainingUsd": float(total_remaining),
    }


def push_to_workspace(snapshot):
    """scripts/ws.mjs credits-sync로 workspace에 크레딧 현황 스냅샷을 올린다."""
    ws_script = Path(__file__).with_name("ws.mjs")
    if ws_script.exists():
        node = shutil.which("node")
        if not node:
            raise ValueError("workspace 전송에 node가 필요합니다.")
        cmd = [node, str(ws_script), "credits-sync"]
    else:
        ws_bin = shutil.which("ws")
        if not ws_bin:
            raise ValueError("ws CLI를 찾지 못했습니다.")
        cmd = [ws_bin, "credits-sync"]
    res = subprocess.run(
        cmd,
        input=json.dumps(snapshot, ensure_ascii=False),
        capture_output=True, text=True, timeout=35,
    )
    if res.returncode:
        detail = (res.stderr or res.stdout).strip()
        raise ValueError(detail or f"workspace 전송 실패 (exit {res.returncode})")
    return res.stdout.strip()


def print_table(rows):
    headers = ["계정", "제공사", "시작일", "기준액", "사용액", "추정 잔액", "상태"]
    rendered = []
    for r in rows:
        rendered.append([
            r["label"],
            r["provider"],
            r["since"],
            format_usd(r["budget"]),
            format_usd(r["used"]) if r["used"] is not None else "-",
            format_usd(r["remaining"]) if r["remaining"] is not None else "-",
            r["status"],
        ])

    widths = [display_width(h) for h in headers]
    for row in rendered:
        for i, cell in enumerate(row):
            widths[i] = max(widths[i], display_width(cell))

    align_right = {3, 4, 5}
    def fmt_row(cells):
        parts = []
        for i, cell in enumerate(cells):
            parts.append(pad_left(cell, widths[i]) if i in align_right else pad_right(cell, widths[i]))
        return "  ".join(parts)

    header_line = fmt_row(headers)
    sep = "-" * display_width(header_line)
    print(header_line)
    print(sep)
    for row in rendered:
        print(fmt_row(row))

    if rows:
        print(sep)
        ok_count = sum(1 for r in rows if r["error"] is None)
        total_budget = sum((r["budget"] for r in rows), Decimal("0"))
        total_used = sum((r["used"] for r in rows if r["used"] is not None), Decimal("0"))
        total_rem = sum((r["remaining"] for r in rows), Decimal("0"))
        print(fmt_row([
            f"합계 ({ok_count}/{len(rows)} 정상)",
            "",
            "",
            format_usd(total_budget),
            format_usd(total_used),
            format_usd(total_rem),
            "",
        ]))


def cmd_check(args):
    cli, profile, env = require_infisical()
    secrets = infisical_list_secrets(cli, profile, env, args.path)
    if secrets is None:
        print(
            f"Infisical {args.path} 폴더가 없거나 읽지 못했습니다.\n"
            f"먼저 `python3 scripts/api-credits.py register`로 Admin Key를 등록하세요.",
            file=sys.stderr,
        )
        return 1

    meta = load_meta(secrets.get(META_SECRET))
    targets = []
    for name in sorted(secrets):
        match = ADMIN_SECRET_NAME.fullmatch(name)
        if not match:
            continue
        provider_tag, label = match.groups()
        provider = "openai" if provider_tag == "GPT" else "anthropic"
        key = str(secrets[name]).strip()
        if detect_provider(key) != provider:
            continue
        entry_meta = meta.get(name) if isinstance(meta.get(name), dict) else {}
        budget = args.budget if args.budget_set else parse_budget(str(entry_meta.get("budget", args.budget)))
        since = args.since if args.since_set else str(entry_meta.get("since", args.since))
        targets.append((name, provider, label, key, budget, since))

    if not targets:
        print(
            f"Infisical {args.path}에 등록된 Admin Key가 없습니다.\n"
            f"`python3 scripts/api-credits.py register`로 등록하세요.",
            file=sys.stderr,
        )
        return 1

    with ThreadPoolExecutor(max_workers=min(8, len(targets))) as pool:
        futures = [pool.submit(query_account, *t) for t in targets]
        rows = [f.result() for f in futures]

    snapshot = build_snapshot(rows)
    if args.json:
        print(json.dumps(snapshot, ensure_ascii=False, indent=2))
    else:
        print_table(rows)

    if args.command == "push" or getattr(args, "push", False):
        push_to_workspace(snapshot)
        if not args.json:
            print("\nworkspace(설정 › AI › 사용량)에 현황을 반영했습니다.")

    return 0 if all(r["error"] is None for r in rows) else 2


def build_parser():
    parser = argparse.ArgumentParser(
        description="Infisical /ai-admin에 OpenAI·Anthropic Admin Key를 등록하고 사용액·추정 잔액을 조회한다."
    )
    parser.add_argument("--path", default=INFISICAL_PATH, help=f"Infisical 폴더 경로 (기본: {INFISICAL_PATH})")
    parser.add_argument("--budget", default=None, help=f"기본 기준 크레딧 USD (기본: {DEFAULT_BUDGET})")
    parser.add_argument("--since", default=None, help=f"사용액 집계 시작일 YYYY-MM-DD (기본: {DEFAULT_SINCE})")

    sub = parser.add_subparsers(dest="command")

    p_check = sub.add_parser("check", help="등록된 Admin Key의 사용액과 추정 잔액을 조회한다 (기본 동작)")
    p_check.add_argument("--json", action="store_true", help="JSON 형식으로 출력")
    p_check.add_argument("--push", action="store_true", help="조회 결과를 workspace(설정 › AI › 사용량)에도 반영")
    p_check.add_argument("--budget", default=argparse.SUPPRESS, help=f"기준 크레딧 USD 덮어쓰기 (기본: {DEFAULT_BUDGET})")
    p_check.add_argument("--since", default=argparse.SUPPRESS, help=f"집계 시작일 덮어쓰기 YYYY-MM-DD (기본: {DEFAULT_SINCE})")
    p_check.add_argument("--path", default=argparse.SUPPRESS, help=f"Infisical 폴더 경로 (기본: {INFISICAL_PATH})")

    p_push = sub.add_parser("push", help="사용액·추정 잔액을 조회해 workspace(설정 › AI › 사용량)에 반영한다")
    p_push.add_argument("--json", action="store_true", help="JSON 형식으로 출력")
    p_push.add_argument("--budget", default=argparse.SUPPRESS, help=f"기준 크레딧 USD 덮어쓰기 (기본: {DEFAULT_BUDGET})")
    p_push.add_argument("--since", default=argparse.SUPPRESS, help=f"집계 시작일 덮어쓰기 YYYY-MM-DD (기본: {DEFAULT_SINCE})")
    p_push.add_argument("--path", default=argparse.SUPPRESS, help=f"Infisical 폴더 경로 (기본: {INFISICAL_PATH})")

    p_reg = sub.add_parser("register", help="Infisical /ai 계정을 하나씩 안내하며 Admin Key를 등록한다")
    p_reg.add_argument("--all", action="store_true", help="이미 등록된 계정도 포함해서 다시 안내")
    p_reg.add_argument("--bulk", action="store_true", help="하나씩 안내 대신 여러 줄 일괄 붙여넣기 모드 사용")
    p_reg.add_argument("--source-path", default=INFISICAL_SOURCE_PATH, help=f"계정 목록을 읽을 Infisical 경로 (기본: {INFISICAL_SOURCE_PATH})")
    p_reg.add_argument("--file", help="붙여넣기 대신 파일에서 읽기")
    p_reg.add_argument("--dry-run", action="store_true", help="파싱·검증 결과만 확인하고 Infisical에 저장하지 않음")
    p_reg.add_argument("--budget", default=argparse.SUPPRESS, help=f"등록할 키의 기준 크레딧 USD (기본: {DEFAULT_BUDGET})")
    p_reg.add_argument("--since", default=argparse.SUPPRESS, help=f"등록할 키의 집계 시작일 YYYY-MM-DD (기본: {DEFAULT_SINCE})")
    p_reg.add_argument("--path", default=argparse.SUPPRESS, help=f"Infisical 폴더 경로 (기본: {INFISICAL_PATH})")

    p_reg_api = sub.add_parser("register-api", help="ZeroSub 계정 중 Infisical /ai에 없는 일반 API 키를 하나씩 안내하며 등록한다")
    p_reg_api.add_argument("--all", action="store_true", help="이미 등록된 계정도 포함해서 다시 안내")
    p_reg_api.add_argument("--include-disabled", action="store_true", help="ZeroSub 비활성 계정도 포함")
    p_reg_api.add_argument("--target-path", default=INFISICAL_SOURCE_PATH, help=f"저장할 Infisical 경로 (기본: {INFISICAL_SOURCE_PATH})")
    p_reg_api.add_argument("--zerosub-state", default=str(ZEROSUB_STATE_PATH), help="ZeroSub state.json 경로")
    p_reg_api.add_argument("--dry-run", action="store_true", help="검증 결과만 확인하고 Infisical에 저장하지 않음")

    return parser


def main(argv=None):
    parser = build_parser()
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    # 서브커맨드 없이 `--json` 등을 바로 넘겼을 때도 `check`로 동작하게 한다.
    if not raw_argv or (raw_argv[0].startswith("-") and raw_argv[0] not in ("-h", "--help")):
        if not any(tok in ("check", "register", "register-api", "push") for tok in raw_argv):
            raw_argv = ["check", *raw_argv]
    args = parser.parse_args(raw_argv)

    args.path = args.path or INFISICAL_PATH
    args.budget_set = args.budget is not None
    args.since_set = args.since is not None
    args.budget = parse_budget(args.budget) if args.budget is not None else DEFAULT_BUDGET
    args.since = args.since if args.since is not None else DEFAULT_SINCE
    parse_date(args.since)

    try:
        if args.command == "register":
            return cmd_register(args)
        if args.command == "register-api":
            return cmd_register_api(args)
        return cmd_check(args)
    except ValueError as exc:
        print(f"오류: {exc}", file=sys.stderr)
        return 1
    except subprocess.TimeoutExpired:
        print("오류: Infisical 요청 시간이 초과됐습니다. 다시 실행하세요.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
