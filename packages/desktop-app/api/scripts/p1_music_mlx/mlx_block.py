from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

import mlx.core as mx

from mlx_lite_la_attention import LiteLAWeights, lite_la_attention_forward
from mlx_quant import QuantConfig
from mlx_sdp_attention import SDPAWeights, sdp_cross_attention_forward

_CONV1D_W_CACHE: dict[int, mx.array] = {}
_CONV1D_K1_W_T_CACHE: dict[int, mx.array] = {}
_CONV1D_K1_W2_CACHE: dict[int, mx.array] = {}


def rms_norm(x: mx.array, eps: float, *, parity_fp32: bool) -> mx.array:
    # Parity mode matches diffusers closely by doing norm math in fp32.
    x_acc = x.astype(mx.float32 if parity_fp32 else x.dtype)
    mean2 = mx.mean(x_acc * x_acc, axis=-1, keepdims=True)
    y = x_acc * mx.rsqrt(mean2 + eps)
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
    accum_dtype: mx.Dtype,
    quant: Optional[QuantConfig] = None,
) -> mx.array:
    """
    Torch Conv1d weights are [Cout, Cin/groups, K].
    MLX conv1d expects:
      x: [N, L, Cin]
      w: [Cout, K, Cin/groups]
    """
    # Fast path: 1x1 conv with groups=1 is just a per-token matmul. On Metal this is
    # typically faster than routing through conv1d, especially for large Cin/Cout.
    if (
        w_torch.ndim == 3
        and int(w_torch.shape[-1]) == 1
        and int(groups) == 1
        and int(stride) == 1
        and int(padding) == 0
        and int(dilation) == 1
    ):
        key = id(w_torch)
        w_t = _CONV1D_K1_W_T_CACHE.get(key)
        if w_t is None:
            # Torch: [Cout, Cin, 1] -> [Cin, Cout] for matmul with x:[N,L,Cin].
            w_t = mx.transpose(w_torch[:, :, 0])
            _CONV1D_K1_W_T_CACHE[key] = w_t
        x_acc = x_nlc.astype(accum_dtype)
        # Prefer a 2D matmul; tends to map to faster GEMM kernels than a 3D batched matmul.
        n, l, cin = x_acc.shape
        x2 = mx.reshape(x_acc, (n * l, cin))
        if quant is not None:
            from mlx_quant import quantized_linear

            # quantized_linear expects weight in [Cout, Cin] (torch convention).
            w2 = _CONV1D_K1_W2_CACHE.get(id(w_torch))
            if w2 is None:
                w2 = w_torch[:, :, 0].astype(mx.float16)
                _CONV1D_K1_W2_CACHE[id(w_torch)] = w2
            b2 = b.astype(mx.float16) if b is not None else None
            y2 = quantized_linear(x2.astype(mx.float16), w2, b2, quant)
        else:
            y2 = mx.matmul(x2, w_t)
            if b is not None:
                y2 = y2 + b.astype(accum_dtype)
        y = mx.reshape(y2, (n, l, int(y2.shape[-1])))
        return y.astype(x_nlc.dtype)

    key = id(w_torch)
    w = _CONV1D_W_CACHE.get(key)
    if w is None:
        w = mx.transpose(w_torch, (0, 2, 1))
        _CONV1D_W_CACHE[key] = w
    x_acc = x_nlc.astype(accum_dtype)
    y = mx.conv1d(x_acc, w, stride=stride, padding=padding, dilation=dilation, groups=groups)
    if b is not None:
        y = y + b.astype(accum_dtype)
    return y.astype(x_nlc.dtype)


def clear_caches() -> None:
    _CONV1D_W_CACHE.clear()
    _CONV1D_K1_W_T_CACHE.clear()
    _CONV1D_K1_W2_CACHE.clear()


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
    encoder_attention_mask: Optional[mx.array] = None,  # [B, S2]
    temb: mx.array,  # [B, 6*dim]
    cos: mx.array,  # [S, head_dim]
    sin: mx.array,  # [S, head_dim]
    cos_cross: mx.array,  # [S2, head_dim]
    sin_cross: mx.array,  # [S2, head_dim]
    weights: BlockWeights,
    eps: float = 1e-6,
    attn_fp32: bool = True,
    parity_fp32: bool = True,
    accum_fp32: bool = False,
    cross_attn_accum_fp32: bool = False,
    use_fast_sdp: bool = True,
    quant: Optional[QuantConfig] = None,
) -> mx.array:
    dim = hidden_states.shape[-1]
    head_dim = int(cos.shape[-1])
    heads = int(dim // head_dim)
    norm_fp32 = bool(parity_fp32 or accum_fp32)
    accum_dtype = mx.float32 if norm_fp32 else mx.float16
    attn_proj_accum_fp32 = bool(parity_fp32 or accum_fp32 or cross_attn_accum_fp32)

    # AdaLN params
    N = hidden_states.shape[0]
    adaln = mx.expand_dims(weights.scale_shift_table, axis=0) + mx.reshape(temb, (N, 6, -1))
    shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = mx.split(adaln, 6, axis=1)

    # Norm1 + modulate
    norm1_out = rms_norm(hidden_states, eps=eps, parity_fp32=norm_fp32)
    norm1 = norm1_out * (1.0 + scale_msa) + shift_msa

    # Self-attn (LiteLA)
    attn_out = lite_la_attention_forward(
        hidden_states=norm1,
        weights=weights.self_attn,
        heads=heads,
        cos=cos,
        sin=sin,
        parity_fp32=parity_fp32,
        accum_fp32=attn_proj_accum_fp32,
        quant=quant,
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
        encoder_attention_mask=encoder_attention_mask,
        weights=weights.cross_attn,
        heads=heads,
        cos=cos,
        sin=sin,
        cos_cross=cos_cross,
        sin_cross=sin_cross,
        attn_compute_dtype=attn_compute_dtype,
        softmax_dtype=softmax_dtype,
        parity_fp32=parity_fp32,
        accum_fp32=attn_proj_accum_fp32,
        use_fast_sdp=bool(use_fast_sdp),
        quant=quant,
    )
    hs_after_cross = hs_after_self + cross_out

    # Norm2 + modulate
    norm2_out = rms_norm(hs_after_cross, eps=eps, parity_fp32=norm_fp32)
    norm2 = norm2_out * (1.0 + scale_mlp) + shift_mlp

    # FFN (GLUMBConv)
    x = conv1d_nlc(
        norm2,
        weights.ff_inv_w,
        weights.ff_inv_b,
        padding=0,
        groups=1,
        accum_dtype=accum_dtype,
        quant=quant,
    )
    x = silu(x)
    x = conv1d_nlc(
        x,
        weights.ff_depth_w,
        weights.ff_depth_b,
        padding=1,
        groups=int(x.shape[-1]),
        accum_dtype=accum_dtype,
    )
    x_main, gate = mx.split(x, 2, axis=-1)
    gate = silu(gate)
    ff_out = conv1d_nlc(
        x_main * gate,
        weights.ff_point_w,
        None,
        padding=0,
        groups=1,
        accum_dtype=accum_dtype,
        quant=quant,
    )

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
    parity_fp32: bool = True,
) -> dict:
    """
    Same as block_forward but returns intermediate tensors to localize parity failures.
    """
    dim = hidden_states.shape[-1]
    head_dim = int(cos.shape[-1])
    heads = int(dim // head_dim)
    accum_dtype = mx.float32 if parity_fp32 else mx.float16

    N = hidden_states.shape[0]
    adaln = mx.expand_dims(weights.scale_shift_table, axis=0) + mx.reshape(temb, (N, 6, -1))
    shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = mx.split(adaln, 6, axis=1)

    norm1_out = rms_norm(hidden_states, eps=eps, parity_fp32=parity_fp32)
    norm1 = norm1_out * (1.0 + scale_msa) + shift_msa

    attn_out = lite_la_attention_forward(
        hidden_states=norm1,
        weights=weights.self_attn,
        heads=heads,
        cos=cos,
        sin=sin,
        parity_fp32=parity_fp32,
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
        parity_fp32=parity_fp32,
    )
    hs_after_cross = hs_after_self + cross_out

    norm2_out = rms_norm(hs_after_cross, eps=eps, parity_fp32=parity_fp32)
    norm2 = norm2_out * (1.0 + scale_mlp) + shift_mlp

    x = conv1d_nlc(norm2, weights.ff_inv_w, weights.ff_inv_b, padding=0, groups=1, accum_dtype=accum_dtype)
    x = silu(x)
    x = conv1d_nlc(
        x,
        weights.ff_depth_w,
        weights.ff_depth_b,
        padding=1,
        groups=int(x.shape[-1]),
        accum_dtype=accum_dtype,
    )
    x_main, gate = mx.split(x, 2, axis=-1)
    gate = silu(gate)
    ff_out = conv1d_nlc(
        x_main * gate, weights.ff_point_w, None, padding=0, groups=1, accum_dtype=accum_dtype
    )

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
