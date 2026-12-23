import type { DurableObjectState } from '@cloudflare/workers-types';

type Grant = {
  challenge: string;
  binding: string;
  session: string;
  userId: string;
  expires: number;
};
type Bucket = { minute: number; count: number };

// Called only by the private SitesState binding, in a dedicated game object.
// No Sites principal or Sites session is minted. Reads and deletes share a transaction.
export async function gameGrants(ctx: DurableObjectState, request: Request) {
  const input = await request.json() as {
    action: 'limit' | 'issue' | 'consume';
    hash: string;
    binding: string;
    challenge: string;
    session: string;
    userId: string;
  };
  if (!/^[a-f0-9]{64}$/.test(input.hash)) return new Response(null, { status: 400 });
  return ctx.storage.transaction(async tx => {
    const now = Date.now();
    if (input.action === 'limit') {
      const minute = Math.floor(now / 60000);
      // Bounded number of slots even under source address churn.
      const key = 'rate:' + input.hash.slice(0, 4);
      const prior = await tx.get<Bucket>(key);
      const count = prior?.minute === minute ? prior.count + 1 : 1;
      if (count > 120) return new Response(null, { status: 429 });
      await tx.put(key, { minute, count });
      return new Response(null, { status: 204 });
    }
    const key = 'game:' + input.hash;
    if (input.action === 'issue') {
      const grants = await tx.list<Grant>({ prefix: 'game:' });
      let live = 0;
      for (const [id, grant] of grants) {
        if (grant.expires <= now) await tx.delete(id);
        else live++;
      }
      if (live >= 128) return new Response(null, { status: 429 });
      if (grants.has(key)) return new Response(null, { status: 409 });
      const { challenge, binding, session, userId } = input;
      await tx.put(key, { challenge, binding, session, userId, expires: now + 60000 });
      return new Response(null, { status: 204 });
    }
    const grant = await tx.get<Grant>(key);
    const reject = (reason: string) => Response.json({ reason }, { status: 403 });
    if (input.action !== 'consume' || !grant) return reject('unknown_or_replayed');
    if (grant.expires <= now) {
      await tx.delete(key);
      return reject('expired');
    }
    if (grant.binding !== input.binding) return reject('binding');
    if (grant.challenge !== input.challenge) return reject('verifier');
    await tx.delete(key);
    return Response.json({ session: grant.session, userId: grant.userId });
  });
}
