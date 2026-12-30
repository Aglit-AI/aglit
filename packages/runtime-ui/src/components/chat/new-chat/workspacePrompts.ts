// Only these fixed messages can be sent from Add a view. Keep workspace data out of them.
export const workspacePrompts = Object.freeze({
  computer: 'Help me connect a computer to Aglit. Ask me which computer before starting setup.',
  device: 'Help me connect a device to Aglit. Ask me which device before starting setup.',
  project: 'Add a project view in Aglit. Ask me which project and page to show before making changes.',
});

export type WorkspacePromptKey = keyof typeof workspacePrompts;
