import fs from 'fs';
import path from 'path';

const source = fs.readFileSync(path.resolve(__dirname, 'useRemoteAppBootstrap.tsx'), 'utf8');

describe('useRemoteAppBootstrap authorization request lifecycle', () => {
  it('allows the explicit hosted login entry to display authentication and restore its route', () => {
    expect(source).toContain('isRemoteWorkspaceLoginEntry(window.location.href)');
    expect(source).toContain('resolveRemoteWorkspaceLoginRedirect(window.location.href)');
    expect(source).toContain('window.location.replace(loginRedirectTarget)');
  });

  it('exchanges the hosted Google callback before resolving remote devices', () => {
    expect(source).toContain("window.location.pathname !== '/oauth/callback'");
    expect(source).toContain("publicApiClient.invoke('/users/create-with-oauth'");
    expect(source).toContain("provider: 'google'");
    expect(source).toContain('setPublicChatAuthSessionId(payload.sessionId)');
    expect(source).toContain('if (!savedState || savedState !== state)');
    expect(source).toContain('if (isOAuthCallbackPending)');
  });

  it('runs the initial auth check for hidden background chat routes', () => {
    const initialAuthEffectIndex = source.indexOf('const runAuthCheckRef = useRef(runAuthCheck);');
    const initialAuthInvocationIndex = source.indexOf(
      'void runAuthCheckRef.current();',
      initialAuthEffectIndex
    );
    const backgroundRetryGuardIndex = source.indexOf(
      'if (!isDocumentVisible)',
      initialAuthEffectIndex
    );

    expect(initialAuthEffectIndex).toBeGreaterThanOrEqual(0);
    expect(initialAuthInvocationIndex).toBeGreaterThan(initialAuthEffectIndex);
    expect(backgroundRetryGuardIndex).toBeGreaterThan(initialAuthInvocationIndex);
  });

  it('does not invalidate an identical authorization request before the in-flight guard', () => {
    const inFlightGuardIndex = source.indexOf(
      'if (authCheckInFlightScopeRef.current === authScopeKey)'
    );
    const requestOwnershipIndex = source.indexOf(
      'const authCheckId = latestAuthCheckIdRef.current + 1;'
    );

    expect(inFlightGuardIndex).toBeGreaterThan(-1);
    expect(requestOwnershipIndex).toBeGreaterThan(inFlightGuardIndex);
  });

  it('deduplicates only the same full remote scope while an auth check is in flight', () => {
    expect(source).toContain('const authCheckInFlightScopeRef = useRef<string | null>(null)');
    expect(source).toContain('const authScopeKey = [');
    expect(source).toContain("effectiveDeviceId ?? ''");
    expect(source).toContain("workspaceReferenceId ?? ''");
    expect(source).toContain("requestedSessionId ?? ''");
    expect(source).toContain('routeView,');
    expect(source).toContain("].join(':')");
    expect(source).toContain('authCheckInFlightScopeRef.current === authScopeKey');
    expect(source).toContain("logHydrationPhase('auth-check-skipped-in-flight'");
  });

  it('releases the scope lock in finally so retries remain possible', () => {
    const finallyIndex = source.indexOf('} finally {');
    const releaseIndex = source.indexOf('authCheckInFlightScopeRef.current = null;', finallyIndex);
    expect(finallyIndex).toBeGreaterThanOrEqual(0);
    expect(releaseIndex).toBeGreaterThan(finallyIndex);
  });

  it('does not rewrite an explicit scoped route to the same device and workspace', () => {
    expect(source).toContain("'[RemoteSurface] Skipped no-op accessible-device route'");
    expect(source).toContain('liveRoute?.deviceId === selectedDevice.deviceId');
    expect(source).toContain('liveRoute.workspaceId === selectedWorkspaceId');
  });

  it('keeps every matched browser route authoritative during bootstrap', () => {
    expect(source).toContain(
      'const initialView = (routeFromLocation?.matched ? routeFromLocation.page : routeView) as View'
    );
    expect(source).toContain(
      'routeFromLocation?.matched\n        ? {\n            view: routeFromLocation.page,\n            sessionId: routeFromLocation.sessionId,'
    );
  });

  it('canonicalizes the legacy suffix-less workspace entry to the chats route', () => {
    expect(source).toContain("routeFromLocation?.routeId !== 'deviceWorkspaceHome'");
    expect(source).toContain("view: 'new-chat'");
    expect(source).toContain('workspaceId: routeFromLocation.workspaceId');
  });

  it('resolves missing device and workspace scope before writing a canonical route', () => {
    expect(source).toContain('if (!effectiveDeviceId && !localRemoteDevHost) {');
    expect(source).toContain(
      'const deviceWorkspaceResult = await routeToFirstAvailableUserWorkspace();'
    );
    expect(source).toContain(
      'if (!workspaceReferenceId && effectiveDeviceId && !isConcreteChatSessionWithoutWorkspace) {'
    );
    expect(source).toContain('workspaceId: fallbackWorkspaceId,');
  });

  it('removes a redundant primary workspace agent from the public URL', () => {
    expect(source).toContain('explicitRouteAgentId === explicitWorkspaceAssistantAgentId');
    expect(source).toContain('normalizedSessionInitAgentId === ROOT_AGENT_ID');
    expect(source).toContain('The backend workspace context is authoritative for its primary');
    expect(source).toContain('agentId: shouldClearPrimaryAgent ? null : routeAgentId');
    expect(source).toContain('sessionInitAgentId: null,');
  });

  it('keeps explicit device and workspace routes authoritative during recovery', () => {
    expect(source).toContain('const hasExplicitScopedRoute = Boolean(');
    expect(source).toContain(
      "!hasExplicitScopedRoute &&\n            (await routeToFirstAccessibleUserDevice('missing-runtime-bootstrap-material'))"
    );
    expect(source).not.toContain("routeToFirstAccessibleUserDevice('auth-401')");
  });

  it('keeps an authorized workspace shell mounted while device runtime auth recovers', () => {
    expect(source).toContain(
      'const [hasAuthorizedWorkspaceShell, setHasAuthorizedWorkspaceShell] = useState(false)'
    );
    expect(source).toContain('if (ok && payload?.authenticated === true) {');
    expect(source).toContain('setHasAuthorizedWorkspaceShell(true);');
    expect(source).toContain('(hasAuthorizedWorkspaceShell && remoteRuntimeAuthReady) ||');
    expect(source).toContain('setHasAuthorizedWorkspaceShell(false);');
  });

  it('keeps retained runtime auth usable while tunnel recovery retries in the background', () => {
    expect(source).toContain(
      'const [transientBootstrapError, setTransientBootstrapError] = useState<string | null>(null)'
    );
    expect(source).toContain('const hasRetainedRuntimeAuth = Boolean(');
    expect(source).toContain('setRemoteRuntimeAuthReady(hasRetainedRuntimeAuth);');
    expect(source).toContain('setError(hasRetainedRuntimeAuth ? null : unavailableMessage);');
    expect(source).toContain('const retryableBootstrapError = transientBootstrapError ?? error;');
  });

  it('keeps the SPA shell mounted during an authorized employee scope switch', () => {
    expect(source).toContain('(hasAuthorizedWorkspaceShell && isRemoteScopeSwitching) ||');

    const statusIndex = source.indexOf('const status: RemoteBootstrapStatus');
    const switchStatusIndex = source.indexOf(
      '(hasAuthorizedWorkspaceShell && isRemoteScopeSwitching) ||',
      statusIndex
    );
    const genericBootingIndex = source.indexOf(
      'isRemoteScopeSwitching || isInitializing',
      statusIndex
    );

    expect(statusIndex).toBeGreaterThanOrEqual(0);
    expect(switchStatusIndex).toBeGreaterThan(statusIndex);
    expect(genericBootingIndex).toBeGreaterThan(switchStatusIndex);
  });

  it('treats browser and proxy transport errors as an unavailable selected device', () => {
    expect(source).toContain('isRemoteDeviceUnavailableText(normalized)');
  });

  it('keeps the user-global device list cached for the page lifetime with background revalidation', () => {
    expect(source).toContain('const REMOTE_USER_DEVICE_LIST_CACHE_MS = 30 * 1000');
    expect(source).toContain('let remoteUserDeviceListPromise: Promise<');
    expect(source).toContain('if (remoteUserDeviceListPromise) {');
    expect(source).toContain('if (!options.force && cachedDeviceList) {');
    expect(source).toContain('cachedDeviceList.expiresAt <= now');
    expect(source).toContain('force: true,');
    expect(source).toContain('invalidateRemoteUserDeviceListCache();');
    expect(source).toContain('areRemoteHeaderDeviceListsEquivalent');
  });

  it('routes a fresh key-binding 2FA challenge to the runtime verification screen', () => {
    expect(source).toContain(
      'let freshAuthenticationPayload: RemoteSurfaceAuthPayload | null = null'
    );
    expect(source).toContain('freshAuthenticationPayload = authenticateResult.payload');
    expect(source).toContain('lastAuthenticationPayload?.requiresTwoFactor === true');
    expect(source).toContain('setShowTwoFactorPage(canPromptForRemoteLogin && requiresTwoFactor)');
  });

  it('revalidates the public session after CSRF or host-session expiry', () => {
    expect(source).toContain(
      "window.addEventListener('remoteSessionAuthRequired', handleRemoteSessionAuthRequired)"
    );
    expect(source).toContain("reason !== 'csrf_invalid'");
    expect(source).toContain("reason !== 'public_session_expired'");
    expect(source).toContain("reason !== 'remote_session_forbidden'");
    expect(source).toContain('void runAuthCheck()');
  });

  it('keeps the matched scoped URL authoritative during header refreshes', () => {
    expect(source).toContain('liveRouteDeviceId === effectiveRouteDeviceId');
    expect(source).toContain('liveRoute.workspaceId === effectiveRouteWorkspaceId');
    expect(source).toContain('setRemoteHeaderSelectedDeviceId(liveRouteDeviceId)');
  });
});
