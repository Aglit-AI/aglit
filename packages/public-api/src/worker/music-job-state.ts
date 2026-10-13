import { MUSIC_FORMATS, validMusicAsset } from './music-asset';
import { musicDeviceAsset, type MusicAssetEnv } from './music-device-assets';
import type { DurableObjectState } from '@cloudflare/workers-types';

type Job = { job_id: string; status: string; request: Record<string, any>; created_at: string; result?: unknown; error?: string };
const LEASE_MS = 90_000;
const RETENTION_MS = 7 * 86400_000;
const ASSET_CACHE_BYTES = 32 * 1024 * 1024;
const canonical = (v: Record<string, any>) => JSON.stringify(Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])));
const bad = (error: string, status = 409) => Response.json({ error }, { status });
/** Private per-owner SQL coordinator. No caller-supplied owner ever reaches this binding. */
export class MusicJobState {
  private readonly assetCache = new Map<string, { body: string; expires: number }>();
  private assetCacheBytes = 0;
  private forgetAsset(id: string): void {
    const entry = this.assetCache.get(id);
    if (entry) this.assetCacheBytes -= entry.body.length * 2;
    this.assetCache.delete(id);
  }
  private cacheAsset(id: string, body: string, expires: number): void {
    this.forgetAsset(id);
    const size = body.length * 2;
    if (size > ASSET_CACHE_BYTES) return;
    for (const [key, entry] of this.assetCache) {
      if (entry.expires <= Date.now()) this.forgetAsset(key);
    }
    while (this.assetCacheBytes + size > ASSET_CACHE_BYTES) {
      this.forgetAsset(this.assetCache.keys().next().value!);
    }
    this.assetCache.set(id, { body, expires });
    this.assetCacheBytes += size;
  }
  constructor(private readonly ctx: DurableObjectState, private readonly env: MusicAssetEnv) {
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, idem TEXT UNIQUE NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, lease TEXT, lease_until INTEGER, data TEXT NOT NULL)`);
    ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS music_queue ON jobs(status,created)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, job TEXT, created INTEGER NOT NULL)`);
    if (!ctx.storage.sql.exec('PRAGMA table_info(assets)').toArray().some(r=>r.name==='format')) ctx.storage.sql.exec("ALTER TABLE assets ADD COLUMN format TEXT NOT NULL DEFAULT 'wav'");
    ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS music_asset_age ON assets(created)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS nonces (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)`);
  }
  async fetch(request: Request): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const { input: v, worker, nonce } = await request.json() as { input: Record<string, any>; worker: boolean; nonce?: string };
      const sql = this.ctx.storage.sql;
      const now = Date.now();
      sql.exec('DELETE FROM nonces WHERE expires < ?', now);
      if (nonce) {
        if (sql.exec('SELECT id FROM nonces WHERE id=?', nonce).toArray().length) return bad('Signature replayed');
        sql.exec('INSERT INTO nonces VALUES (?,?)', nonce, now + 600_000);
      }
      if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(now + 86400_000);
      const rows = (query: string, ...args: any[]) => sql.exec(query, ...args).toArray() as any[];
      // Expired leases fail explicitly. GPU edits and provider submissions are never
      // silently duplicated when a worker disappears mid-attempt.
      for (const row of rows('SELECT id,data FROM jobs WHERE status=? AND lease_until < ? LIMIT 20', 'running', now)) {
        const job: Job = JSON.parse(row.data); job.status = 'failed'; job.error = 'Compute lease expired; inspect before resubmitting with a new key.';
        sql.exec('UPDATE jobs SET status=?,data=? WHERE id=?', job.status, JSON.stringify(job), row.id);
      }
      if (v.action === 'claim' && worker) await this.ctx.storage.put('worker_last_seen',now);
      if (v.action === 'capabilities') return Response.json({worker_last_seen:await this.ctx.storage.get('worker_last_seen')??null, actions:['import_audio','import_score','separate','transcribe_lyrics','replace_lyrics','transcribe_notes','transcribe_score','render_score','generate_song','get_job','cancel_job','get_asset'],models:{separate:'htdemucs',transcribe_lyrics:'faster-whisper-small.en',replace_lyrics:'AuK',transcribe_notes:'Basic Pitch',transcribe_score:'Audiveris',render_score:'Verovio',generate_song:'YuE2'},max_edit_seconds:12,score:{available:true,requires_review:true},generation:{available:true,provider:'YuE2',cancellation:'Fences the lease and stops the owned GPU process at its next heartbeat.',requires_listening_review:true}});
      if (v.action === 'claim' && worker) {
        if (rows('SELECT id FROM jobs WHERE status=? LIMIT 1', 'running').length) return Response.json({ job: null });
        const row = rows('SELECT * FROM jobs WHERE status=? ORDER BY created LIMIT 1', 'queued')[0];
        if (!row) return Response.json({ job: null });
        const job: Job = JSON.parse(row.data); job.status = 'running'; const token = crypto.randomUUID();
        sql.exec('UPDATE jobs SET status=?,lease=?,lease_until=?,data=? WHERE id=?', job.status, token, now + LEASE_MS, JSON.stringify(job), row.id);
        return Response.json({ job, lease_token: token });
      }
      const row = v.job_id ? rows('SELECT * FROM jobs WHERE id=?', v.job_id)[0] : null;
      if (v.job_id && !row) return bad('Job not found', 404);
      const job: Job | null = row ? JSON.parse(row.data) : null;
      if (worker && v.action !== 'claim' && (!row || row.status !== 'running' || row.lease !== v.lease_token || row.lease_until < now)) return bad('Lease is stale or job cancelled');
      if (v.action === 'heartbeat' && worker) {
        sql.exec('UPDATE jobs SET lease_until=? WHERE id=?', now + LEASE_MS, v.job_id);
        return Response.json({ ok: true });
      }
      if ((v.action === 'complete' || v.action === 'fail') && worker && job) {
        // Outputs must have been uploaded by this leased job.
        const refs = v.result?.asset_ids;
        if (v.action === 'complete' && (!Array.isArray(refs) || refs.some((id: unknown) => typeof id !== 'string' || !rows('SELECT id FROM assets WHERE id=? AND job=?', id, v.job_id).length))) return bad('Invalid output assets', 400);
        job.status = v.action === 'complete' ? 'completed' : 'failed';
        if (job.status === 'completed') job.result = v.result; else job.error = v.error;
        sql.exec('UPDATE jobs SET status=?,data=? WHERE id=?', job.status, JSON.stringify(job), v.job_id);
        return Response.json(job);
      }
      if (v.action === 'get_job' && job) return Response.json(job);
      if (v.action === 'cancel_job' && job) {
        if (job.status === 'queued' || job.status === 'running') {
          job.status = 'cancelled'; sql.exec('UPDATE jobs SET status=?,data=? WHERE id=?', job.status, JSON.stringify(job), v.job_id);
        }
        return Response.json(job);
      }
      if (v.action === 'get_asset') {
        const asset = rows('SELECT id,format,created FROM assets WHERE id=?', v.asset_id)[0];
        if (!asset || Number(asset.created) + RETENTION_MS <= now) {
          this.forgetAsset(v.asset_id);
          return bad('Asset unavailable or expired', 404);
        }
        if (worker && v.asset_id !== job?.request.asset_id) return bad('Asset outside leased input', 403);
        const cached = this.assetCache.get(v.asset_id);
        if (cached && cached.expires > now) {
          this.assetCache.delete(v.asset_id);
          this.assetCache.set(v.asset_id, cached);
          return new Response(cached.body, { headers: { 'Content-Type': 'application/json' } });
        }
        this.forgetAsset(v.asset_id);
        const format=asset.format;
        const object = await musicDeviceAsset(this.env, 'GET', this.ctx.id.toString(), v.asset_id);
        if (object.status === 404) return bad('Asset unavailable or expired', 404);
        if (!object.ok) return bad('Music device asset storage unavailable', 503);
        const bytes = new Uint8Array(await object.arrayBuffer());
        if (!validMusicAsset(bytes, format, true)) return bad('Invalid stored music asset', 502);
        let binary = ''; for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
        const body = JSON.stringify({asset_id:v.asset_id,format,...MUSIC_FORMATS[format],...(format==='wav'?{audio_base64:btoa(binary)}:{data_base64:btoa(binary)})});
        this.cacheAsset(v.asset_id, body, Number(asset.created) + RETENTION_MS);
        return new Response(body, { headers: { 'Content-Type': 'application/json' } });
      }
      if (v.action === 'import_audio' || v.action === 'import_score' || (v.action === 'put_asset' && worker)) {
        if (!this.env.MUSIC_ASSET_STORE_ORIGIN || !this.env.MUSIC_ASSET_STORE_SECRET) return bad('Music device asset storage unavailable', 503);
        const encoded=v.audio_base64??v.data_base64; const format=v.format??'wav';
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4) return bad('Invalid base64', 400);
        const binary = atob(encoded); const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
        try {if (!validMusicAsset(bytes,format,worker)) return bad('Invalid asset format or size',400);} catch {return bad('Invalid asset encoding',400);}
        const id = crypto.randomUUID();
        const stored = await musicDeviceAsset(this.env, 'PUT', this.ctx.id.toString(), id, bytes);
        if (!stored.ok) return bad('Music device asset storage unavailable', 503);
        sql.exec('INSERT INTO assets (id,job,created,format) VALUES (?,?,?,?)', id, worker ? v.job_id : null, now,format);
        this.cacheAsset(id, JSON.stringify({asset_id:id,format,...MUSIC_FORMATS[format],...(format==='wav'?{audio_base64:encoded}:{data_base64:encoded})}), now + RETENTION_MS);
        return Response.json({asset_id:id,format,...MUSIC_FORMATS[format]});
      }
      if (['separate','transcribe_lyrics','replace_lyrics','transcribe_notes','transcribe_score','render_score','generate_song'].includes(v.action) && !worker) {
        const prior = rows('SELECT data FROM jobs WHERE idem=?', v.idempotency_key)[0];
        if (prior) { const saved: Job = JSON.parse(prior.data); return canonical(saved.request) === canonical(v) ? Response.json(saved) : bad('Idempotency key already used for another request'); }
        if (v.action !== 'generate_song' && !rows('SELECT id FROM assets WHERE id=?', v.asset_id).length) return bad('Asset not found', 404);
        if (rows('SELECT COUNT(*) AS n FROM jobs WHERE status IN (?,?)', 'queued','running')[0].n >= 20) return bad('Queue limit reached', 429);
        const next: Job = { job_id: crypto.randomUUID(), status: 'queued', request: v, created_at: new Date(now).toISOString() };
        sql.exec('INSERT INTO jobs (id,idem,status,created,data) VALUES (?,?,?,?,?)', next.job_id,v.idempotency_key,next.status,now,JSON.stringify(next));
        return Response.json(next);
      }
      return bad('Unsupported action', 400);
    });
  }
  async alarm(): Promise<void> {
    const cutoff = Date.now() - RETENTION_MS;
    const assets = this.ctx.storage.sql.exec('SELECT id FROM assets WHERE created < ? LIMIT 50', cutoff).toArray();
    for (const {id} of assets) {
      this.forgetAsset(String(id));
      const deleted = await musicDeviceAsset(this.env, 'DELETE', this.ctx.id.toString(), String(id));
      if (!deleted.ok) throw new Error('Music device asset cleanup unavailable');
      this.ctx.storage.sql.exec('DELETE FROM assets WHERE id=?', id);
    }
    this.ctx.storage.sql.exec('DELETE FROM jobs WHERE created < ? AND status NOT IN (?,?)',cutoff,'queued','running');
    await this.ctx.storage.setAlarm(Date.now() + (assets.length === 50 ? 60_000 : 86400_000));
  }
}
