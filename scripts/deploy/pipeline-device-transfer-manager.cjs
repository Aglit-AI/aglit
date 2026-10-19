'use strict';
const path=require('node:path'),{spawn}=require('node:child_process');
const {privateDirectory}=require('./pipeline-device-files.cjs');
/** The normal machine lease owns this finite transfer, including all child work. */
function createPipelineTransferManager({root,directory}){
 const transfers=privateDirectory(path.join(directory,'transfers'),true);let owned;
 function prepare(id,requestAuthority){
  if(owned)return Promise.resolve(owned.id===id&&owned.prepared);
  const staged=privateDirectory(path.join(transfers,id),true);
  const child=spawn(process.execPath,[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','pipeline-device-transfer-'+id,'--wait-ms','0','--',process.execPath,path.join(root,'scripts/deploy/pipeline-device-transfer-child.cjs'),staged,id],{cwd:root,env:process.env,stdio:['pipe','pipe','pipe']});
  let preparedResolve,completeResolve,completeReject,buffer='',seal;
  const prepared=new Promise(resolve=>preparedResolve=resolve),complete=new Promise((resolve,reject)=>{completeResolve=resolve;completeReject=reject;});void complete.catch(()=>{});
  const entry=owned={id,child,prepared:false,started:false,complete};
  const send=value=>{if(child.stdin.destroyed)throw Error('Original transfer child disconnected');child.stdin.write(JSON.stringify(value)+'\n');};
  child.stdout.on('data',bytes=>{
   buffer+=bytes.toString();if(Buffer.byteLength(buffer)>9*1024*1024)return child.kill('SIGTERM');let at;
   while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);if(!line.startsWith('[PipelineTransferIPC]'))continue;
    let frame;try{frame=JSON.parse(line.slice(21));}catch{return child.kill('SIGTERM');}
    if(frame.type==='prepared'&&frame.transferId===id){entry.prepared=true;preparedResolve(true);}
    else if(frame.type==='request'&&typeof frame.id==='string'){
     void requestAuthority(frame.body).then(body=>send({type:'response',id:frame.id,status:200,body}),()=>send({type:'response',id:frame.id,status:409,body:{error:'Original authority unconfirmed'}})).catch(()=>child.kill('SIGTERM'));
    }else if(frame.type==='complete')seal=frame.seal;
    else if(frame.type==='failed')entry.failed=true;
    else child.kill('SIGTERM');
   }
  });
  child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});
  child.on('error',()=>{preparedResolve(false);completeReject(Error('Original transfer child unavailable'));});
  child.on('close',(code,signal)=>{preparedResolve(false);if(owned===entry)owned=undefined;if(code===0&&!signal&&!entry.failed&&seal)completeResolve({seal,directory:staged});else completeReject(Error('Original transfer requires inspection'));});
  entry.send=send;return prepared;
 }
 async function start(id,requestAuthority,activate){
  if(!owned||owned.id!==id||!owned.prepared){if(!await prepare(id,requestAuthority))throw Error('Original transfer machine lease unavailable');}
  const entry=owned;if(!entry||entry.id!==id)throw Error('Original transfer changed');
  if(!entry.started){entry.started=true;entry.send({type:'start'});}
  await entry.complete;await activate();
 }
 return {prepare,start,get busy(){return Boolean(owned);},async stop(){const entry=owned;if(!entry)return;entry.child.kill('SIGTERM');try{await entry.complete;}catch{};}};
}
module.exports={createPipelineTransferManager};
