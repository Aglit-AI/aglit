const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {pathToFileURL}=require('node:url');
const Module=require('node:module');
const {transformSync}=require('esbuild');
const filename=path.join(__dirname,'open-computer-use-peer.ts');
const compiled=new Module(filename,module);
compiled.filename=filename;
compiled.paths=module.paths;
compiled._compile(transformSync(fs.readFileSync(filename,'utf8'),{loader:'ts',format:'cjs',target:'node20'}).code,filename);
const {createOpenComputerPeer}=compiled.exports;

test('pinned peer initializes with Electron flag argv, correlates requests, and closes its child',async()=>{
  const original=process.argv[1];
  process.argv[1]='--computer-use';
  const child=spawn(process.execPath,['-e',`
    require('readline').createInterface({input:process.stdin}).on('line',line=>{
      const m=JSON.parse(line);
      if(m.method==='fail') {process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{message:'native rejected'}})+'\\n');return;}
      if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{method:m.method,params:m.params}})+'\\n');
    });
  `],{stdio:['pipe','pipe','pipe']});
  const repl=path.join(path.dirname(require.resolve('open-computer-use/package.json')),'scripts/node-repl/open-computer-use-repl.mjs');
  const peer=createOpenComputerPeer(pathToFileURL(repl).href,child);
  const exited=once(child,'close');
  try {
    const initialized=await peer.initialize();
    assert.equal(initialized.method,'initialize');
    const results=await Promise.all([peer.request('first',{value:1},2000),peer.request('second',{value:2},2000)]);
    assert.deepEqual(results.map(r=>[r.method,r.params.value]),[['first',1],['second',2]]);
    await assert.rejects(peer.request('fail',{},2000),/native rejected/);
    assert.equal(process.argv[1],'--computer-use');
  } finally {
    process.argv[1]=original;
    peer.close();
    await exited;
  }
  await assert.rejects(peer.request('after-close'),/closed/);
});
