"""Evaluation only: frozen unseen tax fixtures, with no optimizer or training call."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import time

from memory_sampler import MemorySampler
from readable_tax_data import convert
from train_tax_recovery import MEMORY_LIMIT, prepare, validate_phase, watchdog, write_json


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--model', required=True)
    p.add_argument('--data', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    tuning = p.add_mutually_exclusive_group()
    tuning.add_argument('--adapter', type=Path)
    tuning.add_argument('--weight-patch', type=Path)
    tuning.add_argument('--latent-adapter', type=Path)
    p.add_argument('--regression',action='store_true',help='Earlier scores informed candidate selection; do not claim a fresh holdout')
    args = p.parse_args()
    manifest = json.loads((args.data / 'manifest.json').read_text())
    source = args.data / 'heldout.jsonl'
    source_hash = digest(source)
    if source_hash != manifest['sha256']['heldout.jsonl']:
        raise ValueError('Frozen heldout hash mismatch')
    args.output.mkdir(parents=True, exist_ok=False)
    # Conversion changes action vocabulary only; expected answers never enter prompts.
    rows = [convert(json.loads(line)) for line in source.read_text().splitlines()]
    if len(rows) != manifest['counts']['heldout']:
        raise ValueError('Heldout count mismatch')
    labels = [{'id': f'heldout-{i:04}', 'family': 'heldout',
               'expected': json.loads(row['messages'][-1]['content'])} for i, row in enumerate(rows)]
    report = {'model': args.model, 'completed': False, 'evaluation_split': 'heldout',
              'heldout_read': True, 'training_performed': False, 'action_vocabulary': 'readable',
              'frozen_source_sha256': source_hash, 'cases': []}
    report['evaluation_role']='frozen_regression' if args.regression else 'initial_heldout_comparison'
    if args.adapter:
        report['adapter'] = str(args.adapter)
        report['frozen_adapter_sha256'] = digest(args.adapter / 'adapters.safetensors')
    if args.weight_patch:
        report['weight_patch'] = str(args.weight_patch)
        report['frozen_patch_report_sha256'] = digest(args.weight_patch / 'fusion-report.json')
    if args.latent_adapter:
        report['latent_adapter'] = str(args.latent_adapter)
        report['frozen_latent_sha256'] = digest(args.latent_adapter / 'latent.safetensors')
    started = time.monotonic()
    mx = None
    try:
        os.environ['HF_HUB_OFFLINE'] = os.environ['TRANSFORMERS_OFFLINE'] = '1'
        with watchdog(), MemorySampler(args.output / 'memory.jsonl', max_samples=365):
            from huggingface_hub import try_to_load_from_cache
            from mlx_lm import load
            import mlx.core as mx
            model_path = Path(args.model)
            if not model_path.is_dir():
                cached = try_to_load_from_cache(args.model, 'config.json')
                if not isinstance(cached, str):
                    raise ValueError('Model must already be cached')
                model_path = Path(cached).parent
            mx.set_memory_limit(MEMORY_LIMIT)
            mx.set_cache_limit(128 * 2**20)
            mx.reset_peak_memory()
            model, tokenizer = load(str(model_path), adapter_path=str(args.adapter) if args.adapter else None)
            if args.weight_patch:
                from weight_patch import apply_weight_patch
                report['weight_patch_load'] = apply_weight_patch(model, model_path, args.weight_patch)
            if args.latent_adapter:
                from latent_adapter import load_latent_adapter
                report['latent_config'] = load_latent_adapter(model, model_path, args.latent_adapter)
            def guard():
                if mx.get_peak_memory() > MEMORY_LIMIT:
                    raise MemoryError('Observed peak exceeded9GiB')
            guard()
            _, facts, metrics = prepare(tokenizer, {'valid.jsonl': rows}, labels, 1024, splits=('valid',))
            report['token_metrics'] = metrics
            validate_phase(model, tokenizer, rows, labels, facts['valid'], args.output, guard, report)
            if args.adapter and digest(args.adapter / 'adapters.safetensors') != report['frozen_adapter_sha256']:
                raise ValueError('Adapter changed during evaluation')
            if args.weight_patch and digest(args.weight_patch / 'fusion-report.json') != report['frozen_patch_report_sha256']:
                raise ValueError('Patch report changed during evaluation')
            if args.latent_adapter and digest(args.latent_adapter / 'latent.safetensors') != report['frozen_latent_sha256']:
                raise ValueError('Latent adapter changed during evaluation')
            report['completed'] = True
    except BaseException as error:
        report['error'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        report.update(seconds=time.monotonic() - started,
                      peak_mlx_bytes=mx.get_peak_memory() if mx is not None else None)
        write_json(args.output / 'result.json', report)


if __name__ == '__main__':
    main()
