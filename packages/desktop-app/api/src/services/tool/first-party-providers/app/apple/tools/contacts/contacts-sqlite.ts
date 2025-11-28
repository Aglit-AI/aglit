import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const CONTACT_DATABASE_FILENAMES = [
  'AddressBook-v23.abcddb',
  'AddressBook-v22.abcddb',
  'AddressBook.abcddb',
];

const FALLBACK_CONTACT_NAME_PREFIX = 'Unknown Contact #';
let contactsDatabasePathOverride: string | null = null;

export interface ContactPhone {
  number: string;
  label: string | null;
  isPrimary: boolean;
}

export interface ContactEmail {
  address: string;
  label: string | null;
  isPrimary: boolean;
}

export interface ContactAddress {
  label: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  countryCode: string | null;
  subLocality: string | null;
  isPrimary: boolean;
}

export interface ContactSummary {
  id: number;
  displayName: string;
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
  nickname: string | null;
  organization: string | null;
  jobTitle: string | null;
  department: string | null;
  primaryPhone: ContactPhone | null;
  primaryEmail: ContactEmail | null;
  phones: ContactPhone[];
  emails: ContactEmail[];
  note: string | null;
}

export interface ContactDetails extends ContactSummary {
  addresses: ContactAddress[];
}

interface ContactSummaryRow {
  id: number;
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
  nickname: string | null;
  organization: string | null;
  jobTitle: string | null;
  department: string | null;
  displayNameFallback1: string | null;
  displayNameFallback2: string | null;
  sortingFirstName: string | null;
  sortingLastName: string | null;
  primaryPhone: string | null;
  primaryPhoneLabel: string | null;
  primaryEmail: string | null;
  primaryEmailLabel: string | null;
  phonesRaw: string | null;
  emailsRaw: string | null;
  noteText: string | null;
}

interface ContactAddressRow {
  label: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  countryName: string | null;
  countryCode: string | null;
  subLocality: string | null;
  isPrimary: number | null;
}

const ADDRESS_BOOK_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'AddressBook');

export interface ContactsDatabaseStats {
  path: string;
  sizeInBytes: number;
  modifiedAt: Date;
}

export function setContactsDatabasePathOverride(pathOverride: string | null): void {
  contactsDatabasePathOverride = pathOverride ? path.resolve(pathOverride) : null;
}

export function findContactsDatabasePath(): string | null {
  const overrideCandidate = contactsDatabasePathOverride ?? process.env.AGLIT_CONTACTS_DB_PATH;
  if (overrideCandidate && overrideCandidate.toString().trim().length > 0) {
    const resolvedOverride = path.resolve(overrideCandidate.toString());
    // If caller explicitly set override, let downstream code surface errors when file is missing
    if (contactsDatabasePathOverride || fs.existsSync(resolvedOverride)) {
      return resolvedOverride;
    }
  }

  if (!fs.existsSync(ADDRESS_BOOK_DIR)) {
    return null;
  }

  for (const filename of CONTACT_DATABASE_FILENAMES) {
    const candidate = path.join(ADDRESS_BOOK_DIR, filename);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const otherCandidates = fs
    .readdirSync(ADDRESS_BOOK_DIR)
    .filter(file => file.endsWith('.abcddb'))
    .map(file => path.join(ADDRESS_BOOK_DIR, file))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);

  return otherCandidates[0] ?? null;
}

export function getContactsDatabaseStats(): ContactsDatabaseStats | null {
  const dbPath = findContactsDatabasePath();
  if (!dbPath) {
    return null;
  }

  const stats = fs.statSync(dbPath);
  return {
    path: dbPath,
    sizeInBytes: stats.size,
    modifiedAt: stats.mtime,
  };
}

export function listContacts(limit: number): ContactSummary[] {
  return runContactQuery({ limit });
}

export function searchContacts(query: string, limit: number): ContactSummary[] {
  return runContactQuery({ query, limit });
}

export function getContactDetailsByQuery(query: string): ContactDetails | null {
  const matches = runContactQuery({ query, limit: 1 });
  if (matches.length === 0) {
    return null;
  }

  return getContactDetailsById(matches[0].id);
}

export function getContactDetailsById(id: number): ContactDetails | null {
  const [match] = runContactQuery({ idFilter: id, limit: 1 });
  if (!match) {
    return null;
  }

  const addresses = withDatabase(db => {
    const addressStmt = db.prepare<unknown[], ContactAddressRow>(`
      SELECT
        ZLABEL as label,
        ZSTREET as street,
        ZCITY as city,
        ZSTATE as state,
        ZZIPCODE as postalCode,
        ZCOUNTRYNAME as countryName,
        ZCOUNTRYCODE as countryCode,
        ZSUBLOCALITY as subLocality,
        COALESCE(ZISPRIMARY, 0) as isPrimary
      FROM ZABCDPOSTALADDRESS
      WHERE ZOWNER = ?
      ORDER BY COALESCE(ZISPRIMARY, 0) DESC,
               COALESCE(ZORDERINGINDEX, 0) ASC,
               Z_PK ASC
    `);

    return addressStmt.all(id).map(row => ({
      label: normalizeLabel(row.label),
      street: row.street,
      city: row.city,
      state: row.state,
      postalCode: row.postalCode,
      country: row.countryName,
      countryCode: row.countryCode,
      subLocality: row.subLocality,
      isPrimary: Boolean(row.isPrimary),
    }));
  });

  return {
    ...match,
    addresses,
  };
}

interface ContactQueryOptions {
  query?: string;
  limit: number;
  idFilter?: number;
}

function runContactQuery(options: ContactQueryOptions): ContactSummary[] {
  const dbPath = findContactsDatabasePath();
  if (!dbPath) {
    throw new Error('Contacts database not found');
  }

  const { query, limit, idFilter } = options;
  if (!limit || limit < 1) {
    throw new Error('Limit must be a positive integer');
  }

  const hasQuery = typeof query === 'string' && query.trim().length > 0;
  const queryValue = hasQuery ? query!.trim() : '';
  const likePattern = hasQuery ? `%${escapeForLike(queryValue.toLowerCase())}%` : null;
  const digitPattern = hasQuery ? extractDigits(queryValue) : null;

  const filters: string[] = [
    'r.Z_ENT = 17',
    "(COALESCE(r.ZFIRSTNAME, '') <> '' OR COALESCE(r.ZLASTNAME, '') <> '' OR COALESCE(r.ZORGANIZATION, '') <> '' OR COALESCE(r.ZNAME, '') <> '' OR COALESCE(r.ZNAME1, '') <> '')",
  ];

  const params: any[] = [];

  if (typeof idFilter === 'number') {
    filters.push('r.Z_PK = ?');
    params.push(idFilter);
  }

  if (hasQuery && likePattern) {
    const searchClauses: string[] = [];

    const addTextClause = (clause: string) => {
      searchClauses.push(`${clause} LIKE ? ESCAPE '\\'`);
      params.push(likePattern);
    };

    addTextClause("LOWER(COALESCE(r.ZFIRSTNAME, ''))");
    addTextClause("LOWER(COALESCE(r.ZMIDDLENAME, ''))");
    addTextClause("LOWER(COALESCE(r.ZLASTNAME, ''))");
    addTextClause("LOWER(COALESCE(r.ZNICKNAME, ''))");
    addTextClause("LOWER(COALESCE(r.ZORGANIZATION, ''))");
    addTextClause("LOWER(COALESCE(r.ZJOBTITLE, ''))");
    addTextClause("LOWER(COALESCE(r.ZDEPARTMENT, ''))");
    addTextClause("LOWER(COALESCE(r.ZNAME, ''))");
    addTextClause("LOWER(COALESCE(r.ZNAME1, ''))");
    addTextClause("LOWER(COALESCE(r.ZSORTINGFIRSTNAME, ''))");
    addTextClause("LOWER(COALESCE(r.ZSORTINGLASTNAME, ''))");

    searchClauses.push(`EXISTS (
      SELECT 1
      FROM ZABCDEMAILADDRESS e2
      WHERE e2.ZOWNER = r.Z_PK
        AND LOWER(COALESCE(e2.ZADDRESS, '')) LIKE ? ESCAPE '\\'
    )`);
    params.push(likePattern);

    if (digitPattern && digitPattern.length > 0) {
      const phonePattern = `%${digitPattern}%`;
      searchClauses.push(`EXISTS (
        SELECT 1
        FROM ZABCDPHONENUMBER p2
        WHERE p2.ZOWNER = r.Z_PK
          AND REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(p2.ZFULLNUMBER, ''), '-', ''), ' ', ''), '(', ''), ')', '') LIKE ?
      )`);
      params.push(phonePattern);
    }

    filters.push(`(${searchClauses.join(' OR ')})`);
  }

  const sql = `
    SELECT
      r.Z_PK AS id,
      r.ZFIRSTNAME AS firstName,
      r.ZMIDDLENAME AS middleName,
      r.ZLASTNAME AS lastName,
      r.ZNICKNAME AS nickname,
      r.ZORGANIZATION AS organization,
      r.ZJOBTITLE AS jobTitle,
      r.ZDEPARTMENT AS department,
      r.ZNAME AS displayNameFallback1,
      r.ZNAME1 AS displayNameFallback2,
      r.ZSORTINGFIRSTNAME AS sortingFirstName,
      r.ZSORTINGLASTNAME AS sortingLastName,
      MAX(CASE WHEN p.ZISPRIMARY = 1 THEN p.ZFULLNUMBER END) AS primaryPhone,
      MAX(CASE WHEN p.ZISPRIMARY = 1 THEN COALESCE(p.ZLABEL, '') END) AS primaryPhoneLabel,
      MAX(CASE WHEN e.ZISPRIMARY = 1 THEN e.ZADDRESS END) AS primaryEmail,
      MAX(CASE WHEN e.ZISPRIMARY = 1 THEN COALESCE(e.ZLABEL, '') END) AS primaryEmailLabel,
      GROUP_CONCAT(p.ZFULLNUMBER || '::' || COALESCE(p.ZLABEL, '') || '::' || COALESCE(p.ZISPRIMARY, 0), '||') AS phonesRaw,
      GROUP_CONCAT(e.ZADDRESS || '::' || COALESCE(e.ZLABEL, '') || '::' || COALESCE(e.ZISPRIMARY, 0), '||') AS emailsRaw,
      MAX(note.ZTEXT) AS noteText
    FROM ZABCDRECORD r
    LEFT JOIN ZABCDPHONENUMBER p ON p.ZOWNER = r.Z_PK
    LEFT JOIN ZABCDEMAILADDRESS e ON e.ZOWNER = r.Z_PK
    LEFT JOIN ZABCDNOTE note ON note.ZCONTACT = r.Z_PK
    ${filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : ''}
    GROUP BY r.Z_PK
    ORDER BY
      LOWER(COALESCE(r.ZSORTINGLASTNAME, r.ZLASTNAME, r.ZNAME, r.ZNAME1, r.ZORGANIZATION, r.ZNICKNAME, '')) ASC,
      LOWER(COALESCE(r.ZSORTINGFIRSTNAME, r.ZFIRSTNAME, r.ZMIDDLENAME, r.ZNICKNAME, '')) ASC,
      r.Z_PK ASC
    LIMIT ?
  `;

  const rows = withDatabase(db => {
    const stmt = db.prepare<unknown[], ContactSummaryRow>(sql);
    return stmt.all(...params, limit);
  });

  return rows.map(mapSummaryRowToContact);
}

function withDatabase<T>(callback: (db: Database.Database) => T): T {
  const dbPath = findContactsDatabasePath();
  if (!dbPath) {
    throw new Error('Contacts database not found');
  }

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return callback(db);
  } finally {
    db.close();
  }
}

function mapSummaryRowToContact(row: ContactSummaryRow): ContactSummary {
  const phones = parseContactItems(row.phonesRaw)
    .map(item => ({
      number: item.value,
      label: normalizeLabel(item.label),
      isPrimary: item.isPrimary,
    }))
    .filter(item => item.number.length > 0);

  const emails = parseContactItems(row.emailsRaw)
    .map(item => ({
      address: item.value,
      label: normalizeLabel(item.label),
      isPrimary: item.isPrimary,
    }))
    .filter(item => item.address.length > 0);

  const primaryPhone = phones.find(phone => phone.isPrimary) ?? phones[0] ?? null;
  const primaryEmail = emails.find(email => email.isPrimary) ?? emails[0] ?? null;

  return {
    id: row.id,
    displayName: buildDisplayName(row),
    firstName: row.firstName,
    middleName: row.middleName,
    lastName: row.lastName,
    nickname: row.nickname,
    organization: row.organization,
    jobTitle: row.jobTitle,
    department: row.department,
    primaryPhone,
    primaryEmail,
    phones,
    emails,
    note: row.noteText ?? null,
  };
}

interface ParsedItem {
  value: string;
  label: string | null;
  isPrimary: boolean;
}

function parseContactItems(raw: string | null): ParsedItem[] {
  if (!raw || raw.trim().length === 0) {
    return [];
  }

  const seen = new Set<string>();
  const items: ParsedItem[] = [];

  for (const entry of raw.split('||')) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const [value = '', label = '', primaryFlag = '0'] = trimmed.split('::');
    const normalizedValue = value.trim();
    const normalizedLabel = label.trim().length > 0 ? label.trim() : null;
    const isPrimary = primaryFlag === '1';
    const key = `${normalizedValue.toLowerCase()}|${normalizedLabel?.toLowerCase() ?? ''}|${isPrimary ? '1' : '0'}`;

    if (normalizedValue.length === 0 || seen.has(key)) {
      continue;
    }

    seen.add(key);
    items.push({
      value: normalizedValue,
      label: normalizedLabel,
      isPrimary,
    });
  }

  return items;
}

function buildDisplayName(row: ContactSummaryRow): string {
  const parts = [row.firstName, row.middleName, row.lastName]
    .map(part => (part ?? '').trim())
    .filter(part => part.length > 0);

  if (parts.length > 0) {
    return parts.join(' ');
  }

  const fallbacks = [
    row.displayNameFallback1,
    row.displayNameFallback2,
    row.nickname,
    row.organization,
  ];

  for (const candidate of fallbacks) {
    if (candidate && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }

  return `${FALLBACK_CONTACT_NAME_PREFIX}${row.id}`;
}

function normalizeLabel(label: string | null): string | null {
  if (!label) {
    return null;
  }

  const trimmed = label.trim();
  if (trimmed.startsWith('_$!<') && trimmed.endsWith('>!$_')) {
    return trimmed.slice(4, -4);
  }

  return trimmed.length > 0 ? trimmed : null;
}

function escapeForLike(value: string): string {
  return value.replace(/[\\%_]/g, match => `\\${match}`);
}

function extractDigits(value: string): string {
  return value.replace(/\D+/g, '');
}
