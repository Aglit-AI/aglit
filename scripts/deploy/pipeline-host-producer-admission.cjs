'use strict';
// Protected immutable native recipe admissions. No build, upload or job creation.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const producer=require('./pipeline-host-producer.cjs');
const schema=require('./pipeline-host-producer-admission.schema.json');
const referenceSchema=schema.properties.admission,recipeSchema=require('./pipeline-host-producer-recipe.schema.json');
const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const digest=value=>crypto.createHash('sha256').update(canonical(value)).digest('hex');
const closed=(value,keys)=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==keys.slice().sort().join(','))throw Error('Closed host producer admission required');};
function parseRecipe(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!Object.hasOwn(recipeSchema.properties,k))||recipeSchema.required.some(k=>!Object.hasOwn(value,k)))throw Error('Closed versioned host recipe required');
 const {kind,recipeId,policyRevision,repository,branch,...fields}=value;
 if(kind!=='aglit-pipeline-host-producer-recipe-v1'||typeof recipeId!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(recipeId)||!Number.isSafeInteger(policyRevision)||policyRevision<1||repository!=='Aglit-AI/monorepo'||branch!=='master')throw Error('Canonical versioned host recipe required');
 producer.parse({...fields,kind:'aglit-pipeline-host-producer-v1',sourceCommit:'0'.repeat(40)});
 return value;
}
function reference(recipe,sourceCommit,sourceTree){
 parseRecipe(recipe);
 if(![sourceCommit,sourceTree].every(s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s)))throw Error('Exact verified master commit/tree required');
 const value={kind:'aglit-pipeline-host-producer-admission-ref-v1',repository:recipe.repository,branch:recipe.branch,sourceCommit,sourceTree,platform:recipe.platform,deviceIds:[...recipe.deviceIds],buildFlavor:recipe.buildFlavor??'customer-full',recipeId:recipe.recipeId,policyRevision:recipe.policyRevision,recipeSha256:digest(recipe)};
 return {...value,admissionSha256:digest(value)};
}
function parseReference(value){
 closed(value,referenceSchema.required);
 for(const [key,rule]of Object.entries(referenceSchema.properties)){
  const v=value[key];
  if(Object.hasOwn(rule,'const')&&v!==rule.const||rule.type==='string'&&(typeof v!=='string'||rule.pattern&&!new RegExp(rule.pattern).test(v))||rule.enum&&!rule.enum.includes(v)||rule.type==='integer'&&(!Number.isSafeInteger(v)||v<rule.minimum))throw Error('Invalid host admission reference');
 }
 if(!Array.isArray(value.deviceIds)||!value.deviceIds.length||value.deviceIds.length>32||new Set(value.deviceIds).size!==value.deviceIds.length||value.deviceIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{16}$/.test(id)))throw Error('Exact host admission targets required');
 const {admissionSha256,...identity}=value;if(digest(identity)!==admissionSha256)throw Error('Host admission digest differs');
 return value;
}
function privateDirectory(directory){
 const st=fs.lstatSync(directory);
 if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(directory)!==directory||st.mode&0o077||process.getuid&&st.uid!==process.getuid())throw Error('Protected host admission directory required');
}
function admissionRoot(config,create=false){
 const native=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
 if(!native)throw Error('Actual native host platform required');
 if(!path.isAbsolute(config.stateDirectory)||path.resolve(config.stateDirectory)!==config.stateDirectory)throw Error('Canonical Pipeline state required');
 const root=path.join(config.stateDirectory,'host-producer-admissions');
 if(native==='win'){
  const custody=require('./customer-controller-windows-custody.cjs');custody.admitWindowsDirectory(config.stateDirectory,false);
  if(create&&!fs.existsSync(root))custody.createPrivateWindowsChild(config.stateDirectory,root);
  custody.admitWindowsDirectory(root,true);return root;
 }
 privateDirectory(config.stateDirectory);
 if(create)try{fs.mkdirSync(root,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 privateDirectory(root);return root;
}

const stamp=s=>[s.dev,s.ino,s.size,s.uid,s.mode,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
function record(file,bytes){
 const value=JSON.parse(bytes);closed(value,schema.required);if(value.kind!==schema.properties.kind.const||!Number.isSafeInteger(value.createdAt)||value.createdAt<1||value.createdAt>Date.now()+120000)throw Error('Unknown host admission record');
 parseRecipe(value.recipe);parseReference(value.admission);if(path.basename(file)!==value.admission.admissionSha256+'.json')throw Error('Host admission filename differs');if(canonical(reference(value.recipe,value.admission.sourceCommit,value.admission.sourceTree))!==canonical(value.admission))throw Error('Frozen recipe differs from host admission');return value;
}
function read(file){
 if(process.platform==='win32')return record(file,require('./customer-controller-windows-custody.cjs').heldPrivateWindowsBytes(file,65536));
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size<1||st.size>65536||st.mode&0o077||process.getuid&&st.uid!==process.getuid()||fs.realpathSync(file)!==file)throw Error('Protected immutable host admission required');
  const bounded=Buffer.alloc(65537);let size=0;while(size<bounded.length){const n=fs.readSync(fd,bounded,size,bounded.length-size,size);if(!n)break;size+=n;}if(size>65536)throw Error('Host admission grew beyond bound');const bytes=bounded.subarray(0,size);if(stamp(st)!==stamp(fs.fstatSync(fd))||stamp(st)!==stamp(fs.lstatSync(file)))throw Error('Host admission changed');
  return record(file,bytes);
 }finally{fs.closeSync(fd);}
}

function recipes(config){
 const values=config.hostControllerProducerRecipes??[];if(!Array.isArray(values)||values.length>20)throw Error('Bounded host recipes required');
 const parsed=values.map(value=>JSON.parse(canonical(parseRecipe(value))));if(new Set(parsed.map(r=>r.recipeId)).size!==parsed.length)throw Error('Ambiguous host producer recipe');return parsed;
}
function revoked(config,ref){
 const values=config.revokedHostProducerRecipeDigests??[];
 if(!Array.isArray(values)||values.length>100||new Set(values).size!==values.length||values.some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v)))throw Error('Closed host recipe revocations required');
 if(values.includes(ref.recipeSha256))throw Error('Frozen host recipe explicitly revoked');
}
function exactProducer(recipe,sha){const {kind,recipeId,policyRevision,repository,branch,...fields}=parseRecipe(recipe);return producer.parse({...fields,kind:'aglit-pipeline-host-producer-v1',sourceCommit:sha});}
async function observeAdmissions({config,platform,sourceCommit,sourceTree}){
 const native=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;if(!native||platform!==native)throw Error('Actual native host platform required');
 const selected=recipes(config).filter(r=>r.platform===platform);if(!selected.length)return [];
 const root=admissionRoot(config,true),lock=path.join(root,'.admission-lock');fs.mkdirSync(lock,{mode:0o700});
 try{
  const names=fs.readdirSync(root).filter(n=>n!=='.admission-lock');if(names.length>256||names.some(n=>! /^[a-f0-9]{64}\.json$/.test(n)))throw Error('Host admission retention requires ownership review');
  const files=names.map(name=>path.join(root,name));
  const historical=process.platform==='win32'&&files.length
   ?require('./customer-controller-windows-custody.cjs').heldPrivateWindowsBatch(files,65536).map((bytes,index)=>record(files[index],bytes))
   :files.map(read);
  for(const recipe of selected){const prior=historical.filter(r=>r.recipe.recipeId===recipe.recipeId);if(prior.some(r=>r.recipe.policyRevision===recipe.policyRevision&&r.admission.recipeSha256!==digest(recipe)))throw Error('Immutable host recipe policy revision changed');if(prior.some(r=>r.recipe.policyRevision>recipe.policyRevision))throw Error('Host recipe policy revision rewind denied');}
  const result=[];let added=0;
  for(const recipe of selected){
   const admission=reference(recipe,sourceCommit,sourceTree);revoked(config,admission);
   // This freezes configured policy only; the existing native build admits actual input bytes.
   const file=path.join(root,admission.admissionSha256+'.json');
   if(fs.existsSync(file)){const existing=historical.find(row=>row.admission.admissionSha256===admission.admissionSha256);if(!existing)throw Error('Host admission appeared after historical custody');if(canonical(existing.admission)!==canonical(admission)||canonical(existing.recipe)!==canonical(recipe))throw Error('Immutable host admission conflict');}
   else{
    if(names.length+added>=256)throw Error('Host admission retention bound reached; preserve referenced records');
    const temporary=path.join(root,'.'+crypto.randomUUID()+'.tmp'),bytes=JSON.stringify({kind:schema.properties.kind.const,createdAt:Date.now(),admission,recipe})+'\n';
    if(Buffer.byteLength(bytes)>65536)throw Error('Host admission record exceeds bound');
    const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    // Exclusive publication: never replace an existing admission or unknown bytes.
    fs.linkSync(temporary,file);fs.unlinkSync(temporary);read(file);added++;
   }
   result.push({platform,sourceCommit,deviceIds:[...recipe.deviceIds],buildFlavor:recipe.buildFlavor??'customer-full',admission});
  }
  return result;
 }finally{fs.rmdirSync(lock);}
}
function materialize({config,job,registered,platform}){
 if(job.action!=='build'||job.deploymentTarget!=='host-controller'||typeof job.hostProducerRecipeId!=='string')throw Error('Explicit host recipe job required');
 const ref=parseReference(job.hostProducerAdmission);revoked(config,ref);
 if(ref.recipeId!==job.hostProducerRecipeId||ref.sourceCommit!==job.sha||ref.platform!==platform||!Array.isArray(job.deviceIds)||!job.deviceIds.length||job.deviceIds.some(id=>!ref.deviceIds.includes(id)))throw Error('Frozen host admission differs from canonical job');
 const record=read(path.join(admissionRoot(config),ref.admissionSha256+'.json'));
 if(canonical(record.admission)!==canonical(ref))throw Error('Original native host admission unavailable');
 const expected=exactProducer(record.recipe,job.sha),configured=config.hostControllerProducers??[];
 if(!Array.isArray(configured)||configured.length>100)throw Error('Bounded ordinary host producers required');
 const matches=configured.map(producer.parse).filter(p=>p.sourceCommit===job.sha&&p.platform===platform&&job.deviceIds.every(id=>p.deviceIds.includes(id)));
 if(matches.length>1||matches.some(p=>canonical(p)!==canonical(expected)))throw Error('Conflicting ordinary and recipe host producer bindings');
 return producer.select({...config,hostControllerProducers:[expected]},job,registered,platform);
}
function assertSource(job,source){
 const ref=parseReference(job.hostProducerAdmission);if(ref.sourceCommit!==job.sha)throw Error('Host admission differs from job source');const git=args=>require('node:child_process').execFileSync('git',['-C',source,...args],{encoding:'utf8',timeout:30000,stdio:['ignore','pipe','ignore']}).trim();
 if(git(['rev-parse','HEAD'])!==ref.sourceCommit||git(['rev-parse','HEAD^{tree}'])!==ref.sourceTree||git(['status','--porcelain','--untracked-files=no']))throw Error('Frozen host admission source/tree changed');
}
// Delivery may run on the other platform. Native storage/source admission belongs
// to the producer; the sealed installer still checks its target platform.
function assertRecipePolicy(config,value){const ref=parseReference(value);revoked(config,ref);return ref;}
module.exports={parseRecipe,parseReference,reference,observeAdmissions,materialize,assertSource,assertRecipePolicy};
