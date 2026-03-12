import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runLatestNewsAction } from './latest-news';
import { runGetNewsStoresAction } from './get-news-stores';
import { runGetNewsArticleAction } from './get-news-article';
import { runGetNewsArticlesAction } from './get-news-articles';

export const GENERATED_ACTION_IDS = [
  'open',
  'latest_news',
  'get_news_stores',
  'get_news_article',
  'get_news_articles',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  latest_news: runLatestNewsAction,
  get_news_stores: runGetNewsStoresAction,
  get_news_article: runGetNewsArticleAction,
  get_news_articles: runGetNewsArticlesAction,
};
