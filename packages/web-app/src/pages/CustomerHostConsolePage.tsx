import {CustomerSetupEntry} from '../../../host-setup-shared/src/ui/CustomerSetupEntry';
import {getCustomerLocalSetupBridge} from '../../../host-setup-shared/src/ui/customerSetupBridge';

/** Pages recovery only. The authoritative worker document owns the full Console
 * bundle, avoiding a second product/dependency graph inside the marketing build. */
export default function CustomerHostConsolePage(){
 if(getCustomerLocalSetupBridge())return <CustomerSetupEntry/>;
 return <main className="mx-auto min-h-screen max-w-xl space-y-4 bg-white px-6 py-16 text-neutral-950">
  <h1 className="text-3xl font-semibold">Set up your mini computer</h1>
  <p className="text-neutral-600">Open the Aglit app to get started without signing in.</p>
  <a className="inline-block rounded-lg bg-neutral-950 px-4 py-2 text-white" href="https://aglit.ai/">Download Aglit</a>
 </main>;
}
