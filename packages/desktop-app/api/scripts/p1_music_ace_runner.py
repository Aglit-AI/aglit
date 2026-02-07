#!/usr/bin/env python3
import argparse
import json
import os
import sys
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
    from acestep.pipeline_ace_step import ACEStepPipeline  # pylint: disable=import-error

    action = str(payload.get("action", "create")).strip().lower()
    prompt = str(payload.get("prompt", "") or "").strip()
    lyrics = str(payload.get("lyrics", "") or "")
    duration_seconds = _number(payload.get("duration_seconds"), 30.0)
    assets = payload.get("assets") or {}
    config = payload.get("config") or {}

    explicit_output_path = _resolve_output_path(payload.get("output_path") or "audio_output.wav")

    model = ACEStepPipeline(
        checkpoint_dir=checkpoint_path,
        dtype="bfloat16" if _bool(config.get("bf16"), True) else "float32",
        torch_compile=_bool(config.get("torch_compile"), False),
        cpu_offload=_bool(config.get("cpu_offload"), False),
        overlapped_decode=_bool(config.get("overlapped_decode"), False),
    )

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

    result = model(**call_kwargs)
    output_path = _resolve_result_path(result, explicit_output_path)
    output_path = str(Path(output_path).expanduser().resolve())
    if not os.path.exists(output_path):
        raise RuntimeError(f"expected output not found: {output_path}")

    print(
        json.dumps(
            {
                "output_path": output_path,
                "details": {
                    "task": task,
                    "model": "ace_step_legacy_edit",
                    "runtime_path": runtime_path,
                },
            }
        )
    )


if __name__ == "__main__":
    main()
