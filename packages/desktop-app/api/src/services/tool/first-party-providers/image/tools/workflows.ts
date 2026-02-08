export type ComfyWorkflow = {
  prompt: Record<string, any>;
  outputNodeId: string;
};

// Prefer non-FP8 / non-FP4 weights on macOS (MPS). FP8/float8 paths can be unsupported on MPS.
const FLUX2_UNET_NAME =
  process.platform === 'darwin' ? 'flux-2-klein-4b.safetensors' : 'flux-2-klein-4b-fp8.safetensors';
const FLUX2_CLIP_NAME =
  process.platform === 'darwin' ? 'qwen_3_4b.safetensors' : 'qwen_3_4b_fp4_flux2.safetensors';
const DEFAULT_UNET_WEIGHT_DTYPE = 'default';

export const buildFlux2GenerateWorkflow = (params: {
  prompt: string;
  imageName?: string;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  seed: number;
  filenamePrefix: string;
}): ComfyWorkflow => {
  if (params.imageName) {
    return {
      outputNodeId: '17',
      prompt: {
        '1': {
          class_type: 'UNETLoader',
          inputs: {
            unet_name: FLUX2_UNET_NAME,
            weight_dtype: DEFAULT_UNET_WEIGHT_DTYPE,
          },
        },
        '2': {
          class_type: 'CLIPLoader',
          inputs: {
            clip_name: FLUX2_CLIP_NAME,
            type: 'flux2',
            device: 'default',
          },
        },
        '3': {
          class_type: 'VAELoader',
          inputs: {
            vae_name: 'flux2-vae.safetensors',
          },
        },
        '4': {
          class_type: 'LoadImage',
          inputs: {
            image: params.imageName,
            upload: 'image',
          },
        },
        '5': {
          class_type: 'ImageScale',
          inputs: {
            image: ['4', 0],
            upscale_method: 'lanczos',
            width: params.width,
            height: params.height,
            crop: 'disabled',
          },
        },
        '6': {
          class_type: 'VAEEncode',
          inputs: {
            pixels: ['5', 0],
            vae: ['3', 0],
          },
        },
        '7': {
          class_type: 'CLIPTextEncode',
          inputs: {
            text: params.prompt,
            clip: ['2', 0],
          },
        },
        '8': {
          class_type: 'FluxGuidance',
          inputs: {
            guidance: params.guidance,
            conditioning: ['7', 0],
          },
        },
        '9': {
          class_type: 'ReferenceLatent',
          inputs: {
            conditioning: ['8', 0],
            latent: ['6', 0],
          },
        },
        '10': {
          class_type: 'BasicGuider',
          inputs: {
            model: ['1', 0],
            conditioning: ['9', 0],
          },
        },
        '11': {
          class_type: 'RandomNoise',
          inputs: {
            noise_seed: params.seed,
          },
        },
        '12': {
          class_type: 'KSamplerSelect',
          inputs: {
            sampler_name: 'euler',
          },
        },
        '13': {
          class_type: 'Flux2Scheduler',
          inputs: {
            steps: params.steps,
            width: params.width,
            height: params.height,
          },
        },
        '14': {
          class_type: 'EmptyFlux2LatentImage',
          inputs: {
            width: params.width,
            height: params.height,
            batch_size: 1,
          },
        },
        '15': {
          class_type: 'SamplerCustomAdvanced',
          inputs: {
            noise: ['11', 0],
            guider: ['10', 0],
            sampler: ['12', 0],
            sigmas: ['13', 0],
            latent_image: ['14', 0],
          },
        },
        '16': {
          class_type: 'VAEDecode',
          inputs: {
            samples: ['15', 0],
            vae: ['3', 0],
          },
        },
        '17': {
          class_type: 'SaveImage',
          inputs: {
            filename_prefix: params.filenamePrefix,
            images: ['16', 0],
          },
        },
      },
    };
  }

  return {
    outputNodeId: '13',
    prompt: {
      '1': {
        class_type: 'UNETLoader',
        inputs: {
          unet_name: FLUX2_UNET_NAME,
          weight_dtype: DEFAULT_UNET_WEIGHT_DTYPE,
        },
      },
      '2': {
        class_type: 'CLIPLoader',
        inputs: {
          clip_name: FLUX2_CLIP_NAME,
          type: 'flux2',
          device: 'default',
        },
      },
      '3': {
        class_type: 'VAELoader',
        inputs: {
          vae_name: 'flux2-vae.safetensors',
        },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: {
          text: params.prompt,
          clip: ['2', 0],
        },
      },
      '5': {
        class_type: 'FluxGuidance',
        inputs: {
          guidance: params.guidance,
          conditioning: ['4', 0],
        },
      },
      '6': {
        class_type: 'BasicGuider',
        inputs: {
          model: ['1', 0],
          conditioning: ['5', 0],
        },
      },
      '7': {
        class_type: 'RandomNoise',
        inputs: {
          noise_seed: params.seed,
        },
      },
      '8': {
        class_type: 'KSamplerSelect',
        inputs: {
          sampler_name: 'euler',
        },
      },
      '9': {
        class_type: 'Flux2Scheduler',
        inputs: {
          steps: params.steps,
          width: params.width,
          height: params.height,
        },
      },
      '10': {
        class_type: 'EmptyFlux2LatentImage',
        inputs: {
          width: params.width,
          height: params.height,
          batch_size: 1,
        },
      },
      '11': {
        class_type: 'SamplerCustomAdvanced',
        inputs: {
          noise: ['7', 0],
          guider: ['6', 0],
          sampler: ['8', 0],
          sigmas: ['9', 0],
          latent_image: ['10', 0],
        },
      },
      '12': {
        class_type: 'VAEDecode',
        inputs: {
          samples: ['11', 0],
          vae: ['3', 0],
        },
      },
      '13': {
        class_type: 'SaveImage',
        inputs: {
          filename_prefix: params.filenamePrefix,
          images: ['12', 0],
        },
      },
    },
  };
};

export const buildFlux2InpaintWorkflow = (params: {
  prompt: string;
  imageName: string;
  maskName: string;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  seed: number;
  filenamePrefix: string;
}): ComfyWorkflow => ({
  outputNodeId: '25',
  prompt: {
    '1': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: FLUX2_UNET_NAME,
        weight_dtype: DEFAULT_UNET_WEIGHT_DTYPE,
      },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: FLUX2_CLIP_NAME,
        type: 'flux2',
        device: 'default',
      },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: 'flux2-vae.safetensors',
      },
    },
    '4': {
      class_type: 'LoadImage',
      inputs: {
        image: params.imageName,
        upload: 'image',
      },
    },
    '5': {
      class_type: 'ImageScale',
      inputs: {
        image: ['4', 0],
        upscale_method: 'lanczos',
        width: params.width,
        height: params.height,
        crop: 'disabled',
      },
    },
    '6': {
      class_type: 'VAEEncode',
      inputs: {
        pixels: ['5', 0],
        vae: ['3', 0],
      },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.prompt,
        clip: ['2', 0],
      },
    },
    '8': {
      class_type: 'FluxGuidance',
      inputs: {
        guidance: params.guidance,
        conditioning: ['7', 0],
      },
    },
    '9': {
      class_type: 'ReferenceLatent',
      inputs: {
        conditioning: ['8', 0],
        latent: ['6', 0],
      },
    },
    '10': {
      class_type: 'BasicGuider',
      inputs: {
        model: ['1', 0],
        conditioning: ['9', 0],
      },
    },
    '11': {
      class_type: 'RandomNoise',
      inputs: {
        noise_seed: params.seed,
      },
    },
    '12': {
      class_type: 'KSamplerSelect',
      inputs: {
        sampler_name: 'euler',
      },
    },
    '13': {
      class_type: 'Flux2Scheduler',
      inputs: {
        steps: params.steps,
        width: params.width,
        height: params.height,
      },
    },
    '14': {
      class_type: 'EmptyFlux2LatentImage',
      inputs: {
        width: params.width,
        height: params.height,
        batch_size: 1,
      },
    },
    '15': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['11', 0],
        guider: ['10', 0],
        sampler: ['12', 0],
        sigmas: ['13', 0],
        latent_image: ['14', 0],
      },
    },
    '16': {
      class_type: 'VAEDecode',
      inputs: {
        samples: ['15', 0],
        vae: ['3', 0],
      },
    },
    '17': {
      class_type: 'LoadImageMask',
      inputs: {
        image: params.maskName,
        channel: 'red',
      },
    },
    '18': {
      class_type: 'MaskToImage',
      inputs: {
        mask: ['17', 0],
      },
    },
    '19': {
      class_type: 'ImageScale',
      inputs: {
        image: ['18', 0],
        upscale_method: 'lanczos',
        width: params.width,
        height: params.height,
        crop: 'disabled',
      },
    },
    '20': {
      class_type: 'ImageToMask',
      inputs: {
        image: ['19', 0],
        channel: 'red',
      },
    },
    '21': {
      class_type: 'ImageCompositeMasked',
      inputs: {
        destination: ['5', 0],
        source: ['16', 0],
        x: 0,
        y: 0,
        resize_source: false,
        mask: ['20', 0],
      },
    },
    '25': {
      class_type: 'SaveImage',
      inputs: {
        filename_prefix: params.filenamePrefix,
        images: ['21', 0],
      },
    },
  },
});

export const buildFluxFillInpaintWorkflow = (params: {
  prompt: string;
  imageName: string;
  maskName: string;
  steps: number;
  guidance: number;
  seed: number;
  filenamePrefix: string;
}): ComfyWorkflow => ({
  outputNodeId: '9',
  prompt: {
    '31': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: 'black-forest-labs_FLUX.1-Fill-dev_flux1-fill-dev_fp8.safetensors',
        weight_dtype: 'default',
      },
    },
    '32': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: 'dev_vae.safetensors',
      },
    },
    '34': {
      class_type: 'DualCLIPLoader',
      inputs: {
        clip_name1: 'clip_l.safetensors',
        clip_name2: 't5xxl_fp8_e4m3fn.safetensors',
        type: 'flux',
      },
    },
    '1': {
      class_type: 'LoadImage',
      inputs: {
        image: params.imageName,
        upload: 'image',
      },
    },
    '2': {
      class_type: 'LoadImageMask',
      inputs: {
        image: params.maskName,
        channel: 'red',
      },
    },
    '23': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.prompt,
        clip: ['34', 0],
      },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: '',
        clip: ['34', 0],
      },
    },
    '26': {
      class_type: 'FluxGuidance',
      inputs: {
        guidance: params.guidance,
        conditioning: ['23', 0],
      },
    },
    '38': {
      class_type: 'InpaintModelConditioning',
      inputs: {
        noise_mask: false,
        positive: ['26', 0],
        negative: ['7', 0],
        vae: ['32', 0],
        pixels: ['1', 0],
        mask: ['2', 0],
      },
    },
    '39': {
      class_type: 'DifferentialDiffusion',
      inputs: {
        model: ['31', 0],
      },
    },
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: params.seed,
        steps: params.steps,
        cfg: 1.0,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1.0,
        model: ['39', 0],
        positive: ['38', 0],
        negative: ['38', 1],
        latent_image: ['38', 2],
      },
    },
    '8': {
      class_type: 'VAEDecode',
      inputs: {
        samples: ['3', 0],
        vae: ['32', 0],
      },
    },
    '9': {
      class_type: 'SaveImage',
      inputs: {
        filename_prefix: params.filenamePrefix,
        images: ['8', 0],
      },
    },
  },
});

export const buildImageScaleWorkflow = (params: {
  imageName: string;
  width: number;
  height: number;
  filenamePrefix: string;
}): ComfyWorkflow => ({
  outputNodeId: '3',
  prompt: {
    '1': {
      class_type: 'LoadImage',
      inputs: {
        image: params.imageName,
        upload: 'image',
      },
    },
    '2': {
      class_type: 'ImageScale',
      inputs: {
        image: ['1', 0],
        upscale_method: 'lanczos',
        width: params.width,
        height: params.height,
        crop: 'disabled',
      },
    },
    '3': {
      class_type: 'SaveImage',
      inputs: {
        filename_prefix: params.filenamePrefix,
        images: ['2', 0],
      },
    },
  },
});
