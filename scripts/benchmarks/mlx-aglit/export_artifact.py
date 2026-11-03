"""Freeze one task-owned Brian JavaScript artifact and its provenance."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('version')
args = p.parse_args()
if not re.fullmatch(r'v[0-9]+', args.version):
    raise ValueError('Expected a version such as v10')
base = Path('/Users/aglit/.aglit-ai/pipelines/local-mlx-sdk-20261103-v7')
receipt = json.loads((base / 'build-receipt.json').read_text())
required = ('sync-runtime-api', 'types-compile', 'build-electron-main',
            'build-mcp-stdio-server', 'sync-runtime-scripts')
for name in required:
    if not any(s['name'] == name and s['exitCode'] == 0
               and not s.get('superseded_by_source_change')
               and not s.get('superseded_by_source_addition') for s in receipt['stages']):
        raise ValueError('Unqualified stage: ' + name)
rows = []
with tarfile.open(base / f'dist-electron-{args.version}.tar.gz', 'x:gz') as tar:
    for source in sorted((base / 'dist-electron').rglob('*')):
        relative = source.relative_to(base)
        if any(part.startswith('_electron-tmp-') for part in relative.parts):
            continue
        if source.is_symlink():
            raise ValueError('Artifact symlink: ' + str(relative))
        if not source.is_file():
            continue
        data = source.read_bytes()
        rows.append(dict(path=relative.as_posix(), bytes=len(data),
                         sha256=hashlib.sha256(data).hexdigest()))
        info = tarfile.TarInfo(relative.as_posix())
        info.size, info.mode = len(data), source.stat().st_mode & 0o777
        tar.addfile(info, io.BytesIO(data))
for name, data in {
    f'artifact-manifest-{args.version}.json': json.dumps({'files': rows}, indent=2).encode(),
    f'build-receipt-{args.version}.json': (base / 'build-receipt.json').read_bytes(),
    f'source-manifest-{args.version}.json': (base / 'source-manifest.json').read_bytes(),
}.items():
    with (base / name).open('xb') as output:
        output.write(data)
print(json.dumps({'version': args.version, 'files': len(rows),
                  'main_sha256': receipt['mainSha256']}))
