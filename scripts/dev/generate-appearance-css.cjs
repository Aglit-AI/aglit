const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const palette = require('../../packages/types/src/appearance-palette.json');
const roles = Object.keys(palette.light);
if (Object.keys(palette.dark).length !== roles.length || roles.some(role => !palette.dark[role])) {
  throw new Error('Both appearance palettes must define the same roles');
}
function declarations(mode, indent) {
  return roles.flatMap(role => {
    const color = palette[mode][role];
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`Invalid ${mode}.${role}`);
    const name = role.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    const rgb = color.slice(1).match(/../g).map(part => parseInt(part, 16)).join(' ');
    return [`${indent}--aglit-color-${name}: ${color};`, `${indent}--aglit-color-${name}-rgb: ${rgb};`];
  }).join('\n');
}
const css = `:root {\n  color-scheme: light dark;\n${declarations('light', '  ')}\n}\n\n@media (prefers-color-scheme: dark) {\n  :root:not(.light) {\n    color-scheme: dark;\n${declarations('dark', '    ')}\n  }\n}\n\n:root.dark {\n  color-scheme: dark;\n${declarations('dark', '  ')}\n}\n`;
const earlyScript = `(function(){var palettes=${JSON.stringify(palette)};var preference='system';try{var saved=localStorage.getItem('aglit:appearance');if(saved==='light'||saved==='dark')preference=saved;}catch(e){}var theme=preference==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):preference;var root=document.documentElement;root.classList.toggle('dark',theme==='dark');root.classList.toggle('light',theme==='light');root.style.colorScheme=theme;var themeColor=document.querySelector('meta[name="theme-color"]');if(themeColor)themeColor.setAttribute('content',palettes[theme].canvas);Object.keys(palettes[theme]).forEach(function(role){var color=palettes[theme][role];var name=role.replace(/[A-Z]/g,function(c){return '-'+c.toLowerCase()});root.style.setProperty('--aglit-color-'+name,color);root.style.setProperty('--appearance-'+name,color);root.style.setProperty('--aglit-color-'+name+'-rgb',color.slice(1).match(/../g).map(function(x){return parseInt(x,16)}).join(' '));});})();`;
// Inline critical palette and preference before any renderer/module fetch. This
// is generated from the same JSON as web and native surfaces, not another theme.
const begin = '<!-- aglit-appearance:generated:start -->';
const end = '<!-- aglit-appearance:generated:end -->';
const block = `${begin}\n<meta name="theme-color" content="${palette.light.canvas}" />\n<style id="aglit-appearance-startup">\n${css}\nhtml, body { background-color: var(--aglit-color-canvas); color: var(--aglit-color-text); }\n</style>\n<script>${earlyScript}</script>\n${end}`;
const outputs = [[path.join(root, 'packages/runtime-ui/src/appearance.generated.css'), css]];
for (const relative of ['packages/desktop-app/index.html', 'packages/desktop-app/public/chat.html', 'packages/web-app/index.html', 'packages/web-app/app.html']) {
  const target = path.join(root, relative);
  const before = fs.readFileSync(target, 'utf8');
  const start = before.indexOf(begin);
  const finish = before.indexOf(end);
  const authored = (start >= 0 && finish >= start
    ? before.slice(0, start).replace(/\n$/, '') + before.slice(finish + end.length)
    : before).replace(/\s*<meta\s+name=["']theme-color["'][^>]*>/gi, '');
  const after = authored.replace(/(<meta\s+charset=[^>]+>)/i, `$1\n${block}`);
  if (after === before && start < 0) throw new Error(`No charset found in ${relative}`);
  outputs.push([target, after]);
}
// Native launch surfaces use the same canvas before the WebView exists.
const iosTarget = path.join(root, 'packages/mobile-app/ios/AglitAI/Images.xcassets/SplashScreenBackground.colorset/Contents.json');
const ios = JSON.parse(fs.readFileSync(iosTarget, 'utf8'));
function iosColor(mode) {
  const [red, green, blue] = palette[mode].canvas.slice(1).match(/../g).map(value => (parseInt(value, 16) / 255).toFixed(9));
  return { color: { components: { alpha: '1.000', red, green, blue }, 'color-space': 'srgb' }, idiom: 'universal',
    ...(mode === 'dark' ? { appearances: [{ appearance: 'luminosity', value: 'dark' }] } : {}) };
}
ios.colors = [iosColor('light'), iosColor('dark')];
outputs.push([iosTarget, JSON.stringify(ios, null, 2) + '\n']);
for (const [mode, dir] of [['light', 'values'], ['dark', 'values-night']]) {
  const target = path.join(root, `packages/mobile-app/android/app/src/main/res/${dir}/colors.xml`);
  let content = fs.readFileSync(target, 'utf8');
  for (const name of ['splashscreen_background', 'aglit_canvas']) {
    const entry = `<color name="${name}">${palette[mode].canvas}</color>`;
    const matcher = new RegExp(`<color name="${name}">[^<]*<\\/color>`);
    content = matcher.test(content) ? content.replace(matcher, entry) : content.replace('</resources>', `  ${entry}\n</resources>`);
  }
  outputs.push([target, content]);
}
// The website allows inline scripts by hash only. Keep the generated startup
// script's hash in its policy, or browsers block it and the theme is applied late.
{
  const target = path.join(root, 'packages/web-app/public/_headers');
  const hash = `sha256-${require('node:crypto').createHash('sha256').update(earlyScript).digest('base64')}`;
  const marker = '# aglit-appearance-script: ';
  let headers = fs.readFileSync(target, 'utf8');
  const previous = headers.match(/^# aglit-appearance-script: (sha256-[A-Za-z0-9+/=]+)$/m)?.[1];
  if (previous) headers = headers.split(previous).join(hash);
  else {
    if (!headers.includes(`'${hash}'`)) headers = headers.replace(/^(\s*Content-Security-Policy:.*?script-src 'self')/gm, `$1 '${hash}'`);
    headers = `${marker}${hash}\n${headers}`;
  }
  outputs.push([target, headers]);
}
for (const [target, content] of outputs) {
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(target, 'utf8') !== content) throw new Error(`Regenerate appearance assets: ${path.relative(root, target)}`);
  } else fs.writeFileSync(target, content);
}
