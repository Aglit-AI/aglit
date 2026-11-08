#!/usr/bin/env python3
"""Qualify a Dev native image from real, same-source native retrieval evidence.

This creates a new output generation. It never changes the unqualified image,
native homes, SQLite databases, profile selector, global Codex or authentication.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import runpy
import shutil
import stat
import tempfile
import time


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(file):
    value = hashlib.sha256()
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def original(file, limit=1048576, private=True):
    file = file.absolute()
    same = lambda a, b: os.path.normcase(str(a)) == os.path.normcase(str(b))
    require(same(file.resolve(strict=True), file) and not file.is_symlink(),
            'Original canonical evidence required')
    before = file.lstat()
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= limit,
            'Bounded original evidence required')
    if os.name != 'nt':
        require(before.st_uid == os.getuid() and (not private or before.st_mode & 0o077 == 0),
                'Private original evidence owner required')
    data = file.read_bytes()
    after = file.lstat()
    require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
            (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
            'Evidence changed while reading')
    value = json.loads(data)
    require(isinstance(value, dict), 'Structured native evidence required')
    return value, hashlib.sha256(data).hexdigest()



def rollout_evidence(file, home, thread_id):
    file = file.absolute()
    require(file.resolve(strict=True) == file and file.is_relative_to(home / 'sessions')
            and not file.is_symlink() and file.suffix == '.jsonl', 'Original contained native rollout required')
    before = file.lstat()
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= 4 * 1024**2,
            'Bounded original rollout required')
    if os.name != 'nt':
        require(before.st_uid == os.getuid(), 'Original rollout owner required')
    descriptor = os.open(file, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    with os.fdopen(descriptor, 'rb') as stream:
        opened = os.fstat(stream.fileno())
        require((opened.st_dev, opened.st_ino) == (before.st_dev, before.st_ino), 'Rollout identity changed')
        data = stream.read(4 * 1024**2 + 1)
    after = file.lstat()
    require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
            (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)
            and len(data) == before.st_size, 'Native rollout changed while reviewing')
    rows = [json.loads(line) for line in data.decode('utf-8', errors='strict').splitlines() if line]
    metadata = [row.get('payload', {}) for row in rows if row.get('type') == 'session_meta']
    require(len(metadata) == 1 and metadata[0].get('id') == thread_id
            and rows[-1].get('type') == 'event_msg'
            and rows[-1].get('payload', {}).get('type') == 'task_complete',
            'Genuine completed original native thread required')
    return {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
            'device': before.st_dev, 'inode': before.st_ino,
            'modifiedNs': before.st_mtime_ns, 'changedNs': before.st_ctime_ns}


def native_read_proof(value):
    return (value.get('completed') is True and value.get('defaultCodeModeQualified') is True
            and value.get('verifiedNativeCrossPeer') is True and value.get('unexpected') == []
            and value.get('originalGenerationRootUnchanged') is True
            and {'memories.search', 'memories.read'} <= set(value.get('callNames', []))
            and set(value.get('callNames', [])) <= {'memories.search', 'memories.read'}
            and value.get('narrowedOriginalDevicePath') is True
            and value.get('brokerIdentityStable') is True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['artifacts', 'profile', 'journal', 'tools-proof', 'generation-proof',
                 'generation-metadata', 'export-proof', 'cross-proof', 'peer-read-proof', 'rollout-evidence']:
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--check-only', action='store_true')
    parser.add_argument('--output', type=Path)
    options = parser.parse_args()
    require(options.check_only != bool(options.output), 'Choose check-only or one new qualified output')
    root = Path(__file__).resolve().parents[2]
    validate = runpy.run_path(str(root / 'scripts/codex/package-native-memory-runtime.py'))['validate']
    artifacts = options.artifacts.resolve(strict=True)
    receipt = validate(root, artifacts, False)
    require(receipt.get('verifiedRetrieval') is False, 'Preserve already-qualified native images')
    require(receipt['platform'] == {'Darwin': 'darwin', 'Windows': 'win32'}.get(platform.system())
            and receipt['arch'] == {'arm64': 'arm64', 'aarch64': 'arm64', 'amd64': 'x64',
                                    'x86_64': 'x64'}.get(platform.machine().lower()),
            'Qualify on the original runtime platform')
    profile = options.profile.resolve(strict=True)
    descriptor = profile / 'native-memory-backend.json'
    owner = original(descriptor, 4096)[0].get('ownerBinding')
    require(isinstance(owner, str) and re.fullmatch('[a-f0-9]{64}', owner),
            'Current original native account required')
    evidence = {}
    hashes = {}
    for name in ['journal', 'tools_proof', 'generation_proof', 'generation_metadata',
                 'export_proof', 'cross_proof', 'peer_read_proof', 'rollout_evidence']:
        evidence[name], hashes[name] = original(getattr(options, name))
    journal, tools, generation, metadata, exported, cross, peer = (
        evidence[name] for name in ['journal', 'tools_proof', 'generation_proof',
                                    'generation_metadata', 'export_proof', 'cross_proof', 'peer_read_proof'])
    for name in ['employeeId', 'sessionId', 'threadId']:
        require(isinstance(journal.get(name), str) and
                re.fullmatch('[A-Za-z0-9_-]{1,128}', journal[name]), 'Original QA identity required')
    home = profile / 'agents' / journal['employeeId'] / 'sessions' / journal['sessionId'] / '.codex-home' / '.codex'
    require(home.resolve(strict=True) == home and Path(journal.get('codexHome', '')) == home
            and metadata.get('threadId') == journal['threadId']
            and metadata.get('sessionId') == journal['sessionId'], 'Original admitted QA home required')
    saved_rollout = evidence['rollout_evidence']
    require(saved_rollout.get('capturedAfterGenerationAndCross') is True
            and saved_rollout.get('threadId') == journal['threadId']
            and saved_rollout.get('sessionId') == journal['sessionId'],
            'Explicit post-generation qualification baseline required')
    original_rollout = Path(journal['rolloutPath'])
    current_rollout = rollout_evidence(original_rollout, home, journal['threadId'])
    require(saved_rollout.get('rollout') == current_rollout, 'Original rollout differs from qualification baseline')
    source = receipt['sourceCommit']
    compiled = receipt['compiledSourceCommit']
    manifest_hash = hashlib.sha256(compact(receipt['runtimeFiles'])).hexdigest()
    for proof in [tools, generation, cross]:
        require(proof.get('sourceCommit') == source and proof.get('ownerBinding') == owner,
                'Same-source original-owner native evidence required')
        if 'compiledSourceCommit' in proof:
            require(proof['compiledSourceCommit'] == compiled, 'Native compiled source changed')
        if 'runtimeManifestSha256' in proof:
            require(proof['runtimeManifestSha256'] == manifest_hash, 'Native runtime evidence changed')
    require(cross.get('runtimeManifestSha256') == manifest_hash
            and cross.get('generation') == receipt['generation'], 'Full native image-bound cross proof required')
    expected_tools = {'memories.add_ad_hoc_note', 'memories.list', 'memories.search', 'memories.read'}
    calls = tools.get('calls', [])
    require(tools.get('completed') is True and tools.get('realTurnCompleted') is True
            and tools.get('verifiedLocalTools') is True and tools.get('defaultCodeModeQualified') is True
            and tools.get('originalPrefixShaUnchanged') is True and tools.get('noteHashMatches') is True
            and tools.get('unexpectedToolCalls') == 0
            and expected_tools <= {call.get('name') for call in calls}
            and all(call.get('name') in expected_tools and call.get('nativeCodeMode') is True
                    and call.get('outputPresent') is True and not call.get('errorReturned') for call in calls),
            'Real default native four-tool execution required')
    require(generation.get('completed') is True and generation.get('rolloutShaUnchanged') is True
            and generation.get('managedCallback') is False
            and generation.get('nativeDefaultIdleHours') == 6
            and generation.get('qaIdleHoursOverride') in (None, 1, 6),
            'Real settled original-root generation required')
    state = metadata.get('databases', {}).get('state_5.sqlite', {})
    own = state.get('ownThread', {})
    watermark = own.get('updated_at')
    require(state.get('threadCount') == 1 and own.get('memory_mode') == 'enabled'
            and own.get('archived_at') is None and isinstance(watermark, int) and watermark > 0,
            'Original enabled single-root metadata required')
    stores = [value for key, value in metadata.get('databases', {}).items()
              if key in ['memories_1.sqlite', 'memories_v2_1.sqlite'] and value.get('exists')]
    def completed_store(value):
        groups = value.get('jobGroups', [])
        return (value.get('ownStage1Count', 0) > 0 and value.get('selectedForPhase2Count', 0) > 0
                and all(any(group.get('kind') == kind and group.get('status') == 'done'
                            and group.get('maxSuccessWatermark') == watermark
                            and group.get('maxLeaseUntil') is None and group.get('maxRetryAt') is None
                            for group in groups)
                        for kind in ['memory_stage1', 'memory_consolidate_global']))
    require(any(completed_store(value) for value in stores),
            'This qualification requires real generated derived-memory evidence; do not fabricate empty extraction')
    require(exported.get('complete') is True and exported.get('allThreeDerivedExported') is True,
            'Complete genuine native derived export required')
    derived = exported.get('derived', [])
    require({item.get('path') for item in derived} == {'MEMORY.md', 'memory_summary.md', 'raw_memories.md'},
            'Pinned V1 derived retrieval scenario required')
    for item in derived:
        file = home / 'memories' / item['path']
        require(file.is_file() and not file.is_symlink() and file.stat().st_size == item.get('bytes')
                and digest(file) == item.get('sha256'), 'Actual native derived document changed')
        matching = next((v for v in metadata.get('artifacts', [])
                         if str(v.get('path', '')).replace('\\', '/') == 'memories/' + item['path']), None)
        require(matching and matching.get('sha256') == item['sha256'], 'Generation/export evidence differs')
    broad_and_read = (cross.get('broadFoundBothOriginalDevices') is True
                      and cross.get('windowsNativeReadExactSha') is True) or (
                          cross.get('broadFoundGeneratedMacDocument') is True
                          and cross.get('macDerivedNativeReadExactSha') is True)
    require(native_read_proof(cross) and broad_and_read, 'Real default native cross-device retrieval required')
    target = next(item for item in derived if item['path'] == 'MEMORY.md')
    suffix = '/agents/' + journal['employeeId'] + '/' + journal['sessionId'] + '/memories/MEMORY.md'
    require(native_read_proof(peer) and peer.get('ownerBinding') != owner
            and isinstance(peer.get('ownerBinding'), str) and re.fullmatch('[a-f0-9]{64}', peer['ownerBinding'])
            and re.fullmatch('[a-f0-9]{40}', str(peer.get('sourceCommit', '')))
            and re.fullmatch('[a-f0-9]{40}', str(peer.get('compiledSourceCommit', '')))
            and re.fullmatch('[a-f0-9]{64}', str(peer.get('runtimeManifestSha256', '')))
            and isinstance(peer.get('remotePath'), str) and peer['remotePath'].startswith('devices/')
            and peer['remotePath'].endswith(suffix) and peer.get('returnedContentSha') == target['sha256'],
            'Another native device must actually read this generated document')
    require(original(descriptor, 4096)[0].get('ownerBinding') == owner, 'Native account changed during review')
    summary = {'version': 1, 'validated': True, 'sourceCommit': source, 'compiledSourceCommit': compiled,
               'runtimeManifestSha256': manifest_hash, 'ownerBindingSha256': hashlib.sha256(owner.encode()).hexdigest(),
               'proofSha256': hashes, 'generatedSourceWatermark': watermark,
               'toolEvidenceBinding': 'same-source', 'crossEvidenceBinding': 'full-runtime-manifest',
               'derivedPeerReadSha256': target['sha256'], 'qualifiedAtUnixMs': int(time.time() * 1000)}
    require(rollout_evidence(original_rollout, home, journal['threadId']) == current_rollout,
            'Original completed rollout changed during qualification')
    if options.check_only:
        print(json.dumps({'qualificationReady': True, 'sourceCommit': source, 'proofCount': len(hashes)}))
        return
    output = options.output.absolute()
    pipelines = (Path.home() / '.aglit-ai/pipelines').resolve(strict=True)
    require(not output.exists() and output.parent.resolve(strict=True).is_relative_to(pipelines)
            and not output.parent.is_symlink(), 'One new original pipeline output required')
    budget = sum(value['bytes'] for value in receipt['runtimeFiles'].values())
    require(shutil.disk_usage(output.parent).free >= 10 * 1024**3 + budget + 256 * 1024**2,
            'Preserve ten GiB reserve while creating the qualified image')
    staging = Path(tempfile.mkdtemp(prefix='native-memory-qualified-', dir=output.parent))
    for name in receipt['runtimeFiles']:
        destination = staging / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(artifacts / name, destination)
    qualified = dict(receipt)
    qualified['verifiedRetrieval'] = True
    qualified['retrievalProof'] = summary
    qualified['unqualifiedGeneration'] = receipt['generation']
    qualified['generation'] = hashlib.sha256(compact([receipt['generation'], summary])).hexdigest()[:24]
    with (staging / 'receipt.json').open('x', encoding='utf-8') as stream:
        json.dump(qualified, stream, ensure_ascii=False, indent=2)
    validate(root, artifacts, False)
    validate(root, staging, True)
    require(original(descriptor, 4096)[0].get('ownerBinding') == owner, 'Native account changed before qualification')
    require(rollout_evidence(original_rollout, home, journal['threadId']) == current_rollout,
            'Original completed rollout changed before publication')
    staging.rename(output)
    print(json.dumps({'qualified': True, 'generation': qualified['generation'], 'sourceCommit': source,
                      'output': str(output), 'originalDraftPreserved': True}))


if __name__ == '__main__':
    main()
