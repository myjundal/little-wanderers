export const JANUARY_SPANISH_TITLE = 'Juega en Español';
export const JANUARY_SPANISH_SESSIONS = [
  { id: '39121281-8a6b-4a4b-9d01-d5eacfda2e5b', start_time: '2027-01-11T15:30:00Z' },
  { id: 'ac706c60-e63f-489b-817a-48525689c0f8', start_time: '2027-01-18T15:30:00Z' },
  { id: '87397a7e-17c1-4116-b6e6-7414a88def85', start_time: '2027-01-25T15:30:00Z' },
] as const;

export function isJanuarySpanishSession(row: { id: string; title: string; start_time?: string }) {
  return row.title === JANUARY_SPANISH_TITLE && JANUARY_SPANISH_SESSIONS.some(session => session.id === row.id
    && row.start_time !== undefined && Date.parse(session.start_time) === Date.parse(row.start_time));
}
