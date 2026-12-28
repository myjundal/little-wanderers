export const JANUARY_MUSIC_TITLE = 'Baby Music';
export const JANUARY_MUSIC_SESSIONS = [
  { id: '75a4bcfd-0d68-48b0-b451-60b1cec839a9', start_time: '2027-01-04T14:30:00Z' },
  { id: '3ff19a33-8474-4706-b188-36b516939479', start_time: '2027-01-11T14:30:00Z' },
  { id: 'ccfcae90-7b16-4846-ae92-4996ceaaa727', start_time: '2027-01-18T14:30:00Z' },
  { id: '86310565-2e31-4854-9b04-f46ec58b99e6', start_time: '2027-01-25T14:30:00Z' },
] as const;

export function isJanuaryMusicSession(row: { id: string; title: string; start_time?: string }) {
  return row.title === JANUARY_MUSIC_TITLE && JANUARY_MUSIC_SESSIONS.some(session => session.id === row.id
    && row.start_time !== undefined && Date.parse(session.start_time) === Date.parse(row.start_time));
}

export function isFullJanuaryMusicSeries(rows: Array<{ id: string; title: string; start_time?: string }>) {
  const ids = new Set(rows.filter(isJanuaryMusicSession).map(row => row.id));
  return JANUARY_MUSIC_SESSIONS.every(session => ids.has(session.id));
}
