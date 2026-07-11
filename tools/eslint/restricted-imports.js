const privatePackageImportPatterns = [
  {
    group: [
      '@*/*/dist/**',
      '**/node_modules/**/dist/**',
      '**/packages/sdk/dist/**',
      '**/dist/src/**/*.js',
    ],
    message: 'Import the public package entrypoint instead of compiled dist internals.',
  },
  {
    group: ['react-native-webview/lib/**'],
    message: 'Use the public react-native-webview exports instead of lib internals.',
  },
];

const restrictedImportRules = {
  'no-restricted-imports': [
    'error',
    {
      patterns: privatePackageImportPatterns,
    },
  ],
  'no-restricted-modules': [
    'error',
    {
      patterns: privatePackageImportPatterns.flatMap(pattern => pattern.group),
    },
  ],
};

module.exports = {
  privatePackageImportPatterns,
  restrictedImportRules,
};
