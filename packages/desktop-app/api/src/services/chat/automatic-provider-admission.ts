export interface AutomaticProviderOwnership {
  sessionIds?: readonly string[];
  taskIds?: readonly string[];
  priority?: 'p0' | 'p1' | 'p2';
}

export interface AutomaticProviderReservation {
  id: string;
  release: () => void;
}

export type AutomaticProviderAdmissionResult =
  | {
      accepted: true;
      activeCount: number;
      reservation: AutomaticProviderReservation;
    }
  | {
      accepted: false;
      activeCount: number;
      reason: 'already_active' | 'max_concurrency';
    };

interface StoredAutomaticProviderReservation {
  ownership: AutomaticProviderOwnership;
  expiresAt: number;
}

const DEFAULT_MAX_AUTOMATIC_PROVIDER_RUNS = 3;
const DEFAULT_MAX_P0_AUTOMATIC_PROVIDER_RUNS = 6;
const DEFAULT_RESERVATION_TTL_MS = 4 * 60 * 60 * 1000;

const normalizeIdentity = (value: string): string => value.trim().toLowerCase();

const ownershipKeys = (ownership: AutomaticProviderOwnership): Set<string> => {
  const keys = new Set<string>();
  for (const value of ownership.sessionIds ?? []) {
    const normalized = normalizeIdentity(value);
    if (normalized) keys.add(`session:${normalized}`);
  }
  for (const value of ownership.taskIds ?? []) {
    const normalized = normalizeIdentity(value).replace(/^task:/, '');
    if (normalized) keys.add(`task:${normalized}`);
  }
  return keys;
};

const overlaps = (left: Set<string>, right: Set<string>): boolean => {
  for (const key of left) {
    if (right.has(key)) return true;
  }
  return false;
};

export const deduplicateAutomaticProviderOwnerships = (
  ownerships: readonly AutomaticProviderOwnership[]
): Set<string>[] => {
  const groups: Set<string>[] = [];
  for (const ownership of ownerships) {
    const candidate = ownershipKeys(ownership);
    if (candidate.size === 0) continue;
    const overlappingIndexes: number[] = [];
    for (let index = 0; index < groups.length; index += 1) {
      if (overlaps(candidate, groups[index])) overlappingIndexes.push(index);
    }
    if (overlappingIndexes.length === 0) {
      groups.push(candidate);
      continue;
    }
    const merged = new Set(candidate);
    for (const index of overlappingIndexes) {
      for (const key of groups[index]) merged.add(key);
    }
    for (let index = overlappingIndexes.length - 1; index >= 0; index -= 1) {
      groups.splice(overlappingIndexes[index], 1);
    }
    groups.push(merged);
  }
  return groups;
};

export const getAutomaticProviderConcurrencyLimit = (
  env: NodeJS.ProcessEnv = process.env
): number => {
  const raw =
    env.AGLIT_MAX_AUTOMATIC_PROVIDER_RUNS ??
    env.AGLIT_MAX_SCHEDULED_TASK_RUNS ??
    env.AGLIT_MAX_TASK_CONCURRENCY;
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_AUTOMATIC_PROVIDER_RUNS;
};

export const getP0AutomaticProviderConcurrencyLimit = (
  env: NodeJS.ProcessEnv = process.env
): number => {
  const parsed = Number.parseInt(env.AGLIT_MAX_P0_AUTOMATIC_PROVIDER_RUNS ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_P0_AUTOMATIC_PROVIDER_RUNS;
};

export class AutomaticProviderAdmissionController {
  constructor(
    private readonly reservations = new Map<string, StoredAutomaticProviderReservation>()
  ) {}

  reserve(options: {
    reservationId: string;
    ownership: AutomaticProviderOwnership;
    activeOwnerships: readonly AutomaticProviderOwnership[];
    maxConcurrent?: number;
    maxP0Concurrent?: number;
    now?: number;
    reservationTtlMs?: number;
  }): AutomaticProviderAdmissionResult {
    const now = options.now ?? Date.now();
    for (const [id, reservation] of this.reservations) {
      if (reservation.expiresAt <= now) this.reservations.delete(id);
    }
    const activeGroups = deduplicateAutomaticProviderOwnerships(options.activeOwnerships);
    const reservationOwnerships = Array.from(
      this.reservations.values(),
      reservation => reservation.ownership
    );
    const groups = deduplicateAutomaticProviderOwnerships([
      ...options.activeOwnerships,
      ...reservationOwnerships,
    ]);
    const unownedReservationCount = reservationOwnerships.filter(reservation => {
      const reservationKeys = ownershipKeys(reservation);
      return !activeGroups.some(group => overlaps(group, reservationKeys));
    }).length;
    // Resource capacity counts every resident provider tree, including duplicate trees for the
    // same session. Only a reservation already represented by a live owner is de-duplicated.
    const activeCount = options.activeOwnerships.length + unownedReservationCount;
    const candidateKeys = ownershipKeys(options.ownership);
    if (groups.some(group => overlaps(group, candidateKeys))) {
      return { accepted: false, activeCount, reason: 'already_active' };
    }
    const maxConcurrent = options.maxConcurrent ?? getAutomaticProviderConcurrencyLimit();
    const maxP0Concurrent = options.maxP0Concurrent ?? getP0AutomaticProviderConcurrencyLimit();
    const isP0 = options.ownership.priority === 'p0';
    // P0 may bypass the ordinary pool, but the P0 ceiling is a hard total-provider ceiling rather
    // than an additive P0-only allowance. With defaults this permits growth from 3 to 6 resident
    // trees, never 3 ordinary plus 6 P0 trees.
    if (isP0 && activeCount >= maxP0Concurrent) {
      return { accepted: false, activeCount, reason: 'max_concurrency' };
    }
    const canUseP0Overflow = isP0;
    if (activeCount >= maxConcurrent && !canUseP0Overflow) {
      return { accepted: false, activeCount, reason: 'max_concurrency' };
    }
    this.reservations.set(options.reservationId, {
      ownership: options.ownership,
      expiresAt: now + (options.reservationTtlMs ?? DEFAULT_RESERVATION_TTL_MS),
    });
    let released = false;
    return {
      accepted: true,
      activeCount,
      reservation: {
        id: options.reservationId,
        release: () => {
          if (released) return;
          released = true;
          this.reservations.delete(options.reservationId);
        },
      },
    };
  }
}

const GLOBAL_ADMISSION_KEY = '__aglit_automatic_provider_admission_controller__';
const globalState = globalThis as typeof globalThis & {
  [GLOBAL_ADMISSION_KEY]?: AutomaticProviderAdmissionController;
};

export const automaticProviderAdmissionController =
  globalState[GLOBAL_ADMISSION_KEY] ??
  (globalState[GLOBAL_ADMISSION_KEY] = new AutomaticProviderAdmissionController());
