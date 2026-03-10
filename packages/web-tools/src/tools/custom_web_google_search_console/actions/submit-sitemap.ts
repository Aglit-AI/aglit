type SubmitSitemap = () => Promise<unknown>;

export const runSubmitSitemapAction = async (submitSitemap: SubmitSitemap) => submitSitemap();
