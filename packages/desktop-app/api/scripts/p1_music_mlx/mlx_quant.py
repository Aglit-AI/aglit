from __future__ import annotations

"""
Small helper for MLX weight-only quantization.

We keep this separate so attention/ffn code can stay mostly shape-focused.
"""

from dataclasses import dataclass
from typing import Optional

import mlx.core as mx


@dataclass(frozen=True)
class QuantConfig:
    bits: int = 4
    group_size: int = 64
    mode: str = "affine"


@dataclass(frozen=True)
class QuantizedWeight:
    # Keep a strong ref to the original weight to avoid id() reuse issues.
    w_ref: mx.array
    w_q: mx.array
    scales: mx.array
    biases: Optional[mx.array]
    cfg: QuantConfig


_QW_CACHE: dict[tuple[int, int, int, str], QuantizedWeight] = {}


def get_quantized_weight(w: mx.array, cfg: QuantConfig) -> QuantizedWeight:
    """
    Quantize and cache a 2D weight matrix.

    The cache key uses id(w) to avoid hashing huge buffers.
    """
    key = (id(w), int(cfg.bits), int(cfg.group_size), str(cfg.mode))
    qw = _QW_CACHE.get(key)
    if qw is not None:
        return qw

    w_q, scales, biases = mx.quantize(w, group_size=int(cfg.group_size), bits=int(cfg.bits), mode=str(cfg.mode))
    qw = QuantizedWeight(w_ref=w, w_q=w_q, scales=scales, biases=biases, cfg=cfg)
    _QW_CACHE[key] = qw
    return qw


def quantized_linear(x: mx.array, w: mx.array, b: Optional[mx.array], cfg: QuantConfig) -> mx.array:
    """
    Compute y = x @ w.T + b using MLX quantized_matmul for w.
    """
    qw = get_quantized_weight(w, cfg)
    y = mx.quantized_matmul(
        x,
        qw.w_q,
        qw.scales,
        qw.biases,
        transpose=True,
        group_size=int(cfg.group_size),
        bits=int(cfg.bits),
        mode=str(cfg.mode),
    )
    if b is not None:
        # Keep bias in fp16/fp32 depending on the downstream cast.
        y = y + b
    return y
