export type MobileFrame = {
  success?: boolean; width?: number; height?: number; output?: string;
  image?: { type: 'image'; mimeType: 'image/png'; data: string };
};
export function createComputer(control: (input: Record<string, unknown>) => Promise<MobileFrame>):
  (args: Record<string, unknown>) => Promise<MobileFrame>;
