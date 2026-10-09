import assert from 'node:assert/strict';
import test from 'node:test';
import { formatReplyMarkupError, validateReplyMarkup } from './reply-markup-validation';

const fence = (language: string, value: string) => '~~~' + language + '\n' + value + '\n~~~';
const inline = (value: string) => String.fromCharCode(96) + value + String.fromCharCode(96);

test('concurrent first replies share parser startup and independent validation results', async () => {
  const [valid, invalid, ordinary] = await Promise.all([
    validateReplyMarkup(inline('math:x^2')),
    validateReplyMarkup(fence('math', '\\unknown')),
    validateReplyMarkup('A mermaid example will follow.'),
  ]);
  assert.equal(valid, null);
  assert.equal(invalid?.kind, 'math');
  assert.equal(ordinary, null);
});

test('ordinary prose, currency, code examples, and unmarked LaTeX are untouched', async () => {
  for (const message of [
    'The cost is $5.00. See sequenceDiagram and mathematics.',
    inline('mermaid: this is literal') + ' and ' + inline('latex: \\unknown'),
    fence('typescript', '// math: \\unknown\nconst diagram = "mermaid";'),
    fence('text', '    ~~~math\n    \\unknown\n    ~~~'),
    fence('latex', '\\unknown'),
    '    math: \\unknown',
  ])
    assert.equal(await validateReplyMarkup(message), null);
});

test('valid block and inline math compile with KaTeX', async () => {
  assert.equal(
    await validateReplyMarkup(
      fence('math', '\\frac{a}{b} = \\sqrt{x}') + '\n\nInline ' + inline('math:x^2')
    ),
    null
  );
});

test('invalid math reports the failing block line and parser error', async () => {
  const error = await validateReplyMarkup('Intro\n\n' + fence('math', '\\frac{a}'));
  assert.equal(error?.kind, 'math');
  assert.equal(error?.line, 3);
  assert.match(error!.message, /KaTeX parse error/);
  assert.match(formatReplyMarkupError(error!), /line 3.*KaTeX parse error/);
  assert.match(formatReplyMarkupError(error!), /retry respond_to_user/);
});

test('inline math is validated inside GFM tables and nested lists', async () => {
  const error = await validateReplyMarkup(
    '| Formula |\n| --- |\n| ' + inline('math:\\unknown') + ' |\n\n- ' + inline('math:x^2')
  );
  assert.equal(error?.kind, 'math');
  assert.equal(error?.line, 3);
  assert.match(error!.message, /Undefined control sequence/);
});

test('multiple blocks include a later invalid expression', async () => {
  const error = await validateReplyMarkup(
    fence('math', 'x^2') + '\n\nInline ' + inline('math:\\unknown')
  );
  assert.equal(error?.line, 5);
  assert.equal(error?.kind, 'math');
});

test('Mermaid sequence and labelled flowchart parse in an isolated DOM', async () => {
  assert.equal(
    await validateReplyMarkup(
      fence('mermaid', 'sequenceDiagram\nparticipant A as Alice\nA->>B: hello') +
        '\n\n' +
        fence('mermaid', 'flowchart TD\nA[Hello]-->B[World]')
    ),
    null
  );
  assert.equal((globalThis as any).window, undefined);
  assert.equal((globalThis as any).document, undefined);
});

test('invalid Mermaid reports location and a corrected retry succeeds', async () => {
  const error = await validateReplyMarkup(
    'Intro\n\n' + fence('mermaid', 'sequenceDiagram\nAlice broken')
  );
  assert.equal(error?.kind, 'mermaid');
  assert.equal(error?.line, 3);
  assert.match(error!.message, /Parse error/);
  assert.equal(
    await validateReplyMarkup(fence('mermaid', 'sequenceDiagram\nAlice->>Bob: hello')),
    null
  );
});

test('nested diagrams and code metadata use Markdown parsing', async () => {
  assert.equal(
    await validateReplyMarkup('> ~~~mermaid\n> sequenceDiagram\n> A->>B: Hello\n> ~~~'),
    null
  );
  const error = await validateReplyMarkup(fence('math title="example"', '\\unknown'));
  assert.equal(error?.kind, 'math');
});

test('unknown Mermaid diagram types are rejected', async () => {
  const error = await validateReplyMarkup(fence('mermaid', 'notADiagram\nA-->B'));
  assert.equal(error?.kind, 'mermaid');
  assert.match(error!.message, /diagram type|syntax/i);
});
