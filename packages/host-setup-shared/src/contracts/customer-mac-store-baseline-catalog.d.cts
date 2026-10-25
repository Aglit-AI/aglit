import type {CustomerGuestBaseline} from './customer-guest-baseline-contract';
export type Catalog = Readonly<{kind:'aglit-mac-store-baseline-catalog-v1';protocol:1;baselines:readonly CustomerGuestBaseline[]}>;
export function parseCatalog(value:unknown,parseBaseline:(value:unknown)=>CustomerGuestBaseline):Catalog;
export function includesBaseline(catalog:Catalog,baseline:CustomerGuestBaseline):boolean;
export function approvedBaseline(baseline:unknown,current:CustomerGuestBaseline,parseBaseline:(value:unknown)=>CustomerGuestBaseline):CustomerGuestBaseline;
