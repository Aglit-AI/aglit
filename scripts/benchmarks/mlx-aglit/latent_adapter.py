"""Experimental shared-weight latent recurrence before the frozen output head.

This is a small residual adapter, not a pretrained reasoning system. It does
not compress prompt context or retain state between tool calls. Train/evaluate
its task benefit explicitly; zero output weights make installation an identity.
"""
import hashlib
import json
import math
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn


class RecurrentLatentAdapter(nn.Module):
    def __init__(self, width, rank=32, steps=3):
        super().__init__()
        if not 1 <= rank <= width or not 1 <= steps <= 8:
            raise ValueError('Invalid latent adapter dimensions')
        self.down = nn.Linear(width, rank, bias=False)
        self.up = nn.Linear(rank, width, bias=False)
        self.up.weight = mx.zeros_like(self.up.weight)
        self.steps = steps

    def __call__(self, hidden):
        anchor = hidden.astype(mx.float32)
        state = anchor
        for _ in range(self.steps):
            state = anchor + self.up(mx.tanh(self.down(state))) / math.sqrt(self.steps)
        return state.astype(hidden.dtype)


class LatentNorm(nn.Module):
    def __init__(self, norm, rank, steps):
        super().__init__()
        self.base = norm
        self.bridge = RecurrentLatentAdapter(norm.weight.size, rank, steps)

    def __call__(self, hidden):
        # The frozen backbone needs no backward graph for this adapter.
        return self.bridge(mx.stop_gradient(self.base(hidden)))


def install(model, rank=32, steps=3):
    core = model.language_model.model
    if isinstance(core.norm, LatentNorm):
        raise ValueError('Latent adapter already installed')
    model.freeze()
    core.norm = LatentNorm(core.norm, rank, steps)
    core.norm.base.freeze()
    return core.norm.bridge


def load_latent_adapter(model, model_path, adapter_path):
    root = Path(adapter_path).resolve(strict=True)
    config = json.loads((root / 'latent_config.json').read_text())
    base = Path(model_path).resolve(strict=True)
    if config['base_path'] != str(base) or config['base_config_sha256'] != hashlib.sha256((base / 'config.json').read_bytes()).hexdigest():
        raise ValueError('Latent adapter requires its exact base configuration/path')
    weights = root / 'latent.safetensors'
    if hashlib.sha256(weights.read_bytes()).hexdigest() != config['weights_sha256']:
        raise ValueError('Latent adapter weight hash differs')
    bridge = install(model, config['rank'], config['steps'])
    bridge.load_weights(str(weights), strict=True)
    model.eval()
    return config
