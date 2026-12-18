#!/usr/bin/env python3
"""Infisical /ai의 OpenRouter·DeepSeek 키를 이 기기의 Pi에 등록한다. Paseo 없이 동작한다."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile


INFISICAL_DOMAIN = "https://app.infisical.com/api"
INFISICAL_PROJECT_ID = "7cc30bec-94ce-45b0-b1c7-e1613de839fd"
API_KEY = re.compile(r'sk-[A-Za-z0-9_-]+')
OPENROUTER_SECRET = 'OPENROUTER_API_KEY'
DEEPSEEK_SECRET = 'DEEPSEEK_API_KEY'
PI_PROVIDERS = {
    'openrouter': {
        'label': 'OpenRouter',
        'secret': OPENROUTER_SECRET,
        'env': 'OPENROUTER_API_KEY',
        'pattern': re.compile(r'sk-or-[A-Za-z0-9_-]+'),
        'doc': 'agents/paseo.md의 OpenRouter 가져오기',
    },
    'deepseek': {
        'label': 'DeepSeek',
        'secret': DEEPSEEK_SECRET,
        'env': 'DEEPSEEK_API_KEY',
        'pattern': API_KEY,
        'doc': 'agents/orca.md의 DeepSeek 가져오기',
    },
}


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


def pi_agent_dir():
    try:
        return Path(os.environ.get('PI_CODING_AGENT_DIR') or '~/.pi/agent').expanduser()
    except RuntimeError:  # 없는 사용자의 ~user 경로
        raise ValueError('Pi 설정 경로(PI_CODING_AGENT_DIR, 기본 ~/.pi/agent)를 해석하지 못했습니다.') from None


def pi_auth(pi_dir):
    """Pi auth.json의 (원래 바이트, 내용). 없으면 (None, {})."""
    path = pi_dir / 'auth.json'
    original = path.read_bytes() if path.exists() else None
    try:
        auth = json.loads(original) if original else {}
    except (ValueError, RecursionError):  # 깨진 JSON·인코딩, 지나치게 깊은 중첩
        auth = None
    if not isinstance(auth, dict):
        raise ValueError('Pi auth.json을 읽을 수 없습니다. 파일은 변경하지 않았습니다.')
    return original, auth


def pi_store_provider(pi, pi_dir, original, auth, provider, key):
    """pi auth login --api-key는 대화형 터미널을 요구한다. 다른 provider 값은 두고 지정한 provider만 더해 원자적으로 바꾼다."""
    spec = PI_PROVIDERS[provider]
    pi_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    auth = auth | {provider: {'type': 'api_key', 'key': key}}
    path, data = pi_dir / 'auth.json', (json.dumps(auth, indent=2) + '\n').encode()
    replace_file(path, original, data)
    # 확인이 성공하지 않으면(실패·시간 초과·실행 불가·중단) 다음 실행이 이미 있다고 건너뛰지 않게 되돌린다.
    ready = False
    try:
        # pi auth check는 키가 로컬에 있는지만 보고 원격에서 유효한지는 확인하지 않는다.
        # 환경변수 키가 있으면 auth.json과 관계없이 ready가 되므로 빼고 확인한다.
        env = {k: v for k, v in os.environ.items() if k != spec['env']}
        ready = subprocess.run([pi, 'auth', 'check', '--provider', provider], cwd='/', stdin=subprocess.DEVNULL, env=env,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30).returncode == 0
    except (subprocess.TimeoutExpired, OSError):
        pass
    except BaseException:
        # 중단은 그대로 전파하되, 되돌린 결과는 알린다.
        print(pi_restore_message(f'Pi {spec["label"]} 키 확인(pi auth check)이 중단됐습니다.',
                                 restore_pi_auth(path, original, data), path, provider), file=sys.stderr)
        raise
    if not ready:
        raise ValueError(pi_restore_message(
            f'Pi에 넣은 {spec["label"]} 키를 pi auth check --provider {provider}로 확인하지 못했습니다.',
            restore_pi_auth(path, original, data), path, provider))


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


def pi_restore_message(cause, result, path, provider='openrouter'):
    if result == 'restored':
        return f'{cause} auth.json을 원래대로 되돌렸습니다.'
    if result == 'changed':
        return f'{cause} 그사이 auth.json이 바뀌어 되돌리지 않았습니다. pi auth check --provider {provider}로 확인하세요.'
    return (f'{cause} 권한·파일 접근 오류로 auth.json을 되돌리지 못했습니다. 확인되지 않은 키가 남아 있을 수 있습니다. '
            f'{path}의 권한과 {provider} 항목을 확인한 뒤 필요하면 삭제하세요.')


def pi_provider_key(provider):
    spec = PI_PROVIDERS[provider]
    infisical = shutil.which('infisical')
    if not infisical:
        raise ValueError(f'{spec["label"]} 키를 가져오려면 Infisical CLI가 필요합니다.')
    profile = infisical_profile(infisical)
    if not profile:
        raise ValueError('Infisical 로그인 프로필이 없습니다. infisical login을 실행하세요.')
    env = os.environ.copy()
    env.pop('INFISICAL_TOKEN', None)
    key = infisical_secret(infisical, profile, spec['secret'], env)
    if not spec['pattern'].fullmatch(key):
        raise ValueError(f'{spec["label"]} 키를 가져오지 못했습니다. Infisical 로그인과 접근 권한을 확인하세요.')
    return key


def import_pi_provider(provider):
    """Infisical의 API 키를 Pi auth.json(PI_CODING_AGENT_DIR, 기본 ~/.pi/agent)에 넣는다.
    넣었으면 True, 이미 해당 provider가 있으면 건너뛰고 False."""
    spec = PI_PROVIDERS[provider]
    pi = shutil.which('pi')
    if not pi:
        raise ValueError(f'Pi 없음: Pi를 설치한 뒤 다시 실행하세요({spec["doc"]}).')
    pi_dir = pi_agent_dir()
    original, auth = pi_auth(pi_dir)
    if provider in auth:
        return False
    try:
        pi_store_provider(pi, pi_dir, original, auth, provider, pi_provider_key(provider))
    except subprocess.TimeoutExpired:
        raise ValueError('Infisical 요청 시간이 초과됐습니다. 다시 실행하세요.') from None
    return True


def register(provider):
    # Pi auth.json만 바꾼다. Paseo 설정은 바꾸지 않으므로 reload하지 않는다.
    label = PI_PROVIDERS[provider]['label']
    print(f'{label} 키를 Pi에 등록했습니다.' if import_pi_provider(provider) else
          f'Pi에 {label}가 이미 있어 등록을 건너뜁니다. 키를 바꾸려면 pi auth logout {provider} 후 다시 실행하세요.')
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    for provider, spec in PI_PROVIDERS.items():
        mode.add_argument(f'--{provider}', dest='provider', action='store_const', const=provider,
                          help=f'{spec["label"]} 키를 등록')
    return register(parser.parse_args().provider)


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
