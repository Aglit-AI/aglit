'use strict';
// Batch archives need a fresh file map for generated workspace interfaces.
// Interactive development keeps Expo's default unless explicitly overridden.
function metroUseWatchman(env=process.env){
 if(env.AGLIT_METRO_USE_WATCHMAN==='1')return true;
 if(env.AGLIT_METRO_USE_WATCHMAN==='0'||['1','true'].includes(String(env.CI||'').trim().toLowerCase()))return false;
 return undefined;
}
module.exports={metroUseWatchman};
