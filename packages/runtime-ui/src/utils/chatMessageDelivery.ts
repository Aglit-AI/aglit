/** Legacy controller rows cannot establish a reviewed reply without its durable marker. */
export const isProgressMessageMetadata = (metadata: unknown): boolean => {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const value = metadata as Record<string, unknown>;
  return (
    value.chatDelivery === 'progress' ||
    (value.source === 'aide-controller' && value.chatDelivery !== 'reply')
  );
};
