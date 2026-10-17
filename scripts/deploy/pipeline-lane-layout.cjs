'use strict';
// Pure path binding only; callers retain native owner, Git and lease checks.
const path=require('node:path');
const canonical=value=>typeof value==='string'&&path.isAbsolute(value)&&path.resolve(value)===value;
const revision=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
function laneSourceMatches(lane,source,sha){
 return canonical(lane)&&canonical(source)&&revision(sha)&&(source===path.join(lane,'source')||source===path.join(lane,'reusable-v1','source')||source===path.join(lane,'sources',sha,'source'));
}
function sourceLaneRoot(source,sha){
 if(!canonical(source)||!revision(sha)||path.basename(source)!=='source')return null;
 const parent=path.dirname(source),container=path.dirname(parent);
 const lane=path.basename(container)==='sources'?(path.basename(parent)===sha?path.dirname(container):null):path.basename(parent)==='reusable-v1'?container:parent;
 return lane&&laneSourceMatches(lane,source,sha)?lane:null;
}
function sourceLaneWithin(base,source,sha,platform){
 const lane=sourceLaneRoot(source,sha);
 return canonical(base)&&lane&&path.dirname(lane)===base&&platform.test(path.basename(lane))?lane:null;
}
function sourceCacheRoot(source,sha){
 if(!sourceLaneRoot(source,sha))throw Error('Invalid Pipeline source cache binding');
 return path.join(path.dirname(source),'cache');
}
module.exports={laneSourceMatches,sourceLaneRoot,sourceLaneWithin,sourceCacheRoot};
