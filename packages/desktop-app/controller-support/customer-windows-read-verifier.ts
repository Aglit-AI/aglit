import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';

const children=new Set<ChildProcessWithoutNullStreams>();
process.once('exit',()=>{for(const child of children)if(child.exitCode===null)child.kill();});

/** Fixed main-process implementation only. No caller program or request data is
 * accepted by the pipe. Code/runspace reuse never reuses an authority result. */
export function createCustomerWindowsReadVerifier(options:Readonly<{
  executable:string;env:NodeJS.ProcessEnv;program:string;role:'native-owner'|'source-checkout';
}>) {
  if(process.platform!=='win32'||Object.keys(options).sort().join(',')!=='env,executable,program,role'||
      !['native-owner','source-checkout'].includes(options.role)||typeof options.program!=='string'||
      options.program.length<1||options.program.length>16384||typeof options.executable!=='string'||
      !/^[A-Za-z]:\\[^\r\n]+\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i.test(options.executable))
    throw Error('Bounded native read verifier required');
  const encoded=Buffer.from(options.program,'utf8').toString('base64');
  const script=String.raw`# aglit-native-read-verifier-v1:${options.role}
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$operation=[ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))
while($null-ne($line=[Console]::In.ReadLine())){
 if($line-cne'read'){exit 1}
 try{$value=&$operation;if($value-isnot[string]-or$value.Length-gt4096){throw 'Closed scalar required'};[Console]::Out.WriteLine('ok:'+ [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value)))}
 catch{[Console]::Out.WriteLine('error');exit 1}
}`;
  if(script.length>24576)throw Error('Bounded native verifier command required');
  let child:ChildProcessWithoutNullStreams|undefined,closed=false,buffer='';
  let completion:Promise<void>|undefined,resolveClosed:(()=>void)|undefined;
  let pending:{promise:Promise<string>;resolve:(value:string)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}|undefined;
  let closing:Promise<void>|undefined;
  const reject=()=>{if(pending){const active=pending;pending=undefined;clearTimeout(active.timer);active.reject(Error('Native Windows read verifier unavailable'));}};
  const fail=()=>{closed=true;reject();if(child?.exitCode===null)child.kill();};
  const start=()=>{
    if(child)return child;
    child=spawn(options.executable,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],
      {windowsHide:true,env:options.env,stdio:['pipe','pipe','pipe']});
    const owned=child;children.add(owned);
    completion=new Promise<void>(resolve=>{resolveClosed=resolve;});
    owned.stderr.resume();owned.stdin.on('error',fail);owned.once('error',fail);
    owned.once('close',()=>{closed=true;reject();children.delete(owned);resolveClosed?.();});
    owned.stdout.on('data',data=>{
      if(closed)return;buffer+=data.toString('utf8');if(buffer.length>8192){fail();return;}
      const end=buffer.indexOf('\n');if(end<0)return;
      const line=buffer.slice(0,end).replace(/\r$/,'');buffer=buffer.slice(end+1);
      if(!pending||buffer.length||!/^ok:[A-Za-z0-9+/]*={0,2}$/.test(line)){fail();return;}
      try{
        const text=line.slice(3),bytes=Buffer.from(text,'base64');
        if(bytes.length>4096||bytes.toString('base64')!==text)throw Error();
        const value=new TextDecoder('utf-8',{fatal:true}).decode(bytes),active=pending;
        pending=undefined;clearTimeout(active.timer);active.resolve(value);
      }catch{fail();}
    });
    return owned;
  };
  const read=():Promise<string>=>{
    if(closed)return Promise.reject(Error('Native Windows read verifier closed'));
    if(pending)return pending.promise;
    let owned:ChildProcessWithoutNullStreams;try{owned=start();}catch{fail();return Promise.reject(Error('Native Windows read verifier unavailable'));}
    let resolve!:(value:string)=>void,rejectRequest!:(error:Error)=>void;
    const promise=new Promise<string>((yes,no)=>{resolve=yes;rejectRequest=no;});
    pending={promise,resolve,reject:rejectRequest,timer:setTimeout(fail,10000)};
    owned.stdin.write('read\n');return promise;
  };
  const close=()=>closing??=(async()=>{
    closed=true;reject();if(!child||!completion)return;
    child.stdin.end();let timer:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([completion,new Promise<never>((_yes,no)=>{timer=setTimeout(()=>no(Error('Native verifier close deadline')),1500);})]);}
    catch{
      if(child.exitCode===null)child.kill();let forced:ReturnType<typeof setTimeout>|undefined;
      try{await Promise.race([completion,new Promise<never>((_yes,no)=>{forced=setTimeout(()=>no(Error('Native verifier closure unconfirmed')),1500);})]);}
      finally{if(forced)clearTimeout(forced);}
    }finally{if(timer)clearTimeout(timer);}
  })();
  return Object.freeze({read,close});
}
