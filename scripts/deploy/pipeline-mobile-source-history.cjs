'use strict';
// Bounded GitHub proof keeps a native pin available past the latest commits page.
function verifiedMobileHistory(latest,pins,github,downloadPins=[],deliveryPins=[]){
 const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
 if(!Array.isArray(latest)||!latest.length||latest.length>20||latest.some(c=>!sha(c?.sha))||!Array.isArray(pins)||pins.length>3||pins.some(p=>!sha(p)))throw Error('Invalid bounded mobile source history');
 if(!Array.isArray(downloadPins)||downloadPins.length>2||downloadPins.some(p=>!sha(p)))throw Error('Invalid bounded customer download source history');
 if(!Array.isArray(deliveryPins)||deliveryPins.length>12||deliveryPins.some(p=>!sha(p)))throw Error('Invalid bounded delivery source history');
 const head=latest[0].sha,missing=[];
 for(const pin of new Set([...pins,...downloadPins,...deliveryPins])){
  if(latest.some(c=>c.sha===pin))continue;
  const commit=github('commits/'+pin),comparison=github('compare/'+pin+'...'+head);
  if(commit?.sha!==pin||commit.html_url!=='https://github.com/Aglit-AI/monorepo/commit/'+pin||typeof commit.commit?.message!=='string'||!Number.isFinite(Date.parse(commit.commit?.committer?.date))||!['ahead','identical'].includes(comparison?.status)||comparison.merge_base_commit?.sha!==pin)throw Error('Pinned mobile source is not verified in master history');
  missing.push(commit);
 }
 if(missing.length>14)throw Error('Bounded delivery history exceeded');
 return [...latest.slice(0,20-missing.length),...missing];
}
module.exports={verifiedMobileHistory};
