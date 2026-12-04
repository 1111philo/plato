// CSV export for Admin → Users (#382). Pure functions so they're unit-tested
// (client/tests/csv.test.js); the component only triggers the download.

// Cells starting with these are run as formulas by Excel/Sheets/LibreOffice.
// Names and custom-field answers come from the public wait-list form, so a
// value like `=HYPERLINK(...)` is attacker-controlled. OWASP's mitigation:
// prefix a single quote so the cell is read as text.
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value) {
  if (value == null) return '';
  let str = String(value);
  if (FORMULA_START.test(str)) str = `'${str}`;
  if (/[",\r\n]/.test(str)) str = `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function toCsv(rows) {
  // CRLF line endings (RFC 4180), which Excel expects.
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

import { signInMethods } from './signIn.js';

const TYPE_LABELS = { user: 'User', invite: 'Invited', waitlist: 'Wait List' };

const isoDate = (v) => (v ? new Date(v).toISOString().slice(0, 10) : '');

/**
 * What each Admin → Users table column exports as: header(s) and value(s)
 * per row. The Name column is two columns (first, last), and Role carries the
 * row's Status, as the table shows status in that column.
 */
const CSV_COLUMNS = {
  name: { headers: ['First Name', 'Last Name'], values: (i) => [i.firstName, i.lastName] },
  email: { headers: ['Email'], values: (i) => [i.email] },
  username: { headers: ['Username'], values: (i) => [i.username] },
  group: { headers: ['Group'], values: (i) => [i.userGroup] },
  role: { headers: ['Role', 'Status'], values: (i) => [i.role, TYPE_LABELS[i._type] || i._type] },
  completed: {
    headers: ['Lessons Completed', 'Lessons Available'],
    values: (i) => (i._type === 'user' && typeof i._user?.lessonsCompleted === 'number' ? [i._user.lessonsCompleted, i._user.lessonsAvailable ?? ''] : ['', '']),
  },
  lastActive: { headers: ['Last Active'], values: (i) => [i._type === 'user' ? isoDate(i._user?.lastActiveAt) : ''] },
  date: { headers: ['Date Added'], values: (i) => [isoDate(i.createdAt)] },
  slack: { headers: ['Slack'], values: (i) => [i._type === 'user' && i._user?.slackUserId ? 'Linked' : ''] },
  userId: { headers: ['User ID'], values: (i) => [i._user?.userId || ''] },
};

/**
 * Rows for the columns the admin has chosen, in the table's order
 * (`columns`: the table's visible column ids; ones that aren't data, like
 * Actions, are skipped). Custom fields are `field:<id>`; `signin` needs `sso`.
 */
function chosenColumnsRows(items, userFields, sso, columns) {
  const cols = columns.map((id) => {
    if (CSV_COLUMNS[id]) return CSV_COLUMNS[id];
    if (id.startsWith('field:')) {
      const f = userFields.find((x) => `field:${x.id}` === id);
      return f ? { headers: [f.label], values: (i) => [i.customFields?.[f.id] ?? ''] } : null;
    }
    if (id === 'signin' && sso) return { headers: ['Sign-in'], values: (i) => [i._type === 'user' ? signInMethods(i._user, sso.providers).join(' + ') : ''] };
    return null;
  }).filter(Boolean);
  return [cols.flatMap((c) => c.headers), ...items.map((i) => cols.flatMap((c) => c.values(i)))];
}

/**
 * Rows for the Admin → Users list as shown (current filter, search, sort).
 * `items` are AdminUsers' combinedList wrappers. Dates are ISO (YYYY-MM-DD),
 * not the admin's locale format. With `columns` (the table's visible column
 * ids, in order), only those columns are exported. Without, every column:
 * one per custom field in field order, and `sso` (`{ providers }`), passed
 * when single sign-on is in play, adds Sign-in before User ID ("Password",
 * the provider's name, or both).
 */
export function usersCsvRows(items, userFields, sso = null, columns = null) {
  if (columns) return chosenColumnsRows(items, userFields, sso, columns);
  // User ID (#386): the immutable account id, a stable key for research
  // exports. Last, after the custom fields.
  const header = ['Email', 'First Name', 'Last Name', 'Username', 'Group', 'Role', 'Status', 'Date Added', ...userFields.map((f) => f.label), ...(sso ? ['Sign-in'] : []), 'User ID'];
  const rows = items.map((item) => [
    item.email,
    item.firstName,
    item.lastName,
    item.username,
    item.userGroup,
    item.role,
    TYPE_LABELS[item._type] || item._type,
    item.createdAt ? new Date(item.createdAt).toISOString().slice(0, 10) : '',
    ...userFields.map((f) => item.customFields?.[f.id] ?? ''),
    ...(sso ? [item._type === 'user' ? signInMethods(item._user, sso.providers).join(' + ') : ''] : []),
    item._user?.userId || '',
  ]);
  return [header, ...rows];
}
