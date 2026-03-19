type RenderProjectActionArgs = {
  renderProject: () => Promise<{ rendered?: boolean; outputPath?: string; message?: string }>;
};

export const runRenderProjectAction = async ({
  renderProject,
}: RenderProjectActionArgs): Promise<Record<string, unknown>> => {
  const rendered = await renderProject();
  return {
    rendered: rendered.rendered,
    outputPath: rendered.outputPath,
    message: rendered.message,
  };
};
