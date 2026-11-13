"use strict";
let active=false;
module.exports=async function sign(options){
 if(active||process.platform!=='darwin'||options.platform!=='darwin'||process.env.AGLIT_GITHUB_RELEASE!=='1'||process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app')throw Error('One native Desktop release signing operation required');
 const scoped=require('../../../../scripts/deploy/macos-signing-keychain.cjs').signingEnvironment();
 const identity=typeof options.identity==='string'?options.identity:null;
 if(!scoped.PATH||options.keychain!==scoped.CSC_KEYCHAIN||!identity||identity!==scoped.CSC_NAME&&identity.toLowerCase()!=='736f7c4a5fd0613affbea1085d3efcd9cd62d005')throw Error('Resolved Desktop signer differs');
 const previous=process.env.PATH;active=true;
 try{process.env.PATH=scoped.PATH;await require('../sign-mac.js')({...options,keychain:scoped.CSC_KEYCHAIN,identity:scoped.CSC_NAME});}
 finally{if(previous===undefined)delete process.env.PATH;else process.env.PATH=previous;active=false;}
};
