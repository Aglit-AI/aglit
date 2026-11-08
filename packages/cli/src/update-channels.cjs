'use strict';
const channels=Object.freeze(['latest','embedded','staging']);
function defaultChannel(environment='production') {
 if(!['production','dev','staging'].includes(environment))throw Error('Unknown CLI environment');
 return environment==='staging'?'staging':'latest';
}
function readSettings(value,environment='production') {
 if(!value||Object.keys(value).sort().join(',')!=='automatic,channel,kind,revision'||
    value.kind!=='aglit-cli-update-settings-v1'||(!channels.includes(value.channel)&&value.channel!=='canary')||
    typeof value.automatic!=='boolean'||!Number.isSafeInteger(value.revision)||value.revision<0)throw Error('Invalid CLI update settings');
 return {channel:value.channel==='canary'?defaultChannel(environment):value.channel,automatic:value.automatic,revision:value.revision};
}
function migrateSettings(value,environment='production') {
 const normalized=readSettings(value,environment);
 if(value.channel!=='canary')return value;
 if(value.revision===Number.MAX_SAFE_INTEGER)throw Error('CLI update settings revision exhausted');
 return {kind:value.kind,...normalized,revision:value.revision+1};
}
module.exports={channels,defaultChannel,readSettings,migrateSettings};
