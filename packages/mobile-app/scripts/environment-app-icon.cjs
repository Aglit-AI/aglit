'use strict';

const badges = {
  dev: { label: 'DEV', fill: '#1e293b' },
  staging: { label: 'STAGING', fill: '#92400e' },
};

async function environmentAppIcon(sharp, input, environment) {
  if (!Object.hasOwn(badges, environment)) throw new Error('Expected Dev or Staging icon environment');
  const { label, fill } = badges[environment];
  const badge = Buffer.from(`<svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg">
    <rect x="152" y="790" width="720" height="152" rx="44" fill="${fill}"/>
    <text x="512" y="898" font-family="Helvetica,Arial,sans-serif"
      font-weight="bold" font-size="112" text-anchor="middle" fill="#fff">${label}</text>
  </svg>`);
  return sharp(input).resize(1024, 1024).composite([{ input: badge }]).png().toBuffer();
}

function adaptiveLauncherIcon(sharp, icon, size) {
  // Keep the artwork and label inside the circular adaptive launcher mask.
  const margin = Math.round(size * 0.22);
  return sharp(icon).resize(size - 2 * margin).extend({
    top: margin, bottom: margin, left: margin, right: margin, background: '#ffffff',
  });
}

module.exports = { environmentAppIcon, adaptiveLauncherIcon };
