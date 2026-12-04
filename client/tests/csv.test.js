/**
 * CSV export for Admin → Users (#382): escaping, spreadsheet formula
 * injection (wait-list answers are public input), and the row shape.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, toCsv, usersCsvRows } from '../src/lib/csv.js';

describe('csvCell', () => {
  it('passes plain values through and blanks nullish ones', () => {
    assert.equal(csvCell('Ada'), 'Ada');
    assert.equal(csvCell(42), '42');
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(undefined), '');
  });

  it('quotes commas, quotes, and line breaks', () => {
    assert.equal(csvCell('Lovelace, Ada'), '"Lovelace, Ada"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell('a\nb'), '"a\nb"');
    assert.equal(csvCell('a\r\nb'), '"a\r\nb"');
  });

  it('neutralizes formula injection', () => {
    assert.equal(csvCell('=HYPERLINK("http://evil","x")'), '"\'=HYPERLINK(""http://evil"",""x"")"');
    assert.equal(csvCell('+1 312 555 0100'), "'+1 312 555 0100");
    assert.equal(csvCell('-2'), "'-2");
    assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(csvCell('\t=1'), "'\t=1");
    assert.equal(csvCell('a=b'), 'a=b', 'only a leading trigger matters');
  });
});

describe('toCsv', () => {
  it('joins cells and rows with CRLF', () => {
    assert.equal(toCsv([['a', 'b,c'], ['1', '2']]), 'a,"b,c"\r\n1,2');
  });
});

describe('usersCsvRows', () => {
  const fields = [{ id: 'fld_org', label: 'Org, Name' }, { id: 'fld_ph', label: 'Phone' }];
  const items = [
    { _type: 'user', _user: { userId: 'usr_a1' }, email: 'a@x.com', name: 'Ada King', firstName: 'Ada', lastName: 'King', username: 'a', userGroup: 'G', role: 'admin', createdAt: '2026-10-01T23:30:00Z', customFields: { fld_org: 'UIC' } },
    { _type: 'waitlist', email: 'w@x.com', name: 'W', firstName: 'W', lastName: '', username: null, userGroup: null, role: null, createdAt: '2026-10-02T01:00:00Z', customFields: { fld_ph: '+1 555 0100' } },
    { _type: 'invite', email: 'i@x.com', name: null, username: null, userGroup: null, role: null, createdAt: '2026-10-03T00:00:00Z', customFields: null },
  ];

  it('has one column per custom field, in order', () => {
    const [header] = usersCsvRows(items, fields);
    assert.deepEqual(header, ['Email', 'First Name', 'Last Name', 'Username', 'Group', 'Role', 'Status', 'Date Added', 'Org, Name', 'Phone', 'User ID']);
  });

  it('maps statuses, ISO dates, and blanks missing values', () => {
    const [, user, wl, inv] = usersCsvRows(items, fields);
    assert.deepEqual(user, ['a@x.com', 'Ada', 'King', 'a', 'G', 'admin', 'User', '2026-10-01', 'UIC', '', 'usr_a1']);
    assert.deepEqual(wl.slice(6), ['Wait List', '2026-10-02', '', '+1 555 0100', '']);
    assert.deepEqual(inv.slice(6), ['Invited', '2026-10-03', '', '', '']);
  });

  it('adds a Sign-in column before User ID only when single sign-on is in play', () => {
    const providers = [{ id: 'entra', label: 'Sign in with UIC' }];
    const rows = [
      { ...items[0], _user: { userId: 'usr_a1', hasPassword: true, sso: { provider: 'entra' } } },
      { ...items[0], _user: { userId: 'usr_a2', hasPassword: false, sso: { provider: 'entra' } } },
      { ...items[0], _user: { userId: 'usr_a3', hasPassword: true, sso: null } },
      items[1],
    ];
    const [header, both, ssoOnly, pw, wl] = usersCsvRows(rows, fields, { providers });
    assert.deepEqual(header.slice(-2), ['Sign-in', 'User ID']);
    assert.deepEqual(both.slice(-2), ['Password + UIC', 'usr_a1']);
    assert.deepEqual(ssoOnly.slice(-2), ['UIC', 'usr_a2']);
    assert.deepEqual(pw.slice(-2), ['Password', 'usr_a3']);
    assert.deepEqual(wl.slice(-2), ['', ''], 'not an account: blank');
    assert.equal(usersCsvRows(rows, fields)[0].includes('Sign-in'), false);
  });

  it('round-trips through toCsv with labels escaped', () => {
    const csv = toCsv(usersCsvRows(items, fields));
    assert.ok(csv.startsWith('Email,First Name,Last Name,Username,Group,Role,Status,Date Added,"Org, Name",Phone,User ID\r\n'));
    assert.ok(csv.includes(",'+1 555 0100"));
  });

  it('exports only the chosen columns, in the table\'s order', () => {
    const rows = usersCsvRows(items, fields, null, ['name', 'role', 'field:fld_org', 'email', 'actions']);
    assert.deepEqual(rows[0], ['First Name', 'Last Name', 'Role', 'Status', 'Org, Name', 'Email'], 'Actions is not data');
    assert.deepEqual(rows[1], ['Ada', 'King', 'admin', 'User', 'UIC', 'a@x.com']);
    assert.equal(toCsv([rows[3]]), ',,,Invited,,i@x.com', 'missing values export blank');
    assert.equal(rows.length, items.length + 1);
  });

  it('exports completion, last active and Slack for accounts only, and Sign-in only with single sign-on', () => {
    const user = { ...items[0], _user: { userId: 'usr_a1', lessonsCompleted: 3, lessonsAvailable: 8, lastActiveAt: '2026-11-30T12:00:00Z', slackUserId: 'U1', hasPassword: true } };
    const [header, row, wl] = usersCsvRows([user, items[1]], fields, null, ['completed', 'lastActive', 'slack', 'signin', 'userId']);
    assert.deepEqual(header, ['Lessons Completed', 'Lessons Available', 'Last Active', 'Slack', 'User ID']);
    assert.deepEqual(row, [3, 8, '2026-11-30', 'Linked', 'usr_a1']);
    assert.deepEqual(wl, ['', '', '', '', '']);
    const withSso = usersCsvRows([user], fields, { providers: [] }, ['signin']);
    assert.deepEqual(withSso, [['Sign-in'], ['Password']]);
  });
});
