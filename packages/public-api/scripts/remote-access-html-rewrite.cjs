const REMOTE_ACCESS_PAGE_PREFIX = '/remote-access';

const rewriteRootServedRemoteAccessHtml = html =>
  html
    .replace(/(["'])\.\/assets\//g, `$1${REMOTE_ACCESS_PAGE_PREFIX}/assets/`)
    .replace(/(["'])\/assets\//g, `$1${REMOTE_ACCESS_PAGE_PREFIX}/assets/`)
    .replace(
      /(["'(])(?:\.\/)?(favicon\.png|logo(?:-icon(?:-white)?)?\.png)(?=["')])/g,
      '$1/$2'
    );

module.exports = {
  rewriteRootServedRemoteAccessHtml,
};