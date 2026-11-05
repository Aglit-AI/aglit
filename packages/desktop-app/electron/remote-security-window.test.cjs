const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');
const code=transformSync(fs.readFileSync(path.join(__dirname,'remote-security-window.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
function runtime(name,env){
 let publish,handle;const windows=[];
 class Window {
  constructor(options){this.options=options;this.webContents={mainFrame:{},getURL:()=>this.url,setWindowOpenHandler(){},on(){}};windows.push(this);}
  isDestroyed(){return false;}on(){}setWindowButtonVisibility(){}close(){this.closed=true;}
  async loadURL(url){this.url=url;this.webContents.mainFrame.url=url;}
  showInactive(){this.visible=true;}show(){throw Error('Must not activate another runtime');}
  focus(){throw Error('Must not steal focus');}setAlwaysOnTop(){throw Error('Must not cover another runtime');}
 }
 const module={exports:{}};
 vm.runInNewContext(code,{module,exports:module.exports,URL,process:{env,platform:'darwin'},console,setInterval(){return 1;},clearInterval(){},require(id){
  if(id==='electron')return{app:{getName:()=>name,once(){},focus(){throw Error('Must not activate owner');}},BrowserWindow:Window,clipboard:{},ipcMain:{handle(name,fn){handle=fn;},removeHandler(){}}};
  if(id==='node:path')return path;
  if(id==='./remote-security-challenge-selection')return{selectRemoteSecurityChallenge(pending,current,hidden){return pending.find(x=>x.challengeId===current?.challengeId&&!hidden.has(x.challengeId))||pending.find(x=>!hidden.has(x.challengeId));}};
  throw Error('Unexpected import '+id);
 },__dirname});
 module.exports.initializeRemoteSecurityWindow({subscribe(fn){publish=fn;return()=>{};},publishSummaryUpdate(){}});
 return{windows,publish:challenge=>publish({challenges:[challenge]}),request(action,window=windows[0]){return handle({sender:window.webContents,senderFrame:window.webContents.mainFrame},action);}};
}
test('production and development approval windows keep separate requests, renderers and input focus',async()=>{
 const dev=runtime('Aglit Computer Use (Dev)',{NODE_ENV:'development',SERVER_PORT:'55217',VITE_DEV_SERVER_URL:'http://127.0.0.1:5173/dev/'});
 const prod=runtime('Aglit Computer Use',{NODE_ENV:'production',SERVER_PORT:'49117',VITE_DEV_SERVER_URL:'http://127.0.0.1:5173/dev/'});
 const challenge=id=>({challengeId:id,status:'pending',code:'fixture-only',expiresAt:new Date(Date.now()+60000).toISOString()});
 dev.publish(challenge('dev'));prod.publish(challenge('prod'));await Promise.resolve();
 assert.equal(new URL(dev.windows[0].url).origin,'http://127.0.0.1:5173');
 assert.equal(new URL(prod.windows[0].url).origin,'http://127.0.0.1:49117');
 assert.equal(new URL(dev.windows[0].url).searchParams.get('runtimeName'),'Aglit Computer Use (Dev)');
 assert.equal(new URL(prod.windows[0].url).searchParams.get('runtimeName'),'Aglit Computer Use');
 assert.equal(dev.windows[0].visible,true);assert.equal(prod.windows[0].visible,true);
 assert.equal((await prod.request('get')).challengeId,'prod');assert.equal((await dev.request('get')).challengeId,'dev');
 assert.equal((await prod.request('get')).code,undefined);
 await assert.rejects(prod.request('approve',dev.windows[0]),/Original security window required/);
 assert.equal((await prod.request('approve')).challengeId,'prod');
 assert.equal((await dev.request('get')).code,undefined);
});
