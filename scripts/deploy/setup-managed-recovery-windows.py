"""Operator-side Windows adapter for setup-managed-recovery-ssh.py.

Only grant public keys cross devices. The command private key is generated on
the verified manager. Host forwarding is limited to the verified guest's SSH port.
"""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import uuid
from managed_recovery_operator import BASE_SSH, ManagerTransport, run


def windows_setup(args, root):
    registry = json.loads((root / 'packages/public-api/src/worker/managed-device-registry.json').read_text())

    def device(device_id, platform):
        matches = [d for d in registry if d.get('deviceId') == device_id and d.get('platform') == platform]
        if len(matches) != 1 or not matches[0].get('deviceIdentity', {}).get('publicKeyFingerprint'):
            raise ValueError('Requires an exact registered device with seeded identity')
        return matches[0]

    target = device(args.target_device_id, 'win')
    manager = device(args.manager_device_id, 'mac')
    expected_host = target.get('rolloutHostDns') or target.get('dns')
    if (args.windows_target_host.split('@')[-1] != expected_host or target.get('runtimeTarget', 'vm') != 'vm'
            or not re.fullmatch(r'[A-Za-z0-9_-]+', args.windows_runtime_user)):
        raise ValueError('Windows target host/runtime user differs from registered guest scope')
    if args.revoke:
        args.resume = True
    password = os.environ.get('AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD')
    if not password:
        # Use the same configured guest bootstrap credential as the existing deploy path.
        deploy = (root / 'scripts/deploy/deploy-remote-windows-app.sh').read_text()
        match = re.search(r'GUEST_PASSWORD="\$\{AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD:-(.*?)\}"', deploy)
        if not match:
            raise ValueError('Existing Windows guest bootstrap credential unavailable')
        password = match.group(1)
    base_ssh = BASE_SSH
    transport = ManagerTransport(args, manager, args.windows_target_host)
    alias = transport.alias
    transport.preflight(revoke=args.revoke)
    # Preflight validates the target and manager before either creates a grant key.
    config = {'targetDeviceId': args.target_device_id, 'managerDeviceId': args.manager_device_id,
        'vmName': target['vmName'], 'runtimeUser': args.windows_runtime_user,
        'publicKeyFingerprint': target['deviceIdentity']['publicKeyFingerprint'],
        'guestUser': os.environ.get('AGLIT_MANAGED_WINDOWS_GUEST_USER', 'aglit'),
        'guestPassword': password, 'managerPublicKey': 'ssh-ed25519 AAAA ' + alias,
        'handlerBase64': base64.b64encode((root / 'scripts/deploy/managed-recovery-ssh-command.cjs').read_bytes()).decode(),
        'allowRepair': bool(args.allow_repair), 'resume': bool(args.resume), 'revoke': bool(args.revoke), 'preflight': True}
    powershell = (root / 'scripts/deploy/setup-managed-recovery-windows.ps1').read_text()
    staged_name = 'aglit-managed-recovery-' + uuid.uuid4().hex + '.ps1'

    def host_setup():
        stage = "[IO.File]::WriteAllBytes((Join-Path $env:TEMP '" + staged_name + "'),[Convert]::FromBase64String([Console]::In.ReadToEnd()))"
        encoded_stage = base64.b64encode(stage.encode('utf-16le')).decode()
        run(base_ssh + [args.windows_target_host, 'powershell -NoProfile -NonInteractive -EncodedCommand ' + encoded_stage],
            base64.b64encode(powershell.encode()).decode())
        invoke = "try { & (Join-Path $env:TEMP '" + staged_name + "') } finally { Remove-Item -LiteralPath (Join-Path $env:TEMP '" + staged_name + "') -Force }"
        encoded_invoke = base64.b64encode(invoke.encode('utf-16le')).decode()
        output = run(base_ssh + [args.windows_target_host,
            'powershell -NoProfile -NonInteractive -EncodedCommand ' + encoded_invoke], json.dumps(config), timeout=600)
        lines = [line for line in output.splitlines() if line.startswith('{')]
        if not lines:
            raise ValueError('Windows setup returned no structured evidence')
        result = json.loads(lines[-1])
        if not result.get('success'):
            raise ValueError('Windows setup returned failure')
        return result

    preflight = host_setup()
    if args.preflight:
        print(json.dumps({'success': True, 'preflight': True, 'targetDeviceId': args.target_device_id,
            'managerDeviceId': args.manager_device_id, 'guest': preflight}))
        return
    public_key = transport.public_key(resume=bool(args.resume))
    config['managerPublicKey'] = public_key
    config['preflight'] = False
    result = host_setup()
    if args.revoke:
        transport.remove()
        print(json.dumps({'success': True, 'revoked': True, 'targetDeviceId': args.target_device_id,
            'managerDeviceId': args.manager_device_id}))
        return
    transport.configure(result['guestIp'], args.windows_runtime_user, result['hostKey'])
    proof = transport.verify()
    print(json.dumps({'success': True, 'targetDeviceId': args.target_device_id,
        'managerDeviceId': args.manager_device_id, 'allowRepair': args.allow_repair, 'proof': proof}))
