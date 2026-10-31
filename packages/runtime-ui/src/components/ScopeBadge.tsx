import { Building, Building2, Users } from 'lucide-react';

type ScopeBadgeKind = 'company' | 'org' | 'team';

const SCOPE_PREFIXES: Record<ScopeBadgeKind, string> = {
  company: 'company::',
  org: 'org::',
  team: 'team::',
};

type ParsedScopeBadge = {
  isScopeBadge: boolean;
  kind: ScopeBadgeKind | null;
  label: string;
};

export const makeScopeBadge = (kind: ScopeBadgeKind, label: string): string => {
  const normalized = label.trim();
  return normalized ? `${SCOPE_PREFIXES[kind]}${normalized}` : '';
};

export const parseScopeBadge = (value: string): ParsedScopeBadge => {
  const badge = value.trim();
  if (!badge) {
    return { isScopeBadge: false, kind: null, label: '' };
  }

  if (badge.startsWith(SCOPE_PREFIXES.company)) {
    return {
      isScopeBadge: true,
      kind: 'company',
      label: badge.slice(SCOPE_PREFIXES.company.length).trim(),
    };
  }
  if (badge.startsWith(SCOPE_PREFIXES.org)) {
    return {
      isScopeBadge: true,
      kind: 'org',
      label: badge.slice(SCOPE_PREFIXES.org.length).trim(),
    };
  }
  if (badge.startsWith(SCOPE_PREFIXES.team)) {
    return {
      isScopeBadge: true,
      kind: 'team',
      label: badge.slice(SCOPE_PREFIXES.team.length).trim(),
    };
  }

  return { isScopeBadge: false, kind: null, label: badge };
};

export const isScopeBadgeLabel = (value: string): boolean => parseScopeBadge(value).isScopeBadge;

export function ScopeBadge({ value, className }: { value: string; className?: string }) {
  const parsed = parseScopeBadge(value);

  const icon =
    parsed.kind === 'company' ? (
      <Building2 className="h-3 w-3" />
    ) : parsed.kind === 'org' ? (
      <Building className="h-3 w-3" />
    ) : parsed.kind === 'team' ? (
      <Users className="h-3 w-3" />
    ) : null;

  return (
    <span
      className={
        className ||
        'inline-flex items-center gap-1 rounded-md bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 ring-1 ring-inset ring-slate-700/50'
      }
    >
      {icon}
      {parsed.label}
    </span>
  );
}
