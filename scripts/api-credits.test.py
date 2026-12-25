#!/usr/bin/env python3
"""가짜 키·CLI·서버로 api-credits.py를 검증한다. 실제 Infisical·키체인·API·workspace에 접근하지 않는다."""
import contextlib
from fractions import Fraction
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import io
import itertools
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import urllib.error


SCRIPT = Path(__file__).with_name("api-credits.py")
spec = importlib.util.spec_from_file_location("api_credits", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 접두사를 나눠 비밀값 검사(gitleaks)에 걸리지 않게 한다.
REAL_HTTP = mod.http_get_json
OPENAI = "sk-" + "admin-" + "fixture-openai-0001"
ANTHROPIC = "sk-" + "ant-admin01-" + "fixture-anthropic-0002"
KEYS = {"GPT_ADMIN_KEY_A": OPENAI, "ANTHROPIC_ADMIN_KEY_B": ANTHROPIC}
BASIS = {"budget": "200", "since": "2026-01-01"}


def with_meta(keys, **over):
    """모든 계정의 기준값이 CREDIT_META에 있는 목록. over로 일부 계정만 바꾼다."""
    return {**keys, "CREDIT_META": json.dumps({name: over.get(name, BASIS) for name in keys})}


LISTING = with_meta(KEYS)
FAKE_SECURITY = f"""#!{sys.executable}
import json, os, sys
home = os.environ['HOME']
with open(home + '/security.log', 'a') as log:
    log.write(json.dumps({{'args': sys.argv[1:], 'env': dict(os.environ)}}) + '\\n')
sys.stdout.write(open(home + '/listing').read())
sys.stderr.write(open(home + '/listing-err').read())
sys.exit(int(open(home + '/listing-code').read()))
"""


# 실제 스크립트를 별도 프로세스로 돌리되 API 주소만 로컬 모의 서버로 바꾼다.
DRIVER = """
import importlib.util, sys
spec = importlib.util.spec_from_file_location('api_credits', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.SECURITY = "security"
real = mod.http_get_json
mod.http_get_json = lambda url, headers: real(
    url.replace('https://api.openai.com', sys.argv[2]).replace('https://api.anthropic.com', sys.argv[2]), headers)
sys.exit(mod.main(['push']))
"""


def openai_page(value, **extra):
    return {"data": [{"results": [{"amount": {"value": value}}]}], "has_more": False, **extra}


def anthropic_page(cents, **extra):
    return {"data": [{"results": [{"amount": cents}]}], "has_more": False, **extra}


class Server:
    """응답을 정해 둔 로컬 HTTP 서버. 받은 요청을 기록한다."""

    def __init__(self, test, respond):
        self.requests = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def handle_any(self):
                body = self.rfile.read(int(self.headers.get("content-length") or 0)).decode()
                outer.requests.append({"path": self.path, "headers": dict(self.headers), "body": body})
                code, headers, payload = respond(self.path)
                self.send_response(code)
                for name, value in headers.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(payload.encode())

            do_GET = do_POST = handle_any

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = False  # server_close가 처리 스레드를 기다려, 끊긴 연결의 예외 출력이 다음 시험에 섞이지 않는다
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        test.addCleanup(server.server_close)
        test.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"


class SyncTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.ws_status, self.ws_reply = 200, {"ok": True, "data": {"count": 2}}
        self.ws = Server(self, lambda path: (self.ws_status, {"content-type": "application/json"}, json.dumps(self.ws_reply)))
        (self.home / "bin").mkdir()
        (self.home / ".config/ws").mkdir(parents=True)
        (self.home / ".config/ws/url").write_text(self.ws.url)
        self.executable("infisical", '#!/bin/sh\ntouch "$HOME/infisical.log"\nexit 1\n')
        self.executable("security", FAKE_SECURITY)
        self.enter_security = patch.object(mod, "SECURITY", "security")
        self.enter_security.start()
        self.addCleanup(self.enter_security.stop)
        self.executable("cloudflared", "#!/bin/sh\nenv > \"$HOME/cloudflared-env\"\nprintf test-token\n")
        self.executable("node", f'#!/bin/sh\nenv > "$HOME/node-env"\nexec "{shutil.which("node")}" "$@"\n')
        self.listing(LISTING)

    def executable(self, name, text):
        path = self.home / "bin" / name
        path.write_text(text)
        path.chmod(0o755)

    def listing(self, secrets, code=0, stderr=""):
        text = secrets if isinstance(secrets, str) else json.dumps(secrets)
        (self.home / "listing").write_text(text)
        (self.home / "listing-err").write_text(stderr)
        (self.home / "listing-code").write_text(str(code))

    def run_main(self, *argv, openai=None, anthropic=None):
        """실제 main을 돌린다. 바꾸는 것은 API 응답뿐이고 가짜 security와 실제 ws.mjs를 자식 프로세스로 실행한다."""
        self.api_urls = []

        def api(url, headers):
            self.api_urls.append(url)
            reply = openai if "api.openai.com" in url else anthropic
            reply = reply.pop(0) if isinstance(reply, list) else reply
            if isinstance(reply, Exception):
                raise reply
            if isinstance(reply, (str, tuple)):  # 응답 원문(또는 상태와 원문)은 루프백 서버를 거쳐 실제 HTTP 코드로 읽는다
                status, text = reply if isinstance(reply, tuple) else (200, reply)
                return REAL_HTTP(Server(self, lambda path: (status, {}, text)).url, headers)
            return reply

        env = {"HOME": str(self.home), "PATH": f"{self.home}/bin:/usr/bin:/bin",
               **{name: "planted" for name in ("INFISICAL_TOKEN", "INFISICAL_API_KEY", "GH_TOKEN", "OPENAI_API_KEY", "WS_HTTP_TIMEOUT_MS")}}
        out = io.StringIO()
        with patch.dict(os.environ, env, clear=True), patch.object(mod, "http_get_json", api), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = mod.main(list(argv))
        text = out.getvalue()
        self.assertFalse((self.home / "infisical.log").exists())
        log = self.home / "security.log"
        calls = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
        # 모든 시험에 공통: 키 원문·일부가 출력·전송·명령 인자에 없고 키체인은 지정된 등록만 읽는다.
        for leaked in (text, json.dumps(self.ws.requests), json.dumps(calls)):
            for part in ("sk-", "fixture-openai", "fixture-anthropic"):
                self.assertNotIn(part, leaked)
        for call in calls:
            self.assertEqual(call["args"], ["find-generic-password", "-s", "bootstrap.api-credits", "-a", "sync", "-w",
                                            str(self.home / "Library/Keychains/login.keychain-db")])
            self.assertEqual(call["env"]["HOME"], str(self.home))
            self.assertNotIn("planted", call["env"].values())
        for seen in (self.home / "node-env", self.home / "cloudflared-env"):
            self.assertNotIn("planted", seen.read_text() if seen.exists() else "")
        return code, text

    def pushed(self):
        return [json.loads(r["body"]) for r in self.ws.requests]

    def test_environment_never_mixes_with_keychain(self):
        with patch.dict(os.environ, LISTING, clear=True):
            self.assertEqual(mod.local_secrets(), LISTING)
        with patch.dict(os.environ, {"CREDIT_META": LISTING["CREDIT_META"]}, clear=True):
            with self.assertRaises(mod.SyncError):
                mod.accounts_of(mod.local_secrets())
        self.assertFalse((self.home / "security.log").exists())

    def test_push_sends_costs_through_ws(self):
        self.listing({**with_meta(KEYS, ANTHROPIC_ADMIN_KEY_B={"budget": "300", "since": "2026-02-01"}), "OTHER": "x"})
        code, text = self.run_main("push", openai=[openai_page(12.5, has_more=True, next_page="p2"), openai_page(7.5)],
                                   anthropic=anthropic_page("28525.5"))
        self.assertEqual(code, 0, text)
        [body] = self.pushed()
        self.assertEqual(body["op"], "credits_sync")
        self.assertEqual(self.ws.requests[0]["headers"]["cf-access-token"], "test-token")
        self.assertEqual(body["snapshot"]["accounts"], [
            {"secretName": "ANTHROPIC_ADMIN_KEY_B", "provider": "Anthropic", "label": "B", "since": "2026-02-01",
             "budgetUsd": 300.0, "usedUsd": 285.255, "remainingUsd": 14.745, "status": "잔액 적음", "error": None},
            {"secretName": "GPT_ADMIN_KEY_A", "provider": "OpenAI", "label": "A", "since": "2026-01-01",
             "budgetUsd": 200.0, "usedUsd": 20.0, "remainingUsd": 180.0, "status": "OK", "error": None},
        ])
        self.assertTrue(any("page=p2" in url for url in self.api_urls))

    def test_check_prints_without_sending(self):
        code, text = self.run_main("check", openai=openai_page(250), anthropic=anthropic_page("0"))
        self.assertEqual(code, 0, text)
        self.assertEqual([a["status"] for a in json.loads(text)["accounts"]], ["OK", "소진 추정"])
        self.assertEqual(self.pushed(), [])

    def test_unreadable_listing_never_queries_or_sends(self):
        good = json.dumps(LISTING)
        cases = {
            "명령 실패": (good, 1, OPENAI),
            "키체인 경고": (good, 0, OPENAI),
            "깨진 JSON": (good[:-5], 0, ""),
            "빈 출력": ("", 0, ""),
            "null": ("null", 0, ""),
            "객체": (json.dumps({"error": OPENAI}), 0, ""),
            "값 없는 항목": (json.dumps([{"secretKey": "GPT_ADMIN_KEY_A"}]), 0, ""),
            "문자열이 아닌 값": (json.dumps({"GPT_ADMIN_KEY_A": None}), 0, ""),
            "빈 목록": ("[]", 0, ""),
            "대상 없음": ({"GPT_API_KEY_A": "x"}, 0, ""),
        }
        for name, (listing, exit_code, stderr) in cases.items():
            with self.subTest(name):
                self.listing(listing, exit_code, stderr)
                code, text = self.run_main("push", openai=openai_page(1), anthropic=anthropic_page("1"))
                self.assertEqual(code, 1)
                self.assertIn("오류:", text)
                self.assertNotIn("예상하지 못한", text)
                self.assertEqual((self.api_urls, self.pushed()), ([], []))

    def test_missing_basis_blocks_push_but_not_check(self):
        own = {"budget": "400", "since": "2026-02-01"}
        good = {"openai": openai_page(20), "anthropic": anthropic_page("0")}
        self.listing(with_meta(KEYS, GPT_ADMIN_KEY_A=own))
        self.assertEqual(self.run_main("push", **good)[0], 0)
        saved = self.pushed()
        self.assertEqual(saved[0]["snapshot"]["accounts"][1]["remainingUsd"], 380.0)
        lost = {
            "CREDIT_META 없음": KEYS,
            "빈 객체": {**KEYS, "CREDIT_META": "{}"},
            "A 항목 없음": {**KEYS, "CREDIT_META": json.dumps({"ANTHROPIC_ADMIN_KEY_B": BASIS})},
            "A 항목이 빈 객체": with_meta(KEYS, GPT_ADMIN_KEY_A={}),
            "기준액 없음": with_meta(KEYS, GPT_ADMIN_KEY_A={"since": "2026-02-01"}),
            "시작일 없음": with_meta(KEYS, GPT_ADMIN_KEY_A={"budget": "400"}),
        }
        for name, listing in lost.items():
            with self.subTest(name):
                self.listing(listing)
                code, text = self.run_main("push", **good)
                self.assertEqual(code, 1)
                self.assertIn("기존 현황 유지", text)
                self.assertIn("GPT_ADMIN_KEY_A", text)
                self.assertEqual((self.api_urls, self.pushed()), ([], saved))
                code, text = self.run_main("check", **good)
                self.assertEqual(code, 0, text)
                self.assertIn("이대로는 push하지 않습니다", text)
                shown = text[:text.index("참고:")]
                self.assertIs(json.loads(shown)["checkOnly"], True)
                self.assertEqual(self.ws_sync(shown), 1)
                self.assertEqual(self.pushed(), saved)
        self.listing(with_meta(KEYS, GPT_ADMIN_KEY_A=own))
        code, text = self.run_main("check", **good)  # 기준값이 모두 있으면 출력 형식이 그대로라 ws가 받는다
        self.assertEqual((code, set(json.loads(text))), (0, {"checkedAt", "accounts"}))
        self.assertEqual(self.ws_sync(text), 0)
        self.assertEqual(self.pushed()[-1]["snapshot"], json.loads(text))

    def ws_sync(self, text):
        """check 출력을 사람이 ws credits-sync에 그대로 넣은 경우의 종료 코드."""
        return subprocess.run([shutil.which("node"), str(SCRIPT.with_name("ws.mjs")), "credits-sync"], input=text, text=True,
                              capture_output=True, env={"HOME": str(self.home), "PATH": f"{self.home}/bin:/usr/bin:/bin"}).returncode

    def test_only_http_200_counts_as_a_complete_answer(self):
        done = {"openai": openai_page(20), "anthropic": anthropic_page("0")}
        self.assertEqual(self.run_main("push", **done)[0], 0)
        saved = self.pushed()
        empty = '{"data":[],"has_more":false}'
        more = {"openai": json.dumps(openai_page(1, has_more=True, next_page="p1")),
                "anthropic": json.dumps(anthropic_page("1", has_more=True, next_page="p1"))}
        for provider in done:
            for status in (201, 202, 203, 206):
                for body in (empty, f'{{"data":[],"has_more":false,"note":"{OPENAI}"}}'):
                    for pages in ([(status, body)], [more[provider], (status, body)]):
                        with self.subTest(provider=provider, status=status, pages=len(pages)):
                            code, text = self.run_main("push", **{**done, provider: list(pages)})
                            self.assertEqual((code, self.pushed()), (1, saved))
                            self.assertIn(f"조회 미완료 (HTTP {status})", text)
            code, text = self.run_main("check", **{**done, provider: [more[provider], (202, empty)]})
            self.assertEqual(code, 2)
            self.assertEqual(sum(a["error"] == "조회 미완료 (HTTP 202)" for a in json.loads(text)["accounts"]), 1)
        code, text = self.run_main("push", openai=empty, anthropic=[more["anthropic"], empty])  # 200이면 0달러도 정상이다
        self.assertEqual(code, 0, text)
        self.assertEqual([a["usedUsd"] for a in self.pushed()[-1]["snapshot"]["accounts"]], [0.01, 0.0])

    def test_bad_meta_stops_instead_of_using_defaults(self):
        metas = ["", "  ", "null", "{", "[]", *(json.dumps({"GPT_ADMIN_KEY_A": entry}) for entry in (
            None, {"budget": OPENAI}, {"budget": "1000000000.01"}, {"budget": "9" * 5000}, {"budget": "NaN"}, {"budget": -1}, {"since": OPENAI}, {"since": "2026-02-30"}))]
        for meta in metas:
            with self.subTest(meta=metas.index(meta)):
                self.listing({**LISTING, "CREDIT_META": meta})
                code, text = self.run_main("push")
                self.assertEqual(code, 1)
                self.assertRegex(text, "CREDIT_META(가 비었거나|의 GPT_ADMIN_KEY_A 기준액.*올바르지 않습니다)")
                self.assertEqual((self.api_urls, self.pushed()), ([], []))

    def test_any_account_failure_keeps_last_snapshot(self):
        self.listing(with_meta({**KEYS, "GPT_ADMIN_KEY_C": ANTHROPIC}))  # 형식이 틀린 키는 어느 API에도 보내지 않는다
        denied, down = mod.AccountError("조회 거절 (HTTP 401)"), mod.AccountError("네트워크 오류 또는 시간 초과")
        code, text = self.run_main("push", openai=openai_page(10), anthropic=denied)
        self.assertEqual(code, 1)
        self.assertEqual(text, "오류: 계정 3개 중 2개를 조회하지 못해 올리지 않았습니다(기존 현황 유지): "
                               "ANTHROPIC_ADMIN_KEY_B 조회 거절 (HTTP 401), GPT_ADMIN_KEY_C Admin Key 형식이 아님\n")
        self.assertEqual(len(self.api_urls), 2)
        self.assertEqual(self.run_main("push", openai=down, anthropic=down)[0], 1)
        self.assertEqual(self.pushed(), [])
        code, text = self.run_main("check", openai=openai_page(10), anthropic=denied)
        self.assertEqual(code, 2)
        rows = {a["secretName"]: (a["usedUsd"], a["remainingUsd"], a["error"]) for a in json.loads(text)["accounts"]}
        self.assertEqual(rows["GPT_ADMIN_KEY_A"], (10.0, 190.0, None))
        self.assertEqual(rows["ANTHROPIC_ADMIN_KEY_B"], (None, None, "조회 거절 (HTTP 401)"))

    def test_unusable_amounts_block_push_and_fail_check(self):
        money = {
            "OpenAI": lambda value, currency="usd": '{"data":[{"results":[{"amount":{"value":%s,"currency":"%s"}}]}],"has_more":false}' % (value, currency),
            "Anthropic": lambda value, currency="USD": '{"data":[{"results":[{"amount":%s,"currency":"%s"}]}],"has_more":false}' % (value, currency),
        }
        cases = {
            "비USD": (('"2"', f"eur {OPENAI}"), "USD가 아닌 금액"), "밑줄": (('"1_2"',), "응답 형식 오류"),
            "문자열 1e500": (('"1e500"',), "금액의 자릿수가 지원 범위를 벗어남"), "숫자 1e500": (("1e500",), "금액의 자릿수가 지원 범위를 벗어남"),
            "지수가 너무 큰 숫자": (("1e9999999999999999999999",), "응답 형식 오류"), "최종 음수": (('"-0.01"',), "사용액 합계가 음수"),
            "5e13": (("5e13",), "금액이 한도를 넘음"),
            "키가 섞인 값": ((f'"2 {OPENAI}"',), "응답 형식 오류"),
        }
        for provider in money:
            for name, (args, reason) in cases.items():
                with self.subTest(provider=provider, case=name):
                    replies = {p.lower(): make('"2"') for p, make in money.items()}
                    replies[provider.lower()] = money[provider](*args)
                    code, text = self.run_main("push", **replies)
                    self.assertEqual((code, self.pushed()), (1, []))
                    self.assertIn(reason, text)
                    code, text = self.run_main("check", **replies)
                    self.assertEqual(code, 2)
                    rows = json.loads(text, parse_constant=self.fail)["accounts"]  # Infinity·NaN이 나오면 실패
                    self.assertEqual({r["provider"]: (r["usedUsd"], r["error"]) for r in rows},
                                     {"OpenAI": (2.0, None), "Anthropic": (0.02, None), provider: (None, reason)})

    def test_largest_accepted_amount_passes_ws_and_more_accounts_do_not(self):
        self.listing(with_meta(KEYS, GPT_ADMIN_KEY_A={"budget": "1000000000", "since": "2026-01-01"}))
        top = '{"data":[{"results":[{"amount":%s}]}],"has_more":false}'
        code, text = self.run_main("push", openai=top % '{"value":1000000000.0000000001}', anthropic=top % '"100000000000"')
        self.assertEqual(code, 0, text)
        self.assertEqual([(a["budgetUsd"], a["usedUsd"], a["remainingUsd"]) for a in self.pushed()[0]["snapshot"]["accounts"]],
                         [(200.0, 1e9, 0.0), (1e9, 1e9, 0.0)])
        self.listing(with_meta({f"GPT_ADMIN_KEY_{n}": OPENAI for n in range(101)}))
        code, text = self.run_main("push", openai=openai_page(1))
        self.assertEqual((code, self.api_urls, len(self.pushed())), (1, [], 1))
        self.assertIn("100개", text)

    def test_account_in_meta_but_not_listed_blocks_push(self):
        meta = json.dumps({"GPT_ADMIN_KEY_A": {}, "ANTHROPIC_ADMIN_KEY_B": {"budget": "300"}})
        self.listing({"GPT_ADMIN_KEY_A": OPENAI, "CREDIT_META": meta})
        code, text = self.run_main("push", openai=openai_page(1))
        self.assertEqual(code, 1)
        self.assertIn("ANTHROPIC_ADMIN_KEY_B", text)
        self.listing({"GPT_ADMIN_KEY_A": OPENAI, "CREDIT_META": json.dumps({OPENAI: {}})})
        code, text = self.run_main("push", openai=openai_page(1))  # 이름 자리에 붙여 넣은 키는 되풀이하지 않는다
        self.assertEqual(code, 1)
        self.assertIn("이름 형식이 틀린 항목", text)
        self.assertEqual((self.api_urls, self.pushed()), ([], []))

    def test_malformed_admin_key_name_stops_before_any_query(self):
        # 지원 접두사로 시작하면 ws와 같은 라벨 규칙(대문자·숫자·밑줄 1~60자)을 지켜야 한다. 틀린 이름을 버리면 그 계정만 빠진 현황이 전체를 덮는다.
        bad = ["GPT_ADMIN_KEY_", "ANTHROPIC_ADMIN_KEY_", "GPT_ADMIN_KEY_lower", "ANTHROPIC_ADMIN_KEY_B-2", "GPT_ADMIN_KEY_A.B",
               "GPT_ADMIN_KEY_other", "ANTHROPIC_ADMIN_KEY_" + "X" * 61, "GPT_ADMIN_KEY_" + "Y" * 61, "GPT_ADMIN_KEY_" + OPENAI]
        for name, command, in_meta in itertools.product(bad, ("push", "check"), (False, True)):
            with self.subTest(name=name, command=command, in_meta=in_meta):
                keys = {"GPT_ADMIN_KEY_A": OPENAI, name: ANTHROPIC if name.startswith("ANTHROPIC") else OPENAI}
                listing = with_meta(keys) if in_meta else {**keys, "CREDIT_META": json.dumps({"GPT_ADMIN_KEY_A": BASIS})}
                self.listing(listing)
                self.ws.requests.clear()
                code, text = self.run_main(command, openai=openai_page(1), anthropic=anthropic_page("100"))
                self.assertEqual((code, self.api_urls, self.ws.requests), (1, [], []), text)
                self.assertEqual(text, "오류: 로컬 설정에 이름 형식이 틀린 Admin Key가 있어 조회하지 않았습니다(기존 현황 유지). "
                                       "이름은 GPT_ADMIN_KEY_ 또는 ANTHROPIC_ADMIN_KEY_ 뒤에 대문자·숫자·밑줄 1~60자여야 합니다.\n")
        # 접두사가 다른 이름은 그대로 무시하고, 60자 라벨은 정상 계정이다.
        longest = "ANTHROPIC_ADMIN_KEY_" + "Z" * 60
        self.listing({**with_meta({"GPT_ADMIN_KEY_A": OPENAI, longest: ANTHROPIC}), "OTHER": "x", "GPT_API_KEY_a-b": "x",
                      "gpt_admin_key_a": "x", "GPT_ADMIN_KEYS": "x"})
        self.ws.requests.clear()
        code, text = self.run_main("push", openai=openai_page(1), anthropic=anthropic_page("100"))
        self.assertEqual((code, len(self.api_urls)), (0, 2), text)
        self.assertEqual([(a["secretName"], a["label"]) for a in self.pushed()[0]["snapshot"]["accounts"]],
                         [(longest, "Z" * 60), ("GPT_ADMIN_KEY_A", "A")])

    def test_removing_key_and_meta_together_drops_the_account(self):
        self.listing(with_meta({"GPT_ADMIN_KEY_A": OPENAI}))
        code, text = self.run_main("push", openai=openai_page(1))
        self.assertEqual(code, 0, text)
        self.assertEqual([a["secretName"] for a in self.pushed()[0]["snapshot"]["accounts"]], ["GPT_ADMIN_KEY_A"])

    def test_sent_amounts_and_status_agree_at_rounding_edges(self):
        """서버는 금액을 센트로 저장하고 상태는 다시 계산하지 않는다. 정확한 합계가 보낼 실수로 반올림돼도 보내는 세 값이 서로 맞고,
        상태는 저장될 센트와 맞아야 ws가 받는다(199.99999999999999가 잔액 0·잔액 적음으로 저장되던 경우)."""
        cases = [  # (기준액, 사용액 원문) -> 보내는 (기준액, 사용액, 잔액, 상태)
            ("200", "179.999999999999999", (200.0, 180.0, 20.0, "잔액 적음")),
            ("200", "199.99999999999999", (200.0, 200.0, 0.0, "소진 추정")),
            ("100", "89.9999999999999995", (100.0, 90.0, 10.0, "잔액 적음")),
            ("0.7", "0.63", (0.7, 0.63, 0.07, "잔액 적음")),
            ("200", "199.9999999", (200.0, 199.9999999, 1e-07, "소진 추정")),  # 0센트로 저장된다
            ("200", "199.996", (200.0, 199.996, 0.004, "소진 추정")),
            ("200", "199.995", (200.0, 199.995, 0.005, "잔액 적음")),  # 반 센트는 올려 1센트
            ("1000", "979.996", (1000.0, 979.996, 20.004, "잔액 적음")),  # $20.00으로 저장된다
            ("1000", "979.995", (1000.0, 979.995, 20.005, "OK")),  # $20.01로 저장된다
            ("100", "89.995", (100.0, 89.995, 10.005, "OK")),  # 10%를 넘는 $10.01로 저장된다
            ("200", "179.99", (200.0, 179.99, 20.01, "OK")),
            ("0", "0", (0.0, 0.0, 0.0, "소진 추정")),
        ]
        for budget, used, expected in cases:
            with self.subTest(budget=budget, used=used):
                self.ws.requests.clear()
                self.listing(with_meta(KEYS, GPT_ADMIN_KEY_A={"budget": budget, "since": "2026-01-01"}))
                code, text = self.run_main("push", openai=openai_page(used), anthropic=anthropic_page("0"))
                self.assertEqual(code, 0, text)  # 실제 ws.mjs가 검사하고 보냈다
                [row] = [a for a in self.pushed()[0]["snapshot"]["accounts"] if a["label"] == "A"]
                self.assertEqual((row["budgetUsd"], row["usedUsd"], row["remainingUsd"], row["status"]), expected)

    def test_status_rule_matches_ws_on_every_cent_budget(self):
        """기준액 $0~$200 모든 센트에서 10% 경계 안팎과 반올림·반 센트 경계를 만들고, 저장될 센트로 정한 상태를 ws가 그대로 받는지 본다."""
        rows = []
        for cents in range(20001):
            budget = Fraction(cents, 100)
            for used in (budget * 9 / 10, budget * 9 / 10 - Fraction(1, 10**30), budget * 9 / 10 + Fraction(1, 10**30),
                         budget * 89 / 100, budget - Fraction(1, 10**18), budget - Fraction(4, 1000), budget - Fraction(5, 1000),
                         budget * 9 / 10 - Fraction(4, 1000), budget * 9 / 10 - Fraction(6, 1000), budget, budget + 1):
                if used < 0:  # cost_of가 음수 합계를 거절한다
                    continue
                with patch.object(mod, "cost_of", lambda tag, key, since, used=used: used):
                    row = mod.query({"tag": "GPT", "name": "GPT_ADMIN_KEY_A", "label": "A", "since": "2026-01-01",
                                     "budget": budget, "key": OPENAI})
                b, u, r = row["budgetUsd"], row["usedUsd"], row["remainingUsd"]
                self.assertEqual(r == 0, u >= b, row)
                # 저장될 센트(반 센트 근처는 실수 곱의 반올림을 따르므로 아래 ws 대조로 본다)
                left = mod.Decimal(repr(r)) * 100
                if abs(left % 1 - mod.Decimal("0.5")) > mod.Decimal("1e-6"):
                    left = int(left.quantize(1, rounding="ROUND_HALF_UP"))
                    expected = "소진 추정" if left == 0 else "잔액 적음" if left <= 2000 and left * 10 <= cents else "OK"
                    self.assertEqual(row["status"], expected, row)
                rows.append(row)
        # 직접 나눗셈(0.7 / 10)으로는 틀리는 기준액, 반 센트, 0센트로 저장될 잔액 행을 실제 ws.mjs credits-sync에 넣는다.
        edges = [r for r in rows if r["budgetUsd"] / 10 != float(mod.Decimal(repr(r["budgetUsd"])) / 10)
                 or 0 < r["remainingUsd"] < 0.01 or mod.Decimal(repr(r["remainingUsd"])) * 1000 % 10 == 5]
        self.assertGreater(len(edges), 1000)
        for start in range(0, 1000, 100):
            batch = [{**r, "secretName": f"GPT_ADMIN_KEY_{n}", "label": str(n)} for n, r in enumerate(edges[start:start + 100])]
            snapshot = {"checkedAt": "2026-12-18T00:00:00Z", "accounts": batch}
            self.assertEqual(self.ws_sync(json.dumps(snapshot, ensure_ascii=False)), 0)
            flipped = [{**r, "status": "OK" if r["status"] != "OK" else "잔액 적음"} for r in batch[:1]] + batch[1:]
            self.assertEqual(self.ws_sync(json.dumps({**snapshot, "accounts": flipped}, ensure_ascii=False)), 1)

    def test_ws_failures_use_fixed_messages(self):
        # 서버 오류 문구에 키나 다른 내용이 섞여도 옮기지 않는다(키 검사는 run_main 공통).
        self.ws_reply = {"ok": False, "message": f"거절 {OPENAI} {ANTHROPIC}"}
        code, text = self.run_main("push", openai=openai_page(1), anthropic=anthropic_page("1"))
        self.assertEqual(code, 1)
        self.assertEqual(text, "오류: workspace 전송에 실패했습니다(ws 종료 코드 1). 저장됐을 수 있습니다.\n")
        self.ws_status, self.ws_reply = 422, {"ok": True, "data": {}}  # 본문이 성공이라 해도 실패이고 다시 보내지 않는다
        code, text = self.run_main("push", openai=openai_page(1), anthropic=anthropic_page("1"))
        self.assertEqual((code, len(self.pushed())), (1, 2))
        self.assertIn("workspace 전송에 실패했습니다", text)
        self.executable("cloudflared", f"#!/bin/sh\necho {OPENAI} >&2\nexit 1\n")
        code, text = self.run_main("push", openai=openai_page(1), anthropic=anthropic_page("1"))
        self.assertEqual(code, 1)
        self.assertIn("로그인이 필요합니다", text)

    def spawn(self, api, **env):
        process = subprocess.Popen([sys.executable, "-I", "-c", DRIVER, str(SCRIPT), api.url], stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                   env={"HOME": str(self.home), "PATH": f"{self.home}/bin:/usr/bin:/bin", **env})
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        return process

    def until(self, condition):
        deadline = time.monotonic() + 20
        while not condition():
            self.assertLess(time.monotonic(), deadline, "기다리던 상태가 되지 않았다")
            time.sleep(0.02)

    def slow_api(self):
        """OpenAI는 부를 때마다 10달러씩 늘고 Anthropic은 release 전까지 답하지 않는 API."""
        release, spent = threading.Event(), []

        def respond(path):
            if "cost_report" in path:
                release.wait(20)
                return 200, {}, json.dumps(anthropic_page("100"))
            spent.append(10)
            return 200, {}, json.dumps(openai_page(sum(spent)))

        server = Server(self, respond)
        self.addCleanup(release.set)  # 서버를 닫기 전에 기다리는 응답을 풀어 준다
        return server, release

    def used(self):
        return [next(a["usedUsd"] for a in body["snapshot"]["accounts"] if a["provider"] == "OpenAI") for body in self.pushed()]

    def test_overlapping_push_cannot_overwrite_newer_values(self):
        api, release = self.slow_api()
        first = self.spawn(api)
        self.until(lambda: len(api.requests) == 2)
        second = self.spawn(api, XDG_STATE_HOME=str(self.home / "other-state"))  # 상태 경로가 달라도 같은 잠금
        out, _ = second.communicate(timeout=20)
        self.assertEqual(second.returncode, 1, out)
        self.assertIn("다른 동기화가 실행 중", out)
        self.assertEqual((len(api.requests), self.pushed()), (2, []))  # 조회도 전송도 하지 않는다
        release.set()
        out, _ = first.communicate(timeout=20)
        self.assertEqual(first.returncode, 0, out)
        third = self.spawn(api)
        out, _ = third.communicate(timeout=20)
        self.assertEqual(third.returncode, 0, out)
        self.assertEqual(self.used(), [10.0, 20.0])
        stamps = [body["snapshot"]["checkedAt"] for body in self.pushed()]
        self.assertEqual(stamps, sorted(stamps))

    def test_lock_is_released_after_failure_and_kill(self):
        good = {"openai": openai_page(1), "anthropic": anthropic_page("1")}
        self.listing("", 1)
        self.assertEqual(self.run_main("push")[0], 1)
        self.listing(LISTING)
        self.assertEqual(self.run_main("push", openai=RuntimeError(), anthropic=anthropic_page("1"))[0], 1)
        self.ws_reply = {"ok": False}
        self.assertEqual(self.run_main("push", **good)[0], 1)
        self.ws_reply = {"ok": True, "data": {}}
        api, _ = self.slow_api()
        killed = self.spawn(api)
        self.until(lambda: len(api.requests) == 2)
        self.assertEqual(self.run_main("push", **good)[0], 1)  # 살아 있는 동안은 잠겨 있다
        killed.kill()
        killed.wait()
        code, text = self.run_main("push", **good)
        self.assertEqual(code, 0, text)

    def test_surviving_ws_child_keeps_the_lock(self):
        api, release = self.slow_api()
        release.set()
        answer = threading.Event()

        def respond(path):
            answer.wait(20)
            return 200, {"content-type": "application/json"}, json.dumps(self.ws_reply)

        slow_ws = Server(self, respond)
        self.addCleanup(answer.set)
        (self.home / ".config/ws/url").write_text(slow_ws.url)
        first = self.spawn(api)
        self.until(lambda: slow_ws.requests)
        first.kill()  # ws 자식은 남아 이전 값을 전송하는 중이다
        first.wait()
        code, text = self.run_main("push")
        self.assertEqual(code, 1)
        self.assertIn("다른 동기화가 실행 중", text)
        answer.set()
        (self.home / ".config/ws/url").write_text(self.ws.url)
        self.until(lambda: self.run_main("push", openai=openai_page(1), anthropic=anthropic_page("1"))[0] == 0)

    def test_unexpected_error_hides_its_message(self):
        code, text = self.run_main("push", openai=RuntimeError(OPENAI), anthropic=anthropic_page("1"))
        self.assertEqual(code, 1)
        self.assertIn("RuntimeError", text)
        self.assertEqual(self.pushed(), [])

    def test_arguments_are_not_echoed(self):
        for argv in ([], ["register", OPENAI], [OPENAI], ["push", OPENAI]):
            got = subprocess.run([sys.executable, str(SCRIPT), *argv], capture_output=True, text=True,
                                 env={"HOME": str(self.home), "PATH": f"{self.home}/bin"})
            self.assertEqual(got.returncode, 1)
            self.assertIn("사용법", got.stderr)
            self.assertNotIn("sk-", got.stdout + got.stderr)
        self.assertFalse((self.home / "infisical.log").exists())


class CostTests(unittest.TestCase):
    def cost(self, tag, *pages):
        with patch.object(mod, "http_get_json", side_effect=list(pages)):
            return mod.cost_of(tag, "key", "2026-01-01")

    def test_incomplete_or_malformed_costs_fail(self):
        bad = [("GPT", {}), ("GPT", []), ("GPT", {"data": None}), ("GPT", openai_page("x")), ("GPT", openai_page(float("nan"))),
               ("GPT", openai_page(1, has_more=True, next_page=None)),
               ("GPT", {"data": {}, "has_more": False}), ("GPT", {"data": "", "has_more": False}),
               ("GPT", {"data": [{}], "has_more": False}), ("GPT", {"data": [{"results": {}}], "has_more": False}),
               ("GPT", openai_page("")), ("GPT", openai_page(False)), ("GPT", openai_page([])),
               ("GPT", {"data": [{"results": [{"amount": []}]}], "has_more": False}),
               ("GPT", {"data": [{"results": [{"amount": {"value": 2}}]}]}),
               ("GPT", {"data": [{"results": [{"amount": {"value": 2}}]}], "next_page": "more"}),
               ("GPT", openai_page(2, next_page="more")), ("GPT", openai_page(2, has_more=None)),
               ("GPT", openai_page(2, has_more="false")), ("GPT", openai_page(2, has_more=0)),
               ("GPT", openai_page(2, has_more=True)), ("GPT", openai_page(2, has_more=True, next_page="")),
               ("GPT", openai_page(2, has_more=True, next_page=2)),
               ("ANTHROPIC", {"data": [{"results": [{}]}], "has_more": False}), ("ANTHROPIC", anthropic_page(None)),
               ("ANTHROPIC", anthropic_page([])), ("ANTHROPIC", anthropic_page("Infinity"))]
        for tag, page in bad:
            with self.subTest(page=page), self.assertRaisesRegex(mod.AccountError, "응답 형식 오류"):
                self.cost(tag, page)
        # 뒤 페이지가 잘못돼도 앞 페이지 합계를 쓰지 않고, 같은 페이지를 되풀이해 더하지 않는다.
        more = openai_page(2, has_more=True, next_page="p")
        for second in ({"data": {}, "has_more": False}, {"data": []}, more):
            with self.subTest(second=second), self.assertRaisesRegex(mod.AccountError, "응답 형식 오류"):
                self.cost("GPT", more, second)
        endless = [openai_page(1, has_more=True, next_page=f"p{n}") for n in range(mod.MAX_PAGES)]
        with self.assertRaisesRegex(mod.AccountError, "끝까지"):
            self.cost("GPT", *endless)

    def test_openai_rows_without_amount_count_as_zero(self):
        self.assertEqual(self.cost("GPT", {"data": [{"results": []}, {"results": [{}, {"amount": {"value": None}}]}],
                                           "has_more": False, "next_page": None}), 0)

    def line(self, tag, value, **currency):
        item = {"amount": {"value": value, **currency}} if tag == "GPT" else {"amount": value, **currency}
        return {"data": [{"results": [item]}], "has_more": False}

    def test_valid_amounts_keep_their_value_and_unit(self):
        for tag, unit in (("GPT", 1), ("ANTHROPIC", 100)):
            for value in ("2.50", "0", "0.0000000000000000000123", "0E-6176", "1.5e2", "12", 12, 0.1, 1e-7, "1E+3"):
                for currency in ({}, {"currency": None}, {"currency": "usd"}, {"currency": "USD"}):
                    with self.subTest(tag=tag, value=value, currency=currency):
                        self.assertEqual(self.cost(tag, self.line(tag, value, **currency)), Fraction(str(value)) / unit)
            page = {"data": [{"results": self.line(tag, "5")["data"][0]["results"] + self.line(tag, "-2")["data"][0]["results"]}], "has_more": False}
            self.assertEqual(self.cost(tag, page), Fraction(3, unit))  # 조정 줄은 음수일 수 있다

    def test_foreign_currency_and_odd_numbers_fail(self):
        for tag in ("GPT", "ANTHROPIC"):
            for currency in ("eur", "", "usd ", "us", 840, ["usd"], False):
                with self.subTest(tag=tag, currency=currency), self.assertRaisesRegex(mod.AccountError, "^USD가 아닌 금액$"):
                    self.cost(tag, self.line(tag, "2", currency=currency))
            for value in ("1_2", " 2", "2 ", "2\n", "+2", ".5", "2.", "", "0x10", "1,000", "$2", "２", "٢", "nan", "sNaN", "inf", "-Infinity",
                          "1e999999999999999999999", float("inf"), float("nan"), True, [2], {"value": 2}):
                with self.subTest(tag=tag, value=repr(value)[:30]), self.assertRaisesRegex(mod.AccountError, "^응답 형식 오류$"):
                    self.cost(tag, self.line(tag, value))

    def pages(self, tag, *pages):
        """금액 목록들을 순서대로 이어지는 페이지로 만든다."""
        made = []
        for n, values in enumerate(pages):
            results = [self.line(tag, v)["data"][0]["results"][0] for v in values]
            last = n == len(pages) - 1
            made.append({"data": [{"results": results}], "has_more": not last, "next_page": None if last else f"p{n}"})
        return made

    def test_sum_is_exact_in_every_order(self):
        tiny = "1e-100"  # 지원하는 가장 작은 자리
        groups = {
            ("-2", "5"): "3", ("-4", "2", "5"): "3", ("1", "-1"): "0", ("1", tiny, "-1"): tiny, ("1", f"-{tiny}", "-1"): "음수",
            ("1e100", tiny, "-1e100"): tiny, ("1e100", f"-{tiny}", "-1e100"): "음수", ("5e13", "-5e13", "0.1"): "0.1",
            ("0.1", "0.2", "-0.3"): "0", ("2", "-5"): "음수", ("0E-6176", "0e999999999", "7"): "7",
            ("1", "-1e-101", "-1"): "자릿수", ("1", "1e-101", "-1"): "자릿수", ("1", "-1", "1e-999999999"): "자릿수",
            ("1", "-1", "1e999999999"): "자릿수", ("1", "-1", "1e101"): "자릿수",
        }
        for tag, unit in (("GPT", 1), ("ANTHROPIC", 100)):
            for group, expected in groups.items():
                for order in itertools.permutations(group):
                    for quote in (False, True):  # JSON 숫자와 문자열
                        values = [value if quote else mod.Decimal(value) for value in order]
                        for pages in ([values], [[value] for value in values]):
                            with self.subTest(tag=tag, order=order, quote=quote, pages=len(pages)):
                                if expected in ("음수", "자릿수"):
                                    with self.assertRaisesRegex(mod.AccountError, expected):
                                        self.cost(tag, *self.pages(tag, *pages))
                                else:
                                    self.assertEqual(self.cost(tag, *self.pages(tag, *pages)), Fraction(expected) / unit)

    def test_limit_is_the_same_for_numbers_and_strings(self):
        over, digits = "금액이 한도를 넘음", "금액의 자릿수가 지원 범위를 벗어남"
        cases = [("999999999.99", None), ("1000000000", None), ("1e9", None), ("1000000000.0000000001", None),  # 전송할 실수는 1e9
                 ("1000000000.000001", over), ("1000000000.01", over), ("90071992547409.911", over), ("5e13", over), ("1e50", over),
                 ("1e500", digits), ("-1e500", digits), ("1e-500", digits), ("1" * 5000, digits)]
        replies = []
        server = Server(self, lambda path: (200, {}, replies[-1]))
        for text, reason in cases:
            cents = f"{text}e2" if "e" not in text else text.replace("e9", "e11").replace("e13", "e15")
            for tag, value in (("GPT", text), ("ANTHROPIC", cents)):
                for raw in (value, f'"{value}"'):  # 같은 원문을 JSON 숫자와 문자열로
                    replies.append('{"data":[{"results":[{"amount":%s}]}],"has_more":false}' % ('{"value":%s}' % raw if tag == "GPT" else raw))
                    with self.subTest(tag=tag, raw=raw[:40]), patch.object(mod, "http_get_json", lambda url, headers: REAL_HTTP(server.url, headers)):
                        if reason:
                            with self.assertRaisesRegex(mod.AccountError, f"^{reason}$"):
                                mod.cost_of(tag, "key", "2026-01-01")
                        else:
                            self.assertEqual(mod.cost_of(tag, "key", "2026-01-01"), Fraction(text))


class HttpTests(unittest.TestCase):
    def test_redirect_does_not_forward_the_key(self):
        other = Server(self, lambda path: (200, {}, "{}"))
        first = Server(self, lambda path: (302, {"location": other.url + "/steal"}, ""))
        with self.assertRaisesRegex(mod.AccountError, "HTTP 302"):
            mod.http_get_json(first.url, {"Authorization": f"Bearer {OPENAI}"})
        self.assertEqual(len(first.requests), 1)
        self.assertEqual(other.requests, [])

    def test_errors_do_not_carry_response_text(self):
        for code, payload in ((401, OPENAI), (500, OPENAI), (200, OPENAI)):
            server = Server(self, lambda path, reply=(code, {}, payload): reply)
            with self.assertRaises(mod.AccountError) as caught:
                mod.http_get_json(server.url, {"x-api-key": ANTHROPIC})
            self.assertNotIn("sk-", str(caught.exception))
            self.assertEqual(len(server.requests), 1)

    def test_numbers_keep_their_source_digits(self):
        # 정수도 int로 바꾸지 않는다. 자릿수가 아주 많으면 변환이 느리거나(3.9) 거절돼(3.11+) 문자열과 결과가 달라진다.
        server = Server(self, lambda path: (200, {}, "[12, 0.10]"))
        self.assertEqual([repr(n) for n in mod.http_get_json(server.url, {})], ["Decimal('12')", "Decimal('0.10')"])

    def test_network_error_retries_once(self):
        ok = io.BytesIO(b'{"ok": true}')
        ok.status = 200
        for replies, calls in (([TimeoutError(), ok], 2), ([urllib.error.URLError("down")] * 2, 2)):
            opener = unittest.mock.Mock()
            opener.open.side_effect = replies
            with patch.object(mod.urllib.request, "build_opener", return_value=opener), patch.object(mod.time, "sleep"):
                if replies[-1] is ok:
                    self.assertEqual(mod.http_get_json("https://example.test", {}), {"ok": True})
                else:
                    with self.assertRaisesRegex(mod.AccountError, "네트워크"):
                        mod.http_get_json("https://example.test", {})
            self.assertEqual(opener.open.call_count, calls)


if __name__ == "__main__":
    unittest.main()
