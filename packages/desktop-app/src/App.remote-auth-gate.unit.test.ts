import fs from 'node:fs';
import path from 'node:path';

const appSource = fs.readFileSync(path.resolve(__dirname, './App.tsx'), 'utf8');

describe('scoped remote app authentication gate', () => {
  it('sends hosted login entries to the homepage without rendering a competing dialog', () => {
    expect(appSource).toContain('window.location.replace(buildRemoteWorkspaceHomepageLoginUrl(window.location.href))');
    expect(appSource).not.toContain('!isHostedLoginEntry &&');
    expect(appSource).toContain('remote.showLoginDialog && !shouldRedirectBrowserHostedRemoteLogin');
  });

  it('hands explicit login entries off before employee bootstrap, including signed-in visitors', () => {
    const appEntry = appSource.slice(appSource.indexOf('export default function App('), appSource.indexOf('function RemoteScopedApp()'));
    expect(appEntry).toContain("new URLSearchParams(window.location.search).get('login') === '1'");
    expect(appEntry.indexOf('return <HostedLoginHandoff />')).toBeLessThan(appEntry.indexOf('return <RemoteScopedApp />'));
    expect(appEntry).not.toContain('useRemoteAppBootstrap');
    expect(appEntry).toContain('aria-label="Opening login"');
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
    const authenticatedShell = appSource.indexOf('<AppShell remoteScoped={true} />');

    expect(unauthenticatedGate).toBeGreaterThanOrEqual(0);
    expect(authenticatedShell).toBeGreaterThan(unauthenticatedGate);
  });
});
