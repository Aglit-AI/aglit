'use strict';
const { createHash } = require('node:crypto');
const { crc32 } = require('node:zlib');
const { inspectCustomerCliBootstrapTree } = require('./customer-cli-bootstrap-tree.cjs');

const desktopCliTreeName = 'customer-cli-bootstrap';

// The signed app contains the inspectable tree. Use one canonical stored
// ZIP representation only for transport, shared by the builder and the host.
function createDesktopMacCliBootstrap(root) {
  const files = [];
  const inventory = inspectCustomerCliBootstrapTree(root, (name, bytes) => {
    if (!/^[\x20-\x7e]+$/.test(name) || name.includes('\\') || name.length > 2048)
      throw Error('Invalid CLI bootstrap transport path');
    files.push({ name: Buffer.from(name), bytes });
  });
  files.sort((a, b) => a.name.compare(b.name));

  const localParts = [], centralParts = [];
  let offset = 0, centralBytes = 0;
  for (const { name, bytes } of files) {
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    const checksum = crc32(bytes);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);

    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(bytes.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 * 65536) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, name, bytes);
    centralParts.push(central, name);
    offset += local.length + name.length + bytes.length;
    centralBytes += central.length + name.length;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBytes, 12);
  end.writeUInt32LE(offset, 16);
  if (offset + centralBytes + end.length > 64 * 1024 ** 2)
    throw Error('Desktop CLI bootstrap exceeds the transport limit');
  const archive = Buffer.concat([...localParts, ...centralParts, end]);
  return { archive, descriptor: { ...inventory, archiveBytes: archive.length, archiveSha256: createHash('sha256').update(archive).digest('hex') } };
}

module.exports = { createDesktopMacCliBootstrap, desktopCliTreeName };
