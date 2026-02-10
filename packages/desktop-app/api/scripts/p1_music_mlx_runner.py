#!/usr/bin/env python3
"""
MLX-backed runner for ACE-Step (p1_music) that actually generates audio.

Goal:
- Avoid PyTorch MPS slow-paths by running the diffusion denoiser in MLX (Metal GPU).
- Keep audio encoding/decoding (MusicDCAE + vocoder) and text/lyric encoding in PyTorch.

Scope (intentionally minimal for now):
- action=create  -> text2music
- action=edit with mask_mode=repaint -> repaint (masked retake) using src_audio_path

This does NOT implement FlowEdit (task=edit without repaint), because FlowEdit relies on
calc_v() and additional logic that isn't ported to MLX yet.

Protocol:
- CLI: --request /abs/path/to/request.json (same as p1_music_ace_runner.py)
- Writes a single JSON object to stdout (compatible with music-tool.ts parseRunnerJson()).
"""

from __future__ import annotations

import argparse
import json
import math
import os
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


def _resolve_output_path(raw_path: str) -> str:
    output_path = Path(raw_path).expanduser().resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    return str(output_path)


def _resolve_result_path(result, explicit_output_path: str) -> str:
    if isinstance(result, list) and len(result) > 0:
        first = result[0]
        if isinstance(first, str):
            return first
    if isinstance(result, str):
        return result
    return explicit_output_path


def _as_list(value):
    if value is None:
        return None
    if isinstance(value, list):
        return value
    return [value]


def _which_ffmpeg() -> str:
    import shutil  # pylint: disable=import-outside-toplevel

    p = shutil.which("ffmpeg")
    if not p:
        raise FileNotFoundError(
            "ffmpeg not found in PATH. Install ffmpeg (or ensure the bundled ffmpeg is on PATH) "
            "to use the MLX repaint backend."
        )
    return p


def _decode_to_wav_44100_stereo(src_path: str, *, out_path: str) -> str:
    """
    Decode any audio input (mp3/wav/etc) to 44.1kHz stereo WAV using ffmpeg.
    """
    import subprocess  # pylint: disable=import-outside-toplevel

    ffmpeg = _which_ffmpeg()
    out_path = str(Path(out_path).expanduser().resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(src_path),
        "-ac",
        "2",
        "-ar",
        "44100",
        out_path,
    ]
    subprocess.check_call(cmd)
    return out_path


def _clip_audio_for_repaint(
    *,
    src_audio_path: str,
    clip_start_sec: float,
    clip_duration_sec: float,
    out_path: str,
) -> str:
    """
    ffmpeg-based clipper:
    - Works for MP3 inputs without torchaudio/torchcodec.
    - Ensures the output is exactly clip_duration_sec by padding then trimming.
    """
    import subprocess  # pylint: disable=import-outside-toplevel

    ffmpeg = _which_ffmpeg()
    out_path = str(Path(out_path).expanduser().resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)

    start = max(0.0, float(clip_start_sec))
    dur = max(0.05, float(clip_duration_sec))

    # apad ensures we always get enough samples; atrim enforces exact duration.
    af = f"apad=pad_dur={dur+0.5},atrim=0:{dur}"
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{start:.6f}",
        "-i",
        str(src_audio_path),
        "-t",
        f"{dur:.6f}",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-af",
        af,
        out_path,
    ]
    subprocess.check_call(cmd)
    return out_path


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
    Numpy-based splicer:
    - Decodes source (mp3/wav) via ffmpeg to wav.
    - Reads wavs with soundfile and splices the repainted region.
    """
    import numpy as np  # pylint: disable=import-outside-toplevel
    import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel

    tmp_dir = Path(out_path).expanduser().resolve().parent
    tmp_dir.mkdir(parents=True, exist_ok=True)

    src_wav = str(tmp_dir / (Path(out_path).stem + "__src_decode.wav"))
    clip_wav = str(tmp_dir / (Path(out_path).stem + "__clip_decode.wav"))
    _decode_to_wav_44100_stereo(source_audio_path, out_path=src_wav)
    _decode_to_wav_44100_stereo(repaint_clip_output_path, out_path=clip_wav)

    src, sr = sf.read(src_wav, always_2d=True, dtype="float32")  # [T, C]
    edited, sr2 = sf.read(clip_wav, always_2d=True, dtype="float32")
    if int(sr2) != int(sr):
        raise RuntimeError(f"sample rate mismatch after decode: src={sr}, clip={sr2}")

    # Crop source to requested duration to match pipeline behavior.
    target_frames = max(1, int(float(target_duration_sec) * float(sr)))
    if src.shape[0] > target_frames:
        src = src[:target_frames, :]

    clip_i0 = max(0, int(float(repaint_start_sec_in_clip) * float(sr)))
    clip_i1 = max(clip_i0 + 1, int(float(repaint_end_sec_in_clip) * float(sr)))
    src_i0 = max(0, int((float(clip_start_sec) + float(repaint_start_sec_in_clip)) * float(sr)))
    src_i1 = src_i0 + (clip_i1 - clip_i0)

    clip_i1 = min(clip_i1, edited.shape[0])
    src_i1 = min(src_i1, src.shape[0])
    frames = min(clip_i1 - clip_i0, src_i1 - src_i0)
    if frames <= 0:
        raise RuntimeError("repaint splice resulted in empty segment")

    clip_i1 = clip_i0 + frames
    src_i1 = src_i0 + frames

    seg = edited[clip_i0:clip_i1, :].copy()
    orig_seg = src[src_i0:src_i1, :]

    fade = int(float(crossfade_sec) * float(sr))
    fade = max(0, min(fade, frames // 2))
    if fade > 0:
        ramp = np.linspace(0.0, 1.0, num=fade, dtype=np.float32)[:, None]
        seg[:fade, :] = seg[:fade, :] * ramp + orig_seg[:fade, :] * (1.0 - ramp)
        seg[-fade:, :] = seg[-fade:, :] * (1.0 - ramp) + orig_seg[-fade:, :] * ramp

    src[src_i0:src_i1, :] = seg

    out_path = str(Path(out_path).expanduser().resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    sf.write(out_path, src, int(sr))
    return {
        "out_path": out_path,
        "sample_rate": int(sr),
        "src_frames": int(src.shape[0]),
        "splice_src_frames": int(frames),
        "splice_src_range": [int(src_i0), int(src_i1)],
        "splice_clip_range": [int(clip_i0), int(clip_i1)],
        "crossfade_frames": int(fade),
    }


def _load_audio_soundfile(path: str):
    """
    Load audio with soundfile (no torchaudio/torchcodec dependency).
    Returns (torch_tensor [C,T] float32, sample_rate int).
    """
    import numpy as np  # pylint: disable=import-outside-toplevel
    import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel
    import torch  # pylint: disable=import-error,import-outside-toplevel

    data, sr = sf.read(str(path), always_2d=True, dtype="float32")  # [T, C]
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    if data.shape[1] > 2:
        data = data[:, :2]
    # [C, T]
    wav = torch.from_numpy(data.T.copy())
    return wav, int(sr)


def _tokenize_lyrics_en(lyrics: str) -> list[int]:
    """
    Minimal lyric tokenization matching ACE-Step's pipeline defaults, but restricted to English.
    We keep it simple for the "brian mouse" regression.
    """
    # Import from runtime (acestep) path; caller inserts runtime_path to sys.path.
    from acestep.models.lyrics_utils.lyric_tokenizer import (  # pylint: disable=import-error,import-outside-toplevel
        VoiceBpeTokenizer,
    )

    tok = VoiceBpeTokenizer()
    lines = str(lyrics or "").split("\n")
    lyric_token_idx: list[int] = [261]  # start token (matches pipeline_ace_step.py)
    for line in lines:
        line = str(line).strip()
        if not line:
            lyric_token_idx += [2]
            continue
        token_idx = tok.encode(line, "en")
        lyric_token_idx = lyric_token_idx + list(token_idx) + [2]
    return lyric_token_idx


def _load_encoder_modules_torch(*, safetensors_path: str, device: str, dtype):
    """
    Load only the ACE-Step *encoder* modules (speaker/genre/lyric encoder) in torch, without
    loading the full 3.5B diffusion transformer blocks.
    """
    import torch  # pylint: disable=import-error,import-outside-toplevel
    from safetensors.torch import load_file  # pylint: disable=import-error,import-outside-toplevel
    from torch import nn  # pylint: disable=import-error,import-outside-toplevel

    from acestep.models.lyrics_utils.lyric_encoder import (  # pylint: disable=import-error,import-outside-toplevel
        ConformerEncoder,
    )

    state = load_file(safetensors_path, device="cpu")

    inner_dim = int(state["genre_embedder.weight"].shape[0])
    text_dim = int(state["genre_embedder.weight"].shape[1])
    spk_dim = int(state["speaker_embedder.weight"].shape[1])
    lyric_vocab = int(state["lyric_embs.weight"].shape[0])
    lyric_hidden = int(state["lyric_embs.weight"].shape[1])

    speaker = nn.Linear(spk_dim, inner_dim, bias=True)
    genre = nn.Linear(text_dim, inner_dim, bias=True)
    lyric_embs = nn.Embedding(lyric_vocab, lyric_hidden)
    lyric_enc = ConformerEncoder(input_size=lyric_hidden, static_chunk_size=0)
    lyric_proj = nn.Linear(lyric_hidden, inner_dim, bias=True)

    # Load weights (subset)
    speaker.load_state_dict(
        {"weight": state["speaker_embedder.weight"], "bias": state["speaker_embedder.bias"]},
        strict=True,
    )
    genre.load_state_dict(
        {"weight": state["genre_embedder.weight"], "bias": state["genre_embedder.bias"]},
        strict=True,
    )
    lyric_embs.load_state_dict({"weight": state["lyric_embs.weight"]}, strict=True)

    lyric_enc_sd = {k.replace("lyric_encoder.", "", 1): v for k, v in state.items() if k.startswith("lyric_encoder.")}
    lyric_enc.load_state_dict(lyric_enc_sd, strict=True)

    lyric_proj.load_state_dict(
        {"weight": state["lyric_proj.weight"], "bias": state["lyric_proj.bias"]},
        strict=True,
    )

    # Run encoders on CPU by default; text encoder output is moved to CPU once per request.
    speaker = speaker.to("cpu").eval().to(dtype)
    genre = genre.to("cpu").eval().to(dtype)
    # Keep embeddings in the same dtype as the lyric encoder to avoid matmul dtype mismatch.
    lyric_embs = lyric_embs.to("cpu").eval().to(dtype)
    lyric_enc = lyric_enc.to("cpu").eval().to(dtype)
    lyric_proj = lyric_proj.to("cpu").eval().to(dtype)

    # Avoid autograd overhead.
    for m in (speaker, genre, lyric_embs, lyric_enc, lyric_proj):
        m.requires_grad_(False)

    return {
        "inner_dim": inner_dim,
        "speaker": speaker,
        "genre": genre,
        "lyric_embs": lyric_embs,
        "lyric_enc": lyric_enc,
        "lyric_proj": lyric_proj,
    }


def _encode_conditioning_torch(
    *,
    text_hidden_states,
    text_attention_mask,
    speaker_embeds,
    lyric_token_ids,
    lyric_mask,
    enc_modules,
):
    """
    Equivalent to ACEStepTransformer2DModel.encode(), but using the lightweight torch modules
    loaded from safetensors.
    """
    import torch  # pylint: disable=import-error,import-outside-toplevel

    bs = int(text_hidden_states.shape[0])
    speaker = enc_modules["speaker"]
    genre = enc_modules["genre"]
    lyric_embs = enc_modules["lyric_embs"]
    lyric_enc = enc_modules["lyric_enc"]
    lyric_proj = enc_modules["lyric_proj"]

    # Speaker: [B, 1, dim]
    spk_h = speaker(speaker_embeds.to("cpu")).unsqueeze(1)
    spk_mask = torch.ones((bs, 1), device="cpu", dtype=text_attention_mask.dtype)

    # Genre/text: [B, T, dim]
    txt_h = genre(text_hidden_states.to("cpu"))
    txt_mask = text_attention_mask.to("cpu")

    # Lyric: [B, L, dim]
    le = lyric_embs(lyric_token_ids.to("cpu"))
    # ConformerEncoder returns (out, mask)
    lyr_out, _mask = lyric_enc(le, lyric_mask.to("cpu"), decoding_chunk_size=1, num_decoding_left_chunks=-1)
    lyr_h = lyric_proj(lyr_out)
    lyr_mask2 = lyric_mask.to("cpu")

    enc_h = torch.cat([spk_h, txt_h, lyr_h], dim=1)
    enc_mask = torch.cat([spk_mask, txt_mask, lyr_mask2], dim=1)
    return enc_h, enc_mask


def _trim_text_hidden_states(text_hidden_states, attention_mask):
    """
    Avoid padded tokens (MLX cross-attn implementation currently ignores masks).
    For batch size 1, we just slice to the last non-zero mask.
    """
    import torch  # pylint: disable=import-error,import-outside-toplevel

    if text_hidden_states is None or attention_mask is None:
        return text_hidden_states, attention_mask
    if int(text_hidden_states.shape[0]) != 1:
        return text_hidden_states, attention_mask
    m = attention_mask[0].detach().cpu()
    if m.ndim != 1:
        return text_hidden_states, attention_mask
    idx = torch.nonzero(m, as_tuple=False)
    if idx.numel() == 0:
        return text_hidden_states[:, :1, :], attention_mask[:, :1]
    last = int(idx[-1].item()) + 1
    return text_hidden_states[:, :last, :], attention_mask[:, :last]


def _mlx_set_strict_gpu():
    import mlx.core as mx  # pylint: disable=import-error,import-outside-toplevel

    try:
        mx.set_default_device(mx.gpu)
    except Exception:
        pass
    dev = str(mx.default_device())
    if "gpu" not in dev.lower():
        raise SystemExit("mlx default device is not gpu: " + dev)
    return dev


def _run_mlx_diffusion_repaint_or_create(
    *,
    task: str,
    src_latents_torch,  # torch tensor or None
    duration_seconds: float,
    repaint_start: float,
    repaint_end: float,
    steps: int,
    guidance_scale: float,
    guidance_scale_text: float | None,
    guidance_scale_lyric: float | None,
    omega_scale: float,
    cfg_type: str,
    guidance_interval: float,
    guidance_interval_decay: float,
    min_guidance_scale: float,
    retake_variance: float,
    encoder_full_mx,
    encoder_null_mx,
    encoder_only_text_mx,
    decode_weights,
    rope_theta: float,
    attention_head_dim: int,
    attn_fp32: bool,
):
    import numpy as np  # pylint: disable=import-error,import-outside-toplevel
    import mlx.core as mx  # pylint: disable=import-error,import-outside-toplevel

    from p1_music_mlx.mlx_ace_step_decode import (  # pylint: disable=import-error,import-outside-toplevel
        decode_forward,
    )
    from p1_music_mlx.mlx_apg_guidance import (  # pylint: disable=import-error,import-outside-toplevel
        MomentumBufferMLX,
        apg_forward as apg_forward_mlx,
        cfg_forward as cfg_forward_mlx,
        cfg_double_condition_forward as cfg_double_forward_mlx,
    )
    from p1_music_mlx.mlx_scheduler_flow_match_euler_discrete import (  # pylint: disable=import-error,import-outside-toplevel
        FlowMatchEulerDiscreteSchedulerMLX,
    )

    bsz = 1
    if src_latents_torch is not None:
        frame_length = int(src_latents_torch.shape[-1])
    else:
        frame_length = int(float(duration_seconds) * 44100.0 / 512.0 / 8.0)
        frame_length = max(1, frame_length)

    # Scheduler (match ACE-Step defaults: shift=3.0, 1000 steps)
    scheduler = FlowMatchEulerDiscreteSchedulerMLX(num_train_timesteps=1000, shift=3.0)
    scheduler.set_timesteps(num_inference_steps=int(steps))
    timesteps = list(scheduler.timesteps_np.tolist())

    # Guidance interval (match pipeline)
    start_idx = int(int(steps) * ((1.0 - float(guidance_interval)) / 2.0))
    end_idx = int(int(steps) * (float(guidance_interval) / 2.0 + 0.5))

    do_cfg = not (float(guidance_scale) == 0.0 or float(guidance_scale) == 1.0)
    do_double = (
        guidance_scale_text is not None
        and float(guidance_scale_text) > 1.0
        and guidance_scale_lyric is not None
        and float(guidance_scale_lyric) > 1.0
        and encoder_only_text_mx is not None
    )

    # Latents init
    mx.random.seed(0)
    target_latents = mx.random.normal((bsz, 8, 16, frame_length), dtype=mx.float16)

    # Repaint init (subset: non-extend repaint)
    is_repaint = False
    n_min = 0
    repaint_mask = None
    x0 = None
    z0 = None

    if task == "repaint":
        if src_latents_torch is None:
            raise ValueError("repaint requires src_latents")
        # Convert src latents once.
        x0_np = src_latents_torch.detach().cpu().numpy().astype(np.float16, copy=False)
        x0 = mx.array(x0_np)

        # Replicate pipeline logic.
        n_min = int(int(steps) * (1.0 - float(retake_variance)))
        var = float(retake_variance) * math.pi / 2.0
        retake_latents = mx.random.normal((bsz, 8, 16, frame_length), dtype=mx.float16)

        repaint_start_frame = int(float(repaint_start) * 44100.0 / 512.0 / 8.0)
        repaint_end_frame = int(float(repaint_end) * 44100.0 / 512.0 / 8.0)
        repaint_start_frame = max(0, min(repaint_start_frame, frame_length))
        repaint_end_frame = max(repaint_start_frame + 1, min(repaint_end_frame, frame_length))

        is_repaint = (repaint_end_frame - repaint_start_frame) != frame_length
        if not is_repaint:
            target_latents = mx.cos(mx.array(var, dtype=mx.float32)) * target_latents + mx.sin(
                mx.array(var, dtype=mx.float32)
            ) * retake_latents
        else:
            # repaint mask: 1 inside region to repaint
            # Shape: [B, 8, 16, W]
            mask_np = np.zeros((bsz, 8, 16, frame_length), dtype=np.float16)
            mask_np[:, :, :, repaint_start_frame:repaint_end_frame] = 1.0
            repaint_mask = mx.array(mask_np)

            repaint_noise = mx.cos(mx.array(var, dtype=mx.float32)) * target_latents + mx.sin(
                mx.array(var, dtype=mx.float32)
            ) * retake_latents
            zt_edit = x0  # clone not needed; mx arrays are immutable unless re-bound
            z0 = mx.where(repaint_mask == mx.array(1.0, dtype=mx.float16), repaint_noise, target_latents)
            x0 = zt_edit

    momentum = MomentumBufferMLX()

    for i, t in enumerate(timesteps):
        # Repaint: skip early steps, initialize at n_min.
        if is_repaint:
            if i < n_min:
                continue
            if i == n_min:
                t_i = float(t) / 1000.0
                zt_src = (1.0 - t_i) * x0 + (t_i) * z0
                target_latents = zt_src

        latents = target_latents

        # Guidance interval
        in_interval = (start_idx <= i < end_idx)
        if do_cfg and in_interval:
            if float(guidance_interval_decay) > 0.0 and end_idx - start_idx - 1 > 0:
                progress = float(i - start_idx) / float(end_idx - start_idx - 1)
                current_gs = float(guidance_scale) - (float(guidance_scale) - float(min_guidance_scale)) * progress * float(
                    guidance_interval_decay
                )
            else:
                current_gs = float(guidance_scale)

            ts = mx.array(np.array([t], dtype=np.float32))
            noise_cond = decode_forward(
                latents,
                timestep=ts,
                encoder_hidden_states=encoder_full_mx,
                output_length=int(latents.shape[-1]),
                weights=decode_weights,
                attn_fp32=bool(attn_fp32),
                parity_fp32=False,
            )
            noise_uncond = decode_forward(
                latents,
                timestep=ts,
                encoder_hidden_states=encoder_null_mx,
                output_length=int(latents.shape[-1]),
                weights=decode_weights,
                attn_fp32=bool(attn_fp32),
                parity_fp32=False,
            )
            if do_double:
                noise_only_text = decode_forward(
                    latents,
                    timestep=ts,
                    encoder_hidden_states=encoder_only_text_mx,
                    output_length=int(latents.shape[-1]),
                    weights=decode_weights,
                    attn_fp32=bool(attn_fp32),
                    parity_fp32=False,
                )
                noise_pred = cfg_double_forward_mlx(
                    cond_output=noise_cond,
                    uncond_output=noise_uncond,
                    only_text_cond_output=noise_only_text,
                    guidance_scale_text=float(guidance_scale_text),
                    guidance_scale_lyric=float(guidance_scale_lyric),
                )
            elif str(cfg_type).lower() == "cfg":
                noise_pred = cfg_forward_mlx(
                    cond_output=noise_cond, uncond_output=noise_uncond, cfg_strength=current_gs
                )
            else:
                # Default to APG (matches tool defaults)
                noise_pred = apg_forward_mlx(
                    pred_cond=noise_cond,
                    pred_uncond=noise_uncond,
                    guidance_scale=current_gs,
                    momentum_buffer=momentum,
                )
        else:
            ts = mx.array(np.array([t], dtype=np.float32))
            noise_pred = decode_forward(
                latents,
                timestep=ts,
                encoder_hidden_states=encoder_full_mx,
                output_length=int(latents.shape[-1]),
                weights=decode_weights,
                attn_fp32=bool(attn_fp32),
                parity_fp32=False,
            )

        # Step update
        if is_repaint and i >= n_min:
            t_i = float(t) / 1000.0
            if i + 1 < len(timesteps):
                t_im1 = float(timesteps[i + 1]) / 1000.0
            else:
                t_im1 = 0.0
            prev_sample = target_latents.astype(mx.float32) + (t_im1 - t_i) * noise_pred.astype(mx.float32)
            prev_sample = prev_sample.astype(mx.float16)
            zt_src = (1.0 - t_im1) * x0 + (t_im1) * z0
            target_latents = mx.where(repaint_mask == mx.array(1.0, dtype=mx.float16), prev_sample, zt_src)
        else:
            target_latents = scheduler.step(
                model_output=noise_pred, timestep=np.float32(t), sample=target_latents, omega=np.float32(omega_scale), return_dict=True
            ).prev_sample

        mx.eval(target_latents)

    return target_latents


def main() -> None:
    parser = argparse.ArgumentParser(description="Run ACE-Step with MLX diffusion backend (p1_music).")
    parser.add_argument("--request", required=True, help="Path to request JSON file.")
    args = parser.parse_args()

    request_path = Path(args.request).expanduser().resolve()
    if not request_path.exists():
        raise FileNotFoundError(f"request file not found: {request_path}")

    payload = json.loads(request_path.read_text(encoding="utf-8"))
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

    runtime_path = str(Path(runtime_path).expanduser().resolve())
    checkpoint_path = str(Path(checkpoint_path).expanduser().resolve())
    if not os.path.exists(runtime_path):
        raise FileNotFoundError(f"runtime_path not found: {runtime_path}")
    if not os.path.exists(checkpoint_path):
        raise FileNotFoundError(f"checkpoint_path not found: {checkpoint_path}")

    # Ensure we can import the ACE-Step runtime package.
    sys.path.insert(0, runtime_path)

    # Ensure we can import the MLX port modules (this script sits next to p1_music_mlx/).
    script_dir = str(Path(__file__).resolve().parent)
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)
    mlx_pkg_dir = str(Path(script_dir) / "p1_music_mlx")
    if mlx_pkg_dir not in sys.path:
        # The MLX port modules use flat imports like `from mlx_block import ...`.
        # Add the package directory itself to sys.path so those resolve.
        sys.path.insert(0, mlx_pkg_dir)

    # MLX strict GPU device
    mlx_dev = _mlx_set_strict_gpu()

    # Imports (torch side)
    import numpy as np  # pylint: disable=import-error,import-outside-toplevel
    import torch  # pylint: disable=import-error,import-outside-toplevel
    from transformers import (  # pylint: disable=import-error,import-outside-toplevel
        AutoTokenizer,
        UMT5EncoderModel,
    )
    from safetensors import safe_open  # pylint: disable=import-error,import-outside-toplevel

    from acestep.music_dcae.music_dcae_pipeline import (  # pylint: disable=import-error,import-outside-toplevel
        MusicDCAE,
    )

    # Locate transformer safetensors (for MLX weights + torch-side encoder modules).
    # We use the same convention as the torch pipeline: checkpoint_path contains ace_step_transformer/.
    st_path = Path(checkpoint_path) / "ace_step_transformer" / "diffusion_pytorch_model.safetensors"
    if not st_path.exists():
        # Support passing the "ace_step_transformer" folder itself.
        st_path2 = Path(checkpoint_path) / "diffusion_pytorch_model.safetensors"
        if st_path2.exists():
            st_path = st_path2
        else:
            raise FileNotFoundError(f"diffusion_pytorch_model.safetensors not found under {checkpoint_path}")

    # Parse config.json for transformer dims/layers (MLX loader uses it).
    cfg_path = st_path.parent / "config.json"
    if not cfg_path.exists():
        raise FileNotFoundError(f"config.json not found next to {st_path}")

    # Load MLX decode weights (all blocks) once per invocation.
    from p1_music_mlx.mlx_weights_loader import (  # pylint: disable=import-error,import-outside-toplevel
        SafeTensorsNumpyReader,
        parse_cfg,
        required_block_suffixes,
    )
    from p1_music_mlx.mlx_ace_step_decode import (  # pylint: disable=import-error,import-outside-toplevel
        DecodeWeights,
        FinalLayerWeights,
        PatchEmbedWeights,
        TimestepEmbedderWeights,
    )
    from p1_music_mlx.mlx_transformer_stack import (  # pylint: disable=import-error,import-outside-toplevel
        TransformerStackWeights,
    )

    # Read transformer config (dim, heads, head_dim, rope_theta, num_layers)
    tcfg = parse_cfg(json.loads(cfg_path.read_text(encoding="utf-8")))

    # Load weights (numpy) then wrap as mx.array in DecodeWeights
    import mlx.core as mx  # pylint: disable=import-error,import-outside-toplevel
    from p1_music_mlx.mlx_block import BlockWeights  # pylint: disable=import-error,import-outside-toplevel
    from p1_music_mlx.mlx_lite_la_attention import LiteLAWeights  # pylint: disable=import-error,import-outside-toplevel
    from p1_music_mlx.mlx_sdp_attention import SDPAWeights  # pylint: disable=import-error,import-outside-toplevel

    suffixes = required_block_suffixes()
    t_load0 = time.time()
    with SafeTensorsNumpyReader(str(st_path)) as st:
        # PatchEmbed
        pe_conv0_w = st.get_tensor("proj_in.early_conv_layers.0.weight")
        pe_conv0_b = st.get_tensor("proj_in.early_conv_layers.0.bias")
        pe_gn_w = st.get_tensor("proj_in.early_conv_layers.1.weight")
        pe_gn_b = st.get_tensor("proj_in.early_conv_layers.1.bias")
        pe_conv2_w = st.get_tensor("proj_in.early_conv_layers.2.weight")
        pe_conv2_b = st.get_tensor("proj_in.early_conv_layers.2.bias")

        # Timestep embedder
        te_l1_w = st.get_tensor("timestep_embedder.linear_1.weight")
        te_l1_b = st.get_tensor("timestep_embedder.linear_1.bias")
        te_l2_w = st.get_tensor("timestep_embedder.linear_2.weight")
        te_l2_b = st.get_tensor("timestep_embedder.linear_2.bias")

        # t_block
        tblock_w = st.get_tensor("t_block.1.weight")
        tblock_b = st.get_tensor("t_block.1.bias")

        # Final layer
        fl_ss = st.get_tensor("final_layer.scale_shift_table")
        fl_w = st.get_tensor("final_layer.linear.weight")
        fl_b = st.get_tensor("final_layer.linear.bias")

        # Transformer blocks
        mlx_blocks = []
        for bi in range(int(tcfg.num_layers)):
            prefix = f"transformer_blocks.{bi}."
            np_state = {suf: st.get_tensor(prefix + suf) for suf in suffixes}

            def mxw(name: str):
                return mx.array(np_state[name])

            mlx_blocks.append(
                BlockWeights(
                    scale_shift_table=mxw("scale_shift_table"),
                    self_attn=LiteLAWeights(
                        to_q_w=mxw("attn.to_q.weight"),
                        to_q_b=mxw("attn.to_q.bias"),
                        to_k_w=mxw("attn.to_k.weight"),
                        to_k_b=mxw("attn.to_k.bias"),
                        to_v_w=mxw("attn.to_v.weight"),
                        to_v_b=mxw("attn.to_v.bias"),
                        to_out_w=mxw("attn.to_out.0.weight"),
                        to_out_b=mxw("attn.to_out.0.bias"),
                    ),
                    cross_attn=SDPAWeights(
                        to_q_w=mxw("cross_attn.to_q.weight"),
                        to_q_b=mxw("cross_attn.to_q.bias"),
                        to_k_w=mxw("cross_attn.to_k.weight"),
                        to_k_b=mxw("cross_attn.to_k.bias"),
                        to_v_w=mxw("cross_attn.to_v.weight"),
                        to_v_b=mxw("cross_attn.to_v.bias"),
                        to_out_w=mxw("cross_attn.to_out.0.weight"),
                        to_out_b=mxw("cross_attn.to_out.0.bias"),
                    ),
                    ff_inv_w=mxw("ff.inverted_conv.conv.weight"),
                    ff_inv_b=mxw("ff.inverted_conv.conv.bias"),
                    ff_depth_w=mxw("ff.depth_conv.conv.weight"),
                    ff_depth_b=mxw("ff.depth_conv.conv.bias"),
                    ff_point_w=mxw("ff.point_conv.conv.weight"),
                )
            )
    ms_load_weights = int((time.time() - t_load0) * 1000)

    decode_weights = DecodeWeights(
        timestep_embedder=TimestepEmbedderWeights(
            linear_1_w=mx.array(te_l1_w),
            linear_1_b=mx.array(te_l1_b),
            linear_2_w=mx.array(te_l2_w),
            linear_2_b=mx.array(te_l2_b),
        ),
        t_block_w=mx.array(tblock_w),
        t_block_b=mx.array(tblock_b),
        patch_embed=PatchEmbedWeights(
            conv0_w=mx.array(pe_conv0_w),
            conv0_b=mx.array(pe_conv0_b),
            gn_w=mx.array(pe_gn_w),
            gn_b=mx.array(pe_gn_b),
            conv2_w=mx.array(pe_conv2_w),
            conv2_b=mx.array(pe_conv2_b),
        ),
        transformer_stack=TransformerStackWeights(blocks=mlx_blocks),
        final_layer=FinalLayerWeights(
            scale_shift_table=mx.array(fl_ss),
            linear_w=mx.array(fl_w),
            linear_b=mx.array(fl_b),
            out_channels=8,
            patch_h=16,
            patch_w=1,
        ),
        rope_theta=float(tcfg.rope_theta),
        attention_head_dim=int(tcfg.attention_head_dim),
    )

    # Torch text encoder (UMT5) and tokenizer
    text_ckpt = str((Path(checkpoint_path) / "umt5-base").resolve())
    if not os.path.exists(text_ckpt):
        # If checkpoint_path is the snapshot root, umt5-base is sibling of ace_step_transformer.
        text_ckpt = str((Path(st_path).parent.parent / "umt5-base").resolve())
    if not os.path.exists(text_ckpt):
        raise FileNotFoundError(f"umt5-base folder not found under checkpoint_path: {checkpoint_path}")

    # MPS is available; use it for UMT5. Keep output in fp16 to reduce copy sizes.
    device = "mps" if (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()) else "cpu"
    dtype = torch.float16

    tok0 = time.time()
    tokenizer = AutoTokenizer.from_pretrained(text_ckpt)
    text_model = UMT5EncoderModel.from_pretrained(text_ckpt, torch_dtype=dtype).eval()
    text_model = text_model.to(device)
    text_model.requires_grad_(False)
    ms_load_text = int((time.time() - tok0) * 1000)

    # MusicDCAE (audio encode/decode)
    audio0 = time.time()
    dcae_root = Path(st_path).parent.parent / "music_dcae_f8c8"
    voc_root = Path(st_path).parent.parent / "music_vocoder"
    if not dcae_root.exists() or not voc_root.exists():
        # fallback: under checkpoint_path
        dcae_root = Path(checkpoint_path) / "music_dcae_f8c8"
        voc_root = Path(checkpoint_path) / "music_vocoder"
    if not dcae_root.exists() or not voc_root.exists():
        raise FileNotFoundError(f"music_dcae_f8c8/music_vocoder not found under {checkpoint_path}")

    music_dcae = MusicDCAE(dcae_checkpoint_path=str(dcae_root), vocoder_checkpoint_path=str(voc_root))
    music_dcae = music_dcae.to(device).eval().to(dtype)
    music_dcae.requires_grad_(False)
    ms_load_audio = int((time.time() - audio0) * 1000)

    # Torch-side lightweight encoder modules (speaker/genre/lyric encoder)
    enc0 = time.time()
    enc_modules = _load_encoder_modules_torch(
        safetensors_path=str(st_path),
        device=device,
        dtype=dtype,
    )
    ms_load_enc = int((time.time() - enc0) * 1000)

    # Build task + output pathing
    explicit_output_path = _resolve_output_path(payload.get("output_path") or "audio_output.wav")
    pipeline_save_path = explicit_output_path
    task = "text2music"
    repaint_clip_meta = None
    repaint_splice_meta = None

    # Default knobs (mirror p1_music_ace_runner.py)
    infer_steps = _integer(config.get("steps"), 8)
    guidance_scale = _number(config.get("guidance_scale"), 7.0)
    scheduler_type = str(config.get("scheduler_type", "euler")).lower()
    cfg_type = str(config.get("cfg_type", "apg")).lower()
    omega_scale = _number(config.get("omega_scale"), 8.0)
    guidance_scale_text = config.get("guidance_scale_text", None)
    guidance_scale_lyric = config.get("guidance_scale_lyric", None)
    guidance_interval = _number(config.get("guidance_interval"), 0.5)
    guidance_interval_decay = _number(config.get("guidance_interval_decay"), 0.0)
    min_guidance_scale = _number(config.get("min_guidance_scale"), 3.0)
    retake_variance = _number(config.get("retake_variance"), 0.9)
    attn_fp32 = _bool(config.get("attn_fp32"), False)

    # Determine whether we are doing repaint.
    src_audio_path = None
    repaint_start = 0.0
    repaint_end = 0.0
    if action == "edit":
        src_audio_path = assets.get("source_audio_path")
        if not src_audio_path:
            raise ValueError("edit requires assets.source_audio_path")
        src_audio_path = str(Path(src_audio_path).expanduser().resolve())
        if not os.path.exists(src_audio_path):
            raise FileNotFoundError(f"source audio not found: {src_audio_path}")
        mask = assets.get("mask") or {}
        repaint_start = _number(mask.get("start_sec"), 0.0)
        repaint_end = _number(mask.get("end_sec"), max(0.1, duration_seconds))
        mask_mode = str(config.get("mask_mode", "repaint") or "repaint").strip().lower()
        if mask_mode != "repaint":
            raise ValueError("MLX backend currently supports only masked repaint (config.mask_mode=repaint).")
        task = "repaint"

    # Build source clip for repaint (same logic as torch runner): clip around mask for speed and splice later.
    clip_src_path = None
    clip_duration = float(duration_seconds)
    if task == "repaint":
        context = _number(config.get("repaint_clip_context_sec"), None)
        if context is None:
            context = _number(config.get("repaint_clip_margin_sec"), 1.0)
        context = max(0.0, float(context))

        # Bound repaint_end to the requested duration
        repaint_start_f = max(0.0, min(float(repaint_start), float(duration_seconds)))
        repaint_end_f = max(repaint_start_f + 0.01, min(float(repaint_end), float(duration_seconds)))

        clip_start = max(0.0, repaint_start_f - context)
        clip_end = min(float(duration_seconds), repaint_end_f + context)
        clip_duration = max(0.1, clip_end - clip_start)

        new_repaint_start = max(0.0, repaint_start_f - clip_start)
        new_repaint_end = max(new_repaint_start + 0.01, repaint_end_f - clip_start)
        if new_repaint_end > clip_duration:
            new_repaint_end = clip_duration

        clip_out = str(Path(explicit_output_path).with_suffix("")) + "_src_clip.wav"
        clip_src_path = _clip_audio_for_repaint(
            src_audio_path=src_audio_path,
            clip_start_sec=clip_start,
            clip_duration_sec=clip_duration,
            out_path=clip_out,
        )

        # For the MLX diffusion backend we run on the clip, then splice back.
        pipeline_save_path = str(Path(explicit_output_path).with_suffix("")) + "_repaint_clip.wav"
        repaint_clip_meta = {
            "clip_start_sec": float(clip_start),
            "clip_duration_sec": float(clip_duration),
            "repaint_start_sec_in_clip": float(new_repaint_start),
            "repaint_end_sec_in_clip": float(new_repaint_end),
            "pipeline_save_path": str(pipeline_save_path),
            "context_sec": float(context),
            "mask_mode": "repaint",
        }
        repaint_start = float(new_repaint_start)
        repaint_end = float(new_repaint_end)

    # 1) Text embeddings (UMT5)
    t0 = time.time()
    inputs = tokenizer([prompt], return_tensors="pt", padding=True, truncation=True, max_length=256)
    inputs = {k: v.to(device) for k, v in inputs.items()}
    with torch.no_grad():
        out = text_model(**inputs)
        text_hidden = out.last_hidden_state
    text_mask = inputs["attention_mask"]
    text_hidden, text_mask = _trim_text_hidden_states(text_hidden, text_mask)
    # Move to CPU once; encoder modules run on CPU.
    text_hidden_cpu = text_hidden.detach().to("cpu")
    text_mask_cpu = text_mask.detach().to("cpu").long()
    ms_text = int((time.time() - t0) * 1000)

    # 2) Lyrics tokens
    lyric_token_idx = torch.tensor([0], dtype=torch.long).view(1, 1)
    lyric_mask = torch.tensor([0], dtype=torch.long).view(1, 1)
    if lyrics:
        ids = _tokenize_lyrics_en(lyrics)
        lyric_token_idx = torch.tensor(ids, dtype=torch.long).view(1, -1)
        lyric_mask = torch.ones((1, int(lyric_token_idx.shape[1])), dtype=torch.long)

    # Speaker embeds (released checkpoint: zeros)
    speaker_embeds = torch.zeros((1, 512), dtype=dtype)

    # 3) Conditioning encodings (torch lightweight encoder modules)
    t1 = time.time()
    enc_full_t, _enc_mask = _encode_conditioning_torch(
        text_hidden_states=text_hidden_cpu,
        text_attention_mask=text_mask_cpu,
        speaker_embeds=speaker_embeds,
        lyric_token_ids=lyric_token_idx,
        lyric_mask=lyric_mask,
        enc_modules=enc_modules,
    )
    # Null: zero speaker + zero text + zero lyric tokens (same lengths)
    enc_null_t, _ = _encode_conditioning_torch(
        text_hidden_states=torch.zeros_like(text_hidden_cpu),
        text_attention_mask=text_mask_cpu,
        speaker_embeds=torch.zeros_like(speaker_embeds),
        lyric_token_ids=torch.zeros_like(lyric_token_idx),
        lyric_mask=lyric_mask,
        enc_modules=enc_modules,
    )
    # Only-text: zero lyric tokens, keep text
    enc_only_text_t, _ = _encode_conditioning_torch(
        text_hidden_states=text_hidden_cpu,
        text_attention_mask=text_mask_cpu,
        speaker_embeds=torch.zeros_like(speaker_embeds),
        lyric_token_ids=torch.zeros_like(lyric_token_idx),
        lyric_mask=lyric_mask,
        enc_modules=enc_modules,
    )
    ms_encode = int((time.time() - t1) * 1000)

    # Convert to MLX arrays once.
    enc_full_mx = mx.array(enc_full_t.detach().cpu().numpy().astype(np.float16, copy=False))
    enc_null_mx = mx.array(enc_null_t.detach().cpu().numpy().astype(np.float16, copy=False))
    enc_only_text_mx = mx.array(enc_only_text_t.detach().cpu().numpy().astype(np.float16, copy=False))

    # 4) Source latents (repaint only)
    src_latents = None
    if task == "repaint":
        t2 = time.time()
        if not clip_src_path:
            raise ValueError("internal: clip_src_path missing for repaint")
        wav, sr = _load_audio_soundfile(clip_src_path)
        wav = wav.unsqueeze(0).to(device=device, dtype=dtype)  # [1, 2, T]
        with torch.no_grad():
            src_latents, _lat_lens = music_dcae.encode(wav, sr=int(sr))
        ms_src_lat = int((time.time() - t2) * 1000)
    else:
        ms_src_lat = 0

    # 5) Diffusion (MLX)
    t3 = time.time()
    lat_mx = _run_mlx_diffusion_repaint_or_create(
        task=task,
        src_latents_torch=src_latents,
        duration_seconds=float(clip_duration if task == "repaint" else duration_seconds),
        repaint_start=float(repaint_start),
        repaint_end=float(repaint_end),
        steps=int(infer_steps),
        guidance_scale=float(guidance_scale),
        guidance_scale_text=_number(guidance_scale_text, None) if guidance_scale_text is not None else None,
        guidance_scale_lyric=_number(guidance_scale_lyric, None) if guidance_scale_lyric is not None else None,
        omega_scale=float(omega_scale),
        cfg_type=str(cfg_type),
        guidance_interval=float(guidance_interval),
        guidance_interval_decay=float(guidance_interval_decay),
        min_guidance_scale=float(min_guidance_scale),
        retake_variance=float(retake_variance),
        encoder_full_mx=enc_full_mx,
        encoder_null_mx=enc_null_mx,
        encoder_only_text_mx=enc_only_text_mx,
        decode_weights=decode_weights,
        rope_theta=float(tcfg.rope_theta),
        attention_head_dim=int(tcfg.attention_head_dim),
        attn_fp32=bool(attn_fp32),
    )
    ms_diff = int((time.time() - t3) * 1000)

    # 6) Decode latents -> audio (torch MusicDCAE)
    t4 = time.time()
    lat_np = np.array(lat_mx)  # to numpy
    lat_t = torch.from_numpy(lat_np).to(device=device, dtype=dtype)
    with torch.no_grad():
        out_sr, out_wavs = music_dcae.decode(lat_t, sr=44100)
    out_wav = out_wavs[0]  # [2, T]
    ms_audio = int((time.time() - t4) * 1000)

    # Save to pipeline_save_path
    out_path_clip = _resolve_output_path(pipeline_save_path)
    Path(out_path_clip).parent.mkdir(parents=True, exist_ok=True)

    # Use soundfile to avoid torchaudio torchcodec issues.
    try:
        import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel

        data = out_wav.detach().cpu().float().numpy()
        if data.ndim == 2 and data.shape[0] <= 8:
            data = data.T
        sf.write(out_path_clip, data, int(out_sr))
    except Exception:
        import torchaudio  # pylint: disable=import-error,import-outside-toplevel

        torchaudio.save(out_path_clip, out_wav.detach().cpu(), int(out_sr))

    output_path = out_path_clip

    # Splice repainted segment back into original full track
    if repaint_clip_meta is not None:
        try:
            splice_fade = _number(config.get("repaint_splice_crossfade_sec"), 0.02)
            repaint_splice_meta = _splice_repaint_segment(
                source_audio_path=str(Path(src_audio_path).expanduser().resolve()),
                repaint_clip_output_path=output_path,
                target_duration_sec=float(duration_seconds),
                clip_start_sec=float(repaint_clip_meta.get("clip_start_sec") or 0.0),
                repaint_start_sec_in_clip=float(repaint_clip_meta.get("repaint_start_sec_in_clip") or 0.0),
                repaint_end_sec_in_clip=float(repaint_clip_meta.get("repaint_end_sec_in_clip") or 0.0),
                out_path=explicit_output_path,
                crossfade_sec=float(splice_fade),
            )
            output_path = str(Path(explicit_output_path).expanduser().resolve())
        except Exception:
            # Best-effort splice; keep clip output if splice fails.
            pass

    details = {
        "backend": "mlx",
        "mlx_device": mlx_dev,
        "task": task,
        "ms": {
            "load_weights": ms_load_weights,
            "load_text": ms_load_text,
            "load_audio": ms_load_audio,
            "load_enc": ms_load_enc,
            "text_embed": ms_text,
            "encode": ms_encode,
            "src_latents": ms_src_lat,
            "diffusion": ms_diff,
            "latents2audio": ms_audio,
        },
        "config": {
            "steps": int(infer_steps),
            "guidance_scale": float(guidance_scale),
            "guidance_scale_text": guidance_scale_text,
            "guidance_scale_lyric": guidance_scale_lyric,
            "omega_scale": float(omega_scale),
            "cfg_type": str(cfg_type),
            "scheduler_type": str(scheduler_type),
            "retake_variance": float(retake_variance),
            "attn_fp32": bool(attn_fp32),
        },
        "audio": {
            "duration_seconds": float(duration_seconds),
            "clip_duration_seconds": float(clip_duration) if task == "repaint" else None,
            "repaint": repaint_clip_meta,
            "splice": repaint_splice_meta,
        },
    }

    print(
        json.dumps(
            {
                "success": True,
                "output_path": _resolve_result_path(output_path, explicit_output_path),
                "details": details,
            }
        ),
        flush=True,
    )


if __name__ == "__main__":
    main()
