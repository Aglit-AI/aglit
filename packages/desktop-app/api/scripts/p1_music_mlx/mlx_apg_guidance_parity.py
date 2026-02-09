#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json

import numpy as np

from mlx_parity_utils import compare_arrays
from mlx_ace_paths import default_model_state_path, load_json
from mlx_apg_guidance import MomentumBufferMLX, apg_forward as apg_forward_mlx


def main() -> None:
    parser = argparse.ArgumentParser(description="Parity: ACE-Step apg_forward torch vs MLX.")
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--guidance-scale", type=float, default=15.0)
    parser.add_argument("--eta", type=float, default=0.0)
    parser.add_argument("--norm-threshold", type=float, default=2.5)
    parser.add_argument("--momentum", type=float, default=-0.75)
    parser.add_argument("--atol", type=float, default=2e-3)
    parser.add_argument("--rtol", type=float, default=2e-3)
    args = parser.parse_args()

    import torch  # pylint: disable=import-error
    import mlx.core as mx  # pylint: disable=import-error

    # Import acestep from the installed runtime.
    from pathlib import Path
    import sys

    ms = load_json(default_model_state_path()) if default_model_state_path().exists() else {}
    runtime_path = Path(ms.get("runtimePath") or "").expanduser().resolve()
    if not runtime_path.exists():
        raise FileNotFoundError(f"runtimePath not found in model-state.json: {runtime_path}")
    sys.path.insert(0, str(runtime_path))

    from acestep.apg_guidance import MomentumBuffer, apg_forward  # pylint: disable=import-error

    rng = np.random.default_rng(args.seed)
    cond_np = rng.standard_normal((1, 8, 16, 32), dtype=np.float32).astype(np.float16)
    uncond_np = rng.standard_normal((1, 8, 16, 32), dtype=np.float32).astype(np.float16)

    cond_t = torch.from_numpy(cond_np)
    uncond_t = torch.from_numpy(uncond_np)
    mom_t = MomentumBuffer(momentum=float(args.momentum))

    out_t = apg_forward(
        pred_cond=cond_t,
        pred_uncond=uncond_t,
        guidance_scale=float(args.guidance_scale),
        momentum_buffer=mom_t,
        eta=float(args.eta),
        norm_threshold=float(args.norm_threshold),
        dims=[-1, -2],
    ).numpy()

    cond_mx = mx.array(cond_np)
    uncond_mx = mx.array(uncond_np)
    mom_mx = MomentumBufferMLX(momentum=float(args.momentum))
    out_mx = apg_forward_mlx(
        pred_cond=cond_mx,
        pred_uncond=uncond_mx,
        guidance_scale=float(args.guidance_scale),
        momentum_buffer=mom_mx,
        eta=float(args.eta),
        norm_threshold=float(args.norm_threshold),
        dims=(-1, -2),
    )
    mx.eval(out_mx)

    ok, stats = compare_arrays(got=np.array(out_mx), expected=out_t, atol=float(args.atol), rtol=float(args.rtol))
    print(
        json.dumps(
            {"ok": ok, "stats": stats.__dict__, "args": vars(args)},
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
