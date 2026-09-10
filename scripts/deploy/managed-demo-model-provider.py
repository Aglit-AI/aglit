"""Remove stale local-proxy launch overrides from a classified demo guest."""
import json
from pathlib import Path
import plistlib
import subprocess

PROXY_KEYS = ('AGLIT_PROXY_DUMMY_TOKEN', 'AGLIT_LOCAL_MODEL_PROXY_BASE_URL')


def clear_demo_proxy_overrides(home=None, run=subprocess.run):
    home = Path(home) if home is not None else Path.home()
    plist = home / 'Library/LaunchAgents/ai.aglit.desktop.managed.plist'
    changed = False
    if plist.exists():
        with plist.open('rb') as stream:
            payload = plistlib.load(stream)
        env = payload.get('EnvironmentVariables') or {}
        for key in PROXY_KEYS:
            if key in env:
                del env[key]
                changed = True
        if changed:
            payload['EnvironmentVariables'] = env
            with plist.open('wb') as stream:
                plistlib.dump(payload, stream)
    for key in PROXY_KEYS:
        run(['/bin/launchctl', 'unsetenv', key], check=True, capture_output=True, timeout=20)
    return {'provider': 'aglit', 'model': 'smart-auto', 'launchProxyOverridesRemoved': True,
            'plistUpdated': changed, 'runningProcessesRestarted': False}


if __name__ == '__main__':
    print(json.dumps(clear_demo_proxy_overrides()))
