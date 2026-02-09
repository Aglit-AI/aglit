#!/usr/bin/env python3
import argparse
import json
import os
import platform
import sys
import time
from pathlib import Path


def _bool(value, default=False):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    text = str(value).strip().lower()
    if text in ("1", "true", "yes", "on"):
        return True
    if text in ("0", "false", "no", "off"):
        return False
    return default


def _number(value, default):
    if value is None:
        return default
    try:
        return float(value)
    except Exception:
        return default


def _integer(value, default):
    if value is None:
        return default
    try:
        return int(value)
    except Exception:
        return default


def _as_list(value):
    if value is None:
        return None
    if isinstance(value, list):
        return value
    return [value]


def _resolve_output_path(raw_path):
    output_path = Path(raw_path).expanduser().resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    return str(output_path)


def _resolve_result_path(result, explicit_output_path):
    if isinstance(result, list) and len(result) > 0:
        first = result[0]
        if isinstance(first, str):
            return first
    if isinstance(result, str):
        return result
    return explicit_output_path


def _maxrss_mb() -> int | None:
    # Best-effort memory watermark. On macOS, ru_maxrss is in bytes.
    try:
        import resource  # pylint: disable=import-outside-toplevel

        rss = int(getattr(resource.getrusage(resource.RUSAGE_SELF), "ru_maxrss", 0) or 0)
        if rss <= 0:
            return None
        # macOS: bytes. Linux: KiB. We'll detect large values as bytes.
        if rss > 1024 * 1024 * 64:
            return int(rss / (1024 * 1024))
        return int(rss / 1024)
    except Exception:
        return None


def main():
    parser = argparse.ArgumentParser(description="Run ACE-Step create/edit jobs for p1_music.")
    parser.add_argument("--request", required=True, help="Path to request JSON file.")
    args = parser.parse_args()

    request_path = Path(args.request).expanduser().resolve()
    if not request_path.exists():
        raise FileNotFoundError(f"request file not found: {request_path}")

    payload = json.loads(request_path.read_text(encoding="utf-8"))
    runtime_path = payload.get("runtime_path")
    checkpoint_path = payload.get("checkpoint_path")
    if not runtime_path:
        raise ValueError("runtime_path is required")
    if not checkpoint_path:
        raise ValueError("checkpoint_path is required")

    runtime_path = str(Path(runtime_path).expanduser().resolve())
    checkpoint_path = str(Path(checkpoint_path).expanduser().resolve())
    if not os.path.exists(runtime_path):
        raise FileNotFoundError(f"runtime_path not found: {runtime_path}")
    if not os.path.exists(checkpoint_path):
        raise FileNotFoundError(f"checkpoint_path not found: {checkpoint_path}")

    sys.path.insert(0, runtime_path)
    # NOTE: This runner is PyTorch-based (ACE-Step). MLX is not used for generation here.
    # We do, however, support forcing device selection and disabling MPS CPU fallback
    # to prevent silent "GPU -> CPU" slowdowns.
    import torch  # pylint: disable=import-error
    # ACE-Step currently saves audio via torchaudio.save(), which on some torchaudio
    # builds requires the optional "torchcodec" dependency. To keep p1_music usable
    # out-of-the-box, fall back to a soundfile-based save implementation when needed.
    try:
        import torchaudio  # pylint: disable=import-error
        import soundfile as sf  # pylint: disable=import-error
        import numpy as np  # pylint: disable=import-error

        def _soundfile_load(filepath):
            data, sr = sf.read(str(filepath), always_2d=True)
            # soundfile returns (frames, channels); torchaudio returns (channels, frames)
            if data.dtype != np.float32:
                data = data.astype(np.float32, copy=False)
            import torch as _torch  # pylint: disable=import-error,import-outside-toplevel

            tensor = _torch.from_numpy(data).T.contiguous()
            return tensor, int(sr)

        def _soundfile_save(filepath, src, sample_rate, **kwargs):  # noqa: ARG001
            data = src
            if isinstance(data, torch.Tensor):
                data = data.detach().cpu().float().numpy()
            else:
                data = np.asarray(data, dtype=np.float32)
            # Normalize very quiet outputs so the resulting WAV is audible.
            # Some runs can produce near-silent waveforms (peak << 0.1).
            try:
                peak = float(np.max(np.abs(data))) if data.size else 0.0
                if peak > 0.0 and peak < 0.1:
                    gain = 0.9 / peak
                    data = np.clip(data * gain, -1.0, 1.0)
            except Exception:
                pass
            # torchaudio uses (channels, samples); soundfile uses (samples, channels).
            if data.ndim == 2 and data.shape[0] <= 8:
                data = data.T
            sf.write(str(filepath), data, int(sample_rate))

        # Wrap torchaudio.save to avoid torchcodec import errors.
        _orig_save = torchaudio.save

        def _patched_save(filepath, src, sample_rate, *args, **kwargs):
            try:
                return _orig_save(filepath, src, sample_rate, *args, **kwargs)
            except ImportError as err:
                if "torchcodec" in str(err).lower():
                    return _soundfile_save(filepath, src, sample_rate, **kwargs)
                raise

        torchaudio.save = _patched_save

        _orig_load = torchaudio.load

        def _patched_load(filepath, *args, **kwargs):
            try:
                return _orig_load(filepath, *args, **kwargs)
            except ImportError as err:
                if "torchcodec" in str(err).lower():
                    return _soundfile_load(filepath)
                raise

        torchaudio.load = _patched_load
    except Exception:
        pass

    from acestep.pipeline_ace_step import ACEStepPipeline  # pylint: disable=import-error

    action = str(payload.get("action", "create")).strip().lower()
    prompt = str(payload.get("prompt", "") or "").strip()
    lyrics = str(payload.get("lyrics", "") or "")
    duration_seconds = _number(payload.get("duration_seconds"), 30.0)
    assets = payload.get("assets") or {}
    config = payload.get("config") or {}

    explicit_output_path = _resolve_output_path(payload.get("output_path") or "audio_output.wav")

    device_raw = str(config.get("device", "auto") or "auto").strip().lower()
    strict_device = _bool(config.get("strict_device"), False)
    overlapped_decode_cfg = config.get("overlapped_decode")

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
                raise RuntimeError("config.device=mps requested but MPS is not available")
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
    if resolved_device == "mps" and strict_device:
        # Prevent silent MPS->CPU fallback which can make inference *extremely* slow.
        os.environ["PYTORCH_ENABLE_MPS_FALLBACK"] = "0"

    # Optional: tune MPS allocator watermarks to reduce the chance of OS-level OOM/Jetsam.
    # These env vars are read by PyTorch's MPS allocator and can help avoid hard-kills on
    # unified-memory systems at the cost of earlier allocation failures.
    if resolved_device == "mps":
        mps_high = config.get("mps_high_watermark_ratio")
        mps_low = config.get("mps_low_watermark_ratio")
        if mps_high is not None:
            try:
                os.environ["PYTORCH_MPS_HIGH_WATERMARK_RATIO"] = str(float(mps_high))
            except Exception:
                pass
        if mps_low is not None:
            try:
                os.environ["PYTORCH_MPS_LOW_WATERMARK_RATIO"] = str(float(mps_low))
            except Exception:
                pass
    if resolved_device == "mps" and _bool(config.get("fp16"), True):
        # ACE-Step forces float32 on MPS by default; allow overriding via env.
        # This is read inside ACEStepPipeline.__init__.
        os.environ.setdefault("ACE_PIPELINE_DTYPE", "float16")

    # MPS is typically fastest/stablest with float16; bf16 often triggers slow paths/fallbacks.
    dtype = "bfloat16" if _bool(config.get("bf16"), True) else "float32"
    if resolved_device == "mps":
        dtype = "float16" if _bool(config.get("fp16"), True) else "float32"

    # Heuristic defaults: overlapped decode reduces peak memory on CPU for longer durations.
    # Keep user override if provided.
    if overlapped_decode_cfg is None and resolved_device == "cpu":
        overlapped_decode_cfg = True

    model = ACEStepPipeline(
        checkpoint_dir=checkpoint_path,
        dtype=dtype,
        torch_compile=_bool(config.get("torch_compile"), False),
        cpu_offload=_bool(config.get("cpu_offload"), False),
        overlapped_decode=_bool(overlapped_decode_cfg, False),
    )

    def _module_device_dtype(mod):
        try:
            if mod is None:
                return None, None
            p = next(mod.parameters())
            return str(p.device), str(p.dtype)
        except Exception:
            pass
        try:
            if mod is None:
                return None, None
            b = next(mod.buffers())
            return str(b.device), str(b.dtype)
        except Exception:
            return None, None

    pipeline_device = None
    pipeline_dtype = None
    ace_dev = ace_dtype = None
    txt_dev = txt_dtype = None
    dcae_dev = dcae_dtype = None
    stage_ms = {}
    stage_rss_mb = {}

    def _wrap_stage(method_name: str):
        try:
            orig = getattr(model, method_name, None)
            if orig is None:
                return

            def wrapped(*a, **kw):
                rss_before = _maxrss_mb()
                t0 = time.time()
                print(f"[p1_music] stage_start {method_name}", flush=True)
                out = orig(*a, **kw)
                stage_ms[method_name] = int((time.time() - t0) * 1000)
                rss_after = _maxrss_mb()
                stage_rss_mb[method_name] = {
                    "before": rss_before,
                    "after": rss_after,
                }
                print(
                    f"[p1_music] stage_end {method_name} ms={stage_ms[method_name]} rss_mb={rss_after}",
                    flush=True,
                )
                return out

            setattr(model, method_name, wrapped)
        except Exception:
            # Best-effort; don't break generation if wrapping fails.
            return

    def _wrap_checkpoint_stage(method_name: str, label: str):
        # Wrap checkpoint load methods so we can see time spent before diffusion starts.
        try:
            orig = getattr(model, method_name, None)
            if orig is None:
                return

            def wrapped(*a, **kw):
                rss_before = _maxrss_mb()
                t0 = time.time()
                print(f"[p1_music] stage_start {label}", flush=True)
                out = orig(*a, **kw)
                stage_ms[label] = int((time.time() - t0) * 1000)
                rss_after = _maxrss_mb()
                stage_rss_mb[label] = {
                    "before": rss_before,
                    "after": rss_after,
                }
                print(
                    f"[p1_music] stage_end {label} ms={stage_ms[label]} rss_mb={rss_after}",
                    flush=True,
                )
                return out

            setattr(model, method_name, wrapped)
        except Exception:
            return

    # These cover the majority of runtime inside __call__.
    _wrap_checkpoint_stage("load_checkpoint", "load_checkpoint")
    _wrap_checkpoint_stage("load_quantized_checkpoint", "load_quantized_checkpoint")
    _wrap_stage("text2music_diffusion_process")
    _wrap_stage("edit_diffusion_process")
    _wrap_stage("repaint_diffusion_process")
    _wrap_stage("latents2audio")
    _wrap_stage("save_wav_file")

    infer_step = _integer(config.get("steps"), 40)
    guidance_scale = _number(config.get("guidance_scale"), 12.0)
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
        "manual_seeds": manual_seeds,
        "save_path": explicit_output_path,
        "batch_size": 1,
        "debug": False,
    }

    task = "text2music"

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
            task = "repaint"
            call_kwargs.update(
                {
                    "task": task,
                    "src_audio_path": source_audio_path,
                    "repaint_start": _number(repaint_start, 0.0),
                    "repaint_end": _number(repaint_end, duration_seconds),
                }
            )
        else:
            task = "edit"
            source_prompt = str(config.get("source_prompt", prompt))
            source_lyrics = str(config.get("source_lyrics", lyrics))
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

    # Capture actual devices after checkpoint load (ACE-Step loads on first __call__).
    pipeline_device = str(getattr(model, "device", resolved_device))
    pipeline_dtype = str(getattr(model, "dtype", dtype))
    ace_dev, ace_dtype = _module_device_dtype(getattr(model, "ace_step_transformer", None))
    txt_dev, txt_dtype = _module_device_dtype(getattr(model, "text_encoder_model", None))
    dcae_dev, dcae_dtype = _module_device_dtype(getattr(model, "music_dcae", None))

    output_path = _resolve_result_path(result, explicit_output_path)
    output_path = str(Path(output_path).expanduser().resolve())
    if not os.path.exists(output_path):
        raise RuntimeError(f"expected output not found: {output_path}")

    # Avoid calling MPS APIs that can segfault on some OS/toolchain combos.
    mps_os_probe = None
    try:
        if hasattr(torch, "_C") and hasattr(torch._C, "_mps_is_on_macos_or_newer"):
            mps_os_probe = {
                "ge_13_0": bool(torch._C._mps_is_on_macos_or_newer(13, 0)),
                "ge_14_0": bool(torch._C._mps_is_on_macos_or_newer(14, 0)),
                "ge_15_0": bool(torch._C._mps_is_on_macos_or_newer(15, 0)),
            }
    except Exception:
        mps_os_probe = None

    maxrss_mb = _maxrss_mb()

    print(
        json.dumps(
            {
                "output_path": output_path,
                "details": {
                    "task": task,
                    "model": "ace_step_legacy_edit",
                    "runtime_path": runtime_path,
                    "requested_device": device_raw,
                    "strict_device": bool(strict_device),
                    "device": resolved_device,
                    "dtype": dtype,
                    "ace_pipeline_dtype_env": os.environ.get("ACE_PIPELINE_DTYPE"),
                    "pipeline_device": pipeline_device,
                    "pipeline_dtype": pipeline_dtype,
                    "module_devices": {
                        "ace_step_transformer": {"device": ace_dev, "dtype": ace_dtype},
                        "text_encoder_model": {"device": txt_dev, "dtype": txt_dtype},
                        "music_dcae": {"device": dcae_dev, "dtype": dcae_dtype},
                    },
                    "elapsed_ms": elapsed_ms,
                    "maxrss_mb": maxrss_mb,
                    "torch_version": getattr(torch, "__version__", None),
                    "platform": {
                        "system": platform.system(),
                        "release": platform.release(),
                        "machine": platform.machine(),
                        "mac_ver": platform.mac_ver()[0],
                    },
                    "mps_os_probe": mps_os_probe,
                    "mps_env": {
                        "PYTORCH_ENABLE_MPS_FALLBACK": os.environ.get(
                            "PYTORCH_ENABLE_MPS_FALLBACK"
                        ),
                        "PYTORCH_MPS_HIGH_WATERMARK_RATIO": os.environ.get(
                            "PYTORCH_MPS_HIGH_WATERMARK_RATIO"
                        ),
                        "PYTORCH_MPS_LOW_WATERMARK_RATIO": os.environ.get(
                            "PYTORCH_MPS_LOW_WATERMARK_RATIO"
                        ),
                    },
                    # NOTE: Do NOT call torch.mps.* here. On some macOS/toolchain
                    # combos, torch's MPS bindings can segfault even if MPS is
                    # effectively unavailable (we saw crashes inside
                    # at::mps::MPSDevice::getName()).
                    "mps_is_built": bool(
                        hasattr(torch.backends, "mps") and torch.backends.mps.is_built()
                    ),
                    "mps_available": bool(
                        hasattr(torch.backends, "mps") and torch.backends.mps.is_available()
                    ),
                    "stage_ms": stage_ms,
                    "stage_rss_mb": stage_rss_mb,
                },
            }
        )
    )


if __name__ == "__main__":
    main()
