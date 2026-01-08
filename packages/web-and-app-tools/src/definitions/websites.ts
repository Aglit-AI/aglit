export type WebsiteDefinition = {
  id: string;
  name: string;
  website: string;
  baseUrl?: string;
  category: string;
};

export const WEBSITE_DEFINITIONS: WebsiteDefinition[] = [
  // Search & Portals
  { id: 'google', name: 'Google', website: 'google.com', baseUrl: 'https://google.com', category: 'Search' },
  { id: 'baidu', name: 'Baidu', website: 'baidu.com', baseUrl: 'https://baidu.com', category: 'Search' },
  { id: 'bing', name: 'Bing', website: 'bing.com', baseUrl: 'https://bing.com', category: 'Search' },
  { id: 'yahoo', name: 'Yahoo', website: 'yahoo.com', baseUrl: 'https://yahoo.com', category: 'Search' },
  { id: 'yandex', name: 'Yandex', website: 'yandex.com', baseUrl: 'https://yandex.com', category: 'Search' },

  // Social Media & Communities
  { id: 'youtube', name: 'YouTube', website: 'youtube.com', baseUrl: 'https://youtube.com', category: 'Social' },
  { id: 'facebook', name: 'Facebook', website: 'facebook.com', baseUrl: 'https://facebook.com', category: 'Social' },
  { id: 'instagram', name: 'Instagram', website: 'instagram.com', baseUrl: 'https://instagram.com', category: 'Social' },
  { id: 'x', name: 'X', website: 'x.com', baseUrl: 'https://x.com', category: 'Social' },
  { id: 'tiktok', name: 'TikTok', website: 'tiktok.com', baseUrl: 'https://tiktok.com', category: 'Social' },
  { id: 'reddit', name: 'Reddit', website: 'reddit.com', baseUrl: 'https://reddit.com', category: 'Social' },
  { id: 'linkedin', name: 'LinkedIn', website: 'linkedin.com', baseUrl: 'https://linkedin.com', category: 'Social' },
  { id: 'pinterest', name: 'Pinterest', website: 'pinterest.com', baseUrl: 'https://pinterest.com', category: 'Social' },
  { id: 'weibo', name: 'Weibo', website: 'weibo.com', baseUrl: 'https://weibo.com', category: 'Social' },
  { id: 'discord', name: 'Discord', website: 'discord.com', baseUrl: 'https://discord.com', category: 'Social' },

  // E-commerce & Marketplaces
  { id: 'amazon', name: 'Amazon', website: 'amazon.com', baseUrl: 'https://amazon.com', category: 'Commerce' },
  { id: 'taobao', name: 'Taobao', website: 'taobao.com', baseUrl: 'https://taobao.com', category: 'Commerce' },
  { id: 'tmall', name: 'Tmall', website: 'tmall.com', baseUrl: 'https://tmall.com', category: 'Commerce' },
  { id: 'jd_com', name: 'JD.com', website: 'jd.com', baseUrl: 'https://jd.com', category: 'Commerce' },
  { id: 'ebay', name: 'eBay', website: 'ebay.com', baseUrl: 'https://ebay.com', category: 'Commerce' },
  { id: 'aliexpress', name: 'AliExpress', website: 'aliexpress.com', baseUrl: 'https://aliexpress.com', category: 'Commerce' },
  { id: 'etsy', name: 'Etsy', website: 'etsy.com', baseUrl: 'https://etsy.com', category: 'Commerce' },
  { id: 'walmart', name: 'Walmart', website: 'walmart.com', baseUrl: 'https://walmart.com', category: 'Commerce' },

  // Media, Knowledge & Utilities
  { id: 'wikipedia', name: 'Wikipedia', website: 'wikipedia.org', baseUrl: 'https://wikipedia.org', category: 'Media' },
  { id: 'bbc', name: 'BBC', website: 'bbc.com', baseUrl: 'https://bbc.com', category: 'Media' },
  { id: 'cnn', name: 'CNN', website: 'cnn.com', baseUrl: 'https://cnn.com', category: 'Media' },
  { id: 'nytimes', name: 'The New York Times', website: 'nytimes.com', baseUrl: 'https://nytimes.com', category: 'Media' },
  { id: 'foxnews', name: 'Fox News', website: 'foxnews.com', baseUrl: 'https://foxnews.com', category: 'Media' },
  { id: 'weather_com', name: 'Weather.com', website: 'weather.com', baseUrl: 'https://weather.com', category: 'Media' },

  // Tech, Tools & Software
  { id: 'microsoft', name: 'Microsoft', website: 'microsoft.com', baseUrl: 'https://microsoft.com', category: 'Tech' },
  { id: 'apple', name: 'Apple', website: 'apple.com', baseUrl: 'https://apple.com', category: 'Tech' },
  { id: 'github', name: 'GitHub', website: 'github.com', baseUrl: 'https://github.com', category: 'Tech' },
  { id: 'stack_overflow', name: 'Stack Overflow', website: 'stackoverflow.com', baseUrl: 'https://stackoverflow.com', category: 'Tech' },
  { id: 'adobe', name: 'Adobe', website: 'adobe.com', baseUrl: 'https://adobe.com', category: 'Tech' },
  { id: 'dropbox', name: 'Dropbox', website: 'dropbox.com', baseUrl: 'https://dropbox.com', category: 'Tech' },
  { id: 'zoom', name: 'Zoom', website: 'zoom.us', baseUrl: 'https://zoom.us', category: 'Tech' },

  // Streaming & Entertainment
  { id: 'netflix', name: 'Netflix', website: 'netflix.com', baseUrl: 'https://netflix.com', category: 'Streaming' },
  { id: 'spotify', name: 'Spotify', website: 'spotify.com', baseUrl: 'https://spotify.com', category: 'Streaming' },
  { id: 'twitch', name: 'Twitch', website: 'twitch.tv', baseUrl: 'https://twitch.tv', category: 'Streaming' },
  { id: 'hulu', name: 'Hulu', website: 'hulu.com', baseUrl: 'https://hulu.com', category: 'Streaming' },

  // AI, Forums & Misc.
  { id: 'openai', name: 'OpenAI', website: 'openai.com', baseUrl: 'https://openai.com', category: 'AI' },
  { id: 'quora', name: 'Quora', website: 'quora.com', baseUrl: 'https://quora.com', category: 'Forums' },
  { id: 'medium', name: 'Medium', website: 'medium.com', baseUrl: 'https://medium.com', category: 'Forums' },
  { id: 'imdb', name: 'IMDB', website: 'imdb.com', baseUrl: 'https://imdb.com', category: 'Entertainment' },
  { id: 'canva', name: 'Canva', website: 'canva.com', baseUrl: 'https://canva.com', category: 'Tech' },
  { id: 'paypal', name: 'PayPal', website: 'paypal.com', baseUrl: 'https://paypal.com', category: 'Finance' },
  { id: 'office_com', name: 'Office.com', website: 'office.com', baseUrl: 'https://office.com', category: 'Tech' },
  { id: 'bilibili', name: 'Bilibili', website: 'bilibili.com', baseUrl: 'https://bilibili.com', category: 'Streaming' },
  { id: 'vk', name: 'VK', website: 'vk.com', baseUrl: 'https://vk.com', category: 'Social' },
  { id: 'naver', name: 'Naver', website: 'naver.com', baseUrl: 'https://naver.com', category: 'Search' },

  // Additional requested sites
  { id: 'crunchyroll', name: 'Crunchyroll', website: 'crunchyroll.com', baseUrl: 'https://crunchyroll.com', category: 'Streaming' },
  { id: 'doordash', name: 'DoorDash', website: 'doordash.com', baseUrl: 'https://doordash.com', category: 'Delivery' },
  { id: 'instacart', name: 'Instacart', website: 'instacart.com', baseUrl: 'https://instacart.com', category: 'Delivery' },
];
