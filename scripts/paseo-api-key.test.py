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
                   stored=(), secret=None, login_ok=True, daemon='running', listing=None, opencode=None, on_reload=None, missing=(), pi_check=0):
        output = io.StringIO()
        stored = list(stored)
        listing = DEFAULT_LISTING if listing is None else listing
        self.opencode = [] if opencode is None else opencode
        def run(command, **kwargs):
            if command[1:3] == ['auth', 'export']:
                return subprocess.CompletedProcess(command, 0, stdout=json.dumps(self.opencode))
            if command[1:3] == ['auth', 'logout']:
                self.opencode[:] = [c for c in self.opencode if c['id'] != command[4]]
                return subprocess.CompletedProcess(command, 0)
            if command[1:3] == ['auth', 'import']:
                self.opencode.extend(json.loads(kwargs['input']))
                return subprocess.CompletedProcess(command, 0)
            if command[1:3] == ['auth', 'switch']:
                for c in self.opencode:
                    c['active'] = c['id'] == command[4] if c['integrationID'] == command[3] else c['active']
                return subprocess.CompletedProcess(command, 0)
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
            if command[1:3] == ['auth', 'list']:
                listed = b'\x1b[1mOpenRouter\x1b[0m  OpenRouter  stored\n' if stored.pop(0) else b'No authenticated integrations\n'
                return subprocess.CompletedProcess(command, 0, stdout=listed)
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
                 patch.object(api_key, 'opencode_login', return_value=login_ok) as self.login, \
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
        result, run = self.run_script(args=('--infisical', '--if-ready'), reload_code=1)
        self.assertEqual(result, 1)
        self.assertEqual(self.path.read_bytes(), original, '다음 주기에 다시 저장하고 reload한다')
        self.assertIn('설정을 되돌렸습니다', self.output)
        self.assertTrue(all(path.exists() for path in old))
        self.assertIn(['auth', 'import'], [c.args[0][1:3] for c in run.call_args_list], 'OpenCode는 따로 맞춘다')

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
                          ['secrets', '--profile'], ['reload', '--home'], ['auth', 'export'], ['auth', 'import']])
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

    def test_manual_run_stops_on_missing_login_or_empty_listing(self):
        original = self.path.read_bytes()
        with self.assertRaisesRegex(ValueError, 'infisical login'):
            self.run_script(args=('--infisical',), login='')
        for broken in ({'listing': {'OPENROUTER_API_KEY': 'sk-or-x', 'GPT_API_KEY_TEMP': 'pending', 'GPT_API_KEY_NULL': None,
                                    'ANTHROPIC_API_KEY_lower': 'sk-fixture-x'}}, {'lookup_code': 1}):
            with self.subTest(broken=broken), self.assertRaisesRegex(ValueError, 'Infisical /ai'):
                self.run_script(args=('--infisical', '--no-reload'), **broken)
        self.assertEqual(self.path.read_bytes(), original)

    def test_voice_uses_infisical_key_and_keeps_user_choices(self):
        args = ('--infisical', '--no-reload')
        no_voice = {k: v for k, v in DEFAULT_LISTING.items() if k not in api_key.VOICE_SECRETS}
        listing = DEFAULT_LISTING | {'GPT_API_KEY_KDNHYK': 'sk-fixture-voice'}
        def sync(features=None, **kwargs):
            if features is not None:
                self.path.write_text(json.dumps(self.config | {'features': features}))
            self.assertEqual(self.run_script(args=args, **kwargs)[0], 0)
            return json.loads(self.path.read_text()).get('features')

        off = {'dictation': {'enabled': False}, 'voiceMode': {'enabled': False}}
        self.assertEqual(sync(off, listing=no_voice), off, '음성용 키가 없으면 그대로 둔다')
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

    def test_opencode_accounts_follow_infisical_and_keep_manual_ones(self):
        manual = {'id': 'cred_manual', 'integrationID': 'anthropic', 'label': 'Mine', 'active': True,
                  'value': {'type': 'key', 'key': 'sk-fixture-manual'}}
        store = [manual]
        self.run_script(args=('--infisical', '--no-reload'), opencode=store)
        ids = {c['id']: c for c in store}
        self.assertEqual(set(ids), {'cred_manual', 'cred_bootstrap_claude_office', 'cred_bootstrap_claude_k',
                                    'cred_bootstrap_claude_y', 'cred_bootstrap_claude_hi',
                                    'cred_bootstrap_gpt_office', 'cred_bootstrap_gpt_k'})
        self.assertEqual(ids['cred_bootstrap_gpt_office']['label'], 'GPT OFFICE')

        # 변경이 없으면 목록만 읽는다.
        _, run = self.run_script(args=('--infisical', '--no-reload'), opencode=store)
        self.assertEqual([c.args[0][1:3] for c in run.call_args_list if c.args[0][1] == 'auth'], [['auth', 'export']])

        # 쓰던 계정의 키를 바꾸면 다시 고르고, 지운 키의 계정은 로그아웃한다. 직접 넣은 계정은 그대로다.
        for c in store:
            c['active'] = c['id'] == 'cred_bootstrap_claude_y' if c['integrationID'] == 'anthropic' else c['active']
        listing = DEFAULT_LISTING | {'ANTHROPIC_API_KEY_Y': 'sk-fixture-rotated'}
        del listing['GPT_API_KEY_K']
        self.run_script(args=('--infisical', '--no-reload'), listing=listing, opencode=store)
        ids = {c['id']: c for c in store}
        self.assertNotIn('cred_bootstrap_gpt_k', ids)
        self.assertEqual(ids['cred_bootstrap_claude_y']['value']['key'], 'sk-fixture-rotated')
        self.assertTrue(ids['cred_bootstrap_claude_y']['active'])
        self.assertEqual(ids['cred_manual'], manual | {'active': False})

    def test_openrouter_logs_in_once_then_enables_provider(self):
        result, run = self.run_script(args=('--openrouter',), stored=(False, True), secret='sk-or-fixture-key')
        self.assertEqual(result, 0)
        self.login.assert_called_once_with('/fake/opencode', 'sk-or-fixture-key')
        self.assertNotIn('sk-or-', repr([c.args for c in run.call_args_list]))
        expected = copy.deepcopy(self.config)
        expected['agents']['providers']['opencode'] = {'enabled': True}
        self.assertEqual(json.loads(self.path.read_text()), expected)
        self.assertEqual(run.call_args.args[0], ['/fake/paseo', 'reload', '--home', str(self.home)])
        # Pi가 있으면 같은 키를 Pi auth.json에도 넣고 Pi로 확인한다.
        self.assertEqual(json.loads(self.pi_auth.read_text()), {'openrouter': {'type': 'api_key', 'key': 'sk-or-fixture-key'}})
        self.assertEqual(self.pi_auth.stat().st_mode & 0o777, 0o600)
        self.assertIn(['/fake/pi', 'auth', 'check', '--provider', 'openrouter'], [c.args[0] for c in run.call_args_list])
        self.assertIn('OpenCode·Pi에 등록', self.output)

    def test_openrouter_already_stored_skips_infisical_and_login(self):
        self.pi_dir.mkdir()
        self.pi_auth.write_text('{"openrouter": {"type": "api_key", "key": "existing"}}')
        before = self.pi_auth.read_bytes()
        result, run = self.run_script(args=('--openrouter', '--no-reload'), stored=(True,))
        self.assertEqual(result, 0)
        self.login.assert_not_called()
        self.assertFalse(any(c.args[0][1:3] == ['secrets', 'get'] for c in run.call_args_list))
        self.assertEqual(json.loads(self.path.read_text())['agents']['providers']['opencode'], {'enabled': True})
        self.assertEqual(self.pi_auth.read_bytes(), before)
        self.assertIn('이미 있어 등록을 건너뜁니다', self.output)

    def test_openrouter_adds_only_missing_pi_and_keeps_other_pi_keys(self):
        self.pi_dir.mkdir()
        self.pi_auth.write_text('{"anthropic": {"type": "api_key", "key": "other-fixture"}}')
        result, run = self.run_script(args=('--openrouter', '--no-reload'), stored=(True,), secret='sk-or-fixture-key')
        self.assertEqual(result, 0)
        self.login.assert_not_called()
        self.assertEqual(json.loads(self.pi_auth.read_text()), {
            'anthropic': {'type': 'api_key', 'key': 'other-fixture'},
            'openrouter': {'type': 'api_key', 'key': 'sk-or-fixture-key'}})
        self.assertNotIn('sk-or-', repr([c.args for c in run.call_args_list]))
        self.assertIn('OpenRouter 키를 Pi에 등록', self.output)

    def test_openrouter_without_pi_only_handles_opencode(self):
        result, _ = self.run_script(args=('--openrouter', '--no-reload'), stored=(False, True),
                                    secret='sk-or-fixture-key', missing=('pi',))
        self.assertEqual(result, 0)
        self.login.assert_called_once()
        self.assertFalse(self.pi_dir.exists())

    def test_openrouter_pi_check_failure_restores_pi_auth(self):
        # 확인이 ready가 아니거나 시간 초과·실행 실패로 끝나도 같은 복원 경로를 탄다. 기존 파일이 없으면 지운다.
        for existing in (None, b'{"anthropic": {"type": "api_key", "key": "other-fixture"}}'):
            for pi_check in (1, 'timeout', 'oserror'):
                with self.subTest(existing=existing, pi_check=pi_check):
                    self.pi_dir.mkdir(exist_ok=True)
                    if existing:
                        self.pi_auth.write_bytes(existing)
                    elif self.pi_auth.exists():
                        self.pi_auth.unlink()
                    with self.assertRaises(ValueError) as caught:
                        self.run_script(args=('--openrouter', '--no-reload'), stored=(True,), secret='sk-or-fixture-key', pi_check=pi_check)
                    self.assertIn('되돌렸습니다', str(caught.exception))
                    self.assertEqual(self.pi_auth.read_bytes() if self.pi_auth.exists() else None, existing)

    def test_openrouter_pi_check_failure_keeps_auth_changed_meanwhile(self):
        changed = b'{"openrouter": {"type": "api_key", "key": "changed-fixture"}}'
        with self.assertRaises(ValueError) as caught:
            self.run_script(args=('--openrouter', '--no-reload'), stored=(True,), secret='sk-or-fixture-key',
                            pi_check=lambda: self.pi_auth.write_bytes(changed))
        self.assertIn('되돌리지 않았습니다', str(caught.exception))
        self.assertNotIn('되돌렸습니다', str(caught.exception))
        self.assertEqual(self.pi_auth.read_bytes(), changed)

    def lock_pi_dir(self):
        """auth.json을 되돌릴 때 권한 오류가 나게 Pi 디렉터리를 읽기 전용으로 바꾼다(지우기·임시 파일 만들기 실패)."""
        if os.geteuid() == 0:
            self.skipTest('root는 디렉터리 권한을 무시한다')
        self.pi_dir.chmod(0o500)
        self.addCleanup(self.pi_dir.chmod, 0o700)

    def test_openrouter_pi_restore_failure_says_key_remains(self):
        written = {'type': 'api_key', 'key': 'sk-or-fixture-key'}
        for existing in (None, {'anthropic': {'type': 'api_key', 'key': 'other-fixture'}}):
            with self.subTest(existing=existing):
                self.pi_dir.mkdir(exist_ok=True)
                self.pi_dir.chmod(0o700)
                if existing:
                    self.pi_auth.write_text(json.dumps(existing))
                elif self.pi_auth.exists():
                    self.pi_auth.unlink()
                with self.assertRaises(ValueError) as caught:
                    self.run_script(args=('--openrouter', '--no-reload'), stored=(True,), secret='sk-or-fixture-key',
                                    pi_check=self.lock_pi_dir)
                message = str(caught.exception)
                self.assertIn('되돌리지 못해', message)
                self.assertIn(f'{self.pi_auth}의 권한을 확인하고 openrouter 항목을 직접 지운', message)
                self.assertNotIn('되돌렸습니다', message)
                self.assertNotIn('그사이 auth.json이 바뀌어', message)
                self.assertNotIn('sk-or-', message)
                self.assertEqual(json.loads(self.pi_auth.read_text()), (existing or {}) | {'openrouter': written})

    def test_openrouter_pi_check_interrupt_reports_restore_and_propagates(self):
        changed = b'{"openrouter": {"type": "api_key", "key": "changed-fixture"}}'
        def interrupt(before=lambda: None):
            def check():
                before()
                raise KeyboardInterrupt
            return check
        cases = (('restored', interrupt(), 'auth.json을 원래대로 되돌렸습니다', None),
                 ('changed', interrupt(lambda: self.pi_auth.write_bytes(changed)), '그사이 auth.json이 바뀌어 되돌리지 않았습니다', changed),
                 ('failed', interrupt(self.lock_pi_dir), 'openrouter 항목을 직접 지운', 'written'))
        for name, pi_check, expected, after in cases:
            with self.subTest(result=name):
                self.pi_dir.mkdir(exist_ok=True)
                self.pi_dir.chmod(0o700)
                if self.pi_auth.exists():
                    self.pi_auth.unlink()
                with self.assertRaises(KeyboardInterrupt):
                    self.run_script(args=('--openrouter', '--no-reload'), stored=(True,), secret='sk-or-fixture-key', pi_check=pi_check)
                self.assertIn('pi auth check)이 중단됐습니다.', self.output)
                self.assertIn(expected, self.output)
                saved = self.pi_auth.read_bytes() if self.pi_auth.exists() else None
                if after == 'written':
                    self.assertEqual(json.loads(saved), {'openrouter': {'type': 'api_key', 'key': 'sk-or-fixture-key'}})
                else:
                    self.assertEqual(saved, after)

    def test_openrouter_failure_keeps_config(self):
        original = self.path.read_bytes()
        for error in ({'lookup_code': 1}, {'secret': 'sk-not-openrouter'}, {'login_ok': False},
                      {'stored': (False, False)}):
            with self.subTest(error=error), self.assertRaises(ValueError):
                self.run_script(args=('--openrouter',), **({'stored': (False, True), 'secret': 'sk-or-fixture-key'} | error))
            self.assertEqual(self.path.read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
