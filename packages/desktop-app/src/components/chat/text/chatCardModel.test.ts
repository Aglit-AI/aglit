import { getChatCardKind, groupChatCards } from './chatCardModel';
import type { TextChatTimelineItem } from './TextChatTimeline';

const item = (
  id: string,
  source = '',
  role = 'assistant',
  author?: string
): TextChatTimelineItem => ({
  type: 'message',
  timestamp: new Date(1000),
  data: {
    id,
    role,
    content: id,
    timestamp: new Date(1000),
    messageType: source === 'thought' ? 'thought' : 'message',
    metadata: {
      source,
      ...(author ? { author: { kind: 'agent', id: author, displayName: author } } : {}),
    },
  },
});

describe('chat card semantics and interruption groups', () => {
  it('starts a new reasoning card below a spoken output', () => {
    const input = [
      item('t1', 'thought'),
      item('spoken', 'speak'),
      item('t2', 'thought'),
      item('done', 'todo_completed'),
      item('question', 'request_clarification'),
      item('reply', 'respond_to_user'),
    ];
    const cards = groupChatCards(input);
    expect(cards.map(card => getChatCardKind(card.data))).toEqual([
      'thought',
      'speech',
      'thought',
      'todo-completion',
      'clarification',
      'reply',
    ]);
    expect(cards[0].data.content).toBe('t1');
    expect(cards[2].data.content).toBe('t2');
    expect(cards[0].data.__assistantChain.map((message: { id: string }) => message.id)).toEqual(
      ['t1', 'spoken']
    );
  });

  it('starts fresh reasoning groups after user input, other-agent input, and speaker changes', () => {
    const cards = groupChatCards([
      item('t1', 'thought', 'assistant', 'a'),
      item('user', '', 'user'),
      item('t2', 'thought', 'assistant', 'a'),
      item('interrupt', '', 'user', 'b'),
      item('t3', 'thought', 'assistant', 'a'),
      item('other-agent', 'thought', 'assistant', 'b'),
      item('t4', 'thought', 'assistant', 'a'),
    ]);
    expect(
      cards.filter(card => getChatCardKind(card.data) === 'thought').map(card => card.data.content)
    ).toEqual(['t1', 't2', 't3', 'other-agent', 't4']);
    expect(cards.filter(card => getChatCardKind(card.data) === 'agent-input')).toHaveLength(1);
  });

  it('does not invent an empty thought above speech-only output', () => {
    const cards = groupChatCards([item('spoken', 'speak'), item('done', 'todo_completed')]);
    expect(cards.map(card => getChatCardKind(card.data))).toEqual([
      'speech',
      'todo-completion',
    ]);
  });

  it('uses audited message markers rather than attached completion tools to classify thoughts', () => {
    const thought = item('t', 'thought');
    thought.data.tools = [{ toolId: 'p1_system', arguments: { action: 'respond_to_user' } }];
    expect(getChatCardKind(thought.data)).toBe('thought');
  });
});

it('uses the explicit session author for messages without author metadata', () => {
  const cards = groupChatCards(
    [
      item('first', 'thought'),
      item('second', 'thought', 'assistant', 'main'),
      item('reply', 'respond_to_user'),
    ],
    'main'
  );
  expect(cards.map(card => getChatCardKind(card.data))).toEqual(['thought', 'reply']);
  expect(cards[0].data.__assistantChain).toHaveLength(3);
});
