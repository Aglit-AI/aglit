export type PipelineEnv = {
  SCOPED_REMOTE_DEVICES?: import('@cloudflare/workers-types').KVNamespace;
  PIPELINE_DEVICE_SERVICE_READY?: string;
  PIPELINE_STATE?: import('@cloudflare/workers-types').DurableObjectNamespace;
  PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN?: string;
  PIPELINE_INGRESS_TOKEN?: string; PIPELINE_GITHUB_TOKEN?: string; PIPELINE_RUNNER_TOKEN?: string; PIPELINE_BUILD_TOKEN?: string;
};
