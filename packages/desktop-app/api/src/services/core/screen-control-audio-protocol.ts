export type SystemAudioStartRequest = {sessionKey:string;displayId:number};
export type SystemAudioReadRequest = {sessionKey:string;maxFrames?:number;timeoutMs?:number};
export type SystemAudioReadResult = {
  format:'pcm_f32le';sampleRate:48000;channels:2;frames:number;data:string;
  sequence:number;timestampUs:number;droppedFrames:number;
};
export function validateSystemAudioStart(value:SystemAudioStartRequest):void {
  if(!value || typeof value.sessionKey!=='string' || !value.sessionKey ||
      Object.keys(value).some(key=>!['sessionKey','displayId'].includes(key)) ||
      Buffer.byteLength(value.sessionKey)>128 || !Number.isInteger(value.displayId) ||
      value.displayId<=0 || value.displayId>0xffffffff)
    throw Error('System audio requires an owned session key and exact display ID.');
}
export function validateSystemAudioRead(value:SystemAudioReadRequest):{maxFrames:number;timeoutMs:number} {
  if(!value || typeof value.sessionKey!=='string' || !value.sessionKey || Buffer.byteLength(value.sessionKey)>128 ||
     Object.keys(value).some(key=>!['sessionKey','maxFrames','timeoutMs'].includes(key)))
    throw Error('Owned system audio read request required.');
  const maxFrames=value.maxFrames??960,timeoutMs=value.timeoutMs??100;
  if(!Number.isInteger(maxFrames)||maxFrames<1||maxFrames>4800||
     !Number.isInteger(timeoutMs)||timeoutMs<0||timeoutMs>1000)
    throw Error('System audio pull exceeds its bounded frame or time limit.');
  return {maxFrames,timeoutMs};
}
export function validateSystemAudioResponse(value:unknown,expected:SystemAudioStartRequest&{
  maxFrames:number;lastSequence?:number;lastTimestampUs?:number;lastDroppedFrames?:number;
}):SystemAudioReadResult {
  const v=value as Record<string,unknown>;
  if(!v || v.type!=='audio' || v.sessionKey!==expected.sessionKey || v.displayId!==expected.displayId ||
     v.format!=='pcm_f32le'||v.sampleRate!==48000||v.channels!==2 ||
     !Number.isSafeInteger(v.frames)||Number(v.frames)<0||Number(v.frames)>expected.maxFrames ||
     Number(v.frames)>4800 || typeof v.data!=='string'||v.data.length>51200 ||
     !Number.isSafeInteger(v.sequence)||Number(v.sequence)<=Number(expected.lastSequence??0) ||
     !Number.isSafeInteger(v.timestampUs)||Number(v.timestampUs)<=0||Number(v.timestampUs)<Number(expected.lastTimestampUs??0) ||
     !Number.isSafeInteger(v.droppedFrames)||Number(v.droppedFrames)<Number(expected.lastDroppedFrames??0))
    throw Error('Invalid or stale system audio response.');
  const bytes=Buffer.from(v.data as string,'base64');
  if(bytes.length!==Number(v.frames)*8 || bytes.length>38400 || bytes.toString('base64')!==v.data)
    throw Error('Invalid system audio PCM payload.');
  return {format:'pcm_f32le',sampleRate:48000,channels:2,frames:Number(v.frames),data:v.data as string,
    sequence:Number(v.sequence),timestampUs:Number(v.timestampUs),droppedFrames:Number(v.droppedFrames)};
}
