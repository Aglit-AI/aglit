#!/usr/bin/env python3
"""
Long-lived ACE-Step runner for p1_music.

Why this exists:
- `p1_music_ace_runner.py` is a one-shot script. Starting a new Python process per job means
  re-loading multi-GB checkpoints for every call, which dominates runtime on macOS.
- This server keeps the process (and loaded checkpoints) warm between requests.

Protocol:
- Reads newline-delimited JSON on stdin.
- Each line must be: {"request": "/abs/path/to/request.json"}
- Writes exactly one JSON line to stdout per request (success or error).
- All logs/progress go to stderr.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import math
import os
import platform
import sys
import time
from pathlib import Path

# Reuse helper utilities (clip/splice, parsing, rss) from the one-shot runner.
from p1_music_ace_runner import (  # pylint: disable=import-error
    _as_list,
    _audio_info,
    _bool,
    _clip_audio_for_repaint,
    _integer,
    _maxrss_mb,
    _number,
    _resolve_output_path,
    _resolve_result_path,
    _splice_repaint_segment,
)


def _probe_metal_default_device() -> dict:
    if platform.system() != "Darwin":
        return {"supported": False}
    try:
        lib = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/Metal.framework/Metal")
        lib.MTLCreateSystemDefaultDevice.restype = ctypes.c_void_p
        ptr = lib.MTLCreateSystemDefaultDevice()
        return {"supported": True, "has_default_device": bool(ptr)}
    except Exception as err:
        return {"supported": True, "has_default_device": False, "error": str(err)}


def _patch_torchaudio_torchcodec_fallback() -> None:
    """
    Match the best-effort torchcodec fallback used in `p1_music_ace_runner.py`.
    We keep this duplicated here so server-mode doesn't regress when torchcodec
    isn't installed.
    """
    try:
        import torchaudio  # pylint: disable=import-error,import-outside-toplevel
        import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel
        import numpy as np  # pylint: disable=import-error,import-outside-toplevel
        import torch  # pylint: disable=import-error,import-outside-toplevel

        def _soundfile_load(filepath):
            data, sr = sf.read(str(filepath), always_2d=True)
            if data.dtype != np.float32:
                data = data.astype(np.float32, copy=False)
            tensor = torch.from_numpy(data).T.contiguous()
            return tensor, int(sr)

        def _soundfile_save(filepath, src, sample_rate, **_kwargs):
            data = src
            if isinstance(data, torch.Tensor):
                data = data.detach().cpu().float().numpy()
            else:
                data = np.asarray(data, dtype=np.float32)
            if data.ndim == 2 and data.shape[0] <= 8:
                data = data.T
            sf.write(str(filepath), data, int(sample_rate))

        _orig_save = torchaudio.save

        def _patched_save(filepath, src, sample_rate, *args, **kwargs):
            try:
                return _orig_save(filepath, src, sample_rate, *args, **kwargs)
            except ImportError as err:
                if "torchcodec" in str(err).lower():
                    return _soundfile_save(filepath, src, sample_rate, **kwargs)
                raise

        torchaudio.save = _patched_save  # type: ignore[assignment]

        _orig_load = torchaudio.load

        def _patched_load(filepath, *args, **kwargs):
            try:
                return _orig_load(filepath, *args, **kwargs)
            except ImportError as err:
                if "torchcodec" in str(err).lower():
                    return _soundfile_load(filepath)
                raise

        torchaudio.load = _patched_load  # type: ignore[assignment]
    except Exception:
        return


_ORIG_SDPA = None


def _patch_mps_sdpa(config: dict, *, resolved_device: str) -> str:
    """
    Some macOS + PyTorch combos have a pathological `scaled_dot_product_attention` implementation
    on MPS. Provide an optional matmul-based SDPA implementation to avoid extremely slow paths.

    Returns the active SDPA impl: "sdpa" or "matmul".
    """
    global _ORIG_SDPA

    try:
        import torch  # pylint: disable=import-error,import-outside-toplevel
        import torch.nn.functional as F  # pylint: disable=import-error,import-outside-toplevel
    except Exception:
        return "sdpa"

    mode = str(config.get("mps_sdpa", "sdpa") or "sdpa").strip().lower()
    if resolved_device != "mps":
        mode = "sdpa"

    if _ORIG_SDPA is None:
        _ORIG_SDPA = getattr(F, "scaled_dot_product_attention", None)

    if mode not in ("auto", "matmul"):
        # Restore original SDPA if we previously patched it.
        try:
            if callable(_ORIG_SDPA) and getattr(F, "scaled_dot_product_attention", None) is not _ORIG_SDPA:
                F.scaled_dot_product_attention = _ORIG_SDPA  # type: ignore[assignment]
        except Exception:
            pass
        return "sdpa"

    if not callable(getattr(F, "scaled_dot_product_attention", None)) or not callable(_ORIG_SDPA):
        return "sdpa"

    causal_mask_cache: dict[tuple[int, int, str], object] = {}

    def _get_causal_mask(l: int, s: int, device):
        key = (int(l), int(s), str(device))
        cached = causal_mask_cache.get(key)
        if cached is not None:
            return cached
        mask = torch.ones((int(l), int(s)), device=device, dtype=torch.bool).tril()
        if len(causal_mask_cache) > 8:
            causal_mask_cache.clear()
        causal_mask_cache[key] = mask
        return mask

    def _manual_sdpa(
        q,
        k,
        v,
        attn_mask=None,
        dropout_p=0.0,
        is_causal=False,
        scale=None,
        **_kwargs,
    ):
        if scale is None:
            scale = 1.0 / math.sqrt(float(q.shape[-1]))

        scores = torch.matmul(q, k.transpose(-2, -1)) * float(scale)

        if attn_mask is not None:
            if getattr(attn_mask, "dtype", None) == torch.bool:
                scores = scores.masked_fill(attn_mask, float("-inf"))
            else:
                scores = scores + attn_mask

        if is_causal:
            l = int(scores.shape[-2])
            s = int(scores.shape[-1])
            causal = _get_causal_mask(l, s, scores.device)
            scores = scores.masked_fill(~causal, float("-inf"))

        softmax_fp32 = _bool(config.get("mps_sdpa_softmax_fp32"), False)
        if softmax_fp32:
            probs = torch.softmax(scores.float(), dim=-1).to(q.dtype)
        else:
            probs = torch.softmax(scores, dim=-1)

        if dropout_p and float(dropout_p) > 0.0:
            probs = torch.nn.functional.dropout(probs, p=float(dropout_p), training=False)
        return torch.matmul(probs, v)

    def _patched_sdpa(q, k, v, attn_mask=None, dropout_p=0.0, is_causal=False, **kwargs):
        if getattr(q, "device", None) is not None and q.device.type == "mps":
            return _manual_sdpa(
                q,
                k,
                v,
                attn_mask=attn_mask,
                dropout_p=dropout_p,
                is_causal=is_causal,
                **kwargs,
            )
        return _ORIG_SDPA(  # type: ignore[misc]
            q,
            k,
            v,
            attn_mask=attn_mask,
            dropout_p=dropout_p,
            is_causal=is_causal,
            **kwargs,
        )

    try:
        F.scaled_dot_product_attention = _patched_sdpa  # type: ignore[assignment]
        return "matmul"
    except Exception:
        return "sdpa"


class _PipelineCache:
    def __init__(self, runtime_path: str):
        self.runtime_path = runtime_path
        self._cache: dict[tuple, object] = {}
        self._mps_sdpa_impl: str = "sdpa"

    def get(self, *, checkpoint_path: str, config: dict) -> object:
        # Device selection is internal to ACEStepPipeline (cuda -> mps -> cpu).
        # We still enforce "strict_device" behavior to avoid silent CPU fallback.
        import torch  # pylint: disable=import-error,import-outside-toplevel
        import gc  # pylint: disable=import-outside-toplevel

        device_raw = str(config.get("device", "auto") or "auto").strip().lower()
        strict_device = _bool(config.get("strict_device"), False)
        metal_probe = _probe_metal_default_device()

        def _resolve_device() -> str:
            if device_raw in ("auto", ""):
                if torch.cuda.is_available():
                    return "cuda"
                if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                    return "mps"
                return "cpu"
            if device_raw in ("cuda", "gpu"):
                if not torch.cuda.is_available():
                    raise RuntimeError("config.device=cuda requested but CUDA is not available")
                return "cuda"
            if device_raw == "mps":
                if not (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()):
                    mps_built = bool(hasattr(torch.backends, "mps") and torch.backends.mps.is_built())
                    raise RuntimeError(
                        "config.device=mps requested but MPS is not available. "
                        f"(mps_is_built={mps_built}, metal_probe={metal_probe})"
                    )
                return "mps"
            if device_raw == "cpu":
                return "cpu"
            raise RuntimeError(f"Unsupported config.device: {device_raw}")

        resolved_device = _resolve_device()
        if strict_device and device_raw in ("auto", "") and resolved_device == "cpu":
            raise RuntimeError(
                "config.strict_device=true but no GPU backend is available (CUDA/MPS). "
                "Refusing to run on CPU."
            )

        # Optional SDPA fallback patch (MPS only).
        self._mps_sdpa_impl = _patch_mps_sdpa(config, resolved_device=resolved_device)

        # Dtype control: ACE-Step reads ACE_PIPELINE_DTYPE during pipeline init.
        dtype = "bfloat16" if _bool(config.get("bf16"), True) else "float32"
        if resolved_device == "mps":
            dtype = "float16" if _bool(config.get("fp16"), True) else "float32"
        if resolved_device == "mps" and dtype == "float16":
            os.environ["ACE_PIPELINE_DTYPE"] = "float16"
        else:
            os.environ.pop("ACE_PIPELINE_DTYPE", None)

        torch_compile = _bool(config.get("torch_compile"), False)
        cpu_offload = _bool(config.get("cpu_offload"), False)
        overlapped_decode_cfg = config.get("overlapped_decode")
        overlapped_decode = _bool(overlapped_decode_cfg, False)

        # Keep key narrow; if any of these change we rebuild the pipeline.
        key = (str(Path(checkpoint_path).expanduser().resolve()), dtype, torch_compile, cpu_offload, overlapped_decode)
        cached = self._cache.get(key)
        if cached is not None:
            return cached

        # Clean up stale pipelines if callers churn configs. This avoids slowly pinning memory.
        if len(self._cache) >= 2:
            self._cache.clear()
            gc.collect()

        from acestep.pipeline_ace_step import ACEStepPipeline  # pylint: disable=import-error,import-outside-toplevel

        sys.stderr.write(f"[p1_music_server] init_pipeline key={key}\\n")
        sys.stderr.flush()
        model = ACEStepPipeline(
            checkpoint_dir=str(Path(checkpoint_path).expanduser().resolve()),
            dtype=dtype,
            torch_compile=torch_compile,
            cpu_offload=cpu_offload,
            overlapped_decode=overlapped_decode,
        )
        self._cache[key] = model
        return model

    def get_mps_sdpa_impl(self) -> str:
        return self._mps_sdpa_impl


def _run_one(payload: dict, cache: _PipelineCache) -> dict:
    config = payload.get("config") or {}
    action = str(payload.get("action", "create")).strip().lower()
    prompt = str(payload.get("prompt", "") or "").strip()
    lyrics = str(payload.get("lyrics", "") or "")
    duration_seconds = _number(payload.get("duration_seconds"), 30.0)
    assets = payload.get("assets") or {}

    runtime_path = payload.get("runtime_path")
    checkpoint_path = payload.get("checkpoint_path")
    if not runtime_path:
        raise ValueError("runtime_path is required")
    if not checkpoint_path:
        raise ValueError("checkpoint_path is required")

    explicit_output_path = _resolve_output_path(payload.get("output_path") or "audio_output.wav")
    pipeline_save_path = explicit_output_path

    model = cache.get(checkpoint_path=checkpoint_path, config=config)

    infer_step = _integer(config.get("steps"), 40)
    guidance_scale = _number(config.get("guidance_scale"), 12.0)
    guidance_scale_text = config.get("guidance_scale_text", None)
    guidance_scale_lyric = config.get("guidance_scale_lyric", None)
    guidance_scale_text = _number(guidance_scale_text, None) if guidance_scale_text is not None else None
    guidance_scale_lyric = _number(guidance_scale_lyric, None) if guidance_scale_lyric is not None else None
    if (guidance_scale_text is None and guidance_scale_lyric is None) and lyrics:
        guidance_scale_text = float(guidance_scale)
        guidance_scale_lyric = float(guidance_scale)
    elif guidance_scale_text is None and guidance_scale_lyric is not None:
        guidance_scale_text = float(guidance_scale_lyric)
    elif guidance_scale_lyric is None and guidance_scale_text is not None:
        guidance_scale_lyric = float(guidance_scale_text)

    scheduler_type = str(config.get("scheduler_type", "euler"))
    cfg_type = str(config.get("cfg_type", "apg"))
    omega_scale = _number(config.get("omega_scale"), 10.0)
    output_format = str(config.get("output_format", "wav")).lower()
    seed = config.get("seed")
    manual_seeds = _as_list(seed) if seed is not None else None

    call_kwargs = {
        "format": output_format,
        "audio_duration": duration_seconds,
        "prompt": prompt,
        "lyrics": lyrics,
        "infer_step": infer_step,
        "guidance_scale": guidance_scale,
        "scheduler_type": scheduler_type,
        "cfg_type": cfg_type,
        "omega_scale": omega_scale,
        "guidance_scale_text": guidance_scale_text,
        "guidance_scale_lyric": guidance_scale_lyric,
        "manual_seeds": manual_seeds,
        "save_path": explicit_output_path,
        "batch_size": 1,
        "debug": False,
    }

    task = "text2music"
    repaint_clip_meta = None
    repaint_splice_meta = None

    if action == "edit":
        source_audio_path = assets.get("source_audio_path")
        if not source_audio_path:
            raise ValueError("edit requires assets.source_audio_path")
        source_audio_path = str(Path(source_audio_path).expanduser().resolve())
        if not os.path.exists(source_audio_path):
            raise FileNotFoundError(f"source audio not found: {source_audio_path}")

        mask = assets.get("mask") or {}
        repaint_start = mask.get("start_sec")
        repaint_end = mask.get("end_sec")
        has_mask = repaint_start is not None and repaint_end is not None

        if has_mask:
            mask_mode = str(config.get("mask_mode", "edit") or "edit").strip().lower()
            if mask_mode not in ("edit", "repaint"):
                mask_mode = "edit"
            task = "repaint" if mask_mode == "repaint" else "edit"
            repaint_start_f = _number(repaint_start, 0.0)
            repaint_end_f = _number(repaint_end, duration_seconds)
            repaint_start_f = max(0.0, min(float(repaint_start_f), float(duration_seconds)))
            repaint_end_f = max(repaint_start_f + 0.01, min(float(repaint_end_f), float(duration_seconds)))

            src_audio_info = _audio_info(source_audio_path)
            src_seconds = None
            try:
                if src_audio_info and src_audio_info.get("seconds") is not None:
                    src_seconds = float(src_audio_info.get("seconds"))
            except Exception:
                src_seconds = None

            context = _number(config.get("repaint_clip_context_sec"), None)
            if context is None:
                context = _number(config.get("repaint_clip_margin_sec"), 1.0)
            context = max(0.0, float(context))
            clip_start = max(0.0, float(repaint_start_f) - context)
            clip_end = float(repaint_end_f) + context
            clip_end = min(clip_end, float(duration_seconds))
            if src_seconds is not None and src_seconds > 0.0:
                clip_end = min(clip_end, src_seconds)
            clip_duration = max(0.1, float(clip_end) - float(clip_start))

            new_repaint_start = max(0.0, float(repaint_start_f) - float(clip_start))
            new_repaint_end = max(new_repaint_start + 0.01, float(repaint_end_f) - float(clip_start))
            if new_repaint_end > clip_duration:
                new_repaint_end = clip_duration

            clip_out = str(Path(explicit_output_path).with_suffix("")) + "_src_clip.wav"
            clipped_src_path = _clip_audio_for_repaint(
                src_audio_path=source_audio_path,
                clip_start_sec=clip_start,
                clip_duration_sec=clip_duration,
                out_path=clip_out,
            )

            pipeline_save_path = str(Path(explicit_output_path).with_suffix("")) + (
                "_repaint_clip.wav" if task == "repaint" else "_edit_clip.wav"
            )
            call_kwargs["save_path"] = pipeline_save_path
            call_kwargs["audio_duration"] = float(clip_duration)
            repaint_clip_meta = {
                "clip_start_sec": float(clip_start),
                "clip_duration_sec": float(clip_duration),
                "repaint_start_sec_in_clip": float(new_repaint_start),
                "repaint_end_sec_in_clip": float(new_repaint_end),
                "pipeline_save_path": str(pipeline_save_path),
                "context_sec": float(context),
                "mask_mode": str(mask_mode),
            }

            if task == "repaint":
                call_kwargs.update(
                    {
                        "task": "repaint",
                        "src_audio_path": clipped_src_path,
                        "repaint_start": new_repaint_start,
                        "repaint_end": new_repaint_end,
                        "retake_variance": _number(config.get("retake_variance"), 0.9),
                    }
                )
            else:
                source_prompt = str(config.get("source_prompt", "") or "")
                source_lyrics = str(config.get("source_lyrics", "") or "")
                call_kwargs.update(
                    {
                        "task": "edit",
                        "prompt": source_prompt,
                        "lyrics": source_lyrics,
                        "src_audio_path": clipped_src_path,
                        "edit_target_prompt": prompt,
                        "edit_target_lyrics": lyrics,
                        "edit_n_min": _number(config.get("edit_n_min"), 0.7),
                        "edit_n_max": _number(config.get("edit_n_max"), 1.0),
                        "edit_n_avg": _integer(config.get("edit_n_avg"), 1),
                    }
                )
        else:
            task = "edit"
            source_audio_path = str(Path(assets.get("source_audio_path")).expanduser().resolve())
            source_prompt = str(config.get("source_prompt", "") or "")
            source_lyrics = str(config.get("source_lyrics", "") or "")
            call_kwargs.update(
                {
                    "task": task,
                    "prompt": source_prompt,
                    "lyrics": source_lyrics,
                    "src_audio_path": source_audio_path,
                    "edit_target_prompt": prompt,
                    "edit_target_lyrics": lyrics,
                    "edit_n_min": _number(config.get("edit_n_min"), 0.7),
                    "edit_n_max": _number(config.get("edit_n_max"), 1.0),
                    "edit_n_avg": _integer(config.get("edit_n_avg"), 1),
                }
            )

    started = time.time()
    result = model(**call_kwargs)
    elapsed_ms = int((time.time() - started) * 1000)
    output_path = _resolve_result_path(result, pipeline_save_path)
    output_path = str(Path(output_path).expanduser().resolve())
    if not os.path.exists(output_path):
        raise RuntimeError(f"expected output not found: {output_path}")

    if repaint_clip_meta is not None:
        try:
            splice_fade = _number(config.get("repaint_splice_crossfade_sec"), 0.02)
            repaint_splice_meta = _splice_repaint_segment(
                source_audio_path=str(Path(assets.get("source_audio_path")).expanduser().resolve()),
                repaint_clip_output_path=output_path,
                target_duration_sec=float(duration_seconds),
                clip_start_sec=float(repaint_clip_meta.get("clip_start_sec") or 0.0),
                repaint_start_sec_in_clip=float(repaint_clip_meta.get("repaint_start_sec_in_clip") or 0.0),
                repaint_end_sec_in_clip=float(repaint_clip_meta.get("repaint_end_sec_in_clip") or 0.0),
                out_path=explicit_output_path,
                crossfade_sec=float(splice_fade),
            )
            output_path = str(Path(explicit_output_path).expanduser().resolve())
        except Exception as err:
            sys.stderr.write(f"[p1_music_server] repaint_splice_failed: {err}\\n")
            sys.stderr.flush()

    # Produce a compact-but-useful diagnostics dict (keeps UI stable; avoids giant outputs).
    details = {
        "task": task,
        "elapsed_ms": elapsed_ms,
        "maxrss_mb": _maxrss_mb(),
        "requested_device": str((payload.get("config") or {}).get("device", "auto")),
        "strict_device": bool(_bool((payload.get("config") or {}).get("strict_device"), False)),
        "pipeline_device": str(getattr(model, "device", None)),
        "pipeline_dtype": str(getattr(model, "dtype", None)),
        "torch_version": None,
        "platform": {
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
            "mac_ver": platform.mac_ver()[0],
        },
        "metal_probe": _probe_metal_default_device(),
        "mps_env": {
            "PYTORCH_ENABLE_MPS_FALLBACK": os.environ.get("PYTORCH_ENABLE_MPS_FALLBACK"),
            "ACE_PIPELINE_DTYPE": os.environ.get("ACE_PIPELINE_DTYPE"),
        },
        "mps_sdpa_impl": cache.get_mps_sdpa_impl(),
        "guidance_scale_text": guidance_scale_text,
        "guidance_scale_lyric": guidance_scale_lyric,
        "audio": {
            "requested_duration_seconds": duration_seconds,
            "repaint_clip": repaint_clip_meta,
            "repaint_splice": repaint_splice_meta,
        },
    }
    try:
        import torch  # pylint: disable=import-error,import-outside-toplevel

        details["torch_version"] = getattr(torch, "__version__", None)
        details["mps_is_built"] = bool(hasattr(torch.backends, "mps") and torch.backends.mps.is_built())
        details["mps_available"] = bool(hasattr(torch.backends, "mps") and torch.backends.mps.is_available())
    except Exception:
        pass

    return {"success": True, "output_path": output_path, "details": details}


def main() -> None:
    parser = argparse.ArgumentParser(description="p1_music ACE-Step warm server")
    parser.add_argument("--runtime-path", required=True, help="ACE-Step runtime root (contains acestep/).")
    args = parser.parse_args()

    runtime_path = str(Path(args.runtime_path).expanduser().resolve())
    if not os.path.exists(runtime_path):
        raise FileNotFoundError(f"runtime_path not found: {runtime_path}")

    # Keep stdout JSON-only. Everything else goes to stderr.
    sys.stderr.write(f"[p1_music_server] starting runtime_path={runtime_path}\\n")
    sys.stderr.flush()

    # Enforce "no silent MPS fallback" globally. If MPS is unavailable, the pipeline will use CPU.
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "0")

    sys.path.insert(0, runtime_path)

    # Import torch once up front (so we fail fast on broken envs).
    import torch  # pylint: disable=import-error,import-outside-toplevel
    _patch_torchaudio_torchcodec_fallback()

    cache = _PipelineCache(runtime_path=runtime_path)

    while True:
        line = sys.stdin.readline()
        if not line:
            return
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
            request_path = msg.get("request")
            if not request_path:
                raise ValueError('Expected {"request": "/path/to/request.json"}')
            rp = Path(str(request_path)).expanduser().resolve()
            payload = json.loads(rp.read_text(encoding="utf-8"))
            out = _run_one(payload, cache)
            sys.stdout.write(json.dumps(out) + "\n")
            sys.stdout.flush()
        except Exception as err:
            sys.stdout.write(
                json.dumps(
                    {
                        "success": False,
                        "error": str(err),
                        "details": {
                            "maxrss_mb": _maxrss_mb(),
                            "metal_probe": _probe_metal_default_device(),
                            "torch_version": getattr(torch, "__version__", None),
                        },
                    }
                )
                + "\n"
            )
            sys.stdout.flush()


if __name__ == "__main__":
    main()
