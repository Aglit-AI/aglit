"""Mac MLX experiment: frozen backbone plus a small recurrent residual adapter.

Uses the existing synthetic train/validation contract, never the held-out file
or original tax cases. Validation is development evidence, not general parity.
"""
import argparse
import hashlib
import json
from pathlib import Path
import resource
import time

from train_tax_recovery import read_data, prepare, validate_phase, watchdog, write_json
from memory_sampler import MemorySampler


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--model', type=Path, required=True)
    p.add_argument('--data', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--phase', choices=['baseline', 'train', 'evaluate'], required=True)
    a = p.parse_args()
    base = a.model.resolve(strict=True); out = a.output.resolve()
    if out == base or base in out.parents or a.data.resolve() == out or a.data.resolve() in out.parents:
        raise ValueError('Experiment output must be separate from base and data')
    rows, labels, hashes = read_data(a.data)
    phase = out / a.phase; phase.mkdir(parents=True, exist_ok=False)
    report = {'phase': a.phase, 'model': str(base), 'data_hashes': hashes,
              'completed': False, 'heldout_read': False, 'vision_trained': False,
              'training_performed': a.phase == 'train',
              'role': 'synthetic development experiment', 'rank': 32, 'latent_steps': 3,
              'planned_updates': 60, 'learning_rate': 2e-4, 'seed': 41,
              'context_compression': False, 'persistent_cross_action_state': False,
              'action_loss_weight': 0.2}
    start = time.monotonic(); mx = None
    sampler = MemorySampler(phase / 'memory.jsonl', max_samples=365)
    try:
        with watchdog(), sampler:
            import mlx.core as mx
            import mlx.nn as nn
            import mlx.optimizers as optim
            from mlx.utils import tree_flatten
            from mlx_lm import load
            import numpy as np
            from latent_adapter import install, load_latent_adapter
            mx.set_memory_limit(9 * 2**30); mx.set_cache_limit(128 * 2**20)
            mx.random.seed(41)
            def guard():
                if max(mx.get_peak_memory(), resource.getrusage(resource.RUSAGE_SELF).ru_maxrss) > 9 * 2**30:
                    raise MemoryError('Observed peak exceeded 9 GiB')
            model, tokenizer = load(str(base)); model.eval(); guard()
            prepared, facts, token_metrics = prepare(tokenizer, rows, labels, 1024)
            report['token_metrics'] = token_metrics
            if a.phase == 'baseline':
                validate_phase(model, tokenizer, rows['valid.jsonl'], labels, facts['valid'], phase, guard, report)
            elif a.phase == 'evaluate':
                trained = json.loads((out / 'train/result.json').read_text())
                if not trained.get('completed') or trained['data_hashes'] != hashes:
                    raise ValueError('Evaluation requires completed training on matching data')
                report['adapter_config'] = load_latent_adapter(model, base, out / 'adapter')
                validate_phase(model, tokenizer, rows['valid.jsonl'], labels, facts['valid'], phase, guard, report)
            else:
                probe = mx.array([prepared['train'][0][0][:64]])
                original = model(probe)[:, -1, :]; mx.eval(original)
                bridge = install(model, 32, 3)
                changed = model(probe)[:, -1, :]; mx.eval(changed)
                report['zero_init_max_logit_difference'] = mx.max(mx.abs(original - changed)).item()
                if report['zero_init_max_logit_difference'] != 0:
                    raise ValueError('Zero initialized adapter changed base logits')
                del original, changed
                flat = tree_flatten(model.trainable_parameters())
                if len(flat) != 2 or any(not name.endswith(('norm.bridge.down.weight', 'norm.bridge.up.weight')) for name, _ in flat):
                    raise ValueError('Unexpected trainable backbone parameters')
                report['trainable_elements'] = sum(v.size for _, v in flat)
                report['trainable_names'] = [name for name, _ in flat]
                report['updates'] = []
                optimizer = optim.Adam(learning_rate=2e-4)
                def loss(m, batch, offset):
                    logits = m(batch[:, :-1]); target = batch[:, 1:]
                    positions = mx.arange(1, batch.shape[1])
                    mask = positions >= offset
                    action = mx.logical_and(mask, positions < offset + 5)
                    ce = nn.losses.cross_entropy(logits, target).astype(mx.float32)
                    return 0.2 * (ce * action).sum() / action.sum() + 0.8 * (ce * mask).sum() / mask.sum()
                step_loss = nn.value_and_grad(model, loss)
                order = np.random.default_rng(41).permutation(len(prepared['train']))[:60]
                if len(order) != 60:
                    raise ValueError('Require 60 distinct training examples')
                adapter = out / 'adapter'; adapter.mkdir(exist_ok=False)
                def save_checkpoint(iteration):
                    weights = dict(tree_flatten(bridge.parameters()))
                    numbered = adapter / f'latent-{iteration:06d}.safetensors'
                    mx.save_safetensors(str(numbered), weights)
                    import shutil
                    shutil.copyfile(numbered, adapter / 'latent.safetensors')
                    config = {'architecture': 'recurrent_final_norm_residual_v1', 'rank': 32, 'steps': 3,
                              'iteration': iteration, 'base_path': str(base),
                              'base_config_sha256': hashlib.sha256((base / 'config.json').read_bytes()).hexdigest(),
                              'weights_sha256': hashlib.sha256((adapter / 'latent.safetensors').read_bytes()).hexdigest(),
                              'data_hashes': hashes}
                    write_json(adapter / 'latent_config.json', config)
                    report['last_saved_iteration'] = iteration
                for iteration, index in enumerate(order, 1):
                    guard(); tokens, offset = prepared['train'][int(index)]
                    value, grads = step_loss(model, mx.array([tokens]), offset)
                    optimizer.update(model, grads)
                    mx.eval(model.trainable_parameters(), optimizer.state, value)
                    record = {'iteration': iteration, 'train_index': int(index), 'loss': value.item()}
                    report['updates'].append(record)
                    if iteration % 20 == 0: save_checkpoint(iteration)
                    write_json(phase / 'result.json', report)
                    print(json.dumps(record), flush=True); guard(); mx.clear_cache()
                report['nonzero_up_squared_norm'] = mx.sum(bridge.up.weight ** 2).item()
            guard(); report['completed'] = True
    except BaseException as error:
        report['error'] = type(error).__name__ + ': ' + str(error)
        raise
    finally:
        report.update(seconds=time.monotonic()-start, peak_mlx_bytes=mx.get_peak_memory() if mx else None,
                      sampler_error=sampler.error)
        write_json(phase / 'result.json', report)


if __name__ == '__main__':
    main()
