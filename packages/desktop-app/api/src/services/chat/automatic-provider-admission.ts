export interface AutomaticProviderOwnership {
  sessionIds?: readonly string[];
  taskIds?: readonly string[];
  priority?: 'p0' | 'p1' | 'p2';
}

export type AutomaticProviderCapacityScope = 'all' | 'task';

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
  releaseWhenActive?: boolean;
}

const DEFAULT_MAX_AUTOMATIC_PROVIDER_RUNS = 3;
const DEFAULT_RESERVATION_TTL_MS = 4 * 60 * 60 * 1000;

// The delegated task namespace only tightens resource accounting; it grants no authority.
export const isDelegatedEmployeeTaskOwnership = (ownership: AutomaticProviderOwnership): boolean =>
  (ownership.taskIds ?? []).some(id =>
    /^et-[a-f0-9]{40}$/.test(
      id
        .trim()
        .toLowerCase()
        .replace(/^task:/, '')
    )
  );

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

export class AutomaticProviderAdmissionController {
  constructor(
    private readonly reservations = new Map<string, StoredAutomaticProviderReservation>()
  ) {}

  private getCapacityAccounting(options: {
    activeOwnerships: readonly AutomaticProviderOwnership[];
    capacityScope?: AutomaticProviderCapacityScope;
    now?: number;
  }): { groups: Set<string>[]; activeCount: number } {
    const now = options.now ?? Date.now();
    const liveGroups = deduplicateAutomaticProviderOwnerships(options.activeOwnerships);
    for (const [id, reservation] of this.reservations) {
      if (
        reservation.expiresAt <= now ||
        (reservation.releaseWhenActive &&
          liveGroups.some(group => overlaps(group, ownershipKeys(reservation.ownership))))
      ) {
        this.reservations.delete(id);
      }
    }
    const reservationOwnerships = Array.from(this.reservations.values())
      .filter(reservation => reservation.expiresAt > now)
      .map(reservation => reservation.ownership);
    const groups = deduplicateAutomaticProviderOwnerships([
      ...options.activeOwnerships,
      ...reservationOwnerships,
    ]);
    const isCapacityOwner = (ownership: AutomaticProviderOwnership): boolean =>
      options.capacityScope !== 'task' || (ownership.taskIds?.length ?? 0) > 0;
    const capacityActiveOwnerships = options.activeOwnerships.filter(isCapacityOwner);
    const capacityActiveGroups = deduplicateAutomaticProviderOwnerships(capacityActiveOwnerships);
    const unownedReservationCount = reservationOwnerships.filter(reservation => {
      if (!isCapacityOwner(reservation)) return false;
      const reservationKeys = ownershipKeys(reservation);
      return !capacityActiveGroups.some(group => overlaps(group, reservationKeys));
    }).length;
    // Resource capacity counts every resident provider tree, including duplicate trees for the
    // same session. Only a reservation already represented by a live owner is de-duplicated.
    const activeCount = capacityActiveOwnerships.length + unownedReservationCount;
    return { groups, activeCount };
  }

  private effectiveConcurrencyLimit(
    activeOwnerships: readonly AutomaticProviderOwnership[],
    maxConcurrent?: number,
    candidate?: AutomaticProviderOwnership
  ): number {
    const limit = maxConcurrent ?? getAutomaticProviderConcurrencyLimit();
    const hasEmployeeWork = [
      ...activeOwnerships,
      ...Array.from(this.reservations.values(), r => r.ownership),
      ...(candidate ? [candidate] : []),
    ].some(isDelegatedEmployeeTaskOwnership);
    // At most three feature tasks per employee, including urgent work.
    // Regular tasks competing on that runtime obey the same limit while it is occupied.
    return hasEmployeeWork ? Math.min(3, limit) : limit;
  }

  inspectCapacity(options: {
    activeOwnerships: readonly AutomaticProviderOwnership[];
    capacityScope?: AutomaticProviderCapacityScope;
    maxConcurrent?: number;
    now?: number;
  }): { activeCount: number; maxConcurrent: number; availableSlots: number } {
    const { activeCount } = this.getCapacityAccounting(options);
    const maxConcurrent = this.effectiveConcurrencyLimit(
      options.activeOwnerships,
      options.maxConcurrent
    );
    return { activeCount, maxConcurrent, availableSlots: Math.max(0, maxConcurrent - activeCount) };
  }

  reserve(options: {
    reservationId: string;
    ownership: AutomaticProviderOwnership;
    activeOwnerships: readonly AutomaticProviderOwnership[];
    capacityScope?: AutomaticProviderCapacityScope;
    maxConcurrent?: number;
    now?: number;
    reservationTtlMs?: number;
    releaseWhenActive?: boolean;
    interactiveUserMessage?: boolean;
  }): AutomaticProviderAdmissionResult {
    const now = options.now ?? Date.now();
    for (const [id, reservation] of this.reservations) {
      if (reservation.expiresAt <= now) this.reservations.delete(id);
    }
    const { groups, activeCount } = this.getCapacityAccounting({ ...options, now });
    const candidateKeys = ownershipKeys(options.ownership);
    if (groups.some(group => overlaps(group, candidateKeys))) {
      return { accepted: false, activeCount, reason: 'already_active' };
    }
    const maxConcurrent = this.effectiveConcurrencyLimit(
      options.activeOwnerships,
      options.maxConcurrent,
      options.ownership
    );
    // Priority controls background queue ordering; it never creates capacity. A message authored
    // and sent by the user is different: it is an explicit request to start this exact session and
    // must not sit behind unattended employee work. Keep ownership de-duplication above intact,
    // but allow that one interactive admission to exceed the background limit temporarily.
    if (activeCount >= maxConcurrent && options.interactiveUserMessage !== true) {
      return { accepted: false, activeCount, reason: 'max_concurrency' };
    }
    this.reservations.set(options.reservationId, {
      ownership: options.ownership,
      releaseWhenActive: options.releaseWhenActive,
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
