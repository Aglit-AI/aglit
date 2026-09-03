/// <reference types="jest" />

const {
  rewriteRootServedRemoteAccessHtml,
} = require('../../../scripts/remote-access-html-rewrite.cjs') as {
  rewriteRootServedRemoteAccessHtml: (html: string) => string;
};

describe('remote access HTML rewriting', () => {
  it('keeps chunks under remote-access while rooting singleton branding assets', () => {
    const builtHtml = [
      '<script src="./assets/app-hash.js"></script>',
      '<link rel="icon" href="./favicon.png">',
      "<style>.startup{mask-image:url('logo-icon.png')}</style>",
      '<img src="./logo-icon-white.png">',
    ].join('\n');

    expect(rewriteRootServedRemoteAccessHtml(builtHtml)).toBe(
      [
        '<script src="/remote-access/assets/app-hash.js"></script>',
        '<link rel="icon" href="/favicon.png">',
        "<style>.startup{mask-image:url('/logo-icon.png')}</style>",
        '<img src="/logo-icon-white.png">',
      ].join('\n')
    );
  });

  it('is idempotent for already rooted singleton assets', () => {
    const html = '<img src="/logo-icon.png"><link rel="icon" href="/favicon.png">';
    expect(rewriteRootServedRemoteAccessHtml(rewriteRootServedRemoteAccessHtml(html))).toBe(html);
  });
});