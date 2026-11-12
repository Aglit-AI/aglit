/** The upstream persistent REPL runs in an owned Node worker. This is not a
 * JavaScript sandbox: the canonical tool requires unrestricted code profiles. */
export const OPEN_COMPUTER_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { AsyncLocalStorage } = require('node:async_hooks');
// Node's REPL resolves its entry file; eval workers otherwise name a nonexistent file.
// Name an existing distinct file so importing the REPL cannot auto-start its CLI.
process.argv[1] = require('node:path').join(require('node:path').dirname(require('node:url').fileURLToPath(workerData.replUrl)), 'open-computer-use-kernel.mjs');
const owner = new AsyncLocalStorage();
let active, next = 1;
const pending = new Map();
const ready = import(workerData.replUrl).then(({PersistentJavaScriptSession}) =>
  new PersistentJavaScriptSession({native:{request(method,params,timeoutMs){
    const invocationId=owner.getStore();
    if (!invocationId || invocationId!==active) return Promise.reject(Error('Original invocation is no longer active.'));
    const id=next++;
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject,invocationId});
      parentPort.postMessage({type:'native',id,invocationId,method,params,timeoutMs});
    });
  }}}));
parentPort.on('message',async message=>{
  if(message.type==='response'){
    const item=pending.get(message.id);if(!item)return;pending.delete(message.id);
    if(item.invocationId!==active)item.reject(Error('Original invocation ended.'));
    else if(message.error)item.reject(Error(message.error));else item.resolve(message.result);
  }else if(message.type==='execute'){
    active=message.invocationId;
    let result;
    try {
      const session=await ready;
      // The upstream REPL drains its console stream instead of returning it.
      // Route standard diagnostics through its invocation-owned output channel.
      // Rebind per execution because upstream can recreate its REPL after errors.
      const capturedConsole=Object.create(console);
      for(const method of ['log','info','warn','error','debug']){
        capturedConsole[method]=(...args)=>session.nodeRepl.write(require('node:util').format(...args));
      }
      session.repl.context.console=capturedConsole;
      result=await owner.run(active,()=>session.run(message.code,0,{invocationId:active}));
    }
    catch(error){result={isError:true,content:[{type:'text',text:error instanceof Error?error.message:String(error)}]};}
    active=undefined;
    for(const [id,item]of pending){item.reject(Error('Original invocation ended.'));pending.delete(id);}
    parentPort.postMessage({type:'result',invocationId:message.invocationId,result});
  }
});
`;
