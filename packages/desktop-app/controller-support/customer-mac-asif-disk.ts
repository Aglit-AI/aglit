import fs from 'node:fs';
import {randomUUID} from 'node:crypto';

const mask=(1n<<55n)-1n;
function need(value:unknown):asserts value {if(!value)throw Error('Unsupported original ASIF disk layout')}
const integer=(value:bigint)=>{need(value>=0n&&value<=BigInt(Number.MAX_SAFE_INTEGER));return Number(value)};
function read(fd:number,length:number,offset:number){const value=Buffer.alloc(length);let done=0;while(done<length){const n=fs.readSync(fd,value,done,length-done,offset+done);need(n>0);done+=n}return value}
function write(fd:number,value:Buffer,offset:number){let done=0;while(done<value.length){const n=fs.writeSync(fd,value,done,value.length-done,offset+done);need(n>0);done+=n}}

/** The admitted standalone ASIF v1 profile (512-byte sectors, 1-MiB chunks). Growth appends new data chunks and
 * leaves the original data chunks in place; its commit then rewrites the active directory's existing chunk
 * tables where they are, as Apple's driver does. The caller's verified recovery copy, not a second directory
 * generation, is what protects an interrupted commit. Only the stopped original-VM custodian may open this
 * with a writable descriptor.
 * Format reference: https://github.com/huven/asif-format (CC0), header version 1.
 * Unknown flags/sector states fail closed. No device attachment or private API. */
export class OriginalAsifDisk {
  readonly header:Buffer;readonly diskBytes:number;readonly sectorBytes:number;readonly chunkBytes:number;
  readonly maximumBytes:number;readonly directoryOffsets:number[];readonly directoryBytes:number;
  readonly sequence:bigint;readonly activeDirectory:number;readonly directory:Buffer;
  private readonly chunksPerGroup:number;private readonly groupsPerTable:number;private readonly bytesPerTable:number;
  private readonly tables=new Map<number,Buffer>();private readonly bitmaps=new Map<number,Buffer>();
  constructor(readonly fd:number){
    this.header=read(fd,512,0);
    need(this.header.subarray(0,4).toString('ascii')==='shdw'&&this.header.readUInt32BE(4)===1&&this.header.readUInt32BE(8)===512&&this.header.readUInt32BE(12)===0&&this.header.readUInt16BE(70)===0&&this.header.readBigUInt64BE(72)===0xffffffffn);
    this.sectorBytes=this.header.readUInt16BE(68);this.chunkBytes=this.header.readUInt32BE(64);
    need(this.sectorBytes===512&&this.chunkBytes===1024**2);
    this.diskBytes=integer(this.header.readBigUInt64BE(48))*this.sectorBytes;this.maximumBytes=integer(this.header.readBigUInt64BE(56))*this.sectorBytes;
    need(Number.isSafeInteger(this.diskBytes)&&this.diskBytes>0&&Number.isSafeInteger(this.maximumBytes)&&this.maximumBytes>=this.diskBytes);
    this.chunksPerGroup=4*this.sectorBytes;this.groupsPerTable=Math.floor(this.chunkBytes/(8*(this.chunksPerGroup+1)));need(this.groupsPerTable>0);
    this.bytesPerTable=this.groupsPerTable*this.chunksPerGroup*this.chunkBytes;
    this.directoryBytes=8*(Math.ceil(this.maximumBytes/this.bytesPerTable)+1);
    this.directoryOffsets=[integer(this.header.readBigUInt64BE(16)),integer(this.header.readBigUInt64BE(24))];
    need(this.directoryBytes<=4*1024**2&&this.directoryOffsets[0]>=512&&this.directoryOffsets[0]+this.directoryBytes<=this.directoryOffsets[1]&&this.directoryOffsets[1]+this.directoryBytes<=this.chunkBytes);
    const copies=this.directoryOffsets.map(offset=>read(fd,this.directoryBytes,offset));
    this.activeDirectory=copies[1].readBigUInt64BE(0)>copies[0].readBigUInt64BE(0)?1:0;
    this.directory=copies[this.activeDirectory];this.sequence=this.directory.readBigUInt64BE(0);need(this.sequence<(1n<<64n)-1n);
  }
  private physical(index:number,length=this.chunkBytes){need(Number.isSafeInteger(index)&&index>0&&index*this.chunkBytes+length<=fs.fstatSync(this.fd).size);return read(this.fd,length,index*this.chunkBytes)}
  table(index:number){
    need(index>=0&&(index+1)*8<this.directory.length);const cached=this.tables.get(index);if(cached)return cached;
    const at=integer(this.directory.readBigUInt64BE(8+index*8));const value=at?this.physical(at):Buffer.alloc(this.chunkBytes);
    if(this.tables.size>=16)this.tables.delete(this.tables.keys().next().value!);this.tables.set(index,value);return value;
  }
  location(logicalChunk:number){const table=Math.floor(logicalChunk/(this.groupsPerTable*this.chunksPerGroup)),within=logicalChunk%(this.groupsPerTable*this.chunksPerGroup),group=Math.floor(within/this.chunksPerGroup);return{table,entry:(group*(this.chunksPerGroup+1)+within%this.chunksPerGroup)*8,bitmap:(group*(this.chunksPerGroup+1)+this.chunksPerGroup)*8,groupChunk:within%this.chunksPerGroup}}
  read(offset:number,length:number){
    need(Number.isSafeInteger(offset)&&Number.isSafeInteger(length)&&offset>=0&&length>=0&&offset+length<=this.diskBytes&&length<=16*1024**2);
    const result=Buffer.alloc(length);let done=0;
    while(done<length){const at=offset+done,logicalChunk=Math.floor(at/this.chunkBytes),inside=at%this.chunkBytes,n=Math.min(length-done,this.chunkBytes-inside),where=this.location(logicalChunk),table=this.table(where.table),entry=table.readBigUInt64BE(where.entry),status=Number(entry>>62n),index=integer(entry&mask);need((entry&0x3f80000000000000n)===0n);
      if(status===0||status===2)need(index===0);
      else if(status===1){need(index>0);read(this.fd,n,index*this.chunkBytes+inside).copy(result,done)}
      else{
        need(index>0);const bitmapIndex=integer(table.readBigUInt64BE(where.bitmap));need(bitmapIndex>0);
        let bitmap=this.bitmaps.get(bitmapIndex);if(!bitmap){bitmap=this.physical(bitmapIndex);if(this.bitmaps.size>=8)this.bitmaps.delete(this.bitmaps.keys().next().value!);this.bitmaps.set(bitmapIndex,bitmap)}
        let copied=0;while(copied<n){const pos=inside+copied,sector=where.groupChunk*(this.chunkBytes/this.sectorBytes)+Math.floor(pos/this.sectorBytes),state=(bitmap[Math.floor(sector/4)]>>((sector%4)*2))&3,m=Math.min(n-copied,this.sectorBytes-pos%this.sectorBytes);need(state!==3);if(state===1)read(this.fd,m,index*this.chunkBytes+pos).copy(result,done+copied);copied+=m}
      }done+=n;
    }return result;
  }
  growth(targetBytes:number){need(Number.isSafeInteger(targetBytes)&&targetBytes>this.diskBytes&&targetBytes<=this.maximumBytes&&targetBytes%this.sectorBytes===0);return new OriginalAsifGrowth(this,targetBytes)}
}

export class OriginalAsifGrowth {
  private nextChunk:number;private readonly tables=new Map<number,Buffer>();private readonly written=new Map<number,number>();private committed=false;private readonly zero:Buffer;
  constructor(private readonly original:OriginalAsifDisk,readonly targetBytes:number){this.nextChunk=Math.ceil(fs.fstatSync(original.fd).size/original.chunkBytes);this.zero=Buffer.alloc(original.chunkBytes)}
  private append(value:Buffer){need(value.length===this.original.chunkBytes);const index=this.nextChunk++;write(this.original.fd,value,index*this.original.chunkBytes);return index}
  write(offset:number,value:Buffer){
    need(!this.committed&&Number.isSafeInteger(offset)&&offset>=0&&offset+value.length<=this.targetBytes);let done=0;const original=this.original;
    while(done<value.length){const at=offset+done,logicalChunk=Math.floor(at/original.chunkBytes),inside=at%original.chunkBytes,n=Math.min(value.length-done,original.chunkBytes-inside),chunk=Buffer.alloc(original.chunkBytes),previous=this.written.get(logicalChunk);
      if(previous!==undefined){if(previous)read(original.fd,original.chunkBytes,previous*original.chunkBytes).copy(chunk)}
      else if(logicalChunk*original.chunkBytes<original.diskBytes)original.read(logicalChunk*original.chunkBytes,Math.min(original.chunkBytes,original.diskBytes-logicalChunk*original.chunkBytes)).copy(chunk);
      value.copy(chunk,inside,done,done+n);const physical=chunk.equals(this.zero)?0:this.append(chunk),where=original.location(logicalChunk);let table=this.tables.get(where.table);if(!table){table=Buffer.from(original.table(where.table));this.tables.set(where.table,table)}
      table.writeBigUInt64BE(physical?(1n<<62n)|BigInt(physical):0n,where.entry);this.written.set(logicalChunk,physical);done+=n;
    }
  }
  commit(){
    need(!this.committed);const original=this.original,directory=Buffer.from(original.directory);
    // Apple's driver keeps one live directory and updates its tables in place. A new generation in the other
    // slot, with tables appended at the end of the file, made that driver move chunks and switch slots during the
    // next guest session; when that session's close was cut short the newest directory pointed at chunks it had
    // already released and the image lost its partition map (seen on macOS 27.2.1). Keep the single live
    // generation instead: new data chunks are durable first, then each existing table is rewritten where it is.
    fs.fsyncSync(original.fd);let moved=false;
    for(const [index,table]of this.tables){const at=integer(directory.readBigUInt64BE(8+index*8));if(at)write(original.fd,table,at*original.chunkBytes);else{directory.writeBigUInt64BE(BigInt(this.append(table)),8+index*8);moved=true}}
    fs.fsyncSync(original.fd);if(moved){write(original.fd,directory,original.directoryOffsets[original.activeDirectory]);fs.fsyncSync(original.fd)}
    const header=Buffer.from(original.header);header.writeBigUInt64BE(BigInt(this.targetBytes/original.sectorBytes),48);Buffer.from(randomUUID().replace(/-/g,''),'hex').copy(header,32);write(original.fd,header,0);fs.fsyncSync(original.fd);this.committed=true;
  }
}
