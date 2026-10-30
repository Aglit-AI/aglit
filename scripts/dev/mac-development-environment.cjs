'use strict';

const {execFileSync}=require('node:child_process');

// This selects the development process to start; it grants no runtime identity
// or access to an enrolled guest. A guest must never start another VM owner.
function isMacVirtualMachine(){
 if(process.platform!=='darwin')return false;
 const value=execFileSync('/usr/sbin/sysctl',['-n','kern.hv_vmm_present'],{
  encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000,
 }).trim();
 if(value!=='0'&&value!=='1')throw Error('Cannot identify the Mac development environment; existing runtimes were preserved');
 return value==='1';
}

module.exports={isMacVirtualMachine};
