#!/usr/bin/env python3
"""실제 키·홈·데몬 없이 API 설정 변경을 검증한다."""
import contextlib
import copy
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

spec = importlib.util.spec_from_file_location('api_key', Path(__file__).with_name('paseo-api-key.py'))
api_key = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api_key)


DEFAULT_LISTING = {name: f'sk-fixture-{name}' for name in (
    'ANTHROPIC_API_KEY_OFFICE', 'ANTHROPIC_API_KEY_K', 'ANTHROPIC_API_KEY_Y', 'ANTHROPIC_API_KEY_HI',
    'GPT_API_KEY_OFFICE', 'GPT_API_KEY_K', 'OPENROUTER_API_KEY')}


class ApiKeyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        self.path = self.home / 'config.json'
        self.config = {
            'pluginsEnabled': True,
            'daemon': {'agentProfiles': [{'id': 'other', 'name': 'Other', 'provider': 'codex'}]},
            'agents': {'providers': {'opencode': {'enabled': True}}},
        }
        self.path.write_text(json.dumps(self.config))
        self.pi_dir = self.home / 'pi-agent'
        self.pi_auth = self.pi_dir / 'auth.json'
        env = patch.dict(api_key.os.environ, {'PI_CODING_AGENT_DIR': str(self.pi_dir)})
        env.start()
        self.addCleanup(env.stop)

    def run_script(self, args=(), reload_code=0, login='fixture-profile', status=0, project=0, lookup_code=0,
                   secret=None, daemon='running', listing=None, on_reload=None, missing=(), pi_check=0):
        output = io.StringIO()
        listing = DEFAULT_LISTING if listing is None else listing
        def run(command, **kwargs):
            if command[1:3] == ['secrets', '--profile']:
                if lookup_code == 'oserror':
                    raise FileNotFoundError(command[0])
                return subprocess.CompletedProcess(command, lookup_code, stdout=json.dumps(
                    [{'secretKey': k, 'secretValue': v} for k, v in listing.items()]))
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
                return subprocess.CompletedProcess(command, 0, stdout=login)
            if command[1:3] == ['login', 'status']:
                return subprocess.CompletedProcess(command, status)
            if command[1:4] == ['secrets-manager', 'projects', 'get']:
                return subprocess.CompletedProcess(command, project)
            if command[1:3] == ['secrets', 'get']:
                return subprocess.CompletedProcess(command, lookup_code, stdout=f'{secret or "sk-fixture-" + command[3]}\n')
            if command[1:3] == ['daemon', 'status']:
                return subprocess.CompletedProcess(command, 0, stdout=json.dumps(daemon if isinstance(daemon, dict) else {'localDaemon': daemon}) if daemon is not None else 'not json')
            if on_reload:
                on_reload()
            return subprocess.CompletedProcess(command, reload_code)

        # 예외로 끝나도 출력을 남기고 키가 섞이지 않았는지 본다.
        try:
            with patch('sys.argv', ['script', '--home', str(self.home), *args]), \
                 patch.object(api_key.shutil, 'which', side_effect=lambda name: None if name in missing else f'/fake/{name}'), \
                 patch.object(api_key.subprocess, 'run', side_effect=run) as reload, \
                 patch.object(api_key.os, 'access', return_value=True), \
                 contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                result = api_key.main()
        finally:
            self.output = output.getvalue()
            self.assertNotIn('old-fixture-value', self.output)
            self.assertNotIn('sk-fixture-', self.output)
            self.assertNotIn('sk-or-', self.output)
        return result, reload

    def test_concurrent_edit_is_preserved_and_temp_removed(self):
        original = self.path.read_bytes()
        self.path.write_text('{"changedElsewhere": true}')
        with self.assertRaises(ValueError):
            api_key.save_config(self.path, original, self.config)
        self.assertEqual(json.loads(self.path.read_text()), {'changedElsewhere': True})
        self.assertEqual(list(self.home.glob('.config-api-key-*')), [])

    def old_setup(self):
        """예전 bootstrap이 만든 provider·프로필·실행 파일과, 남겨야 할 설정."""
        runner, legacy, opencode, own = (self.home / name for name in
                                         ('paseo-infisical-provider', 'infisical-api-provider', 'paseo-infisical-opencode', 'own-runner'))
        for path in (runner, legacy, opencode, own):
            path.write_text('# fixture\n')
        def infisical(secret):
            return {'PASEO_INFISICAL_API_SECRET': secret, 'PASEO_INFISICAL_PROFILE': 'fixture-profile'}
        self.config['agents']['providers'].update({
            'claude': {'env': {'KEEP': 'unchanged'}},
            'claude-api-k': {'extends': 'claude', 'label': 'Claude API (K)', 'command': [str(runner)], 'env': infisical('ANTHROPIC_API_KEY_K')},
            'codex-api-office': {'extends': 'codex', 'command': [str(legacy)], 'env': infisical('GPT_API_KEY_OFFICE')},
            # 선택용 프로필 없이 남은 provider도 실행 파일과 키 이름으로 알아본다.
            'opencode-gpt-x': {'extends': 'opencode', 'command': [str(opencode)], 'env': infisical('GPT_API_KEY_X')},
            # 수동으로 키를 넣은 provider는 사용자 provider와 구별할 수 없어 남기고 선택용 프로필만 지운다.
            'claude-api': {'extends': 'claude', 'env': {'ANTHROPIC_API_KEY': 'old-fixture-value'}},
            # 직접 만든 provider: Paseo home의 실행 파일을 써도 Infisical 키 이름이 없으면 남긴다.
            'mine': {'extends': 'claude', 'command': [str(own)], 'env': {'PASEO_INFISICAL_API_SECRET': 'MY_OWN'}},
        })
        self.config['daemon']['agentProfiles'] += [
            {'id': 'local-api-claude-api-k', 'name': 'Claude API (K)', 'provider': 'claude-api-k'},
            {'id': 'local-api-claude-api', 'name': 'API', 'provider': 'claude-api'},
            {'id': 'custom', 'name': 'Custom', 'provider': 'claude-api-k'},
            {'id': 'mine', 'name': 'Mine', 'provider': 'mine'},
            {'id': 'local-api-mine', 'name': 'Mine API', 'provider': 'mine'},
            {'id': 'local-api-claude', 'name': 'Claude API', 'provider': 'claude'},
        ]
        self.path.write_text(json.dumps(self.config))
        return [runner, legacy, opencode], own

    def assert_cleaned(self):
        config = json.loads(self.path.read_text())
        self.assertEqual(sorted(config['agents']['providers']), ['claude', 'claude-api', 'mine', 'opencode'])
        self.assertEqual(config['agents']['providers']['claude'], {'env': {'KEEP': 'unchanged'}})
        self.assertEqual([p['id'] for p in config['daemon']['agentProfiles']], ['other', 'mine'])

    def test_old_api_profiles_are_removed_even_without_infisical(self):
        old, own = self.old_setup()
        result, run = self.run_script(args=('--infisical', '--if-ready'), login='')
        self.assertEqual(result, 0)
        self.assert_cleaned()
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertIn('예전 Paseo API provider 3개·프로필 5개 제거.', self.output)
        self.assertTrue(any(call.args[0][1] == 'reload' for call in run.call_args_list))
        self.assertEqual([path for path in old if path.exists()], [], '지운 provider의 실행 파일을 지운다')
        self.assertTrue(own.exists(), '직접 만든 provider의 실행 파일은 남긴다')

        before = self.path.read_bytes()
        result, run = self.run_script(args=('--infisical', '--if-ready'), login='')
        self.assertEqual((result, self.output, self.path.read_bytes()), (0, '', before), '정리 뒤에는 조용하다')
        self.assertFalse(any(call.args[0][1] == 'reload' for call in run.call_args_list))

    def test_files_with_old_names_are_kept_without_matching_provider(self):
        files = [self.home / name for name in ('paseo-infisical-provider', 'infisical-api-provider', 'bootstrap-zerosub-claude.json')]
        for path in files:
            path.write_text('# not from this run\n')
        original = self.path.read_bytes()
        self.assertEqual(self.run_script(args=('--infisical', '--if-ready'), login='')[0], 0)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertTrue(all(path.exists() for path in files))

    def test_cleanup_is_saved_before_infisical_failure_is_reported(self):
        for failure, message in ((1, 'Infisical /ai'), ('oserror', 'Infisical CLI')):
            with self.subTest(failure=failure):
                self.setUp()
                old, _ = self.old_setup()
                with self.assertRaisesRegex(ValueError, message):
                    self.run_script(args=('--infisical', '--no-reload'), lookup_code=failure)
                self.assert_cleaned()
                self.assertEqual([path for path in old if path.exists()], [])

    def test_automatic_reload_failure_restores_config_and_old_files_for_next_cycle(self):
        old, _ = self.old_setup()
        original = self.path.read_bytes()
        result, _ = self.run_script(args=('--infisical', '--if-ready'), reload_code=1)
        self.assertEqual(result, 1)
        self.assertEqual(self.path.read_bytes(), original, '다음 주기에 다시 저장하고 reload한다')
        self.assertIn('설정을 되돌렸습니다', self.output)
        self.assertTrue(all(path.exists() for path in old))

    def test_automatic_reload_failure_keeps_edit_made_after_save(self):
        self.old_setup()
        edited = b'{"changedElsewhere": true}'
        with self.assertRaisesRegex(ValueError, '파일이 변경'):
            self.run_script(args=('--infisical', '--if-ready'), reload_code=1, on_reload=lambda: self.path.write_bytes(edited))
        self.assertEqual(self.path.read_bytes(), edited)

    def test_automatic_run_skips_infisical_without_login_or_project_access(self):
        original = self.path.read_bytes()
        for readiness in ({'login': ''}, {'status': 1}, {'project': 1}):
            with self.subTest(readiness=readiness):
                result, run = self.run_script(args=('--infisical', '--if-ready'), **readiness)
                self.assertEqual((result, self.output), (0, ''))
                self.assertEqual(self.path.read_bytes(), original)
                self.assertFalse(any(call.args[0][1:3] in (['reload', '--home'], ['secrets', '--profile'])
                                     for call in run.call_args_list))

    def test_automatic_run_checks_project_then_reloads(self):
        result, run = self.run_script(args=('--infisical', '--if-ready'))
        self.assertEqual(result, 0)
        calls = [call.args[0] for call in run.call_args_list]
        self.assertEqual([call[1:3] for call in calls],
                         [['profile', 'current'], ['login', 'status'], ['secrets-manager', 'projects'],
                          ['secrets', '--profile'], ['reload', '--home']])
        self.assertIn(api_key.INFISICAL_PROJECT_ID, calls[2])
        self.assertEqual(calls[4], ['/fake/paseo', 'reload', '--home', str(self.home)])
        self.assertNotIn('PASEO_HOST', run.call_args_list[4].kwargs['env'])
        config = json.loads(self.path.read_text())
        self.assertEqual(config['agents'], self.config['agents'], 'Paseo provider·프로필은 만들지 않는다')
        self.assertEqual(config['daemon'], self.config['daemon'])

    def test_automatic_run_tolerates_reload_failure_only_when_daemon_is_off(self):
        for daemon, expected in (('stopped', 0), ('running', 1), ('unknown', 1), ({}, 1), (None, 1)):
            with self.subTest(daemon=daemon):
                self.path.write_text(json.dumps(self.config))
                result, run = self.run_script(args=('--infisical', '--if-ready'), reload_code=1, daemon=daemon)
                self.assertEqual(result, expected)
                self.assertTrue(any(call.args[0][1] == 'reload' for call in run.call_args_list))
        self.path.write_text(json.dumps(self.config))
        result, _ = self.run_script(args=('--infisical',), reload_code=1, daemon='stopped')
        self.assertEqual(result, 1, '직접 실행은 reload 실패를 그대로 알린다')
        result, run = self.run_script(args=('--infisical', '--if-ready'), reload_code=1)
        self.assertEqual(result, 0, '바뀐 것이 없으면 reload하지 않는다')
        self.assertFalse(any(call.args[0][1] == 'reload' for call in run.call_args_list))

    def test_manual_run_stops_on_missing_login_or_listing_failure(self):
        original = self.path.read_bytes()
        with self.assertRaisesRegex(ValueError, 'infisical login'):
            self.run_script(args=('--infisical',), login='')
        with self.assertRaisesRegex(ValueError, 'Infisical /ai'):
            self.run_script(args=('--infisical', '--no-reload'), lookup_code=1)
        self.assertEqual(self.path.read_bytes(), original)

    def test_voice_uses_infisical_key_and_keeps_user_choices(self):
        args = ('--infisical', '--no-reload')
        # 형식이 맞지 않는 음성용 값(임시값·빈 값)은 없는 키로 본다.
        no_voice = {k: v for k, v in DEFAULT_LISTING.items() if k not in api_key.VOICE_SECRETS} | {
            'GPT_API_KEY_KDNHYK': 'pending', 'GPT_API_KEY_OFFICE': None}
        listing = DEFAULT_LISTING | {'GPT_API_KEY_KDNHYK': 'sk-fixture-voice'}
        def sync(features=None, **kwargs):
            if features is not None:
                self.path.write_text(json.dumps(self.config | {'features': features}))
            self.assertEqual(self.run_script(args=args, **kwargs)[0], 0)
            return json.loads(self.path.read_text()).get('features')

        off = {'dictation': {'enabled': False}, 'voiceMode': {'enabled': False}}
        self.assertEqual(sync(off, listing=no_voice), off, '음성용 키가 없으면 그대로 둔다')
        existing = {
            'dictation': {'enabled': True, 'stt': {'provider': 'openai', 'language': 'ko', 'apiKey': 'sk-fixture-voice'}},
            'voiceMode': {'enabled': True, 'stt': {'provider': 'openai', 'language': 'ko', 'apiKey': 'sk-fixture-voice'},
                          'tts': {'provider': 'openai', 'apiKey': 'sk-fixture-voice'}},
        }
        self.path.write_text(json.dumps(self.config | {'features': existing}))
        before_empty = self.path.read_bytes()
        result, run = self.run_script(args=('--infisical',), listing={})
        self.assertEqual(result, 0)
        self.assertEqual(self.path.read_bytes(), before_empty, '키 목록이 비면 기존 음성 키를 그대로 둔다')
        self.assertFalse(any(call.args[0][1] == 'reload' for call in run.call_args_list))
        stt = {'provider': 'openai', 'language': 'ko', 'apiKey': 'sk-fixture-voice'}
        features = sync(off, listing=listing)
        self.assertEqual(features, {
            'dictation': {'enabled': True, 'stt': stt},
            'voiceMode': {'enabled': True, 'stt': stt, 'tts': {'provider': 'openai', 'apiKey': 'sk-fixture-voice'}}})
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        before = self.path.read_bytes()
        sync(listing=listing)
        self.assertEqual(self.path.read_bytes(), before)

        # 사용자가 끈 기능, 로컬 음성, 다른 서버는 그대로 두고 OpenAI를 쓰는 곳의 키만 바꾼다.
        features['dictation'] = {'enabled': False, 'stt': stt | {'model': 'gpt-4o-transcribe'}}
        features['voiceMode']['stt'] = {'provider': 'local'}
        features['voiceMode']['tts'] = {'provider': 'openai', 'baseUrl': 'https://tts.example/v1', 'apiKey': 'sk-fixture-own'}
        rotated = sync(features, listing=listing | {'GPT_API_KEY_KDNHYK': 'sk-fixture-rotated'})
        expected = copy.deepcopy(features)
        expected['dictation']['stt']['apiKey'] = 'sk-fixture-rotated'
        self.assertEqual(rotated, expected)

    def test_voice_switches_key_only_after_credit_failure(self):
        listing = DEFAULT_LISTING | {'GPT_API_KEY_KDNHYK': 'sk-fixture-voice'}
        office, k = listing['GPT_API_KEY_OFFICE'], listing['GPT_API_KEY_K']
        applied = {'msg': 'OpenAI speech provider initialized'}
        def failure(code, msg='Transcription error'):
            return {'err': {'type': 'RateLimitError', 'status': 429, 'code': code}, 'msg': msg}
        def sync(log, working=()):
            (self.home / 'daemon.log').write_text(''.join(json.dumps(e, separators=(',', ':')) + '\n' for e in log))
            with patch.object(api_key, 'voice_key_works', side_effect=lambda key: key in working) as probe:
                self.assertEqual(self.run_script(args=('--infisical', '--no-reload'), listing=listing)[0], 0)
            features = json.loads(self.path.read_text())['features']
            used = {features['dictation']['stt']['apiKey'], features['voiceMode']['stt']['apiKey'],
                    features['voiceMode']['tts']['apiKey']}
            self.assertEqual(len(used), 1)
            return used.pop(), probe.call_count

        spent = failure('credit_balance_exhausted')
        self.assertEqual(sync([]), ('sk-fixture-voice', 0))
        self.assertEqual(sync([applied, failure('rate_limit_exceeded')]), ('sk-fixture-voice', 0), '속도 제한은 넘어간다')
        self.assertEqual(sync([applied, spent]), ('sk-fixture-voice', 3), '되는 키가 없으면 그대로 둔다')
        self.assertEqual(sync([applied, spent], {office, k}), (office, 2))
        self.assertEqual(sync([applied, spent, applied]), (office, 0), '바꾼 뒤에는 확인 요청 없이 유지한다')
        self.assertEqual(sync([applied, failure('insufficient_quota', 'Speech synthesis error')], {k}), (k, 3))
        self.assertEqual(sync([applied, spent], {'sk-fixture-voice'}), ('sk-fixture-voice', 1), '충전한 앞 키로 돌아온다')

    def openrouter(self, **kwargs):
        """--openrouter를 OpenRouter 키와 함께 실행한다. 실패는 ValueError로 끝난다(스크립트는 종료 코드 1)."""
        return self.run_script(args=('--openrouter',), **({'secret': 'sk-or-fixture-key'} | kwargs))

    def assert_pi_key(self, other=None):
        self.assertEqual(json.loads(self.pi_auth.read_text()), (other or {}) | {'openrouter': {'type': 'api_key', 'key': 'sk-or-fixture-key'}})
        self.assertEqual(self.pi_auth.stat().st_mode & 0o777, 0o600)

    def pi_file(self):
        return self.pi_auth.read_bytes() if self.pi_auth.exists() else None

    def test_openrouter_registers_pi_only_and_keeps_paseo_config(self):
        self.pi_dir.mkdir()
        other = {'anthropic': {'type': 'api_key', 'key': 'other-fixture'}}
        self.pi_auth.write_text(json.dumps(other))
        config = self.path.read_bytes()
        # 환경변수 키만으로 pi auth check가 ready가 되지 않게, 확인 명령의 환경에서는 뺀다.
        with patch.dict(api_key.os.environ, {'OPENROUTER_API_KEY': 'sk-or-env-fixture'}):
            result, run = self.openrouter()
        self.assertEqual(result, 0)
        self.assert_pi_key(other)
        self.assertEqual(self.path.read_bytes(), config)
        commands = [c.args[0] for c in run.call_args_list]
        self.assertNotIn('sk-or-', repr(commands))
        self.assertFalse(any(c[1] == 'reload' for c in commands), 'Paseo reload는 부르지 않는다')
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

    def test_openrouter_ignores_unresolvable_paseo_home(self):
        # Pi 전용 실행은 PASEO_HOME을 해석하지 않는다(없는 사용자의 ~user 경로도 인자 파싱에서 실패하지 않는다).
        self.pi_dir.mkdir()
        self.pi_auth.write_text('{"openrouter": {"type": "api_key", "key": "existing"}}')
        # --home 기본값은 인자와 관계없이 add_argument에서 만들어지므로 run_script의 --home으로도 확인된다.
        with patch.dict(api_key.os.environ, {'PASEO_HOME': '~nosuchuser-fixture/paseo'}):
            self.assertEqual(self.openrouter()[0], 0)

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

    def test_deepseek_registers_pi_only_and_keeps_paseo_config(self):
        self.pi_dir.mkdir()
        other = {'openrouter': {'type': 'api_key', 'key': 'other-fixture'}}
        self.pi_auth.write_text(json.dumps(other))
        config = self.path.read_bytes()
        with patch.dict(api_key.os.environ, {'DEEPSEEK_API_KEY': 'sk-env-fixture'}):
            result, run = self.deepseek()
        self.assertEqual(result, 0)
        self.assertEqual(json.loads(self.pi_auth.read_text()), other | {'deepseek': {'type': 'api_key', 'key': 'sk-fixture-deepseek-key'}})
        self.assertEqual(self.pi_auth.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.path.read_bytes(), config)
        commands = [c.args[0] for c in run.call_args_list]
        self.assertNotIn('sk-fixture-deepseek', repr(commands))
        self.assertFalse(any(c[1] == 'reload' for c in commands))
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
