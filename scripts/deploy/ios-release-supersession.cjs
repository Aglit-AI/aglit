'use strict';
const {fields}=require('./github-package-contract.cjs');
const {compareVersion}=require('./ios-release-window.cjs');
const schema=require('./ios-release-supersession.schema.json');
function planSupersession(window,selected){
 if(window?.reason!=='existing-app-store-version'||!Array.isArray(window.pending)||window.pending.length!==1)throw Error('One exact pending iOS release is required for replacement');
 const plan={kind:'aglit-ios-release-supersession-v1',selected,pending:window.pending[0]};
 if(!fields(plan,schema)||compareVersion(selected.version,plan.pending.version)<=0||window.baseline&&compareVersion(selected.version,window.baseline.version)<=0)throw Error('Only an older unapproved iOS release may be replaced');
 return plan;
}
module.exports={planSupersession};
