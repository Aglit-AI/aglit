// Each native build embeds its public environment in the app config. Web-hosted
// JavaScript updates are exported without one and read the installed build's values.
const aglitPublicEnv = Object.fromEntries(Object.entries(process.env)
  .filter(([key, value]) => key.startsWith('EXPO_PUBLIC_') && typeof value === 'string')
  .sort(([left], [right]) => left.localeCompare(right)));

module.exports = (context) => {
  const config = { ...context.config, extra: { ...context.config.extra, aglitPublicEnv } };
  const source = process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT ?? process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT;
  const version = process.env.ORG_GRADLE_PROJECT_ANDROID_VERSION_NAME;
  const build = process.env.ORG_GRADLE_PROJECT_ANDROID_VERSION_CODE;

  if (!source || (version === undefined && build === undefined)) return config;
  const versionCode = Number(build);
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '') ||
      !/^[1-9]\d{0,9}$/.test(build ?? '') || versionCode > 2100000000) {
    throw new Error('Invalid admitted Android Expo build identity');
  }

  return { ...config, version, android: { ...config.android, versionCode } };
};
