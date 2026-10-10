"""YuE2 generation in its separate installed Python environment; no hosted provider."""
import json, os, pathlib, sys


def main():
    import numpy as np
    import soundfile as sf
    from yue2 import YuE2Pipeline
    payload = json.loads(pathlib.Path(sys.argv[1]).read_text())
    job = payload['request']; work = pathlib.Path(payload['work'])
    root = pathlib.Path(payload['yue2_root']); os.chdir(root)
    kwargs = dict(style=job['prompt'], lyrics=job['lyrics'], seed=job.get('seed', 123),
                  cot='melody' if job.get('abc') else 'full',
                  semantic_sampling={'max_tokens': job.get('max_tokens', 1024)})
    if job.get('abc'): kwargs['abc'] = job['abc']
    with YuE2Pipeline.from_pretrained(str(root/'models/YuE2-3B'), vae=str(root/'models/YuE2-Vae'),
                                     local_files_only=True, device='cuda', memory_budget_gib=12,
                                     backend='torch-eager', offload_ar=True) as pipe:
        song = pipe(**kwargs)
        output = work/'generated.wav'; song.save(str(output))
        samples, sr = sf.read(output, dtype='float32', always_2d=True)
        if not np.isfinite(samples).all() or not 0 < len(samples)/sr <= 300 or samples.shape[1] > 2:
            raise ValueError('YuE2 output is invalid or exceeds five minutes')
        # PCM16 keeps private assets within 30 MB for the bounded token budget.
        sf.write(output, samples, sr, subtype='PCM_16')
        result = dict(files=[str(output)], labels=['generated_song'], provider='YuE2',
                      model='YuE2-3B', seed=kwargs['seed'], truncated=song.truncated,
                      duration_seconds=len(samples)/sr, sample_rate=sr, requires_listening_review=True)
        (work/'result.json').write_text(json.dumps(result))


if __name__ == '__main__': main()
