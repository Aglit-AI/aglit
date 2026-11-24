/** Tiny data-only ISO9660 answer disk. It contains no accounts or credentials. */
const sector=2048;
function both16(b:Buffer,at:number,n:number){b.writeUInt16LE(n,at);b.writeUInt16BE(n,at+2);}
function both32(b:Buffer,at:number,n:number){b.writeUInt32LE(n,at);b.writeUInt32BE(n,at+4);}
function directoryRecord(name:Buffer,extent:number,size:number,directory=false){
 const b=Buffer.alloc(33+name.length+(name.length%2===0?1:0));b[0]=b.length;both32(b,2,extent);both32(b,10,size);
 b.set([126,1,1,0,0,0,0],18);b[25]=directory?2:0;both16(b,28,1);b[32]=name.length;name.copy(b,33);return b;
}
export function windowsBootRepairIso(nonce:string,efiPartition:number,windowsPartition:number):Buffer{
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(nonce)||![1,2].includes(efiPartition)||![3,4].includes(windowsPartition))throw Error('Original new Windows disk layout required');
 const command=String.raw`@echo off
(echo select disk 0&echo select partition __EFI__&echo assign letter=S&echo select partition __WINDOWS__&echo assign letter=W&echo exit)>X:\aglit-diskpart.txt
diskpart /s X:\aglit-diskpart.txt >X:\aglit-diskpart.log 2>&1
if not exist W:\Windows\System32\config\BCD-Template exit /b 31
if not exist S:\ exit /b 32
bcdboot W:\Windows /s S: /f UEFI /c /v >W:\Windows\Panther\aglit-boot-files.log 2>&1
if errorlevel 1 exit /b 33
echo __NONCE__>W:\Windows\Panther\aglit-boot-ready.txt
wpeutil shutdown
`.replace('__EFI__',String(efiPartition)).replace('__WINDOWS__',String(windowsPartition)).replace('__NONCE__',nonce).replace(/\r?\n/g,'\r\n');
 const xml=String.raw`<?xml version="1.0" encoding="utf-8"?>
<unattend xmlns="urn:schemas-microsoft-com:unattend" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State">
 <settings pass="windowsPE"><component name="Microsoft-Windows-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
 <RunSynchronous><RunSynchronousCommand wcm:action="add"><Order>1</Order><Description>Prepare this mini computer boot files</Description><Path>cmd.exe /d /c "for %d in (C D E F G H I J K L M N O P Q R S T U V W Y Z) do @if exist %d:\AGLITBOOT.CMD call %d:\AGLITBOOT.CMD"</Path></RunSynchronousCommand></RunSynchronous>
 </component></settings>
</unattend>`;
 const files=[{name:'AUTOUNATTEND.XML;1',bytes:Buffer.from(xml)},{name:'AGLITBOOT.CMD;1',bytes:Buffer.from(command,'ascii')}];
 let next=21;const entries=files.map(file=>{const extent=next;next+=Math.ceil(file.bytes.length/sector);return {...file,extent};});
 const image=Buffer.alloc(next*sector),pvd=image.subarray(16*sector,17*sector);
 pvd[0]=1;pvd.write('CD001',1,'ascii');pvd[6]=1;pvd.fill(32,8,72);pvd.write('AGLIT_BOOT',40,'ascii');both32(pvd,80,next);both16(pvd,120,1);both16(pvd,124,1);both16(pvd,128,sector);both32(pvd,132,10);pvd.writeUInt32LE(18,140);pvd.writeUInt32BE(19,148);directoryRecord(Buffer.from([0]),20,sector,true).copy(pvd,156);pvd.fill(32,190,813);for(const at of [813,830,847,864]){pvd.fill(48,at,at+16);pvd[at+16]=0;}pvd[881]=1;
 const end=image.subarray(17*sector,18*sector);end[0]=255;end.write('CD001',1,'ascii');end[6]=1;
 for(const [index,big] of [[18,false],[19,true]] as const){const table=image.subarray(index*sector,(index+1)*sector);table[0]=1;if(big){table.writeUInt32BE(20,2);table.writeUInt16BE(1,6);}else{table.writeUInt32LE(20,2);table.writeUInt16LE(1,6);}}
 let offset=20*sector;for(const record of [directoryRecord(Buffer.from([0]),20,sector,true),directoryRecord(Buffer.from([1]),20,sector,true),...entries.map(file=>directoryRecord(Buffer.from(file.name,'ascii'),file.extent,file.bytes.length))]){record.copy(image,offset);offset+=record.length;}
 for(const file of entries)file.bytes.copy(image,file.extent*sector);
 return image;
}
