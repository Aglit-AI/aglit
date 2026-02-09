import * as fs from 'fs';
import * as path from 'path';

// Flux2 weights come in multiple quantization variants. On macOS (MPS) we
// generally prefer non-FP8/FP4 weights for compatibility.
export const FLUX2_REQUIRED_GROUPS: string[][] =
  process.platform === 'darwin'
    ? [
        ['models/unet/flux-2-klein-4b.safetensors', 'models/unet/flux-2-klein-4b-fp8.safetensors'],
        [
          'models/text_encoders/qwen_3_4b.safetensors',
          'models/text_encoders/qwen_3_4b_fp4_flux2.safetensors',
        ],
        ['models/vae/flux2-vae.safetensors'],
      ]
    : [
        ['models/unet/flux-2-klein-4b-fp8.safetensors', 'models/unet/flux-2-klein-4b.safetensors'],
        [
          'models/text_encoders/qwen_3_4b_fp4_flux2.safetensors',
          'models/text_encoders/qwen_3_4b.safetensors',
        ],
        ['models/vae/flux2-vae.safetensors'],
      ];

export const FLUX_FILL_REQUIRED_FILES = [
  'models/unet/black-forest-labs_FLUX.1-Fill-dev_flux1-fill-dev_fp8.safetensors',
  'models/vae/dev_vae.safetensors',
  'models/clip/clip_l.safetensors',
  'models/clip/t5xxl_fp8_e4m3fn.safetensors',
];

export const modelCheck = (
  comfyRoot: string,
  requiredGroups: string[][]
): { ok: boolean; missing: string[] } => {
  const missing: string[] = [];
  for (const group of requiredGroups) {
    const exists = group.some(relativePath => fs.existsSync(path.join(comfyRoot, relativePath)));
    if (!exists) {
      // Use the first element as the canonical path to display.
      missing.push(group[0]);
    }
  }
  return { ok: missing.length === 0, missing };
};

export const describeMissingModelHintForStatus = (params: {
  comfyRoot: string;
  missingModels: string[];
}): string | null => {
  if (params.missingModels.length === 0) return null;
  const formatted = params.missingModels.map(item => `- ${item}`).join('\n');
  return `Required model files are missing in ${params.comfyRoot}:\n${formatted}`;
};
