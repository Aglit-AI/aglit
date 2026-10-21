'use strict';
// Protected immutable native recipe admissions. No build, upload or job creation.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const producer=require('./pipeline-host-producer.cjs');
const schema=require('./pipeline-host-producer-admission.schema.json');
const policySchema=require('./pipeline-host-recipe-policy-index.schema.json');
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
function protectedBytes(file,maximum=65536){
 if(process.platform==='win32')return require('./customer-controller-windows-custody.cjs').heldPrivateWindowsBytes(file,maximum);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size<1||st.size>maximum||st.mode&0o077||process.getuid&&st.uid!==process.getuid()||fs.realpathSync(file)!==file)throw Error('Protected immutable host admission required');
  const bounded=Buffer.alloc(maximum+1);let size=0;while(size<bounded.length){const n=fs.readSync(fd,bounded,size,bounded.length-size,size);if(!n)break;size+=n;}if(size>maximum)throw Error('Host admission grew beyond bound');const bytes=bounded.subarray(0,size);if(stamp(st)!==stamp(fs.fstatSync(fd))||stamp(st)!==stamp(fs.lstatSync(file)))throw Error('Host admission changed');
  return bytes;
 }finally{fs.closeSync(fd);}
}
function read(file){return record(file,protectedBytes(file));}
function directory(parent,name,create=false){
 const child=path.join(parent,name);
 if(process.platform==='win32'){
  const custody=require('./customer-controller-windows-custody.cjs');
  if(create&&!fs.existsSync(child))custody.createPrivateWindowsChild(parent,child);
  custody.admitWindowsDirectory(child,true);
 }else{
  privateDirectory(parent);if(create)try{fs.mkdirSync(child,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}privateDirectory(child);
 }
 return child;
}
function shardedFile(root,sha,create=false){
 const records=directory(root,'records-v2',create),shard=directory(records,sha.slice(0,2),create);
 return path.join(shard,sha+'.json');
}
function existingRecord(root,sha){
 const legacy=path.join(root,sha+'.json'),records=path.join(root,'records-v2');
 let modern;
 if(fs.existsSync(records)){
  directory(root,'records-v2');const shard=path.join(records,sha.slice(0,2));
  if(fs.existsSync(shard))modern=shardedFile(root,sha);
 }
 const old=fs.existsSync(legacy),recent=modern&&fs.existsSync(modern);
 if(old&&recent)throw Error('Ambiguous immutable host admission');
 return old?legacy:recent?modern:null;
}
function parsePolicyIndex(value,names){
 closed(value,policySchema.required);
 if(value.kind!==policySchema.properties.kind.const||!Number.isSafeInteger(value.legacyCount)||value.legacyCount!==names.length||value.legacyNamesSha256!==digest(names)||!Array.isArray(value.policies)||value.policies.length>policySchema.properties.policies.maxItems)throw Error('Original host policy index differs from preserved legacy catalog');
 const seen=new Set();
 for(const item of value.policies){closed(item,['recipe','recipeSha256']);const recipe=parseRecipe(item.recipe);if(seen.has(recipe.recipeId)||item.recipeSha256!==digest(recipe))throw Error('Invalid host policy high-water record');seen.add(recipe.recipeId);}
 return value;
}
function rememberPolicy(policies,recipe){
 const prior=policies.find(p=>p.recipe.recipeId===recipe.recipeId),sha=digest(recipe);
 if(prior&&prior.recipe.policyRevision===recipe.policyRevision&&prior.recipeSha256!==sha)throw Error('Immutable host recipe policy revision changed');
 if(prior&&prior.recipe.policyRevision>recipe.policyRevision)throw Error('Host recipe policy revision rewind denied');
 if(!prior){policies.push({recipe,recipeSha256:sha});if(policies.length>policySchema.properties.policies.maxItems)throw Error('Bounded recipe policy catalog reached');return true;}
 if(recipe.policyRevision>prior.recipe.policyRevision){prior.recipe=recipe;prior.recipeSha256=sha;return true;}
 return false;
}
function savePolicyIndex(root,lock,value,initial){
 const file=path.join(root,'recipe-policy-v2.json'),temporary=path.join(lock,'policy-index.tmp'),bytes=JSON.stringify(value)+'\n';
 if(Buffer.byteLength(bytes)>2*1024**2)throw Error('Bounded host policy index required');
 const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 // The original admission lock excludes writers. Publication never replaces an
 // unknown initial index; later updates preserve the complete policy high-water.
 if(initial){fs.linkSync(temporary,file);fs.unlinkSync(temporary);}else fs.renameSync(temporary,file);
 if(process.platform!=='win32'){const fd=fs.openSync(root,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
 protectedBytes(file,2*1024**2);
}
function policyIndex(root,lock,persist=true){
 const names=fs.readdirSync(root),legacy=names.filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).sort();
 if(legacy.length>256||names.some(n=>!legacy.includes(n)&&!['.admission-lock','records-v2','recipe-policy-v2.json'].includes(n)))throw Error('Host admission retention requires ownership review');
 const file=path.join(root,'recipe-policy-v2.json');
 if(fs.existsSync(file))return parsePolicyIndex(JSON.parse(protectedBytes(file,2*1024**2)),legacy);
 if(fs.existsSync(path.join(root,'records-v2')))throw Error('Unindexed host admissions require original-owner reconciliation');
 const files=legacy.map(name=>path.join(root,name));
 const historical=process.platform==='win32'&&files.length
  ?require('./customer-controller-windows-custody.cjs').heldPrivateWindowsBatch(files,65536).map((bytes,index)=>record(files[index],bytes))
  :files.map(read);
 const policies=[];
 // Validate same-version conflicts across every legacy record before reducing
 // to one highest policy per recipe. Preserve every historical admission byte.
 for(const row of historical.slice().sort((a,b)=>a.recipe.policyRevision-b.recipe.policyRevision))rememberPolicy(policies,row.recipe);
 const value={kind:policySchema.properties.kind.const,legacyCount:legacy.length,legacyNamesSha256:digest(legacy),policies};
 parsePolicyIndex(value,legacy);if(persist)savePolicyIndex(root,lock,value,true);return value;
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
function inspectPolicyCatalog(config){
 const root=admissionRoot(config),index=policyIndex(root,null,false),selected=recipes(config);
 const policies=JSON.parse(JSON.stringify(index.policies));for(const recipe of selected)rememberPolicy(policies,recipe);
 return {legacyRecords:index.legacyCount,storedRecipePolicies:index.policies.length,configuredRecipes:selected.length,configuredPolicyCompatible:true,indexPresent:fs.existsSync(path.join(root,'recipe-policy-v2.json')),historicalAdmissionsPreserved:true};
}

function bindObservationConfig(file,config){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||fs.realpathSync(file)!==file)throw Error('Original Host observation config path required');
 const native=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(key=>String(s[key]));
 const before=fs.lstatSync(file,{bigint:true});
 if(!before.isFile()||before.nlink!==1n||before.size<1n||before.size>65536n||process.getuid&&before.uid!==BigInt(process.getuid())||process.platform!=='win32'&&Boolean(before.mode&0o077n))throw Error('Protected original Host observation config required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)),identity=native(before),expected=canonical(config);let original;
 const assert=()=>{
  if(canonical(native(fs.fstatSync(fd,{bigint:true})))!==canonical(identity)||canonical(native(fs.lstatSync(file,{bigint:true})))!==canonical(identity)||fs.realpathSync(file)!==file)throw Error('Original Host observation config identity changed');
  let bytes;
  if(process.platform==='win32')bytes=require('./customer-controller-windows-custody.cjs').heldProtectedWindowsFileBytes(file,65536);
  else{const buffer=Buffer.alloc(65537);let at=0;while(at<buffer.length){const n=fs.readSync(fd,buffer,at,buffer.length-at,at);if(!n)break;at+=n;}bytes=buffer.subarray(0,at);}
  if(BigInt(bytes.length)!==before.size||canonical(JSON.parse(bytes))!==expected||canonical(config)!==expected||original&&!bytes.equals(original)||canonical(native(fs.fstatSync(fd,{bigint:true})))!==canonical(identity)||canonical(native(fs.lstatSync(file,{bigint:true})))!==canonical(identity))throw Error('Original Host observation config or revocations changed');
  if(!original)original=Buffer.from(bytes);
 };
 try{assert();return {assert,close(){fs.closeSync(fd);}};}catch(error){fs.closeSync(fd);throw error;}
}
async function observeAdmissions({config,configPath,platform,sourceCommit,sourceTree}){
 const native=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;if(!native||platform!==native)throw Error('Actual native host platform required');
 const selected=recipes(config).filter(r=>r.platform===platform);if(!selected.length)return [];
 for(const recipe of selected)revoked(config,reference(recipe,sourceCommit,sourceTree));
 const configuration=bindObservationConfig(configPath,config);
 try{
 const root=admissionRoot(config,true),priorRecords=new Map(),inputScopes=[];
 const heldRecord=file=>{
  const identity=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(key=>String(s[key]));
  const before=fs.lstatSync(file,{bigint:true}),bytes=protectedBytes(file),native=identity(before);
  if(canonical(native)!==canonical(identity(fs.lstatSync(file,{bigint:true}))))throw Error('Original Host admission control changed');
  return {file,native,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),value:record(file,bytes)};
 };
 try{for(const recipe of selected){
  const admission=reference(recipe,sourceCommit,sourceTree),file=existingRecord(root,admission.admissionSha256);
  // An unchanged immutable record already protects these exact inputs. A
  // no-change source observation must not append reader audit rows forever.
  if(file){const original=heldRecord(file);if(canonical(original.value.admission)!==canonical(admission)||canonical(original.value.recipe)!==canonical(recipe))throw Error('Immutable host admission conflict');priorRecords.set(admission.admissionSha256,original);}
  else inputScopes.push(await require('./package-output-use.cjs').beginOwnedPaths(Object.values(recipe.inputs).flatMap(input=>[input.path,path.dirname(input.path)]),'pipeline-host-admission-publication-input'));
 }}
 catch(error){for(const scope of inputScopes.reverse())try{await scope.close();}catch{/* No payload read; incomplete evidence remains protected. */}throw error;}
 let published=false,publicationStarted=false,held=false,lock;
 try{
  lock=path.join(root,'.admission-lock');fs.mkdirSync(lock,{mode:0o700});held=true;
  publicationStarted=true;
  configuration.assert();
  const index=policyIndex(root,lock);let changed=false;
  for(const recipe of selected)if(rememberPolicy(index.policies,recipe))changed=true;
  // Reserve a higher policy before publishing a source admission, so an
  // interrupted observation cannot subsequently accept an older configuration.
  if(changed)savePolicyIndex(root,lock,index,false);
  const result=[];
  for(const recipe of selected){
   const admission=reference(recipe,sourceCommit,sourceTree);revoked(config,admission);
   configuration.assert();
   // This freezes configured policy only; the existing native build admits actual input bytes.
   const existingFile=existingRecord(root,admission.admissionSha256);
   const prior=priorRecords.get(admission.admissionSha256);
   if(prior){if(existingFile!==prior.file)throw Error('Original Host admission control disappeared');const current=heldRecord(existingFile);if(current.sha256!==prior.sha256||canonical(current.native)!==canonical(prior.native))throw Error('Original Host admission control changed before publication');}
   if(existingFile){const existing=read(existingFile);if(canonical(existing.admission)!==canonical(admission)||canonical(existing.recipe)!==canonical(recipe))throw Error('Immutable host admission conflict');}
   else{
    const file=shardedFile(root,admission.admissionSha256,true),temporary=path.join(lock,'admission-'+crypto.randomUUID()+'.tmp'),bytes=JSON.stringify({kind:schema.properties.kind.const,createdAt:Date.now(),admission,recipe})+'\n';
    if(Buffer.byteLength(bytes)>65536)throw Error('Host admission record exceeds bound');
    const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    // Exclusive publication: never replace an existing admission or unknown bytes.
    fs.linkSync(temporary,file);fs.unlinkSync(temporary);read(file);
    if(process.platform!=='win32'){const fd=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
   }
   result.push({platform,sourceCommit,deviceIds:[...recipe.deviceIds],buildFlavor:recipe.buildFlavor??'customer-full',admission});
  }
  configuration.assert();published=true;return result;
 }finally{
  if(held){fs.rmdirSync(lock);if(process.platform!=='win32'){const fd=fs.openSync(root,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}}
  if(published)configuration.assert();
  if(published||!publicationStarted){const closed=await Promise.allSettled(inputScopes.reverse().map(scope=>scope.close()));if(closed.some(row=>row.status==='rejected'))throw Error('Host admission input reader close unconfirmed; original inputs preserved');}
 }
 }finally{configuration.close();}
}
function materialize({config,job,registered,platform}){
 if(job.action!=='build'||job.deploymentTarget!=='host-controller'||typeof job.hostProducerRecipeId!=='string')throw Error('Explicit host recipe job required');
 const ref=parseReference(job.hostProducerAdmission);revoked(config,ref);
 if(ref.recipeId!==job.hostProducerRecipeId||ref.sourceCommit!==job.sha||ref.platform!==platform||!Array.isArray(job.deviceIds)||!job.deviceIds.length||job.deviceIds.some(id=>!ref.deviceIds.includes(id)))throw Error('Frozen host admission differs from canonical job');
 const file=existingRecord(admissionRoot(config),ref.admissionSha256);if(!file)throw Error('Original native host admission unavailable');
 const record=read(file);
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
module.exports={inspectPolicyCatalog,parseRecipe,parseReference,reference,observeAdmissions,materialize,assertSource,assertRecipePolicy};
