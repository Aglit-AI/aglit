'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function regular(file){
 for(let p=file;;p=path.dirname(p)){
  const s=fs.lstatSync(p);if(s.isSymbolicLink())throw Error('Linked resource cache is forbidden');
  if(p===path.dirname(p))break;
 }
 const s=fs.statSync(file);if(!s.isFile()||s.uid!==process.getuid())throw Error('Unsafe compiled resource cache');
 return fs.readFileSync(file);
}
function readCompiledResources(root,source,manifest=process.env.AGLIT_IOS_COMPILED_RESOURCES_MANIFEST||path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts/ios-compiled-resources/current/manifest.json')){
 if(!path.isAbsolute(manifest))throw Error('Absolute compiled resource cache required');
 if(!fs.existsSync(manifest))return null;
 const bytes=regular(manifest),cache=JSON.parse(bytes),directory=path.dirname(manifest);
 if(cache.version!==1||!/^[a-f0-9]{40}$/.test(cache.producerSource)||!/^[a-f0-9]{64}$/.test(cache.archiveSha256))throw Error('Invalid compiled resource provenance');
 const prefixes=['packages/mobile-app/ios/AglitAI/Images.xcassets','packages/mobile-app/ios/AglitAI/SplashScreen.storyboard'];
 const names=execFileSync('git',['ls-tree','-r','--name-only',source,'--',...prefixes],{cwd:root,encoding:'utf8'}).trim().split('\n').sort();
 if(JSON.stringify(names)!==JSON.stringify(Object.keys(cache.inputs).sort()))throw Error('Compiled resource input closure changed');
 for(const name of names){
  if(hash(regular(path.join(root,name)))!==cache.inputs[name]||hash(execFileSync('git',['show',source+':'+name],{cwd:root}))!==cache.inputs[name])throw Error('Compiled resource input changed: '+name);
 }
 for(const [name,digest] of Object.entries(cache.files)){
  if(!['Assets.car','AppIcon60x60@2x.png','AppIcon76x76@2x~ipad.png'].includes(name)&&!/^SplashScreen\.storyboardc\/[-\w.]+$/.test(name))throw Error('Unexpected compiled resource');
  if(hash(regular(path.join(directory,name)))!==digest)throw Error('Compiled resource cache changed');
 }
 if(!['Assets.car','AppIcon60x60@2x.png','AppIcon76x76@2x~ipad.png'].every(n=>cache.files[n])||!Object.keys(cache.files).some(n=>n.startsWith('SplashScreen.storyboardc/')))throw Error('Compiled resource cache incomplete');
 return {manifest,manifestSha256:hash(bytes),producerSource:cache.producerSource,archiveSha256:cache.archiveSha256};
}
function applyCompiledResources(root,source,receipt,env){
 const admitted=receipt.kind==='aglit-ios-development-compiled-resources-v1'
  ? require('./ios-development-compiled-resources.cjs').readDevelopmentCompiledResources(receipt.sourceRoot,source,receipt.developmentRoot,receipt.manifest)
  : readCompiledResources(root,source,receipt.manifest);
 if(receipt.kind==='aglit-ios-development-compiled-resources-v1'&&root!==admitted.generatedRoot)throw Error('Original generated Dev source required');
 if(JSON.stringify(admitted)!==JSON.stringify(receipt))throw Error('Compiled resource receipt changed');
 const directory=path.dirname(receipt.manifest),cache=JSON.parse(regular(receipt.manifest));
 const ruby=`require 'xcodeproj'; require 'json'; p=Xcodeproj::Project.open(ARGV[0]); t=p.targets.find{|x|x.name=='AglitAI'}; raise 'Missing app target' unless t; phase=t.resources_build_phase; removed=phase.files.select{|f|['Images.xcassets','SplashScreen.storyboard'].include?(File.basename(f.file_ref.path))}; names=['Assets.car','AppIcon60x60@2x.png','AppIcon76x76@2x~ipad.png','SplashScreen.storyboardc']; prepared=phase.files.select{|f|names.include?(File.basename(f.file_ref.path))}; if removed.size==2 && prepared.empty?; removed.each{|f|phase.remove_build_file(f)}; names.each{|name|f=p.main_group.new_file(File.join(ARGV[1],name)); f.source_tree='<absolute>'; f.path=File.join(ARGV[1],name); f.explicit_file_type=name.end_with?('.storyboardc') ? 'wrapper.storyboardc' : 'file'; phase.add_file_reference(f)}; p.save; elsif removed.empty? && prepared.size==names.size; names.each{|name| matches=prepared.select{|f|File.basename(f.file_ref.path)==name}; raise 'Changed prepared resource path' unless matches.size==1 && matches[0].file_ref.path==File.join(ARGV[1],name) && matches[0].file_ref.source_tree=='<absolute>' && matches[0].file_ref.explicit_file_type==(name.end_with?('.storyboardc') ? 'wrapper.storyboardc' : 'file')}; else; raise 'Unexpected resource phase'; end`;
 const pod=execFileSync('which',['pod'],{env,encoding:'utf8'}).trim();
 const wrapper=fs.readFileSync(pod,'utf8').match(/GEM_HOME="([^"]+)" exec "([^"]+)"/);
 const launcher=wrapper?wrapper[2]:pod;
 const interpreter=fs.readFileSync(launcher,'utf8').split('\n')[0].replace(/^#!/,'').trim();
 if(!path.isAbsolute(interpreter)||!fs.existsSync(interpreter))throw Error('Supported CocoaPods Ruby runtime required');
 execFileSync(interpreter,['-e',ruby,path.join(root,'packages/mobile-app/ios/AglitAI.xcodeproj'),directory],{env:{...env,...(wrapper?{GEM_HOME:wrapper[1]}:{})},stdio:'inherit'});
 execFileSync('python3',['-c',"import plistlib,json,sys; p=sys.argv[1]; d=plistlib.load(open(p,'rb')); d.update(json.load(open(sys.argv[2]))['icons']); plistlib.dump(d,open(p,'wb'))",path.join(root,'packages/mobile-app/ios/AglitAI/Info.plist'),receipt.manifest],{env,stdio:'inherit'});
 // Direct device-target builds also visit debug-only bundle dependencies.
 // CocoaPods explicitly omits these bundles from its Release resource copier.
 const script=fs.readFileSync(path.join(root,'packages/mobile-app/ios/Pods/Target Support Files/Pods-AglitAI/Pods-AglitAI-resources.sh'),'utf8');
 const release=script.split('if [[ "$CONFIGURATION" == "Release" ]]; then')[1]?.split('fi')[0];
 if(!release||/EXDevLauncher\.bundle|EXDevMenu\.bundle/.test(release))throw Error('Development resource bundles are not Release-only exclusions');
 const podsRuby=`require 'xcodeproj'; p=Xcodeproj::Project.open(ARGV[0]); names=['expo-dev-launcher-EXDevLauncher','expo-dev-menu-EXDevMenu']; ts=p.targets.select{|t|names.include?(t.name)}; raise 'Unexpected debug bundle closure' unless ts.size==2; ts.each{|t|t.resources_build_phase.files.to_a.each{|f|t.resources_build_phase.remove_build_file(f)}}; p.save`;
 execFileSync(interpreter,['-e',podsRuby,path.join(root,'packages/mobile-app/ios/Pods/Pods.xcodeproj')],{env:{...env,...(wrapper?{GEM_HOME:wrapper[1]}:{})},stdio:'inherit'});
 console.log('Reusing admitted compiled image/launch resources; native application code is rebuilt');
 return cache;
}
module.exports={readCompiledResources,applyCompiledResources};
