"""Task-owned private MLX server; its generated bearer key arrives over SSH stdin."""
import json,runpy,sys,os,pathlib,subprocess,threading,signal
import mlx.core as mx
from memory_sampler import MemorySampler
config=json.loads(sys.stdin.readline())
max_kv_size=config.get('max_kv_size',24576)
kv_bits=config.get('kv_bits')
if max_kv_size not in (24576,36864) or kv_bits not in (None,4):
 raise ValueError('Unqualified experimental cache configuration')
if config.get('weight_patch'):
 os.environ.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1')
 from huggingface_hub import try_to_load_from_cache
 from mlx_vlm.server import generation
 from weight_patch import apply_weight_patch
 cached=try_to_load_from_cache(config['model'],'config.json')
 if not isinstance(cached,str):raise ValueError('Patched server requires the cached base model')
 base=pathlib.Path(cached).parent
 original_load=generation.load
 def load_patched(model_path,adapter_path=None,**kwargs):
  if model_path not in (config['model'],str(base)) or adapter_path is not None:
   raise ValueError('Patched server accepts only its pinned base without adapters')
  model,processor=original_load(str(base),**kwargs)
  report=apply_weight_patch(model,base,pathlib.Path(config['weight_patch']))
  receipt=pathlib.Path(config['pid_file']).with_suffix('.weight-patch.json')
  receipt.write_text(json.dumps(report,indent=2))
  return model,processor
 generation.load=load_patched
if config.get('prefix_cache'):
 os.environ.update(APC_ENABLED='1',APC_DISK_ENABLED='0',APC_MEMORY_MAX_GB='0.25',APC_CHECKPOINT_ENTRIES='2')
else:
 os.environ.update(APC_ENABLED='0',APC_DISK_ENABLED='0')
marker=pathlib.Path(config['pid_file'])
if marker.parent!=pathlib.Path('/Users/aglit/Experiments/kimi-compression-20261102'):raise ValueError('Invalid marker directory')
marker.write_text(json.dumps({'pid':os.getpid(),'started':subprocess.check_output(['ps','-p',str(os.getpid()),'-o','lstart='],text=True).strip()}))
timer=threading.Timer(config['seconds'],lambda:os.kill(os.getpid(),signal.SIGTERM));timer.daemon=True;timer.start()
sampler=MemorySampler(marker.with_suffix('.memory.jsonl'),max_samples=min(100000,max(2,int(config['seconds']/5)+3))).start()
def terminate(*_):raise SystemExit(0)
# Uvicorn restores and replays this handler after graceful shutdown.
signal.signal(signal.SIGTERM,terminate)
mx.set_memory_limit(8*2**30)
mx.set_cache_limit(256*2**20)
# MLX-VLM's --model means preload, not the catalog's default model. Requests
# already supply the pinned model ID; discover its cached metadata without
# allocating weights during browser/approval setup.
os.environ.pop('MLX_VLM_PRELOAD_MODEL',None)
os.environ.pop('MLX_VLM_PRELOAD_ADAPTER',None)
sys.argv=['mlx_vlm.server','--host','127.0.0.1','--port',str(config['port']),
 '--api-key',config['api_key'],'--max-num-seqs','1',
 '--max-pixels','524288','--max-kv-size',str(max_kv_size),'--prefill-step-size','512','--max-tokens','1024',
 '--vision-cache-size','2','--log-level','WARNING']
if kv_bits is not None:sys.argv+=['--kv-bits',str(kv_bits),'--kv-group-size','64','--quantized-kv-start','0']
try:runpy.run_module('mlx_vlm.server',run_name='__main__')
finally:
 timer.cancel()
 try:sampler.stop()
 finally:marker.unlink(missing_ok=True)
