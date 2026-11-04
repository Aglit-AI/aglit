"""Paired development scoring using the real native command parser.

Always-performed blur and equivalent quoted format-rule bases do not count as
capability changes. Record text remains literal; no model judge or answer fixes.
"""
import argparse
import hashlib
import json
from pathlib import Path

from native_tax_actor import parse_command, READABLE_ACTIONS


def canonical(command, facts):
    if not isinstance(command, dict):
        return None
    try:
        action, _ = parse_command(json.dumps(command), facts,
                                  readable=command.get('a') in READABLE_ACTIONS)
    except (ValueError, KeyError, TypeError):
        return None
    if action['a'] == 'f':
        action.pop('blur', None)
        if 'normalization' in action:
            action['normalization'] = {'operation': action['normalization']['operation']}
    return action


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--data', type=Path, required=True)
    p.add_argument('--baseline', type=Path, required=True)
    p.add_argument('--candidate', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--split', choices=['valid', 'heldout'], default='valid')
    a = p.parse_args()
    manifest = json.loads((a.data / 'manifest.json').read_text())
    filename = a.split + '.jsonl'
    source = a.data / filename; payload = source.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    if digest != manifest['sha256'][filename]:
        raise ValueError('Validation source hash differs')
    rows = [json.loads(line) for line in payload.decode().splitlines()]
    if a.split == 'heldout':
        from readable_tax_data import convert
        rows = [convert(row) for row in rows]
    reports = [json.loads(path.read_text()) for path in (a.baseline, a.candidate)]
    if any(not r.get('completed') or len(r['cases']) != len(rows) for r in reports):
        raise ValueError('Both complete fixed validation reports are required')
    if any(r.get('data_hashes', {}).get(filename, r.get('frozen_source_sha256')) != digest for r in reports):
        raise ValueError('Reports were not evaluated on this validation source')
    paired = []
    for index, row in enumerate(rows):
        text = row['messages'][1]['content']
        facts = json.loads(text if text.lstrip().startswith('{') else text.partition('\n')[2])
        if 'observation' not in facts:
            facts = dict(facts, observation=facts['current_browser_facts'])
        expected = json.loads(row['messages'][-1]['content'])
        baseline, candidate = (r['cases'][index] for r in reports)
        if baseline['id'] != candidate['id'] or baseline['expected'] != expected or candidate['expected'] != expected:
            raise ValueError('Paired case identity/expected value differs')
        gold = canonical(expected, facts)
        if gold is None:
            raise ValueError('Expected command violates native contract')
        correct = [canonical(c['parsed'], facts) == gold for c in (baseline, candidate)]
        paired.append({'id': baseline['id'], 'baseline_correct': correct[0],
                       'candidate_correct': correct[1]})
    result = {'role': 'paired synthetic ' + a.split + ' evaluation', 'cases': len(paired),
              'baseline_native_equivalent': sum(c['baseline_correct'] for c in paired),
              'candidate_native_equivalent': sum(c['candidate_correct'] for c in paired),
              'gained': [c['id'] for c in paired if c['candidate_correct'] and not c['baseline_correct']],
              'lost': [c['id'] for c in paired if c['baseline_correct'] and not c['candidate_correct']],
              'source_sha256': digest,
              'report_sha256': {str(path): hashlib.sha256(path.read_bytes()).hexdigest() for path in (a.baseline, a.candidate)},
              'record_text_scoring': 'literal', 'heldout_read': a.split == 'heldout'}
    with a.output.open('x') as f:
        json.dump(result, f, indent=2); f.write('\n')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
