import { isJanuaryMusicSession, JANUARY_MUSIC_SESSIONS, JANUARY_MUSIC_TITLE } from '@/lib/january-music';
import { isJanuaryTheatreSession, JANUARY_THEATRE_SESSIONS, JANUARY_THEATRE_TITLE } from '@/lib/january-theatre';
import { isJanuaryBalletSession, JANUARY_BALLET_SESSIONS, JANUARY_BALLET_TITLE } from '@/lib/january-ballet';
import { isJanuarySpanishSession, JANUARY_SPANISH_SESSIONS, JANUARY_SPANISH_TITLE } from '@/lib/january-spanish';

export const JANUARY_CLASS_PROGRAMS = [
  { title: JANUARY_MUSIC_TITLE, sessions: JANUARY_MUSIC_SESSIONS, matches: isJanuaryMusicSession, series_cents: 12000, sibling_cents: 10000 },
  { title: JANUARY_THEATRE_TITLE, sessions: JANUARY_THEATRE_SESSIONS, matches: isJanuaryTheatreSession, series_cents: 12000, sibling_cents: 10000 },
  { title: JANUARY_BALLET_TITLE, sessions: JANUARY_BALLET_SESSIONS, matches: isJanuaryBalletSession, series_cents: 10000, sibling_cents: 9000 },
  { title: JANUARY_SPANISH_TITLE, sessions: JANUARY_SPANISH_SESSIONS, matches: isJanuarySpanishSession, series_cents: 7500, sibling_cents: null },
] as const;
