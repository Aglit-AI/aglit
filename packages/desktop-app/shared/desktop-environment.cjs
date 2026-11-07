'use strict';
const identities=Object.freeze({
 dev:Object.freeze({version:1,environment:'dev',appId:'ai.aglit.desktop.dev',productName:'Aglit (Dev)',profileName:'Aglit AI (Dev)',scheme:'aglit-ai-dev',appOrigin:'https://dev.aglit.ai',webauthnHost:'com.aglit.desktop_webauthn.dev',browserHost:'ai.aglit.browser_use.dev'}),
 staging:Object.freeze({version:1,environment:'staging',appId:'ai.aglit.desktop.staging',productName:'Aglit (Staging)',profileName:'Aglit AI (Staging)',scheme:'aglit-ai-staging',appOrigin:'https://staging.aglit.ai',webauthnHost:'com.aglit.desktop_webauthn.staging',browserHost:'ai.aglit.browser_use.staging'})
});
function descriptor(environment){if(!Object.hasOwn(identities,environment))throw Error('Explicit dev or staging desktop environment required');return identities[environment];}
function validate(value){const expected=descriptor(value?.environment);if(!value||Object.keys(value).length!==Object.keys(expected).length||Object.keys(expected).some(k=>value[k]!==expected[k]))throw Error('Exact desktop environment descriptor required');return expected;}
module.exports={descriptor,validate};
