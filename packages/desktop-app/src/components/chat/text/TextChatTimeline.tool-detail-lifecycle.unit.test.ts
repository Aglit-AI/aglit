import fs from 'node:fs';
import path from 'node:path';

const timelineSource = fs.readFileSync(path.resolve(__dirname, './TextChatTimeline.tsx'), 'utf8');

describe('tool detail payload lifecycle', () => {
  it('keeps hydrated full data in dialog state instead of the conversation cache', () => {
    expect(timelineSource).toContain('setSelectedTool(prev =>');
    expect(timelineSource).not.toContain(
      'nextToolExecutions[replaceIndex] = hydratedTool'
    );
    expect(timelineSource).toContain('onClose={() => {\n            setSelectedTool(null);');
  });
});
