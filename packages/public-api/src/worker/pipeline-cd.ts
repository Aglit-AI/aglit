import type {PipelineJob} from './pipeline-contract';
/**
 * Package ownership for the existing release adapters. An unmapped package
 * blocks the Full CD claim instead of silently disappearing from delivery.
 */
export const cdResourceIds = ['public-worker', 'testflight', 'google-play', 'website', 'web-app', 'model-proxy','customer-download-mac','customer-download-win'] as const;
export type CdResourceId = typeof cdResourceIds[number];

const packageResources: Record<string, readonly CdResourceId[]> = {
  // Host delivery has its own native recipe and acceptance state machine.
  'host-app': ['customer-download-mac','customer-download-win'],
  'host-setup-shared': ['customer-download-mac','customer-download-win'],
  'model-proxy-service': ['model-proxy'],
  'public-api': ['public-worker'],
  // Pipeline's hosted app shares the public Worker and its verified publication.
  'pipeline': ['public-worker'],
  'pipeline-app': ['public-worker'],
  'team-app': ['public-worker'],
  'public-api-client': ['public-worker', 'testflight', 'google-play', 'website', 'web-app'],
  'mobile-app': ['testflight', 'google-play'],
  'web-app': ['website', 'web-app'],
  'shared-ui': ['public-worker', 'testflight', 'google-play', 'website', 'web-app'],
  'types': cdResourceIds,
  'crypto': cdResourceIds,
};

/** Documentation cannot change a shipped input. Keep executable/configuration files conservative. */
export function isReleaseDocumentation(path:string):boolean {
  return /^(?:docs|skills|\.agents)\//.test(path)||/^(?:AGENTS\.md|(?:packages\/[^/]+\/)?(?:README|CHANGELOG|CONTRIBUTING)(?:\.(?:md|mdx|rst))?|(?:packages\/[^/]+\/)?(?:LICENSE|NOTICE)(?:\.[^/]*)?)$/i.test(path);
}

export function changedCdResources(paths: readonly string[], previousUnsupported: readonly string[] = []): { resources: CdResourceId[]; unsupportedPackages: string[] } {
  const resources = new Set<CdResourceId>();
  const unsupportedPackages = new Set<string>();
  const includePackage = (name: string) => {
    const owned = Object.hasOwn(packageResources, name) ? packageResources[name] : undefined;
    if (owned) for (const resource of owned) resources.add(resource);
    else unsupportedPackages.add(name);
  };
  // Reclassify historical gaps when an adapter is added. Its resources still
  // need delivery at the observed source; mapping alone is not release proof.
  for (const name of previousUnsupported) includePackage(name);
  for (const path of paths) {
    if(isReleaseDocumentation(path))continue;
    // The native host loads this existing shared UI from the public Worker.
    // Publishing renderer changes does not qualify a native app or guest rollout.
    if (/^packages\/(?:desktop-app\/(?:src|shared)\/|host-setup-shared\/src\/ui\/)/.test(path)) {
      resources.add('public-worker');
      continue;
    }
    // Upload tooling and erased public API interfaces do not change installed apps.
    if(/^packages\/mobile-app\/scripts\/(?:deploy-ios\.js|asc-status\.js)$/.test(path)){resources.add('public-worker');continue;}
    if(/^packages\/types\/(?:schema\/public-api\.openapi\.yaml|src\/generated\/public-api-types\.ts)$/.test(path)){resources.add('public-worker');continue;}
    const packageName = /^packages\/([a-z][a-z0-9-]*)\//.exec(path)?.[1];
    if (packageName) {
      includePackage(packageName);
      continue;
    }
    if (/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|nx\.json)$/.test(path)) {
      for (const resource of cdResourceIds) resources.add(resource);
    } else if (/^scripts\/deploy\/(?:pipeline-|install-pipeline-|with-heavy-deploy-lease\.)/.test(path)) {
      resources.add('public-worker');
    } else if (/^(scripts\/|apps\/|infra\/)/.test(path)) {
      unsupportedPackages.add(path.split('/')[0]);
    }
  }
  return { resources: [...resources], unsupportedPackages: [...unsupportedPackages].sort() };
}

export function isMobileCdResource(resourceId: string): boolean {
  return resourceId === 'testflight' || resourceId === 'google-play';
}

/** A superseded queue row never acquired a process or publication owner. */
export function queuedCdSupersessionRetryAllowed(job:PipelineJob):boolean {
  return job.action==='resource-release'&&job.actor==='pipeline-cd'&&job.state==='cancelled'&&
    job.error==='A newer relevant resource source superseded this attempt'&&job.lease===undefined&&
    job.leaseExpiresAt===undefined&&!job.resourceReceipt&&!job.build&&!job.reconciliation;
}

/** Retain bounded per-delivery source pins across witnessed forward master history. */
export function retainPinnedMobileSources<T extends {sha:string}>(commits:T[],prior:readonly T[],pins:readonly string[],priorHead?:string):T[]{
  if(!priorHead||!commits.some(c=>c.sha===priorHead))return commits;
  const missing=[...new Set(pins)].filter(sha=>!commits.some(c=>c.sha===sha)).map(sha=>prior.find(c=>c.sha===sha)).filter((c):c is T=>Boolean(c));
  if(missing.length>14)throw Error('Versioned release source pin bound exceeded');
  return [...commits.slice(0,20-missing.length),...missing];
}

type MobileCapability = {sha:string;pairedMobileRelease?:boolean;iosReviewSubmission?:boolean;iosAutomaticPublication?:boolean;iosCompileOnly?:boolean};
export function retainMobileCapabilities<T extends MobileCapability>(commits:T[], prior:readonly MobileCapability[]):T[] {
  return commits.map(commit => {
    const previous=prior.find(value=>value.sha===commit.sha),next={...commit};
    // An omitted optional field is no new observation. Explicit false revokes it.
    for(const key of ['pairedMobileRelease','iosReviewSubmission','iosAutomaticPublication','iosCompileOnly'] as const)
      if(next[key]===undefined && previous?.[key]!==undefined)next[key]=previous[key];
    return next;
  });
}

/** A new attempt never changes the original outcome or resumes retained artifacts. */
export function mobileCdRetryAllowed(job:PipelineJob):boolean {
  const proof=job.reconciliation,resource=proof?.resource;
  return job.action==='resource-release' && isMobileCdResource(job.resourceId??'') &&
    job.actor==='pipeline-cd' && job.state==='failed' && !job.resourceReceipt &&
    proof?.targetJobId===job.id && proof.outcome==='failed' && proof.runnerState==='idle' &&
    resource!==undefined && resource.resourceId===job.resourceId && resource.sha===job.sha &&
    ['absent','source-only'].includes(resource.preparationState) &&
    (job.resourceId==='testflight'?resource.storeState==='absent'&&!resource.externalCompletion:resource.publicationState==='unknown');
}
