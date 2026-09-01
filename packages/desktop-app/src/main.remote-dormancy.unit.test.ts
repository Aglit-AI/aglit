import fs from 'node:fs';
import path from 'node:path';

const mainSource = fs.readFileSync(path.resolve(__dirname, './main.tsx'), 'utf8');

describe('remote tab entrypoint dormancy', () => {
  it('gates the heavyweight app import behind document visibility', () => {
    expect(mainSource).toContain("const App = lazy(() => import('./App'));");
    expect(mainSource).toContain('const RemoteAppLoader = () => {');
    expect(mainSource).toContain('if (!isDocumentVisible)');
    expect(mainSource).toContain('<RemoteAppLoader />');
  });

  it('lazy-loads desktop host and wake-word module graphs', () => {
    expect(mainSource).not.toContain(
      "import { RemoteDesktopWebRtcHostProvider } from './components/chat/RemoteDesktopWebRtcHost'"
    );
    expect(mainSource).not.toContain(
      "import { WakeWordSummonListener } from './components/voice/WakeWordSummonListener'"
    );
    expect(mainSource).toContain("import('./components/chat/RemoteDesktopWebRtcHost')");
    expect(mainSource).toContain("import('./components/voice/WakeWordSummonListener')");
  });
});
