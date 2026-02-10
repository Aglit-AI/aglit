from __future__ import annotations

from typing import Tuple

import mlx.core as mx


def qwen2_rotary_cos_sin(
    *,
    seq_len: int,
    dim: int,
    base: float,
    dtype: mx.Dtype = mx.float16,
) -> Tuple[mx.array, mx.array]:
    """
    Match the PyTorch implementation in:
    `acestep/models/ace_step_transformer.py:Qwen2RotaryEmbedding`.

    Returns:
      cos: [seq_len, dim]
      sin: [seq_len, dim]
    """
    # inv_freq: [dim/2]
    inv_freq = 1.0 / (base ** (mx.arange(0, dim, 2, dtype=mx.float32) / float(dim)))
    t = mx.arange(seq_len, dtype=mx.float32)
    freqs = mx.outer(t, inv_freq)  # [seq_len, dim/2]
    emb = mx.concatenate([freqs, freqs], axis=-1)  # [seq_len, dim]
    cos = mx.cos(emb).astype(dtype)
    sin = mx.sin(emb).astype(dtype)
    return cos, sin


def apply_rotary_emb(
    x: mx.array,
    cos: mx.array,
    sin: mx.array,
    *,
    parity_fp32: bool = True,
) -> mx.array:
    """
    Match `CustomLiteLAProcessor2_0.apply_rotary_emb()`:
    - x: [B, H, S, D]
    - cos/sin: [S, D]
    """
    # Broadcast to [1, 1, S, D]
    cos_b = mx.expand_dims(mx.expand_dims(cos, axis=0), axis=0)
    sin_b = mx.expand_dims(mx.expand_dims(sin, axis=0), axis=0)

    # The original torch code does its internal math in fp32 a lot of the time (CPU),
    # but for production MLX runs forcing fp32 here is extremely slow on Metal.
    accum_dtype = mx.float32 if parity_fp32 else x.dtype
    x_acc = x.astype(accum_dtype)
    cos_acc = cos_b.astype(accum_dtype)
    sin_acc = sin_b.astype(accum_dtype)

    # Match ACE-Step's `CustomLiteLAProcessor2_0.apply_rotary_emb()` exactly:
    # - treat the last dim as complex pairs via reshape(..., D/2, 2)
    # - rotate each pair [-imag, real]
    # - compute in fp32 (torch does `x.float()` / `x_rotated.float()`) then cast back.
    #
    # IMPORTANT: Avoid mx.stack(...)+reshape here; on Metal it can corrupt the
    # interleaving for fp16 and break the diffusion model (audible static).
    d = int(x.shape[-1])
    x_pairs = mx.reshape(x_acc, (*x.shape[:-1], d // 2, 2))
    x_real = x_pairs[..., 0]
    x_imag = x_pairs[..., 1]
    rotated_pairs = mx.concatenate(
        [mx.expand_dims(-x_imag, axis=-1), mx.expand_dims(x_real, axis=-1)],
        axis=-1,
    )
    x_rotated = mx.reshape(rotated_pairs, x.shape)
    out = x_acc * cos_acc + x_rotated * sin_acc
    return out.astype(x.dtype)
