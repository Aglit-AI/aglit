"""Run MLX and the genuine isolated Aglit source entry without copying credentials."""
import argparse,json,os,pathlib,secrets,signal,socket,subprocess,time,urllib.request,urllib.error,shlex,http.server,http.client,threading,hmac,re
from responses_namespace import NamespaceTranslation
from probe_responses import run_protocol_probes
from probe_codex_tools import run_codex_tool_probe
from tool_schema_budget import tool_schema_budget
p=argparse.ArgumentParser();p.add_argument('--repository',required=True);p.add_argument('--output',required=True)
p.add_argument('--weight-patch',help='Existing task-owned patch directory on Mike')
p.add_argument('--native-plugin-source',help='Existing public native plugin source-home; never an authentication/profile copy')
p.add_argument('--vite',action='store_true',help='Own the existing source renderer dev server alongside the private API')
p.add_argument('--local-model',action='store_true',help='Run the existing Mike model worker locally, without an SSH forward')
p.add_argument('--tool-description-limit',type=int,choices=range(513),help='Experimental tool documentation character budget; executable schemas remain unchanged')
p.add_argument('--max-kv-size',type=int,choices=(24576,36864),default=24576)
p.add_argument('--kv-bits',type=int,choices=(4,),help='Experimental uniform KV-cache quantization')
p.add_argument('--runtime-root',required=True);p.add_argument('--profile',required=True);p.add_argument('--seconds',type=int,default=1800)
p.add_argument('--electron-entry');p.add_argument('--electron-executable');p.add_argument('--computer-use-helper');p.add_argument('--probe-only',action='store_true');p.add_argument('--namespace-probe',action='store_true');p.add_argument('--codex-tool-probe',action='store_true');p.add_argument('--disable-thinking',action='store_true');p.add_argument('--prefix-cache',action='store_true');a=p.parse_args()
repo=pathlib.Path(a.repository).resolve();out=pathlib.Path(a.output).resolve();out.mkdir(parents=True,exist_ok=True)
if a.weight_patch and (pathlib.PurePosixPath(a.weight_patch).parent!=pathlib.PurePosixPath('/Users/aglit/Experiments/kimi-compression-20261102') or '..' in pathlib.PurePosixPath(a.weight_patch).parts):raise ValueError('Task-owned remote weight patch required')
if a.native_plugin_source:
 native_source=pathlib.Path(a.native_plugin_source).resolve(strict=True)
 if not (native_source/'.tmp/bundled-marketplaces/openai-bundled').is_dir():raise ValueError('Existing native marketplace assets required')
 os.environ['AGLIT_CODEX_NATIVE_PLUGIN_SOURCE']=str(native_source)
(out/'model-candidate.json').write_text(json.dumps({'model':'mlx-community/Qwen3.5-9B-4bit','weight_patch':a.weight_patch,'max_kv_size':a.max_kv_size,'kv_bits':a.kv_bits,'tool_description_limit':a.tool_description_limit},indent=2))
profile=pathlib.Path(a.profile).resolve();profile.mkdir(parents=True,exist_ok=True,mode=0o700)
headed=bool(a.electron_entry)
if a.vite and not headed:raise ValueError('Source renderer requires the headed private runtime')
if headed and (profile.name!='profile' or profile.parent.name!='Aglit Computer Use' or not a.electron_executable or not a.computer_use_helper):raise ValueError('Headed source requires its canonical isolated profile and existing artifacts')
if (not headed and '(Dev)' not in profile.name) or profile.stat().st_uid!=os.getuid() or profile.stat().st_mode&0o077:raise ValueError('A private owned development profile is required')
for port in [55217,8127,8128]:
 with socket.socket() as sock:
  if sock.connect_ex(('127.0.0.1',port))==0:raise RuntimeError(f'Port {port} already has an owner')
runtime=pathlib.Path(a.runtime_root).resolve()
if not (runtime/'dist-electron').is_dir() or not (runtime/'node_modules').is_dir():raise ValueError('Existing runtime resources are required')
key=secrets.token_hex(32);children=[];logs=[]
marker=f'/Users/aglit/Experiments/kimi-compression-20261102/mlx-server-{os.getpid()}.json'
stop_proxy=threading.Event();proxy=None
def worker_python_command(code):
 if a.local_model:return ['/Users/aglit/Experiments/kimi-compression-20261102/venv/bin/python','-c',code]
 return ['ssh','-o','BatchMode=yes','-o','ConnectTimeout=5','allen@aglit.ai','python3 -c '+shlex.quote(code)]
def cache_snapshot(name):
 if not a.prefix_cache:return
 try:
  req=urllib.request.Request('http://127.0.0.1:8127/v1/cache/stats',headers={'Authorization':'Bearer '+key})
  with urllib.request.urlopen(req,timeout=3) as response:value=json.load(response)
  (out/name).write_text(json.dumps(value,indent=2))
 except (OSError,ValueError):pass
def cleanup(*_):
 cache_snapshot('cache-after.json')
 stop_proxy.set()
 if proxy:proxy.shutdown();proxy.server_close()
 code="""import json,sys,pathlib,subprocess,os,signal
p=pathlib.Path(json.load(sys.stdin)['pid_file'])
if p.exists():
 d=json.loads(p.read_text());pid=d['pid']
 started=subprocess.run(['ps','-p',str(pid),'-o','lstart='],capture_output=True,text=True).stdout.strip()
 cmd=subprocess.run(['ps','-p',str(pid),'-o','command='],capture_output=True,text=True).stdout.strip()
 if started==d['started'] and cmd.endswith('/serve_mlx.py') and '/kimi-compression-20261102/venv/bin/python' in cmd:os.kill(pid,signal.SIGTERM)
"""
 try:subprocess.run(worker_python_command(code),input=json.dumps({'pid_file':marker}),text=True,capture_output=True,timeout=10)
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
 try:
  code="import json,sys,pathlib; p=pathlib.Path(json.load(sys.stdin)['pid_file']).with_suffix('.memory.jsonl'); print(p.read_text() if p.exists() else '',end='')"
  captured=subprocess.run(worker_python_command(code),input=json.dumps({'pid_file':marker}),text=True,capture_output=True,timeout=10)
  if captured.returncode==0 and captured.stdout:(out/'mlx-memory.jsonl').write_text(captured.stdout)
  if a.weight_patch:
   code="import json,sys,pathlib; p=pathlib.Path(json.load(sys.stdin)['pid_file']).with_suffix('.weight-patch.json'); print(p.read_text() if p.exists() else '',end='')"
   captured=subprocess.run(worker_python_command(code),input=json.dumps({'pid_file':marker}),text=True,capture_output=True,timeout=10)
   if captured.returncode==0 and captured.stdout:(out/'weight-patch-load.json').write_text(captured.stdout)
 except (OSError,subprocess.TimeoutExpired):pass
 for log in logs:log.close()
for sig in [signal.SIGTERM,signal.SIGINT]:signal.signal(sig,lambda *_:(_ for _ in ()).throw(KeyboardInterrupt()))
try:
 log=(out/'mlx-server.log').open('w');logs.append(log)
 model_command=['/Users/aglit/Experiments/kimi-compression-20261102/venv/bin/python','/Users/aglit/Experiments/kimi-compression-20261102/serve_mlx.py'] if a.local_model else ['ssh','-o','BatchMode=yes','-o','ExitOnForwardFailure=yes','-L','127.0.0.1:8127:127.0.0.1:8127','allen@aglit.ai','/Users/aglit/Experiments/kimi-compression-20261102/venv/bin/python','/Users/aglit/Experiments/kimi-compression-20261102/serve_mlx.py']
 ssh=subprocess.Popen(model_command,stdin=subprocess.PIPE,stdout=log,stderr=log,text=True,start_new_session=True);children.append(ssh)
 ssh.stdin.write(json.dumps({'api_key':key,'model':'mlx-community/Qwen3.5-9B-4bit','port':8127,'pid_file':marker,'seconds':a.seconds+180,'prefix_cache':a.prefix_cache,'weight_patch':a.weight_patch,'max_kv_size':a.max_kv_size,'kv_bits':a.kv_bits})+'\n');ssh.stdin.close()
 ready=False
 for _ in range(90):
  if ssh.poll() is not None:raise RuntimeError('MLX model worker exited; inspect mlx-server.log')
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
 cache_snapshot('cache-before.json')
 class Proxy(http.server.BaseHTTPRequestHandler):
  def log_message(self,*_):pass
  def dispatch(self):
   if not hmac.compare_digest(self.headers.get('Authorization',''),'Bearer '+key):self.send_error(401);return
   route=self.path
   allowed_get=route=='/v1/models' or re.fullmatch(r'/v1/responses/[A-Za-z0-9_-]{1,160}(?:/input_items)?',route)
   if (self.command=='GET' and not allowed_get) or (self.command=='POST' and route not in ['/v1/responses','/v1/responses/input_tokens','/v1/responses/compact']):self.send_error(404);return
   size=int(self.headers.get('Content-Length','0'))
   if size>4*1048576:self.send_error(413);return
   body=self.rfile.read(size) if size else None
   translation=None
   if self.command=='POST':
    try:
     request=json.loads(body)
     requested=request.get('model')
     if requested not in [None,'mlx-community/Qwen3.5-9B-4bit'] or (route=='/v1/responses' and requested is None):self.send_error(400,'Model not in this private catalog');return
    except (ValueError,AttributeError):self.send_error(400);return
   if self.command=='POST':
    compact_tools,tool_budget=tool_schema_budget(request.get('tools',[]),a.tool_description_limit)
    if 'tools' in request:request['tools']=compact_tools
    with (out/'tool-schema-budget.jsonl').open('a') as f:f.write(json.dumps(tool_budget)+'\n')
    metrics={'path':route,'model':request.get('model'),'instructions_chars':len(request.get('instructions') or ''),'input_chars':len(json.dumps(request.get('input',[]))),'tools_chars':len(json.dumps(request.get('tools',[]))),'tool_types':[x.get('type') for x in request.get('tools',[])],'max_output_tokens':request.get('max_output_tokens'),'requested_reasoning':request.get('reasoning'),'requested_enable_thinking':request.get('enable_thinking'),'nonthinking_candidate':a.disable_thinking}
    with (out/'request-metrics.jsonl').open('a') as f:f.write(json.dumps(metrics)+'\n')
    if a.probe_only:
     # This mode sends only the authored smoke prompt from an empty task home.
     (out/'last-probe-request.json').write_text(json.dumps(request,indent=2))
    if route in ['/v1/responses','/v1/responses/input_tokens']:
     try:
      translation=NamespaceTranslation(request)
      if a.disable_thinking:
       reasoning=request.get('reasoning') or {}
       if request.get('enable_thinking') is True or (isinstance(reasoning,dict) and reasoning.get('effort') not in [None,'none']):raise ValueError('Requested reasoning conflicts with the explicit nonthinking candidate')
       translation.request['enable_thinking']=False
      body=json.dumps(translation.request).encode()
     except (ValueError,TypeError,AttributeError) as error:self.send_error(400,str(error));return
   conn=http.client.HTTPConnection('127.0.0.1',8127,timeout=600)
   try:
    conn.request(self.command,route,body=body,headers={'Authorization':'Bearer '+key,'Content-Type':'application/json','Accept':self.headers.get('Accept','application/json')})
    upstream=conn.getresponse()
    if route=='/v1/models' and upstream.status==200:
     data=json.loads(upstream.read());items=[entry for entry in data.get('data',[]) if entry.get('id')=='mlx-community/Qwen3.5-9B-4bit']
     for entry in items:entry['owned_by']='custom'
     payload=json.dumps({'object':'list','default_model':items[0]['id'] if items else None,'data':items}).encode()
     self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload)
    else:
     self.send_response(upstream.status);self.send_header('Content-Type',upstream.getheader('Content-Type','application/json'));self.end_headers()
     if translation and upstream.status==200 and 'text/event-stream' in upstream.getheader('Content-Type',''):
      while not stop_proxy.is_set():
       line=upstream.readline()
       if not line:break
       if line.startswith(b'data: ') and line[6:].strip()!=b'[DONE]':
        event=translation.decode(json.loads(line[6:]))
        if event.get('type') in ['response.completed','response.failed','response.incomplete']:
         response=event.get('response') or {}
         completion={'response_id':response.get('id'),'status':response.get('status'),'output_types':[item.get('type') for item in response.get('output',[])],'usage':response.get('usage'),'timings':event.get('timings') or response.get('timings'),'nonthinking_candidate':a.disable_thinking}
         with (out/'completion-metrics.jsonl').open('a') as f:f.write(json.dumps(completion)+'\n')
        line=b'data: '+json.dumps(event,separators=(',',':')).encode()+b'\n'
       self.wfile.write(line);self.wfile.flush()
     elif translation and upstream.status==200:
      self.wfile.write(json.dumps(translation.decode(json.loads(upstream.read()))).encode())
     else:
      while not stop_proxy.is_set():
       chunk=upstream.read1(65536)
       if not chunk:break
       self.wfile.write(chunk);self.wfile.flush()
   except (OSError,ValueError):self.close_connection=True
   finally:conn.close()
  do_GET=dispatch
  do_POST=dispatch
 proxy=http.server.ThreadingHTTPServer(('127.0.0.1',8128),Proxy);proxy.daemon_threads=True
 threading.Thread(target=proxy.serve_forever,daemon=True).start()
 if a.probe_only:
  # A bounded protocol check, without starting an API or granting tool authority.
  run_protocol_probes('http://127.0.0.1:8128/v1',key,out,a.namespace_probe)
  print('Responses protocol probes completed.',flush=True)
  cli=runtime/'node_modules/@openai/codex/bin/codex.js'
  if a.codex_tool_probe:
   run_codex_tool_probe(cli,key,'http://127.0.0.1:8128/v1',out,children,logs)
   print('Actual Codex app-server namespaced tool loop verified.',flush=True)
   raise SystemExit(0)
  home=out/'codex-probe-home';home.mkdir(mode=0o700,exist_ok=True)
  probe_env=dict(os.environ,CODEX_HOME=str(home),AGLIT_MODEL_TEST_KEY=key)
  command=[str(cli),'exec','--skip-git-repo-check','--ephemeral','--sandbox','read-only','-c','features.shell_tool=false','-c','features.unified_exec=false','-c','features.browser_use=false','-c','features.browser_use_external=false','-c','features.in_app_browser=false','-c','features.plugins=false','-c','features.remote_plugin=false','-c','web_search="disabled"','--model','mlx-community/Qwen3.5-9B-4bit','-c','model_provider="model_connection"','-c','model_providers.model_connection.name="Model connection"','-c','model_providers.model_connection.base_url="http://127.0.0.1:8128/v1"','-c','model_providers.model_connection.wire_api="responses"','-c','model_providers.model_connection.env_key="AGLIT_MODEL_TEST_KEY"','-c','model_providers.model_connection.requires_openai_auth=false','--output-last-message',str(out/'codex-probe-reply.txt'),'Reply exactly AGLIT_HARNESS_OK']
  log=(out/'codex-probe.log').open('w');logs.append(log)
  child=subprocess.Popen(command,cwd=home,env=probe_env,stdout=log,stderr=log,start_new_session=True);children.append(child)
  try:code=child.wait(timeout=120)
  except subprocess.TimeoutExpired:raise TimeoutError('Bounded Codex transport probe exceeded 120 seconds')
  reply=(out/'codex-probe-reply.txt').read_text() if (out/'codex-probe-reply.txt').exists() else ''
  (out/'codex-probe-result.json').write_text(json.dumps({'exit_code':code,'reply':reply,'exact':reply.strip()=='AGLIT_HARNESS_OK','tool_features_requested_disabled':True,'tool_actions_exercised':False},indent=2))
  if code or reply.strip()!='AGLIT_HARNESS_OK':raise RuntimeError('Codex transport reply was not verified')
  print('Actual Codex transport reply verified (no tool actions exercised).',flush=True)
  raise SystemExit(0)
 env=dict(os.environ)
 for name in ['AGLIT_SDK_IPC_DIR','AGLIT_SDK_IPC_CONFIG_PATH','AGLIT_API_SDK_IPC_DIR','AGLIT_API_SDK_IPC_CONFIG_PATH','AGLIT_SUPERVISED_GENERATION','AGLIT_MANAGED_RUNTIME','AGLIT_MANAGED_DEVICE','AGLIT_MANAGED_DEVICE_ID','AGLIT_REMOTE_ACCESS_DEVICE_ID','AGLIT_LOCAL_GUEST','AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER']:env.pop(name,None)
 env.update(AGLIT_SDK_IPC_DIR=str(profile/'ipc'),AGLIT_API_SDK_IPC_DIR=str(profile/'ipc'),AGLIT_SDK_IPC_CONFIG_PATH=str(profile/'ipc/sdk-ipc.json'),AGLIT_API_SDK_IPC_CONFIG_PATH=str(profile/'ipc/sdk-ipc.json'),AGLIT_API_HMR_DISABLE_WATCH='1',AGLIT_RUNTIME_ROOT=str(runtime),AGLIT_DEV_USER_DATA_PATH=str(profile),AGLIT_DEV_ELECTRON_USER_DATA_PATH=str(profile),AGLIT_DEV_ELECTRON_ENABLED='0',SERVER_HOST='127.0.0.1',AGLIT_API_SDK_USE_XPC='0',AGLIT_LOCAL_MODEL_PROXY_BASE_URL='http://127.0.0.1:8128/v1',AGLIT_PROXY_DUMMY_TOKEN=key)
 log=(out/'source-api.log').open('w');logs.append(log)
 if a.vite:
  vite=repo/'node_modules/vite/bin/vite.js'
  if not vite.is_file():raise ValueError('Existing Vite dependency required; no bootstrap/build fallback')
  with socket.socket() as sock:
   if sock.connect_ex(('127.0.0.1',5174))==0:raise RuntimeError('Vite port5174 already has an owner')
  vite_log=(out/'vite.log').open('w');logs.append(vite_log)
  vite_env=dict(env,NODE_ENV='development',AGLIT_DEV_SERVER_PORT='55217',AGLIT_LOCAL_DEV_BUILD='1',AGLIT_SOURCE_HOST_UI='0',VITE_DESKTOP_APP_PORT='5174')
  vite_child=subprocess.Popen(['node',str(vite),'--host','127.0.0.1','--port','5174','--strictPort'],cwd=repo/'packages/desktop-app',env=vite_env,stdout=vite_log,stderr=vite_log,start_new_session=True);children.append(vite_child)
 command=['pnpm','run','dev:api']
 if headed:
  env.pop('AGLIT_DEV_ELECTRON_ENABLED',None)
  command=['node',str(repo/'scripts/dev/run-computer-use.cjs'),'--root',str(profile.parent),'--entry',str(pathlib.Path(a.electron_entry).resolve()),'--executable',str(pathlib.Path(a.electron_executable).resolve()),'--helper',str(pathlib.Path(a.computer_use_helper).resolve()),'--port','55217']
 api=subprocess.Popen(command,cwd=repo/'packages/desktop-app',env=env,stdout=log,stderr=log,start_new_session=True);children.append(api)
 (out/'owned-processes.json').write_text(json.dumps({'controller_pid':os.getpid(),'model_worker_pid':ssh.pid,'model_worker_transport':'local' if a.local_model else 'ssh','ssh_pid':None if a.local_model else ssh.pid,'api_parent_pid':api.pid,'profile':str(profile),'model':'mlx-community/Qwen3.5-9B-4bit','expires_in_seconds':a.seconds},indent=2))
 print('Authenticated loopback MLX catalog ready; genuine isolated Aglit source API starting.',flush=True)
 end=time.monotonic()+a.seconds
 while time.monotonic()<end:
  if api.poll() is not None or ssh.poll() is not None:raise RuntimeError('An owned worker exited')
  if a.vite and vite_child.poll() is not None:raise RuntimeError('Owned renderer exited')
  if a.local_model and os.sys.platform=='darwin' and subprocess.check_output(['/usr/sbin/sysctl','-n','kern.memorystatus_vm_pressure_level'],text=True).strip()!='1':raise MemoryError('Native memory pressure rose; stop owned runtime')
  time.sleep(1)
except KeyboardInterrupt:pass
finally:cleanup()
