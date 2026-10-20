import type { DurableObjectStorage } from '@cloudflare/workers-types';

/** Bound optional-reference and listener queries to relevant jobs. */
export function installPipelineJobIndexes(storage: Pick<DurableObjectStorage, 'sql' | 'transactionSync'>): void {
  storage.transactionSync(() => storage.sql.exec(`
    CREATE INDEX IF NOT EXISTS jobs_workflow_present ON jobs(json_extract(data, '$.workflowForDeploy'))
      WHERE json_extract(data, '$.workflowForDeploy') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS jobs_post_deploy_present ON jobs(json_extract(data, '$.postDeployForJobId'))
      WHERE json_extract(data, '$.postDeployForJobId') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS jobs_listener_pending ON jobs(state, created_at)
      WHERE json_extract(data, '$.listenerUpdateOnly')=1
        AND COALESCE(json_extract(data, '$.listenerUpdate.state'),'unknown')!='verified';
    CREATE INDEX IF NOT EXISTS jobs_host_action_created ON jobs(json_extract(data,'$.action'),created_at DESC)
      WHERE json_extract(data,'$.deploymentTarget')='host-controller';
    CREATE INDEX IF NOT EXISTS jobs_reconcile_target_created ON jobs(json_extract(data,'$.targetJobId'),created_at DESC)
      WHERE json_extract(data,'$.action')='reconcile';
    CREATE INDEX IF NOT EXISTS jobs_published_resource ON jobs(json_extract(data,'$.resourceId'),created_at DESC,id DESC)
      WHERE json_extract(data,'$.action')='resource-release' AND state='succeeded' AND json_extract(data,'$.resourceReceipt') IS NOT NULL;
    DROP INDEX IF EXISTS jobs_workflow;
    DROP INDEX IF EXISTS jobs_post_deploy;
  `));
}
