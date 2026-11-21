type TodoEditPayload = {
  addedItems?: unknown;
  todoId?: unknown;
  content?: unknown;
  status?: unknown;
};

function isTodoItem(item: unknown): item is { id: string; content: string } {
  if (!item || typeof item !== 'object') return false;
  return 'id' in item && typeof item.id === 'string' &&
    'content' in item && typeof item.content === 'string';
}

export function readTodoEditFollowUp(action: unknown, result: unknown): {
  key: string;
  message: string;
} | null {
  if (!result || typeof result !== 'object') return null;
  const { addedItems, todoId, content, status } = result as TodoEditPayload;
  if (action === 'add' && Array.isArray(addedItems) && addedItems.length > 0 && addedItems.every(isTodoItem)) {
    return {
      key: `add:${addedItems.map(item => item.id).join(',')}`,
      message: `Hint: The user added ${addedItems.length === 1 ? 'this todo' : 'these todos'}:\n${addedItems.map(item => `- ${item.content}`).join('\n')}`,
    };
  }
  if (action === 'mark_done' && status === 'cancelled' && typeof todoId === 'string' && typeof content === 'string') {
    return {
      key: `cancel:${todoId}`,
      message: `Hint: The user canceled this todo. Do not redo or reopen it:\n${content}`,
    };
  }
  return null;
}
