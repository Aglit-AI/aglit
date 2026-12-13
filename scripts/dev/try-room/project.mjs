// The room carries typed values, never executable HTML, shell input or chat history.
export const initial = {
  Headline: 'Tidepool Festival', Details: 'Two days of music by the sea', Lineup: 'Amber Tide · Mira Sol · Slow Coast',
  Theme: 'Sunset', Headwear: 'Cap', Face: 'Smile', Color: 'Peach',
  Tickets: '100', Price: '35', Venue: '260', Sound: '420',
};
export const fields = Object.keys(initial);
export const choices = {
  Theme: ['Sunset', 'Ocean', 'Lilac'], Headwear: ['Cap', 'Crown', 'Headphones'],
  Face: ['Smile', 'Wink', 'Shades'], Color: ['Peach', 'Mint', 'Sky', 'Lilac'],
};
const numbers = new Set(['Tickets', 'Price', 'Venue', 'Sound']);

export function valid(field, value) {
  if (!fields.includes(field) || typeof value !== 'string') return false;
  if (choices[field]) return choices[field].includes(value);
  if (numbers.has(field)) return /^(0|[1-9]\d{0,4})$/.test(value);
  return value.length <= (field === 'Headline' ? 32 : 68) && /^[\p{L}\p{N}][\p{L}\p{N}\p{M} .,!’'&·:?-]*$/u.test(value);
}

export function context(data) {
  return fields.map(key => key + ' = ' + data[key] +
    (choices[key] ? ' (options ' + choices[key].join(', ') + ')' : numbers.has(key) ? ' (whole number)' : ''))
    .concat('Revenue = $' + data.Tickets * data.Price, 'Net = $' + net(data)).join('\n');
}

export function net(data) {
  return data.Tickets * data.Price - data.Venue - data.Sound;
}

export function fileName(field) {
  if (numbers.has(field)) return 'budget.csv';
  return ['Headwear','Face','Color'].includes(field) ? 'avatar.json' : 'index.html';
}

export function documents(data) {
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return {
    'index.html': [
      '<main class="' + data.Theme.toLowerCase() + '">',
      '  <h1>' + escape(data.Headline) + '</h1>',
      '  <p>' + escape(data.Details) + '</p>',
      '  <strong>' + escape(data.Lineup) + '</strong>',
      '</main>','',
    ].join('\n'),
    'avatar.json': JSON.stringify({headwear: data.Headwear, face: data.Face, color: data.Color}, null, 2) + '\n',
    'budget.csv': 'tickets,price,venue,sound,net\n' + [data.Tickets,data.Price,data.Venue,data.Sound,net(data)].join(',') + '\n',
  };
}
export const commands = ['ls','pwd','cat index.html','cat avatar.json','cat budget.csv','head budget.csv','wc -c index.html'];
