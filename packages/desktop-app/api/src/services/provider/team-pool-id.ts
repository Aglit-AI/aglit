import { createHash } from 'node:crypto';

// The guest worker needs the same stable ID without loading host account services.
export function teamPoolId(teamId: string) {
  return 'local:team-pool:' + createHash('sha256').update(teamId).digest('hex').slice(0, 32);
}
