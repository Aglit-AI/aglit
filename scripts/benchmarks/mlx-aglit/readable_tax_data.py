"""Copy train/validation fixtures with readable actions; never open heldout data."""
import argparse
import hashlib
import json
from pathlib import Path

ACTIONS = {'o': 'inspect', 'c': 'click', 'f': 'fill', 's': 'select', 'r': 'record'}


def convert(value):
    if isinstance(value, dict):
        return {key: ACTIONS.get(item, item) if key == 'a' and isinstance(item, str)
                else convert(item) for key, item in value.items()}
    if isinstance(value, list):
        return [convert(item) for item in value]
    if isinstance(value, str):
        for short, long in ACTIONS.items():
            value = value.replace('"a":"' + short + '"', '"a":"' + long + '"')
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    manifest = json.loads((args.source / 'manifest.json').read_text())
    manifest.update(dataset_version=4, action_vocabulary='readable', heldout_read=False,
                    source_sha256=manifest['sha256'].copy())
    args.output.mkdir(exist_ok=False)
    for name in ['train.jsonl', 'valid.jsonl', 'valid_labels.jsonl']:
        source = (args.source / name).read_bytes()
        if hashlib.sha256(source).hexdigest() != manifest['source_sha256'][name]:
            raise ValueError('Source fixture hash mismatch: ' + name)
        rows = [convert(json.loads(line)) for line in source.decode().splitlines()]
        payload = ''.join(json.dumps(row, separators=(',', ':')) + '\n' for row in rows).encode()
        (args.output / name).write_bytes(payload)
        manifest['sha256'][name] = hashlib.sha256(payload).hexdigest()
    (args.output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')


if __name__ == '__main__':
    main()
