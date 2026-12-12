import { requestText } from './requests';

const hats = ['Cap', 'Crown', 'Headphones'] as const;
const faces = ['Smile', 'Shades', 'Wink'] as const;
const colors = {Peach: '#ff9c62', Mint: '#44c5a1', Sky: '#67a7ff', Lilac: '#ab7cff'};
export type Character = {hat: typeof hats[number]; face: typeof faces[number]; color: keyof typeof colors};
export const originalCharacter: Character = {hat: 'Cap', face: 'Smile', color: 'Peach'};

export function characterPhrases({hat, face, color}: Character) {
  return [
    hat === 'Cap' ? 'Give it a crown' : hat === 'Crown' ? 'Add headphones' : 'Add a cap',
    face === 'Smile' ? 'Add sunglasses' : face === 'Shades' ? 'Make it wink' : 'Make it smile',
    color === 'Peach' ? 'Make it mint' : color === 'Mint' ? 'Make it blue' : 'Make it peach',
    'Reset character',
  ];
}

export function changeCharacter(current: Character, input: string): Character | undefined {
  const request = requestText(input).toLowerCase()
    .replace(/\b(?:(?:my|the|this|your) )?(?:character|robot|avatar|bot|him|her)\b/g, 'it');
  if (/^reset(?: it| everything)?$/.test(request)) return originalCharacter;
  if (/^(?:remove|take off) (?:the |its )?(?:shades|sunglasses)$/.test(request)) return {...current, face: 'Smile'};
  const item = request.replace(/^(?:(?:give|make|paint|turn|dress|change|set|color|add|put|use|wear)(?: it)?(?:s? (?:color|hat|face))?(?: to| in| wear| on)? )?(?:a |some |the )?/, '')
    .replace(/ on it$/, '');
  switch (item) {
    case 'crown': return {...current, hat: 'Crown'};
    case 'cap': case 'hat': return {...current, hat: 'Cap'};
    case 'headphones': return {...current, hat: 'Headphones'};
    case 'shades': case 'sunglasses': return {...current, face: 'Shades'};
    case 'wink': return {...current, face: 'Wink'};
    case 'smile': return {...current, face: 'Smile'};
    case 'mint': case 'mint green': case 'green': return {...current, color: 'Mint'};
    case 'sky': case 'sky blue': case 'blue': return {...current, color: 'Sky'};
    case 'purple': case 'lilac': case 'violet': return {...current, color: 'Lilac'};
    case 'peach': case 'orange': return {...current, color: 'Peach'};
  }
}

export function characterKey({hat, face, color}: Character) {
  return [hat, face, color].join(' ');
}

export function parseCharacter(key: string): Character | undefined {
  const parts = key.split(' ');
  const hat = hats.find(value => value === parts[0]);
  const face = faces.find(value => value === parts[1]);
  const color = parts[2];
  if (parts.length === 3 && hat && face && (color === 'Mint' || color === 'Peach' || color === 'Sky' || color === 'Lilac')) {
    return {hat, face, color};
  }
}

export function DemoCharacter({character, height = '100%'}: {character: Character; height?: string}) {
  const {hat, face, color} = character;
  const accent = colors[color];
  const backdrop = {Peach: '#ffdebe', Mint: '#b3f7da', Sky: '#bfdeff', Lilac: '#e4d4ff'}[color];
  const ink = '#192038';
  return <svg viewBox="0 0 340 290" role="img" aria-label={characterKey(character)}
    style={{width: '100%', height, background: backdrop, display: 'block'}}>
    <g stroke={ink} strokeWidth="6" strokeLinejoin="round" strokeLinecap="round" fill={accent}>
      <circle cx="170" cy="148" r="126" fill="#fff8" stroke="none"/>
      <path d="M91 263Q96 213 170 212Q244 213 249 263" />
      <rect x="46" y="132" width="248" height="57" rx="24"/>
      <rect x="62" y="78" width="216" height="156" rx="53" fill="#fffafa"/>
      <rect x="83" y="123" width="174" height="89" rx="37" fill={ink}/>
      {face === 'Shades' ? <g stroke="#79f5eb" fill="none">
        <path d="M98 144H242M103 144Q129 209 161 144M179 144Q211 209 237 144"/>
      </g> : <g stroke="#79f5eb" strokeWidth="12">
        <path d="M130 148v16"/><path d={face === 'Wink' ? 'M198 158q12-10 22 0' : 'M210 148v16'}/>
      </g>}
      <path d="M154 183Q170 202 186 183" stroke="#fff" fill="none"/>
      {hat === 'Crown' ? <path fill="#ffcf35" d="M106 96L93 36 137 59 169 17 204 59 247 36 234 96Z"/> :
        hat === 'Cap' ? <g>
          <path d="M73 98Q75 27 168 27Q252 27 265 97Z"/>
          <path d="M130 95H268Q334 103 278 114H136Q104 107 130 95Z"/>
          <path d="M148 72L169 51 190 72" stroke="white"/>
        </g> : <g fill="none">
          <path strokeWidth="16" d="M52 156Q42 37 170 37Q298 37 288 156"/>
          <path stroke={accent} strokeWidth="24" d="M50 144v36M290 144v36"/>
        </g>}
      <path d="M28 62v24M16 74h24M308 204v30M293 219h30" strokeWidth="5"/>
    </g>
  </svg>;
}
