import * as fs from 'fs';
import * as path from 'path';
import { PathManager } from '../../../../utils/path-manager';
import { getCodexNativeIoService } from '../../../provider/codex-native-io-service';

export interface NativeTextPage {
  lines: string[];
  observedLine: number;
  hasMore: boolean;
  returnedBytes: number;
  bytesRead: number;
  /** Internal only. The bounded native read includes the original line endings and trailing newline. */
  originalBytes?: Buffer;
}

// A fixed, argument-only reader runs inside native Codex's read-only sandbox.
// fs/readFile has no range API; this preserves bounded pages for very large files
// without returning or allocating the entire file in the Aglit runtime.
const PAGE_READER = String.raw`
const fs = require('fs');
const [file, first, count, cap] = process.argv.slice(1);
const start = Number(first), end = start + Number(count) - 1, limit = Number(cap);
(async () => {
  const input = fs.createReadStream(file, {encoding:'utf8'});
  const lines=[]; let observedLine=0, hasMore=false, parts=[], lineBytes=0, lineHasData=false, returnedBytes=0;
  const append = segment => {
    const bytes=Buffer.byteLength(segment,'utf8'), separator=lines.length ? 1 : 0;
    if (returnedBytes+separator+lineBytes+bytes>limit) throw new Error('Requested page exceeds the text view byte limit; use a smaller line range.');
    parts.push(segment);lineBytes+=bytes;
  };
  const finish = () => {
    let line=parts.join('');if(line.endsWith('\r')){line=line.slice(0,-1);lineBytes--;}
    if(lines.length)returnedBytes++;returnedBytes+=lineBytes;lines.push(line);parts=[];lineBytes=0;
  };
  try {
    outer: for await(const chunk of input) {
      let cursor=0;
      while(cursor<chunk.length) {
        const newline=chunk.indexOf('\n',cursor), stop=newline<0?chunk.length:newline;
        const segment=chunk.slice(cursor,stop), current=observedLine+1;
        if(current>end&&(segment.length||newline>=0)){hasMore=true;break outer;}
        if(segment.length)lineHasData=true;
        if(current>=start&&current<=end)append(segment);
        if(newline<0)break;
        if(current>=start&&current<=end)finish();
        observedLine++;lineHasData=false;cursor=newline+1;
      }
    }
    if(lineHasData&&!hasMore){const current=observedLine+1;if(current>=start&&current<=end)finish();observedLine++;}
    process.stdout.write(JSON.stringify({lines,observedLine,hasMore,returnedBytes,bytesRead:input.bytesRead}));
  } finally {input.destroy();}
})().catch(error=>{process.stderr.write(error.message);process.exitCode=1;});
`;

/** Callers must resolve current agent/chat ownership and authorize the path first. */
export async function readNativeTextPage(filePath: string, startLine: number, maxLines: number, maxBytes: number): Promise<NativeTextPage> {
  if (!path.isAbsolute(filePath) || !Number.isSafeInteger(startLine) || startLine < 1 ||
      !Number.isSafeInteger(maxLines) || maxLines < 1 || maxLines > 2_000 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2 * 1024 * 1024) {
    throw new Error('Native text page requires an absolute path and bounded integer range.');
  }
  // Small files use Codex's direct filesystem RPC; the native process reader is
  // reserved for files that cannot safely fit within one bounded page.
  if ((await fs.promises.stat(filePath)).size <= maxBytes) {
    const buffer = await getCodexNativeIoService().readFile(filePath);
    if (buffer.length > maxBytes) throw new Error('File grew beyond the bounded read limit.');
    const text = buffer.toString('utf8');
    const allLines = text.length ? text.split('\n') : [];
    if (text.endsWith('\n')) allLines.pop();
    const lines = allLines.slice(startLine - 1, startLine - 1 + maxLines).map(line => line.endsWith('\r') ? line.slice(0, -1) : line);
    const hasMore = allLines.length > startLine - 1 + maxLines;
    return { lines, hasMore, observedLine: hasMore ? startLine - 1 + maxLines : allLines.length,
      returnedBytes: Buffer.byteLength(lines.join('\n'), 'utf8'), bytesRead: buffer.length, originalBytes: buffer };
  }
  const result = await getCodexNativeIoService().exec([
    PathManager.getNodeExecutablePath(), '-e', PAGE_READER,
    filePath, String(startLine), String(maxLines), String(maxBytes),
  ], { cwd: path.dirname(filePath), timeoutMs: 30_000, outputBytesCap: maxBytes * 6 + 65_536 });
  if (result.exitCode !== 0 || (result as {outputTruncated?: boolean}).outputTruncated) {
    throw new Error(result.stderr || 'Native text page did not complete within its output limit.');
  }
  const page = JSON.parse(result.stdout) as NativeTextPage;
  if (!Array.isArray(page.lines) || page.lines.some(line => typeof line !== 'string') ||
      typeof page.hasMore !== 'boolean' || !Number.isSafeInteger(page.observedLine) ||
      !Number.isSafeInteger(page.bytesRead) || !Number.isSafeInteger(page.returnedBytes) ||
      page.lines.length > maxLines || page.returnedBytes > maxBytes) {
    throw new Error('Native text page returned an invalid receipt.');
  }
  return page;
}
