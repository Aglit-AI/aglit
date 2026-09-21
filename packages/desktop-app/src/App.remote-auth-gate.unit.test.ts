import fs from 'node:fs';
import path from 'node:path';

const appSource = fs.readFileSync(path.resolve(__dirname, './App.tsx'), 'utf8');

describe('scoped remote app authentication gate', () => {
  it('renders the login dialog on the hosted login entry instead of redirecting to itself', () => {
    expect(appSource).toContain('const isHostedLoginEntry =');
    expect(appSource).toContain('!isHostedLoginEntry &&');
  });

  it('does not mount the application shell while remote authentication is unresolved', () => {
    expect(appSource).not.toContain('shouldRenderShellWhileBooting');
    expect(appSource).not.toContain('isNoRemoteWorkspacesError');
    expect(appSource).not.toContain('shouldRenderShellWithErrorDialog');
    expect(appSource).toContain("if (remote.status !== 'authenticated') {");
    expect(appSource).toContain('aria-label="Loading Aglit"');
  });

  it('keeps bootstrap error states on a metadata-free error surface', () => {
    const errorGate = appSource.indexOf("if (remote.status === 'error') {");
    const unauthenticatedGate = appSource.indexOf("if (remote.status !== 'authenticated') {");
    const errorBlock = appSource.slice(errorGate, unauthenticatedGate);

    expect(errorGate).toBeGreaterThanOrEqual(0);
    expect(unauthenticatedGate).toBeGreaterThan(errorGate);
    expect(errorBlock).not.toContain('<AppShell');
    expect(errorBlock).toContain('{remote.error}');
  });

  it('only reaches the normal scoped shell after authentication', () => {
    const unauthenticatedGate = appSource.indexOf("if (remote.status !== 'authenticated') {");
    const authenticatedShell = appSource.indexOf('return <AppShell remoteScoped={true} />;');

    expect(unauthenticatedGate).toBeGreaterThanOrEqual(0);
    expect(authenticatedShell).toBeGreaterThan(unauthenticatedGate);
  });
});
