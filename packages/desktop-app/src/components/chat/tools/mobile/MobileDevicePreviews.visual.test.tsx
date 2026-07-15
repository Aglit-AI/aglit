import { describe, expect, it, jest } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { MobileDeviceRequest, MobileDeviceResponse } from './MobileDevicePreviews';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (paths: Array<string | null | undefined>) => paths.find(Boolean) ?? null,
  SecureImage: ({ src, alt, className }: Record<string, string>) => (
    <img src={src} alt={alt} className={className} />
  ),
}));

const renderPreview = (element: ReactElement) => renderToStaticMarkup(element);

describe('mobile device preview visual proof', () => {
  it('renders polished iPhone and Android request and response cards', async () => {
    const outputDir = path.resolve(process.cwd(), 'test-results/jest');
    const htmlPath = path.join(outputDir, 'mobile-device-previews.html');
    const screenshotPath = path.join(outputDir, 'mobile-device-previews.png');
    const runnerPath = path.join(outputDir, 'mobile-device-previews.runner.cjs');
    await fs.promises.mkdir(outputDir, { recursive: true });

    const proofImage =
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844">
        <rect width="390" height="844" rx="44" fill="#f8fafc"/>
        <rect x="130" y="18" width="130" height="30" rx="15" fill="#0f172a"/>
        <text x="28" y="92" font-family="system-ui" font-size="18" font-weight="700" fill="#0f172a">Aglit Mobile</text>
        <rect x="24" y="126" width="342" height="154" rx="22" fill="#e0f2fe"/>
        <text x="48" y="174" font-family="system-ui" font-size="15" font-weight="700" fill="#0369a1">Connected iPhone</text>
        <text x="48" y="206" font-family="system-ui" font-size="13" fill="#334155">Device tools are ready.</text>
      </svg>`);

    const cards = renderPreview(
      <div className="gallery">
        <article className="card">
          <div className="eyebrow">IPHONE REQUEST</div>
          <MobileDeviceRequest
            platform="ios"
            args={{
              action: 'tap',
              bundleId: 'ai.aglit.mobile',
              x: 856,
              y: 100,
              selector: 'Account',
              x_aglit_ai_tool_reason: 'Open the mobile account panel',
            }}
          />
        </article>
        <article className="card">
          <div className="eyebrow">IPHONE RESPONSE</div>
          <MobileDeviceResponse
            platform="ios"
            args={{ action: 'screenshot' }}
            result={{
              success: true,
              outputPath: proofImage,
              status: { state: 'connected' },
              visualChangeDetected: true,
            }}
          />
        </article>
        <article className="card">
          <div className="eyebrow">ANDROID REQUEST</div>
          <MobileDeviceRequest
            platform="android"
            args={{
              action: 'launch',
              packageName: 'ai.aglit.mobile',
              activity: '.MainActivity',
              url: 'aglit-ai://session/root-agent/example',
              x_aglit_ai_tool_reason: 'Open the requested chat on Android',
            }}
          />
        </article>
        <article className="card">
          <div className="eyebrow">ANDROID RESPONSE</div>
          <MobileDeviceResponse
            platform="android"
            args={{ action: 'swipe', startX: 200, startY: 680, endX: 200, endY: 240 }}
            result={{ success: true, serial: 'emulator-5554', visualChangeDetected: true }}
          />
        </article>
      </div>
    );

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Mobile previews</title>
      <style>
        *{box-sizing:border-box}body{margin:0;padding:40px;background:radial-gradient(circle at top,#172554,#020617 52%);color:#e2e8f0;font-family:Inter,ui-sans-serif,system-ui}
        main{max-width:1080px;margin:0 auto}h1{margin:0;font-size:30px;letter-spacing:-.03em}p{margin:8px 0 28px;color:#94a3b8}.gallery{display:grid;grid-template-columns:1fr 1fr;gap:20px}
        .card{min-height:190px;padding:20px;border:1px solid rgba(100,116,139,.45);border-radius:20px;background:rgba(15,23,42,.94);box-shadow:0 24px 54px rgba(0,0,0,.28)}.eyebrow{margin-bottom:12px;color:#64748b;font-size:10px;font-weight:700;letter-spacing:.18em}
        .space-y-2>*+*{margin-top:8px}.space-y-0\\.5>*+*{margin-top:2px}.flex{display:flex}.items-center{align-items:center}.justify-center{justify-content:center}.gap-2{gap:8px}.grid{display:grid}.grid-cols-\\[90px_minmax\\(0\\,1fr\\)\\]{grid-template-columns:90px minmax(0,1fr)}.gap-x-2{column-gap:8px}.gap-y-1{row-gap:4px}.contents{display:contents}
        .text-right{text-align:right}.text-xs{font-size:12px}.text-\\[10px\\]{font-size:10px}.font-medium{font-weight:600}.font-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}.italic{font-style:italic}.break-words{overflow-wrap:anywhere}
        .text-slate-500{color:#64748b}.text-slate-400{color:#94a3b8}.text-slate-300{color:#cbd5e1}.text-sky-300{color:#7dd3fc}.text-emerald-300{color:#6ee7b7}.text-rose-300{color:#fda4af}.bg-sky-500\\/10{background:rgba(14,165,233,.12)}
        .h-7{height:28px}.w-7{width:28px}.rounded-lg{border-radius:10px}.rounded-xl{border-radius:14px}.overflow-hidden{overflow:hidden}.border{border-width:1px}.border-slate-700\\/60{border-color:rgba(51,65,85,.6)}.bg-slate-950{background:#020617}.w-full{width:100%}.object-contain{object-fit:contain}.max-h-\\[220px\\]{max-height:220px}img{display:block;margin-top:10px}
      </style></head><body><main><h1>Mobile tool previews</h1><p>Native request and response rendering for iPhone and Android actions.</p>${cards}</main></body></html>`;
    await fs.promises.writeFile(htmlPath, html, 'utf8');

    const runner = `const fs=require('node:fs');const{pathToFileURL}=require('node:url');const{chromium}=require('playwright');
      (async()=>{const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});try{const page=await browser.newPage({viewport:{width:1180,height:1000},deviceScaleFactor:1});await page.goto(pathToFileURL(process.argv[2]).toString(),{waitUntil:'load'});await page.screenshot({path:process.argv[3],fullPage:true});}finally{await browser.close();}})().catch(error=>{console.error(error);process.exit(1)});`;
    await fs.promises.writeFile(runnerPath, runner, 'utf8');
    const child = spawnSync(process.execPath, [runnerPath, htmlPath, screenshotPath], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(child.status).toBe(0);
    expect(fs.existsSync(screenshotPath)).toBe(true);
    expect((await fs.promises.stat(screenshotPath)).size).toBeGreaterThan(0);
  }, 60000);
});