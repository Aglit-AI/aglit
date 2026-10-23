/** Native profile routing only. A selector never grants VM or account authority. */
export const customerMiniComputerSchema = {
  flag: '--aglit-mini-computer=',
  maximum: 32,
  idPattern: '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$',
  record: { kind: 'aglit-mini-computer-profile-v1', fields: ['kind', 'id', 'number'] },
} as const;

export function customerMiniComputerArgument(argv: readonly string[]): string | undefined {
  const values = argv.filter(value => value.startsWith('--aglit-mini-computer'));
  if (!values.length) return undefined;
  if (values.length !== 1 || !values[0].startsWith(customerMiniComputerSchema.flag))
    throw Error('One native mini computer selection required');
  const id = values[0].slice(customerMiniComputerSchema.flag.length);
  if (!new RegExp(customerMiniComputerSchema.idPattern).test(id))
    throw Error('Invalid native mini computer selection');
  return id;
}

export function parseCustomerMiniComputerRecord(value: unknown): { kind: 'aglit-mini-computer-profile-v1'; id: string; number: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Native mini computer record required');
  const v = value as Record<string, unknown>;
  if (Object.keys(v).sort().join(',') !== [...customerMiniComputerSchema.record.fields].sort().join(',') ||
      v.kind !== customerMiniComputerSchema.record.kind || typeof v.id !== 'string' ||
      !new RegExp(customerMiniComputerSchema.idPattern).test(v.id) || !Number.isInteger(v.number) ||
      (v.number as number) < 2 || (v.number as number) > customerMiniComputerSchema.maximum)
    throw Error('Closed native mini computer record required');
  return v as ReturnType<typeof parseCustomerMiniComputerRecord>;
}
