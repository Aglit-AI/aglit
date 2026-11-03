'use strict';
// Task-owned Unix transport for source reads on the existing authenticated owner.
// No credentials cross the transport; mutations and non-source repositories fail closed.
const fs=require('node:fs'),net=require('node:net'),path=require('node:path'),cp=require('node:child_process');
const need=v=>{if(!v)throw Error('Source read bridge input rejected');};
function validate(args){
 need(Array.isArray(args)&&args.length>=2&&args.length<=8&&args.every(x=>typeof x==='string'&&x.length<=4096&&!/[\x00-\x1f]/.test(x))&&args[0]==='api');
 if(args[1]==='graphql'){
  const query='query($source:GitObjectID!){repository(owner:"Aglit-AI",name:"monorepo"){object(oid:$source){...on Commit{history(first:1){totalCount}}}}}';
  need(args.length===6&&args[2]==='-f'&&args[3]==='query='+query&&args[4]==='-f'&&/^source=[a-f0-9]{40}$/.test(args[5]));return;
 }
 const rest=args.slice(1);if(rest[0]==='--include')rest.shift();need(rest.length===1);
 need(/^repos\/Aglit-AI\/monorepo\/(?:git\/ref\/heads\/master|git\/blobs\/[a-f0-9]{40}|compare\/[a-f0-9]{40}\.\.\.(?:master|[a-f0-9]{40})|contents\/[A-Za-z0-9._/-]+\?ref=[a-f0-9]{40})$/.test(rest[0])&&!rest[0].includes('..')||/^repos\/Aglit-AI\/monorepo\/compare\/[a-f0-9]{40}\.\.\.(?:master|[a-f0-9]{40})$/.test(rest[0]));
}
function socketName(value){need(typeof value==='string'&&path.isAbsolute(value)&&Buffer.byteLength(value)<100);const parent=fs.lstatSync(path.dirname(value));need(parent.isDirectory()&&!parent.isSymbolicLink()&&parent.uid===process.getuid()&&!(parent.mode&0o077));return value;}
function serve(socket){
 socketName(socket);need(!fs.existsSync(socket));const cache=new Map();let cacheBytes=0;const server=net.createServer(connection=>{
  let input='',done=false;connection.setTimeout(45000,()=>connection.destroy());connection.setEncoding('utf8');
  connection.on('data',chunk=>{if(done)return;input+=chunk;if(Buffer.byteLength(input)>16384){done=true;connection.destroy();return;}if(!input.includes('\n'))return;done=true;
   try{need(input.indexOf('\n')===input.length-1);const args=JSON.parse(input);validate(args);const key=JSON.stringify(args),immutable=args[1]==='graphql'||args.some(x=>/\/git\/blobs\/[a-f0-9]{40}$|\?ref=[a-f0-9]{40}$/.test(x));
    if(immutable&&cache.has(key)){connection.end(cache.get(key));return;}
    const invoke=attempt=>cp.execFile('gh',args,{encoding:'utf8',timeout:12000,maxBuffer:4*1024**2,windowsHide:true},(error,stdout,stderr)=>{
     if(error&&attempt<3&&/TLS handshake timeout|connection reset|connection timed out|i\/o timeout|timeout exceeded/i.test(String(stderr||'')+' '+String(error.message||''))){invoke(attempt+1);return;}
     const result=JSON.stringify({status:error?Number.isSafeInteger(error.code)?error.code:1:0,stdout:stdout||'',stderr:stderr||''})+'\n';
     if(!error&&immutable&&Buffer.byteLength(result)<=4*1024**2){while(cache.size>=256||cacheBytes+Buffer.byteLength(result)>32*1024**2){const old=cache.keys().next().value;cacheBytes-=Buffer.byteLength(cache.get(old));cache.delete(old);}cache.set(key,result);cacheBytes+=Buffer.byteLength(result);}
     connection.end(result);
    });invoke(1);} 
   catch{connection.end(JSON.stringify({status:1,stdout:'',stderr:'Source read bridge input rejected\n'})+'\n');}
  });connection.on('error',()=>{});
 });
 server.listen(socket,()=>{fs.chmodSync(socket,0o600);process.stdout.write('Source read bridge ready\n');});
 const close=()=>server.close(()=>{try{fs.unlinkSync(socket);}catch{}process.exit(0);});process.on('SIGTERM',close);process.on('SIGINT',close);
 setTimeout(close,30*60000).unref();return server;
}
async function request(socket,args){
 socketName(socket);validate(args);const stat=fs.lstatSync(socket);need(stat.isSocket()&&stat.uid===process.getuid()&&!(stat.mode&0o077));
 return new Promise((resolve,reject)=>{const connection=net.createConnection(socket);let input='';connection.setEncoding('utf8');connection.setTimeout(45000,()=>connection.destroy(Error('Source read bridge timed out')));connection.on('connect',()=>connection.write(JSON.stringify(args)+'\n'));connection.on('data',chunk=>{input+=chunk;if(Buffer.byteLength(input)>8*1024**2)connection.destroy(Error('Source read bridge response too large'));});connection.on('error',reject);connection.on('end',()=>{try{const value=JSON.parse(input);need(Object.keys(value).sort().join(',')==='status,stderr,stdout'&&Number.isSafeInteger(value.status)&&value.status>=0&&value.status<=255&&typeof value.stdout==='string'&&typeof value.stderr==='string');resolve(value);}catch(e){reject(e);}});});
}
module.exports={validate,serve,request};
if(require.main===module){const [mode,socket,...args]=process.argv.slice(2);try{if(mode==='--serve'&&args.length===0)serve(socket);else if(mode==='--request')request(socket,args).then(v=>{process.stdout.write(v.stdout);process.stderr.write(v.stderr);process.exitCode=v.status;}).catch(()=>{console.error('Source read bridge unavailable');process.exitCode=1;});else throw Error('Source read bridge mode rejected');}catch{console.error('Source read bridge input rejected');process.exitCode=1;}}
