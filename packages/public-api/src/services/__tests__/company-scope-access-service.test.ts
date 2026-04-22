import { beforeAll, describe, expect, it } from '@jest/globals';
import { webcrypto } from 'crypto';
import {
  buildEphemeralImpersonationUser,
  canManageScopedMembership,
  canReviewJoinRequest,
  hasAglitScopeAdminAccess,
  hasAglitScopeReadAccess,
  hasCompanyScopeAccess,
  normalizeAglitScopeDescriptor,
  normalizeCompanyScopeDescriptor,
  resolveApprovalRoleForScope,
  resolveJoinRequestApprovalRole,
  resolveRequiredAglitAdminRole,
  resolveRequiredApprovalRole,
  type ScopeMembershipRecord,
} from '../company-scope-access-service';

const globalWithCrypto = globalThis as typeof globalThis & { crypto?: Crypto };

beforeAll(() => {
  if (!globalWithCrypto.crypto) {
    globalWithCrypto.crypto = webcrypto as unknown as Crypto;
  }
});

const companyAdmin: ScopeMembershipRecord = {
  scopeType: 'company',
  scopeId: 'meridian.ai',
  companyId: 'meridian.ai',
  role: 'company_admin',
};

const orgAdmin: ScopeMembershipRecord = {
  scopeType: 'organization',
  scopeId: 'org-meridian',
  companyId: 'meridian.ai',
  organizationId: 'org-meridian',
  role: 'organization_admin',
};

const teamAdmin: ScopeMembershipRecord = {
  scopeType: 'team',
  scopeId: 'team-alpha',
  companyId: 'meridian.ai',
  organizationId: 'org-meridian',
  teamId: 'team-alpha',
  role: 'team_admin',
};

const teamMember: ScopeMembershipRecord = {
  scopeType: 'team',
  scopeId: 'team-alpha',
  companyId: 'meridian.ai',
  organizationId: 'org-meridian',
  teamId: 'team-alpha',
  role: 'member',
};

describe('company scope access service', () => {
  it('normalizes company and aglit scope descriptors', () => {
    expect(
      normalizeCompanyScopeDescriptor({
        scopeType: 'company',
        scopeId: 'Meridian.ai',
      })
    ).toEqual({
      scopeType: 'company',
      scopeId: 'meridian.ai',
      companyId: 'meridian.ai',
    });

    expect(
      normalizeAglitScopeDescriptor({
        scopeType: 'team',
        scopeId: 'team-alpha',
        metadata: {
          companyId: 'Meridian.ai',
          organizationId: 'org-meridian',
        },
      })
    ).toEqual({
      scopeType: 'team',
      scopeId: 'team-alpha',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-alpha',
    });
  });

  it('builds deterministic ephemeral impersonation users', async () => {
    const first = await buildEphemeralImpersonationUser('allen@aglit.ai');
    const second = await buildEphemeralImpersonationUser('allen@aglit.ai');

    expect(first).toEqual(second);
    expect(first.id).toMatch(/^spoof_[a-f0-9]{24}$/);
  });

  it('enforces company scope access boundaries', () => {
    expect(
      hasCompanyScopeAccess([companyAdmin], {
        scopeType: 'company',
        companyId: 'meridian.ai',
      })
    ).toBe(true);
    expect(
      hasCompanyScopeAccess([orgAdmin], {
        scopeType: 'organization',
        companyId: 'meridian.ai',
        organizationId: 'org-meridian',
      })
    ).toBe(true);
    expect(
      hasCompanyScopeAccess([teamMember], {
        scopeType: 'organization',
        companyId: 'meridian.ai',
        organizationId: 'org-meridian',
      })
    ).toBe(true);
    expect(
      hasCompanyScopeAccess([teamMember], {
        scopeType: 'team',
        companyId: 'meridian.ai',
        organizationId: 'org-meridian',
        teamId: 'team-beta',
      })
    ).toBe(false);
  });

  it('resolves required approval roles and matching approvers', () => {
    expect(resolveRequiredApprovalRole('company')).toBe('company_admin');
    expect(resolveRequiredApprovalRole('organization')).toBe('organization_admin');
    expect(resolveRequiredApprovalRole('team')).toBe('team_admin');

    expect(
      resolveApprovalRoleForScope(
        [companyAdmin],
        {
          scopeType: 'team',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
          teamId: 'team-alpha',
        },
        'team_admin'
      )
    ).toBe('company_admin');

    expect(
      resolveApprovalRoleForScope(
        [orgAdmin],
        {
          scopeType: 'team',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
          teamId: 'team-alpha',
        },
        'team_admin'
      )
    ).toBe('organization_admin');

    expect(
      resolveApprovalRoleForScope(
        [teamAdmin],
        {
          scopeType: 'team',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
          teamId: 'team-alpha',
        },
        'team_admin'
      )
    ).toBe('team_admin');
  });

  it('restricts membership management to the appropriate admin level', () => {
    expect(
      canManageScopedMembership({ email: 'allen@aglit.ai' }, [orgAdmin], {
        companyId: 'meridian.ai',
        organizationId: 'org-meridian',
        teamId: 'team-alpha',
        role: 'team_admin',
      })
    ).toBe(true);

    expect(
      canManageScopedMembership({ email: 'allen@aglit.ai' }, [teamAdmin], {
        companyId: 'meridian.ai',
        organizationId: 'org-meridian',
        teamId: 'team-alpha',
        role: 'team_admin',
      })
    ).toBe(false);
  });

  it('resolves join request review and approval roles correctly', () => {
    const request = {
      companyId: 'meridian.ai',
      scopeType: 'team' as const,
      scopeId: 'team-alpha',
      organizationId: 'org-meridian',
    };

    expect(canReviewJoinRequest({ email: 'allen@aglit.ai' }, [], request)).toBe(true);
    expect(canReviewJoinRequest({ email: 'staff@aglit.ai' }, [], request)).toBe(false);
    expect(canReviewJoinRequest({ email: 'allen@aglit.ai' }, [orgAdmin], request)).toBe(true);
    expect(canReviewJoinRequest({ email: 'allen@aglit.ai' }, [teamMember], request)).toBe(false);

    expect(resolveJoinRequestApprovalRole({ email: 'allen@aglit.ai' }, [], request)).toBe(
      'company_admin'
    );
    expect(resolveJoinRequestApprovalRole({ email: 'staff@aglit.ai' }, [], request)).toBeNull();
    expect(resolveJoinRequestApprovalRole({ email: 'allen@aglit.ai' }, [orgAdmin], request)).toBe(
      'organization_admin'
    );
    expect(
      resolveJoinRequestApprovalRole({ email: 'allen@aglit.ai' }, [teamAdmin], request)
    ).toBe('team_admin');
  });

  it('enforces aglit read and admin access by exact scope with aglit read bypass', () => {
    expect(resolveRequiredAglitAdminRole('company')).toBe('company_admin');
    expect(resolveRequiredAglitAdminRole('organization')).toBe('organization_admin');
    expect(resolveRequiredAglitAdminRole('team')).toBe('team_admin');

    expect(hasAglitScopeReadAccess({ email: 'allen@aglit.ai' }, [], 'team', 'team-alpha')).toBe(
      true
    );
    expect(hasAglitScopeReadAccess({ email: 'staff@aglit.ai' }, [], 'team', 'team-alpha')).toBe(
      false
    );

    expect(
      hasAglitScopeReadAccess({ email: 'allen@aglit.ai' }, [teamMember], 'team', 'team-alpha')
    ).toBe(true);
    expect(
      hasAglitScopeReadAccess(
        { email: 'allen@aglit.ai' },
        [teamMember],
        'organization',
        'org-meridian'
      )
    ).toBe(false);

    expect(
      hasAglitScopeAdminAccess([orgAdmin], {
        scopeType: 'organization',
        companyId: 'meridian.ai',
        organizationId: 'org-meridian',
      })
    ).toBe(true);
    expect(
      hasAglitScopeAdminAccess([teamAdmin], {
        scopeType: 'organization',
        companyId: 'meridian.ai',
        organizationId: 'org-meridian',
      })
    ).toBe(false);
  });
});
