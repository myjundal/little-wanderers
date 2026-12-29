export const JANUARY_BALLET_TITLE = 'PreK+ Ballet';
export const JANUARY_BALLET_SESSIONS = [
  { id: '9ecf48b4-5a6b-4a6f-85a2-27f57c6cd844', start_time: '2027-01-06T21:00:00Z' },
  { id: 'a0275407-8354-4f8a-9473-043e51f887a6', start_time: '2027-01-13T21:00:00Z' },
  { id: '95c6aebe-3676-4e8c-89c3-38c1015073ee', start_time: '2027-01-20T21:00:00Z' },
  { id: 'f2df3b73-5911-4ee7-860a-55fdec9e7e1a', start_time: '2027-01-27T21:00:00Z' },
] as const;

export function isJanuaryBalletSession(row: { id: string; title: string; start_time?: string }) {
  return row.title === JANUARY_BALLET_TITLE && JANUARY_BALLET_SESSIONS.some(session => session.id === row.id
    && row.start_time !== undefined && Date.parse(session.start_time) === Date.parse(row.start_time));
}

export function isFullJanuaryBalletSeries(rows: Array<{ id: string; title: string; start_time?: string }>) {
  const ids = new Set(rows.filter(isJanuaryBalletSession).map(row => row.id));
  return JANUARY_BALLET_SESSIONS.every(session => ids.has(session.id));
}
