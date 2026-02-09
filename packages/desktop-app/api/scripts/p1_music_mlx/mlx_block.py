from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

import mlx.core as mx

from mlx_lite_la_attention import LiteLAWeights, lite_la_attention_forward
from mlx_sdp_attention import SDPAWeights, sdp_cross_attention_forward


def rms_norm(x: mx.array, eps: float) -> mx.array:
    # Match diffusers RMSNorm behavior closely by doing norm math in fp32.
    x32 = x.astype(mx.float32)
    mean2 = mx.mean(x32 * x32, axis=-1, keepdims=True)
    y = x32 * mx.rsqrt(mean2 + eps)
    return y.astype(x.dtype)


def silu(x: mx.array) -> mx.array:
    return x * mx.sigmoid(x)


def conv1d_nlc(
    x_nlc: mx.array,
    w_torch: mx.array,
    b: Optional[mx.array],
    *,
    stride: int = 1,
    padding: int = 0,
    dilation: int = 1,
    groups: int = 1,
) -> mx.array:
    """
    Torch Conv1d weights are [Cout, Cin/groups, K].
    MLX conv1d expects:
      x: [N, L, Cin]
      w: [Cout, K, Cin/groups]
    """
    # Match torch CPU/MPS by accumulating conv math in fp32.
    w = mx.transpose(w_torch, (0, 2, 1)).astype(mx.float32)
    x32 = x_nlc.astype(mx.float32)
    y = mx.conv1d(x32, w, stride=stride, padding=padding, dilation=dilation, groups=groups)
    if b is not None:
        y = y + b.astype(mx.float32)
    return y.astype(x_nlc.dtype)


@dataclass(frozen=True)
class BlockWeights:
    # AdaLN
    scale_shift_table: mx.array  # [6, dim]
    # Self-attn (LiteLA)
    self_attn: LiteLAWeights
    # Cross-attn (SDPA)
    cross_attn: SDPAWeights
    # FFN (GLUMBConv)
    ff_inv_w: mx.array
    ff_inv_b: mx.array
    ff_depth_w: mx.array
    ff_depth_b: mx.array
    ff_point_w: mx.array


def block_forward(
    *,
    hidden_states: mx.array,  # [B, S, dim]
    encoder_hidden_states: mx.array,  # [B, S2, dim]
    temb: mx.array,  # [B, 6*dim]
    cos: mx.array,  # [S, head_dim]
    sin: mx.array,  # [S, head_dim]
    cos_cross: mx.array,  # [S2, head_dim]
    sin_cross: mx.array,  # [S2, head_dim]
    weights: BlockWeights,
    eps: float = 1e-6,
    attn_fp32: bool = True,
) -> mx.array:
    dim = hidden_states.shape[-1]
    head_dim = int(cos.shape[-1])
    heads = int(dim // head_dim)

    # AdaLN params
    N = hidden_states.shape[0]
    adaln = mx.expand_dims(weights.scale_shift_table, axis=0) + mx.reshape(temb, (N, 6, -1))
    shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = mx.split(adaln, 6, axis=1)

    # Norm1 + modulate
    norm1_out = rms_norm(hidden_states, eps=eps)
    norm1 = norm1_out * (1.0 + scale_msa) + shift_msa

    # Self-attn (LiteLA)
    attn_out = lite_la_attention_forward(
        hidden_states=norm1,
        weights=weights.self_attn,
        heads=heads,
        cos=cos,
        sin=sin,
    )
    hs_after_self = hidden_states + (gate_msa * attn_out)

    # Cross-attn (SDPA)
    if attn_fp32:
        attn_compute_dtype = mx.float32
        softmax_dtype = mx.float32
    else:
        attn_compute_dtype = mx.float16
        softmax_dtype = mx.float32

    cross_out = sdp_cross_attention_forward(
        hidden_states=hs_after_self,
        encoder_hidden_states=encoder_hidden_states,
        weights=weights.cross_attn,
        heads=heads,
        cos=cos,
        sin=sin,
        cos_cross=cos_cross,
        sin_cross=sin_cross,
        attn_compute_dtype=attn_compute_dtype,
        softmax_dtype=softmax_dtype,
    )
    hs_after_cross = hs_after_self + cross_out

    # Norm2 + modulate
    norm2_out = rms_norm(hs_after_cross, eps=eps)
    norm2 = norm2_out * (1.0 + scale_mlp) + shift_mlp

    # FFN (GLUMBConv)
    x = conv1d_nlc(norm2, weights.ff_inv_w, weights.ff_inv_b, padding=0, groups=1)
    x = silu(x)
    x = conv1d_nlc(x, weights.ff_depth_w, weights.ff_depth_b, padding=1, groups=int(x.shape[-1]))
    x_main, gate = mx.split(x, 2, axis=-1)
    gate = silu(gate)
    ff_out = conv1d_nlc(x_main * gate, weights.ff_point_w, None, padding=0, groups=1)

    out = hs_after_cross + (gate_mlp * ff_out)
    return out


def block_forward_debug(
    *,
    hidden_states: mx.array,
    encoder_hidden_states: mx.array,
    temb: mx.array,
    cos: mx.array,
    sin: mx.array,
    cos_cross: mx.array,
    sin_cross: mx.array,
    weights: BlockWeights,
    eps: float = 1e-6,
    attn_fp32: bool = True,
) -> dict:
    """
    Same as block_forward but returns intermediate tensors to localize parity failures.
    """
    dim = hidden_states.shape[-1]
    head_dim = int(cos.shape[-1])
    heads = int(dim // head_dim)

    N = hidden_states.shape[0]
    adaln = mx.expand_dims(weights.scale_shift_table, axis=0) + mx.reshape(temb, (N, 6, -1))
    shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = mx.split(adaln, 6, axis=1)

    norm1_out = rms_norm(hidden_states, eps=eps)
    norm1 = norm1_out * (1.0 + scale_msa) + shift_msa

    attn_out = lite_la_attention_forward(
        hidden_states=norm1,
        weights=weights.self_attn,
        heads=heads,
        cos=cos,
        sin=sin,
    )
    hs_after_self = hidden_states + (gate_msa * attn_out)

    if attn_fp32:
        attn_compute_dtype = mx.float32
        softmax_dtype = mx.float32
    else:
        attn_compute_dtype = mx.float16
        softmax_dtype = mx.float32

    cross_out = sdp_cross_attention_forward(
        hidden_states=hs_after_self,
        encoder_hidden_states=encoder_hidden_states,
        weights=weights.cross_attn,
        heads=heads,
        cos=cos,
        sin=sin,
        cos_cross=cos_cross,
        sin_cross=sin_cross,
        attn_compute_dtype=attn_compute_dtype,
        softmax_dtype=softmax_dtype,
    )
    hs_after_cross = hs_after_self + cross_out

    norm2_out = rms_norm(hs_after_cross, eps=eps)
    norm2 = norm2_out * (1.0 + scale_mlp) + shift_mlp

    x = conv1d_nlc(norm2, weights.ff_inv_w, weights.ff_inv_b, padding=0, groups=1)
    x = silu(x)
    x = conv1d_nlc(x, weights.ff_depth_w, weights.ff_depth_b, padding=1, groups=int(x.shape[-1]))
    x_main, gate = mx.split(x, 2, axis=-1)
    gate = silu(gate)
    ff_out = conv1d_nlc(x_main * gate, weights.ff_point_w, None, padding=0, groups=1)

    out = hs_after_cross + (gate_mlp * ff_out)

    return {
        "norm1_out": norm1_out,
        "norm1_adaln": norm1,
        "self_attn_out": attn_out,
        "hs_after_self": hs_after_self,
        "cross_attn_out": cross_out,
        "hs_after_cross": hs_after_cross,
        "norm2_out": norm2_out,
        "norm2_adaln": norm2,
        "ff_out": ff_out,
        "out": out,
    }
