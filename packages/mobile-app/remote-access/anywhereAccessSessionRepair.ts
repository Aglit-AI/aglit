export type AnywhereAccessSessionRepairBindings = {
  bootstrapKeys: () => Promise<boolean>;
  repairSessionAuth: (reason?: string) => Promise<boolean>;
};

export async function runAnywhereAccessSessionRepair(
  bindings: AnywhereAccessSessionRepairBindings,
  reason?: string
): Promise<boolean> {
  if (await bindings.bootstrapKeys()) {
    return true;
  }
  return bindings.repairSessionAuth(reason);
}
