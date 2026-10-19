import type { DurableObjectState, SqlStorageValue } from '@cloudflare/workers-types';
import { isPipelineOperator } from './pipeline-access';
import { deviceHash, pipelineControllerId, type DeviceExportRequest, type DeviceServiceControl } from './pipeline-device-protocol';

export const deviceAuthorityKey = 'pipeline-device:authority';
export class PipelineServiceConflict extends Error {}
export type TransferCursor = { tableIndex: number; afterRowId: number | null };
export type TransferTable = { name: string; columns: string[]; count: number };
type Page = { table: string; rows: { rowId: number; values: unknown[] }[]; before: TransferCursor; next: TransferCursor; done: boolean };
type Transfer = { id: string; actor: string; requestId: string; inputHash: string; alarmAt: number | null;
  manifestHash: string; tables: TransferTable[]; cursor: TransferCursor; chain: string;
  last?: { previousChain: string; before: TransferCursor; chain: string }; };
export type DeviceAuthority = { location: 'cloud'; revision: number; lastControl?: { requestId: string; inputHash: string } } |
 { location: 'moving'; revision: number; transfer: Transfer } |
 { location: 'device'; revision: number; epoch: string; transfer: Transfer };
const identifier = (value: string) => { if (!/^[a-z][a-z0-9_]{0,80}$/.test(value)) throw new PipelineServiceConflict('Unsupported Pipeline table or column'); return '"'+value+'"'; };
const cell = (value: SqlStorageValue): unknown => {
  if (value instanceof ArrayBuffer) { const bytes=new Uint8Array(value);let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));return {blob:btoa(text)}; }
  if (value !== null && typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value))) throw new PipelineServiceConflict('Unsupported Pipeline SQL value');
  return value;
};
function jsonValue(value: unknown): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) { value.forEach(jsonValue); return; }
  if (value && typeof value === 'object' && [Object.prototype,null].includes(Object.getPrototypeOf(value))) { Object.values(value).forEach(jsonValue); return; }
  throw new PipelineServiceConflict('Unsupported Pipeline stored value; cloud authority retained');
}
/** Only invoked inside the wrapper's serialized source gate. No source job is deleted. */
export class PipelineDeviceTransfer {
  constructor(private ctx: DurableObjectState, private state: () => DeviceAuthority,
    private persist: (value: DeviceAuthority) => Promise<void>, private prepare: (transferId: string) => Promise<boolean>,
    private sourceIdle: () => boolean, private notify: (transferId: string) => void) {}
  private async manifest(id: string, alarmAt: number | null) {
    const sql = this.ctx.storage.sql;
    const schema = [...sql.exec<{type:string;name:string;table_name:string;sql:string}>(
      "SELECT type,name,tbl_name AS table_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND substr(name,1,7)!='sqlite_' AND substr(name,1,4)!='_cf_' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END,name")];
    if (!schema.length || schema.some(row => !['table','index','trigger'].includes(row.type))) throw new PipelineServiceConflict('Unsupported Pipeline schema');
    for (const row of schema) { identifier(row.name); identifier(row.table_name); }
    const tables = schema.filter(row=>row.type==='table').map(row => {
      const name = identifier(row.name), columns = sql.exec('SELECT * FROM '+name+' LIMIT 0').columnNames;
      columns.forEach(identifier);
      if (columns.includes('rowid') || /WITHOUT\s+ROWID|AUTOINCREMENT|GENERATED\s+ALWAYS/i.test(row.sql)) throw new PipelineServiceConflict('Unsupported Pipeline row identity');
      const count = sql.exec<{count:number}>('SELECT COUNT(*) AS count FROM '+name).one().count;
      if (!Number.isSafeInteger(count) || count < 0) throw new PipelineServiceConflict('Invalid Pipeline table size');
      return { name: row.name, columns, count };
    });
    if(tables.reduce((sum,table)=>sum+table.count,0)>1000000)throw new PipelineServiceConflict('Pipeline state needs a separately reviewed bulk move');
    const stored = await this.ctx.storage.list({limit:1000});
    if (stored.size === 1000) throw new PipelineServiceConflict('Pipeline state export exceeds bound');
    const values = [...stored].filter(([key])=>!key.startsWith('pipeline-device:')).sort(([a],[b])=>a.localeCompare(b));
    for (const [key,value] of values) { if (key.startsWith('__device_') || key==='__alarm') throw new PipelineServiceConflict('Reserved Pipeline state key'); jsonValue(value); }
    const result = { version: 1, transferId: id, deviceId: pipelineControllerId, schema, tables, values, alarmAt };
    if (new TextEncoder().encode(JSON.stringify(result)).length > 4*1024*1024) throw new PipelineServiceConflict('Pipeline manifest exceeds bound');
    return result;
  }
  async control(body: DeviceServiceControl, actor: unknown): Promise<void> {
    if (!isPipelineOperator(actor)) throw new PipelineServiceConflict('Verified Pipeline operator required');
    const current = this.state(), inputHash = await deviceHash(body);
    const previous = current.location==='moving' || current.location==='device'
      ? {requestId:current.transfer.requestId,inputHash:current.transfer.inputHash} : current.lastControl;
    if (previous?.requestId===body.requestId) { if (previous.inputHash!==inputHash) throw new PipelineServiceConflict('Service request changed'); return; }
    if (body.expectedRevision !== current.revision) throw new PipelineServiceConflict('Pipeline service changed; refresh first');
    if (body.action==='cancel-move') {
      if (current.location!=='moving' || current.transfer.id!==body.transferId) throw new PipelineServiceConflict('Only an uncommitted service move can be cancelled');
      await this.persist({location:'cloud',revision:current.revision+1,lastControl:{requestId:body.requestId,inputHash}});
      if (current.transfer.alarmAt!==null) await this.ctx.storage.setAlarm(current.transfer.alarmAt);
      return;
    }
    if (current.location!=='cloud' || !this.sourceIdle()) throw new PipelineServiceConflict('Wait for current Pipeline work to finish before moving its service');
    const id=crypto.randomUUID();
    // The original device holds the canonical machine lease while the cloud is
    // frozen. A concurrent native publisher cannot lose its authorization reads.
    if (!await this.prepare(id)) throw new PipelineServiceConflict('The original Pipeline device is busy or unavailable');
    const alarmAt = await this.ctx.storage.getAlarm(), manifest = await this.manifest(id,alarmAt), manifestHash = await deviceHash(manifest);
    const transfer: Transfer = {id,actor,requestId:body.requestId,inputHash,alarmAt,manifestHash,tables:manifest.tables,
      cursor:{tableIndex:0,afterRowId:null},chain:manifestHash};
    await this.ctx.storage.deleteAlarm();
    try { await this.persist({location:'moving',revision:current.revision+1,transfer}); this.notify(id); }
    catch(error) {
      if(this.state().location==='moving')await this.persist({location:'cloud',revision:current.revision+2,lastControl:{requestId:body.requestId,inputHash}});
      if(alarmAt!==null)await this.ctx.storage.setAlarm(alarmAt);throw error;
    }
  }
  private page(transfer: Transfer, before: TransferCursor): Page {
    const table = transfer.tables[before.tableIndex];
    if (!table) throw new PipelineServiceConflict('Invalid Pipeline export table');
    const bindings = before.afterRowId===null ? [] : [before.afterRowId];
    const cursor = this.ctx.storage.sql.exec<Record<string,SqlStorageValue>>('SELECT rowid AS __pipeline_rowid,* FROM '+identifier(table.name)+(before.afterRowId===null?'':' WHERE rowid>?')+' ORDER BY rowid LIMIT 20',...bindings);
    const rows: Page['rows'] = []; let bytes=0,exhausted=true;
    for (const row of cursor) {
      const rowId = row.__pipeline_rowid;
      if (typeof rowId!=='number' || !Number.isSafeInteger(rowId)) throw new PipelineServiceConflict('Unsupported Pipeline row identity');
      const encoded = {rowId,values:table.columns.map(column=>cell(row[column]))};
      const size = new TextEncoder().encode(JSON.stringify(encoded)).length;
      if (size>4*1024*1024) throw new PipelineServiceConflict('A Pipeline record exceeds the transfer bound');
      if (bytes+size>4*1024*1024) {exhausted=false;break;}
      rows.push(encoded);bytes+=size;
    }
    // A full page needs one more indexed page before the table is complete.
    const tableDone = exhausted && rows.length<20;
    const next = tableDone ? {tableIndex:before.tableIndex+1,afterRowId:null} : {tableIndex:before.tableIndex,afterRowId:rows.at(-1)!.rowId};
    return {table:table.name,rows,before,next,done:next.tableIndex===transfer.tables.length};
  }
  async request(body: DeviceExportRequest): Promise<Record<string,unknown>> {
    const current = this.state();
    if (body.action==='status') return {location:current.location,epoch:current.location==='device'?current.epoch:null,
      ...(current.location==='moving'?{transferId:current.transfer.id}:current.location==='device'?{manifestHash:current.transfer.manifestHash,chain:current.transfer.chain}:{})};
    if (current.location==='cloud' || current.transfer.id!==body.transferId) throw new PipelineServiceConflict('The original Pipeline move is unavailable');
    const transfer=current.transfer;
    if (body.action==='abort') {
      if(current.location!=='moving')throw new PipelineServiceConflict('Committed Pipeline authority cannot be reverted');
      await this.persist({location:'cloud',revision:current.revision+1,lastControl:{requestId:transfer.requestId,inputHash:transfer.inputHash}});
      if(transfer.alarmAt!==null)await this.ctx.storage.setAlarm(transfer.alarmAt);
      return {location:'cloud',epoch:null};
    }
    if (body.action==='manifest') {
      const manifest=await this.manifest(transfer.id,transfer.alarmAt);
      if (await deviceHash(manifest)!==transfer.manifestHash) throw new PipelineServiceConflict('Frozen Pipeline state changed');
      return {manifest,manifestHash:transfer.manifestHash};
    }
    if (body.action==='activate') {
      if (body.manifestHash!==transfer.manifestHash || body.chain!==transfer.chain || transfer.cursor.tableIndex!==transfer.tables.length) throw new PipelineServiceConflict('Pipeline state transfer is incomplete');
      if (current.location==='moving') await this.persist({location:'device',revision:current.revision+1,epoch:transfer.id,transfer});
      return {location:'device',epoch:transfer.id,manifestHash:transfer.manifestHash};
    }
    if (current.location!=='moving') throw new PipelineServiceConflict('Pipeline cloud authority is read-only');
    const before={tableIndex:body.tableIndex,afterRowId:body.afterRowId};
    const same=(a:TransferCursor,b:TransferCursor)=>a.tableIndex===b.tableIndex&&a.afterRowId===b.afterRowId;
    const retry=transfer.last?.previousChain===body.chain && same(transfer.last.before,before);
    if (!retry && (body.chain!==transfer.chain || !same(transfer.cursor,before))) throw new PipelineServiceConflict('Pipeline export cursor changed');
    const page=this.page(transfer,before), chain=await deviceHash([body.chain,page]);
    if (retry && chain!==transfer.last!.chain) throw new PipelineServiceConflict('Frozen Pipeline page changed');
    if (!retry) await this.persist({...current,transfer:{...transfer,cursor:page.next,chain,last:{previousChain:body.chain,before,chain}}});
    return {page,chain,manifestHash:transfer.manifestHash};
  }
}
