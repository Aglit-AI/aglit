import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';

/** Exact socket derivation and agentInfo/terminate protocol from the pinned OSS
 * MacOSAppAgentProxy. Each session owns a random namespace; never touch the
 * vendor's default shared agent or another session's native connection. */
export function openComputerAgentSocket(namespace:string):string|undefined{
  if(process.platform!=='darwin')return;
  if(!/^[a-f0-9-]{36}$/.test(namespace))throw Error('Owned native agent namespace required.');
  return path.join(os.tmpdir(),'open-computer-use-agent-'+createHash('sha256').update(namespace).digest('hex').slice(0,16)+'.sock');
}
function request(socketPath:string,kind:'agentInfo'|'terminate'):Promise<Record<string,unknown>>{
  return new Promise((resolve,reject)=>{
    const socket=net.createConnection(socketPath);let buffer='',settled=false;
    const finish=(error?:Error,value:Record<string,unknown>={})=>{
      if(settled)return;settled=true;clearTimeout(timer);socket.destroy();error?reject(error):resolve(value);
    };
    const timer=setTimeout(()=>finish(Error('Owned native agent cleanup timed out.')),5000);
    socket.once('connect',()=>socket.write(JSON.stringify({kind})+'\n'));
    socket.setEncoding('utf8');socket.on('data',chunk=>{
      buffer+=chunk;if(buffer.length>16_384){finish(Error('Invalid native agent identity response.'));return;}
      const newline=buffer.indexOf('\n');if(newline<0)return;
      try{const result=JSON.parse(buffer.slice(0,newline));
        if(!result||typeof result!=='object'||Array.isArray(result))throw Error('Invalid native agent response.');
        finish(undefined,result);
      }catch(error){finish(error instanceof Error?error:Error('Invalid native agent response.'));}
    });
    socket.once('error',error=>{
      if(kind==='terminate'&&(error as NodeJS.ErrnoException).code==='ECONNRESET')finish();else finish(error);
    });
    socket.once('close',()=>{if(kind==='terminate')finish();else finish(Error('Native agent identity connection closed.'));});
  });
}
export async function closeOpenComputerAgent(socketPath:string|undefined,executable:string):Promise<void>{
  if(!socketPath)return;
  let stat:fs.Stats;
  try{stat=await fs.promises.lstat(socketPath);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  if(!stat.isSocket()||stat.uid!==process.getuid!())throw Error('Owned native agent socket identity differs.');
  const info=await request(socketPath,'agentInfo');
  if(info.bundleIdentifier!=='com.ifuryst.opencomputeruse'||info.executableURL!==executable||
    info.bundleURL!==path.resolve(executable,'../../..'))throw Error('Owned native app-agent identity differs.');
  await request(socketPath,'terminate');
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
    try{await fs.promises.lstat(socketPath);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw Error('Owned native app-agent closure unconfirmed.');
}
