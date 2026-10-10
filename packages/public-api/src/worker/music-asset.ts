/** Formats are determined by validated bytes, never caller filenames or MIME headers. */
export const MUSIC_FORMATS: Record<string, {mime: string; extension: string}> = {
  wav: {mime:'audio/wav',extension:'wav'}, midi:{mime:'audio/midi',extension:'mid'},
  musicxml:{mime:'application/vnd.recordare.musicxml+xml',extension:'musicxml'},
  pdf:{mime:'application/pdf',extension:'pdf'},png:{mime:'image/png',extension:'png'},svg:{mime:'image/svg+xml',extension:'svg'},
};
export function validMusicAsset(bytes: Uint8Array, format: string, worker: boolean): boolean {
  if (!MUSIC_FORMATS[format] || !bytes.length || bytes.length > 30*1024*1024) return false;
  const head = new TextDecoder().decode(bytes.subarray(0,4096));
  if (format === 'wav') return bytes.length >=44 && head.startsWith('RIFF') && head.slice(8,12)==='WAVE';
  if (format === 'midi') return bytes.length>=14 && head.startsWith('MThd');
  if (format === 'png') return [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
  if (format === 'pdf') return head.startsWith('%PDF-');
  // External entities/DTDs are unnecessary for scores and must never reach XML parsers.
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return false;
  if (format === 'musicxml') return /<score-(partwise|timewise)(?:\s|>)/.test(text);
  return worker && /<svg(?:\s|>)/.test(text) && !/<script|<foreignObject|\bon\w+\s*=|(?:href|src)\s*=\s*["'](?:https?:|\/\/|data:)/i.test(text);
}
