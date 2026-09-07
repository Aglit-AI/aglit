const path = require('node:path');

// A status response alone cannot establish ownership: another checkout may be
// listening on the same port. Expo's manifest supplies the actual project root.
async function isProjectMetroRunning(baseUrl, projectRoot) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const status = await fetch(new URL('/status', baseUrl), { signal: controller.signal });
    if (!status.ok || !(await status.text()).includes('packager-status:running')) return false;
    const response = await fetch(new URL('/', baseUrl), {
      signal: controller.signal,
      headers: { accept: 'application/expo+json', 'expo-platform': 'ios' },
    });
    if (!response.ok) return false;
    const manifest = await response.json();
    const root = manifest.extra?.expoClient?._internal?.projectRoot;
    return typeof root === 'string' && path.resolve(root) === path.resolve(projectRoot);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { isProjectMetroRunning };
