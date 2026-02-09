from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, List, Sequence

import numpy as np


class SafeTensorsNumpyReader:
    """
    Minimal safetensors reader that can return numpy arrays without torch.

    Motivation:
    - `safetensors.safe_open(..., framework="np")` fails if the file contains BF16 tensors
      and numpy doesn't know a `bfloat16` dtype (common in ACE-Step checkpoints).
    - We want MLX-only benchmarking/parity scripts that do not import torch.
    """

    def __init__(self, path: str):
        from pathlib import Path

        self.path = str(Path(path).expanduser().resolve())
        self._fp = None
        self._mmap = None
        self._header = None

    def __enter__(self) -> "SafeTensorsNumpyReader":
        import json
        import mmap
        import struct

        self._fp = open(self.path, "rb")  # pylint: disable=consider-using-with
        self._mmap = mmap.mmap(self._fp.fileno(), 0, access=mmap.ACCESS_READ)
        # File format: [u64 header_len][header_json][tensor_data...]
        header_len = struct.unpack("<Q", self._mmap[:8])[0]
        header_bytes = self._mmap[8 : 8 + header_len]
        self._header = json.loads(header_bytes.decode("utf-8"))
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        if self._mmap is not None:
            try:
                self._mmap.close()
            finally:
                self._mmap = None
        if self._fp is not None:
            try:
                self._fp.close()
            finally:
                self._fp = None
        self._header = None

    def keys(self) -> list[str]:
        if not isinstance(self._header, dict):
            return []
        return [k for k in self._header.keys() if k != "__metadata__"]

    def get_tensor(self, key: str) -> np.ndarray:
        if self._mmap is None or not isinstance(self._header, dict):
            raise RuntimeError("SafeTensorsNumpyReader is not open")
        entry = self._header.get(key)
        if entry is None:
            raise KeyError(key)
        dtype = str(entry.get("dtype", "")).upper()
        shape = entry.get("shape", [])
        offsets = entry.get("data_offsets", None)
        if offsets is None or len(offsets) != 2:
            raise ValueError(f"Invalid data_offsets for {key}")

        # Data offsets are relative to the start of the data section.
        # The data section begins at 8 + header_len.
        import struct

        header_len = struct.unpack("<Q", self._mmap[:8])[0]
        data_base = 8 + int(header_len)
        b0 = data_base + int(offsets[0])
        b1 = data_base + int(offsets[1])
        buf = memoryview(self._mmap)[b0:b1]

        if dtype in ("F16", "FLOAT16"):
            arr = np.frombuffer(buf, dtype=np.float16)
        elif dtype in ("F32", "FLOAT32"):
            arr = np.frombuffer(buf, dtype=np.float32)
        elif dtype in ("BF16", "BFLOAT16"):
            # safetensors stores bf16 as uint16 words of the *top* 16 bits of float32.
            u16 = np.frombuffer(buf, dtype=np.uint16)
            u32 = (u16.astype(np.uint32) << np.uint32(16)).view(np.float32)
            arr = u32.astype(np.float16)
        else:
            raise TypeError(f"Unsupported dtype for MLX weights: {dtype} ({key})")

        # Reshape and return.
        if shape:
            arr = arr.reshape(tuple(int(x) for x in shape))
        return arr


def _to_fp16(arr: np.ndarray) -> np.ndarray:
    # MLX matmul/conv kernels are generally best with fp16 weights.
    # Also normalize any bf16/float64/etc to fp16 for portability.
    if arr.dtype == np.float16:
        return arr
    if arr.dtype == np.float32:
        return arr.astype(np.float16)
    return arr.astype(np.float16)


@dataclass(frozen=True)
class AceStepTransformerConfig:
    num_layers: int
    num_attention_heads: int
    attention_head_dim: int
    mlp_ratio: float
    rope_theta: float

    @property
    def dim(self) -> int:
        return int(self.num_attention_heads * self.attention_head_dim)


def parse_cfg(cfg: dict) -> AceStepTransformerConfig:
    num_layers = int(cfg.get("num_layers", 24))
    head_dim = int(cfg.get("attention_head_dim", 128))
    heads = int(cfg.get("num_attention_heads", 20))
    mlp_ratio = float(cfg.get("mlp_ratio", 2.5))
    rope_theta = float(cfg.get("rope_theta", 1000000.0))
    return AceStepTransformerConfig(
        num_layers=num_layers,
        num_attention_heads=heads,
        attention_head_dim=head_dim,
        mlp_ratio=mlp_ratio,
        rope_theta=rope_theta,
    )


def parse_blocks(expr: str, max_layers: int) -> List[int]:
    expr = (expr or "").strip()
    if expr in ("", "all"):
        return list(range(max_layers))
    blocks: List[int] = []
    for part in expr.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a_str, b_str = part.split("-", 1)
            a = int(a_str.strip())
            b = int(b_str.strip())
            if b < a:
                a, b = b, a
            blocks.extend(list(range(a, b + 1)))
        else:
            blocks.append(int(part))
    blocks = sorted(set([b for b in blocks if 0 <= b < max_layers]))
    return blocks


def required_block_suffixes() -> Sequence[str]:
    return (
        "scale_shift_table",
        # self attn
        "attn.to_q.weight",
        "attn.to_q.bias",
        "attn.to_k.weight",
        "attn.to_k.bias",
        "attn.to_v.weight",
        "attn.to_v.bias",
        "attn.to_out.0.weight",
        "attn.to_out.0.bias",
        # cross attn
        "cross_attn.to_q.weight",
        "cross_attn.to_q.bias",
        "cross_attn.to_k.weight",
        "cross_attn.to_k.bias",
        "cross_attn.to_v.weight",
        "cross_attn.to_v.bias",
        "cross_attn.to_out.0.weight",
        "cross_attn.to_out.0.bias",
        # ffn
        "ff.inverted_conv.conv.weight",
        "ff.inverted_conv.conv.bias",
        "ff.depth_conv.conv.weight",
        "ff.depth_conv.conv.bias",
        "ff.point_conv.conv.weight",
    )


def load_block_weights_np(*, st, block_index: int, suffixes: Iterable[str]) -> dict[str, np.ndarray]:
    """
    Load a subset of tensors for a given transformer block into numpy arrays.

    `st` is a handle that supports `get_tensor(key)`, such as:
    - `safetensors.safe_open(...)`
    - `SafeTensorsNumpyReader` (preferred for MLX-only scripts)
    """
    prefix = f"transformer_blocks.{block_index}."
    out: dict[str, np.ndarray] = {}
    for suf in suffixes:
        key = prefix + suf
        arr = st.get_tensor(key)
        out[suf] = _to_fp16(arr)
    return out
