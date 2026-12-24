export const JANUARY_THEATRE_TITLE = 'Little Theatre & Tales';
export const JANUARY_THEATRE_END_AT = '2027-02-01T00:00:00-05:00';
export const JANUARY_THEATRE_SESSIONS = [
  { id: '77a04932-8440-4c08-99d1-5be140aa7c34', start_time: '2027-01-07T15:00:00Z' },
  { id: 'e193e5f9-f986-43e7-aea7-c3115281cf3d', start_time: '2027-01-14T15:00:00Z' },
  { id: '4db3f10b-e46c-4e9b-a1d1-eedb007e8952', start_time: '2027-01-21T15:00:00Z' },
  { id: 'b6e6acaf-b3b2-4254-b867-8b85105d46e4', start_time: '2027-01-28T15:00:00Z' },
] as const;

export function isJanuaryTheatreSession(row: { id: string; title: string; start_time?: string }) {
  return row.title === JANUARY_THEATRE_TITLE && JANUARY_THEATRE_SESSIONS.some(session => session.id === row.id
    && row.start_time !== undefined && Date.parse(session.start_time) === Date.parse(row.start_time));
}

export function isFullJanuaryTheatreSeries(rows: Array<{ id: string; title: string; start_time?: string }>) {
  const ids = new Set(rows.filter(isJanuaryTheatreSession).map(row => row.id));
  return JANUARY_THEATRE_SESSIONS.every(session => ids.has(session.id));
}
