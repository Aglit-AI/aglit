import { mountPipelineRemote } from '../../runtime-ui/src/management/pipelines/remote-browser.mts';
mountPipelineRemote();
(window as unknown as { aglitPipelineBrowserStart?: () => void }).aglitPipelineBrowserStart?.();
