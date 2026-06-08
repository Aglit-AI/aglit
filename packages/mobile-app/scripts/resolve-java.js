/**
 * Resolves JAVA_HOME to the version specified in .java-version.
 * Shared by start-expo.js and deploy-android.js to ensure consistent JDK usage.
 */

const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const JAVA_VERSION_FILE = path.join(__dirname, '..', '.java-version');

/**
 * Read the required Java major version from .java-version lock file.
 * Returns the major version string (e.g. "17") or null if file doesn't exist.
 */
function getRequiredJavaVersion() {
  try {
    return fs.readFileSync(JAVA_VERSION_FILE, 'utf8').trim();
  } catch {
    return null;
  }
}

function getJavaMajorVersion(javaHome, javaBinaryName) {
  const javaBin = path.join(javaHome, 'bin', javaBinaryName);
  if (!fs.existsSync(javaBin)) return null;

  try {
    const versionOutput = execSync(`"${javaBin}" -version 2>&1`, {
      encoding: 'utf8',
    });
    const match = versionOutput.match(/version "(\d+)(?:\.|"|$)/);
    if (!match) return null;
    return match[1] === '1' ? versionOutput.match(/version "1\.(\d+)/)?.[1] || null : match[1];
  } catch {
    return null;
  }
}

function isMatchingJavaHome(javaHome, requiredVersion, javaBinaryName) {
  return getJavaMajorVersion(javaHome, javaBinaryName) === requiredVersion;
}

/**
 * Resolve JAVA_HOME for the version specified in .java-version.
 * Search order:
 *   1. JAVA_HOME env var (if it matches the required version)
 *   2. /usr/libexec/java_home -v <version> (macOS, verified against java -version)
 *   3. ~/Library/Java/JavaVirtualMachines/jdk-<version>* (manual installs)
 *   4. Homebrew openjdk@<version>
 *
 * Returns the absolute path to the JDK home directory, or null.
 */
function resolveJavaHome() {
  const requiredVersion = getRequiredJavaVersion();
  if (!requiredVersion) {
    console.warn('[resolve-java] No .java-version file found, skipping JDK resolution.');
    return null;
  }

  const javaBinaryName = process.platform === 'win32' ? 'java.exe' : 'java';

  // Prefer an explicitly supplied JAVA_HOME if it matches the lock file.
  if (
    process.env.JAVA_HOME &&
    isMatchingJavaHome(process.env.JAVA_HOME, requiredVersion, javaBinaryName)
  ) {
    return process.env.JAVA_HOME;
  }

  // 1. macOS java_home utility
  if (process.platform === 'darwin') {
    try {
      const javaHome = execSync(`/usr/libexec/java_home -v ${requiredVersion} 2>/dev/null`, {
        encoding: 'utf8',
      }).trim();
      if (javaHome && fs.existsSync(path.join(javaHome, 'bin', javaBinaryName))) {
        if (isMatchingJavaHome(javaHome, requiredVersion, javaBinaryName)) return javaHome;
      }
    } catch {
      // Not registered with java_home, try manual locations
    }
  }

  // 2. Scan well-known manual install locations
  const scanDirs = [];
  if (process.platform === 'darwin') {
    scanDirs.push(path.join(os.homedir(), 'Library/Java/JavaVirtualMachines'));
    scanDirs.push('/Library/Java/JavaVirtualMachines');
  } else if (process.platform === 'linux') {
    scanDirs.push('/usr/lib/jvm');
    scanDirs.push(path.join(os.homedir(), '.jdks'));
  } else if (process.platform === 'win32') {
    // Windows: Eclipse Adoptium/Temurin, Oracle, Microsoft OpenJDK
    scanDirs.push('C:\\Program Files\\Eclipse Adoptium');
    scanDirs.push('C:\\Program Files\\Java');
    scanDirs.push('C:\\Program Files\\Microsoft');
    scanDirs.push(path.join(os.homedir(), '.jdks'));
  }

  for (const dir of scanDirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const entries = fs
        .readdirSync(dir)
        .filter(e => e.includes(`jdk-${requiredVersion}`) || e.includes(`jdk${requiredVersion}`));
      // Sort descending to prefer latest patch version
      entries.sort().reverse();
      for (const entry of entries) {
        // macOS JDKs have Contents/Home, Linux/Windows JDKs are flat
        const candidates = [path.join(dir, entry, 'Contents', 'Home'), path.join(dir, entry)];
        for (const candidate of candidates) {
          if (fs.existsSync(path.join(candidate, 'bin', javaBinaryName))) {
            if (isMatchingJavaHome(candidate, requiredVersion, javaBinaryName)) return candidate;
          }
        }
      }
    } catch {
      // Skip unreadable directories
    }
  }

  if (process.platform === 'darwin') {
    const homebrewCandidates = [
      `/opt/homebrew/opt/openjdk@${requiredVersion}/libexec/openjdk.jdk/Contents/Home`,
      `/usr/local/opt/openjdk@${requiredVersion}/libexec/openjdk.jdk/Contents/Home`,
    ];
    for (const candidate of homebrewCandidates) {
      if (isMatchingJavaHome(candidate, requiredVersion, javaBinaryName)) return candidate;
    }
  }

  if (process.env.JAVA_HOME) {
    console.warn(
      `[resolve-java] Ignoring JAVA_HOME ${process.env.JAVA_HOME}; it is not JDK ${requiredVersion}.`
    );
  }

  return null;
}

/**
 * Resolve ANDROID_HOME/ANDROID_SDK_ROOT from well-known locations.
 * Returns the absolute path to the SDK directory, or null.
 */
function resolveAndroidHome() {
  // Check environment variables first
  if (process.env.ANDROID_HOME && fs.existsSync(process.env.ANDROID_HOME)) {
    return process.env.ANDROID_HOME;
  }
  if (process.env.ANDROID_SDK_ROOT && fs.existsSync(process.env.ANDROID_SDK_ROOT)) {
    return process.env.ANDROID_SDK_ROOT;
  }

  // Platform-specific default locations
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(path.join(os.homedir(), 'Library/Android/sdk'));
    candidates.push('/opt/android-sdk');
  } else if (process.platform === 'win32') {
    candidates.push(path.join(os.homedir(), 'AppData/Local/Android/Sdk'));
    candidates.push('C:\\Android\\sdk');
  } else if (process.platform === 'linux') {
    candidates.push(path.join(os.homedir(), 'Android/Sdk'));
    candidates.push('/opt/android-sdk');
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.existsSync(path.join(candidate, 'platform-tools'))) {
      return candidate;
    }
  }

  return null;
}

/**
 * Resolve JAVA_HOME and set it in process.env.
 * Also writes android/local.properties with org.gradle.java.home for Gradle.
 * Exits with an error if the required JDK cannot be found.
 */
function ensureJavaHome() {
  const requiredVersion = getRequiredJavaVersion();
  if (!requiredVersion) return;

  const javaHome = resolveJavaHome();

  if (!javaHome) {
    console.error(`[resolve-java] JDK ${requiredVersion} is required but was not found.`);
    console.error(`[resolve-java] Install it with one of:`);
    if (process.platform === 'darwin') {
      console.error(`  brew install --cask temurin@${requiredVersion}`);
      console.error(
        `  # Or download from https://adoptium.net/temurin/releases/?version=${requiredVersion}`
      );
      console.error(`  # And place in ~/Library/Java/JavaVirtualMachines/`);
    } else if (process.platform === 'win32') {
      console.error(`  winget install EclipseAdoptium.Temurin.${requiredVersion}.JDK`);
      console.error(
        `  # Or download from https://adoptium.net/temurin/releases/?version=${requiredVersion}`
      );
    } else {
      console.error(
        `  # Download from https://adoptium.net/temurin/releases/?version=${requiredVersion}`
      );
    }
    process.exit(1);
  }

  console.log(`[resolve-java] Using JDK ${requiredVersion}: ${javaHome}`);

  // Set in process env so child processes (Gradle, expo) use the correct JDK
  process.env.JAVA_HOME = javaHome;

  // Resolve Android SDK path
  const androidHome = resolveAndroidHome();
  if (androidHome) {
    process.env.ANDROID_HOME = androidHome;
    process.env.ANDROID_SDK_ROOT = androidHome;
    console.log(`[resolve-java] Using Android SDK: ${androidHome}`);
  }

  // Write android/local.properties (gitignored) so Gradle also picks it up
  const androidDir = path.join(__dirname, '..', 'android');
  if (fs.existsSync(androidDir)) {
    const localPropsPath = path.join(androidDir, 'local.properties');
    const lines = [];

    if (androidHome) {
      // Gradle expects forward slashes even on Windows
      lines.push(`sdk.dir=${androidHome.replace(/\\/g, '/')}`);
    }

    lines.push(`org.gradle.java.home=${javaHome.replace(/\\/g, '/')}`);
    lines.push('');

    fs.writeFileSync(localPropsPath, lines.join('\n'), 'utf8');
  }
}

module.exports = { getRequiredJavaVersion, resolveJavaHome, resolveAndroidHome, ensureJavaHome };
