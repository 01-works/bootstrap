#!/usr/bin/env python3
"""실제 Infisical·네트워크 없이 api-credits.py의 등록 파싱과 비용 조회를 검증한다."""
import contextlib
from decimal import Decimal
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import unittest
import urllib.error
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("api_credits", Path(__file__).with_name("api-credits.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

OPENAI_KEY = "sk-admin-fixtureOpenAiKey1234567890"
ANTHROPIC_KEY = "sk-ant-admin01-fixtureAnthropicKey1234567890"


class ParseTests(unittest.TestCase):
    def test_parse_flexible_formats(self):
        cases = [
            (f"office {OPENAI_KEY}", "GPT_ADMIN_KEY_OFFICE", "openai", None, None),
            (f"k={ANTHROPIC_KEY}", "ANTHROPIC_ADMIN_KEY_K", "anthropic", None, None),
            (f'GPT_ADMIN_KEY_MY_ACCT: "{OPENAI_KEY}" $150.50 2026-03-01', "GPT_ADMIN_KEY_MY_ACCT", "openai", Decimal("150.50"), "2026-03-01"),
            (f"ANTHROPIC_API_KEY_TEAM, {ANTHROPIC_KEY} 2026-02-15 200", "ANTHROPIC_ADMIN_KEY_TEAM", "anthropic", Decimal("200"), "2026-02-15"),
        ]
        for line, expected_name, expected_provider, expected_budget, expected_since in cases:
            parsed = mod.parse_register_line(line)
            self.assertEqual(parsed["secret_name"], expected_name)
            self.assertEqual(parsed["provider"], expected_provider)
            self.assertEqual(parsed["budget"], expected_budget)
            self.assertEqual(parsed["since"], expected_since)

    def test_rejects_regular_api_key(self):
        with self.assertRaisesRegex(ValueError, "Admin Key"):
            mod.parse_register_line("OFFICE sk-proj-regularKeyNotAdmin123456")
        with self.assertRaisesRegex(ValueError, "Admin Key"):
            mod.parse_register_line("OFFICE sk-ant-api03-regularKeyNotAdmin123456")

    def test_rejects_mismatched_provider_prefix(self):
        with self.assertRaisesRegex(ValueError, "맞지 않습니다"):
            mod.parse_register_line(f"ANTHROPIC_ADMIN_KEY_X {OPENAI_KEY}")

    def test_prompts_label_when_missing(self):
        parsed = mod.parse_register_line(OPENAI_KEY, prompt_label=lambda provider, masked: "personal")
        self.assertEqual(parsed["secret_name"], "GPT_ADMIN_KEY_PERSONAL")


class CliTests(unittest.TestCase):
    def run_cli(self, argv, stdin_text="", listing=None, http_map=None):
        output = io.StringIO()
        saved_env_files = []
        created_folders = []
        listing = {} if listing is None else listing
        http_map = {} if http_map is None else http_map

        def fake_run(command, **kwargs):
            if command[1:3] == ["profile", "current"]:
                return subprocess.CompletedProcess(command, 0, stdout="fixture-profile\n")
            if command[1:3] == ["login", "status"]:
                return subprocess.CompletedProcess(command, 0)
            if command[1:4] == ["secrets-manager", "projects", "get"]:
                return subprocess.CompletedProcess(command, 0)
            if command[1:4] == ["secrets", "folders", "create"]:
                created_folders.append(command)
                return subprocess.CompletedProcess(command, 0)
            if command[1:3] == ["secrets", "set"]:
                file_idx = command.index("--file") + 1
                tmp_path = Path(command[file_idx])
                mode = os.stat(tmp_path).st_mode & 0o777
                saved_env_files.append((tmp_path, mode, tmp_path.read_text(encoding="utf-8")))
                return subprocess.CompletedProcess(command, 0)
            if command[1:3] == ["secrets", "--profile"]:
                return subprocess.CompletedProcess(
                    command, 0,
                    stdout=json.dumps([{"secretKey": k, "secretValue": v} for k, v in listing.items()]),
                )
            raise AssertionError(f"unexpected command: {command}")

        def fake_http(url, headers, timeout=15):
            for pattern, response in http_map.items():
                if pattern in url:
                    if isinstance(response, Exception):
                        raise response
                    return response
            raise AssertionError(f"unexpected url: {url}")

        fake_stdin = io.StringIO(stdin_text)
        fake_stdin.isatty = lambda: False

        with patch.object(mod.shutil, "which", return_value="/fake/infisical"), \
             patch.object(mod.subprocess, "run", side_effect=fake_run), \
             patch.object(mod, "http_get_json", side_effect=fake_http), \
             patch("sys.stdin", fake_stdin), \
             contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = mod.main(argv)

        text = output.getvalue()
        self.assertNotIn(OPENAI_KEY, text)
        self.assertNotIn(ANTHROPIC_KEY, text)
        for tmp_path, mode, _ in saved_env_files:
            self.assertEqual(mode, 0o600)
            self.assertFalse(tmp_path.exists(), "임시 .env 파일이 정리되어야 한다")
        return code, text, saved_env_files, created_folders

    def test_register_writes_0600_dotenv_and_merges_meta(self):
        paste = "\n".join([
            "# comment",
            f"OFFICE {OPENAI_KEY}",
            f"K={ANTHROPIC_KEY} 300 2026-02-01",
            "BAD sk-proj-regularKeyNotAdmin123456",
        ])
        code, text, saved, folders = self.run_cli(
            ["register"],
            stdin_text=paste,
            listing={"CREDIT_META": json.dumps({"GPT_ADMIN_KEY_OLD": {"budget": "100"}})},
        )
        self.assertEqual(code, 0, text)
        self.assertEqual(len(folders), 1)
        self.assertEqual(len(saved), 1)
        content = saved[0][2]
        self.assertIn(f'GPT_ADMIN_KEY_OFFICE="{OPENAI_KEY}"', content)
        self.assertIn(f'ANTHROPIC_ADMIN_KEY_K="{ANTHROPIC_KEY}"', content)
        self.assertIn("CREDIT_META=", content)
        self.assertIn("GPT_ADMIN_KEY_OLD", content)
        self.assertIn("ANTHROPIC_ADMIN_KEY_K", content)
        self.assertIn("건너뜀", text)

    def test_check_paginates_and_converts_anthropic_cents(self):
        listing = {
            "GPT_ADMIN_KEY_OFFICE": OPENAI_KEY,
            "ANTHROPIC_ADMIN_KEY_K": ANTHROPIC_KEY,
            "CREDIT_META": json.dumps({"ANTHROPIC_ADMIN_KEY_K": {"budget": "200", "since": "2026-02-01"}}),
        }
        http_map = {
            "api.openai.com/v1/organization/costs?start_time=": {
                "data": [{"results": [{"amount": {"value": 12.5}}]}],
                "has_more": True,
                "next_page": "p2",
            },
            "api.anthropic.com/v1/organizations/cost_report": {
                "data": [{"results": [{"amount": "19525.000000"}]}],
                "has_more": False,
                "next_page": None,
            },
        }
        # OpenAI 2페이지 응답을 별도로 처리하기 위해 URL 매칭 순서 조정
        http_map_ordered = {
            "page=p2": {
                "data": [{"results": [{"amount": {"value": 7.5}}]}],
                "has_more": False,
                "next_page": None,
            },
            **http_map,
        }
        code, text, _, _ = self.run_cli(["--json"], listing=listing, http_map=http_map_ordered)
        self.assertEqual(code, 0, text)
        snapshot = json.loads(text)
        by_name = {r["secretName"]: r for r in snapshot["accounts"]}
        self.assertEqual(by_name["GPT_ADMIN_KEY_OFFICE"]["usedUsd"], 20.0)
        self.assertEqual(by_name["GPT_ADMIN_KEY_OFFICE"]["remainingUsd"], 180.0)
        self.assertEqual(by_name["GPT_ADMIN_KEY_OFFICE"]["status"], "OK")
        self.assertEqual(by_name["ANTHROPIC_ADMIN_KEY_K"]["usedUsd"], 195.25)
        self.assertEqual(by_name["ANTHROPIC_ADMIN_KEY_K"]["remainingUsd"], 4.75)
        self.assertEqual(by_name["ANTHROPIC_ADMIN_KEY_K"]["status"], "잔액 적음")
        self.assertEqual(snapshot["totalRemainingUsd"], 184.75)

    def test_check_handles_api_error_as_zero_remaining(self):
        listing = {"GPT_ADMIN_KEY_OFFICE": OPENAI_KEY}
        http_map = {"api.openai.com": RuntimeError("인증/권한 오류 (HTTP 401)")}
        code, text, _, _ = self.run_cli(["check", "--json"], listing=listing, http_map=http_map)
        self.assertEqual(code, 2)
        snapshot = json.loads(text)
        row = snapshot["accounts"][0]
        self.assertEqual(row["remainingUsd"], 0.0)
        self.assertIsNone(row["usedUsd"])
        self.assertIn("인증/권한 오류 (HTTP 401)", row["status"])
        self.assertEqual(snapshot["totalRemainingUsd"], 0.0)

    def test_top_level_budget_flag_survives_subcommand(self):
        listing = {"GPT_ADMIN_KEY_OFFICE": OPENAI_KEY}
        http_map = {"api.openai.com": {"data": [{"results": [{"amount": {"value": 50}}]}], "has_more": False}}
        code, text, _, _ = self.run_cli(["--budget", "300", "check", "--json"], listing=listing, http_map=http_map)
        self.assertEqual(code, 0, text)
        snapshot = json.loads(text)
        self.assertEqual(snapshot["accounts"][0]["budgetUsd"], 300.0)
        self.assertEqual(snapshot["accounts"][0]["remainingUsd"], 250.0)

    def test_push_subcommand_invokes_ws_credits_sync(self):
        listing = {"GPT_ADMIN_KEY_OFFICE": OPENAI_KEY}
        http_map = {"api.openai.com": {"data": [{"results": [{"amount": {"value": 25}}]}], "has_more": False}}
        pushed = []
        with patch.object(mod, "push_to_workspace", side_effect=lambda snap: pushed.append(snap) or "{}"):
            code, text, _, _ = self.run_cli(["push"], listing=listing, http_map=http_map)
        self.assertEqual(code, 0, text)
        self.assertEqual(len(pushed), 1)
        self.assertEqual(pushed[0]["totalRemainingUsd"], 175.0)
        self.assertIn("workspace(설정 › AI › 사용량)에 현황을 반영했습니다.", text)


class GuidedRegisterTests(unittest.TestCase):
    def test_discover_groups_openai_then_anthropic_and_skips_registered(self):
        ai = {
            "ANTHROPIC_API_KEY_K": "sk-ant-api03-111111111111",
            "GPT_API_KEY_OFFICE": "sk-proj-111111111111",
            "GPT_API_KEY_K": "sk-proj-222222222222",
            "OPENROUTER_API_KEY": "sk-or-111111111111",
        }
        admin = {"GPT_ADMIN_KEY_K": OPENAI_KEY}
        todo, already = mod.discover_ai_accounts(ai, admin, include_existing=False)
        self.assertEqual([x["secret_name"] for x in already], ["GPT_ADMIN_KEY_K"])
        self.assertEqual([x["secret_name"] for x in todo], ["GPT_ADMIN_KEY_OFFICE", "ANTHROPIC_ADMIN_KEY_K"])

        todo_all, _ = mod.discover_ai_accounts(ai, admin, include_existing=True)
        self.assertEqual(
            [x["secret_name"] for x in todo_all],
            ["GPT_ADMIN_KEY_K", "GPT_ADMIN_KEY_OFFICE", "ANTHROPIC_ADMIN_KEY_K"],
        )

    def test_guided_flow_reprompts_wrong_key_saves_each_and_quits_cleanly(self):
        ai_secrets = {
            "GPT_API_KEY_OFFICE": "sk-proj-111111111111",
            "ANTHROPIC_API_KEY_K": "sk-ant-api03-111111111111",
            "ANTHROPIC_API_KEY_Y": "sk-ant-api03-222222222222",
        }
        admin_secrets = {}
        saved_payloads = []

        def fake_run(command, **kwargs):
            if command[1:3] == ["profile", "current"]:
                return subprocess.CompletedProcess(command, 0, stdout="fixture-profile\n")
            if command[1:3] == ["login", "status"]:
                return subprocess.CompletedProcess(command, 0)
            if command[1:4] == ["secrets-manager", "projects", "get"]:
                return subprocess.CompletedProcess(command, 0)
            if command[1:4] == ["secrets", "folders", "create"]:
                return subprocess.CompletedProcess(command, 0)
            if command[1:3] == ["secrets", "set"]:
                tmp_path = Path(command[command.index("--file") + 1])
                saved_payloads.append(tmp_path.read_text(encoding="utf-8"))
                return subprocess.CompletedProcess(command, 0)
            if command[1:3] == ["secrets", "--profile"]:
                path = command[command.index("--path") + 1]
                src = ai_secrets if path == "/ai" else admin_secrets
                return subprocess.CompletedProcess(
                    command, 0,
                    stdout=json.dumps([{"secretKey": k, "secretValue": v} for k, v in src.items()]),
                )
            raise AssertionError(f"unexpected command: {command}")

        # 1) OFFICE: 잘못된 일반 키 -> 잘못된 Anthropic 키 -> 정상 OpenAI 키
        # 2) K: Enter(건너뛰기)
        # 3) Y: q(종료)
        responses = iter([
            "sk-proj-regularKeyNotAdmin123456",
            ANTHROPIC_KEY,
            OPENAI_KEY,
            "",
            "q",
        ])
        output = io.StringIO()
        fake_stdin = io.StringIO()
        fake_stdin.isatty = lambda: True

        with patch.object(mod.shutil, "which", return_value="/fake/infisical"), \
             patch.object(mod.subprocess, "run", side_effect=fake_run), \
             patch.object(mod.getpass, "getpass", side_effect=lambda prompt="": next(responses)), \
             patch("sys.stdin", fake_stdin), \
             contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = mod.main(["register"])

        text = output.getvalue()
        self.assertEqual(code, 0, text)
        self.assertNotIn(OPENAI_KEY, text)
        self.assertNotIn(ANTHROPIC_KEY, text)
        self.assertIn("일반 API 키입니다", text)
        self.assertIn("지금은 OpenAI(OFFICE) 차례입니다", text)
        self.assertIn("저장 완료: GPT_ADMIN_KEY_OFFICE", text)
        self.assertIn("건너뜀", text)
        self.assertIn("종료했습니다. (저장 완료: 1개)", text)
        self.assertEqual(len(saved_payloads), 1)
        self.assertIn(f'GPT_ADMIN_KEY_OFFICE="{OPENAI_KEY}"', saved_payloads[0])

    def test_register_api_discovers_missing_zerosub_and_rejects_admin_key(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "state.json"
            state_path.write_text(json.dumps({
                "accounts": [
                    {"id": "codex-1", "label": "office", "email": "office@01.works", "disabled": False},
                    {"id": "codex-2", "label": "hi", "email": "hi@01.works", "disabled": False},
                    {"id": "codex-3", "label": "y", "email": "y@01.works", "disabled": True},
                    {"id": "claude-1", "label": "hi", "email": "hi@01.works", "disabled": False},
                ],
            }), encoding="utf-8")

            ai_secrets = {
                "GPT_API_KEY_OFFICE": "sk-proj-aaaaaaaaaaaa",
                "ANTHROPIC_API_KEY_HI": "sk-ant-api03-aaaaaaaaaaaa",
            }
            saved = []

            def fake_run(command, **kwargs):
                if command[1:3] == ["profile", "current"]:
                    return subprocess.CompletedProcess(command, 0, stdout="fixture-profile\n")
                if command[1:3] == ["login", "status"]:
                    return subprocess.CompletedProcess(command, 0)
                if command[1:4] == ["secrets-manager", "projects", "get"]:
                    return subprocess.CompletedProcess(command, 0)
                if command[1:4] == ["secrets", "folders", "create"]:
                    return subprocess.CompletedProcess(command, 0)
                if command[1:3] == ["secrets", "set"]:
                    saved.append(Path(command[command.index("--file") + 1]).read_text(encoding="utf-8"))
                    return subprocess.CompletedProcess(command, 0)
                if command[1:3] == ["secrets", "--profile"]:
                    return subprocess.CompletedProcess(
                        command, 0,
                        stdout=json.dumps([{"secretKey": k, "secretValue": v} for k, v in ai_secrets.items()]),
                    )
                raise AssertionError(f"unexpected command: {command}")

            good_api = "sk-proj-bbbbbbbbbbbb"
            responses = iter([OPENAI_KEY, good_api])
            output = io.StringIO()
            with patch.object(mod.shutil, "which", return_value="/fake/infisical"), \
                 patch.object(mod.subprocess, "run", side_effect=fake_run), \
                 patch.object(mod.getpass, "getpass", side_effect=lambda prompt="": next(responses)), \
                 contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                code = mod.main(["register-api", "--zerosub-state", str(state_path)])

            text = output.getvalue()
            self.assertEqual(code, 0, text)
            self.assertNotIn(good_api, text)
            self.assertIn("Admin Key입니다", text)
            self.assertIn("저장 완료: GPT_API_KEY_HI", text)
            self.assertEqual(len(saved), 1)
            self.assertIn(f'GPT_API_KEY_HI="{good_api}"', saved[0])

    def test_http_get_json_retries_once_on_timeout(self):
        class FakeResp:
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def read(self):
                return b'{"ok": true}'

        calls = {"count": 0}
        def fake_urlopen(req, timeout=30):
            calls["count"] += 1
            if calls["count"] == 1:
                raise TimeoutError("timed out")
            return FakeResp()

        with patch.object(mod.urllib.request, "urlopen", side_effect=fake_urlopen), \
             patch.object(mod.time, "sleep") as mock_sleep:
            data = mod.http_get_json("https://example.test/costs", {}, timeout=5, retries=1, retry_delay=1)

        self.assertEqual(data, {"ok": True})
        self.assertEqual(calls["count"], 2)
        mock_sleep.assert_called_once_with(1)


if __name__ == "__main__":
    unittest.main()
