// lib/createEventStore.ts
// Carries event-creation data across the create steps, and saves it on the
// phone so a half-built show survives closing the app. The Organize tab then
// shows "Finish your show — 2 of 5 steps done" (Zeigarnik effect: an
// unfinished task nags at people until they complete it).
import AsyncStorage from '@react-native-async-storage/async-storage';

export type DraftEvent = {
  // Basics
  title?: string;
  description?: string;
  datetimeStart?: string; // ISO string
  datetimeEnd?: string;   // ISO string
  timezone?: string;

  // Performers
  performerIds?: string[];

  // Venue
  venueName?: string;
  venueAddress?: string;
  venueCity?: string;
  venueState?: string;
  venueZip?: string;
  venueInstagram?: string;

  // Ticketing
  ticketPrice?: number;   // USD
  capacity?: number;      // optional max tickets
  salesStart?: string;    // ISO
  salesEnd?: string;      // ISO

  // Refund policy
  refundWindowDays?: number | null; // null/undefined = no explicit limit
  allSalesFinal?: boolean;          // true = no refunds offered through the app

  // Media
  imageLocalUri?: string;          // local file URI — uploaded to storage on publish

  // Recurring events
  isRecurring?: boolean;
  recurringFrequency?: 'daily' | 'weekly' | 'monthly' | 'yearly';
  recurringDaysOfWeek?: number[];  // weekly only — 0=Sun, 6=Sat
  recurringEndDate?: string;       // ISO — when the series stops

  // Promoted placement — paid feature, boosts visibility with gold badge
  isPromoted?: boolean;

  // Roles & Lineup
  eventRoles?: DraftEventRole[];
};

export type DraftEventRole = {
  roleName: string;
  customName?: string;
  slots: number;
  payAmount: number;         // dollars
  invitedTalentIds: string[];
};

// ─── Steps ────────────────────────────────────────────────────────────────────

export const CREATE_STEPS = [
  { key: 'basics',    label: 'Basics',          path: '/event/create/basics' },
  { key: 'venue',     label: 'Venue',           path: '/event/create/venue' },
  { key: 'ticketing', label: 'Ticketing',       path: '/event/create/ticketing' },
  { key: 'roles',     label: 'Lineup & Roles',  path: '/event/create/roles' },
  { key: 'review',    label: 'Review & Publish', path: '/event/create/review' },
] as const;

export type CreateStepKey = typeof CREATE_STEPS[number]['key'];

// ─── State ────────────────────────────────────────────────────────────────────

const STORAGE_KEY = 'sequins.eventDraft.v1';

let _draft: DraftEvent = {};
let _furthestStep = 0;          // index into CREATE_STEPS the user has reached
let _updatedAt: string | null = null;
let _hydrated = false;

function persist() {
  _updatedAt = new Date().toISOString();
  // Local photo paths can be cleared by the OS between launches, so they are
  // not saved — the host re-adds the flyer if they come back later.
  const { imageLocalUri: _skip, ...saveable } = _draft;
  AsyncStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ draft: saveable, furthestStep: _furthestStep, updatedAt: _updatedAt }),
  ).catch(() => {});
}

/** Load a saved draft from the phone (once per app launch). */
export async function hydrateDraft(): Promise<void> {
  if (_hydrated) return;
  _hydrated = true;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    // Don't clobber anything typed this session before hydration finished.
    if (!hasDraft()) {
      _draft = saved.draft ?? {};
      _furthestStep = saved.furthestStep ?? 0;
      _updatedAt = saved.updatedAt ?? null;
    }
  } catch {}
}

export function getDraft(): DraftEvent {
  return _draft;
}

export function updateDraft(patch: Partial<DraftEvent>) {
  _draft = { ..._draft, ...patch };
  persist();
}

export function resetDraft() {
  _draft = {};
  _furthestStep = 0;
  _updatedAt = null;
  AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
}

/** Called by each step screen: reaching a step means every step before it is done. */
export function markStepReached(step: CreateStepKey) {
  const idx = CREATE_STEPS.findIndex(s => s.key === step);
  if (idx > _furthestStep) {
    _furthestStep = idx;
    if (hasDraft()) persist();
  }
}

/** Steps finished so far, the next one to do, and where to resume. */
export function draftProgress() {
  const done = _furthestStep;           // steps before the furthest one reached
  const resume = CREATE_STEPS[Math.min(_furthestStep, CREATE_STEPS.length - 1)];
  return { done, total: CREATE_STEPS.length, resume, updatedAt: _updatedAt };
}

/** Returns true if any field has been filled in. */
export function hasDraft(): boolean {
  return Object.values(_draft).some((v) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0));
}

/** Returns a plain summary string for dev/debug use. */
export function draftSummary(): string {
  return JSON.stringify(_draft, null, 2);
}
