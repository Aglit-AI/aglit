export type BuiltinCompanyAllowlistEntry = {
  companyId: string;
  companyName: string;
  companyLogoUrl?: string;
};

import generatedEnterpriseWorkspaces from '../../../pipeline-app/data/generated-enterprise-workspaces.json';

const GENERATED_COMPANIES =
  (generatedEnterpriseWorkspaces.companies as BuiltinCompanyAllowlistEntry[] | undefined) ?? [];

export const BUILTIN_COMPANY_ALLOWLIST = new Map<string, BuiltinCompanyAllowlistEntry>(
  GENERATED_COMPANIES.map(entry => [entry.companyId, entry])
);
