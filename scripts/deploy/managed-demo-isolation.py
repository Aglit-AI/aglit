"""Read-only release gate for demo guests; reports categories, never file contents."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys


def audit_demo_guest(home=None, app=None, run=subprocess.run, clean_replacement_preflight=False):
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

    findings.update(audit_bundle(app)['findings'])
    result = {'demoIsolationVerified': not findings, 'findings': sorted(findings)}
    if clean_replacement_preflight and findings and findings <= {
        'first_party_source_map', 'first_party_typescript_source'
    }:
        result['cleanReplacementRequired'] = True
    return result


def is_first_party(parts):
    # A nested third-party dependency remains third-party. First-party workspace
    # packages must not disappear merely because the packager uses node_modules.
    if 'node_modules' in parts:
        index = len(parts) - 1 - list(reversed(parts)).index('node_modules')
        return len(parts) > index + 1 and parts[index + 1] == '@aglit-ai'
    return 'vendor' not in parts


def source_category(parts):
    if not is_first_party(parts):
        return None
    name = parts[-1]
    if name.endswith('.map'):
        return 'first_party_source_map'
    if name.endswith(('.ts', '.tsx', '.mts', '.cts')) and not name.endswith(('.d.ts', '.d.mts', '.d.cts')):
        return 'first_party_typescript_source'
    return None


def inspect_bundle(app):
    resources = Path(app) / 'Contents/Resources'
    findings, source_files = set(), []
    if not resources.is_dir():
        return {'installed_runtime_unavailable'}, source_files
    def walk_error(_error):
        findings.add('runtime_inventory_unavailable')
    for root, dirs, files in os.walk(resources, onerror=walk_error):
        folder = Path(root)
        for name in dirs + files:
            entry = folder / name
            if entry.is_symlink():
                if entry.is_dir() and is_first_party(entry.relative_to(resources).parts):
                    findings.add('runtime_first_party_directory_symlink')
                try:
                    entry.resolve(strict=True).relative_to(resources.resolve())
                except (OSError, RuntimeError, ValueError):
                    findings.add('runtime_external_or_broken_symlink')
        if '.git' in dirs:
            findings.add('runtime_git_metadata')
            dirs.remove('.git')
        for name in files:
            entry = folder / name
            parts = entry.relative_to(resources).parts
            category = source_category(parts)
            if category:
                findings.add(category)
                source_files.append(entry)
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
                    if name == '.git':
                        findings.add('runtime_git_metadata')
                    category = source_category(current)
                    if category:
                        findings.add(category)
                    inspect(child, current)
            inspect(header)
        except (OSError, ValueError, struct.error, AttributeError):
            findings.add('runtime_archive_inventory_unavailable')
    return findings, source_files


def audit_bundle(app):
    findings, _files = inspect_bundle(app)
    return {'bundleIsolationVerified': not findings, 'findings': sorted(findings)}


def strip_bundle_source(app):
    app = Path(app)
    # This operation is only for a staged, unsigned release artifact.
    resolved = app.resolve()
    if (app.is_symlink() or Path('/Applications') in resolved.parents
            or Path.home() / 'Applications' in resolved.parents):
        raise ValueError('Refusing source stripping on an installed app or symlink')
    findings, source_files = inspect_bundle(app)
    blocking = findings - {'first_party_source_map', 'first_party_typescript_source'}
    if blocking:
        return {'bundleIsolationVerified': False, 'findings': sorted(findings), 'removedFiles': 0}
    for entry in source_files:
        entry.unlink()
    result = audit_bundle(app)
    return {**result, 'removedFiles': len(source_files)}


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', nargs='?')
    parser.add_argument('--bundle-only', action='store_true')
    parser.add_argument('--strip-source', action='store_true')
    parser.add_argument('--clean-replacement-preflight', action='store_true')
    args = parser.parse_args()
    if args.bundle_only or args.strip_source:
        if not args.app:
            parser.error('An explicit staged app path is required')
        result = strip_bundle_source(args.app) if args.strip_source else audit_bundle(args.app)
        verified = result['bundleIsolationVerified']
    else:
        result = audit_demo_guest(app=args.app, clean_replacement_preflight=args.clean_replacement_preflight)
        verified = result['demoIsolationVerified'] or result.get('cleanReplacementRequired', False)
    print(json.dumps(result))
    raise SystemExit(0 if verified else 1)
