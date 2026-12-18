#!/usr/bin/env python3
"""실제 키·홈 없이 Pi 키 등록을 검증한다."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('api_key', Path(__file__).with_name('pi-api-key.py'))
api_key = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api_key)


class PiKeyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        self.pi_dir = self.home / 'pi-agent'
        self.pi_auth = self.pi_dir / 'auth.json'
        env = patch.dict(api_key.os.environ, {'PI_CODING_AGENT_DIR': str(self.pi_dir)})
        env.start()
        self.addCleanup(env.stop)

    def run_script(self, args, secret, lookup_code=0, missing=(), pi_check=0):
        output = io.StringIO()
        def run(command, **kwargs):
            if command[1:3] == ['auth', 'check']:
                # 정수는 종료 코드, 'timeout'·'oserror'는 그 예외, 함수는 실행 중 할 일(그 뒤 실패로 끝남).
                if pi_check == 'timeout':
                    raise subprocess.TimeoutExpired(command, kwargs.get('timeout'))
                if pi_check == 'oserror':
                    raise FileNotFoundError(command[0])
                if callable(pi_check):
                    pi_check()
                    return subprocess.CompletedProcess(command, 1)
                return subprocess.CompletedProcess(command, pi_check)
            if command[1:3] == ['profile', 'current']:
                return subprocess.CompletedProcess(command, 0, stdout='fixture-profile')
            if command[1:3] == ['secrets', 'get']:
                return subprocess.CompletedProcess(command, lookup_code, stdout=f'{secret}\n')
            self.fail(f'예상하지 않은 명령: {command[:3]}')  # Paseo를 포함해 다른 명령은 부르지 않는다

        # 예외로 끝나도 출력을 남기고 키가 섞이지 않았는지 본다.
        try:
            with patch('sys.argv', ['script', *args]), \
                 patch.object(api_key.shutil, 'which', side_effect=lambda name: None if name in missing else f'/fake/{name}'), \
                 patch.object(api_key.subprocess, 'run', side_effect=run) as calls, \
                 contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                result = api_key.main()
        finally:
            self.output = output.getvalue()
            self.assertNotIn('sk-fixture-', self.output)
            self.assertNotIn('sk-or-', self.output)
        return result, calls

    def openrouter(self, **kwargs):
        """--openrouter를 OpenRouter 키와 함께 실행한다. 실패는 ValueError로 끝난다(스크립트는 종료 코드 1)."""
        return self.run_script(args=('--openrouter',), **({'secret': 'sk-or-fixture-key'} | kwargs))

    def assert_pi_key(self, other=None):
        self.assertEqual(json.loads(self.pi_auth.read_text()), (other or {}) | {'openrouter': {'type': 'api_key', 'key': 'sk-or-fixture-key'}})
        self.assertEqual(self.pi_auth.stat().st_mode & 0o777, 0o600)

    def pi_file(self):
        return self.pi_auth.read_bytes() if self.pi_auth.exists() else None

    def test_openrouter_registers_key_without_exposing_it(self):
        self.pi_dir.mkdir()
        other = {'anthropic': {'type': 'api_key', 'key': 'other-fixture'}}
        self.pi_auth.write_text(json.dumps(other))
        # 환경변수 키만으로 pi auth check가 ready가 되지 않게, 확인 명령의 환경에서는 뺀다.
        with patch.dict(api_key.os.environ, {'OPENROUTER_API_KEY': 'sk-or-env-fixture'}):
            result, run = self.openrouter()
        self.assertEqual(result, 0)
        self.assert_pi_key(other)
        commands = [c.args[0] for c in run.call_args_list]
        self.assertNotIn('sk-or-', repr(commands))
        check = next(c for c in run.call_args_list if c.args[0] == ['/fake/pi', 'auth', 'check', '--provider', 'openrouter'])
        self.assertNotIn('OPENROUTER_API_KEY', check.kwargs['env'])
        self.assertEqual(check.kwargs['env'].get('PI_CODING_AGENT_DIR'), str(self.pi_dir), '다른 환경은 그대로 넘긴다')
        self.assertIn('Pi에 등록했습니다', self.output)

    def test_openrouter_already_in_pi_skips_infisical(self):
        self.pi_dir.mkdir()
        self.pi_auth.write_text('{"openrouter": {"type": "api_key", "key": "existing"}}')
        before = self.pi_auth.read_bytes()
        result, run = self.openrouter()
        self.assertEqual(result, 0)
        self.assertFalse(any(c.args[0][1:3] == ['secrets', 'get'] for c in run.call_args_list))
        self.assertEqual(self.pi_auth.read_bytes(), before)
        self.assertIn('pi auth logout openrouter', self.output)

    def test_openrouter_stops_before_infisical_when_pi_unusable(self):
        # Pi 없음, Pi 경로 해석 실패, 깨지거나 지나치게 깊은 auth.json. 파일은 바꾸지 않는다.
        self.pi_dir.mkdir()
        cases = (('missing', None, {}, {'missing': ('pi',)}, 'Pi 없음'),
                 ('dir', None, {'PI_CODING_AGENT_DIR': '~nosuchuser-fixture/agent'}, {}, '경로'),
                 ('broken', b'{"anthropic": ', {}, {}, '읽을 수 없습니다'),
                 ('nested', b'[' * 100000, {}, {}, '읽을 수 없습니다'))
        for case, existing, env, kwargs, message in cases:
            with self.subTest(case=case), patch.dict(api_key.os.environ, env):
                self.pi_auth.unlink(missing_ok=True)
                if existing:
                    self.pi_auth.write_bytes(existing)
                with self.assertRaisesRegex(ValueError, message):
                    self.openrouter(**kwargs)
                self.assertEqual(self.pi_file(), existing)

    def test_openrouter_key_failure_leaves_pi_untouched(self):
        for error in ({'lookup_code': 1}, {'secret': 'sk-not-openrouter'}, {'missing': ('infisical',)}):
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, 'Infisical'):
                self.openrouter(**error)
            self.assertFalse(self.pi_auth.exists())

    def test_openrouter_exits_1_with_message(self):
        # 실제 실행: 실패는 종료 코드 1과 stderr 안내로 끝난다(Pi가 PATH에 없는 기기).
        empty = self.home / 'empty-bin'
        empty.mkdir()
        script = Path(api_key.__file__)
        done = subprocess.run([sys.executable, '-I', str(script), '--openrouter'], capture_output=True, text=True, timeout=30,
                              env={'PATH': str(empty), 'HOME': str(self.home), 'PI_CODING_AGENT_DIR': str(self.pi_dir)})
        self.assertEqual(done.returncode, 1)
        self.assertIn('Pi 없음', done.stderr)

    def test_openrouter_pi_check_failure_restores_pi_auth(self):
        # 확인이 ready가 아니거나 시간 초과·실행 실패로 끝나도 같은 복원 경로를 탄다. 기존 파일이 없으면 지운다.
        self.pi_dir.mkdir()
        for existing in (None, b'{"anthropic": {"type": "api_key", "key": "other-fixture"}}'):
            for pi_check in (1, 'timeout', 'oserror'):
                with self.subTest(existing=existing, pi_check=pi_check):
                    self.pi_auth.unlink(missing_ok=True)
                    if existing:
                        self.pi_auth.write_bytes(existing)
                    with self.assertRaisesRegex(ValueError, '되돌렸습니다'):
                        self.openrouter(pi_check=pi_check)
                    self.assertEqual(self.pi_file(), existing)

    def test_openrouter_pi_check_failure_keeps_auth_changed_meanwhile(self):
        # 확인하는 사이 다른 곳에서 바꾸거나 지웠으면 되돌리지 않는다.
        changed = b'{"openrouter": {"type": "api_key", "key": "changed-fixture"}}'
        for name, meanwhile, after in (('changed', lambda: self.pi_auth.write_bytes(changed), changed),
                                       ('deleted', lambda: self.pi_auth.unlink(), None)):
            with self.subTest(meanwhile=name):
                self.pi_auth.unlink(missing_ok=True)
                with self.assertRaisesRegex(ValueError, '그사이 auth.json이 바뀌어') as caught:
                    self.openrouter(pi_check=meanwhile)
                self.assertNotIn('되돌렸습니다', str(caught.exception))
                self.assertEqual(self.pi_file(), after)

    def lock_pi_dir(self):
        """auth.json을 되돌릴 때 권한 오류가 나게 Pi 디렉터리를 읽기 전용으로 바꾼다(지우기·임시 파일 만들기 실패)."""
        if os.geteuid() == 0:
            self.skipTest('root는 디렉터리 권한을 무시한다')
        self.pi_dir.chmod(0o500)
        self.addCleanup(self.pi_dir.chmod, 0o700)

    def test_openrouter_pi_restore_failure_says_key_may_remain(self):
        self.pi_dir.mkdir()
        for existing in (None, {'anthropic': {'type': 'api_key', 'key': 'other-fixture'}}):
            with self.subTest(existing=existing):
                self.pi_dir.chmod(0o700)
                self.pi_auth.unlink(missing_ok=True)
                if existing:
                    self.pi_auth.write_text(json.dumps(existing))
                with self.assertRaisesRegex(ValueError, '되돌리지 못했습니다') as caught:
                    self.openrouter(pi_check=self.lock_pi_dir)
                message = str(caught.exception)
                self.assertIn('남아 있을 수 있습니다', message)
                self.assertIn(str(self.pi_auth), message)
                self.assertNotIn('sk-or-', message)
                self.assert_pi_key(existing)

    def test_openrouter_pi_check_interrupt_reports_restore_and_propagates(self):
        changed = b'{"openrouter": {"type": "api_key", "key": "changed-fixture"}}'
        def interrupt(before=lambda: None):
            def check():
                before()
                raise KeyboardInterrupt
            return check
        self.pi_dir.mkdir()
        cases = (('restored', interrupt(), '되돌렸습니다', None),
                 ('changed', interrupt(lambda: self.pi_auth.write_bytes(changed)), '그사이 auth.json이 바뀌어', changed),
                 ('failed', interrupt(self.lock_pi_dir), '되돌리지 못했습니다', 'written'))
        for name, pi_check, expected, after in cases:
            with self.subTest(result=name):
                self.pi_dir.chmod(0o700)
                self.pi_auth.unlink(missing_ok=True)
                with self.assertRaises(KeyboardInterrupt):
                    self.openrouter(pi_check=pi_check)
                self.assertIn('중단됐습니다', self.output)
                self.assertIn(expected, self.output)
                if after == 'written':
                    self.assert_pi_key()
                else:
                    self.assertEqual(self.pi_file(), after)

    def deepseek(self, **kwargs):
        return self.run_script(args=('--deepseek',), **({'secret': 'sk-fixture-deepseek-key'} | kwargs))

    def test_deepseek_registers_key_without_exposing_it(self):
        self.pi_dir.mkdir()
        other = {'openrouter': {'type': 'api_key', 'key': 'other-fixture'}}
        self.pi_auth.write_text(json.dumps(other))
        with patch.dict(api_key.os.environ, {'DEEPSEEK_API_KEY': 'sk-env-fixture'}):
            result, run = self.deepseek()
        self.assertEqual(result, 0)
        self.assertEqual(json.loads(self.pi_auth.read_text()), other | {'deepseek': {'type': 'api_key', 'key': 'sk-fixture-deepseek-key'}})
        self.assertEqual(self.pi_auth.stat().st_mode & 0o777, 0o600)
        commands = [c.args[0] for c in run.call_args_list]
        self.assertNotIn('sk-fixture-deepseek', repr(commands))
        lookup = next(c for c in run.call_args_list if c.args[0][1:3] == ['secrets', 'get'])
        self.assertEqual(lookup.args[0][3], 'DEEPSEEK_API_KEY')
        check = next(c for c in run.call_args_list if c.args[0] == ['/fake/pi', 'auth', 'check', '--provider', 'deepseek'])
        self.assertNotIn('DEEPSEEK_API_KEY', check.kwargs['env'])
        self.assertIn('DeepSeek 키를 Pi에 등록했습니다', self.output)

    def test_deepseek_already_in_pi_skips_infisical(self):
        self.pi_dir.mkdir()
        self.pi_auth.write_text('{"deepseek": {"type": "api_key", "key": "existing"}}')
        before = self.pi_auth.read_bytes()
        result, run = self.deepseek()
        self.assertEqual(result, 0)
        self.assertFalse(any(c.args[0][1:3] == ['secrets', 'get'] for c in run.call_args_list))
        self.assertEqual(self.pi_auth.read_bytes(), before)
        self.assertIn('pi auth logout deepseek', self.output)

    def test_deepseek_key_failure_and_check_failure_leave_pi_untouched(self):
        for error in ({'lookup_code': 1}, {'secret': 'not-a-key'}, {'missing': ('infisical',)}):
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, 'Infisical'):
                self.deepseek(**error)
            self.assertFalse(self.pi_auth.exists())
        with self.assertRaisesRegex(ValueError, '되돌렸습니다'):
            self.deepseek(pi_check=1)
        self.assertFalse(self.pi_auth.exists())


if __name__ == '__main__':
    unittest.main()
