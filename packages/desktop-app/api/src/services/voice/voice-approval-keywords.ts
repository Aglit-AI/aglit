import { normalizeLanguageCode, type PrimaryLanguageCode } from '@aglit-ai/types';

export type ApprovalIntentMatch = {
  approve: boolean;
  reject: boolean;
  approveAll: boolean;
};

type ApprovalKeywordSet = {
  approve: string[];
  approveAll: string[];
  reject: string[];
  rejectPrefixes: string[];
};

const APPROVAL_KEYWORDS: Record<PrimaryLanguageCode, ApprovalKeywordSet> = {
  en: {
    approve: [
      'approve',
      'approved',
      'approval',
      'yes',
      'yeah',
      'yep',
      'sure',
      'ok',
      'okay',
      'proceed',
      'do it',
      'go ahead',
      'a prove',
      'the prove',
      'a proved',
      'prove',
    ],
    approveAll: [
      'approve all',
      'approve everything',
      'approve them all',
      'approve it all',
      'approve all of them',
      'approve all of it',
      'yes to all',
      'approve the rest',
      'approve the remainder',
    ],
    reject: [
      'no',
      'nah',
      'nope',
      'reject',
      'cancel',
      'stop',
      "don't",
      'dont',
      'do not',
      'avoid',
      "don't do it",
      "don't do that",
    ],
    rejectPrefixes: ['no', 'nah', 'nope', 'reject', 'cancel', 'stop', "don't", 'dont', 'do not'],
  },
  es: {
    approve: [
      'si',
      'sí',
      'claro',
      'vale',
      'ok',
      'okay',
      'aprobar',
      'aprueba',
      'aprobado',
      'adelante',
      'hazlo',
      'procede',
    ],
    approveAll: ['aprueba todo', 'aprobar todo', 'sí a todo', 'aprueba el resto'],
    reject: [
      'no',
      'rechazar',
      'rechaza',
      'rechazo',
      'cancela',
      'cancelar',
      'no lo hagas',
      'no hagas eso',
    ],
    rejectPrefixes: ['no', 'rechazar', 'rechaza', 'rechazo', 'cancela', 'cancelar'],
  },
  fr: {
    approve: [
      'oui',
      "daccord",
      "d accord",
      'ok',
      'okay',
      'approuve',
      'approuver',
      'approuvé',
      'vas y',
      'allez y',
      'procede',
    ],
    approveAll: ['approuve tout', 'approuver tout', 'oui a tout', 'approuve le reste'],
    reject: ['non', 'rejeter', 'rejette', 'refuser', 'refuse', 'annule', 'annuler'],
    rejectPrefixes: ['non', 'rejeter', 'rejette', 'refuser', 'refuse', 'annule', 'annuler'],
  },
  de: {
    approve: [
      'ja',
      'ok',
      'okay',
      'einverstanden',
      'zustimmen',
      'zustimme',
      'genehmigen',
      'genehmige',
      'mach es',
      'mach das',
    ],
    approveAll: ['genehmige alles', 'alles genehmigen', 'ja zu allem'],
    reject: ['nein', 'ablehnen', 'lehne ab', 'abbrechen', 'stopp', 'nicht', 'nicht machen'],
    rejectPrefixes: ['nein', 'ablehnen', 'lehne ab', 'abbrechen', 'stopp', 'nicht'],
  },
  it: {
    approve: [
      'si',
      'sì',
      'ok',
      'okay',
      'approva',
      'approvare',
      'approvato',
      'va bene',
      'procedi',
      'fallo',
    ],
    approveAll: ['approva tutto', 'approvare tutto', 'si a tutto', 'approva il resto'],
    reject: ['no', 'rifiuta', 'rifiutare', 'annulla', 'cancella', 'non farlo'],
    rejectPrefixes: ['no', 'rifiuta', 'rifiutare', 'annulla', 'cancella'],
  },
  pt: {
    approve: [
      'sim',
      'ok',
      'okay',
      'aprovar',
      'aprova',
      'aprovado',
      'tudo bem',
      'prosseguir',
      'vai',
    ],
    approveAll: ['aprova tudo', 'aprovar tudo', 'sim a tudo', 'aprova o resto'],
    reject: [
      'nao',
      'não',
      'rejeitar',
      'rejeita',
      'cancelar',
      'cancela',
      'nao faca isso',
      'não faça isso',
    ],
    rejectPrefixes: ['nao', 'não', 'rejeitar', 'rejeita', 'cancelar', 'cancela'],
  },
  ru: {
    approve: [
      'да',
      'ок',
      'хорошо',
      'одобрить',
      'одобряю',
      'одобрено',
      'согласен',
      'согласна',
      'давай',
      'разрешаю',
    ],
    approveAll: ['одобри все', 'одобрить все', 'да ко всему'],
    reject: ['нет', 'отклонить', 'отклоняю', 'отмена', 'отменить', 'отмени', 'не надо', 'не делай'],
    rejectPrefixes: ['нет', 'отклонить', 'отклоняю', 'отмена', 'отменить', 'отмени'],
  },
  pl: {
    approve: [
      'tak',
      'ok',
      'okej',
      'zgadzam sie',
      'zgadzam',
      'zaakceptuj',
      'zaakceptowac',
      'zatwierdz',
      'zatwierdź',
      'zrob to',
    ],
    approveAll: ['zaakceptuj wszystko', 'zaakceptowac wszystko', 'tak dla wszystkiego'],
    reject: ['nie', 'odrzuc', 'odrzuć', 'anuluj', 'anulowac', 'anulować', 'nie rob'],
    rejectPrefixes: ['nie', 'odrzuc', 'odrzuć', 'anuluj', 'anulowac', 'anulować'],
  },
  nl: {
    approve: ['ja', 'ok', 'oke', 'akkoord', 'goedkeuren', 'keur goed', 'doe het', 'ga door'],
    approveAll: ['keur alles goed', 'goedkeuren alles', 'ja op alles'],
    reject: ['nee', 'afwijzen', 'wijs af', 'annuleer', 'stop', 'niet doen'],
    rejectPrefixes: ['nee', 'afwijzen', 'wijs af', 'annuleer', 'stop', 'niet doen'],
  },
  ja: {
    approve: ['はい', 'うん', 'いいよ', '承認', '承認して', '許可', 'オッケー', 'オーケー', '進めて', 'やって'],
    approveAll: ['全部承認', '全部許可', '全部進めて'],
    reject: ['いいえ', 'だめ', 'ダメ', '却下', '拒否', 'やめて', 'キャンセル', 'しないで'],
    rejectPrefixes: ['いいえ', 'だめ', 'ダメ', '却下', '拒否', 'やめて', 'キャンセル', 'しないで'],
  },
  ko: {
    approve: ['네', '응', '좋아', '승인', '승인해', '허가', '오케이', '진행', '해줘'],
    approveAll: ['전부 승인', '모두 승인', '전부 진행'],
    reject: ['아니', '아니요', '안 돼', '안돼', '거절', '취소', '하지 마', '하지마'],
    rejectPrefixes: ['아니', '아니요', '안 돼', '안돼', '거절', '취소', '하지 마', '하지마'],
  },
  zh: {
    approve: ['是', '是的', '好', '可以', '行', '同意', '批准', '通过', '没问题'],
    approveAll: ['全部批准', '全部通过', '全部同意'],
    reject: ['不', '不要', '不行', '拒绝', '否决', '取消', '别'],
    rejectPrefixes: ['不', '不要', '不行', '拒绝', '否决', '取消', '别'],
  },
  yue: {
    approve: ['係', '係呀', '好', '可以', '得', '同意', '批准', '通過', '無問題'],
    approveAll: ['全部批准', '全部通過', '全部同意'],
    reject: ['唔', '唔好', '唔得', '拒絕', '取消', '唔要'],
    rejectPrefixes: ['唔', '唔好', '唔得', '拒絕', '取消', '唔要'],
  },
  hi: {
    approve: ['haan', 'हाँ', 'ha', 'जी', 'ठीक', 'स्वीकृत', 'मंजूर', 'कर दो', 'आगे बढ़ो'],
    approveAll: ['सब मंजूर', 'सब स्वीकृत', 'सबको मंजूरी'],
    reject: ['नहीं', 'na', 'ना', 'मत', 'रद्द', 'इन्कार', 'ना करो', 'मत करो'],
    rejectPrefixes: ['नहीं', 'na', 'ना', 'मत', 'रद्द', 'इन्कार', 'ना करो', 'मत करो'],
  },
};

const CJK_LANGS = new Set<PrimaryLanguageCode>(['zh', 'ja', 'ko', 'yue']);

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForCjkMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFC')
    .replace(/[\s,!.?，。！？、]+/g, '')
    .trim();
}

function matchKeywords(text: string, lang: PrimaryLanguageCode, keywords: string[]): boolean {
  if (!text.trim() || keywords.length === 0) {
    return false;
  }

  if (CJK_LANGS.has(lang)) {
    const compactText = normalizeForCjkMatch(text);
    if (!compactText) {
      return false;
    }
    return keywords.some(keyword => {
      const compactKeyword = normalizeForCjkMatch(keyword);
      return compactKeyword.length > 0 && compactText.includes(compactKeyword);
    });
  }

  const normalizedText = normalizeForMatch(text);
  if (!normalizedText) {
    return false;
  }
  const tokens = normalizedText.split(' ');
  return keywords.some(keyword => {
    const normalizedKeyword = normalizeForMatch(keyword);
    if (!normalizedKeyword) {
      return false;
    }
    if (normalizedKeyword.includes(' ')) {
      return (` ${normalizedText} `).includes(` ${normalizedKeyword} `);
    }
    return tokens.includes(normalizedKeyword);
  });
}

export function getApprovalKeywords(language?: string): ApprovalKeywordSet {
  const lang = normalizeLanguageCode(language);
  return APPROVAL_KEYWORDS[lang] ?? APPROVAL_KEYWORDS.en;
}

export function getApprovalIntentMatch(text: string, language?: string): ApprovalIntentMatch {
  const lang = normalizeLanguageCode(language);
  const keywords = getApprovalKeywords(lang);
  const approveAll = matchKeywords(text, lang, keywords.approveAll);
  const approve = approveAll || matchKeywords(text, lang, keywords.approve);
  const reject = matchKeywords(text, lang, keywords.reject);

  return { approve, reject, approveAll };
}

export function matchesApprovalIntent(text: string, language?: string): boolean {
  const match = getApprovalIntentMatch(text, language);
  return match.approve || match.reject;
}

export function extractRejectionReason(
  text: string,
  language?: string
): string | undefined {
  const lang = normalizeLanguageCode(language);
  const keywords = getApprovalKeywords(lang);

  if (!text.trim()) {
    return undefined;
  }

  if (CJK_LANGS.has(lang)) {
    const compactText = normalizeForCjkMatch(text);
    for (const prefix of keywords.rejectPrefixes) {
      const compactPrefix = normalizeForCjkMatch(prefix);
      if (compactPrefix && compactText.startsWith(compactPrefix)) {
        const remainder = compactText.slice(compactPrefix.length).trim();
        return remainder.length > 0 ? remainder : undefined;
      }
    }
    return undefined;
  }

  const normalizedText = normalizeForMatch(text);
  for (const prefix of keywords.rejectPrefixes) {
    const normalizedPrefix = normalizeForMatch(prefix);
    if (!normalizedPrefix) {
      continue;
    }
    const pattern = new RegExp(`^(?:${normalizedPrefix})\\b[\\s,.;:-]*(.+)$`, 'i');
    const match = pattern.exec(normalizedText);
    if (match?.[1]) {
      const remainder = match[1].trim();
      if (remainder.length >= 3) {
        return remainder;
      }
    }
  }

  return undefined;
}
