import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

type MarkupBlock = {
  kind: 'mermaid' | 'math';
  value: string;
  line: number;
  displayMode: boolean;
};
type MarkdownNode = {
  type: string;
  lang?: string | null;
  value?: string;
  position?: { start: { line: number } };
  children?: MarkdownNode[];
};

export type ReplyMarkupError = { kind: MarkupBlock['kind']; line: number; message: string };

// Keep native ESM imports intact in the CommonJS desktop API build.
const nativeImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<any>;
const load = (name: string) => nativeImport(pathToFileURL(require.resolve(name)).href);

let markdownParser: Promise<{ parse: (message: string) => MarkdownNode }> | undefined;

function getMarkdownParser() {
  if (!markdownParser) {
    markdownParser = (async () => {
      // These ESM plugins share a module graph. Finish linking each import before
      // loading the next, and share startup across concurrent reply validations.
      const { unified } = await load('unified');
      const { default: remarkParse } = await load('remark-parse');
      const { default: remarkGfm } = await load('remark-gfm');
      return unified().use(remarkParse).use(remarkGfm);
    })().catch((error) => {
      markdownParser = undefined;
      throw error;
    });
  }
  return markdownParser;
}

async function extractBlocks(message: string): Promise<MarkupBlock[]> {
  const tree = (await getMarkdownParser()).parse(message);
  const blocks: MarkupBlock[] = [];
  const visit = (node: MarkdownNode) => {
    const line = node.position?.start.line ?? 1;
    if (node.type === 'code') {
      if (node.lang === 'mermaid' || node.lang === 'math') {
        blocks.push({ kind: node.lang, value: node.value ?? '', line, displayMode: true });
      }
      return; // Literal code examples must never be parsed as embedded markup.
    }
    if (node.type === 'inlineCode' && node.value?.startsWith('math:')) {
      blocks.push({ kind: 'math', value: node.value.slice(5), line, displayMode: false });
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  return blocks;
}

// Mermaid's parser sanitizes labels using browser DOM APIs. Give it an isolated,
// non-executing DOM instead of installing window/document on the desktop API global.
// No rendering, scripts, resource loading, or external navigation happens here.
const diagramWorkerSource = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const { JSDOM } = require(workerData.jsdomPath);
  const dom = new JSDOM('');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  try {
    const { default: mermaid } = await import(workerData.mermaidUrl);
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
    for (const block of workerData.blocks) {
      try {
        await mermaid.parse(block.value);
      } catch (error) {
        parentPort.postMessage({
          kind: block.kind, line: block.line,
          message: String(error?.message ?? error).slice(0, 2000),
        });
        return;
      }
    }
    parentPort.postMessage(null);
  } finally {
    dom.window.close();
  }
})().catch(error => parentPort.postMessage({
  kind: 'mermaid', line: workerData.blocks[0].line,
  message: 'Diagram validator failed: ' + String(error?.message ?? error).slice(0, 2000),
}));
`;

function validateDiagrams(blocks: MarkupBlock[]): Promise<ReplyMarkupError | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(diagramWorkerSource, {
      eval: true,
      workerData: {
        blocks,
        jsdomPath: require.resolve('jsdom'),
        mermaidUrl: pathToFileURL(require.resolve('mermaid')).href,
      },
    });
    let settled = false;
    const finish = (error: ReplyMarkupError | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Always release the owned worker before allowing reply processing to continue.
      worker.terminate().then(() => resolve(error), reject);
    };
    const timer = setTimeout(
      () =>
        finish({
          kind: 'mermaid',
          line: blocks[0].line,
          message: 'Diagram validation timed out. Simplify the diagram and retry.',
        }),
      10_000
    );
    worker.once('message', finish);
    worker.once('error', (error) =>
      finish({
        kind: 'mermaid',
        line: blocks[0].line,
        message: error.message,
      })
    );
    worker.once('exit', (code) => {
      if (!settled)
        finish({
          kind: 'mermaid',
          line: blocks[0].line,
          message: 'Diagram validator exited before returning a result (code ' + code + ').',
        });
    });
  });
}

/** Validate only formats the shared MarkdownRenderer renders, before reply side effects. */
export async function validateReplyMarkup(message: string): Promise<ReplyMarkupError | null> {
  // Ordinary replies do not pay the parser/module-loading cost.
  if (!message.includes('mermaid') && !message.includes('math')) return null;
  const blocks = await extractBlocks(message);
  const mathBlocks = blocks.filter((block) => block.kind === 'math');
  if (mathBlocks.length) {
    const { default: katex } = await load('katex');
    for (const block of mathBlocks) {
      try {
        katex.renderToString(block.value, {
          displayMode: block.displayMode,
          throwOnError: true,
          trust: false,
        });
      } catch (error) {
        return {
          kind: block.kind,
          line: block.line,
          message: String(error instanceof Error ? error.message : error).slice(0, 2000),
        };
      }
    }
  }
  const diagrams = blocks.filter((block) => block.kind === 'mermaid');
  return diagrams.length ? validateDiagrams(diagrams) : null;
}

export function formatReplyMarkupError(error: ReplyMarkupError): string {
  return (
    'Invalid ' +
    error.kind +
    ' markup in finalMessage at line ' +
    error.line +
    ': ' +
    error.message +
    '\nCorrect this block and retry respond_to_user. The reply has not been delivered.'
  );
}
