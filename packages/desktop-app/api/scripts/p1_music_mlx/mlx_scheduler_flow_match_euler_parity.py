#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from mlx_parity_utils import compare_arrays
from mlx_ace_paths import default_model_state_path, load_json
from mlx_scheduler_flow_match_euler_discrete import FlowMatchEulerDiscreteSchedulerMLX


def main() -> None:
    parser = argparse.ArgumentParser(description="Parity: ACE-Step FlowMatchEulerDiscreteScheduler torch vs MLX.")
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--torch-device", default="cpu", choices=["cpu", "mps"])
    parser.add_argument("--steps", type=int, default=5)
    parser.add_argument("--omega", type=float, default=0.0)
    parser.add_argument("--atol", type=float, default=1e-3)
    parser.add_argument("--rtol", type=float, default=1e-3)
    args = parser.parse_args()

    import torch  # pylint: disable=import-error
    import mlx.core as mx  # pylint: disable=import-error

    # Ensure we can import `acestep` from the installed runtime (same approach as other parity scripts).
    model_state = load_json(default_model_state_path()) if default_model_state_path().exists() else {}
    runtime_path = Path(model_state.get("runtimePath") or "").expanduser().resolve()
    if not runtime_path.exists():
        raise FileNotFoundError(f"runtimePath not found in model-state.json: {runtime_path}")
    import sys

    sys.path.insert(0, str(runtime_path))

    # Torch scheduler from ACE-Step runtime (not from diffusers).
    from acestep.schedulers.scheduling_flow_match_euler_discrete import (  # pylint: disable=import-error
        FlowMatchEulerDiscreteScheduler,
    )

    torch_device = torch.device("cpu")
    if args.torch_device == "mps":
        if not (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()):
            raise RuntimeError("--torch-device=mps requested but torch MPS is not available")
        torch_device = torch.device("mps")

    rng = np.random.default_rng(args.seed)
    sample_np = rng.standard_normal((1, 8, 16, 32), dtype=np.float32).astype(np.float16)
    model_np = rng.standard_normal((1, 8, 16, 32), dtype=np.float32).astype(np.float16)

    sample_t = torch.from_numpy(sample_np).to(device=torch_device, dtype=torch.float16)
    model_t = torch.from_numpy(model_np).to(device=torch_device, dtype=torch.float16)

    sample_mx = mx.array(sample_np)
    model_mx = mx.array(model_np)

    sch_t = FlowMatchEulerDiscreteScheduler(num_train_timesteps=1000, shift=3.0)
    sch_t.set_timesteps(num_inference_steps=int(args.steps), device=torch_device)
    sch_m = FlowMatchEulerDiscreteSchedulerMLX(num_train_timesteps=1000, shift=3.0)
    sch_m.set_timesteps(num_inference_steps=int(args.steps))

    # Ensure schedules match.
    sig_t = sch_t.sigmas.detach().cpu().numpy().astype(np.float32)
    sig_m = sch_m.sigmas_np.astype(np.float32)
    schedule_ok = np.allclose(sig_t, sig_m, atol=0, rtol=0)

    # Step through full chain.
    ok_all = True
    stats_all = []
    t0 = time.time()
    cur_t = sample_t
    cur_m = sample_mx
    for i in range(int(args.steps)):
        timestep = sch_t.timesteps[i]
        out_t = sch_t.step(model_t, timestep, cur_t, omega=float(args.omega)).prev_sample
        out_m = sch_m.step(model_output=model_mx, timestep=float(timestep.detach().cpu().item()), sample=cur_m, omega=float(args.omega)).prev_sample
        mx.eval(out_m)

        ok, stats = compare_arrays(got=np.array(out_m), expected=out_t.detach().cpu().numpy(), atol=args.atol, rtol=args.rtol)
        stats_all.append({"i": i, "ok": ok, "stats": stats.__dict__})
        ok_all = ok_all and ok

        cur_t = out_t
        cur_m = out_m

    ms = int((time.time() - t0) * 1000)

    result = {
        "schedule_exact_match": bool(schedule_ok),
        "ok": bool(ok_all),
        "per_step": stats_all,
        "ms": ms,
        "omega": float(args.omega),
    }
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
