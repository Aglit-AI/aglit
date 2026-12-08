export const customerGuestAppInstallSteps=['environment','stream-receipt','stage-receipt','target-hashes','target-publisher','target-baseline','backup-runtime','original-attestation','idle-work','stop-original','wait-original','stopped-attestation','stopped-idle','replace-app','write-runtime','start-runtime','legacy-desktop'] as const;
export type CustomerGuestAppInstallStep=typeof customerGuestAppInstallSteps[number];
export function parseCustomerGuestAppInstallStep(value:unknown):CustomerGuestAppInstallStep|undefined{
  return typeof value==='string'&&(customerGuestAppInstallSteps as readonly string[]).includes(value)?value as CustomerGuestAppInstallStep:undefined;
}
export function customerGuestAppInstallStepMessage(step:CustomerGuestAppInstallStep):string{
  if(step==='target-publisher'||step==='target-hashes'||step==='target-baseline')return 'Aglit couldn’t verify the new app for your mini computer. Its original app and accounts are preserved. Retry setup.';
  if(step==='idle-work'||step==='stopped-idle'||step==='wait-original'||step==='stop-original')return 'Aglit is waiting for the original app in your mini computer to finish closing. Retry setup. Your accounts and work are preserved.';
  if(step==='legacy-desktop')return 'Another Aglit Desktop is running inside this VM. The app the host installed is the VM’s only Aglit owner: quit the other Aglit Desktop in the VM, then retry setup. Its accounts and work are preserved.';
  if(step==='start-runtime'||step==='write-runtime'||step==='replace-app')return 'Aglit couldn’t start the updated app in your mini computer. Its original app and accounts are preserved. Retry setup.';
  return 'Aglit couldn’t prepare the app update in your mini computer. Its original app and accounts are preserved. Retry setup.';
}
