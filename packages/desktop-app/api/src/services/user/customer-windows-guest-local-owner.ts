import fs from 'node:fs';
import path from 'node:path';
import {readCustomerWindowsOwnerFacts} from './customer-windows-owner-verifier';

import type { CustomerWindowsGuestLocalOwner } from '../../../../../host-setup-shared/src/contracts/customer-windows-guest-local-owner';
export type { CustomerWindowsGuestLocalOwner } from '../../../../../host-setup-shared/src/contracts/customer-windows-guest-local-owner';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

/** Private SDK composition only. Kernel SID/VM proof never grants backend membership. */
export function readCustomerWindowsGuestLocalOwner(expectedProfile?:string):Readonly<CustomerWindowsGuestLocalOwner>|null {
  if(process.platform!=='win32'||process.env.AGLIT_LOCAL_GUEST!=='1')return null;
  const systemRoot=process.env.SystemRoot;
  if(!systemRoot||!/^[A-Za-z]:\\[^\r\n]+$/.test(systemRoot))throw new Error('Native Windows guest required');
  let facts:{sid:string;hardware:string;profile:string;file:string}|null;
  try {
    facts=readCustomerWindowsOwnerFacts() as typeof facts;
  }catch{throw new Error('Private native Windows guest ownership unavailable');}
  if(facts===null)return null;
  if(!facts||Object.keys(facts).sort().join(',')!=='file,hardware,profile,sid'||!/^S-1-5-21-(\d+-){3}\d+$/.test(facts.sid)||
      !uuid.test(facts.hardware)||!path.win32.isAbsolute(facts.profile)||facts.file!==path.win32.join(facts.profile,'native-local-owner.json'))
    throw new Error('Invalid native Windows guest facts');
  if(expectedProfile!==undefined&&fs.realpathSync(expectedProfile).toLowerCase()!==facts.profile.toLowerCase())
    throw new Error('Canonical native guest profile required');
  for(const directory of [path.win32.dirname(facts.profile),facts.profile]) {
    const stat=fs.lstatSync(directory);
    if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(directory).toLowerCase()!==directory.toLowerCase())throw new Error('Canonical native Windows guest profile required');
  }
  const before=fs.lstatSync(facts.file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>4096||fs.realpathSync(facts.file).toLowerCase()!==facts.file.toLowerCase())
    throw new Error('Private native Windows guest marker required');
  const fd=fs.openSync(facts.file,'r');let bytes:Buffer|undefined;
  try {
    const st=fs.fstatSync(fd);
    if(st.ino!==before.ino||st.dev!==before.dev||st.size!==before.size)throw new Error('Native Windows guest marker changed');
    bytes=Buffer.alloc(st.size);let offset=0;
    while(offset<bytes.length){const count=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!count)throw new Error('Native Windows guest marker changed');offset+=count;}
    const after=fs.fstatSync(fd);const current=fs.lstatSync(facts.file);
    if(after.size!==st.size||after.mtimeMs!==st.mtimeMs||after.ctimeMs!==st.ctimeMs||current.ino!==st.ino||current.dev!==st.dev)throw new Error('Native Windows guest marker changed');
    const owner=JSON.parse(bytes.toString('utf8')) as CustomerWindowsGuestLocalOwner;
    if(!owner||typeof owner!=='object'||Array.isArray(owner)||Object.keys(owner).sort().join(',')!=='enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId'||
      owner.kind!=='customer-windows-local-guest-owner-v1'||owner.guestSid!==facts.sid||owner.guestHardwareId!==facts.hardware||
      typeof owner.installationId!=='string'||typeof owner.enrollmentRevision!=='string'||typeof owner.hostBinding!=='string'||
      !uuid.test(owner.installationId)||!uuid.test(owner.enrollmentRevision)||owner.vmId!=='aglit-'+facts.hardware||!/^customer-windows:[a-f0-9]{64}$/.test(owner.hostBinding))
      throw new Error('Invalid native Windows guest ownership');
    return Object.freeze({...owner});
  }finally{bytes?.fill(0);fs.closeSync(fd);}
}
