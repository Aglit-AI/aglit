/** Stable per-computer palettes for the existing landscape wallpaper. */
const palettes = [
  ['#24485e', '#e5c29b', '#3a6877', '#1d485d', '#143448'],
  ['#514560', '#f1c4ad', '#82718c', '#5d4c70', '#342c46'],
  ['#37544d', '#eed9a0', '#6e8c72', '#3d685a', '#203f38'],
  ['#6a4950', '#f4cfac', '#ac7e80', '#805b6c', '#4b3449'],
  ['#344c73', '#f3d0ab', '#667fa3', '#415e87', '#253a5b'],
  ['#66523b', '#f4dfac', '#a68f65', '#7c704e', '#49462f'],
] as const;
function color(hue: number, saturation: number, lightness: number) {
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation, h = hue / 60;
  const x = c * (1 - Math.abs(h % 2 - 1)), m = lightness - c / 2;
  const rgb = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return '#' + rgb.map(value => Math.round((value + m) * 255).toString(16).padStart(2, '0')).join('');
}
export function computerAppearance(identity: string, variant?: number) {
  let hash = 0;
  for (const character of identity) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  const index = variant ?? hash % palettes.length;
  const hue = (index * 137.508) % 360;
  const [sky, sun, far, near, foreground] = index < palettes.length ? palettes[index] : [color(hue, .32, .29), color((hue + 155) % 360, .60, .78), color(hue, .27, .48), color(hue, .35, .34), color(hue, .40, .20)];
  return { sky, sun, far, near, foreground };
}
