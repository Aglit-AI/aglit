const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module');
const {build}=require('esbuild');
const {Session}=require('node:inspector');
async function load(directory){
 const source=path.join(__dirname,'performance-metrics-service.ts');
 const result=await build({entryPoints:[source],bundle:true,platform:'node',format:'cjs',write:false,tsconfigRaw:{compilerOptions:{experimentalDecorators:true}},plugins:[{name:'bounded-heap-fixtures',setup(b){
  b.onResolve({filter:/^tsyringe$|path-manager$/},a=>({path:a.path,namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},a=>({loader:'js',contents:a.path==='tsyringe'?'exports.singleton=()=>x=>x;':'exports.PathManager={getProfileDiagnosticsDirectory:()=>'+JSON.stringify(directory)+'};'}));
 }}]});
 const m=new Module(source,module);m.filename=source;m.paths=module.paths;m._compile(result.outputFiles[0].text,source);return m.exports.PerformanceMetricsService;
}
test('sampling remains active after first RSS trigger and retains bounded later high-water evidence',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-heap-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const Service=await load(dir),service=Object.create(Service.prototype),inspector=new Session();inspector.connect();
 t.after(()=>inspector.disconnect());
 const post=(method,params)=>new Promise((resolve,reject)=>inspector.post(method,params||{},(e,r)=>e?reject(e):resolve(r)));
 await post('HeapProfiler.startSampling',{samplingInterval:32768});
 Object.assign(service,{disposed:false,heapProfileCaptured:false,heapProfileCaptureInFlight:false,lastHeapProfileHeapMb:0,heapSamplingReady:Promise.resolve(),heapSamplingSession:inspector});
 await service.captureHeapSamplingProfile(180);
 assert.equal(service.heapSamplingSession,inspector);
 const baseline=fs.readdirSync(dir);assert.equal(baseline.length,1);
 await service.captureHeapSamplingProfile(200);assert.deepEqual(fs.readdirSync(dir),baseline);
 const retained=Array.from({length:5000},(_,i)=>({index:i,text:String(i).repeat(30)}));
 await service.captureHeapSamplingProfile(800);
 const latest=path.join(dir,`heap-sampling-${process.pid}-latest.heapprofile`);assert.ok(fs.existsSync(latest));
 assert.ok(JSON.parse(fs.readFileSync(latest,'utf8')).head);
 await Promise.all([service.captureHeapSamplingProfile(1200),service.captureHeapSamplingProfile(1600)]);
 assert.equal(fs.readdirSync(dir).length,2);assert.equal(service.heapProfileCaptureInFlight,false);
 service.disposed=true;const saved=fs.readFileSync(latest,'utf8');await service.captureHeapSamplingProfile(2500);assert.equal(fs.readFileSync(latest,'utf8'),saved);
 assert.equal(retained.length,5000);
});
