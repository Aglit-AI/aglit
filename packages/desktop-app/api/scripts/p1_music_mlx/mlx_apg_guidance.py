from __future__ import annotations

"""
MLX port of ACE-Step APG/CFG guidance utilities.

Matches:
  acestep/apg_guidance.py
"""

from dataclasses import dataclass
from typing import Optional, Sequence, Tuple

import mlx.core as mx


@dataclass
class MomentumBufferMLX:
    momentum: float = -0.75
    running_average: Optional[mx.array] = None

    def update(self, update_value: mx.array) -> None:
        if self.running_average is None:
            self.running_average = update_value
            return
        self.running_average = update_value + (float(self.momentum) * self.running_average)


def _l2_norm(x: mx.array, *, axis: Sequence[int], keepdims: bool) -> mx.array:
    x32 = x.astype(mx.float32)
    return mx.sqrt(mx.sum(x32 * x32, axis=tuple(axis), keepdims=keepdims) + mx.array(0.0, dtype=mx.float32))


def project(
    v0: mx.array,  # [B, C, H, W]
    v1: mx.array,  # [B, C, H, W]
    dims: Sequence[int] = (-1, -2),
    eps: float = 1e-8,
) -> Tuple[mx.array, mx.array]:
    """
    Decompose v0 into components parallel and orthogonal to v1, using L2 normalization over dims.
    """
    # Normalize v1 across dims.
    v1_32 = v1.astype(mx.float32)
    denom = _l2_norm(v1_32, axis=dims, keepdims=True) + mx.array(float(eps), dtype=mx.float32)
    v1n = (v1_32 / denom).astype(mx.float32)

    v0_32 = v0.astype(mx.float32)
    dot = mx.sum(v0_32 * v1n, axis=tuple(dims), keepdims=True)
    v0_parallel = dot * v1n
    v0_orth = v0_32 - v0_parallel
    return v0_parallel.astype(v0.dtype), v0_orth.astype(v0.dtype)


def apg_forward(
    *,
    pred_cond: mx.array,
    pred_uncond: mx.array,
    guidance_scale: float,
    momentum_buffer: Optional[MomentumBufferMLX] = None,
    eta: float = 0.0,
    norm_threshold: float = 2.5,
    dims: Sequence[int] = (-1, -2),
) -> mx.array:
    diff = pred_cond - pred_uncond
    if momentum_buffer is not None:
        momentum_buffer.update(diff)
        diff = momentum_buffer.running_average if momentum_buffer.running_average is not None else diff

    if float(norm_threshold) > 0:
        diff_norm = _l2_norm(diff, axis=dims, keepdims=True)
        # min(1, threshold / norm)
        scale = mx.minimum(mx.ones_like(diff_norm), mx.array(float(norm_threshold), dtype=mx.float32) / (diff_norm + mx.array(1e-8, dtype=mx.float32)))
        diff = diff * scale.astype(diff.dtype)

    diff_parallel, diff_orth = project(diff, pred_cond, dims=dims)
    normalized_update = diff_orth + (float(eta) * diff_parallel)
    pred_guided = pred_cond + (float(guidance_scale) - 1.0) * normalized_update
    return pred_guided


def cfg_forward(*, cond_output: mx.array, uncond_output: mx.array, cfg_strength: float) -> mx.array:
    return uncond_output + float(cfg_strength) * (cond_output - uncond_output)


def cfg_double_condition_forward(
    *,
    cond_output: mx.array,
    uncond_output: mx.array,
    only_text_cond_output: mx.array,
    guidance_scale_text: float,
    guidance_scale_lyric: float,
) -> mx.array:
    gst = float(guidance_scale_text)
    gsl = float(guidance_scale_lyric)
    return (1.0 - gst) * uncond_output + (gst - gsl) * only_text_cond_output + gsl * cond_output

