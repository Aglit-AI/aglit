"""Task-owned private MLX server; its generated bearer key arrives over SSH stdin."""
import json,runpy,sys,os,pathlib,subprocess,threading,signal
import mlx.core as mx
config=json.loads(sys.stdin.readline())
marker=pathlib.Path(config['pid_file'])
if marker.parent!=pathlib.Path('/Users/aglit/Experiments/kimi-compression-20261102'):raise ValueError('Invalid marker directory')
marker.write_text(json.dumps({'pid':os.getpid(),'started':subprocess.check_output(['ps','-p',str(os.getpid()),'-o','lstart='],text=True).strip()}))
timer=threading.Timer(config['seconds'],lambda:os.kill(os.getpid(),signal.SIGTERM));timer.daemon=True;timer.start()
mx.set_memory_limit(8*2**30)
mx.set_cache_limit(256*2**20)
sys.argv=['mlx_vlm.server','--host','127.0.0.1','--port',str(config['port']),
 '--model',config['model'],'--api-key',config['api_key'],'--max-num-seqs','1',
 '--max-pixels','524288','--max-kv-size','4096','--max-tokens','1024',
 '--vision-cache-size','2','--log-level','WARNING']
try:runpy.run_module('mlx_vlm.server',run_name='__main__')
finally:
 timer.cancel();marker.unlink(missing_ok=True)
