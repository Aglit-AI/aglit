export type ScopeType = 'company' | 'organization' | 'team';
export type MemberRole = 'company_admin' | 'organization_admin' | 'team_admin' | 'member';
export type JoinRequestScopeType = 'organization' | 'team';
export type AglitReferenceScopeType = ScopeType;

export type AuthenticatedScopeUser = {
  id: string;
  userId: string;
  email: string;
  deviceId?: string;
  firstName: string;
  lastName: string;
  picture?: string;
};

export type ScopeMembershipRecord = {
  scopeType: ScopeType;
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  role: MemberRole;
};

export type ScopeDescriptor = {
  scopeType: ScopeType;
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
};

export type AglitScopeDescriptor = {
  scopeType: AglitReferenceScopeType;
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
};

export type JoinRequestLike = {
  companyId: string;
  scopeType: JoinRequestScopeType;
  scopeId: string;
  organizationId?: string;
};

export const normalizeEmail = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

export const getEmailDomain = (email: string | null | undefined): string | null => {
  if (typeof email !== 'string') {
    return null;
  }
  const normalized = email.trim().toLowerCase();
  const index = normalized.lastIndexOf('@');
  if (index <= 0 || index >= normalized.length - 1) {
    return null;
  }
  return normalized.slice(index + 1);
};

export const normalizeCompanyDomain = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase().replace(/^@+/, '');
  return normalized || null;
};

export const normalizeCompanyScopeDescriptor = (payload: {
  scopeType: ScopeType;
  scopeId: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
}): ScopeDescriptor | null => {
  const scopeId = typeof payload.scopeId === 'string' ? payload.scopeId.trim() : '';
  const companyId = normalizeCompanyDomain(payload.companyId);
  const organizationId =
    typeof payload.organizationId === 'string' ? payload.organizationId.trim() : '';

  if (!scopeId) {
    return null;
  }

  if (payload.scopeType === 'company') {
    const effectiveCompanyId = companyId || normalizeCompanyDomain(scopeId);
    if (!effectiveCompanyId) {
      return null;
    }
    return {
      scopeType: payload.scopeType,
      scopeId: effectiveCompanyId,
      companyId: effectiveCompanyId,
    };
  }

  if (payload.scopeType === 'organization') {
    if (!companyId) {
      return null;
    }
    return {
      scopeType: payload.scopeType,
      scopeId,
      companyId,
      organizationId: scopeId,
    };
  }

  if (!companyId || !organizationId) {
    return null;
  }

  return {
    scopeType: payload.scopeType,
    scopeId,
    companyId,
    organizationId,
    teamId: scopeId,
  };
};

/** Scope ids only match when both are present; a missing id never grants a role. */
const sameScopeId = (left: string | undefined, right: string | undefined): boolean =>
  Boolean(left) && left === right;

/** Team ids are chosen per organization, so a team is identified by both ids. */
const sameTeam = (
  membership: Pick<ScopeMembershipRecord, 'organizationId' | 'teamId'>,
  target: { organizationId?: string; teamId?: string }
): boolean =>
  sameScopeId(membership.teamId, target.teamId) &&
  sameScopeId(membership.organizationId, target.organizationId);

const ADMIN_ROLE_SCOPE: Partial<Record<MemberRole, ScopeType>> = {
  company_admin: 'company',
  organization_admin: 'organization',
  team_admin: 'team',
};

export const hasCompanyScopeAccess = (
  memberships: ScopeMembershipRecord[],
  scope: Pick<ScopeDescriptor, 'scopeType' | 'companyId' | 'organizationId' | 'teamId'>
): boolean => {
  if (memberships.length === 0) {
    return false;
  }

  for (const membership of memberships) {
    if (normalizeCompanyDomain(membership.companyId) !== normalizeCompanyDomain(scope.companyId)) {
      continue;
    }

    if (membership.role === 'company_admin') {
      return true;
    }

    if (scope.scopeType === 'company') {
      if (membership.scopeType === 'company') {
        return true;
      }
      continue;
    }

    if (scope.scopeType === 'organization') {
      if (
        membership.organizationId &&
        membership.organizationId === scope.organizationId &&
        (membership.scopeType === 'organization' || membership.scopeType === 'team')
      ) {
        return true;
      }
      continue;
    }

    if (
      membership.scopeType === 'organization' &&
      membership.role === 'organization_admin' &&
      sameScopeId(membership.organizationId, scope.organizationId)
    ) {
      return true;
    }

    if (membership.scopeType === 'team' && sameTeam(membership, scope)) {
      return true;
    }
  }

  return false;
};

export const resolveRequiredApprovalRole = (scopeType: ScopeType): MemberRole => {
  if (scopeType === 'team') {
    return 'team_admin';
  }
  if (scopeType === 'organization') {
    return 'organization_admin';
  }
  return 'company_admin';
};

export const resolveApprovalRoleForScope = (
  memberships: ScopeMembershipRecord[],
  scope: Pick<ScopeDescriptor, 'scopeType' | 'companyId' | 'organizationId' | 'teamId'>,
  requiredRole: MemberRole
): MemberRole | null => {
  for (const membership of memberships) {
    if (normalizeCompanyDomain(membership.companyId) !== normalizeCompanyDomain(scope.companyId)) {
      continue;
    }

    if (membership.role === 'company_admin') {
      return 'company_admin';
    }

    if (
      (requiredRole === 'organization_admin' || requiredRole === 'team_admin') &&
      membership.role === 'organization_admin' &&
      sameScopeId(membership.organizationId, scope.organizationId)
    ) {
      return 'organization_admin';
    }

    if (
      requiredRole === 'team_admin' &&
      membership.role === 'team_admin' &&
      sameTeam(membership, scope)
    ) {
      return 'team_admin';
    }
  }

  return null;
};

export const canManageScopedMembership = (
  _actor: Pick<AuthenticatedScopeUser, 'email'>,
  memberships: ScopeMembershipRecord[],
  target: Pick<ScopeDescriptor, 'companyId' | 'organizationId' | 'teamId'> & {
    scopeType?: ScopeType;
    scopeId?: string;
    role: MemberRole;
  }
): boolean => {
  // An admin role is granted at its own scope only.
  const roleScope = ADMIN_ROLE_SCOPE[target.role];
  if (roleScope && target.scopeType && target.scopeType !== roleScope) return false;
  for (const membership of memberships) {
    if (normalizeCompanyDomain(membership.companyId) !== normalizeCompanyDomain(target.companyId)) {
      continue;
    }

    if (membership.role === 'company_admin') {
      return true;
    }

    if (
      membership.role === 'organization_admin' &&
      (target.role === 'team_admin' || target.role === 'member') &&
      sameScopeId(membership.organizationId, target.organizationId)
    ) {
      return true;
    }

    if (
      membership.role === 'team_admin' &&
      target.role === 'member' &&
      sameTeam(membership, target)
    ) {
      return true;
    }
  }

  return false;
};

export const canReviewJoinRequest = (
  _actor: Pick<AuthenticatedScopeUser, 'email'>,
  memberships: ScopeMembershipRecord[],
  request: JoinRequestLike
): boolean => {
  for (const membership of memberships) {
    if (
      normalizeCompanyDomain(membership.companyId) !== normalizeCompanyDomain(request.companyId)
    ) {
      continue;
    }
    if (membership.role === 'company_admin') {
      return true;
    }
    if (
      membership.role === 'organization_admin' &&
      membership.organizationId &&
      ((request.scopeType === 'organization' && request.scopeId === membership.organizationId) ||
        (request.scopeType === 'team' && request.organizationId === membership.organizationId))
    ) {
      return true;
    }
    if (
      membership.role === 'team_admin' &&
      request.scopeType === 'team' &&
      sameTeam(membership, { organizationId: request.organizationId, teamId: request.scopeId })
    ) {
      return true;
    }
  }

  return false;
};

export const resolveJoinRequestApprovalRole = (
  _actor: Pick<AuthenticatedScopeUser, 'email'>,
  memberships: ScopeMembershipRecord[],
  request: JoinRequestLike
): MemberRole | null => {
  for (const membership of memberships) {
    if (
      normalizeCompanyDomain(membership.companyId) !== normalizeCompanyDomain(request.companyId)
    ) {
      continue;
    }
    if (membership.role === 'company_admin') {
      return 'company_admin';
    }
    if (
      membership.role === 'organization_admin' &&
      membership.organizationId &&
      ((request.scopeType === 'organization' && request.scopeId === membership.organizationId) ||
        (request.scopeType === 'team' && request.organizationId === membership.organizationId))
    ) {
      return 'organization_admin';
    }
    if (
      membership.role === 'team_admin' &&
      request.scopeType === 'team' &&
      sameTeam(membership, { organizationId: request.organizationId, teamId: request.scopeId })
    ) {
      return 'team_admin';
    }
  }

  return null;
};

export const normalizeAglitScopeDescriptor = (params: {
  scopeType: AglitReferenceScopeType;
  scopeId: string;
  metadata?: Record<string, unknown> | null;
}): AglitScopeDescriptor | null => {
  const normalizedScopeId = params.scopeId.trim();
  if (!normalizedScopeId) {
    return null;
  }

  const metadata =
    params.metadata && typeof params.metadata === 'object' && !Array.isArray(params.metadata)
      ? params.metadata
      : null;
  const metadataCompanyId =
    typeof metadata?.companyId === 'string' ? normalizeCompanyDomain(metadata.companyId) : null;
  const metadataOrganizationId =
    typeof metadata?.organizationId === 'string' ? metadata.organizationId.trim() : '';
  const metadataTeamId = typeof metadata?.teamId === 'string' ? metadata.teamId.trim() : '';

  if (params.scopeType === 'company') {
    const companyId = normalizeCompanyDomain(normalizedScopeId);
    if (!companyId) {
      return null;
    }
    return {
      scopeType: params.scopeType,
      scopeId: companyId,
      companyId,
    };
  }

  if (params.scopeType === 'organization') {
    if (!metadataCompanyId) {
      return null;
    }
    return {
      scopeType: params.scopeType,
      scopeId: normalizedScopeId,
      companyId: metadataCompanyId,
      organizationId: normalizedScopeId,
    };
  }

  if (!metadataCompanyId || !metadataOrganizationId) {
    return null;
  }

  return {
    scopeType: params.scopeType,
    scopeId: normalizedScopeId,
    companyId: metadataCompanyId,
    organizationId: metadataOrganizationId,
    teamId: metadataTeamId || normalizedScopeId,
  };
};

export const hasAglitScopeReadAccess = (
  authenticatedUser: Pick<AuthenticatedScopeUser, 'email'>,
  memberships: ScopeMembershipRecord[],
  scopeType: AglitReferenceScopeType,
  scopeId: string
): boolean => {
  const normalizedScopeId = scopeId.trim();
  if (!normalizedScopeId || !authenticatedUser.email) {
    return false;
  }

  if (scopeType === 'company') {
    const normalizedCompanyId = normalizeCompanyDomain(normalizedScopeId);
    if (!normalizedCompanyId) {
      return false;
    }
    return memberships.some(
      membership =>
        membership.scopeType === 'company' &&
        normalizeCompanyDomain(membership.companyId) === normalizedCompanyId
    );
  }

  if (scopeType === 'organization') {
    return memberships.some(membership => {
      if (membership.scopeType !== 'organization') {
        return false;
      }
      const organizationId = membership.organizationId || membership.scopeId;
      return organizationId === normalizedScopeId;
    });
  }

  return memberships.some(membership => {
    if (membership.scopeType !== 'team') {
      return false;
    }
    const teamId = membership.teamId || membership.scopeId;
    return teamId === normalizedScopeId;
  });
};

export const resolveRequiredAglitAdminRole = (scopeType: AglitReferenceScopeType): MemberRole => {
  if (scopeType === 'team') {
    return 'team_admin';
  }
  if (scopeType === 'organization') {
    return 'organization_admin';
  }
  return 'company_admin';
};

export const hasAglitScopeAdminAccess = (
  memberships: ScopeMembershipRecord[],
  scope: Pick<AglitScopeDescriptor, 'scopeType' | 'companyId' | 'organizationId' | 'teamId'>
): boolean => {
  const requiredRole = resolveRequiredAglitAdminRole(scope.scopeType);
  for (const membership of memberships) {
    if (normalizeCompanyDomain(membership.companyId) !== normalizeCompanyDomain(scope.companyId)) {
      continue;
    }
    if (requiredRole === 'company_admin' && membership.role === 'company_admin') {
      return true;
    }
    if (
      requiredRole === 'organization_admin' &&
      membership.role === 'organization_admin' &&
      sameScopeId(membership.organizationId, scope.organizationId)
    ) {
      return true;
    }
    if (
      requiredRole === 'team_admin' &&
      membership.role === 'team_admin' &&
      sameScopeId(membership.teamId, scope.teamId)
    ) {
      return true;
    }
  }
  return false;
};
