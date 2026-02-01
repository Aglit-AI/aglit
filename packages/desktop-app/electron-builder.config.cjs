const baseConfig = require('./package.json').build || {};

const config = {
  ...baseConfig,
  win: {
    ...(baseConfig.win || {}),
  },
};

if (Array.isArray(config.asarUnpack)) {
  if (!config.asarUnpack.includes('dist-electron/desktop-app/native/**')) {
    config.asarUnpack = [...config.asarUnpack, 'dist-electron/desktop-app/native/**'];
  }
}

if (Array.isArray(config.files) && process.platform === 'win32') {
  config.files = config.files.filter(
    pattern => pattern !== '!node_modules/**/onnxruntime-node/bin/napi-v3/win32/**'
  );
}

// GCP Cloud KMS signing (takes priority)
const gcpKmsKeyUri = process.env.GCP_KMS_KEY_URI;
const gcpSigningCertPath = process.env.GCP_SIGNING_CERT_PATH;

if (gcpKmsKeyUri && gcpSigningCertPath) {
  // Use custom GCP signing script
  config.win.sign = './scripts/gcp-sign-windows.js';
  console.log('[electron-builder] Using GCP Cloud KMS for Windows code signing');
} else {
  // Fall back to local certificate store signing
  const winCertSubject =
    process.env.WIN_CERT_SUBJECT ||
    process.env.WIN_CERTIFICATE_SUBJECT ||
    process.env.AGLIT_WIN_CERT_SUBJECT;
  const winCertSha1 =
    process.env.WIN_CERT_SHA1 ||
    process.env.WIN_CERTIFICATE_SHA1 ||
    process.env.AGLIT_WIN_CERT_SHA1;

  if (winCertSubject) {
    config.win.certificateSubjectName = winCertSubject;
  }

  if (winCertSha1) {
    config.win.certificateSha1 = winCertSha1;
  }
}

module.exports = config;
