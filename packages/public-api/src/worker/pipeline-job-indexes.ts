import type { DurableObjectStorage } from '@cloudflare/workers-types';

/** Keep absent optional references out of indexes maintained by every heartbeat. */
export function installPipelineJobIndexes(storage: Pick<DurableObjectStorage, 'sql' | 'transactionSync'>): void {
  storage.transactionSync(() => storage.sql.exec(`
    CREATE INDEX IF NOT EXISTS jobs_workflow_present ON jobs(json_extract(data, '$.workflowForDeploy'))
      WHERE json_extract(data, '$.workflowForDeploy') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS jobs_post_deploy_present ON jobs(json_extract(data, '$.postDeployForJobId'))
      WHERE json_extract(data, '$.postDeployForJobId') IS NOT NULL;
    DROP INDEX IF EXISTS jobs_workflow;
    DROP INDEX IF EXISTS jobs_post_deploy;
  `));
}
