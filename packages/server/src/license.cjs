const {readPrivate}=require('./private-files.cjs');
const {verifyEnvelope}=require('./license-contract.cjs');
function verifyLicense(file,publicOrigin){
 try{const value=JSON.parse(readPrivate(file,16384));return {...verifyEnvelope(value,publicOrigin),envelope:JSON.stringify(value)};}
 catch{throw Error('valid_enterprise_license_required');}
}
module.exports={verifyLicense};
