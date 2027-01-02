'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {createRequire} = require('node:module');
const {toolchainPath}=require('./store-controller-toolchain.cjs');

function bootstrapPackageManifest(name,parent) {
  const resolver=createRequire(path.join(parent,'package.json'));
  try{return resolver.resolve(name+'/package.json');}
  catch(error){
    if(error.code!=='ERR_PACKAGE_PATH_NOT_EXPORTED')throw error;
    let directory=path.dirname(resolver.resolve(name));
    for(let depth=0;depth<8;depth++){
      const file=path.join(directory,'package.json');
      if(fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).name===name)return file;
      directory=path.dirname(directory);
    }
    throw Error('Canonical bootstrap package manifest unavailable');
  }
}
function bootstrapDependencies(repository) {
  const cli=path.join(repository,'packages/cli'),normal={dependencies:cli,dependencyRoot:repository,verify:()=>{}};
  try{
    if(['@clack/prompts','yaml','yauzl','npm'].every(name=>fs.realpathSync(bootstrapPackageManifest(name,cli)).startsWith(repository+path.sep)))return normal;
  }catch(error){if(!['MODULE_NOT_FOUND','ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code))throw error;}
  const producer=toolchainPath();
  const link=path.join(repository,producer,'node_modules');
  let linked;try{linked=fs.lstatSync(link);}catch(error){if(error.code==='ENOENT')return normal;throw error;}
  if(!linked.isSymbolicLink())return normal;
  const modules=fs.realpathSync(link),directory=path.dirname(modules),projects=path.dirname(directory),leaf=path.basename(directory);
  const short=projects===path.join(repository,'node_modules/h')&&/^[a-f0-9]{32}$/.test(leaf);
  const full=projects===path.join(repository,'node_modules/.pipeline-host-projects')&&/^[a-f0-9]{64}$/.test(leaf);
  // Other ordinary workspace links never become a home/global dependency fallback.
  if(!short&&!full)return normal;
  if(path.basename(modules)!=='node_modules'||fs.realpathSync(directory)!==directory)throw Error('Canonical projected Host dependencies required');
  const projectionUse=require('./pipeline-host-projection-lifecycle.cjs').beginReader(repository,directory,'bootstrap');
  try{
  const observations=[];
  const read=(file,maximum,privateFile=false)=>{
    const stat=fs.lstatSync(file),stamp=s=>[s.dev,s.ino,s.nlink,s.mode,s.uid,s.size,s.mtimeMs,s.ctimeMs].join(':');
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>maximum||fs.realpathSync(file)!==file||
      privateFile&&process.getuid&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Protected current Host dependency inputs required');
    const bytes=fs.readFileSync(file);if(stamp(fs.lstatSync(file))!==stamp(stat))throw Error('Host dependency input changed');
    observations.push(()=>{if(stamp(fs.lstatSync(file))!==stamp(stat)||!fs.readFileSync(file).equals(bytes))throw Error('Host dependency input changed');});
    return bytes;
  };
  const owned=fs.lstatSync(directory);
  if(!owned.isDirectory()||owned.isSymbolicLink()||process.getuid&&(owned.uid!==process.getuid()||(owned.mode&0o077)))throw Error('Private projected Host dependencies required');
  const ownerBytes=read(path.join(directory,'.inputs.json'),1024**2,true),owner=JSON.parse(ownerBytes);
  const protocol=short?'aglit-host-dependencies-v6-win-source-workspaces-copy':'aglit-host-dependencies-v4-source-workspaces-copy';
  const digest=crypto.createHash('sha256').update(ownerBytes).digest('hex');
  if(!owner||Object.keys(owner).sort().join(',')!=='files,protocol'||owner.protocol!==protocol||
    (short?digest.slice(0,32):digest)!==leaf||!Array.isArray(owner.files)||owner.files.length<4||owner.files.length>64)throw Error('Original Host workspace projection required');
  const files=new Map();
  for(const row of owner.files){
    if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||path.isAbsolute(row[0])||row[0].includes('\\')||row[0].split('/').some(x=>!x||x==='.'||x==='..')||files.has(row[0])||!/^[a-f0-9]{64}$/.test(row[1]))throw Error('Closed Host projection inventory required');
    const bytes=read(path.join(directory,row[0]),32*1024**2,true);
    if(crypto.createHash('sha256').update(bytes).digest('hex')!==row[1])throw Error('Original Host projection bytes changed');files.set(row[0],bytes);
  }
  const host=JSON.parse(read(path.join(repository,producer,'package.json'),1024**2)),root=JSON.parse(read(path.join(repository,'package.json'),1024**2));
  if(host.name!==(producer==='packages/host-app'?'@aglit-ai/host-app':'@aglit-ai/desktop-store-controller')||host.devDependencies?.['@aglit-ai/cli']!=='workspace:*'||['source-workspaces.json','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc'].some(name=>!files.has(name)))throw Error('Current Host CLI workspace declaration required');
  const resolver=createRequire(path.join(directory,'package.json')),parser=fs.realpathSync(resolver.resolve('yaml/package.json'));
  if(!parser.startsWith(modules+path.sep)||JSON.parse(fs.readFileSync(parser)).version!==root.devDependencies?.yaml||host.devDependencies?.yaml!==root.devDependencies?.yaml)throw Error('Frozen projected YAML tool required');
  const yaml=resolver('yaml'),parse=bytes=>{
    const docs=yaml.parseAllDocuments(bytes.toString('utf8'),{uniqueKeys:true});
    if(docs.length<1||docs.length>2||docs.some(d=>d.errors.length))throw Error('Closed current dependency lock required');
    return docs.at(-1).toJS({maxAliasCount:0});
  };
  const lock=parse(read(path.join(repository,'pnpm-lock.yaml'),32*1024**2)),projectedLock=parse(files.get('pnpm-lock.yaml'));
  const projected=JSON.parse(files.get('package.json')),workspace=JSON.parse(files.get('source-workspaces.json'));
  const canonical=value=>JSON.stringify(value,(_key,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
  if(lock.lockfileVersion!=='9.0'||projectedLock.lockfileVersion!=='9.0'||!workspace||Object.keys(workspace).sort().join(',')!=='kind,packages'||workspace.kind!=='aglit-host-source-workspaces-v1'||!Array.isArray(workspace.packages)||workspace.packages.length<1||workspace.packages.length>2||projected.name!==host.name)throw Error('Current projected Host workspace proof required');
  const names=new Set(),qualifiedRegistryRows=new Map();
  for(const item of workspace.packages){
    const expected=item?.name==='@aglit-ai/cli'?'packages/cli':item?.name==='@aglit-ai/host-setup-shared'?'packages/host-setup-shared':null;
    if(!expected||names.has(item.name)||Object.keys(item).sort().join(',')!=='directory,importer,manifest,name,pin,section'||item.directory!==expected||item.section!=='devDependencies'||item.pin!=='workspace:*'||host.devDependencies?.[item.name]!=='workspace:*')throw Error('Closed current source workspace required');names.add(item.name);
    const manifest=JSON.parse(read(path.join(repository,expected,'package.json'),1024**2));
    const linked=lock.importers?.[producer]?.devDependencies?.[item.name];
    if(manifest.name!==item.name||canonical(item.manifest)!==canonical(manifest)||canonical(item.importer)!==canonical(lock.importers?.[expected])||canonical(linked)!==canonical({specifier:'workspace:*',version:'link:'+path.posix.relative(producer,expected)}))throw Error('Current source workspace projection changed');
    for(const section of ['dependencies','devDependencies','optionalDependencies'])for(const [name,pin]of Object.entries(manifest[section]??{})){
      const original=item.importer[section]?.[name],slots=['dependencies','devDependencies','optionalDependencies'].filter(key=>projected[key]?.[name]!==undefined);
      const selected=slots.length===1?projectedLock.importers?.['.']?.[slots[0]]?.[name]:undefined;
      const originalMatch=projected[slots[0]]?.[name]===pin&&canonical(selected)===canonical(original);
      // The producer reuses a Host dependency when both frozen resolutions agree,
      // even when the workspace and Host declared different ranges.
      const hostMatch=['dependencies','devDependencies','optionalDependencies'].some(section=>
        host[section]?.[name]===projected[slots[0]]?.[name]&&
        canonical(lock.importers?.[producer]?.[section]?.[name])===canonical(selected));
      const workspaceMatch=qualifiedRegistryRows.has(name)&&canonical(qualifiedRegistryRows.get(name))===canonical(selected);
      if(!original||original.specifier!==pin||slots.length!==1||!selected||canonical({...selected,specifier:pin})!==canonical(original)||(!originalMatch&&!hostMatch&&!workspaceMatch))throw Error('Exact projected CLI registry dependencies required');
      qualifiedRegistryRows.set(name,selected);
    }
  }
  if(!names.has('@aglit-ai/cli'))throw Error('Original projected CLI workspace required');
  for(const name of ['@aglit-ai/cli','@aglit-ai/host-setup-shared'])if((host.devDependencies?.[name]==='workspace:*')!==names.has(name))throw Error('Complete current Host workspace projection required');
  return {dependencies:directory,dependencyRoot:directory,projectionRoot:directory,projectionUse,verify:()=>{
    if(!fs.lstatSync(link).isSymbolicLink()||fs.realpathSync(link)!==modules)throw Error('Original Host dependency link changed');for(const verify of observations)verify();
  }};
  }catch(error){try{projectionUse?.close();}catch{/* Preserve unresolved native custody. */}throw error;}
}

// Public bootstrap tools only. The original packaged Node runs this small CLI
// seed; its normal verified npm updater selects the current compatible release.
function prepareMiniComputerCli(runtimeDirectory, options = {}) {
  const repository=path.resolve(__dirname,'../..');
  const selected=options.dependencies===undefined?bootstrapDependencies(repository):{dependencies:options.dependencies,dependencyRoot:options.dependencyRoot??options.dependencies,verify:()=>{}};
  const explicit=selected.projectionRoot??selected.dependencies;
  const pool=path.dirname(explicit),projection=path.dirname(pool)===path.join(repository,'node_modules')&&['.pipeline-host-projects','h'].includes(path.basename(pool));
  const use=Object.hasOwn(selected,'projectionUse')?selected.projectionUse:(projection?require('./pipeline-host-projection-lifecycle.cjs').beginReader(repository,explicit,'bootstrap'):null);
  // An ordinary failure may close only a positively joined finite input scope.
  // Aborts, spawn errors and unresolved commands leave its receipt protected.
  try{
    const value=prepareMiniComputerCliWithReader(runtimeDirectory,options,selected,use);
    use?.close();return value;
  }catch(error){try{use?.close();}catch{/* Preserve unresolved native custody. */}throw error;}
}
function prepareMiniComputerCliWithReader(runtimeDirectory, options, selected, use) {
  const execFileSync=use?use.execFileSync:require('node:child_process').execFileSync;
  const repository = path.resolve(__dirname,'../..'), source = path.join(repository,'packages/cli');
  const manifest = JSON.parse(fs.readFileSync(path.join(source,'package.json'),'utf8'));
  if (manifest.name !== '@aglit-ai/cli' || !/^\d+\.\d+\.\d+$/.test(manifest.version)) throw Error('Canonical CLI source required');
  const target = path.join(runtimeDirectory,'mini-computer-cli');
  const dependencies = selected.dependencies, dependencyRoot = fs.realpathSync(selected.dependencyRoot);
  if(!fs.realpathSync(dependencies).startsWith(dependencyRoot+path.sep)&&fs.realpathSync(dependencies)!==dependencyRoot)
    throw Error('Bootstrap dependency lookup is outside its admitted source');
  let count = 0, bytes = 0;
  function copy(from,to) {
    if (/\.(?:d\.ts|map)$/.test(from)) return;
    const stat = fs.lstatSync(from);
    if (stat.isSymbolicLink()) throw Error('Bootstrap package links are not admitted');
    if (stat.isDirectory()) {
      fs.mkdirSync(to,{recursive:true,mode:0o755});
      for (const name of fs.readdirSync(from).sort()) {
        if (name === '.bin') continue;
        copy(path.join(from,name),path.join(to,name));
      }
    } else {
      if (!stat.isFile() || ++count > 15000 || (bytes += stat.size) > 128*1024**2) throw Error('Bounded public CLI bootstrap required');
      fs.mkdirSync(path.dirname(to),{recursive:true,mode:0o755});
      fs.copyFileSync(from,to); fs.chmodSync(to,stat.mode & 0o111 ? 0o755 : 0o644);
      const after = fs.lstatSync(from);
      if (['dev','ino','size','mtimeMs','ctimeMs'].some(key=>stat[key]!==after[key])) throw Error('Bootstrap source changed during copy');
    }
  }
  fs.mkdirSync(target,{recursive:true,mode:0o755});
  // Share the closed public npm source inventory; tests and development-only
  // modules never become an unscanned second publication inside the Host.
  const compilerManifest=bootstrapPackageManifest('typescript',dependencies);
  if(!fs.realpathSync(compilerManifest).startsWith(dependencyRoot+path.sep)||
    JSON.parse(fs.readFileSync(compilerManifest,'utf8')).version!==manifest.devDependencies?.typescript)
    throw Error('Exact admitted CLI TypeScript compiler required');
  const typescript=createRequire(path.join(dependencies,'package.json'))('typescript');
  const publication=require('./npm-package-release.cjs');
  publication.prepare(target,{bootstrap:true,typescript});
  const pins=require('./customer-cli-bootstrap-vendors.json');
  if(pins.kind!=='aglit-cli-bootstrap-vendors-v1')throw Error('Reviewed public bootstrap vendor pins required');
  function dependency(name,parent,to,ancestors=new Set()) {
    const entry = bootstrapPackageManifest(name,parent);
    const directory = fs.realpathSync(path.dirname(entry));
    if (!directory.startsWith(dependencyRoot+path.sep)) throw Error('Bootstrap dependency resolved outside its admitted source');
    if (ancestors.has(directory)) throw Error('Bootstrap dependency cycle is unsupported');
    const value = JSON.parse(fs.readFileSync(entry,'utf8'));
    if (value.name !== name) throw Error('Bootstrap dependency identity differs');
    const pin=pins.packages[name];
    if(!pin||pin.version!==value.version)throw Error('Reviewed bootstrap vendor version required');
    try {
      execFileSync(options.python??process.env.PYTHON??'python3',['-I',path.join(__dirname,'verify-cli-bootstrap-vendor.py')],{
        input:JSON.stringify({name,directory,...pin}),encoding:'utf8',windowsHide:true,
        timeout:process.platform==='win32'?180000:60000,stdio:['pipe','pipe','pipe'],
      });
    } catch (error) {
      if (error.code!=='ETIMEDOUT') throw error;
      throw Error('Timed out verifying the pinned CLI dependency '+name+'@'+value.version,{cause:error});
    }
    // npm's official package includes its own complete dependency tree.
    if (name === 'npm') { copy(directory,to); return; }
    fs.mkdirSync(to,{recursive:true,mode:0o755});
    for (const leaf of fs.readdirSync(directory).sort()) if (leaf !== 'node_modules') copy(path.join(directory,leaf),path.join(to,leaf));
    const next = new Set([...ancestors,directory]);
    for (const child of Object.keys(value.dependencies ?? {}).sort()) dependency(child,directory,path.join(to,'node_modules',child),next);
  }
  for (const name of Object.keys(manifest.dependencies).sort()) dependency(name,dependencies,path.join(target,'node_modules',name));
  dependency('npm',dependencies,path.join(runtimeDirectory,'node_modules/npm'));
  const qualification=path.join(path.dirname(runtimeDirectory),'cli-publication');
  fs.mkdirSync(qualification,{mode:0o700});
  const packed=JSON.parse(execFileSync(process.execPath,[path.join(runtimeDirectory,'node_modules/npm/bin/npm-cli.js'),'pack',target,'--pack-destination',qualification,'--ignore-scripts','--json'],{encoding:'utf8',windowsHide:true,timeout:60000,stdio:['ignore','pipe','pipe']}));
  if(packed.length!==1||path.basename(packed[0].filename)!==packed[0].filename)throw Error('Closed public CLI package required');
  execFileSync(options.python??process.env.PYTHON??'python3',[path.join(__dirname,'scan-npm-release.py'),path.join(qualification,packed[0].filename)],{
    input:JSON.stringify({kind:'aglit-cli-scan-input-v1',privacyPolicy:require('./release-privacy-policy.cjs').readPolicy(),cliMembers:publication.sourceFiles(undefined,true).map(name=>'package/'+name).sort()}),encoding:'utf8',windowsHide:true,timeout:process.platform==='win32'?180000:60000,stdio:['pipe','pipe','pipe'],
  });
  selected.verify();
  return {kind:'aglit-mini-computer-cli-bootstrap-v1',entry:'mini-computer-cli/bin/aglit-mini-computer.cjs',files:count,bytes};
}
function prepareBootstrapArchive(output, options = {}) {
  if (fs.existsSync(output)) throw Error('Existing CLI bootstrap preparation preserved');
  fs.mkdirSync(output,{recursive:true,mode:0o700});
  const stage = path.join(output,'stage');fs.mkdirSync(stage,{mode:0o700});
  prepareMiniComputerCli(stage,options);
  const inventory=require('../../packages/host-setup-shared/src/contracts/customer-cli-bootstrap-tree.cjs').inspectCustomerCliBootstrapTree(stage);
  const contract = require('../../packages/host-setup-shared/src/contracts/customer-cli-bootstrap.cjs');
  const archive = path.join(output,contract.archiveName);
  const python = options.python ?? process.env.PYTHON ?? 'python3';
  if(options.packagedTree){
    const {archive:bytes}=require('../../packages/host-setup-shared/src/contracts/desktop-mac-cli-bootstrap.cjs').createDesktopMacCliBootstrap(stage);
    fs.writeFileSync(archive,bytes,{flag:'wx',mode:0o600});
  }else execFileSync(python,['-I','-c',String.raw`import os,sys,zipfile,stat,re
root,out=sys.argv[1:];files=[]
if os.name=='nt':
 assert all(re.match(r'^[A-Za-z]:\\',p) and os.path.realpath(p)==p for p in (root,out))
 root='\\\\?\\'+root;out='\\\\?\\'+out
for directory,_,names in os.walk(root):
 for name in names: files.append(os.path.relpath(os.path.join(directory,name),root).replace(os.sep,'/'))
with zipfile.ZipFile(out,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as archive:
 for name in sorted(files):
  file=os.path.join(root,*name.split('/'));s=os.lstat(file);assert stat.S_ISREG(s.st_mode)
  info=zipfile.ZipInfo(name,(1980,1,1,0,0,0));info.create_system=3;info.external_attr=(stat.S_IFREG|stat.S_IMODE(s.st_mode))<<16;info.compress_type=zipfile.ZIP_DEFLATED
  with open(file,'rb') as source: archive.writestr(info,source.read())
`,stage,archive],{windowsHide:true,timeout:process.platform==='win32'?180000:60000,stdio:['ignore','pipe','pipe']});
  const descriptor = contract.parseCustomerCliBootstrap({
    kind:'aglit-customer-cli-bootstrap-v1',protocol:1,
    cliVersion:JSON.parse(fs.readFileSync(path.join(stage,'mini-computer-cli/package.json'),'utf8')).version,
    archiveBytes:fs.statSync(archive).size,archiveSha256:crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),
    ...inventory,
  });
  const manifest = path.join(output,contract.descriptorName);fs.writeFileSync(manifest,JSON.stringify(descriptor)+'\n',{flag:'wx',mode:0o600});
  return {archive,manifest,descriptor};
}
function hostCliBootstrapInputFingerprint(sourceRoot, desktop = false, packagedTree = false) {
  const root=fs.realpathSync(sourceRoot), fingerprint=crypto.createHash('sha256');
  const producer=desktop?'packages/desktop-app/package.json':toolchainPath()+'/package.json';
  const paths=['packages/cli/bin','packages/cli/src','packages/cli/package.json','packages/cli/README.md',producer,'packages/host-setup-shared/package.json','package.json','pnpm-lock.yaml',
    'scripts/deploy/prepare-mini-computer-cli.cjs','scripts/deploy/pipeline-host-projection-lifecycle.cjs','scripts/deploy/pipeline-host-projection-lifecycle.schema.json','scripts/deploy/customer-cli-bootstrap-vendors.json','scripts/deploy/verify-cli-bootstrap-vendor.py',
    'scripts/deploy/npm-package-release.cjs','scripts/deploy/scan-npm-release.py','packages/host-setup-shared/src/contracts/customer-cli-bootstrap.schema.json',
    'packages/host-setup-shared/src/contracts/customer-cli-bootstrap.cjs','packages/host-setup-shared/src/contracts/customer-cli-bootstrap-tree.cjs'];
  function capture(relative) {
    const file=path.join(root,relative),stat=fs.lstatSync(file);
    if(stat.isSymbolicLink())throw Error('Original CLI bootstrap source required');
    if(stat.isDirectory())for(const name of fs.readdirSync(file).sort())capture(relative+'/'+name);
    else {if(!stat.isFile()||stat.size>8*1024**2)throw Error('Bounded CLI source required');fingerprint.update(relative+'\0');fingerprint.update(fs.readFileSync(file));}
  }
  if(packagedTree) paths.push('packages/host-setup-shared/src/contracts/desktop-mac-cli-bootstrap.cjs');
  for(const relative of paths)capture(relative);
  return fingerprint.digest('hex');
}
function prepareHostCliBootstrap(sourceRoot, {desktop=false,packagedTree=false} = {}) {
  const root=fs.realpathSync(sourceRoot);
  if(root!==fs.realpathSync(path.resolve(__dirname,'../..')))throw Error('Original Host bootstrap source required');
  const archiveOptions=desktop?{dependencies:path.join(root,'packages/cli'),dependencyRoot:root,packagedTree}:{};
  const packageRoot=require('./pipeline-package-root.cjs').pipelinePackageRoot(root);
  // Node's Windows package-import resolver cannot load npm/chalk under the long
  // source projection path. Keep the full fingerprint in a fixed native cache.
  const cache=process.platform==='win32'?path.join(require('node:os').homedir(),'.aglit-ai','pipelines','host-cli-bootstrap'):path.join(packageRoot,'artifacts','host-cli-bootstrap');
  const output=path.join(cache,hostCliBootstrapInputFingerprint(root,desktop,packagedTree));
  const contract=require('../../packages/host-setup-shared/src/contracts/customer-cli-bootstrap.cjs');
  let prepared;
  if(fs.existsSync(output)) {
    const archive=path.join(output,contract.archiveName),manifest=path.join(output,contract.descriptorName);
    const descriptor=contract.parseCustomerCliBootstrap(JSON.parse(fs.readFileSync(manifest,'utf8'))),bytes=fs.readFileSync(archive);
    if(bytes.length!==descriptor.archiveBytes||crypto.createHash('sha256').update(bytes).digest('hex')!==descriptor.archiveSha256)throw Error('Existing CLI bootstrap capsule differs; preserved');
    // A cached descriptor is not a privacy/provenance capability. Reconstruct
    // from the current closed source and pinned registry vendors before reuse.
    // Node's own package-import resolver still hits a Windows path boundary for
    // npm/chalk even when native filesystem reads use extended paths. Keep the
    // private reconstruction under this same Pipeline root, shorter than the
    // admitted fingerprint cache instead of appending another long suffix.
    // Rebuild from the admitted source toolchain. The public capsule deliberately
    // excludes development dependencies, including the TypeScript compiler.
    const qualification=path.join(path.dirname(output),'q-'+crypto.randomUUID());
    const qualified=prepareBootstrapArchive(qualification,archiveOptions);
    try {
      if(!fs.readFileSync(qualified.archive).equals(bytes)||JSON.stringify(qualified.descriptor)!==JSON.stringify(descriptor)||
      packagedTree&&!require('../../packages/host-setup-shared/src/contracts/desktop-mac-cli-bootstrap.cjs').createDesktopMacCliBootstrap(path.join(output,'stage')).archive.equals(bytes))
        throw Error('Cached CLI bootstrap differs from qualified public inputs; preserved');
    } finally {
      // Preparation returned only after its finite native readers joined.
      // Retain the selected capsule; retire this disposable reconstruction.
      fs.rmSync(qualification,{recursive:true});
    }
    prepared={archive,manifest,descriptor};
  } else {
    // Prepare beside the cache and publish it with one rename. An interrupted
    // preparation then never leaves a folder that later builds read as a capsule.
    const pending=path.join(path.dirname(output),'p-'+crypto.randomUUID());
    try{prepareBootstrapArchive(pending,archiveOptions);fs.renameSync(pending,output);}
    catch(error){fs.rmSync(pending,{recursive:true,force:true});throw error;}
    const archive=path.join(output,contract.archiveName),manifest=path.join(output,contract.descriptorName);
    prepared={archive,manifest,descriptor:contract.parseCustomerCliBootstrap(JSON.parse(fs.readFileSync(manifest,'utf8')))};
  }
  const manifestBytes=fs.readFileSync(prepared.manifest);
  require('./host-release-privacy.cjs').assertPublicHostBytes(manifestBytes);
  return {...prepared,
    // Only this exact, fully qualified archive avoids a meaningless compressed
    // byte scan. All CLI source and vendor members were inspected above.
    verifiedResource:(name,bytes)=>name===contract.archiveName&&Buffer.isBuffer(bytes)&&bytes.length===prepared.descriptor.archiveBytes&&crypto.createHash('sha256').update(bytes).digest('hex')===prepared.descriptor.archiveSha256,
    packagedTree:packagedTree?path.join(output,'stage'):undefined,
    resources:[...(!packagedTree?[{from:prepared.archive,to:contract.archiveName}]:[]),
      {from:prepared.manifest,to:contract.descriptorName}]};
}
module.exports = {prepareMiniComputerCli,prepareBootstrapArchive,prepareHostCliBootstrap,hostCliBootstrapInputFingerprint,bootstrapDependencies};
