"""Run MLX and the genuine isolated Aglit source entry without copying credentials."""
import argparse,json,os,pathlib,secrets,signal,socket,subprocess,time,urllib.request,urllib.error,shlex
p=argparse.ArgumentParser();p.add_argument('--repository',required=True);p.add_argument('--output',required=True)
p.add_argument('--runtime-root',required=True);p.add_argument('--profile',required=True);p.add_argument('--seconds',type=int,default=1800);a=p.parse_args()
repo=pathlib.Path(a.repository).resolve();out=pathlib.Path(a.output).resolve();out.mkdir(parents=True,exist_ok=True)
profile=pathlib.Path(a.profile).resolve();profile.mkdir(parents=True,exist_ok=True,mode=0o700)
if '(Dev)' not in profile.name or profile.stat().st_uid!=os.getuid() or profile.stat().st_mode&0o077:raise ValueError('A private owned development profile is required')
for port in [55217,8127]:
 with socket.socket() as sock:
  if sock.connect_ex(('127.0.0.1',port))==0:raise RuntimeError(f'Port {port} already has an owner')
runtime=pathlib.Path(a.runtime_root).resolve()
if not (runtime/'dist-electron').is_dir() or not (runtime/'node_modules').is_dir():raise ValueError('Existing runtime resources are required')
key=secrets.token_hex(32);children=[];logs=[]
marker=f'/Users/aglit/Experiments/kimi-compression-20261102/mlx-server-{os.getpid()}.json'
def cleanup(*_):
 code="""import json,sys,pathlib,subprocess,os,signal
p=pathlib.Path(json.load(sys.stdin)['pid_file'])
if p.exists():
 d=json.loads(p.read_text());pid=d['pid']
 started=subprocess.run(['ps','-p',str(pid),'-o','lstart='],capture_output=True,text=True).stdout.strip()
 cmd=subprocess.run(['ps','-p',str(pid),'-o','command='],capture_output=True,text=True).stdout.strip()
 if started==d['started'] and cmd.endswith('/serve_mlx.py') and '/kimi-compression-20261102/venv/bin/python' in cmd:os.kill(pid,signal.SIGTERM)
"""
 try:subprocess.run(['ssh','-o','BatchMode=yes','-o','ConnectTimeout=5','allen@aglit.ai','python3 -c '+shlex.quote(code)],input=json.dumps({'pid_file':marker}),text=True,capture_output=True,timeout=10)
 except (OSError,subprocess.TimeoutExpired):pass
 for child in reversed(children):
  if child.poll() is None:
   try:os.killpg(child.pid,signal.SIGTERM)
   except ProcessLookupError:pass
 for child in reversed(children):
  try:child.wait(timeout=12)
  except subprocess.TimeoutExpired:
   try:os.killpg(child.pid,signal.SIGKILL)
   except ProcessLookupError:pass
 for log in logs:log.close()
for sig in [signal.SIGTERM,signal.SIGINT]:signal.signal(sig,lambda *_:(_ for _ in ()).throw(KeyboardInterrupt()))
try:
 log=(out/'mlx-server.log').open('w');logs.append(log)
 ssh=subprocess.Popen(['ssh','-o','BatchMode=yes','-o','ExitOnForwardFailure=yes','-L','127.0.0.1:8127:127.0.0.1:8127','allen@aglit.ai','/Users/aglit/Experiments/kimi-compression-20261102/venv/bin/python','/Users/aglit/Experiments/kimi-compression-20261102/serve_mlx.py'],stdin=subprocess.PIPE,stdout=log,stderr=log,text=True,start_new_session=True);children.append(ssh)
 ssh.stdin.write(json.dumps({'api_key':key,'model':'mlx-community/Qwen3.5-9B-4bit','port':8127,'pid_file':marker,'seconds':a.seconds+180})+'\n');ssh.stdin.close()
 ready=False
 for _ in range(90):
  if ssh.poll() is not None:raise RuntimeError('MLX SSH worker exited; inspect mlx-server.log')
  try:
   req=urllib.request.Request('http://127.0.0.1:8127/v1/models',headers={'Authorization':'Bearer '+key})
   with urllib.request.urlopen(req,timeout=2) as response:catalog=json.load(response)
   if any(x.get('id')=='mlx-community/Qwen3.5-9B-4bit' for x in catalog.get('data',[])):ready=True;break
  except (OSError,ValueError):time.sleep(1)
 if not ready:raise RuntimeError('MLX model catalog did not become ready')
 try:
  urllib.request.urlopen('http://127.0.0.1:8127/v1/models',timeout=3)
  raise RuntimeError('MLX endpoint unexpectedly accepted missing credentials')
 except urllib.error.HTTPError as error:
  if error.code not in [401,403]:raise
 env=dict(os.environ)
 for name in ['AGLIT_SDK_IPC_DIR','AGLIT_SDK_IPC_CONFIG_PATH','AGLIT_API_SDK_IPC_DIR','AGLIT_API_SDK_IPC_CONFIG_PATH','AGLIT_MANAGED_RUNTIME','AGLIT_LOCAL_GUEST','AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER']:env.pop(name,None)
 env.update(AGLIT_RUNTIME_ROOT=str(runtime),AGLIT_DEV_USER_DATA_PATH=str(profile),AGLIT_DEV_ELECTRON_USER_DATA_PATH=str(profile),AGLIT_DEV_ELECTRON_ENABLED='0',SERVER_HOST='127.0.0.1',AGLIT_API_SDK_USE_XPC='0',AGLIT_LOCAL_MODEL_PROXY_BASE_URL='http://127.0.0.1:8127/v1',AGLIT_PROXY_DUMMY_TOKEN=key)
 log=(out/'source-api.log').open('w');logs.append(log)
 api=subprocess.Popen(['pnpm','run','dev:api'],cwd=repo/'packages/desktop-app',env=env,stdout=log,stderr=log,start_new_session=True);children.append(api)
 (out/'owned-processes.json').write_text(json.dumps({'controller_pid':os.getpid(),'ssh_pid':ssh.pid,'api_parent_pid':api.pid,'profile':str(profile),'model':'mlx-community/Qwen3.5-9B-4bit','expires_in_seconds':a.seconds},indent=2))
 print('Authenticated loopback MLX catalog ready; genuine isolated Aglit source API starting.',flush=True)
 end=time.monotonic()+a.seconds
 while time.monotonic()<end:
  if api.poll() is not None or ssh.poll() is not None:raise RuntimeError('An owned worker exited')
  time.sleep(1)
except KeyboardInterrupt:pass
finally:cleanup()
