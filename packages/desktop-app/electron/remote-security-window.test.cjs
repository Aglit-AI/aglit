const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');
const code=transformSync(fs.readFileSync(path.join(__dirname,'remote-security-window.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
function runtime(name,env){
 let publish,handle,refresh;const windows=[];
 const preload=path.join('/compiled',name,'remote-security-preload.js');
 class Window {
  constructor(options){this.options=options;this.webContents={mainFrame:{},getURL:()=>this.url,setWindowOpenHandler(){},on(){}};windows.push(this);}
  isDestroyed(){return false;}on(){}setWindowButtonVisibility(){}close(){this.closed=true;}
  getPosition(){return [0,0];}setPosition(){}isMinimized(){return false;}isAlwaysOnTop(){return false;}
  async loadURL(url){this.url=url;this.webContents.mainFrame.url=url;}
  show(){this.visible=true;}moveTop(){}focus(){}
 }
 const module={exports:{}};
 vm.runInNewContext(code,{module,exports:module.exports,URL,process:{env,platform:'darwin'},console,setInterval(fn){refresh=fn;return 1;},clearInterval(){},require(id){
  if(id==='electron')return{app:{getName:()=>name,once(){},focus(){}},BrowserWindow:Window,clipboard:{},ipcMain:{handle(name,fn){handle=fn;},removeHandler(){}}};
  throw Error('Unexpected import '+id);
 },__dirname});
 let committed=[];
 module.exports.initializeRemoteSecurityWindow({subscribe(fn){publish=fn;return()=>{};},publishSummaryUpdate(){},async readApprovalChallenges(){return committed;}},preload);
 return{windows,preload,publish:challenge=>publish({challenges:[challenge]}),async refresh(challenges){committed=challenges;refresh();await Promise.resolve();await Promise.resolve();},request(action,window=windows[0],challengeId){return handle({sender:window.webContents,senderFrame:window.webContents.mainFrame},action,challengeId);}};
}
test('production and development approval windows use their own compiled preloads and requests',async()=>{
 const dev=runtime('Aglit Computer Use (Dev)',{NODE_ENV:'development',SERVER_PORT:'55217',VITE_DEV_SERVER_URL:'http://127.0.0.1:5173/dev/'});
 const prod=runtime('Aglit Computer Use',{NODE_ENV:'production',SERVER_PORT:'49117',VITE_DEV_SERVER_URL:'http://127.0.0.1:5173/dev/'});
 const challenge=id=>({challengeId:id,userEmail:'qa@example.test',deviceFingerprint:id,status:'pending',code:'fixture-only',expiresAt:new Date(Date.now()+60000).toISOString()});
 dev.publish(challenge('dev'));prod.publish(challenge('prod'));await Promise.resolve();
 assert.equal(new URL(dev.windows[0].url).origin,'http://127.0.0.1:5173');
 assert.equal(new URL(prod.windows[0].url).origin,'http://127.0.0.1:49117');
 assert.equal(new URL(dev.windows[0].url).searchParams.get('runtimeName'),'Aglit Computer Use (Dev)');
 assert.equal(new URL(prod.windows[0].url).searchParams.get('runtimeName'),'Aglit Computer Use');
 assert.equal(dev.windows[0].options.webPreferences.preload,dev.preload);
 assert.equal(prod.windows[0].options.webPreferences.preload,prod.preload);
 assert.equal(dev.windows[0].options.webPreferences.sandbox,true);
 assert.equal(dev.windows[0].visible,true);assert.equal(prod.windows[0].visible,true);
 assert.equal((await prod.request('get')).challengeId,'prod');assert.equal((await dev.request('get')).challengeId,'dev');
 assert.equal((await prod.request('get')).code,undefined);
 await assert.rejects(prod.request('approve',dev.windows[0]),/Original security window required/);
 assert.equal((await prod.request('approve',prod.windows[0],'prod')).challengeId,'prod');
 assert.equal((await dev.request('get')).code,undefined);
});

test('a challenge committed by another process opens its first native approval window', async () => {
 const dev=runtime('Aglit Computer Use (Dev)',{NODE_ENV:'development',SERVER_PORT:'55217'});
 const pending={challengeId:'separate-process',userEmail:'qa@example.test',deviceFingerprint:'simulator',status:'pending',code:'fixture-only',expiresAt:new Date(Date.now()+60000).toISOString()};
 assert.equal(dev.windows.length,0);
 await dev.refresh([pending]);
 assert.equal(dev.windows.length,1);
 assert.equal(dev.windows[0].visible,true);
 assert.equal((await dev.request('get')).code,undefined);
 await dev.refresh([pending]);
 assert.equal(dev.windows.length,1);
 await dev.refresh([]);
 assert.equal(dev.windows[0].closed,true);
});
