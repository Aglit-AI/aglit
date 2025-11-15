// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

export const stripAnsi = (value: string): string => value.replace(ANSI_REGEX, '');
