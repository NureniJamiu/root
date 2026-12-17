import type { Track } from '../types';

import { aiTrack } from './ai';
import { canvasTrack } from './canvas';
import { capstoneTrack } from './capstone';
import { evidenceTrack } from './evidence';
import { foundationsTrack } from './foundations';
import { methodologyTrack } from './methodology';
import { trustTrack } from './trust';
import { writingTrack } from './writing';

/** The academy in reading order: the research loop, then practice, then the capstone. */
export const ACADEMY_TRACKS: readonly Track[] = [
  foundationsTrack,
  canvasTrack,
  evidenceTrack,
  methodologyTrack,
  writingTrack,
  aiTrack,
  trustTrack,
  capstoneTrack,
];

/** Every track also available by id for tests and tooling. */
export const ACADEMY_TRACK_BY_ID: Readonly<Record<string, Track>> = Object.fromEntries(
  ACADEMY_TRACKS.map((track) => [track.id, track]),
);
