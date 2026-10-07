export type AnywhereAccessSessionRepairBindings = {
  bootstrapKeys: (reason?: string) => Promise<boolean>;
  repairSessionAuth: (reason?: string) => Promise<boolean>;
};

export async function runAnywhereAccessSessionRepair(
  bindings: AnywhereAccessSessionRepairBindings,
  reason?: string
): Promise<boolean> {
  if (await bindings.bootstrapKeys(reason)) {
    return true;
  }
  return bindings.repairSessionAuth(reason);
}
