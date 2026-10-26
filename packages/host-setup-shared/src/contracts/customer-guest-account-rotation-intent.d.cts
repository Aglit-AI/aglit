export type CustomerGuestAccountRotationOwner={kind:'customer-local-guest-owner-v1';installationId:string;hostBinding:string;vmId:string;guestUid:number;enrollmentRevision:string};
export type CustomerGuestAccountRotationIntent={kind:'customer-guest-account-rotation-v1';version:1;transactionId:string;owner:CustomerGuestAccountRotationOwner;provider:'codex'|'grok';accountId:string;credentialAccountId:string|null;oldSha:string;newSha:string};
export const customerGuestAccountRotationIntentMaxBytes:8192;
export function parseCustomerGuestAccountRotationIntent(value:unknown,owner:Readonly<CustomerGuestAccountRotationOwner>,provider:'codex'|'grok',accountId:string):Readonly<CustomerGuestAccountRotationIntent>;
