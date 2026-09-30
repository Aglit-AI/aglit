export interface PreviewField {
  name: string;
  label: string;
  type: string;
  value: unknown;
  assetKind?: string;
}

export declare function getPreviewPresentation(input: Record<string, unknown>): PreviewField[];
