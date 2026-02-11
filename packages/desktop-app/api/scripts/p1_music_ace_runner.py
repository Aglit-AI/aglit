#!/usr/bin/env python3
import argparse
import json
import os
import platform
import ctypes
import sys
import math
import time
from pathlib import Path

# If the runner appears "hung" (e.g. long checkpoint load), sending SIGUSR1 to the
# python process will dump stack traces to stderr for debugging.
try:
    import faulthandler  # pylint: disable=import-outside-toplevel
    import signal  # pylint: disable=import-outside-toplevel

    faulthandler.enable()
    if hasattr(signal, "SIGUSR1"):
        faulthandler.register(signal.SIGUSR1, all_threads=True)
except Exception:
    pass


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


def _clip_audio_for_repaint(
    *,
    src_audio_path: str,
    clip_start_sec: float,
    clip_duration_sec: float,
    out_path: str,
) -> str:
    """
    Trim a (possibly multi-minute) source track down to a small window so repaint
    doesn't diffuse across the entire song length.

    ACE-Step repaint derives `frame_length` from `src_latents.shape[-1]`, so passing a
    long song even with a 1-second repaint mask can be extremely slow on MPS.
    """
    import torchaudio  # pylint: disable=import-error,import-outside-toplevel
    import torch  # pylint: disable=import-error,import-outside-toplevel

    wav, sr = torchaudio.load(src_audio_path)
    start = max(0, int(float(clip_start_sec) * float(sr)))
    end = start + max(0, int(float(clip_duration_sec) * float(sr)))
    wav = wav[:, start:end]

    # Pad with zeros so the clip duration stays stable.
    target_frames = max(1, int(float(clip_duration_sec) * float(sr)))
    if wav.shape[1] < target_frames:
        wav = torch.nn.functional.pad(wav, (0, target_frames - wav.shape[1]), "constant", 0.0)

    out_path = str(Path(out_path).expanduser().resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    torchaudio.save(out_path, wav, int(sr))
    return out_path


def _match_channel_count(wav, target_channels):
    """Best-effort channel alignment for splicing."""
    try:
        import torch  # pylint: disable=import-error,import-outside-toplevel

        if wav is None:
            return wav
        if int(getattr(wav, "ndim", 0) or 0) != 2:
            return wav
        ch = int(wav.shape[0])
        if ch == int(target_channels):
            return wav
        if ch == 1 and int(target_channels) > 1:
            return wav.repeat(int(target_channels), 1)
        if ch > int(target_channels):
            return wav[: int(target_channels), :]
        # ch < target_channels: repeat last channel.
        pad = wav[-1:, :].repeat(int(target_channels) - ch, 1)
        return torch.cat([wav, pad], dim=0)
    except Exception:
        return wav


def _splice_repaint_segment(
    *,
    source_audio_path: str,
    repaint_clip_output_path: str,
    target_duration_sec: float,
    clip_start_sec: float,
    repaint_start_sec_in_clip: float,
    repaint_end_sec_in_clip: float,
    out_path: str,
    crossfade_sec: float = 0.02,
) -> dict:
    """
    Splice only the repainted region back into the original full-length source track.

    ACE-Step repaint returns a full clip. When we clip the source to accelerate repaint,
    we must splice the edited segment back into the original audio so the final output
    preserves the full track duration.
    """
    import torchaudio  # pylint: disable=import-error,import-outside-toplevel
    import torch  # pylint: disable=import-error,import-outside-toplevel

    src, sr = torchaudio.load(str(source_audio_path))
    edited, sr2 = torchaudio.load(str(repaint_clip_output_path))
    sr = int(sr)
    sr2 = int(sr2)
    if sr2 != sr:
        try:
            edited = torchaudio.functional.resample(edited, sr2, sr)
        except Exception:
            # Fall back to whatever SR came back; indices may be off, but avoid crashing.
            sr = sr2

    edited = _match_channel_count(edited, int(src.shape[0]))

    # The p1_music API uses duration_seconds as the requested output length. Preserve that
    # behavior by cropping the source to the requested duration before splicing.
    target_frames = max(1, int(float(target_duration_sec) * float(sr)))
    if int(src.shape[1]) > target_frames:
        src = src[:, :target_frames].contiguous()

    # Compute slice bounds in frames.
    clip_start_sec_f = float(clip_start_sec)
    clip_i0 = max(0, int(float(repaint_start_sec_in_clip) * float(sr)))
    clip_i1 = max(clip_i0 + 1, int(float(repaint_end_sec_in_clip) * float(sr)))

    src_i0 = max(0, int((clip_start_sec_f + float(repaint_start_sec_in_clip)) * float(sr)))
    src_i1 = src_i0 + (clip_i1 - clip_i0)

    # Clamp to available audio.
    clip_i1 = min(clip_i1, int(edited.shape[1]))
    src_i1 = min(src_i1, int(src.shape[1]))
    frames = min(clip_i1 - clip_i0, src_i1 - src_i0)
    if frames <= 0:
        raise RuntimeError("repaint splice resulted in empty segment")
    clip_i1 = clip_i0 + frames
    src_i1 = src_i0 + frames

    seg = edited[:, clip_i0:clip_i1].clone()
    orig_seg = src[:, src_i0:src_i1]

    # Short crossfade to avoid clicks at splice boundaries.
    fade = int(float(crossfade_sec) * float(sr))
    fade = max(0, fade)
    fade = min(fade, int(frames // 2))
    if fade > 0:
        ramp = torch.linspace(0.0, 1.0, steps=fade, dtype=seg.dtype, device=seg.device)
        seg[:, :fade] = seg[:, :fade] * ramp + orig_seg[:, :fade] * (1.0 - ramp)
        seg[:, -fade:] = seg[:, -fade:] * (1.0 - ramp) + orig_seg[:, -fade:] * ramp

    src[:, src_i0:src_i1] = seg

    out_path = str(Path(out_path).expanduser().resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    torchaudio.save(out_path, src, int(sr))
    return {
        "out_path": out_path,
        "sample_rate": sr,
        "src_frames": int(src.shape[1]),
        "splice_src_frames": frames,
        "splice_src_range": [src_i0, src_i1],
        "splice_clip_range": [clip_i0, clip_i1],
        "crossfade_frames": fade,
    }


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


def _audio_info(filepath: str) -> dict | None:
    """Best-effort, low-overhead audio metadata for debugging."""
    try:
        import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel

        info = sf.info(str(filepath))
        sr = int(getattr(info, "samplerate", 0) or 0)
        frames = int(getattr(info, "frames", 0) or 0)
        seconds = float(frames) / float(sr) if sr > 0 and frames > 0 else None
        return {
            "path": str(filepath),
            "samplerate": sr or None,
            "frames": frames or None,
            "seconds": seconds,
        }
    except Exception:
        return None


def _probe_metal_default_device() -> dict:
    """
    Best-effort probe for whether Metal can create a default GPU device.

    This is independent from torch.mps.* APIs (which can crash on some combos) and helps
    distinguish "MPS unavailable" from "no Metal device visible" (headless/sandbox).
    """
    if platform.system() != "Darwin":
        return {"supported": False}
    try:
        lib = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/Metal.framework/Metal")
        lib.MTLCreateSystemDefaultDevice.restype = ctypes.c_void_p
        ptr = lib.MTLCreateSystemDefaultDevice()
        return {"supported": True, "has_default_device": bool(ptr)}
    except Exception as err:
        return {"supported": True, "has_default_device": False, "error": str(err)}


def main():
    parser = argparse.ArgumentParser(description="Run ACE-Step create/edit jobs for p1_music.")
    parser.add_argument("--request", required=True, help="Path to request JSON file.")
    args = parser.parse_args()

    request_path = Path(args.request).expanduser().resolve()
    if not request_path.exists():
        raise FileNotFoundError(f"request file not found: {request_path}")

    payload = json.loads(request_path.read_text(encoding="utf-8"))
    config = payload.get("config") or {}
    device_raw = str(config.get("device", "auto") or "auto").strip().lower()
    strict_device = _bool(config.get("strict_device"), False)
    # IMPORTANT: PyTorch reads MPS env toggles at process startup / import time.
    # If we want to prevent silent MPS->CPU fallback, we must set the env var
    # before importing torch (or any library that imports torch).
    if strict_device:
        os.environ["PYTORCH_ENABLE_MPS_FALLBACK"] = "0"

    # Optional: tune MPS allocator watermarks to reduce the chance of OS-level OOM/Jetsam.
    # These env vars are read by PyTorch's MPS allocator and can help avoid hard-kills on
    # unified-memory systems at the cost of earlier allocation failures.
    if device_raw == "mps" or device_raw in ("auto", ""):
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

    # ACE-Step reads this inside ACEStepPipeline.__init__. Set it early so it takes effect.
    if device_raw == "mps" and _bool(config.get("fp16"), True):
        os.environ["ACE_PIPELINE_DTYPE"] = "float16"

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

    explicit_output_path = _resolve_output_path(payload.get("output_path") or "audio_output.wav")

    overlapped_decode_cfg = config.get("overlapped_decode")
    metal_probe = _probe_metal_default_device()

    # On some macOS + PyTorch builds, `F.scaled_dot_product_attention` on MPS can hit
    # CPU fallback (or very slow paths). Provide an MPS-only matmul implementation to
    # avoid pathological slowdowns. This is intentionally best-effort and local to the
    # runner process.
    # Default to native SDPA. The matmul fallback can be useful on some builds, but it can also
    # be significantly slower for this workload.
    mps_sdpa_mode = str(config.get("mps_sdpa", "sdpa") or "sdpa").strip().lower()
    mps_sdpa_impl = "sdpa"
    if mps_sdpa_mode in ("auto", "matmul"):
        try:
            import torch.nn.functional as F  # pylint: disable=import-error,import-outside-toplevel

            _orig_sdpa = getattr(F, "scaled_dot_product_attention", None)
            if callable(_orig_sdpa):

                # Cache causal masks by (L,S,device) to avoid allocating a huge mask tensor per call.
                _causal_mask_cache = {}

                def _get_causal_mask(l: int, s: int, device):
                    key = (int(l), int(s), str(device))
                    cached = _causal_mask_cache.get(key)
                    if cached is not None:
                        return cached
                    mask = torch.ones((int(l), int(s)), device=device, dtype=torch.bool).tril()
                    # Best-effort small cache; avoid unbounded growth on shape churn.
                    if len(_causal_mask_cache) > 8:
                        _causal_mask_cache.clear()
                    _causal_mask_cache[key] = mask
                    return mask

                def _manual_sdpa(
                    q,
                    k,
                    v,
                    attn_mask=None,
                    dropout_p=0.0,
                    is_causal=False,
                    scale=None,
                    **_kwargs,  # forward-compat with newer torch SDPA params (enable_gqa, etc.)
                ):
                    # q,k,v: (..., L, D), (..., S, D), (..., S, D)
                    if scale is None:
                        scale = 1.0 / math.sqrt(float(q.shape[-1]))

                    scores = torch.matmul(q, k.transpose(-2, -1)) * float(scale)

                    if attn_mask is not None:
                        # PyTorch SDPA semantics:
                        # - bool mask: True means "masked out" (treated as -inf)
                        # - float mask: additive
                        if getattr(attn_mask, "dtype", None) == torch.bool:
                            scores = scores.masked_fill(attn_mask, float("-inf"))
                        else:
                            scores = scores + attn_mask

                    if is_causal:
                        l = int(scores.shape[-2])
                        s = int(scores.shape[-1])
                        causal = _get_causal_mask(l, s, scores.device)
                        scores = scores.masked_fill(~causal, float("-inf"))

                    # Avoid forcing fp32 unless explicitly requested; fp32 conversions can be very costly on MPS.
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
                    return _orig_sdpa(
                        q,
                        k,
                        v,
                        attn_mask=attn_mask,
                        dropout_p=dropout_p,
                        is_causal=is_causal,
                        **kwargs,
                    )

                F.scaled_dot_product_attention = _patched_sdpa  # type: ignore[assignment]
                mps_sdpa_impl = "matmul"
        except Exception:
            mps_sdpa_impl = "sdpa"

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
    if resolved_device != "mps":
        mps_sdpa_impl = "sdpa"
    if strict_device and device_raw in ("auto", "") and resolved_device == "cpu":
        raise RuntimeError(
            "config.strict_device=true but no GPU backend is available (CUDA/MPS). "
            "Refusing to run on CPU."
        )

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

    # FlowEdit perf: ACE-Step's flowedit uses `self.calc_v()` which calls
    # `ace_step_transformer.forward()`. That re-runs the encoder stack (speaker + genre + lyric
    # encoder) *every diffusion step*, which can be catastrophically slow on MPS.
    #
    # Patch `calc_v()` to cache encoder outputs and call `decode()` directly instead.
    flowedit_fastpath_active = False
    if _bool(config.get("flowedit_fastpath"), True):
        try:
            import types  # pylint: disable=import-outside-toplevel
            from acestep.apg_guidance import apg_forward, cfg_forward  # pylint: disable=import-error,import-outside-toplevel

            _encode_cache = {}

            def _tensor_key(t):
                try:
                    return (
                        int(t.data_ptr()),
                        tuple(int(x) for x in t.shape),
                        str(t.device),
                        str(t.dtype),
                    )
                except Exception:
                    return (id(t),)

            def _encode_cached(
                encoder_text_hidden_states,
                text_attention_mask,
                speaker_embds,
                lyric_token_ids,
                lyric_mask,
            ):
                key = (
                    _tensor_key(encoder_text_hidden_states),
                    _tensor_key(text_attention_mask),
                    _tensor_key(speaker_embds),
                    _tensor_key(lyric_token_ids),
                    _tensor_key(lyric_mask),
                )
                cached = _encode_cache.get(key)
                if cached is not None:
                    return cached
                enc_h, enc_m = model.ace_step_transformer.encode(
                    encoder_text_hidden_states,
                    text_attention_mask,
                    speaker_embds,
                    lyric_token_ids,
                    lyric_mask,
                )
                if len(_encode_cache) > 4:
                    _encode_cache.clear()
                _encode_cache[key] = (enc_h, enc_m)
                return enc_h, enc_m

            def _patched_calc_v(
                self,
                zt_src,
                zt_tar,
                t,
                encoder_text_hidden_states,
                text_attention_mask,
                target_encoder_text_hidden_states,
                target_text_attention_mask,
                speaker_embds,
                target_speaker_embeds,
                lyric_token_ids,
                lyric_mask,
                target_lyric_token_ids,
                target_lyric_mask,
                do_classifier_free_guidance=False,
                guidance_scale=1.0,
                target_guidance_scale=1.0,
                cfg_type="apg",
                attention_mask=None,
                momentum_buffer=None,
                momentum_buffer_tar=None,
                return_src_pred=True,
            ):
                noise_pred_src = None
                if return_src_pred:
                    src_latent_model_input = (
                        torch.cat([zt_src, zt_src]) if do_classifier_free_guidance else zt_src
                    )
                    timestep = t.expand(src_latent_model_input.shape[0])
                    output_length = int(src_latent_model_input.shape[-1])
                    enc_h, enc_m = _encode_cached(
                        encoder_text_hidden_states,
                        text_attention_mask,
                        speaker_embds,
                        lyric_token_ids,
                        lyric_mask,
                    )
                    noise_pred_src = self.ace_step_transformer.decode(
                        hidden_states=src_latent_model_input,
                        attention_mask=attention_mask,
                        encoder_hidden_states=enc_h,
                        encoder_hidden_mask=enc_m,
                        output_length=output_length,
                        timestep=timestep,
                    ).sample
                    if do_classifier_free_guidance:
                        noise_pred_with_cond_src, noise_pred_uncond_src = noise_pred_src.chunk(2)
                        if cfg_type == "apg":
                            noise_pred_src = apg_forward(
                                pred_cond=noise_pred_with_cond_src,
                                pred_uncond=noise_pred_uncond_src,
                                guidance_scale=guidance_scale,
                                momentum_buffer=momentum_buffer,
                            )
                        elif cfg_type == "cfg":
                            noise_pred_src = cfg_forward(
                                cond_output=noise_pred_with_cond_src,
                                uncond_output=noise_pred_uncond_src,
                                cfg_strength=guidance_scale,
                            )

                tar_latent_model_input = (
                    torch.cat([zt_tar, zt_tar]) if do_classifier_free_guidance else zt_tar
                )
                timestep = t.expand(tar_latent_model_input.shape[0])
                output_length = int(tar_latent_model_input.shape[-1])
                enc_h_tar, enc_m_tar = _encode_cached(
                    target_encoder_text_hidden_states,
                    target_text_attention_mask,
                    target_speaker_embeds,
                    target_lyric_token_ids,
                    target_lyric_mask,
                )
                noise_pred_tar = self.ace_step_transformer.decode(
                    hidden_states=tar_latent_model_input,
                    attention_mask=attention_mask,
                    encoder_hidden_states=enc_h_tar,
                    encoder_hidden_mask=enc_m_tar,
                    output_length=output_length,
                    timestep=timestep,
                ).sample
                if do_classifier_free_guidance:
                    noise_pred_with_cond_tar, noise_pred_uncond_tar = noise_pred_tar.chunk(2)
                    if cfg_type == "apg":
                        noise_pred_tar = apg_forward(
                            pred_cond=noise_pred_with_cond_tar,
                            pred_uncond=noise_pred_uncond_tar,
                            guidance_scale=target_guidance_scale,
                            momentum_buffer=momentum_buffer_tar,
                        )
                    elif cfg_type == "cfg":
                        noise_pred_tar = cfg_forward(
                            cond_output=noise_pred_with_cond_tar,
                            uncond_output=noise_pred_uncond_tar,
                            cfg_strength=target_guidance_scale,
                        )
                return noise_pred_src, noise_pred_tar

            model.calc_v = types.MethodType(_patched_calc_v, model)  # type: ignore[assignment]
            flowedit_fastpath_active = True
        except Exception:
            flowedit_fastpath_active = False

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
    _wrap_stage("flowedit_diffusion_process")
    _wrap_stage("repaint_diffusion_process")
    _wrap_stage("latents2audio")
    _wrap_stage("save_wav_file")

    infer_step = _integer(config.get("steps"), 40)
    guidance_scale = _number(config.get("guidance_scale"), 12.0)
    # ACE-Step supports "double condition guidance" where prompt and lyrics have their own
    # guidance scales. If both are > 1.0, the pipeline enables a stronger conditioning path
    # that tends to improve lyric adherence. If lyrics are provided but no explicit scales are
    # configured, default both to guidance_scale so lyrics aren't silently ignored.
    #
    # Callers can disable this by explicitly setting either scale to 0/1.
    guidance_scale_text = config.get("guidance_scale_text", None)
    guidance_scale_lyric = config.get("guidance_scale_lyric", None)
    try:
        guidance_scale_text = (
            _number(guidance_scale_text, None) if guidance_scale_text is not None else None
        )
    except Exception:
        guidance_scale_text = None
    try:
        guidance_scale_lyric = (
            _number(guidance_scale_lyric, None) if guidance_scale_lyric is not None else None
        )
    except Exception:
        guidance_scale_lyric = None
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
    guidance_interval = _number(config.get("guidance_interval"), 0.5)
    guidance_interval_decay = _number(config.get("guidance_interval_decay"), 0.0)
    min_guidance_scale = _number(config.get("min_guidance_scale"), 3.0)
    use_erg_tag = _bool(config.get("use_erg_tag"), True)
    use_erg_lyric = _bool(config.get("use_erg_lyric"), True)
    use_erg_diffusion = _bool(config.get("use_erg_diffusion"), True)
    output_format = str(config.get("output_format", "wav")).lower()
    seed = config.get("seed")
    manual_seeds = _as_list(seed) if seed is not None else None
    retake_seed = config.get("retake_seeds")
    retake_seeds = _as_list(retake_seed) if retake_seed is not None else None
    lora_name_or_path = str(config.get("lora_name_or_path", "none") or "none")
    lora_weight = _number(config.get("lora_weight"), 1.0)

    oss_steps_raw = config.get("oss_steps")
    oss_steps = None
    if isinstance(oss_steps_raw, str):
        oss_steps = oss_steps_raw.strip() or None
    elif isinstance(oss_steps_raw, (list, tuple)):
        tmp = []
        for item in oss_steps_raw:
            try:
                tmp.append(str(int(item)))
            except Exception:
                continue
        if tmp:
            oss_steps = ",".join(tmp)

    # Create/audio2audio support:
    # - assets.reference_audio_path maps to ACE-Step ref_audio_input.
    # - If a reference is provided and audio2audio_enable wasn't explicitly set, enable it.
    reference_audio_path = assets.get("reference_audio_path")
    if isinstance(reference_audio_path, str):
        reference_audio_path = reference_audio_path.strip()
    else:
        reference_audio_path = None
    if reference_audio_path:
        reference_audio_path = str(Path(reference_audio_path).expanduser().resolve())
        if not os.path.exists(reference_audio_path):
            raise FileNotFoundError(f"reference audio not found: {reference_audio_path}")

    ref_audio_input = config.get("ref_audio_input")
    if isinstance(ref_audio_input, str):
        ref_audio_input = ref_audio_input.strip()
    else:
        ref_audio_input = None
    if ref_audio_input:
        ref_audio_input = str(Path(ref_audio_input).expanduser().resolve())
        if not os.path.exists(ref_audio_input):
            raise FileNotFoundError(f"ref_audio_input not found: {ref_audio_input}")

    if not ref_audio_input and reference_audio_path:
        ref_audio_input = reference_audio_path

    audio2audio_explicit = "audio2audio_enable" in config
    audio2audio_enable = _bool(config.get("audio2audio_enable"), False)
    if ref_audio_input and not audio2audio_explicit:
        audio2audio_enable = True
    if audio2audio_enable and not ref_audio_input and action != "edit":
        raise ValueError(
            "audio2audio_enable=true requires assets.reference_audio_path or config.ref_audio_input"
        )
    ref_audio_strength = _number(config.get("ref_audio_strength"), 0.5)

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
        "guidance_interval": guidance_interval,
        "guidance_interval_decay": guidance_interval_decay,
        "min_guidance_scale": min_guidance_scale,
        "use_erg_tag": use_erg_tag,
        "use_erg_lyric": use_erg_lyric,
        "use_erg_diffusion": use_erg_diffusion,
        "oss_steps": oss_steps,
        "guidance_scale_text": guidance_scale_text,
        "guidance_scale_lyric": guidance_scale_lyric,
        "manual_seeds": manual_seeds,
        "retake_seeds": retake_seeds,
        "lora_name_or_path": lora_name_or_path,
        "lora_weight": lora_weight,
        "save_path": explicit_output_path,
        "batch_size": 1,
        "debug": False,
    }
    if "retake_variance" in config:
        call_kwargs["retake_variance"] = _number(config.get("retake_variance"), 0.5)
    if action != "edit":
        call_kwargs["audio2audio_enable"] = bool(audio2audio_enable)
        call_kwargs["ref_audio_strength"] = float(ref_audio_strength)
        call_kwargs["ref_audio_input"] = ref_audio_input

    task = "text2music"
    repaint_clip_meta = None
    repaint_splice_meta = None
    pipeline_save_path = explicit_output_path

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
            # "edit" with a mask means: clip a small window around the mask, run an edit on the
            # clip, then splice only the masked region back into the original source.
            #
            # ACE-Step's native "repaint" mode does not use edit_target_{prompt,lyrics}. It can be
            # good for texture/inpainting, but it is often worse at lyric replacement. We default
            # to masked edit here for correctness; callers can force repaint via config.mask_mode.
            mask_mode = str(config.get("mask_mode", "edit") or "edit").strip().lower()
            if mask_mode not in ("edit", "repaint"):
                mask_mode = "edit"
            task = "repaint" if mask_mode == "repaint" else "edit"
            # Clip the source audio around repaint_start to avoid repaint running on the full
            # original track length (ACE-Step uses src_latents.shape[-1] as frame_length).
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

            # Use a small context window around the repaint mask.
            # NOTE: The previous code incorrectly used clip_duration=duration_seconds, which
            # effectively disables clipping for multi-minute sources and makes repaint unusably slow.
            context = _number(config.get("repaint_clip_context_sec"), None)
            if context is None:
                context = _number(config.get("repaint_clip_margin_sec"), 1.0)
            context = max(0.0, float(context))

            clip_start = max(0.0, float(repaint_start_f) - context)
            clip_end = float(repaint_end_f) + context
            # Never clip beyond the requested output duration. This keeps repaint work bounded
            # even when the source track is multi-minute.
            clip_end = min(clip_end, float(duration_seconds))
            if src_seconds is not None and src_seconds > 0.0:
                clip_end = min(clip_end, src_seconds)
            clip_duration = max(0.1, float(clip_end) - float(clip_start))

            new_repaint_start = max(0.0, float(repaint_start_f) - float(clip_start))
            new_repaint_end = max(new_repaint_start + 0.01, float(repaint_end_f) - float(clip_start))
            if new_repaint_end > clip_duration:
                new_repaint_end = clip_duration

            clipped_src_path = source_audio_path
            try:
                clip_out = str(Path(explicit_output_path).with_suffix(""))
                clip_out = clip_out + "_src_clip.wav"
                clipped_src_path = _clip_audio_for_repaint(
                    src_audio_path=source_audio_path,
                    clip_start_sec=clip_start,
                    clip_duration_sec=clip_duration,
                    out_path=clip_out,
                )
                clipped_info = _audio_info(clipped_src_path)
                print(
                    "[p1_music] repaint_clip "
                    + f"clip_start_sec={clip_start:.3f} clip_dur_sec={clip_duration:.3f} "
                    + f"mask={new_repaint_start:.3f}-{new_repaint_end:.3f} out={clipped_src_path}",
                    flush=True,
                )
            except Exception as err:
                print(f"[p1_music] repaint_clip_failed: {err}", flush=True)
                clipped_info = None

            # Save the clip output to a separate file, then splice only the masked segment back
            # into the original full-length source and write the final output to explicit_output_path.
            pipeline_save_path = str(Path(explicit_output_path).with_suffix(""))
            pipeline_save_path = pipeline_save_path + ("_repaint_clip.wav" if task == "repaint" else "_edit_clip.wav")
            call_kwargs["save_path"] = pipeline_save_path
            # IMPORTANT: For repaint, audio_duration should match the clipped source window,
            # otherwise ACE-Step will still diffuse across the (longer) requested duration.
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
                        # ACE-Step repaint defaults to retake_variance=0.5, which starts repainting
                        # halfway through the diffusion steps (n_min = steps * (1 - retake_variance)).
                        # For lyric replacement, that often preserves the original vocals. Default
                        # to a stronger rewrite unless explicitly overridden.
                        "retake_variance": _number(config.get("retake_variance"), 0.9),
                    }
                )
            else:
                # Masked FlowEdit: use the clipped source audio + target prompt/lyrics.
                # Default source prompt/lyrics to empty so the model relies on src_audio_path
                # rather than (incorrect) text conditioning.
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
                        # Default back to legacy behavior (focus FlowEdit on later steps).
                        "edit_n_min": _number(config.get("edit_n_min"), 0.7),
                        "edit_n_max": _number(config.get("edit_n_max"), 1.0),
                        "edit_n_avg": _integer(config.get("edit_n_avg"), 1),
                    }
                )
        else:
            task = "edit"
            # Full-track edit: default source prompt/lyrics to empty strings so the edit
            # relies on src_audio_path; target prompt/lyrics come from the request payload.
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

    # Capture actual devices after checkpoint load (ACE-Step loads on first __call__).
    pipeline_device = str(getattr(model, "device", resolved_device))
    pipeline_dtype = str(getattr(model, "dtype", dtype))
    ace_dev, ace_dtype = _module_device_dtype(getattr(model, "ace_step_transformer", None))
    txt_dev, txt_dtype = _module_device_dtype(getattr(model, "text_encoder_model", None))
    dcae_dev, dcae_dtype = _module_device_dtype(getattr(model, "music_dcae", None))

    output_path = _resolve_result_path(result, pipeline_save_path)
    output_path = str(Path(output_path).expanduser().resolve())
    if not os.path.exists(output_path):
        raise RuntimeError(f"expected output not found: {output_path}")

    # If we clipped the source around a mask window (repaint OR masked edit),
    # splice the generated segment back into the original source so the final output is full-length.
    if repaint_clip_meta is not None:
        try:
            splice_fade = _number(config.get("repaint_splice_crossfade_sec"), 0.02)
            repaint_splice_meta = _splice_repaint_segment(
                source_audio_path=source_audio_path,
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
            print(f"[p1_music] repaint_splice_failed: {err}", flush=True)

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
                    "metal_probe": metal_probe,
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
                    "mps_sdpa_impl": mps_sdpa_impl,
                    "flowedit_fastpath": bool(flowedit_fastpath_active),
                    "guidance_scale_text": guidance_scale_text,
                    "guidance_scale_lyric": guidance_scale_lyric,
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
                    "audio": {
                        "task": task,
                        "requested_duration_seconds": duration_seconds,
                        "source_audio_info": src_audio_info if "src_audio_info" in locals() else None,
                        "clipped_source_audio_info": clipped_info
                        if "clipped_info" in locals()
                        else None,
                        "repaint_clip": repaint_clip_meta,
                        "repaint_splice": repaint_splice_meta,
                    },
                },
            }
        )
    )


if __name__ == "__main__":
    main()
