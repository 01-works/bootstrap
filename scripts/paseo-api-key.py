#!/usr/bin/env python3
"""Infisical /ai 키로 Paseo 음성 키와 OpenCode 계정을 맞추고, 예전 bootstrap이 만든 Paseo API provider·프로필을 지운다."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import time
import urllib.request


INFISICAL_DOMAIN = "https://app.infisical.com/api"
INFISICAL_PROJECT_ID = "7cc30bec-94ce-45b0-b1c7-e1613de839fd"
# Infisical /ai의 이 이름들이 OpenCode 계정이 된다. 키를 추가·교체·삭제하면 자동 갱신이 맞춘다.
API_SECRET = re.compile(r'(ANTHROPIC|GPT)_API_KEY_([A-Z0-9]+)')
API_KEY = re.compile(r'sk-[A-Za-z0-9_-]+')
API_FAMILIES = {'ANTHROPIC': ('Claude', 'anthropic'), 'GPT': ('GPT', 'openai')}
OPENCODE_ID_PREFIX = 'cred_bootstrap_'
OPENROUTER_SECRET = 'OPENROUTER_API_KEY'
# Paseo 음성(받아쓰기·음성 모드)에 쓰는 키(앞에서부터)와 첫 설정값. 모델·목소리는 Paseo 기본값을 쓴다.
VOICE_SECRETS = ('GPT_API_KEY_KDNHYK', 'GPT_API_KEY_OFFICE', 'GPT_API_KEY_K')
VOICE_FEATURES = {'dictation': {'stt': {'language': 'ko'}},
                  'voiceMode': {'stt': {'language': 'ko'}, 'tts': {}}}
ANSI = re.compile(rb'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b.')


def old_runner(home, provider):
    """예전 bootstrap --infisical이 만든 provider면 그 실행 파일. Paseo home에 복사한 실행 파일 하나와 Infisical 키 이름으로 실행했다.

    수동 --create·--profile-name으로 키를 넣은 provider는 사용자 provider와 구별할 수 없어 남긴다.
    """
    if not isinstance(provider, dict) or 'extends' not in provider:
        return None  # 내장 provider
    env = provider.get('env') if isinstance(provider.get('env'), dict) else {}
    command = provider.get('command')
    if (isinstance(command, list) and len(command) == 1 and isinstance(command[0], str) and
            Path(command[0]).parent == home and API_SECRET.fullmatch(str(env.get('PASEO_INFISICAL_API_SECRET', '')))):
        return Path(command[0])
    return None


def remove_api_profiles(home, config):
    """예전 bootstrap이 만든 Paseo API provider와 그 provider를 쓰는 프로필, bootstrap이 만든 선택용 프로필(ID `local-api-<provider>`)을 지운다.

    (지운 provider 수, 지운 프로필 수, 지운 provider의 실행 파일)을 돌려준다.
    """
    agents, daemon = config.get('agents'), config.get('daemon')
    providers = agents.get('providers') if isinstance(agents, dict) else None
    providers = providers if isinstance(providers, dict) else {}
    profiles = daemon.get('agentProfiles') if isinstance(daemon, dict) else None
    profiles = profiles if isinstance(profiles, list) else []
    def generated(p):
        return isinstance(p, dict) and p.get('id') == f"local-api-{p.get('provider')}"
    runners = {provider_id: old_runner(home, provider) for provider_id, provider in providers.items()}
    removed = {provider_id for provider_id, runner in runners.items() if runner}
    files = {runners[provider_id] for provider_id in removed}
    for provider_id in removed:
        del providers[provider_id]
    before = len(profiles)
    profiles[:] = [p for p in profiles if not (generated(p) or isinstance(p, dict) and p.get('provider') in removed)]
    return len(removed), before - len(profiles), files


def remove_old_runners(config, files):
    """지운 provider의 실행 파일 중 남은 provider가 쓰지 않는 것을 지운다."""
    if not files:
        return
    providers = config.get('agents', {}).get('providers', {})
    used = {c[0] for p in providers.values() if isinstance(p, dict)
            for c in [p.get('command')] if isinstance(c, list) and c}
    for path in files:
        if str(path) not in used and (path.is_symlink() or path.is_file()):
            path.unlink()


def replace_file(path, original, data, mode=0o600):
    fd, temporary = tempfile.mkstemp(prefix='.config-api-key-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as output:
            os.fchmod(output.fileno(), mode)
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        current = path.read_bytes() if path.exists() else None
        if current != original:
            raise ValueError('설정 중 파일이 변경되었습니다. 다시 실행하세요.')
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def save_config(config_path, original, config):
    data = (json.dumps(config, ensure_ascii=False, indent=2) + '\n').encode()
    replace_file(config_path, original, data)
    return data


def active_infisical_project(cli, profile_name):
    options = ['--profile', profile_name, '--domain', INFISICAL_DOMAIN, '--silent']
    env = os.environ.copy()
    env.pop('INFISICAL_TOKEN', None)
    for command in (['login', 'status'], ['secrets-manager', 'projects', 'get', INFISICAL_PROJECT_ID]):
        result = subprocess.run([cli, *command, *options], cwd='/', stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env, timeout=10)
        if result.returncode:
            return False
    return True


def infisical_profile(cli):
    login = subprocess.run([cli, 'profile', 'current', '--plain', '--silent'],
                           cwd='/', stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10)
    profile = login.stdout.strip()
    return profile if not login.returncode and profile and '\n' not in profile else None


def infisical_secret(cli, profile, secret, env):
    result = subprocess.run([cli, 'secrets', 'get', secret, '--profile', profile,
                             '--domain', INFISICAL_DOMAIN, '--projectId', INFISICAL_PROJECT_ID,
                             '--env', 'prod', '--path', '/ai', '--plain', '--silent', '--expand=false'],
                            cwd='/', env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, text=True, timeout=15)
    return '' if result.returncode else result.stdout.strip()


def infisical_api_keys(cli, profile, env):
    """/ai의 Claude·GPT 키를 {이름: 값}으로 읽는다. 값은 출력하지 않는다."""
    result = subprocess.run([cli, 'secrets', '--profile', profile, '--domain', INFISICAL_DOMAIN,
                             '--projectId', INFISICAL_PROJECT_ID, '--env', 'prod', '--path', '/ai',
                             '--output', 'json', '--expand=false', '--silent'],
                            cwd='/', env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, text=True, timeout=20)
    try:
        secrets = {s['secretKey']: s['secretValue'] for s in json.loads(result.stdout)} if not result.returncode else None
    except (ValueError, TypeError, KeyError):
        secrets = None
    if secrets is None:
        raise ValueError('Infisical /ai 목록을 읽지 못했습니다. 로그인과 접근 권한을 확인하세요.')
    # 형식이 맞지 않는 값(오타·임시값)은 없는 키로 본다.
    keys = {name: value.strip() for name, value in secrets.items()
            if API_SECRET.fullmatch(name) and isinstance(value, str) and API_KEY.fullmatch(value.strip())}
    if not keys:
        # 목록이 비면 동기화가 기존 OpenCode 계정을 모두 지우게 되므로 멈춘다.
        raise ValueError('Infisical /ai에 Claude·GPT API 키가 없습니다.')
    return keys


def opencode_accounts(names):
    """(Infisical 이름, OpenCode ID, OpenCode 이름, OpenCode integration)"""
    for name in sorted(names):
        family, suffix = API_SECRET.fullmatch(name).groups()
        title, integration = API_FAMILIES[family]
        yield name, f'{OPENCODE_ID_PREFIX}{title.lower()}_{suffix.lower()}', f'{title} {suffix}', integration


def opencode_login(opencode, key, timeout=45):
    """OpenCode는 API 키를 터미널 입력으로만 받는다. 키가 명령 인자·환경변수에 남지 않게 가상 터미널로 입력한다."""
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.chdir('/')
            os.execv(opencode, [opencode, 'auth', 'login', 'openrouter'])
        finally:
            os._exit(127)
    screen, sent, exited = b'', False, False
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 200, 0, 0))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if select.select([fd], [], [], 0.5)[0]:
                try:
                    chunk = os.read(fd, 4096)
                except OSError:
                    chunk = b''
                if not chunk:
                    exited = True
                    break
                screen += chunk
            if not sent and b'API key' in ANSI.sub(b'', screen):
                time.sleep(0.5)
                try:
                    os.write(fd, key.encode())
                    time.sleep(0.3)
                    os.write(fd, b'\r')
                except OSError:
                    break
                sent = True
    finally:
        os.close(fd)
        if not exited:
            os.kill(pid, 15)
        status = os.waitpid(pid, 0)[1]
    return sent and exited and status == 0


def openrouter_stored(opencode):
    listed = subprocess.run([opencode, 'auth', 'list'], cwd='/', stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=30)
    if listed.returncode:
        raise ValueError('opencode auth list를 실행하지 못했습니다.')
    return b'OpenRouter' in ANSI.sub(b'', listed.stdout)


def pi_auth(pi_dir):
    """Pi auth.json의 (원래 바이트, 내용). 없으면 (None, {})."""
    path = pi_dir / 'auth.json'
    original = path.read_bytes() if path.exists() else None
    try:
        auth = json.loads(original) if original else {}
    except json.JSONDecodeError:
        auth = None
    if not isinstance(auth, dict):
        raise ValueError('Pi auth.json을 읽을 수 없습니다. 파일은 변경하지 않았습니다.')
    return original, auth


def pi_store_openrouter(pi, pi_dir, original, auth, key):
    """pi auth login --api-key는 대화형 터미널을 요구한다. 다른 provider 값은 두고 openrouter만 더해 원자적으로 바꾼다."""
    pi_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    auth = auth | {'openrouter': {'type': 'api_key', 'key': key}}
    path, data = pi_dir / 'auth.json', (json.dumps(auth, indent=2) + '\n').encode()
    replace_file(path, original, data)
    # 확인이 성공하지 않으면(실패·시간 초과·실행 불가·중단) 다음 실행이 이미 있다고 건너뛰지 않게 되돌린다.
    ready = False
    try:
        ready = subprocess.run([pi, 'auth', 'check', '--provider', 'openrouter'], cwd='/', stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30).returncode == 0
    except (subprocess.TimeoutExpired, OSError):
        pass
    except BaseException:
        # 중단은 그대로 전파하되, 되돌린 결과는 알린다.
        print(pi_restore_message('Pi OpenRouter 키 확인(pi auth check)이 중단됐습니다.',
                                 restore_pi_auth(path, original, data), path), file=sys.stderr)
        raise
    if not ready:
        raise ValueError(pi_restore_message('Pi에 넣은 OpenRouter 키를 pi auth check --provider openrouter로 확인하지 못했습니다.',
                                            restore_pi_auth(path, original, data), path))


def restore_pi_auth(path, original, data):
    """auth.json이 이 스크립트가 쓴 내용 그대로일 때만 원래대로 되돌린다.
    'restored'(되돌림), 'changed'(그사이 다른 내용으로 바뀌어 건너뜀), 'failed'(권한·파일 접근 오류로 되돌리지 못함)."""
    try:
        if path.read_bytes() != data:
            return 'changed'
        if original is None:
            path.unlink()
        else:
            replace_file(path, data, original)
    except (FileNotFoundError, ValueError):  # 그사이 지워졌거나, replace_file이 읽은 뒤 바뀐 것을 알아챘다.
        return 'changed'
    except OSError:
        return 'failed'
    return 'restored'


def pi_restore_message(cause, result, path):
    if result == 'restored':
        return f'{cause} auth.json을 원래대로 되돌렸습니다.'
    if result == 'changed':
        return f'{cause} 그사이 auth.json이 바뀌어 되돌리지 않았습니다. pi auth check --provider openrouter로 확인하세요.'
    return (f'{cause} 권한·파일 접근 오류로 auth.json을 되돌리지 못해 확인되지 않은 키가 남아 있습니다. '
            f'그대로 두면 다음 실행이 Pi 등록을 건너뛰니, {path}의 권한을 확인하고 openrouter 항목을 직접 지운 뒤 다시 실행하세요.')


def import_openrouter():
    """새로 등록한 도구 이름 목록. 이미 있는 도구는 건너뛴다(다시 로그인하면 OpenCode가 계정을 하나 더 만든다).
    Pi는 설치된 기기에서만 auth.json(PI_CODING_AGENT_DIR, 기본 ~/.pi/agent)에 openrouter가 없을 때 넣는다."""
    infisical = shutil.which('infisical')
    opencode = shutil.which('opencode') or str(Path.home() / '.opencode/bin/opencode')
    if not infisical or not os.access(opencode, os.X_OK):
        raise ValueError('OpenRouter를 가져오려면 Infisical CLI와 OpenCode(agents 단계)가 필요합니다.')
    pi = shutil.which('pi')
    pi_dir = Path(os.environ.get('PI_CODING_AGENT_DIR') or '~/.pi/agent').expanduser()
    env = os.environ.copy()
    env.pop('INFISICAL_TOKEN', None)
    try:
        targets = [] if openrouter_stored(opencode) else ['OpenCode']
        if pi:
            pi_original, pi_saved = pi_auth(pi_dir)
            if 'openrouter' not in pi_saved:
                targets.append('Pi')
        if not targets:
            return targets
        profile = infisical_profile(infisical)
        if not profile:
            raise ValueError('Infisical 로그인 프로필이 없습니다. infisical login을 실행하세요.')
        key = infisical_secret(infisical, profile, OPENROUTER_SECRET, env)
        if not re.fullmatch(r'sk-or-[A-Za-z0-9_-]+', key):
            raise ValueError('OpenRouter 키를 가져오지 못했습니다. Infisical 로그인과 접근 권한을 확인하세요.')
        if 'OpenCode' in targets and (not opencode_login(opencode, key) or not openrouter_stored(opencode)):
            raise ValueError('OpenCode 로그인을 확인하지 못했습니다. 터미널에서 opencode auth login으로 OpenRouter를 직접 등록하세요.')
        if 'Pi' in targets:
            pi_store_openrouter(pi, pi_dir, pi_original, pi_saved, key)
    except subprocess.TimeoutExpired:
        raise ValueError('Infisical·OpenCode·Pi 요청 시간이 초과됐습니다. 다시 실행하세요.') from None
    return targets


def enable_opencode_provider(config):
    providers = config.setdefault('agents', {}).setdefault('providers', {})
    provider = providers.setdefault('opencode', {}) if isinstance(providers, dict) else None
    if not isinstance(provider, dict):
        raise ValueError('opencode provider 설정이 객체가 아닙니다.')
    provider['enabled'] = True


def voice_credit_failed(home):
    """지금 키를 적용한 뒤 Paseo 음성 요청이 크레딧 소진으로 실패했는지 데몬 로그에서 본다."""
    failed = False
    try:
        with open(home / 'daemon.log', encoding='utf-8', errors='replace') as log:
            for line in log:
                if '"OpenAI speech provider initialized"' in line:
                    failed = False  # 키를 새로 적용했다
                elif '"Transcription error"' in line or '"Speech synthesis error"' in line:
                    failed = failed or '"credit_balance_exhausted"' in line or '"insufficient_quota"' in line
    except OSError:
        return False
    return failed


def voice_key_works(key):
    # 모델 목록은 크레딧이 없어도 읽히므로 한 글자를 실제로 합성해 본다.
    request = urllib.request.Request(
        'https://api.openai.com/v1/audio/speech', headers={'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'},
        data=json.dumps({'model': 'tts-1', 'voice': 'alloy', 'input': '네'}).encode())
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status == 200
    except (OSError, ValueError):
        return False


def choose_voice_key(config, keys, home):
    """쓰던 키를 유지하고, 크레딧 소진으로 실패했을 때만 앞에서부터 되는 키를 고른다."""
    candidates = [keys[name] for name in VOICE_SECRETS if name in keys]
    used = {feature.get(site, {}).get('apiKey') for name, sites in VOICE_FEATURES.items()
            for feature in [config.get('features', {}).get(name, {})] for site in sites
            if not feature.get(site, {}).get('baseUrl')}
    current = next((key for key in candidates if key in used), None)
    if current is None:
        return candidates[0] if candidates else None
    if voice_credit_failed(home):
        return next((key for key in candidates if voice_key_works(key)), current)
    return current


def sync_voice(config, key):
    """음성 제공자를 정한 적 없는 기능은 OpenAI로 켜고, 이미 OpenAI를 쓰는 곳은 키만 맞춘다. 바뀌었으면 True."""
    features = config.setdefault('features', {})
    before = json.dumps(features, sort_keys=True)
    for name, sites in VOICE_FEATURES.items():
        feature = features.setdefault(name, {})
        if not any(site in feature for site in sites):
            feature['enabled'] = True
            feature.update({site: {'provider': 'openai', **fields} for site, fields in sites.items()})
        for site in sites:
            current = feature.get(site, {})
            # 다른 서버(baseUrl)로는 이 키를 보내지 않는다.
            if current.get('provider') == 'openai' and not current.get('baseUrl'):
                current['apiKey'] = key
    return json.dumps(features, sort_keys=True) != before


def read_infisical_keys(if_ready=False):
    """Infisical /ai의 Claude·GPT 키. 로그인·프로젝트 접근이 준비되지 않았으면(if_ready) None."""
    binary = shutil.which('infisical')
    if not binary:
        if if_ready:
            return None
        raise ValueError('infisical 실행 파일을 PATH에서 찾을 수 없습니다.')
    cli = str(Path(binary).absolute())
    try:
        profile_name = infisical_profile(cli)
        if if_ready and (not profile_name or not active_infisical_project(cli, profile_name)):
            return None
    except subprocess.TimeoutExpired:
        if if_ready:
            return None
        raise ValueError('Infisical 로그인 프로필 조회 시간이 초과되었습니다.') from None
    if not profile_name:
        raise ValueError('Infisical 로그인 프로필이 없습니다. infisical login을 실행하세요.')
    env = os.environ.copy()
    env.pop('INFISICAL_TOKEN', None)
    try:
        return infisical_api_keys(cli, profile_name, env)
    except subprocess.TimeoutExpired:
        raise ValueError('Infisical /ai 목록 조회 시간이 초과되었습니다.') from None


def opencode_auth(opencode, *args, data=None):
    # 키는 stdin으로만 넘긴다. 출력에 키가 섞일 수 있어 오류 원문은 보이지 않는다.
    try:
        result = subprocess.run([opencode, 'auth', *args], cwd='/', input=data, capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired:
        raise ValueError(f'OpenCode auth {args[0]} 시간이 초과됐습니다. 다시 실행하세요.') from None
    if result.returncode:
        raise ValueError(f'OpenCode auth {args[0]} 실패. 터미널에서 opencode auth list로 상태를 확인하세요.')
    return result.stdout


def sync_opencode(opencode, keys):
    """OpenCode에 저장된 bootstrap 계정(ID 접두사)을 Infisical에 맞춘다. 직접 추가한 계정은 건드리지 않는다. 바꾼 개수를 돌려준다."""
    exported = opencode_auth(opencode, 'export')
    try:
        stored = {c['id']: c for c in json.loads(exported) if str(c.get('id', '')).startswith(OPENCODE_ID_PREFIX)}
    except (ValueError, TypeError, KeyError, AttributeError):
        raise ValueError('OpenCode 계정 목록을 해석하지 못했습니다.') from None
    target = {credential_id: {'id': credential_id, 'integrationID': integration, 'label': label, 'active': False,
                              'value': {'type': 'key', 'key': keys[secret]}}
              for secret, credential_id, label, integration in opencode_accounts(keys)}
    changes = 0
    for credential_id, current in stored.items():
        new = target.get(credential_id)
        if new and (current.get('label'), current.get('value')) == (new['label'], new['value']):
            del target[credential_id]
            continue
        opencode_auth(opencode, 'logout', current.get('integrationID', ''), credential_id)
        if new is None:
            changes += 1
        elif current.get('active'):
            new['active'] = True  # 쓰던 계정의 키를 바꿨으면 다시 고른다
    if target:
        opencode_auth(opencode, 'import', data=json.dumps(list(target.values())))
        for credential in target.values():
            if credential['active']:
                opencode_auth(opencode, 'switch', credential['integrationID'], credential['id'])
    return changes + len(target)


def daemon_stopped(cli, home, env):
    # 꺼졌다고 확인된 경우만 참이다. 상태를 모르면 reload 실패를 그대로 알린다.
    try:
        result = subprocess.run([cli, 'daemon', 'status', '--json', '--home', str(home)], env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20)
        return result.returncode == 0 and json.loads(result.stdout).get('localDaemon') == 'stopped'
    except (OSError, subprocess.TimeoutExpired, ValueError, AttributeError):
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--infisical', action='store_true',
                      help='예전 Paseo API provider·프로필 정리, Infisical 키로 음성 키·OpenCode 계정 맞춤')
    mode.add_argument('--openrouter', action='store_true', help='Infisical의 OpenRouter 키를 이 기기의 OpenCode와 (설치돼 있으면) Pi에 등록하고 Paseo OpenCode provider 켜기')
    parser.add_argument('--if-ready', action='store_true', help='Infisical 인증·프로젝트 접근이 준비된 경우에만 키를 읽는다(정리는 항상)')
    parser.add_argument('--home', type=Path, default=Path(os.environ.get('PASEO_HOME') or '~/.paseo').expanduser(), help='로컬 Paseo home')
    parser.add_argument('--no-reload', action='store_true', help='파일만 저장하고 데몬 반영은 생략')
    args = parser.parse_args()
    if args.if_ready and not args.infisical:
        parser.error('--if-ready는 --infisical과 함께 사용하세요.')
    config_path = (args.home.expanduser() / 'config.json').resolve(strict=True)
    original = config_path.read_bytes()
    try:
        config = json.loads(original)
    except json.JSONDecodeError:
        print('Paseo 설정을 읽을 수 없습니다. 파일은 변경하지 않았습니다.', file=sys.stderr)
        return 1
    if not isinstance(config, dict):
        print('Paseo 설정이 객체가 아닙니다. 파일은 변경하지 않았습니다.', file=sys.stderr)
        return 1

    cli = shutil.which('paseo')
    if not cli:
        bundled = Path('/Applications/Paseo.app/Contents/Resources/bin/paseo')
        if os.access(bundled, os.X_OK):
            cli = str(bundled)
    if not args.no_reload and not cli:
        print('Paseo CLI를 찾지 못했습니다. 파일만 바꾸려면 --no-reload를 사용하세요.', file=sys.stderr)
        return 1

    if args.openrouter:
        added = import_openrouter()
        enable_opencode_provider(config)
        if config != json.loads(original):
            save_config(config_path, original, config)
        print(f'OpenRouter 키를 {"·".join(added)}에 등록했습니다.' if added else
              'OpenRouter가 이미 있어 등록을 건너뜁니다. 키를 바꾸려면 opencode auth logout openrouter·pi auth logout openrouter 후 다시 실행하세요.')
        print('Paseo OpenCode provider 켜짐.')
        if args.no_reload:
            print('데몬에는 아직 반영하지 않았습니다 (--no-reload).')
            return 0
        return reload_paseo(cli, config_path.parent, False)

    # 자동 갱신이 매번 실행하므로 --if-ready는 바뀐 것이 있을 때만 출력한다.
    # 예전 API provider 정리는 Infisical 준비·조회 결과와 관계없이 저장한다.
    home = config_path.parent
    providers, profiles, old_files = remove_api_profiles(home, config)
    error, voice_changed = None, False
    try:
        keys = read_infisical_keys(args.if_ready)
    except ValueError as failure:
        keys, error = None, failure
    except OSError:
        keys, error = None, ValueError('Infisical CLI를 실행하지 못했습니다.')
    if keys:
        voice_key = choose_voice_key(config, keys, home)
        voice_changed = bool(voice_key) and sync_voice(config, voice_key)
    if providers or profiles:
        print(f'예전 Paseo API provider {providers}개·프로필 {profiles}개 제거.')
    if keys is not None and (voice_changed or not args.if_ready):
        print('음성 키 맞춤.' if voice_changed else '음성 키 변경 없음.')
    code = 0
    if config != json.loads(original):
        saved = save_config(config_path, original, config)
        if args.no_reload:
            print('데몬에는 아직 반영하지 않았습니다 (--no-reload).')
        else:
            code = reload_paseo(cli, home, args.if_ready)
            if code and args.if_ready:
                # 같은 파일이면 다음 주기가 reload를 건너뛰므로, 되돌려 다음 주기에 다시 맞추게 한다.
                # 저장 뒤 다른 곳에서 바꿨으면 되돌리지 않는다.
                replace_file(config_path, saved, original)
                print('설정을 되돌렸습니다. 다음 주기에 다시 맞춥니다.', file=sys.stderr)
    if not code:
        remove_old_runners(config, old_files)
    if error:
        raise error
    if keys is None:
        return code
    # OpenCode는 Paseo 반영 뒤에 맞춘다. 여기서 실패해도 Paseo 쪽은 이미 끝났다.
    opencode = shutil.which('opencode') or str(Path.home() / '.opencode/bin/opencode')
    synced = sync_opencode(opencode, keys) if os.access(opencode, os.X_OK) else None
    if synced or not args.if_ready:
        print('OpenCode 없음: OpenCode 계정은 건너뜁니다.' if synced is None else
              f'OpenCode API 계정 {synced}개 반영.' if synced else 'OpenCode API 계정 변경 없음.')
    return code


def reload_paseo(cli, home, if_ready):
    # 키를 명령 인자나 환경변수로 전달하지 않는다. CLI 오류에도 키가 출력되지 않게 한다.
    child_env = {k: v for k, v in os.environ.items() if k != 'PASEO_HOST'}
    try:
        result = subprocess.run([cli, 'reload', '--home', str(home)], env=child_env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=45)
    except (OSError, subprocess.TimeoutExpired):
        result = None
    # 자동 실행에서 데몬이 꺼져 있으면 reload 실패를 실패로 보지 않는다. 데몬은 시작할 때 설정을 읽는다.
    # 데몬이 꺼진 기기(앱을 닫은 노트북)에서 자동 갱신이 매번 실패하지 않게 한다.
    if (result is None or result.returncode != 0) and if_ready and daemon_stopped(cli, home, child_env):
        print('Paseo 데몬이 꺼져 있어 reload는 건너뜁니다. 다음에 데몬이 시작할 때 반영됩니다.')
        return 0
    if result is None or result.returncode != 0:
        print('Paseo reload를 확인하지 못했습니다. 해당 호스트의 설정을 다시 로드하세요.', file=sys.stderr)
        return 1
    print('Paseo reload 완료.')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('\n취소했습니다.', file=sys.stderr)
        sys.exit(1)
    except OSError:
        print('설정 파일 접근에 실패했습니다. 경로와 권한을 확인하세요.', file=sys.stderr)
        sys.exit(1)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
