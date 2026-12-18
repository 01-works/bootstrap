#!/usr/bin/env python3
"""가짜 키·CLI·서버로 api-credits.py를 검증한다. 실제 Infisical·키체인·API·workspace에 접근하지 않는다."""
import contextlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error


SCRIPT = Path(__file__).with_name("api-credits.py")
spec = importlib.util.spec_from_file_location("api_credits", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 접두사를 나눠 비밀값 검사(gitleaks)에 걸리지 않게 한다.
OPENAI = "sk-" + "admin-" + "fixture-openai-0001"
ANTHROPIC = "sk-" + "ant-admin01-" + "fixture-anthropic-0002"
LISTING = {"GPT_ADMIN_KEY_A": OPENAI, "ANTHROPIC_ADMIN_KEY_B": ANTHROPIC}
READ_ONLY = [["profile", "current"], ["login", "status"], ["secrets-manager", "projects", "get"], ["secrets", "--profile"]]

# 받은 인자를 남기고, LISTING_MODE에 따라 목록 조회만 실패시키는 가짜 infisical.
FAKE_INFISICAL = f"""#!{sys.executable}
import json, os, sys
home = os.environ['HOME']
with open(home + '/infisical.log', 'a') as log:
    log.write(json.dumps({{'args': sys.argv[1:], 'token': 'INFISICAL_TOKEN' in os.environ}}) + '\\n')
if sys.argv[1] == 'profile':
    print('fixture-profile')
elif sys.argv[1] == 'secrets':
    sys.stdout.write(open(home + '/listing').read())
    sys.stderr.write(open(home + '/listing-err').read())
    sys.exit(int(open(home + '/listing-code').read()))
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

        server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        test.addCleanup(server.server_close)
        test.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"


class SyncTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.ws_reply = {"ok": True, "data": {"count": 2}}
        self.ws = Server(self, lambda path: (200, {"content-type": "application/json"}, json.dumps(self.ws_reply)))
        (self.home / "bin").mkdir()
        (self.home / ".config/ws").mkdir(parents=True)
        (self.home / ".config/ws/url").write_text(self.ws.url)
        self.executable("infisical", FAKE_INFISICAL)
        self.executable("cloudflared", "#!/bin/sh\nprintf test-token\n")
        os.symlink(shutil.which("node"), self.home / "bin/node")
        self.listing(LISTING)

    def executable(self, name, text):
        path = self.home / "bin" / name
        path.write_text(text)
        path.chmod(0o755)

    def listing(self, secrets, code=0, stderr=""):
        text = secrets if isinstance(secrets, str) else json.dumps(
            [{"secretKey": k, "secretValue": v} for k, v in secrets.items()])
        (self.home / "listing").write_text(text)
        (self.home / "listing-err").write_text(stderr)
        (self.home / "listing-code").write_text(str(code))

    def run_main(self, *argv, openai=None, anthropic=None):
        """실제 main을 돌린다. 바꾸는 것은 API 응답뿐이고 가짜 infisical과 실제 ws.mjs를 자식 프로세스로 실행한다."""
        self.api_urls = []

        def api(url, headers):
            self.api_urls.append(url)
            reply = openai if "api.openai.com" in url else anthropic
            reply = reply.pop(0) if isinstance(reply, list) else reply
            if isinstance(reply, Exception):
                raise reply
            return reply

        env = {"HOME": str(self.home), "PATH": f"{self.home}/bin:/usr/bin:/bin", "INFISICAL_TOKEN": "stale"}
        out = io.StringIO()
        with patch.dict(os.environ, env, clear=True), patch.object(mod, "http_get_json", api), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = mod.main(list(argv))
        text = out.getvalue()
        log = self.home / "infisical.log"
        calls = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
        # 모든 시험에 공통: 키 원문·일부가 출력·전송·명령 인자에 없고 Infisical에는 읽기 명령만 보낸다.
        for leaked in (text, json.dumps(self.ws.requests), json.dumps(calls)):
            for part in ("sk-", "fixture-openai", "fixture-anthropic"):
                self.assertNotIn(part, leaked)
        for call in calls:
            self.assertTrue(any(call["args"][:len(c)] == c for c in READ_ONLY), call)
            self.assertFalse(call["token"])
        return code, text

    def pushed(self):
        return [json.loads(r["body"]) for r in self.ws.requests]

    def test_push_sends_costs_through_ws(self):
        self.listing({**LISTING, "OTHER": "x", "CREDIT_META": json.dumps(
            {"ANTHROPIC_ADMIN_KEY_B": {"budget": "300", "since": "2026-02-01"}})})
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
        good = json.dumps([{"secretKey": k, "secretValue": v} for k, v in LISTING.items()])
        cases = {
            "명령 실패": (good, 1, OPENAI),
            "오프라인 백업": (good, 0, "Unable to fetch the latest secret(s) due to connection error, serving secrets from last successful fetch"),
            "깨진 JSON": (good[:-5], 0, ""),
            "빈 출력": ("", 0, ""),
            "null": ("null", 0, ""),
            "객체": (json.dumps({"error": OPENAI}), 0, ""),
            "값 없는 항목": (json.dumps([{"secretKey": "GPT_ADMIN_KEY_A"}]), 0, ""),
            "문자열이 아닌 값": (json.dumps([{"secretKey": "GPT_ADMIN_KEY_A", "secretValue": None}]), 0, ""),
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

    def test_bad_meta_stops_instead_of_using_defaults(self):
        metas = ["{", "[]", *(json.dumps({"GPT_ADMIN_KEY_A": entry}) for entry in (
            None, {"budget": OPENAI}, {"budget": "NaN"}, {"budget": -1}, {"since": OPENAI}, {"since": "2026-02-30"}))]
        for meta in metas:
            with self.subTest(meta=metas.index(meta)):
                self.listing({**LISTING, "CREDIT_META": meta})
                code, text = self.run_main("push")
                self.assertEqual(code, 1)
                self.assertIn("CREDIT_META", text)
                self.assertEqual((self.api_urls, self.pushed()), ([], []))

    def test_partial_failure_is_marked_and_reported(self):
        # 형식이 틀린 키는 목록에서 조용히 빠지지 않고 오류로 남으며, 어느 API에도 보내지 않는다.
        self.listing({**LISTING, "GPT_ADMIN_KEY_C": ANTHROPIC})
        code, text = self.run_main("push", openai=openai_page(10), anthropic=mod.AccountError("조회 거절 (HTTP 401)"))
        self.assertEqual(code, 2, text)
        self.assertIn("조회 실패 2개", text)
        rows = {a["secretName"]: a for a in self.pushed()[0]["snapshot"]["accounts"]}
        self.assertEqual(rows["GPT_ADMIN_KEY_A"]["remainingUsd"], 190.0)
        self.assertEqual(rows["ANTHROPIC_ADMIN_KEY_B"]["error"], "조회 거절 (HTTP 401)")
        self.assertEqual(rows["GPT_ADMIN_KEY_C"]["error"], "Admin Key 형식이 아님")
        self.assertIsNone(rows["GPT_ADMIN_KEY_C"]["usedUsd"])
        self.assertEqual(len(self.api_urls), 2)

    def test_total_failure_keeps_last_snapshot(self):
        down = mod.AccountError("네트워크 오류 또는 시간 초과")
        code, text = self.run_main("push", openai=down, anthropic=down)
        self.assertEqual(code, 1)
        self.assertIn("올리지 않았습니다", text)
        self.assertEqual(self.pushed(), [])

    def test_ws_failures_are_reported(self):
        self.ws_reply = {"ok": False, "message": "거절"}
        code, text = self.run_main("push", openai=openai_page(1), anthropic=anthropic_page("1"))
        self.assertEqual(code, 1)
        self.assertIn("거절", text)
        self.executable("cloudflared", "#!/bin/sh\nexit 1\n")
        code, text = self.run_main("push", openai=openai_page(1), anthropic=anthropic_page("1"))
        self.assertEqual(code, 1)
        self.assertIn("로그인이 필요합니다", text)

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
               ("GPT", openai_page(-5)), ("GPT", openai_page(1, has_more=True, next_page=None)),
               ("ANTHROPIC", {"data": [{"results": [{}]}]}), ("ANTHROPIC", anthropic_page("Infinity"))]
        for tag, page in bad:
            with self.subTest(page=page), self.assertRaisesRegex(mod.AccountError, "응답 형식 오류"):
                self.cost(tag, page)
        endless = [openai_page(1, has_more=True, next_page="p")] * mod.MAX_PAGES
        with self.assertRaisesRegex(mod.AccountError, "끝까지"):
            self.cost("GPT", *endless)

    def test_openai_rows_without_amount_count_as_zero(self):
        self.assertEqual(self.cost("GPT", {"data": [{"results": []}, {"results": [{}, {"amount": {"value": None}}]}]}), 0)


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

    def test_network_error_retries_once(self):
        ok = io.BytesIO(b'{"ok": true}')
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
