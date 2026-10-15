'use strict';
// Cloud compilation only. This recipe never configures signing credentials.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {startStage}=require('../../../scripts/deploy/build-stage.cjs');
const appRoot=path.resolve(__dirname,'..'),root=path.resolve(appRoot,'../..');
const local=process.argv[2]==='--local';
if(process.argv.length!==(local?5:2))throw Error('Unknown unsigned compiler arguments');
if(!local&&path.resolve(process.env.EAS_BUILD_WORKINGDIR||'')!==root)throw Error('Cloud repository root is not bound');
const recipe=JSON.parse(fs.readFileSync(local?process.argv[3]:path.join(appRoot,'.eas/unsigned-release.json'),'utf8'));
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
if(!/^[a-f0-9]{40}$/.test(recipe.source)||(local?process.env.AGLIT_DEPLOY_SOURCE_REVISION:process.env.EAS_BUILD_GIT_COMMIT_HASH)!==recipe.source||!/^[A-Z0-9]{10}$/.test(recipe.prefix)||local&&(recipe.compiler!=='local-xcode'||recipe.runId!==process.env.AGLIT_IOS_BUILD_RUN_ID))throw Error('Unsigned source binding failed');
for(const [file,hash] of Object.entries(recipe.files)){
 if(file.startsWith('/')||file.split('/').includes('..')||!file.startsWith('packages/')&&!file.startsWith('scripts/')&&!file.startsWith('patches/')&&!['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc'].includes(file))throw Error('Invalid source path');
 if(digest(fs.readFileSync(path.join(root,file)))!==hash)throw Error('Unsigned source changed: '+file);
}
const app=JSON.parse(fs.readFileSync(path.join(appRoot,'app.json'))),pkg=JSON.parse(fs.readFileSync(path.join(appRoot,'package.json')));
if(app.expo.ios.bundleIdentifier!=='ai.aglit.mobile'||pkg.version!==recipe.version||app.expo.version!==recipe.version||String(app.expo.ios.buildNumber)!==recipe.build)throw Error('Unsigned version mismatch');
// The Xcode launcher bypasses RN's shell wrapper, so retain the same upstream
// module/dependency cache configuration that wrapper normally supplies.
const reactNativeCacheConfig=path.join(path.dirname(require.resolve('react-native/package.json')),'scripts/xcode/ccache.conf');
if(!fs.statSync(reactNativeCacheConfig).isFile())throw Error('React Native compiler cache configuration missing');
const env={...process.env,CCACHE_CONFIGPATH:reactNativeCacheConfig,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',EXPO_NO_DOTENV:'1',CCACHE_BASEDIR:root};
for(const key of Object.keys(env))if(/^(APPLE_|ASC_|APP_STORE_CONNECT_|CSC_|ANDROID_KEY)/.test(key))throw Error('Signing material is forbidden in the unsigned compiler environment');
const run=(cmd,args,cwd=appRoot,childEnv=env)=>{
 const finish=cmd==='xcodebuild'?startStage('mobile-ios','compile'):()=>{};
 try{const result=local&&cmd==='xcodebuild'?execFileSync(process.execPath,[path.join(root,'scripts/dev/low-resource-run.js'),'--',cmd,...args],{cwd,env:{...childEnv,IDEBuildOperationMaxNumberOfConcurrentCompileTasks:'1',SWIFT_MAXIMUM_COMPILE_JOBS:'1'},stdio:'inherit',timeout:3600000}):execFileSync(cmd,args,{cwd,env:childEnv,stdio:'inherit',timeout:3600000});finish('succeeded');return result;}catch(error){finish('failed');throw error;}
};
const output=local?path.resolve(process.argv[4]):path.join(appRoot,'unsigned-output');
if(local&&(!path.isAbsolute(process.argv[3])||!path.isAbsolute(process.argv[4])||path.dirname(process.argv[3])!==path.dirname(output)||path.basename(output)!=='unpacked'||output.startsWith(root+path.sep)))throw Error('Local unsigned output must be isolated from source');
fs.mkdirSync(output);
// CocoaPods hashes JSON.pretty_generate output. JSON 2.18 normalized empty arrays;
// match the reviewed lockfile's serializer instead of accepting changed checksums.
if(local){
 // The installed CocoaPods wrapper selects its own supported Ruby runtime;
 // /usr/bin/ruby is obsolete even when the Xcode/Pods tools are current.
 if(execFileSync('pod',['--version'],{env,encoding:'utf8'}).trim()!=='1.16.2')throw Error('Pinned CocoaPods version unavailable');
 run('pod',['install','--deployment'],path.join(appRoot,'ios'));
}else{
 const gems=path.join(output,'tooling/gems');
 const gemPath=execFileSync('ruby',['-e','puts Gem.path.join(File::PATH_SEPARATOR)'],{env,encoding:'utf8'}).trim();
 const podEnv={...env,GEM_HOME:gems,GEM_PATH:gems+path.delimiter+gemPath};
 run('gem',['install','json','--version','2.18.0','--no-document','--install-dir',gems],appRoot,podEnv);
 run('ruby',['-e','gem "json", "2.18.0"; gem "cocoapods", "1.16.2"; load Gem.bin_path("cocoapods", "pod", "1.16.2")','--','install','--deployment'],path.join(appRoot,'ios'),podEnv);
}
const compiledResources=local&&recipe.compiledResources?require('../../../scripts/deploy/ios-compiled-resources.cjs').applyCompiledResources(root,recipe.source,recipe.compiledResources,env):null;
if(env.USE_CCACHE!=='1')throw Error('Unsigned compiler cache must be enabled');
run('ccache',['--zero-stats']);
run('ccache',['--show-stats','--verbose']);
const archive=path.join(output,'AglitAI.xcarchive');
// Keep scratch job-owned but at a stable relative path under CCACHE_BASEDIR.
// External per-job receipt paths otherwise become different compiler inputs.
const toolchain=local?digest(Buffer.from([
 execFileSync('xcodebuild',['-version'],{env,encoding:'utf8'}),
 execFileSync('xcrun',['--sdk','iphoneos','--show-sdk-build-version'],{env,encoding:'utf8'}),
 process.arch,
].join('\n'))).slice(0,20):null;
const derived=local?path.join(appRoot,'ios/build/local-compiler',toolchain):path.join(output,'DerivedData');
if(local){
 for(let current=derived;current!==appRoot;current=path.dirname(current)){
  if(fs.existsSync(current)&&(!fs.lstatSync(current).isDirectory()||fs.lstatSync(current).isSymbolicLink()))throw Error('Unsafe persistent native compiler path');
 }
 fs.mkdirSync(derived,{recursive:true,mode:0o700});
 console.log('Native intermediate cache for selected Xcode/device SDK: '+derived);
}
const buildPaths=['SYMROOT='+path.join(derived,'Build/Products'),'OBJROOT='+path.join(derived,'Build/Intermediates.noindex'),'ARCHS=arm64','ONLY_ACTIVE_ARCH=NO','OTHER_CFLAGS=$(inherited) -fdebug-compilation-dir=.','OTHER_CPLUSPLUSFLAGS=$(inherited) -fdebug-compilation-dir=.'];
const signing=['CODE_SIGNING_ALLOWED=NO','CODE_SIGNING_REQUIRED=NO','CODE_SIGN_IDENTITY='];
if(local)run('xcodebuild',['build','-jobs','1','-project','Pods/Pods.xcodeproj','-target','Pods-AglitAI','-configuration','Release','-sdk','iphoneos',...buildPaths,...signing,'COMPILER_INDEX_STORE_ENABLE=NO','CLANG_INDEX_STORE_ENABLE=NO'],path.join(appRoot,'ios'));
run('xcodebuild',[local?'build':'archive','-showBuildTimingSummary',...(local?['-jobs','1','-project','AglitAI.xcodeproj','-target','AglitAI',...buildPaths]:['-workspace','AglitAI.xcworkspace','-scheme','AglitAI','-destination','generic/platform=iOS','-derivedDataPath',derived,'-archivePath',archive]),'-configuration','Release','-sdk','iphoneos',...signing,'COMPILER_INDEX_STORE_ENABLE=NO','CLANG_INDEX_STORE_ENABLE=NO','APS_ENVIRONMENT=production','AppIdentifierPrefix='+recipe.prefix+'.','DEVELOPMENT_TEAM=8DVJD3J343','ENTRY_FILE='+path.join(appRoot,'index.js')],path.join(appRoot,'ios'));
if(local){
 const products=path.join(derived,'Build/Products/Release-iphoneos');
 const applications=path.join(archive,'Products/Applications');fs.mkdirSync(applications,{recursive:true,mode:0o700});
 fs.cpSync(path.join(products,'AglitAI.app'),path.join(applications,'AglitAI.app'),{recursive:true,dereference:false,errorOnExist:true,force:false});
 const symbols=path.join(archive,'dSYMs');fs.mkdirSync(symbols,{mode:0o700});
 for(const name of fs.readdirSync(products).filter(n=>n.endsWith('.dSYM')))fs.cpSync(path.join(products,name),path.join(symbols,name),{recursive:true,dereference:false,errorOnExist:true,force:false});
 execFileSync('python3',['-c',"import plistlib,sys,datetime; plistlib.dump({'ArchiveVersion':2,'CreationDate':datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None),'Name':'AglitAI','SchemeName':'AglitAI','ApplicationProperties':{'ApplicationPath':'Applications/AglitAI.app','Architectures':['arm64'],'CFBundleIdentifier':'ai.aglit.mobile','CFBundleShortVersionString':sys.argv[2],'CFBundleVersion':sys.argv[3]}},open(sys.argv[1],'wb'))",path.join(archive,'Info.plist'),recipe.version,recipe.build],{env,stdio:'inherit'});
 console.log('Assembled unsigned device-product archive from fresh Xcode build outputs');
}
run('ccache',['--show-stats','--verbose']);
const application=path.join(archive,'Products/Applications/AglitAI.app');
if(fs.existsSync(path.join(application,'_CodeSignature')))throw Error('Cloud compiler unexpectedly signed the app');
if(compiledResources){
 require('../../../scripts/deploy/ios-compiled-resources.cjs').readCompiledResources(root,recipe.source,recipe.compiledResources.manifest);
 for(const [name,hash] of Object.entries(compiledResources.files))if(digest(fs.readFileSync(path.join(application,name)))!==hash)throw Error('Archived compiled resource changed: '+name);
}
const info=JSON.parse(execFileSync('plutil',['-convert','json','-o','-',path.join(application,'Info.plist')],{encoding:'utf8'}));
if(info.CFBundleIdentifier!=='ai.aglit.mobile'||String(info.CFBundleVersion)!==recipe.build||info.CFBundleShortVersionString!==recipe.version)throw Error('Unsigned app metadata mismatch');
fs.writeFileSync(path.join(output,'provenance.json'),JSON.stringify({...recipe,...(local?{archiveMethod:'device-product-assembly'}:{}),...(!local?{cloudBuildId:process.env.EAS_BUILD_ID}:{}),binarySha256:digest(fs.readFileSync(path.join(application,info.CFBundleExecutable)))})+'\n',{flag:'wx'});
if(!local)run('tar',['-czf',path.join(output,'native-archive.tar.gz'),'AglitAI.xcarchive','provenance.json'],output);
console.log('Unsigned device archive retained; signing and Store upload remain local');
