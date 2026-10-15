export type GeneratedActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type GeneratedActionResult = Record<string, unknown>;

export type GeneratedActionHandler = (
  context: GeneratedActionContext
) => Promise<GeneratedActionResult>;
