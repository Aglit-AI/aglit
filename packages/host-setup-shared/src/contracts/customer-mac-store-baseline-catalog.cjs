'use strict';
// Source-owned data becomes authority only inside the genuinely signed MAS app.
// Mutable installation records never supply this catalog or its parser.
const sourceCatalog=require('./customer-mac-store-baseline-catalog.json');
const canonical=value=>JSON.stringify(value,Object.keys(value).sort());
function parseCatalog(value,parseBaseline){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='baselines,kind,protocol'||
  value.kind!=='aglit-mac-store-baseline-catalog-v1'||value.protocol!==1||!Array.isArray(value.baselines)||value.baselines.length>256)throw Error('Closed source-owned Mac Store baseline catalog required');
 const baselines=value.baselines.map(input=>{const baseline=parseBaseline(input);if(baseline.kind!=='aglit-customer-native-guest-archive-v2')throw Error('Public archive baseline required');return baseline});
 if(new Set(baselines.map(canonical)).size!==baselines.length)throw Error('Unique Mac Store baseline catalog required');
 return Object.freeze({...value,baselines:Object.freeze(baselines)});
}
function includesBaseline(catalog,baseline){return catalog.baselines.some(value=>canonical(value)===canonical(baseline));}
function approvedBaseline(baseline,current,parseBaseline){
 const catalog=parseCatalog(sourceCatalog,parseBaseline),original=parseBaseline(baseline),installed=parseBaseline(current);
 if(!includesBaseline(catalog,installed)||!includesBaseline(catalog,original))throw Error('Original guest baseline is not admitted by this signed Mac Store app');
 return original;
}
module.exports={parseCatalog,includesBaseline,approvedBaseline};
