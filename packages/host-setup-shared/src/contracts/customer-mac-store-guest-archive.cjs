const {createHash}=require('node:crypto');

const member=Buffer.from('customer-vendor-bootstrap','utf8');
const failed=()=>Error('Original signed guest bootstrap archive required');
const hash=(bytes       )=>createHash('sha256').update(bytes).digest('hex');
function crc32(bytes       )        {
  let crc=0xffffffff;
  for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)}
  return (crc^0xffffffff)>>>0;
}
/** One stored regular file, no extraction destination supplied by an archive.
 * This data is never executed on the Host. Its original native-source admission
 * and Developer ID signature remain mandatory before packaging and in guest. */
function createMacStoreGuestArchive(bytes       ,expected                                       )        {
  if(!Buffer.isBuffer(bytes)||!expected||Object.keys(expected).sort().join(',')!=='bytes,sha256'||
    !Number.isSafeInteger(expected.bytes)||expected.bytes<1||expected.bytes>1048576||bytes.length!==expected.bytes||
    !/^[a-f0-9]{64}$/.test(expected.sha256)||hash(bytes)!==expected.sha256)throw failed();
  const crc=crc32(bytes),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(33,12);
  local.writeUInt32LE(crc,14);local.writeUInt32LE(bytes.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(member.length,26);
  central.writeUInt32LE(0x02014b50);central.writeUInt16LE(0x0314,4);central.writeUInt16LE(20,6);central.writeUInt16LE(33,14);
  central.writeUInt32LE(crc,16);central.writeUInt32LE(bytes.length,20);central.writeUInt32LE(bytes.length,24);central.writeUInt16LE(member.length,28);
  central.writeUInt32LE((0o100755*65536)>>>0,38);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
  end.writeUInt32LE(central.length+member.length,12);end.writeUInt32LE(local.length+member.length+bytes.length,16);
  return Buffer.concat([local,member,bytes,central,member,end]);
}
/** Exact canonical re-encoding rejects paths, duplicates, links, encryption,
 * extras/comments, alternate methods/sizes, CRC changes and trailing bytes. */
function verifyMacStoreGuestArchive(archive       ,expected                                       )                                                      {
  if(!expected||typeof expected!=='object'||!Number.isSafeInteger(expected.bytes)||expected.bytes<1||expected.bytes>1048576||!Buffer.isBuffer(archive)||archive.length<30+member.length+1+46+member.length+22||archive.length>1048576+256)throw failed();
  if(archive.readUInt32LE(0)!==0x04034b50||archive.readUInt16LE(26)!==member.length||archive.readUInt16LE(28)!==0)throw failed();
  const start=30+member.length,end=start+expected.bytes;
  if(end>archive.length)throw failed();
  const bytes=archive.subarray(start,end),canonical=createMacStoreGuestArchive(bytes,expected);
  if(!canonical.equals(archive))throw failed();
  return Object.freeze({archiveBytes:archive.length,archiveSha256:hash(archive)});
}

module.exports={createMacStoreGuestArchive,verifyMacStoreGuestArchive};

/** Main-only fixed guest program. It never extracts archive-named paths: the
 * sole stored member is copied from its canonical fixed offset into a fixed
 * guest staging path, then both its digest and original signature are checked. */
function guestBootstrapCommand(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='archiveBytes,archiveSha256,bytes,sha256'||
    !Number.isSafeInteger(value.bytes)||value.bytes<1||value.bytes>1048576||value.archiveBytes!==value.bytes+30+member.length+46+member.length+22||
    !/^[a-f0-9]{64}$/.test(value.sha256)||!/^[a-f0-9]{64}$/.test(value.archiveSha256))throw failed();
  const archive="'/Volumes/My Shared Files/aglit-bootstrap/customer-vendor-bootstrap.zip'";
  const target='/usr/local/libexec/aglit-customer/customer-vendor-bootstrap',temporary=target+'.archive-staged';
  const publisher='=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)" and identifier "ai.aglit.customer.vendor-bootstrap-v1"';
  const program=`set -eu; umask 077; test ! -e /private/var/db/aglit-customer-vendor/receipt.json; test ! -L /private/var/db/aglit-customer-vendor/receipt.json; test ! -e ${target}; test ! -L ${target}; test ! -e ${temporary}; test ! -L ${temporary}; test "$(/usr/bin/stat -f %z ${archive})" = '${value.archiveBytes}'; test "$(/usr/bin/shasum -a 256 ${archive} | /usr/bin/cut -d ' ' -f 1)" = '${value.archiveSha256}'; /usr/bin/install -d -m 755 /usr/local/libexec/aglit-customer; set -C; : > ${temporary}; /bin/dd if=${archive} of=${temporary} bs=1 skip=${30+member.length} count=${value.bytes}; test "$(/usr/bin/stat -f %z ${temporary})" = '${value.bytes}'; test "$(/usr/bin/shasum -a 256 ${temporary} | /usr/bin/cut -d ' ' -f 1)" = '${value.sha256}'; /bin/chmod 755 ${temporary}; /usr/bin/codesign --verify --strict -R '${publisher}' ${temporary}; test ! -e ${target}; /bin/mv ${temporary} ${target}; /bin/sync; exec ${target} --bootstrap`;
  return Object.freeze({name:'/usr/bin/sudo',args:Object.freeze(['-n','/bin/sh','-c',program])});
}
module.exports.guestBootstrapCommand=guestBootstrapCommand;
