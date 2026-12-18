#!/usr/bin/env node
// Tell IndexNow search engines (Bing, Yandex, Seznam, Naver) that aglit.ai pages changed.
// Run after a Production web deploy: node scripts/seo/indexnow-ping.mjs [url ...]
// With no URLs it submits every page in https://aglit.ai/sitemap.xml plus llms.txt.
// The key file lives at packages/web-app/public/<key>.txt and must be live first.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const host = 'aglit.ai';
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/web-app/public');
const keyFile = fs.readdirSync(publicDir).find((name) => /^[0-9a-f]{32}\.txt$/.test(name));
if (!keyFile) throw new Error(`No IndexNow key file in ${publicDir}`);
const key = keyFile.slice(0, -4);
const keyLocation = `https://${host}/${keyFile}`;

const live = await fetch(keyLocation);
if (!live.ok || (await live.text()).trim() !== key) {
  console.error(`IndexNow key is not live at ${keyLocation} (status ${live.status}); deploy the web app first.`);
  process.exit(1);
}

let urlList = process.argv.slice(2);
if (urlList.length === 0) {
  const sitemap = await (await fetch(`https://${host}/sitemap.xml`)).text();
  urlList = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  urlList.push(`https://${host}/llms.txt`);
}

const response = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host, key, keyLocation, urlList }),
});
const body = await response.text();
if (!response.ok) {
  console.error(`IndexNow rejected ${urlList.length} URLs: status ${response.status} ${body}`);
  process.exit(1);
}
console.log(`IndexNow accepted ${urlList.length} URLs (status ${response.status}).`);
