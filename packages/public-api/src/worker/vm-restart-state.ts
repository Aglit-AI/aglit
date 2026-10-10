import type { DurableObjectState } from "@cloudflare/workers-types";
import type { components } from "@aglit-ai/types/generated/public-api-types";

export type VmRestart = components["schemas"]["PublicApiVmRestart"];
const REQUEST_TTL = 5 * 60_000;
const RETENTION = 24 * 60 * 60_000;
const COOLDOWN = 5 * 60_000;
type State = { record: VmRestart; createdAt: number; sourceDeviceId: string };

/** One bounded record per target device. Only the authenticated worker can reach this binding. */
export class VmRestartState {
  constructor(private readonly ctx: DurableObjectState) {}
  async fetch(request: Request): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const body = (await request.json()) as {
        request_id: string;
        device_id: string;
        source_device_id: string;
        status: string;
        nonce: string;
        nonceExpiresAt: number;
      };
      const now = Date.now();
      // Strongly consistent, bounded replay protection; minute polling never
      // creates a permanent object for every request.
      const nonces =
        (await this.ctx.storage.get<Record<string, number>>("nonces")) ?? {};
      for (const [nonce, expiry] of Object.entries(nonces))
        if (expiry < now) delete nonces[nonce];
      if (
        !/^[a-f0-9]{64}$/.test(body.nonce) ||
        !Number.isFinite(body.nonceExpiresAt) ||
        body.nonceExpiresAt < now ||
        body.nonceExpiresAt > now + 10 * 60_000
      ) {
        return Response.json(
          { error: "Invalid recovery nonce" },
          { status: 400 },
        );
      }
      if (nonces[body.nonce] || Object.keys(nonces).length >= 512) {
        return Response.json(
          { error: "Recovery request replayed or rate limited" },
          { status: 409 },
        );
      }
      nonces[body.nonce] = body.nonceExpiresAt;
      await this.ctx.storage.put("nonces", nonces);
      const previous = await this.ctx.storage.get<State>("restart");
      const history: Record<string, State> = Object.assign(
        Object.create(null),
        (await this.ctx.storage.get<Record<string, State>>("history")) ?? {},
      );
      for (const [id, state] of Object.entries(history))
        if (state.createdAt + RETENTION <= now) delete history[id];
      await this.ctx.storage.setAlarm(
        Math.max(now + 11 * 60_000, (previous?.createdAt ?? 0) + RETENTION),
      );
      if (
        previous?.record.status === "queued" &&
        Date.parse(previous.record.expires_at) <= now
      ) {
        previous.record.status = "expired";
        await this.ctx.storage.put("restart", previous);
        history[previous.record.request_id] = previous;
        await this.ctx.storage.put("history", history);
      }
      const operation = new URL(request.url).pathname;
      if (operation === "/enqueue") {
        const existing = history[body.request_id];
        if (existing) {
          if (existing.sourceDeviceId !== body.source_device_id)
            return Response.json(
              { error: "Request conflict" },
              { status: 409 },
            );
          return Response.json(existing.record);
        }
        if (
          previous &&
          (previous.record.status === "queued" ||
            now - previous.createdAt < COOLDOWN)
        ) {
          return Response.json(
            { error: "VM recovery is pending or cooling down" },
            { status: 409 },
          );
        }
        if (Object.keys(history).length >= 512)
          return Response.json(
            { error: "Recovery request limit reached" },
            { status: 429 },
          );
        const record: VmRestart = {
          request_id: body.request_id,
          device_id: body.device_id,
          status: "queued",
          expires_at: new Date(now + REQUEST_TTL).toISOString(),
          poll_interval_seconds: 60,
        };
        const state = {
          record,
          createdAt: now,
          sourceDeviceId: body.source_device_id,
        };
        history[record.request_id] = state;
        await this.ctx.storage.put({ restart: state, history });
        await this.ctx.storage.setAlarm(now + RETENTION);
        return Response.json(record);
      }
      if (operation === "/poll")
        return Response.json({
          restart:
            previous?.record.status === "queued" ? previous.record : null,
        });
      if (operation === "/result") {
        if (
          !previous ||
          previous.record.request_id !== body.request_id ||
          previous.record.status === "expired"
        ) {
          return Response.json(
            { error: "Restart request is unavailable or expired" },
            { status: 409 },
          );
        }
        if (
          previous.record.status !== "queued" &&
          previous.record.status !== body.status
        ) {
          return Response.json(
            { error: "Restart outcome conflict" },
            { status: 409 },
          );
        }
        if (!["restart_started", "failed"].includes(body.status))
          return Response.json({ error: "Invalid outcome" }, { status: 400 });
        previous.record.status = body.status as "restart_started" | "failed";
        history[previous.record.request_id] = previous;
        await this.ctx.storage.put({ restart: previous, history });
        return Response.json(previous.record);
      }
      return new Response(null, { status: 404 });
    });
  }
  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
