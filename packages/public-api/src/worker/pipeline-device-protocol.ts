import registry from '../../../pipeline-app/data/managed-device-registry.json';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { strictObject } from './pipeline-contract';

export const pipelineControllerId = '6274c588cc041450';
export const pipelineDeviceFrameLimit = 8 * 1024 * 1024;
const matches = registry.filter(device => device.deviceId === pipelineControllerId);
if (matches.length !== 1 || !matches[0].deviceIdentity?.publicKey || matches[0].rolloutHostDns !== 'allens-macbook-pro.tailnet.ts.net')
  throw Error('Original Pipeline controller identity is unavailable');
export const pipelineController = { deviceId: pipelineControllerId, deviceName: matches[0].deviceName,
  publicKey: matches[0].deviceIdentity.publicKey, physicalHost: matches[0].rolloutHostDns,
  origin: 'https://agle.tailnet.ts.net' };
export type DeviceClientFrame = components['schemas']['PipelineDeviceClientFrame'];
export type DeviceServerFrame = components['schemas']['PipelineDeviceServerFrame'];
export type DeviceExportRequest = components['schemas']['PipelineDeviceExportRequest'];
export type DeviceServiceControl = components['schemas']['PipelineDeviceServiceControl'];
export type DeviceServiceStatus = components['schemas']['PipelineDeviceServiceStatus'];
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const status = (value: unknown) => Number.isInteger(value) && Number(value) >= 200 && Number(value) <= 599;
const closeCode = (value: unknown) => Number.isInteger(value) && Number(value) >= 1000 && Number(value) <= 4999;
export function parseDeviceExportRequest(value: unknown): DeviceExportRequest {
  if (!object(value)) throw Error('Closed Pipeline export request required');
  const action = value.action;
  strictObject(value, action === 'status' ? ['action'] : action === 'manifest' || action === 'abort' ? ['action','transferId'] :
    action === 'page' ? ['action','transferId','chain','tableIndex','afterRowId'] : ['action','transferId','manifestHash','chain']);
  if (!['status','manifest','page','activate','abort'].includes(String(action)) || action !== 'status' && !uuid(value.transferId)) throw Error('Invalid Pipeline export action');
  if (action === 'page' && (!hash(value.chain) || !Number.isSafeInteger(value.tableIndex) || Number(value.tableIndex) < 0 || value.afterRowId!==null&&!Number.isSafeInteger(value.afterRowId))) throw Error('Invalid Pipeline export cursor');
  if (action === 'activate' && (!hash(value.chain) || !hash(value.manifestHash))) throw Error('Invalid Pipeline authority seal');
  return value as DeviceExportRequest;
}
export function parseDeviceServiceControl(value: unknown): DeviceServiceControl {
  if (!object(value)) throw Error('Closed Pipeline service control required');
  strictObject(value, value.action === 'move-to-device' ? ['action','requestId','expectedRevision','deviceId'] : ['action','requestId','expectedRevision','transferId']);
  if (!uuid(value.requestId) || !Number.isSafeInteger(value.expectedRevision) || Number(value.expectedRevision) < 0 ||
      !(value.action === 'move-to-device' && value.deviceId === pipelineControllerId || value.action === 'cancel-move' && uuid(value.transferId))) throw Error('Invalid Pipeline service control');
  return value as DeviceServiceControl;
}
export function parseDeviceClientFrame(text: string): DeviceClientFrame {
  if (new TextEncoder().encode(text).length > pipelineDeviceFrameLimit) throw Error('Pipeline device frame exceeds bound');
  const value: unknown = JSON.parse(text);if (!object(value)) throw Error('Closed Pipeline device frame required');
  switch (value.type) {
    case 'hello':
      strictObject(value,['type','version','deviceId','source','epoch','nonce','signature']);
      if (value.version !== 1 || value.deviceId !== pipelineControllerId || !sha(value.source) || value.epoch !== null && !uuid(value.epoch) || !uuid(value.nonce) || typeof value.signature !== 'string' || value.signature.length > 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.signature)) throw Error('Invalid original-device proof');
      break;
    case 'activated':
      strictObject(value,['type','epoch','manifestHash']);if(!uuid(value.epoch)||!hash(value.manifestHash))throw Error('Invalid original authority seal');break;
    case 'response':
      strictObject(value,['type','id','status','body']);if (!uuid(value.id) || !status(value.status) || !object(value.body)) throw Error('Invalid device response');break;
    case 'device-request':
      strictObject(value,['type','id','body']);if (!uuid(value.id)) throw Error('Invalid device request');parseDeviceExportRequest(value.body);break;
    case 'runner-event':
      strictObject(value,['type','socketId','message']);if (!uuid(value.socketId) || typeof value.message !== 'string' || value.message.length > 2097152) throw Error('Invalid runner relay');break;
    case 'runner-close':
      strictObject(value,['type','socketId','code']);if (!uuid(value.socketId) || !closeCode(value.code)) throw Error('Invalid runner close');break;
    case 'ping': strictObject(value,['type']);break;
    default: throw Error('Unknown Pipeline device frame');
  }
  return value as DeviceClientFrame;
}
export function parseDeviceServerFrame(text: string): DeviceServerFrame {
  if (new TextEncoder().encode(text).length > pipelineDeviceFrameLimit) throw Error('Pipeline server frame exceeds bound');
  const value: unknown = JSON.parse(text);if (!object(value)) throw Error('Closed Pipeline server frame required');
  switch (value.type) {
    case 'challenge':
      strictObject(value,['type','version','deviceId','nonce']);if (value.version !== 1 || value.deviceId !== pipelineControllerId || !uuid(value.nonce)) throw Error('Invalid service challenge');break;
    case 'ready':
      strictObject(value,['type','location','epoch','transferId']);if (!['cloud','moving','device'].includes(String(value.location)) || value.epoch !== null && !uuid(value.epoch) || value.transferId !== undefined && !uuid(value.transferId)) throw Error('Invalid Pipeline authority');break;
    case 'request':
      strictObject(value,['type','id','operation','body','actor']);
      if (!uuid(value.id) || !['snapshot','source','command','control','runner','build-runner','recovery-capabilities','service-prepare','store-review-note'].includes(String(value.operation)) || !object(value.body) || value.actor !== undefined && (typeof value.actor !== 'string' || value.actor.length > 320)) throw Error('Invalid device operation');break;
    case 'device-response':
      strictObject(value,['type','id','status','body']);if (!uuid(value.id) || !status(value.status) || !object(value.body)) throw Error('Invalid authority response');break;
    case 'transfer': strictObject(value,['type','transferId']);if (!uuid(value.transferId)) throw Error('Invalid transfer');break;
    case 'runner-open':
      strictObject(value,['type','socketId','scope','channel']);if (!uuid(value.socketId) || !['runner','build-runner'].includes(String(value.scope)) || !(value.scope === 'build-runner' ? value.channel === 'builds' : value.channel === 'commands' || value.channel === 'inventory')) throw Error('Invalid original runner scope');break;
    case 'runner-message':
      strictObject(value,['type','socketId','message']);if (!uuid(value.socketId) || typeof value.message !== 'string' || new TextEncoder().encode(value.message).length > 128000) throw Error('Invalid runner message');break;
    case 'runner-close':
      strictObject(value,['type','socketId','code']);if (!uuid(value.socketId) || !closeCode(value.code)) throw Error('Invalid runner close');break;
    case 'pong': strictObject(value,['type']);break;
    default: throw Error('Unknown Pipeline server frame');
  }
  return value as DeviceServerFrame;
}
export function deviceProofPayload(nonce: string, source: string, epoch: string | null): string {
  return JSON.stringify(['pipeline-device-service',1,pipelineControllerId,nonce,source,epoch]);
}
export async function verifyDeviceHello(frame: Extract<DeviceClientFrame,{type:'hello'}>, nonce: string): Promise<boolean> {
  if (frame.nonce !== nonce) return false;
  try {
    const bytes = Uint8Array.from(atob(pipelineController.publicKey.replace(/-----[^-]+-----|\s/g,'')), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('spki',bytes,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    const signature = Uint8Array.from(atob(frame.signature),c=>c.charCodeAt(0));
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,signature,new TextEncoder().encode(deviceProofPayload(nonce,frame.source,frame.epoch)));
  } catch { return false; }
}
export const deviceHash = async (value: unknown): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(byte=>byte.toString(16).padStart(2,'0')).join('');
