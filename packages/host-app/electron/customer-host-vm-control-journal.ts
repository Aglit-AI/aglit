import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseCustomerHostVmControlOwner, type CustomerHostVmControlOwner } from '../../host-setup-shared/src/contracts/customer-host-vm-control';

type Receipt = { request_id: string; owner: CustomerHostVmControlOwner; operation: 'stop' | 'restart' | 'resize'; disk_gb?:number; admittedAt: number };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const stamp = (value: fs.Stats) => [value.dev, value.ino, value.size, value.mtimeMs, value.ctimeMs].join(':');

/** Native private replay ledger. An uncertain admission is retained, never retried. */
export function createCustomerHostVmControlJournal(deps: {
  profile: string;
  assertOwner(): Promise<void>;
  prepareWindowsDirectory?(directory: string): Promise<void>;
  storage: { isEncryptionAvailable(): boolean; encryptString(value: string): Buffer; decryptString(value: Buffer): string };
}) {
  const root = path.join(deps.profile, 'host-vm-control-v1'), file = path.join(root, 'admissions.sealed');
  let busy = false;
  return {
    async claim(receipt: Receipt): Promise<boolean> {
      if (busy) throw Error('Native VM admission is busy');
      busy = true;
      try {
        await deps.assertOwner();
        if (!['stop','restart','resize'].includes(receipt.operation)||receipt.operation==='resize'&&(!Number.isInteger(receipt.disk_gb)||Number(receipt.disk_gb)<64||Number(receipt.disk_gb)>1024)||!uuid.test(receipt.request_id) || !deps.storage.isEncryptionAvailable()) throw Error('Private native VM admission unavailable');
        if (process.platform === 'win32') {
          if (!deps.prepareWindowsDirectory) throw Error('Private Windows admission directory unavailable');
          await deps.prepareWindowsDirectory(root);
        }
        else { try { fs.mkdirSync(root, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; } }
        const directory = fs.lstatSync(root);
        const canonical = fs.realpathSync(root);
        if (!directory.isDirectory() || directory.isSymbolicLink() ||
            (process.platform === 'win32' ? canonical.toLowerCase() !== root.toLowerCase() : canonical !== root) ||
            process.platform !== 'win32' && (directory.uid !== process.getuid?.() || (directory.mode & 0o077)))
          throw Error('Original private native VM admission directory required');
        const originalDirectory = [directory.dev, directory.ino].join(':');
        let previous: string | undefined;
        let records: Receipt[] = [];
        try {
          const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          try {
            const stat = fs.fstatSync(fd);
            if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 256 * 1024 ||
                process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600))
              throw Error('Private native VM admission record required');
            const encrypted = fs.readFileSync(fd);
            try { records = JSON.parse(deps.storage.decryptString(encrypted)); } finally { encrypted.fill(0); }
            previous = stamp(stat);
            if (stamp(fs.fstatSync(fd)) !== previous || stamp(fs.lstatSync(file)) !== previous ||
                !Array.isArray(records) || records.length > 256 || records.some(value => !value ||
                  Object.keys(value).sort().join(',') !== (value.operation==='resize'?'admittedAt,disk_gb,operation,owner,request_id':'admittedAt,operation,owner,request_id') || !uuid.test(value.request_id) ||
                  !['stop', 'restart','resize'].includes(value.operation) || value.operation==='resize'&&(!Number.isInteger(value.disk_gb)||Number(value.disk_gb)<64||Number(value.disk_gb)>1024) || !Number.isSafeInteger(value.admittedAt)))
              throw Error('Original native VM admission record changed');
            for (const value of records) parseCustomerHostVmControlOwner(value.owner);
          } finally { fs.closeSync(fd); }
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        if (records.some(value => value.request_id === receipt.request_id)) return false;
        records = records.filter(value => value.admittedAt > Date.now() - 24 * 60 * 60 * 1000);
        if (records.length >= 256) throw Error('Native VM admission budget exhausted');
        const encrypted = deps.storage.encryptString(JSON.stringify([...records, receipt]));
        const temporary = path.join(root, randomUUID() + '.sealed');
        let fd: number | undefined;
        try {
          fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
          fs.writeFileSync(fd, encrypted); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
          await deps.assertOwner();
          const current = fs.lstatSync(root);
          if ([current.dev, current.ino].join(':') !== originalDirectory ||
              (previous ? stamp(fs.lstatSync(file)) !== previous : fs.existsSync(file))) throw Error('Native VM admission custody changed');
          fs.renameSync(temporary, file);
          if (process.platform !== 'win32') {
            const directoryFd = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
            try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
          }
        } finally {
          encrypted.fill(0); if (fd !== undefined) fs.closeSync(fd);
          try { fs.unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }
        return true;
      } finally { busy = false; }
    },
  };
}
