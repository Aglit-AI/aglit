'use strict';
// Development-only ISO9660 media. Its caller owns the private directory and
// explicit Windows license receipt; answer media can contain guest credentials.
module.exports=function answerMedia(files,label='AGLIT_OPENVMM'){
 if(!/^[A-Z0-9_]{1,32}$/.test(label))throw Error('Fixed development media label required');
 const sector=2048,b16=(b,a,n)=>{b.writeUInt16LE(n,a);b.writeUInt16BE(n,a+2);},b32=(b,a,n)=>{b.writeUInt32LE(n,a);b.writeUInt32BE(n,a+4);};
 const record=(name,at,size,dir=false)=>{const b=Buffer.alloc(33+name.length+(name.length%2===0?1:0));b[0]=b.length;b32(b,2,at);b32(b,10,size);b.set([126,10,25,0,0,0,0],18);b[25]=dir?2:0;b16(b,28,1);b[32]=name.length;name.copy(b,33);return b;};
 let next=21;const entries=files.map(({name,bytes})=>{if(!/^[A-Z0-9_.]{1,30}$/.test(name)||!Buffer.isBuffer(bytes))throw Error('Fixed answer media entry required');const extent=next;next+=Math.ceil(bytes.length/sector);return{name:name+';1',bytes,extent};});
 const image=Buffer.alloc(next*sector),pvd=image.subarray(16*sector,17*sector);pvd[0]=1;pvd.write('CD001',1);pvd[6]=1;pvd.fill(32,8,72);pvd.write(label,40);b32(pvd,80,next);b16(pvd,120,1);b16(pvd,124,1);b16(pvd,128,sector);b32(pvd,132,10);pvd.writeUInt32LE(18,140);pvd.writeUInt32BE(19,148);record(Buffer.from([0]),20,sector,true).copy(pvd,156);pvd.fill(32,190,813);for(const at of [813,830,847,864]){pvd.fill(48,at,at+16);pvd[at+16]=0;}pvd[881]=1;
 const end=image.subarray(17*sector,18*sector);end[0]=255;end.write('CD001',1);end[6]=1;
 for(const [index,big] of [[18,false],[19,true]]){const table=image.subarray(index*sector,(index+1)*sector);table[0]=1;if(big){table.writeUInt32BE(20,2);table.writeUInt16BE(1,6);}else{table.writeUInt32LE(20,2);table.writeUInt16LE(1,6);}}
 let offset=20*sector;for(const r of [record(Buffer.from([0]),20,sector,true),record(Buffer.from([1]),20,sector,true),...entries.map(f=>record(Buffer.from(f.name),f.extent,f.bytes.length))]){if(offset+r.length>21*sector)throw Error('Bounded answer media directory required');r.copy(image,offset);offset+=r.length;}
 for(const f of entries)f.bytes.copy(image,f.extent*sector);return image;
};
