/// <reference types="jest" />
/**
 * contacts-sqlite.test.ts
 *
 * Unit tests for contacts SQLite database access.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ContactDetails,
  getContactDetailsByQuery,
  listContacts,
  searchContacts,
  setContactsDatabasePathOverride,
} from './contacts-sqlite';

const CONTACT_1_ID = 1;
const CONTACT_2_ID = 2;

type DatabaseConstructor = typeof import('better-sqlite3');
let Database: DatabaseConstructor | null = null;
let sqliteAvailable = false;

try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const LoadedDatabase = require('better-sqlite3') as DatabaseConstructor;
  Database = LoadedDatabase;
  const db = new LoadedDatabase(':memory:');
  db.close();
  sqliteAvailable = true;
} catch {
  Database = null;
  sqliteAvailable = false;
}

function buildFixtureDatabase(dbPath: string): void {
  if (!Database) {
    throw new Error('better-sqlite3 is not available for this test run');
  }
  const db = new Database(dbPath);

  db.exec(`
    CREATE TABLE ZABCDRECORD (
      Z_PK INTEGER PRIMARY KEY,
      Z_ENT INTEGER,
      ZFIRSTNAME TEXT,
      ZMIDDLENAME TEXT,
      ZLASTNAME TEXT,
      ZNICKNAME TEXT,
      ZORGANIZATION TEXT,
      ZJOBTITLE TEXT,
      ZDEPARTMENT TEXT,
      ZNAME TEXT,
      ZNAME1 TEXT,
      ZSORTINGFIRSTNAME TEXT,
      ZSORTINGLASTNAME TEXT
    );

    CREATE TABLE ZABCDPHONENUMBER (
      Z_PK INTEGER PRIMARY KEY,
      ZOWNER INTEGER,
      ZFULLNUMBER TEXT,
      ZLABEL TEXT,
      ZISPRIMARY INTEGER
    );

    CREATE TABLE ZABCDEMAILADDRESS (
      Z_PK INTEGER PRIMARY KEY,
      ZOWNER INTEGER,
      ZADDRESS TEXT,
      ZLABEL TEXT,
      ZISPRIMARY INTEGER
    );

    CREATE TABLE ZABCDNOTE (
      Z_PK INTEGER PRIMARY KEY,
      ZCONTACT INTEGER,
      ZTEXT TEXT
    );

    CREATE TABLE ZABCDPOSTALADDRESS (
      Z_PK INTEGER PRIMARY KEY,
      ZOWNER INTEGER,
      ZLABEL TEXT,
      ZSTREET TEXT,
      ZSUBLOCALITY TEXT,
      ZCITY TEXT,
      ZSTATE TEXT,
      ZZIPCODE TEXT,
      ZCOUNTRYNAME TEXT,
      ZCOUNTRYCODE TEXT,
      ZISPRIMARY INTEGER,
      ZORDERINGINDEX INTEGER
    );
  `);

  const insertRecord = db.prepare(`
    INSERT INTO ZABCDRECORD (
      Z_PK,
      Z_ENT,
      ZFIRSTNAME,
      ZMIDDLENAME,
      ZLASTNAME,
      ZNICKNAME,
      ZORGANIZATION,
      ZJOBTITLE,
      ZDEPARTMENT,
      ZNAME,
      ZNAME1,
      ZSORTINGFIRSTNAME,
      ZSORTINGLASTNAME
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertRecord.run(
    CONTACT_1_ID,
    17,
    'Brian',
    null,
    'Smith',
    'Bri',
    'Aglit AI',
    'Staff Engineer',
    'Platform',
    'Brian Smith',
    'Smith, Brian',
    'Brian',
    'Smith'
  );

  insertRecord.run(
    CONTACT_2_ID,
    17,
    'Alice',
    null,
    'Anderson',
    null,
    'Example Org',
    'Director',
    'Operations',
    'Alice Anderson',
    'Anderson, Alice',
    'Alice',
    'Anderson'
  );

  const insertPhone = db.prepare(`
    INSERT INTO ZABCDPHONENUMBER (Z_PK, ZOWNER, ZFULLNUMBER, ZLABEL, ZISPRIMARY)
    VALUES (?, ?, ?, ?, ?)
  `);
  insertPhone.run(1, CONTACT_1_ID, '+14155551234', 'mobile', 1);
  insertPhone.run(2, CONTACT_1_ID, '+14155557654', 'work', 0);

  const insertEmail = db.prepare(`
    INSERT INTO ZABCDEMAILADDRESS (Z_PK, ZOWNER, ZADDRESS, ZLABEL, ZISPRIMARY)
    VALUES (?, ?, ?, ?, ?)
  `);
  insertEmail.run(1, CONTACT_1_ID, 'brian.smith@example.com', 'work', 1);
  insertEmail.run(2, CONTACT_1_ID, 'brian.home@example.com', 'home', 0);
  insertEmail.run(3, CONTACT_2_ID, 'alice.anderson@example.com', 'work', 1);

  const insertNote = db.prepare(`
    INSERT INTO ZABCDNOTE (Z_PK, ZCONTACT, ZTEXT)
    VALUES (?, ?, ?)
  `);
  insertNote.run(1, CONTACT_1_ID, 'Met at the San Francisco launch event.');

  const insertAddress = db.prepare(`
    INSERT INTO ZABCDPOSTALADDRESS (
      Z_PK,
      ZOWNER,
      ZLABEL,
      ZSTREET,
      ZSUBLOCALITY,
      ZCITY,
      ZSTATE,
      ZZIPCODE,
      ZCOUNTRYNAME,
      ZCOUNTRYCODE,
      ZISPRIMARY,
      ZORDERINGINDEX
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertAddress.run(
    1,
    CONTACT_1_ID,
    'home',
    '123 Market St',
    'Suite 500',
    'San Francisco',
    'CA',
    '94105',
    'United States',
    'US',
    1,
    0
  );

  db.close();
}

const describeIfAvailable = sqliteAvailable ? describe : describe.skip;

describeIfAvailable('contacts-sqlite wrappers', () => {
  let tempDir: string;
  let databasePath: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'contacts-db-'));
    databasePath = path.join(tempDir, 'AddressBook-Test.abcddb');
    buildFixtureDatabase(databasePath);
    setContactsDatabasePathOverride(databasePath);
  });

  afterAll(() => {
    setContactsDatabasePathOverride(null);
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('searchContacts finds matches by name with primary details', () => {
    const results = searchContacts('Brian', 5);
    expect(results).toHaveLength(1);
    const contact = results[0];
    expect(contact.displayName).toBe('Brian Smith');
    expect(contact.primaryPhone?.number).toBe('+14155551234');
    expect(contact.primaryPhone?.isPrimary).toBe(true);
    expect(contact.primaryEmail?.address).toBe('brian.smith@example.com');
    expect(contact.emails.length).toBe(2);
  });

  it('searchContacts matches phone digits regardless of formatting', () => {
    const results = searchContacts('4155557654', 5);
    expect(results.some(result => result.id === CONTACT_1_ID)).toBe(true);
  });

  it('listContacts respects limit and ordering', () => {
    const results = listContacts(1);
    expect(results).toHaveLength(1);
    expect(results[0].displayName).toBe('Alice Anderson');
  });

  it('getContactDetailsByQuery returns full detail record', () => {
    const details = getContactDetailsByQuery('Brian') as ContactDetails;
    expect(details).toBeTruthy();
    expect(details.displayName).toBe('Brian Smith');
    expect(details.phones).toHaveLength(2);
    expect(details.emails).toHaveLength(2);
    expect(details.addresses).toHaveLength(1);
    expect(details.addresses[0].city).toBe('San Francisco');
    expect(details.note).toContain('launch event');
  });
});
