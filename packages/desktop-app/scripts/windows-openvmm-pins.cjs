'use strict';
// Reviewed local Windows x64 build from Microsoft's locked OpenVMM source.
// Updating a binary requires qualifying the new bytes before changing this pin.
const desktopEngineSha256='0677a27af44fd3b724a19844b03d82d866c57a91c778e12721b8d173ea305ca7';
module.exports=Object.freeze({
 // Desktop uses the same source with native/openvmm-1080p.patch. Keep the
 // original Host bundle intact for builds pinned to the older engine.
 desktopEngine:Object.freeze({
  path:'openvmm-desktop-'+desktopEngineSha256+'.exe',name:'openvmm.exe',
  bytes:23730176,sha256:desktopEngineSha256,
 }),
 engineSourceCommit:'284127421030e1cc7c803183662b4287230e5f13',
 // Reviewed MIT/BSD/OpenSSH distribution notices, including their public
 // contributor contacts. This exact legal text is not developer profile data.
 notices:Object.freeze({bytes:61489,sha256:'10a6c0a46779bf0b8c48e69fea5b16d0e0543e6d6799d8e02844d51ecf9509aa'}),
 files:Object.freeze({
  engine:{name:'openvmm.exe',sha256:'0bfbc8e20480860781afbd80b4dc795007f500454f7e3ce678e6640e79ed06e0'},
  firmware:{name:'MSVM.fd',sha256:'8d6848e704274f6f7258428d341dc7c9087fc793ea3dee9962ada91598b65228'},
  diskTool:{name:'openvmm-img.exe',sha256:'f3b82f5b9381960eedac239aaf6a6e1c94f2ce9958a07c2c6b152b18fe4958cf'},
  stateTool:{name:'vmgstool.exe',sha256:'4b61e02f449f0722b74900c56e3b896e2916b804575e12ea8badbf7f4e0bc862'},
  sshArchive:{name:'OpenSSH-Win64.zip',sha256:'b67ff8becd203502190ec42ac7787c24c2cd3325ed7700485fe7a1c83d2a7957'},
 }),
});
