const {prepareManagedMacSigningKeychain,signingEnvironment}=require('./managed-macos-signing-keychain');
function resolveLocalMacSigningIdentity(){
 if(process.platform!=='darwin'||process.env.SKIP_CODE_SIGNING==='1'||process.env.CSC_NAME==='-')return null;
 prepareManagedMacSigningKeychain();
 return signingEnvironment().CSC_NAME;
}
module.exports={resolveLocalMacSigningIdentity};
