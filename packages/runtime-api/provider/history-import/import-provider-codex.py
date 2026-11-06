#!/usr/bin/env python3
"""Offline owner-plan conversion. No discovery, credentials, model turns or resume.

The caller must obtain the original device/employee paths through its existing
owner capability. This CLI does not turn plan IDs into runtime authorization.
By default it only returns a content-free dry-run manifest. Existing Codex
histories are preserved in their original homes, never rewritten.
"""
from __future__ import annotations

import argparse
import base64
from dataclasses import replace
from datetime import datetime
import hashlib
import json
import re
from pathlib import Path
import sys
import uuid

PIN = json.loads(Path(__file__).with_name('session-migrate-pin.json').read_text())
MAX_SOURCE_BYTES = 256 * 1024 * 1024
UUID_NAMESPACE = uuid.UUID('2d494f83-6570-53c5-b6cf-348aa4ca8696')
# These adapters consume a single explicitly selected transcript. Database and
# multi-file formats need a separately qualified source closure before use.
SINGLE_FILE_INPUTS = {'claude', 'pi', 'omp', 'opencode', 'muse', 'qwen', 'kilo'}


def source_snapshot(source, source_format):
    """Hash only the explicitly selected native source, including Grok's two-file closure."""
    if source_format == 'grok':
        if source.is_symlink() or not source.is_dir():
            raise ValueError('Expected an explicit native Grok session directory')
        files = [source / 'summary.json', source / 'updates.jsonl']
        for file in files:
            beneath(str(file), source)
            digest(file)
        data = [file.read_bytes() for file in files]
        size = sum(len(value) for value in data)
        if size > MAX_SOURCE_BYTES:
            raise ValueError('Grok source exceeds the conversion budget')
        return hashlib.sha256(b'\0'.join(data)).hexdigest(), size
    return digest(source), source.stat().st_size


def closed(value, required, optional=()):
    if not isinstance(value, dict) or set(value) - set(required) - set(optional) or set(required) - set(value):
        raise ValueError('Unknown or missing plan fields')


def digest(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_SOURCE_BYTES:
        raise ValueError('Expected a bounded regular source file')
    return hashlib.sha256(path.read_bytes()).hexdigest()


def beneath(path, root):
    path = Path(path)
    if not path.is_absolute() or path.resolve() != path or not path.is_relative_to(root):
        raise ValueError('Path must stay in the original owner root without symlinks')
    return path


def validate_plan(plan):
    closed(plan, ('kind', 'owner', 'entries'))
    if plan['kind'] != 'aglit-offline-codex-import-plan-v1':
        raise ValueError('Unsupported import plan')
    owner = plan['owner']
    closed(owner, ('deviceId', 'employeeId', 'accountNamespace', 'profileRoot', 'employeeRoot'))
    if any(not isinstance(owner[k], str) or not owner[k].strip() for k in owner):
        raise ValueError('Original owner binding is required')
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', owner['employeeId']):
        raise ValueError('Invalid original employee binding')
    profile = Path(owner['profileRoot'])
    if not profile.is_absolute() or profile.resolve() != profile:
        raise ValueError('Original profile must already be resolved')
    employee = beneath(owner['employeeRoot'], profile)
    if employee != profile / 'agents' / owner['employeeId']:
        raise ValueError('Employee root conflicts with the original profile')
    if not isinstance(plan['entries'], list) or not 1 <= len(plan['entries']) <= 100:
        raise ValueError('An explicit bounded list of sources is required')
    seen = set()
    total_bytes = 0
    for entry in plan['entries']:
        closed(entry, ('sourcePath', 'sourceFormat', 'sourceSha256', 'targetHome', 'cwd', 'startedAt'), ('artifactReferences',))
        if not isinstance(entry['startedAt'], str) or 'T' not in entry['startedAt']:
            raise ValueError('A stable original start timestamp is required')
        started = datetime.fromisoformat(entry['startedAt'].replace('Z', '+00:00'))
        if started.tzinfo is None:
            raise ValueError('A stable original start timestamp is required')
        source = beneath(entry['sourcePath'], employee)
        beneath(entry['targetHome'], employee)
        beneath(entry['cwd'], employee)
        if source in seen:
            raise ValueError('Duplicate source in owner plan')
        seen.add(source)
        if not isinstance(entry['sourceSha256'], str) or not re.fullmatch(r'[a-f0-9]{64}', entry['sourceSha256']):
            raise ValueError('Invalid source hash')
        if entry['sourceFormat'] not in SINGLE_FILE_INPUTS | {'grok', 'codex'}:
            raise ValueError('Source format needs an explicit bounded native source adapter')
        source_hash, source_size = source_snapshot(source, entry['sourceFormat'])
        if source_hash != entry['sourceSha256']:
            raise ValueError('Source changed since the owner plan was issued')
        total_bytes += source_size
        if total_bytes > MAX_SOURCE_BYTES:
            raise ValueError('Plan exceeds the bounded in-memory conversion budget')
        refs = entry.get('artifactReferences', [])
        if not isinstance(refs, list) or any(not isinstance(r, str) or not r.startswith('/session-assets/' + owner['employeeId'] + '/') or '?' in r or '#' in r for r in refs):
            raise ValueError('Only original session-scoped artifact references are retained')
    return employee


def verify_loaded_library(source_root):
    for name, module in tuple(sys.modules.items()):
        if name != 'session_migrate' and not name.startswith('session_migrate.'):
            continue
        origin = getattr(module, '__file__', None)
        if not isinstance(origin, str):
            raise ValueError('Unverified preloaded session-migrate module')
        resolved = Path(origin).resolve()
        if not resolved.is_relative_to(source_root):
            raise ValueError('Preloaded session-migrate module has a foreign origin')
        relative = str(resolved.relative_to(source_root))
        if relative not in PIN['files'] or digest(resolved) != PIN['files'][relative]:
            raise ValueError('Preloaded session-migrate module is not pinned')


def load_pinned_library(source_root):
    source_root = Path(source_root).resolve()
    for name, expected in PIN['files'].items():
        if digest(source_root / name) != expected:
            raise ValueError('Pinned session-migrate source mismatch: ' + name)
    if any((source_root / 'src/session_migrate').rglob('*.pyc')):
        raise ValueError('Use a clean pinned source directory without compiled bytecode')
    actual = {str(p.relative_to(source_root)) for p in (source_root / 'src/session_migrate').rglob('*.py')}
    if actual != {name for name in PIN['files'] if name.endswith('.py')}:
        raise ValueError('Unreviewed session-migrate modules')
    verify_loaded_library(source_root)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(source_root / 'src'))
    from session_migrate.conversion import ConversionOptions, convert_session, load_session
    from session_migrate.formats.codex import rollout_relative_path
    from session_migrate.model import AgentFormat, TargetFormat, EventKind
    from session_migrate.formats.common import valid_rfc3339
    verify_loaded_library(source_root)
    return ConversionOptions, convert_session, load_session, rollout_relative_path, AgentFormat, TargetFormat, EventKind, valid_rfc3339


def deny_execution(event, args):
    if event.startswith(('subprocess.', 'socket.')) or event in {'os.system', 'os.exec', 'os.posix_spawn', 'pty.spawn'}:
        raise PermissionError('Offline conversion cannot start processes or use the network')


def convert_owner_plan(plan, upstream_source):
    """Return artifacts in memory; the native owner chooses when to install them."""
    validate_plan(plan)
    # No downloaded installer/CLI is run. Only hash-pinned library functions are imported.
    sys.addaudithook(deny_execution)
    Options, convert, load, relative_path, Format, Target, EventKind, valid_time = load_pinned_library(upstream_source)
    results = []
    owner = plan['owner']
    for entry in plan['entries']:
        source = Path(entry['sourcePath'])
        if entry['sourceFormat'] == 'codex':
            results.append({'status': 'PRESERVE', 'source': str(source), 'sourceSha256': entry['sourceSha256']})
            continue
        if not valid_time(entry['startedAt']):
            raise ValueError('Original owner timestamp must be valid RFC3339')
        session = load(source, Format(entry['sourceFormat']))
        if any(event.kind in {EventKind.TOOL_CALL, EventKind.TOOL_RESULT} and not event.tool_call_id for event in session.events):
            raise ValueError('Missing tool IDs require a qualified deterministic repair plan')
        if session.source_sha256 != entry['sourceSha256'] or source_snapshot(source, entry['sourceFormat'])[0] != entry['sourceSha256']:
            raise ValueError('Source changed during conversion')
        identity = json.dumps([owner['deviceId'], owner['employeeId'], owner['accountNamespace'], entry['sourceFormat'], str(source), session.session_id], separators=(',', ':'))
        target_id = str(uuid.uuid5(UUID_NAMESPACE, identity))
        timestamp_fallback = not valid_time(session.started_at)
        if timestamp_fallback:
            session = replace(session, started_at=entry['startedAt'])
        artifact = convert(session, Options(target_format=Target.CODEX, session_id=target_id, cwd=Path(entry['cwd'])))
        target = Path(entry['targetHome']) / relative_path(target_id, artifact.timestamp)
        manifest = artifact.manifest(output_path=target)
        manifest.update(kind='aglit-offline-codex-import-v1', upstreamCommit=PIN['commit'], owner=dict(owner),
                        artifactReferences=entry.get('artifactReferences', []), nativeIndexAuthority='codex',
                        nativeBindingVerified=False, sourceTimestampFallback=timestamp_fallback,
                        targetBindingProposal={'version': 1, 'originalDeviceId': owner['deviceId'],
                            'employeeId': owner['employeeId'], 'accountNamespace': owner['accountNamespace'],
                            'threadId': target_id, 'originalCodexHome': entry['targetHome'], 'rolloutPath': str(target)},
                        limitations=['Private reasoning and runtime configuration are not migrated.',
                                     'Legacy tool records may not appear as native UI items.',
                                     'Original session artifacts remain at their original scoped references.'])
        results.append({'status': 'CONVERTED', 'target': str(target), 'nativeBytes': artifact.native_bytes,
                        'manifest': manifest})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--plan', type=Path, required=True)
    parser.add_argument('--upstream-source', type=Path, required=True)
    parser.add_argument('--emit-native', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    results = convert_owner_plan(json.loads(args.plan.read_text()), args.upstream_source)
    # Installation and native verification are owned by the Node entry point;
    # this pure serializer never starts provider processes or writes history.
    print(json.dumps({'kind': 'aglit-offline-codex-import-dry-run-v1', 'upstreamCommit': PIN['commit'],
                      'inferenceCalls': 0, 'sourcePreserved': True,
                      'entries': [{**{k: v for k, v in r.items() if k != 'nativeBytes'},
                                   **({'nativeBase64': base64.b64encode(r['nativeBytes']).decode('ascii')}
                                      if args.emit_native and 'nativeBytes' in r else {})}
                                  for r in results]}, indent=2))


if __name__ == '__main__':
    main()
