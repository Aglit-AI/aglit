"""Read-only release gate for demo guests; reports categories, never file contents."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys


def audit_demo_guest(home=None, app=None, run=subprocess.run):
    home = Path(home) if home is not None else Path.home()
    app = Path(app) if app is not None else Path('/Applications/Aglit AI.app')
    findings = set()
    # Demo artifacts may live in a historically named aglit-ai directory. The
    # directory name alone does not prove it contains the proprietary repository.
    projects = home / 'Projects'
    if projects.exists():
        for root, dirs, files in os.walk(projects):
            folder = Path(root)
            if '.git' in dirs:
                config = folder / '.git/config'
                if config.exists() and 'aglit-ai' in config.read_text(errors='replace'):
                    findings.add('proprietary_repository_remote')
            if (folder / 'packages/desktop-app/api/src').exists() or (folder / 'packages/public-api/src/worker').exists():
                findings.add('proprietary_source_checkout')
            dirs[:] = [name for name in dirs if name not in ('.git', 'node_modules', '.next', 'dist')]

    keychain = home / 'Library/Keychains/aglit-signing.keychain-db'
    keychain_sets = [[]] + ([[str(keychain)]] if keychain.exists() else [])
    for keychains in keychain_sets:
        result = run(['/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning', *keychains],
                     capture_output=True, text=True, timeout=20)
        if result.returncode:
            findings.add('signing_identity_inventory_unavailable')
        elif any(label in result.stdout for label in (
            'Developer ID Application: Aglit AI', 'Apple Distribution: Aglit AI')):
            findings.add('production_signing_identity')

    resources = app / 'Contents/Resources'
    if not resources.is_dir():
        findings.add('installed_runtime_unavailable')
    else:
        for root, dirs, files in os.walk(resources):
            dirs[:] = [name for name in dirs if name not in ('node_modules', 'vendor')]
            if '.git' in dirs:
                findings.add('runtime_git_metadata')
                dirs.remove('.git')
            if any(name.endswith('.map') for name in files):
                findings.add('first_party_source_map')
        archive = resources / 'app.asar'
        if archive.exists():
            try:
                with archive.open('rb') as stream:
                    prefix = stream.read(16)
                    size = struct.unpack_from('<I', prefix, 12)[0]
                    if size > 32 * 1024 * 1024:
                        raise ValueError('oversized header')
                    header = json.loads(stream.read(size))
                def inspect(entry, parts=()):
                    for name, child in entry.get('files', {}).items():
                        current = (*parts, name)
                        if name in ('node_modules', 'vendor'):
                            continue
                        if name == '.git':
                            findings.add('runtime_git_metadata')
                        if name.endswith('.map'):
                            findings.add('first_party_source_map')
                        if name.endswith(('.ts', '.tsx')) and not name.endswith('.d.ts'):
                            findings.add('first_party_typescript_source')
                        inspect(child, current)
                inspect(header)
            except (OSError, ValueError, struct.error):
                findings.add('runtime_archive_inventory_unavailable')
    return {'demoIsolationVerified': not findings, 'findings': sorted(findings)}


if __name__ == '__main__':
    result = audit_demo_guest(app=sys.argv[1] if len(sys.argv) > 1 else None)
    print(json.dumps(result))
    raise SystemExit(0 if result['demoIsolationVerified'] else 1)
