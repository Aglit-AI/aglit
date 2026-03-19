type OpenUiArgs = {
  uiUrl: string;
  port: number;
  openUrl: (url: string) => void;
};

export const runOpenUiAction = async ({ uiUrl, port, openUrl }: OpenUiArgs) => {
  openUrl(uiUrl);
  return {
    success: true,
    message: `Opened ComfyUI UI: ${uiUrl}`,
    result: { opened: true, url: uiUrl, port },
  };
};
