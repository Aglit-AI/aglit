import type {Task} from '@aglit-ai/types';
/** Code-owned request receipt. No JSON field, role or routing ID can instantiate it. */
export type CustomerGuestConsolePrincipal=Readonly<{employeeId:string;deviceId:string;attachmentOwnerKey?:string;
 assertCurrent():Promise<void>;canReadSession(sessionId:string,employeeId:string):boolean;canReadTask(task:Task):boolean}>;
const receipts=new WeakMap<object,CustomerGuestConsolePrincipal>();
export const customerGuestConsoleReceipt=(request:object)=>receipts.get(request);
export const bindCustomerGuestConsoleReceipt=(request:object,receipt:CustomerGuestConsolePrincipal)=>{receipts.set(request,Object.freeze(receipt));};
