from __future__ import annotations

"""
MLX port of ACE-Step's FlowMatchEulerDiscreteScheduler.

This matches:
  acestep/schedulers/scheduling_flow_match_euler_discrete.py

Notes:
- Keeps timesteps/sigmas as numpy float32 arrays for cheap indexing.
- step() operates on MLX arrays.
"""

from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple, Union

import numpy as np
import mlx.core as mx


@dataclass(frozen=True)
class FlowMatchEulerStepOutput:
    prev_sample: mx.array


def _logistic_function_np(x: np.ndarray, *, L: float = 0.9, U: float = 1.1, x_0: float = 0.0, k: float = 0.1):
    return L + (U - L) / (1.0 + np.exp(-k * (x - x_0)))


class FlowMatchEulerDiscreteSchedulerMLX:
    order = 1

    def __init__(
        self,
        *,
        num_train_timesteps: int = 1000,
        shift: float = 1.0,
        use_dynamic_shifting: bool = False,
        base_shift: Optional[float] = 0.5,
        max_shift: Optional[float] = 1.15,
        base_image_seq_len: Optional[int] = 256,
        max_image_seq_len: Optional[int] = 4096,
        sigma_max: float = 1.0,
    ) -> None:
        self.num_train_timesteps = int(num_train_timesteps)
        self.shift = float(shift)
        self.use_dynamic_shifting = bool(use_dynamic_shifting)
        self.base_shift = base_shift
        self.max_shift = max_shift
        self.base_image_seq_len = base_image_seq_len
        self.max_image_seq_len = max_image_seq_len

        # Base schedule (train-time)
        timesteps = np.linspace(1.0, float(sigma_max) * self.num_train_timesteps, self.num_train_timesteps, dtype=np.float32)[
            ::-1
        ].copy()
        sigmas = timesteps / float(self.num_train_timesteps)
        if not self.use_dynamic_shifting:
            sigmas = self.shift * sigmas / (1.0 + (self.shift - 1.0) * sigmas)

        self.timesteps_np = (sigmas * float(self.num_train_timesteps)).astype(np.float32)
        self.sigmas_np = sigmas.astype(np.float32)

        self._step_index: Optional[int] = None
        self._begin_index: Optional[int] = None

        self.sigma_min = float(self.sigmas_np[-1])
        self.sigma_max = float(self.sigmas_np[0])

        # Debug visibility like torch impl
        self.omega_bef_rescale = None
        self.omega_aft_rescale = None

    @property
    def step_index(self) -> Optional[int]:
        return self._step_index

    @property
    def begin_index(self) -> Optional[int]:
        return self._begin_index

    def set_begin_index(self, begin_index: int = 0) -> None:
        self._begin_index = int(begin_index)

    def _sigma_to_t(self, sigma: float) -> float:
        return float(sigma) * float(self.num_train_timesteps)

    def time_shift(self, mu: float, sigma: float, t: np.ndarray) -> np.ndarray:
        # Same math as torch impl.
        return np.exp(mu) / (np.exp(mu) + (1.0 / t - 1.0) ** sigma)

    def set_timesteps(
        self,
        *,
        num_inference_steps: int,
        sigmas: Optional[Sequence[float]] = None,
        mu: Optional[float] = None,
    ) -> None:
        if self.use_dynamic_shifting and mu is None:
            raise ValueError("mu is required when use_dynamic_shifting=True")

        if sigmas is None:
            # linspace in t-space
            t0 = self._sigma_to_t(self.sigma_max)
            t1 = self._sigma_to_t(self.sigma_min)
            # Match torch implementation: np.linspace defaults to float64 here.
            timesteps = np.linspace(t0, t1, int(num_inference_steps))
            sigmas_arr = timesteps / float(self.num_train_timesteps)
        else:
            # Match torch behavior: operate in float64 then cast to float32.
            sigmas_arr = np.asarray(list(sigmas), dtype=np.float64)

        if self.use_dynamic_shifting:
            sigmas_arr = self.time_shift(float(mu), 1.0, sigmas_arr.astype(np.float64))
        else:
            sigmas_arr = self.shift * sigmas_arr / (1.0 + (self.shift - 1.0) * sigmas_arr)

        sigmas_arr = sigmas_arr.astype(np.float32)
        timesteps_arr = (sigmas_arr * float(self.num_train_timesteps)).astype(np.float32)

        self.timesteps_np = timesteps_arr
        # Append terminal 0 sigma like torch
        self.sigmas_np = np.concatenate([sigmas_arr.astype(np.float32), np.zeros((1,), dtype=np.float32)], axis=0)

        self._step_index = None
        self._begin_index = None

    def index_for_timestep(self, timestep: Union[float, np.ndarray], schedule_timesteps: Optional[np.ndarray] = None) -> int:
        st = self.timesteps_np if schedule_timesteps is None else schedule_timesteps
        t = float(timestep) if np.isscalar(timestep) else float(np.asarray(timestep).reshape(-1)[0])
        # Exact match on float32 schedule values (the pipeline uses scheduler.timesteps values).
        indices = np.nonzero(st == np.float32(t))[0]
        if indices.size == 0:
            # Fallback: nearest, to avoid hard crashes if caller reconstructed timesteps.
            idx = int(np.argmin(np.abs(st.astype(np.float64) - float(t))))
            return idx
        pos = 1 if indices.size > 1 else 0
        return int(indices[pos])

    def _init_step_index(self, timestep: Union[float, np.ndarray]) -> None:
        if self.begin_index is None:
            self._step_index = self.index_for_timestep(timestep)
        else:
            self._step_index = int(self._begin_index or 0)

    def step(
        self,
        *,
        model_output: mx.array,
        timestep: Union[float, np.ndarray],
        sample: mx.array,
        omega: Union[float, np.ndarray] = 0.0,
        return_dict: bool = True,
    ) -> Union[FlowMatchEulerStepOutput, Tuple[mx.array]]:
        # Rescale omega with the same logistic function as ACE-Step.
        omega_np = np.asarray(omega, dtype=np.float32)
        self.omega_bef_rescale = omega_np
        omega_np2 = _logistic_function_np(omega_np, k=0.1).astype(np.float32)
        self.omega_aft_rescale = omega_np2

        if self.step_index is None:
            self._init_step_index(timestep)
        assert self._step_index is not None

        # Upcast sample math to fp32 for stability like torch.
        sample32 = sample.astype(mx.float32)

        sigma = float(self.sigmas_np[int(self._step_index)])
        sigma_next = float(self.sigmas_np[int(self._step_index) + 1])

        # Match torch: compute dx in fp32, then cast back at the end.
        dx = (sigma_next - sigma) * model_output.astype(mx.float32)
        m = mx.mean(dx)
        omega_mx = mx.array(omega_np2, dtype=mx.float32)
        dx_ = (dx - m) * omega_mx + m
        prev_sample = (sample32 + dx_).astype(model_output.dtype)

        self._step_index += 1

        if not return_dict:
            return (prev_sample,)
        return FlowMatchEulerStepOutput(prev_sample=prev_sample)
