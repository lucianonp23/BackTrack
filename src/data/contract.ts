// What the API accepts. Imported files are validated more loosely than the API
// does, and one bad value would make it refuse a whole batch, forever.

import type { ChannelScore, Profile, Round, Settings } from '../domain/types';

const isDay = (v: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const isTime = (v: string): boolean => {
  const t = Date.parse(v);
  return !Number.isNaN(t) && new Date(t).toISOString().length === 24;
};
const isCount = (v: number | null): boolean => v === null || (Number.isInteger(v) && v >= 0 && v <= 1000);
const isChannel = (c: ChannelScore): boolean =>
  isCount(c.hits) && isCount(c.misses) && isCount(c.falseAlarms) && c.percent >= 0 && c.percent <= 100;

/** Rounds are history, so one that doesn't fit stays on the device instead of being altered. */
export const isSendable = (r: Round): boolean =>
  r.id.length <= 64 && isDay(r.day) && isTime(r.createdAt) && Number.isInteger(r.level) && Number.isInteger(r.nextLevel)
  && r.speed >= 1 && r.speed <= 4 && isChannel(r.visual) && isChannel(r.audio);

const time = (v: string): string => new Date(isTime(v) ? v : Date.now()).toISOString();

export const roundToSend = (r: Round): Round => ({ ...r, createdAt: time(r.createdAt) });

export const profileToSend = (p: Profile): Profile => ({
  ...p,
  level: Math.round(p.level),
  challengeStart: p.challengeStart && isDay(p.challengeStart) ? p.challengeStart : null,
  updatedAt: time(p.updatedAt),
});

export const settingsToSend = (s: Settings): Settings => ({
  ...s,
  voiceURI: s.voiceURI && s.voiceURI.length <= 300 ? s.voiceURI : null,
  updatedAt: time(s.updatedAt),
});
