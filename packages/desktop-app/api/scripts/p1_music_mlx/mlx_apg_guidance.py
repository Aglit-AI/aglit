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
        # Match torch MomentumBuffer behavior:
        # - running_average starts at scalar 0, then accumulates in the same dtype as update_value.
        if self.running_average is None:
            self.running_average = mx.zeros_like(update_value)
        self.running_average = update_value + (float(self.momentum) * self.running_average)


def _l2_norm_fp16_like_torch(x: mx.array, *, axis: Sequence[int], keepdims: bool) -> mx.array:
    """
    Torch reference uses float16 inputs and keeps float16 outputs for `.norm(p=2, ...)`.
    We accumulate in fp32 for stability but cast back to x.dtype to match torch semantics.
    """
    x32 = x.astype(mx.float32)
    n = mx.sqrt(mx.sum(x32 * x32, axis=tuple(axis), keepdims=keepdims))
    return n.astype(x.dtype)


def project(
    v0: mx.array,  # [B, C, H, W]
    v1: mx.array,  # [B, C, H, W]
    dims: Sequence[int] = (-1, -2),
    eps: float = 1e-12,
) -> Tuple[mx.array, mx.array]:
    """
    Decompose v0 into components parallel and orthogonal to v1.

    Torch reference does this in float64 via `torch.nn.functional.normalize`.
    MLX GPU doesn't support float64, so we do float32 math and cast back.
    """
    dtype = v0.dtype
    v0_32 = v0.astype(mx.float32)
    v1_32 = v1.astype(mx.float32)

    # Normalize v1 across dims, matching torch.nn.functional.normalize(v1, dim=dims).
    # That uses eps to avoid div-by-zero by clamping the norm.
    denom = mx.sqrt(mx.sum(v1_32 * v1_32, axis=tuple(dims), keepdims=True))
    denom = mx.maximum(denom, mx.array(float(eps), dtype=mx.float32))
    v1n = v1_32 / denom

    dot = mx.sum(v0_32 * v1n, axis=tuple(dims), keepdims=True)  # [B, C, 1, 1]
    v0_parallel = dot * v1n
    v0_orth = v0_32 - v0_parallel
    return v0_parallel.astype(dtype), v0_orth.astype(dtype)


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
        # Match torch: diff_norm stays float16; scale_factor stays float16.
        diff_norm = _l2_norm_fp16_like_torch(diff, axis=dims, keepdims=True)
        ones = mx.ones_like(diff_norm)
        scale_factor = mx.minimum(ones, mx.array(float(norm_threshold), dtype=diff_norm.dtype) / diff_norm)
        diff = diff * scale_factor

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
