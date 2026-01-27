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

/**
 * Resolve JAVA_HOME for the version specified in .java-version.
 * Search order:
 *   1. /usr/libexec/java_home -v <version> (macOS)
 *   2. ~/Library/Java/JavaVirtualMachines/jdk-<version>* (manual installs)
 *   3. JAVA_HOME env var (if it matches the required version)
 *
 * Returns the absolute path to the JDK home directory, or null.
 */
function resolveJavaHome() {
  const requiredVersion = getRequiredJavaVersion();
  if (!requiredVersion) {
    console.warn('[resolve-java] No .java-version file found, skipping JDK resolution.');
    return null;
  }

  // 1. macOS java_home utility
  if (process.platform === 'darwin') {
    try {
      const javaHome = execSync(`/usr/libexec/java_home -v ${requiredVersion} 2>/dev/null`, {
        encoding: 'utf8',
      }).trim();
      if (javaHome && fs.existsSync(path.join(javaHome, 'bin', 'java'))) {
        return javaHome;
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
        // macOS JDKs have Contents/Home, Linux JDKs are flat
        const candidates = [path.join(dir, entry, 'Contents', 'Home'), path.join(dir, entry)];
        for (const candidate of candidates) {
          if (fs.existsSync(path.join(candidate, 'bin', 'java'))) {
            return candidate;
          }
        }
      }
    } catch {
      // Skip unreadable directories
    }
  }

  // 3. Fall back to JAVA_HOME env var if it matches the required version
  if (process.env.JAVA_HOME) {
    try {
      const versionOutput = execSync(`"${process.env.JAVA_HOME}/bin/java" -version 2>&1`, {
        encoding: 'utf8',
      });
      if (versionOutput.includes(`"${requiredVersion}.`)) {
        return process.env.JAVA_HOME;
      }
    } catch {
      // JAVA_HOME doesn't match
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
    console.error(`  brew install --cask temurin@${requiredVersion}`);
    console.error(
      `  # Or download from https://adoptium.net/temurin/releases/?version=${requiredVersion}`
    );
    console.error(`  # And place in ~/Library/Java/JavaVirtualMachines/`);
    process.exit(1);
  }

  console.log(`[resolve-java] Using JDK ${requiredVersion}: ${javaHome}`);

  // Set in process env so child processes (Gradle, expo) use the correct JDK
  process.env.JAVA_HOME = javaHome;

  // Write android/local.properties (gitignored) so Gradle also picks it up
  const androidDir = path.join(__dirname, '..', 'android');
  if (fs.existsSync(androidDir)) {
    const localPropsPath = path.join(androidDir, 'local.properties');
    const lines = [];

    // Preserve sdk.dir if ANDROID_HOME is set
    const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
    if (androidHome) {
      // Gradle expects forward slashes even on Windows
      lines.push(`sdk.dir=${androidHome.replace(/\\/g, '/')}`);
    }

    lines.push(`org.gradle.java.home=${javaHome.replace(/\\/g, '/')}`);
    lines.push('');

    fs.writeFileSync(localPropsPath, lines.join('\n'), 'utf8');
  }
}

module.exports = { getRequiredJavaVersion, resolveJavaHome, ensureJavaHome };
