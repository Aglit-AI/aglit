module.exports = ({ config }) => {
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
