from __future__ import annotations

"""
Minimal MLX implementation of the *decode* path of ACEStepTransformer2DModel.

Scope:
- Time embedding (diffusers Timesteps + TimestepEmbedding weights)
- t_block (SiLU + Linear -> 6*dim temb)
- PatchEmbed early convs + GroupNorm
- Transformer block stack (implemented elsewhere in this folder)
- Final layer (RMSNorm + AdaLN + Linear + unpatchify)

This is not end-to-end ACE-Step music generation yet (no diffusion scheduler, no DCAE/vocoder).
It is a stepping stone to validate the transformer core around the same tensor contracts as
ACE-Step, but in MLX.
"""

from dataclasses import dataclass
from typing import Optional, Tuple

import mlx.core as mx

from mlx_block import rms_norm
from mlx_quant import QuantConfig
from mlx_rotary import qwen2_rotary_cos_sin
from mlx_transformer_stack import TransformerStackWeights, stack_forward


def silu(x: mx.array) -> mx.array:
    return x * mx.sigmoid(x)

_W_T_CACHE: dict[tuple[int, mx.Dtype], mx.array] = {}
_CONV2D_W_CACHE: dict[tuple[int, mx.Dtype], mx.array] = {}


def linear_nlc(
    x: mx.array,
    w_torch: mx.array,
    b_torch: Optional[mx.array],
    *,
    accum_dtype: mx.Dtype,
) -> mx.array:
    """
    Torch Linear weights are [out, in].
    x: [B, T, in]
    """
    x_acc = x.astype(accum_dtype)
    # Cache transpose in the original weight dtype (typically fp16). We deliberately
    # avoid caching fp32-cast transposes to keep memory bounded.
    key = (id(w_torch), mx.float16)
    w_t = _W_T_CACHE.get(key)
    if w_t is None:
        w_t = mx.transpose(w_torch)
        _W_T_CACHE[key] = w_t
    y = mx.matmul(x_acc, w_t)
    if b_torch is not None:
        y = y + b_torch.astype(accum_dtype)
    return y.astype(x.dtype)


def conv2d_nhwc(
    x_nhwc: mx.array,
    w_torch: mx.array,
    b_torch: Optional[mx.array],
    *,
    stride: Tuple[int, int],
    padding: Tuple[int, int],
    groups: int = 1,
    accum_dtype: mx.Dtype,
) -> mx.array:
    """
    Torch Conv2d weights are [Cout, Cin/groups, kH, kW].
    MLX conv2d expects:
      x: [N, H, W, Cin]
      w: [Cout, kH, kW, Cin/groups]
    """
    x_acc = x_nhwc.astype(accum_dtype)
    # Cache transposed weights in the original dtype (typically fp16).
    key = (id(w_torch), mx.float16)
    w_acc = _CONV2D_W_CACHE.get(key)
    if w_acc is None:
        w_acc = mx.transpose(w_torch, (0, 2, 3, 1))
        _CONV2D_W_CACHE[key] = w_acc
    y = mx.conv2d(x_acc, w_acc, stride=stride, padding=padding, groups=groups)
    if b_torch is not None:
        y = y + b_torch.astype(accum_dtype)
    return y.astype(x_nhwc.dtype)


def clear_caches() -> None:
    _W_T_CACHE.clear()
    _CONV2D_W_CACHE.clear()


def group_norm_nhwc(
    x_nhwc: mx.array,
    *,
    weight: mx.array,
    bias: mx.array,
    num_groups: int,
    eps: float = 1e-6,
) -> mx.array:
    """
    Torch GroupNorm over channels on NCHW. We operate on NHWC.
    weight/bias are [C].
    """
    n, h, w, c = x_nhwc.shape
    assert c % num_groups == 0
    x = x_nhwc.astype(mx.float32)
    xg = mx.reshape(x, (n, h, w, num_groups, c // num_groups))
    mean = mx.mean(xg, axis=(1, 2, 4), keepdims=True)
    var = mx.mean((xg - mean) * (xg - mean), axis=(1, 2, 4), keepdims=True)
    y = (xg - mean) * mx.rsqrt(var + eps)
    y = mx.reshape(y, (n, h, w, c))
    y = y * mx.reshape(weight.astype(mx.float32), (1, 1, 1, c)) + mx.reshape(
        bias.astype(mx.float32), (1, 1, 1, c)
    )
    return y.astype(x_nhwc.dtype)


def timestep_embedding(
    timesteps: mx.array,
    *,
    dim: int,
    max_period: int = 10000,
    flip_sin_to_cos: bool = True,
    downscale_freq_shift: float = 0.0,
    scale: float = 1.0,
) -> mx.array:
    """
    Match diffusers `get_timestep_embedding()` for the Timesteps module.
    timesteps: [B] int/float.
    returns: [B, dim] float32
    """
    half = dim // 2
    # Frequencies in float32 to match torch path.
    exponent = -mx.log(float(max_period)) * mx.arange(half, dtype=mx.float32)
    exponent = exponent / float(half - downscale_freq_shift)
    freqs = mx.exp(exponent)  # [half]
    args = mx.expand_dims(timesteps.astype(mx.float32), axis=1) * mx.expand_dims(freqs, axis=0)  # [B, half]

    # Diffusers: concat([sin, cos]) then optionally flip.
    emb = mx.concatenate([mx.sin(args), mx.cos(args)], axis=-1)
    emb = (float(scale) * emb).astype(mx.float32)
    if flip_sin_to_cos:
        emb = mx.concatenate([emb[:, half:], emb[:, :half]], axis=-1)
    if dim % 2 == 1:
        emb = mx.pad(emb, [(0, 0), (0, 1)], constant_values=0.0)
    return emb.astype(mx.float32)


@dataclass(frozen=True)
class TimestepEmbedderWeights:
    linear_1_w: mx.array  # [dim, 256]
    linear_1_b: mx.array  # [dim]
    linear_2_w: mx.array  # [dim, dim]
    linear_2_b: mx.array  # [dim]


def timestep_embedder_forward(t_emb_256: mx.array, *, weights: TimestepEmbedderWeights) -> mx.array:
    # diffusers TimestepEmbedding: Linear -> SiLU -> Linear
    x = linear_nlc(
        mx.expand_dims(t_emb_256, axis=1),
        weights.linear_1_w,
        weights.linear_1_b,
        accum_dtype=mx.float32,
    )[:, 0, :]
    x = silu(x)
    x = linear_nlc(
        mx.expand_dims(x, axis=1),
        weights.linear_2_w,
        weights.linear_2_b,
        accum_dtype=mx.float32,
    )[:, 0, :]
    return x


@dataclass(frozen=True)
class PatchEmbedWeights:
    conv0_w: mx.array
    conv0_b: mx.array
    gn_w: mx.array
    gn_b: mx.array
    conv2_w: mx.array
    conv2_b: mx.array
    gn_groups: int = 32
    gn_eps: float = 1e-6


def patch_embed_forward(latent_nchw: mx.array, *, weights: PatchEmbedWeights, accum_fp32: bool = True) -> mx.array:
    """
    latent: [B, C, H, W] (Torch convention).
    Returns hidden_states: [B, T, dim] where T = (H/16 * W/1).
    """
    # Convert to NHWC for MLX conv2d.
    x = mx.transpose(latent_nchw, (0, 2, 3, 1))
    accum_dtype = mx.float32 if accum_fp32 else mx.float16

    # Conv2d(kernel=(16,1), stride=(16,1))
    x = conv2d_nhwc(
        x,
        weights.conv0_w,
        weights.conv0_b,
        stride=(16, 1),
        padding=(0, 0),
        groups=1,
        accum_dtype=accum_dtype,
    )
    x = group_norm_nhwc(x, weight=weights.gn_w, bias=weights.gn_b, num_groups=int(weights.gn_groups), eps=float(weights.gn_eps))

    # Conv2d(1x1)
    x = conv2d_nhwc(
        x,
        weights.conv2_w,
        weights.conv2_b,
        stride=(1, 1),
        padding=(0, 0),
        groups=1,
        accum_dtype=accum_dtype,
    )

    # Flatten BCHW -> BNC, but we're NHWC: [B, H', W', C] -> [B, H'*W', C]
    b, h, w, c = x.shape
    x = mx.reshape(x, (b, h * w, c))
    return x


@dataclass(frozen=True)
class FinalLayerWeights:
    scale_shift_table: mx.array  # [2, dim]
    linear_w: mx.array  # [patch*channels, dim]
    linear_b: mx.array  # [patch*channels]
    out_channels: int = 8
    patch_h: int = 16
    patch_w: int = 1


def t2i_modulate(x: mx.array, shift: mx.array, scale: mx.array) -> mx.array:
    return x * (1.0 + scale) + shift


def final_layer_forward(
    hidden_states: mx.array,  # [B, T, dim]
    embedded_timestep: mx.array,  # [B, dim]
    *,
    output_length: int,
    weights: FinalLayerWeights,
    eps: float = 1e-6,
    accum_fp32: bool = True,
) -> mx.array:
    bsz, t, dim = hidden_states.shape

    # shift/scale: [B, 1, dim] (broadcast over T)
    ss = mx.expand_dims(weights.scale_shift_table, axis=0) + mx.expand_dims(embedded_timestep, axis=1)
    shift = ss[:, 0:1, :]
    scale = ss[:, 1:2, :]

    x = t2i_modulate(rms_norm(hidden_states, eps=eps, parity_fp32=bool(accum_fp32)), shift, scale)
    x = linear_nlc(
        x,
        weights.linear_w,
        weights.linear_b,
        accum_dtype=(mx.float32 if accum_fp32 else mx.float16),
    )  # [B, T, patch*out_ch]

    # Unpatchify: [B, T, patch_h*patch_w*out_ch] -> [B, out_ch, patch_h, T]
    out_ch = int(weights.out_channels)
    ph = int(weights.patch_h)
    pw = int(weights.patch_w)
    x = mx.reshape(x, (bsz, 1, t, ph, pw, out_ch))
    x = mx.transpose(x, (0, 5, 1, 3, 2, 4))  # n c h p w q
    x = mx.reshape(x, (bsz, out_ch, 1 * ph, t * pw))

    # Width pad/crop (matches torch)
    new_width = t
    if output_length > new_width:
        pad = output_length - new_width
        x = mx.pad(x, [(0, 0), (0, 0), (0, 0), (0, pad)], constant_values=0.0)
    elif output_length < new_width:
        x = x[:, :, :, :output_length]
    return x


@dataclass(frozen=True)
class DecodeWeights:
    timestep_embedder: TimestepEmbedderWeights
    t_block_w: mx.array  # [6*dim, dim]
    t_block_b: mx.array  # [6*dim]
    patch_embed: PatchEmbedWeights
    transformer_stack: TransformerStackWeights
    final_layer: FinalLayerWeights
    rope_theta: float
    attention_head_dim: int
    eps: float = 1e-6


def decode_forward(
    latent_nchw: mx.array,
    *,
    timestep: mx.array,  # [B] (int/float)
    encoder_hidden_states: mx.array,  # [B, S2, dim]
    encoder_attention_mask: mx.array | None = None,  # [B, S2] with 1=keep, 0=mask
    output_length: int,
    weights: DecodeWeights,
    attn_fp32: bool = True,
    parity_fp32: bool = True,
    accum_fp32: bool = False,
    cross_attn_accum_fp32: bool = False,
    use_fast_sdp: bool = True,
    quant: QuantConfig | None = None,
) -> mx.array:
    use_fp32 = bool(parity_fp32 or accum_fp32)
    accum_dtype = mx.float32 if use_fp32 else mx.float16
    # Time embedding
    t_256 = timestep_embedding(timestep, dim=256, flip_sin_to_cos=True, downscale_freq_shift=0.0)
    embedded_timestep = timestep_embedder_forward(t_256, weights=weights.timestep_embedder).astype(mx.float16)

    # temb for AdaLN in blocks
    temb_in = embedded_timestep.astype(mx.float32 if use_fp32 else mx.float16)
    temb = silu(temb_in).astype(mx.float16)
    temb = linear_nlc(
        mx.expand_dims(temb, axis=1),
        weights.t_block_w,
        weights.t_block_b,
        accum_dtype=accum_dtype,
    )[:, 0, :]

    # PatchEmbed -> [B, T, dim]
    hidden_states = patch_embed_forward(latent_nchw, weights=weights.patch_embed, accum_fp32=use_fp32)

    # Rotary cos/sin for token seq and encoder seq
    seq_len = int(hidden_states.shape[1])
    ctx_len = int(encoder_hidden_states.shape[1])
    cos, sin = qwen2_rotary_cos_sin(
        seq_len=seq_len, dim=int(weights.attention_head_dim), base=float(weights.rope_theta), dtype=mx.float16
    )
    cos_cross, sin_cross = qwen2_rotary_cos_sin(
        seq_len=ctx_len, dim=int(weights.attention_head_dim), base=float(weights.rope_theta), dtype=mx.float16
    )

    # Transformer blocks
    hs2 = stack_forward(
        hidden_states=hidden_states,
        encoder_hidden_states=encoder_hidden_states,
        encoder_attention_mask=encoder_attention_mask,
        temb=temb,
        cos=cos,
        sin=sin,
        cos_cross=cos_cross,
        sin_cross=sin_cross,
        weights=weights.transformer_stack,
        eps=float(weights.eps),
        attn_fp32=bool(attn_fp32),
        parity_fp32=parity_fp32,
        accum_fp32=accum_fp32,
        cross_attn_accum_fp32=cross_attn_accum_fp32,
        use_fast_sdp=use_fast_sdp,
        quant=quant,
    )

    # Final layer -> latent-like output
    out = final_layer_forward(
        hs2,
        embedded_timestep,
        output_length=int(output_length),
        weights=weights.final_layer,
        eps=float(weights.eps),
        accum_fp32=use_fp32,
    )
    return out
