const path=require('node:path');
const fs=require('fs'),ts=require('typescript'),vm=require('node:vm'),assert=require('node:assert/strict');
function expression(text,name){
 const sf=ts.createSourceFile('input.ts',text,ts.ScriptTarget.Latest,true);let result;
 const walk=n=>{
  if(ts.isVariableDeclaration(n)&&n.name.getText(sf)===name&&n.initializer)result=n.initializer.getText(sf);
  if(ts.isBinaryExpression(n)&&n.left.getText(sf)===name&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken)result=n.right.getText(sf);
  ts.forEachChild(n,walk);
 };walk(sf);assert.ok(result,'Missing '+name);
 return ts.transpileModule('('+result+')',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
}
const screen={id:'screen:0:0',display_id:'1',name:'Desktop'},window={id:'window:5520:0',name:'Untitled'};
function context(expression,table=[window,screen]){
 const query=async({types})=>table.filter(x=>types.includes(x.id.startsWith('window:')?'window':'screen'));
 const services={queueGetSources:query,getWindows:async()=>[{id:5520,title:'Untitled',bounds:{x:10,y:10,width:1000,height:700}}]};
 const container={resolve:()=>services};const ctx={
  console:{log(){},warn(){}},process:{platform:'darwin',env:{}},Date,Math,Number,String,Array,Object,Promise,Error,Map,
  setTimeout:()=>({unref(){}}),clearTimeout(){},electronDesktopCapturer:{getSources:query},queryDesktopCaptureSources:query,
  container,WindowRecordingService:{},PermissionManager:{getScreenRecordingStatus:()=> 'granted'},systemPreferences:{},
  parseDesktopCaptureNumericId:x=>{const m=String(x).match(/^(?:window:)?(\d+)/);return m?Number(m[1]):null;},
  getDisplayMetricsForDesktopCapture:()=>({captureWidth:1920,captureHeight:1080}),
  matchDesktopCaptureScreenSource:()=>screen,
  require:name=>{assert.equal(name,'electron');return{screen:{getPrimaryDisplay:()=>({id:1}),getAllDisplays:()=>[{id:1,bounds:{x:0,y:0,width:1920,height:1080}}]}}}
 };
 for(const x of new Set(expression.match(/\bimport_tsyringe\d*\b/g)||[]))ctx[x]={container};
 for(const x of new Set(expression.match(/\bsystemPreferences\d*\b/g)||[]))ctx[x]={};
 return ctx;
}
async function verify(file){
 const text=fs.readFileSync(file,'utf8');const expr=expression(text,'resolveDesktopCaptureSourceForStream');
 const input={streamId:'device:printer-1',streamType:'app',appId:'com.bambulab.bambu-studio',windowId:'5520',windowTitle:'Untitled'};
 let resolve=vm.runInNewContext(expr,context(expr));
 assert.equal((await resolve(input)).targetType,'window','registered app must capture its window');
 assert.equal((await resolve({...input,streamId:'normal-app-stream'})).targetType,'screen','existing general app capture is unchanged');
 assert.equal((await resolve({streamId:'display-1',streamType:'desktop',displayId:1})).targetType,'screen','desktop display capture remains available');
 resolve=vm.runInNewContext(expr,context(expr,[{id:'window:9999:0',name:'Untitled'},screen]));
 assert.equal(await resolve(input),null,'missing pinned window cannot match another window by title');
 const configureExpr=expression(text,'configureDesktopDisplayMediaRequestHandler');
 for(const registered of [true,false]){
  let callback,selected,enumerations=0;
  const target=registered?input:{streamId:'display-1',streamType:'desktop',displayId:1};
  const ctx=context(configureExpr);Object.assign(ctx,{
   displayMediaRequestHandlerConfigured:false,
   electronSession:{defaultSession:{setDisplayMediaRequestHandler(fn){callback=fn;}}},
   cleanupPendingDisplayMediaTargets(){},getDisplayMediaRequestWebContentsId:()=>1,
   getPendingDisplayMediaTargetForRequest:()=>({key:1,target,usedFallback:false}),
   resolveDesktopDisplayMediaSource:async()=>null,resolveDesktopCaptureSourceForStream:async()=>null,
   getDesktopCaptureSourcesForDisplayMediaHandler:async()=>{enumerations++;return[screen];},
   pendingDisplayMediaTargetsByWebContentsId:new Map([[1,target]])
  });
  vm.runInNewContext(configureExpr,ctx)();assert.equal(typeof callback,'function');
  await callback({},value=>{selected=value});
  assert.equal(Boolean(selected.video),!registered,'registered app must reject full-screen fallback');
  assert.equal(enumerations,registered?0:1,'registered app must not enumerate a replacement display');
 }
 console.log('PASS',file,': exact window, generic app, desktop, missing pinned ID, no display fallback, normal display fallback');
}
(async()=>{for(const file of process.argv.length > 2 ? process.argv.slice(2) : [path.join(__dirname,'main.ts')])await verify(file);})().catch(e=>{console.error(e);process.exitCode=1});
