"""Dedicated, outbound-only RTX music worker. No managed desktop identity is used.
Run with the AuK environment's Python: worker.py --config worker-config.json.
The private key and config must be readable only by the Windows runtime user.
"""
import argparse, base64, hashlib, json, os, pathlib, subprocess, sys, tempfile, time, urllib.request, urllib.error, uuid
from datetime import datetime, timezone


def request(config, payload):
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    body = json.dumps(payload, separators=(',', ':')).encode()
    path = '/api/users/me/music/worker'
    timestamp = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    nonce = str(uuid.uuid4()); digest = hashlib.sha256(body).hexdigest()
    canonical = f'method=POST\npath={path}\ntimestamp={timestamp}\nnonce={nonce}\ndeviceId=allen-rtx-music\nbodySha256={digest}'
    key = serialization.load_pem_private_key(pathlib.Path(config['private_key']).read_bytes(), password=None)
    signature = base64.urlsafe_b64encode(key.sign(canonical.encode(), padding.PKCS1v15(), hashes.SHA256())).decode().rstrip('=')
    headers = {'user-agent': 'Aglit-Music-Worker/0.1 (+https://aglit.ai)', 'content-type': 'application/json', 'x-aglit-device-id': 'allen-rtx-music', 'x-aglit-request-timestamp': timestamp, 'x-aglit-request-nonce': nonce, 'x-aglit-signed-path': path, 'x-aglit-body-sha256': digest, 'x-aglit-signature-version': 'v1', 'x-aglit-signature-algorithm': 'RSA-SHA256', 'x-aglit-request-signature': signature}
    req = urllib.request.Request(config['origin'].rstrip('/') + path, data=body, headers=headers, method='POST')
    with urllib.request.urlopen(req, timeout=45) as r:
        return json.load(r)


def transcript(path):
    from faster_whisper import WhisperModel
    segments, _ = WhisperModel('small.en', device='cpu', compute_type='int8', cpu_threads=4).transcribe(str(path), beam_size=5, word_timestamps=True)
    return [{'start': s.start, 'end': s.end, 'text': s.text, 'words': [{'start': w.start, 'end': w.end, 'text': w.word, 'probability': w.probability} for w in s.words or []]} for s in segments]


def model_job(job_path):
    import numpy as np
    import soundfile as sf
    from scipy.signal import resample_poly
    from math import gcd
    payload = json.loads(pathlib.Path(job_path).read_text()); job = payload['request']; work = pathlib.Path(payload['work']); root = pathlib.Path(payload['auk_root'])
    source = work / 'input.wav'; audio, sr = sf.read(source, dtype='float32', always_2d=True)
    if not np.isfinite(audio).all() or not (0 < len(audio) / sr <= 300) or audio.shape[1] > 2 or not (8000 <= sr <= 96000):
        raise ValueError('Audio must be finite mono/stereo, 8–96 kHz, at most 5 minutes.')
    result = {'files': [], 'asset_ids': []}
    if job['action'] == 'transcribe_lyrics':
        result['transcript'] = transcript(source)
    else:
        subprocess.run([sys.executable, '-m', 'demucs.separate', '--two-stems=vocals', '-n', 'htdemucs', '--shifts', '1', '-d', 'cuda', '-o', str(work / 'stems'), str(source)], check=True, timeout=420)
        stems = work / 'stems' / 'htdemucs' / 'input'
        if job['action'] == 'separate':
            result['files'] = [str(stems / 'vocals.wav'), str(stems / 'no_vocals.wav')]
            result['labels'] = ['vocals', 'accompaniment']
        elif job['action'] == 'replace_lyrics':
            start, end = job['start_seconds'], job['end_seconds']
            if end > len(audio) / sr or end <= start or end - start > 12:
                raise ValueError('Edit bounds are outside audio or exceed 12 seconds.')
            vocals, vsr = sf.read(stems / 'vocals.wav', dtype='float32', always_2d=True)
            context_start = max(0, start - 1.75); context_end = min(len(audio) / sr, end + 3.5)
            crop_start, crop_end = int(context_start * vsr), int(context_end * vsr)
            crop = work / 'context.wav'; sf.write(crop, vocals[crop_start:crop_end], vsr, subtype='FLOAT')
            os.chdir(root)
            from auk.infer.infer_auk import AukInfer, save_audio
            engine = AukInfer('ckpts/AuK/config.yaml', 'ckpts/AuK/auk_base.safetensors', qwen_path='ckpts/Qwen2.5-Omni-3B', cpu_offload=True)
            instruction = f'Change "{job["original_text"]}" to "{job["replacement_text"]}" in the vocal recording.'
            generated, gsr = engine.generate([{'role': 'user', 'content': [{'type': 'text', 'text': instruction}, {'type': 'audio', 'audio': str(crop)}]}], seed=job.get('seed',123), nfe=32)
            gen_path = work / 'generated.wav'; save_audio(generated, gsr, str(gen_path))
            new, gsr = sf.read(gen_path, dtype='float32', always_2d=True)
            def resample(x, old):
                factor = gcd(sr, old); return resample_poly(x, sr // factor, old // factor, axis=0).astype('float32')
            old = resample(vocals, vsr); new = resample(new, gsr)
            cs = round(crop_start / vsr * sr); a, b = round(start * sr), round(end * sr)
            if a - cs < 0 or b - cs > len(new):
                raise ValueError('Generated audio is too short for edit; original was not modified.')
            if len(old) < b: raise ValueError('Separated vocal is too short.')
            replacement = new[a-cs:b-cs].mean(axis=1, keepdims=True)
            reference = old[a:b].mean(axis=1, keepdims=True)
            gain = np.clip(np.sqrt(np.mean(reference ** 2) + 1e-9) / np.sqrt(np.mean(replacement ** 2) + 1e-9), .3, 3.)
            replacement *= gain
            delta = replacement - old[a:b]
            mask = np.ones((b-a,1), dtype='float32'); fade = min(round(.06*sr), (b-a)//2)
            mask[:fade,0] = np.linspace(0,1,fade); mask[-fade:,0] = np.linspace(1,0,fade)
            output = audio.copy(); output[a:b] += delta * mask
            out = work / 'edited.wav'; sf.write(out,output,sr,subtype='FLOAT')
            error = max(float(np.max(np.abs(output[:a]-audio[:a]))) if a else 0., float(np.max(np.abs(output[b:]-audio[b:]))) if b<len(audio) else 0.)
            result.update(files=[str(out),str(gen_path)],labels=['edited_original','generated_vocal'],preservation={'start_sample':a,'end_sample':b,'sample_rate':sr,'outside_max_abs_error':error,'format':'WAV FLOAT'},transcript=transcript(gen_path),requires_listening_review=True)
        else: raise ValueError('Unsupported action')
    (work / 'result.json').write_text(json.dumps(result))


def kill_owned(process):
    if process.poll() is None:
        if os.name == 'nt': subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else: process.kill()
        process.wait(timeout=15)


def execute(config, claim):
    job, token = claim['job'], claim['lease_token']; scope = {'job_id':job['job_id'],'lease_token':token}
    with tempfile.TemporaryDirectory(prefix='aglit-music-') as tmp:
        work=pathlib.Path(tmp)
        source=None;fmt=None
        if job['request']['action'] != 'generate_song':
            asset=request(config,{'action':'get_asset',**scope,'asset_id':job['request']['asset_id']})
            fmt=asset.get('format','wav');source=work/('input.'+{'midi':'mid'}.get(fmt,fmt))
            source.write_bytes(base64.b64decode(asset.get('audio_base64') or asset['data_base64'],validate=True))
        payload=work/'job.json';payload.write_text(json.dumps({'request':job['request'],'work':tmp,'auk_root':config['auk_root'],'source':str(source) if source else None,'format':fmt,'audiveris':config.get('audiveris'),'yue2_root':config.get('yue2_root')}))
        with open(work/'model.log','wb') as log:
            score_job=job['request']['action'] in ('transcribe_notes','transcribe_score','render_score')
            command=[config['score_python'],str(pathlib.Path(__file__).with_name('score.py')),str(payload)] if score_job else [sys.executable,__file__,'--model-job',str(payload)]
            if job['request']['action']=='generate_song':
                command=[config['yue2_python'],str(pathlib.Path(__file__).with_name('generate.py')),str(payload)]
            process=subprocess.Popen(command,stdout=log,stderr=subprocess.STDOUT,cwd=config['auk_root'])
            started=time.monotonic()
            try:
                while process.poll() is None:
                    time.sleep(5)
                    if time.monotonic()-started>600: raise TimeoutError('Model job exceeded ten minutes')
                    # A failed renewal (including cancellation) fences and stops only this job.
                    request(config,{'action':'heartbeat',**scope})
                if process.returncode:
                    # Model logs may contain local paths; report a bounded diagnostic, never config/key.
                    tail=(work/'model.log').read_text(errors='replace')[-1500:]
                    raise RuntimeError('Model failed: '+tail)
                result=json.loads((work/'result.json').read_text());files=result.pop('files');result['asset_ids']=[]
                formats=result.pop('formats',['wav']*len(files))
                for f,fmt in zip(files,formats):
                    data=pathlib.Path(f).read_bytes()
                    if len(data)>30*1024*1024: raise ValueError('Output exceeds 30 MB asset limit')
                    uploaded=request(config,{'action':'put_asset',**scope,**({'audio_base64':base64.b64encode(data).decode()} if fmt=='wav' else {'format':fmt,'data_base64':base64.b64encode(data).decode()})});result['asset_ids'].append(uploaded['asset_id'])
                request(config,{'action':'complete',**scope,'result':result})
            except Exception as e:
                kill_owned(process)
                try: request(config,{'action':'fail',**scope,'error':str(e)[-1800:]})
                except Exception: pass  # Cancelled or expired attempts may not mutate the job.
                print('Job stopped:',job['job_id'],type(e).__name__,flush=True)
            finally: kill_owned(process)


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config');parser.add_argument('--once',action='store_true');parser.add_argument('--model-job');args=parser.parse_args()
    if args.model_job: return model_job(args.model_job)
    config=json.loads(pathlib.Path(args.config).read_text(encoding='utf-8-sig'))
    if not config['origin'].startswith('https://'): raise ValueError('HTTPS required')
    from asset_store import start_asset_server
    server, stop = start_asset_server(config)
    try:
        while True:
            try:
                claim=request(config,{'action':'claim'})
                if claim.get('job'): execute(config,claim)
            except Exception as e: print('Music poll failed:',type(e).__name__,flush=True)
            if args.once: break
            time.sleep(10)
    finally:
        stop.set()
        server.shutdown()
        server.server_close()

if __name__=='__main__': main()
