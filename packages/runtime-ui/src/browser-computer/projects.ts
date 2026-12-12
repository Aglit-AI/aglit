import { characterKey, originalCharacter, parseCharacter, changeCharacter, characterPhrases } from './Character';
import { requestText } from './requests';

export const defaults = { title: 'Solar Sound', palette: 'Sunset', character: characterKey(originalCharacter), tickets: '120' };
export type Field = keyof typeof defaults;
export const fields: Field[] = ['title', 'palette', 'character', 'tickets'];
export const labels = {title: 'Festival website', character: 'Character designer', tickets: 'Ticket budget'};
export type Project = keyof typeof labels;
export const projects: Project[] = ['title', 'character', 'tickets'];
export const revenue = (tickets: string) => '$' + (Number(tickets) * 40).toLocaleString('en-US');

export function valid(field: Field, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  switch (field) {
    case 'character': return Boolean(parseCharacter(value));
    case 'palette': return value === 'Ocean' || value === 'Sunset' || value === 'Lilac';
    case 'tickets': return /^[1-9][0-9]{0,3}$/.test(value);
    case 'title': return /^[\p{L}\p{N}][\p{L}\p{N} !’'&.-]{0,26}$/u.test(value);
  }
}

export function phrasesFor(project: Project, data: typeof defaults) {
  switch (project) {
    case 'character': return characterPhrases(parseCharacter(data.character) ?? originalCharacter);
    case 'title': return [data.title === 'Night Waves' ? 'Rename it to Solar Sound' : 'Rename it to Night Waves',
      data.palette === 'Ocean' ? 'Use Sunset colors' : 'Use Ocean colors', 'Make it purple', 'Call it Golden Hour', 'Reset website'];
    case 'tickets': return ['250', '120', '400', '75', '500'].filter(n => n !== data.tickets).map(n => 'Set tickets to ' + n);
  }
}

export function projectSummary(project: Project, data: typeof defaults) {
  switch (project) {
    case 'character': return data.character.split(' ').join(' · ');
    case 'title': return data.title + ' · ' + data.palette;
    case 'tickets': return data.tickets + ' tickets × $40 = ' + revenue(data.tickets);
  }
}

export function projectEdit(project: Project, data: typeof defaults, input: string): Partial<typeof defaults> | undefined {
  const text = requestText(input);
  if (project === 'character') {
    const robot = changeCharacter(parseCharacter(data.character) ?? originalCharacter, input);
    if (robot) return {character: characterKey(robot)};
  } else if (project === 'tickets') {
    if (/^reset(?: budget| tickets)?$/i.test(text)) return {tickets: defaults.tickets};
    const tickets = /^(?:(?:set|change|update|sell|make|use) )?(?:(?:the )?(?:number of )?(?:tickets|ticket sales|ticket count|quantity|it) (?:to )?)?(\d+)(?: tickets)?$/i.exec(text)?.[1];
    if (valid('tickets', tickets)) return {tickets};
  } else {
    if (/^reset(?: website| site)?$/i.test(text)) return {title: defaults.title, palette: defaults.palette};
    const palette = /^(?:(?:use|switch to|make it|change (?:the )?(?:theme|colors|palette) to) )?(ocean|blue|sunset|orange|purple|lilac|violet)(?: colors| theme| palette)?$/i.exec(text)?.[1];
    if (palette) return {palette: /ocean|blue/i.test(palette) ? 'Ocean' : /purple|violet|lilac/i.test(palette) ? 'Lilac' : 'Sunset'};
    const title = /^(?:(?:rename|call|name|change|set) (?:(?:the )?(?:it|festival|title|name|site|website|page|headline) )?(?:to )?|title )["“]?(.+?)["”]?$/i.exec(text)?.[1];
    if (valid('title', title)) return {title};
  }
}

export function guidance(project: Project, input: string, data: typeof defaults) {
  if (/^(?:what|how (?:many|much)|show|status|total|revenue)\b/i.test(requestText(input))) {
    return 'Current preview · ' + projectSummary(project, data);
  }
  const help = {
    character: 'I can change the hat, expression or color. Try “Add sunglasses”.',
    tickets: 'I can set ticket sales from 1 to 9,999 at $40 each. Try “Sell 250 tickets”.',
    title: 'I can rename the festival or use Ocean, Sunset or Lilac colors. Try “Call it Moon Fest”.',
  };
  return help[project];
}
