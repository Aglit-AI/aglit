"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readPipelineRetentionInputs = readPipelineRetentionInputs;
const KIND = 'aglit-pipeline-retention-inputs-v1';
const MAX_JOBS = 1024, MAX_REFERENCES = 4096;
const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, source = /^[a-f0-9]{40}$/;
const states = new Set(['queued', 'dispatching', 'running', 'uncertain', 'succeeded', 'failed', 'cancelled']);
const actions = new Set(['build', 'canary', 'promote', 'inventory', 'sanity', 'maintenance', 'permission-reset', 'rollback', 'resource-release', 'cancel', 'reconcile']);
const resources = new Set(['public-worker', 'testflight', 'google-play', 'website', 'web-app', 'model-proxy', 'customer-download-mac', 'customer-download-win']);
// Generated from the reviewed PipelineJob properties, plus its three internal
// persistence fields. New persisted fields require reviewing their input scope.
const originalJobKeys = new Set(["action", "actor", "automaticPublication", "automaticRollbackOf", "baselineBuildMode", "baselineReceiptDigest", "baselineReleaseId", "baselineSource", "blockingReason", "build", "buildMode", "channel", "command", "compileOnly", "createdAt", "customerDownloadProducer", "deploymentTarget", "desktopCdInstalledAt", "desktopCdRolloutId", "deviceId", "deviceIds", "error", "expectedActiveGenerationId", "expectedUpdatedAt", "featureAcceptance", "flowId", "force", "generationId", "hostAcceptance", "hostCdRolloutId", "hostControllerReceipts", "hostProducerAdmission", "hostProducerObservedAt", "hostProducerRecipeId", "id", "lease", "leaseExpiresAt", "listenerContinuation", "listenerContinuedBy", "listenerHandoffInspection", "listenerInspectionOnly", "listenerPlatform", "listenerUpdate", "listenerUpdateOnly", "maintenance", "maintenanceCapacity", "maintenanceCompletion", "pairedMobileRelease", "platform", "postDeployForJobId", "receiptDigest", "reconciledDeviceIds", "reconciliation", "reconciliationTargetAction", "reconciliationTargetCreatedAt", "releaseId", "requestId", "resetPermissions", "resourceId", "resourceReceipt", "resourceResume", "results", "resumeFromJobId", "runUrl", "sha", "sourceBranch", "state", "submitForReview", "targetJobId", "updatedAt", "verifyLegacyController", "workflowAttempt", "workflowBypasses", "workflowForDeploy", "workflowPolicyRevision", "workflowScope"]);
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function fail(reason) { throw Object.assign(Error('Pipeline input graph incomplete'), { inputReason: reason }); }
function original(bytes) {
    if (typeof bytes !== 'string' || bytes.length > 1024 * 1024)
        return fail('schema');
    const value = JSON.parse(bytes);
    if (!object(value) || Object.keys(value).some(key => !originalJobKeys.has(key)))
        return fail('schema');
    if (typeof value.id !== 'string' || !id.test(value.id) || !states.has(String(value.state)) ||
        !actions.has(String(value.action)) || !Number.isSafeInteger(value.updatedAt) || Number(value.updatedAt) < 0 ||
        value.sha !== undefined && (typeof value.sha !== 'string' || !source.test(value.sha)) ||
        value.resourceId !== undefined && !resources.has(String(value.resourceId)))
        return fail('schema');
    return value;
}
function project(value) {
    return { id: value.id, state: value.state, action: value.action,
        updatedAt: value.updatedAt, ...(value.sha === undefined ? {} : { sha: value.sha }),
        ...(value.resourceId === undefined ? {} : { resourceId: value.resourceId }) };
}
function semanticJob(job) {
    return { id: job.id, state: job.state, action: job.action,
        ...(job.sha === undefined ? {} : { sha: job.sha }), ...(job.resourceId === undefined ? {} : { resourceId: job.resourceId }) };
}
async function result(jobs, references, reason) {
    const complete = reason === undefined;
    if (!complete) {
        jobs = [];
        references = [];
    }
    jobs.sort((a, b) => compare(a.id, b.id));
    references.sort((a, b) => compare([a.jobId, a.referenceKind, a.referenceJobId].join('\0'), [b.jobId, b.referenceKind, b.referenceJobId].join('\0')));
    const semantic = { kind: KIND, version: 1, complete, jobs: jobs.map(semanticJob), references, ...(reason ? { reason } : {}) };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(semantic)));
    const namespaceRevision = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    return { kind: KIND, version: 1, complete, namespaceRevision, jobs, references, ...(reason ? { reason } : {}) };
}
/** Complete bounded input selection only. No expiry, scheduling or job mutation. */
async function readPipelineRetentionInputs(storage, configuredDeviceIds) {
    const originals = new Map(), references = new Map(), pending = [];
    let originalBytes = 0;
    try {
        const devices = [...new Set(configuredDeviceIds)].sort(compare);
        if (devices.length > 64 || devices.some(device => !/^[a-f0-9]{16}$/.test(device)))
            fail('schema');
        const remember = (value) => {
            const key = value.id, previous = originals.get(key);
            if (previous && JSON.stringify(previous) !== JSON.stringify(value))
                fail('schema');
            if (!previous) {
                originalBytes += new TextEncoder().encode(JSON.stringify(value)).byteLength;
                if (originals.size >= MAX_JOBS || originalBytes > 16 * 1024 * 1024)
                    fail('row-bound');
                originals.set(key, value);
                pending.push(key);
            }
            return key;
        };
        const reference = (jobId, referenceKind, referenceJobId) => {
            if (typeof referenceJobId !== 'string' || !id.test(referenceJobId))
                fail('schema');
            const row = { jobId, referenceKind, referenceJobId }, key = [jobId, referenceKind, referenceJobId].join('\0');
            if (!references.has(key) && references.size >= MAX_REFERENCES)
                fail('reference-bound');
            references.set(key, row);
        };
        const selected = (bytes, kind) => {
            const value = original(bytes), jobId = remember(value);
            reference(jobId, kind, jobId);
        };
        const selectedId = (value, kind) => {
            if (typeof value !== 'string' || !id.test(value))
                fail('schema');
            const row = storage.sql.exec('SELECT data FROM jobs WHERE id=?', value).toArray()[0];
            if (!row)
                fail('missing-reference');
            const parsed = original(row.data);
            if (parsed.id !== value)
                fail('schema');
            selected(row.data, kind);
        };
        // Unlike the UI's LIMIT100 page, 1025 is an overflow sentinel: truncation
        // returns complete:false and never authorizes absence.
        for (const row of storage.sql.exec("SELECT data FROM jobs WHERE state IN ('queued','dispatching','running','uncertain') ORDER BY created_at,id LIMIT 1025")) {
            const value = original(row.data);
            selected(row.data, value.state === 'queued' ? 'queued' : 'active');
        }
        // These two small tables contain the current platform rollout, not history.
        for (const table of ['desktop_cd_rollouts', 'host_cd_rollouts']) {
            const rows = storage.sql.exec('SELECT platform,data FROM ' + table + ' ORDER BY platform LIMIT 3').toArray();
            if (rows.length > 2)
                fail('schema');
            for (const row of rows) {
                const value = JSON.parse(row.data);
                if (!['mac', 'win'].includes(row.platform) || !object(value) || value.platform !== row.platform ||
                    typeof value.buildJobId !== 'string' || !Array.isArray(value.canaryJobIds) || !Array.isArray(value.productionJobIds) ||
                    value.canaryJobIds.length > 64 || value.productionJobIds.length > 64)
                    fail('schema');
                for (const jobId of [value.buildJobId, ...value.canaryJobIds, ...value.productionJobIds]) {
                    if (jobId !== '')
                        selectedId(jobId, 'current');
                }
            }
        }
        // Preserve the last successful original guest deployment even if a newer
        // failed attempt or an offline inventory hides it from a live UI snapshot.
        for (const device of devices) {
            const row = storage.sql.exec("SELECT jobs.data FROM desktop_cd_deployment_devices d JOIN jobs ON jobs.id=d.job_id WHERE d.device_id=? AND jobs.state='succeeded' ORDER BY d.created_at DESC,d.job_id DESC LIMIT 1", device).toArray()[0];
            if (row)
                selected(row.data, 'current');
        }
        if (devices.length) {
            const slots = devices.map(() => '?').join(',');
            // One indexed host-history pass for the configured fleet, instead of
            // rescanning all historical jobs separately for every device.
            for (const row of storage.sql.exec(`SELECT data FROM (
        SELECT jobs.data,ROW_NUMBER() OVER (PARTITION BY device.value ORDER BY jobs.created_at DESC,jobs.id DESC) AS position
        FROM jobs INDEXED BY jobs_host_action_created CROSS JOIN json_each(jobs.data,'$.deviceIds') AS device
        WHERE json_extract(jobs.data,'$.deploymentTarget')='host-controller'
          AND json_extract(jobs.data,'$.action') IN ('canary','promote') AND jobs.state='succeeded'
          AND device.value IN (${slots})) WHERE position=1`, ...devices))
                selected(row.data, 'current');
        }
        // Keep one complete usable build per native platform/product, separately
        // from queued/current references and the local original-manifest keeper.
        for (const platform of ['mac', 'win'])
            for (const target of ['guest-desktop', 'host-controller']) {
                const row = storage.sql.exec("SELECT data FROM jobs WHERE json_extract(data,'$.action')='build' AND state='succeeded' AND json_extract(data,'$.platform')=? AND COALESCE(json_extract(data,'$.deploymentTarget'),'guest-desktop')=? AND json_type(data,'$.build')='object' ORDER BY created_at DESC,id DESC LIMIT 1", platform, target).toArray()[0];
                if (row)
                    selected(row.data, 'latest');
            }
        // Current desired resource selection includes a blocked/terminal original;
        // the typed local inspector decides whether its output is still an input.
        const targets = storage.sql.exec('SELECT resource_id,desired_sha FROM cd_targets ORDER BY resource_id LIMIT 9').toArray();
        if (targets.length > 8)
            fail('schema');
        for (const target of targets) {
            if (!resources.has(target.resource_id) || !source.test(target.desired_sha))
                fail('schema');
            const request = 'cd-' + target.resource_id + '-' + target.desired_sha;
            const row = storage.sql.exec('SELECT data FROM jobs WHERE request_id=? OR (request_id>=? AND request_id<?) ORDER BY created_at DESC LIMIT 1', request, request + '-retry-', request + '-retry.').toArray()[0];
            if (row)
                selected(row.data, 'current');
        }
        while (pending.length) {
            const jobId = pending.shift(), value = originals.get(jobId);
            const edges = [
                ['release', value.releaseId], ['baseline', value.baselineReleaseId], ['resume', value.resumeFromJobId], ['reconciliation', value.targetJobId],
            ];
            if (value.resourceResume !== undefined) {
                if (!object(value.resourceResume) || Object.keys(value.resourceResume).some(key => !['targetJobId', 'source', 'archiveSha256', 'version', 'build', 'checkedAt', 'archiveOwnerJobId', 'cloudBuildId', 'compiler'].includes(key)) ||
                    typeof value.resourceResume.targetJobId !== 'string' || !id.test(value.resourceResume.targetJobId) ||
                    typeof value.resourceResume.source !== 'string' || !source.test(value.resourceResume.source) ||
                    typeof value.resourceResume.archiveSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.resourceResume.archiveSha256))
                    fail('schema');
                edges.push(['resume', value.resourceResume.targetJobId], ['archive-owner', value.resourceResume.archiveOwnerJobId]);
            }
            for (const [kind, target] of edges) {
                if (target === undefined)
                    continue;
                reference(jobId, kind, target);
                if (typeof target !== 'string')
                    fail('schema');
                if (!originals.has(target)) {
                    const row = storage.sql.exec('SELECT data FROM jobs WHERE id=?', target).toArray()[0];
                    if (!row)
                        fail('missing-reference');
                    const parsed = original(row.data);
                    if (parsed.id !== target)
                        fail('schema');
                    remember(parsed);
                }
            }
        }
        return result([...originals.values()].map(project), [...references.values()]);
    }
    catch (error) {
        const reason = error?.inputReason;
        return result([], [], reason ?? 'schema');
    }
}
