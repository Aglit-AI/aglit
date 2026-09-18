"""Read-only employee ACP benchmark host; native action tools remain disabled."""
import os,sys,json,asyncio
if os.environ.get('AGLIT_HERMES_BENCHMARK_STACKS') == '1':
 import faulthandler
 faulthandler.dump_traceback_later(4, repeat=True)
sys.path.insert(0, os.environ['AGLIT_HERMES_SOURCE_ROOT'])
# Exercise the same bootstrap guard as the product instead of a benchmark-only shortcut.
from pathlib import Path
bootstrap = (Path(__file__).resolve().parents[2] / 'packages/desktop-app/api/src/services/harness/hermes/stream-json-command.ts').read_text()
if os.environ.get('AGLIT_HERMES_SIGNED_GATEWAY') == '1':
 from acp_adapter.entry import _load_env
 _load_env()
 guard = bootstrap.split('# The signed loopback gateway')[1].split('from hermes_cli.stream_json')[0]
 exec('# The signed loopback gateway' + guard)
from acp_adapter.entry import _load_env,_setup_logging
_setup_logging();_load_env()
import hermes_cli.config as config_module
from copy import deepcopy
# Mirror Aglit's configuration: the product owns titles, not a second auxiliary model.
def without_auxiliary_titles(loader):
 def configured(*args, **kwargs):
  config = deepcopy(loader(*args, **kwargs))
  config.setdefault('auxiliary', {}).setdefault('title_generation', {})['enabled'] = False
  return config
 return configured
config_module.load_config = without_auxiliary_titles(config_module.load_config)
config_module.load_config_readonly = without_auxiliary_titles(config_module.load_config_readonly)
from hermes_cli.config import load_config
from hermes_cli.mcp_startup import start_background_mcp_discovery
start_background_mcp_discovery(logger=__import__('logging').getLogger('acp-test'),thread_name='agle-acp-mcp')
import run_agent
from acp_adapter.session import SessionManager
from acp_adapter.server import HermesACPAgent
import acp
if os.environ.get('AGLIT_ACP_TEST_MODE') == 'direct':
 from tools import tool_search
 tool_search.load_config = lambda: tool_search.ToolSearchConfig.from_raw({'enabled': 'off'})
 tool_search.load_config_readonly = tool_search.load_config
original=run_agent.AIAgent
cfg=load_config();mode=os.environ.get('AGLIT_ACP_TEST_MODE','baseline')
class CuratedAIAgent(original):
 def __init__(self,**kw):
  if mode in ('curated', 'direct'):
   kw['enabled_toolsets']=['mcp-'+n for n in cfg.get('mcp_servers',{})]
   kw['disabled_toolsets']=cfg.get('agent',{}).get('disabled_toolsets',[])
   kw['reasoning_config']={'enabled':True,'effort':'low'}
  super().__init__(**kw)
  agent=self
  names=sorted(agent.valid_tool_names)
  native=[n for n in names if not n.startswith('mcp_') and n not in ['tool_search','tool_describe','tool_call']]
  print(json.dumps({'acp_catalog':True,'mode':mode,'toolCount':len(names),'nativeTools':native,'names':names}),file=sys.stderr,flush=True)
  if native: raise RuntimeError('ACP catalog includes native tools; inference blocked by host preflight')
run_agent.AIAgent=CuratedAIAgent
asyncio.run(acp.run_agent(HermesACPAgent(),use_unstable_protocol=True))
