// lib/performerStore.ts
// Supabase-backed performer profiles.
//
// Required Supabase setup — run once in SQL editor:
//
//   create table performers (
//     id text primary key default gen_random_uuid()::text,
//     user_id uuid references auth.users(id) on delete set null,
//     stage_name text not null,
//     bio text,
//     photo_url text,
//     booking_info text,
//     venmo_handle text,
//     instagram_url text,
//     tiktok_url text,
//     website_url text,
//     commissions_enabled boolean default false,
//     commission_blurb text,
//     commission_pricing text,
//     created_at timestamptz default now(),
//     updated_at timestamptz default now()
//   );
//
//   alter table performers enable row level security;
//   create policy "anyone can read performers" on performers for select using (true);
//   create policy "create own profile" on performers for insert to authenticated
//     with check (auth.uid() = user_id);
//   create policy "edit own profile" on performers for update to authenticated
//     using (auth.uid() = user_id) with check (auth.uid() = user_id);
//
//   -- Add performer tagging to events:
//   alter table events add column if not exists performer_ids text[] default '{}';
//
//   -- Booking requests:
//   create table booking_requests (
//     id uuid primary key default gen_random_uuid(),
//     performer_id text not null,
//     requester_id uuid references auth.users(id) on delete set null,
//     requester_name text,
//     requester_email text,
//     message text,
//     event_date text,
//     request_type text default 'booking',
//     status text default 'pending',
//     created_at timestamptz default now()
//   );
//   alter table booking_requests enable row level security;
//   create policy "send booking request" on booking_requests for insert to authenticated
//     with check (auth.uid() = requester_id);
//   create policy "view sent requests" on booking_requests for select to authenticated
//     using (auth.uid() = requester_id);
//   create policy "performer views requests" on booking_requests for select to authenticated
//     using (performer_id in (select id from performers where user_id = auth.uid()));
//
//   -- Storage buckets (Dashboard > Storage):
//   -- "performer-photos"  → Public: ON
//
//   -- Seed the 6 demo performers:
//   insert into performers (id, stage_name, bio, photo_url, booking_info, venmo_handle, instagram_url, tiktok_url, commissions_enabled, commission_blurb, commission_pricing) values
//     ('p1','Miss Nova Gold','High-energy pop + glam. Portland''s reigning queen of the sequin.','https://picsum.photos/seed/nova/300/300','Portland-based. Travel negotiable.','missnovagold','https://instagram.com/missnovagold',null,true,'Custom wig styling + costumes','Wigs from $150+'),
//     ('p2','DJ Velvet','House, disco, vogue beats. Making dance floors dangerous since 2018.','https://picsum.photos/seed/velvet/300/300',null,'djvelvet',null,null,false,null,null),
//     ('p3','Countess LaRoux','Old Hollywood glamour meets downtown grit. Comedy, lip sync, and chaos.','https://picsum.photos/seed/laroux/300/300','Seattle and PNW. Will travel for the right coin.','countesslaroux','https://instagram.com/countesslaroux','https://tiktok.com/@countesslaroux',true,'Vintage-inspired gowns and headpieces','Starting at $200'),
//     ('p4','Prism Bejeweled','Avant-garde looks and performance art. If it makes you think, it''s working.','https://picsum.photos/seed/prism/300/300','San Francisco based. Gallery shows and nightlife.','prismbejeweled','https://instagram.com/prismbejeweled',null,false,null,null),
//     ('p5','Honey Badger','Comedy drag. Absolutely unhinged. You''ve been warned.','https://picsum.photos/seed/honey/300/300','Chicago. Takes no prisoners.','honeybadgerdrag','https://instagram.com/honeybadgerdrag',null,false,null,null),
//     ('p6','Valentina Vex','Ballroom legend. Vogue, runway, realness.','https://picsum.photos/seed/vex/300/300','New York City. Nationwide bookings.','valentinavex','https://instagram.com/valentinavex','https://tiktok.com/@valentinavex',false,null,null);

import { performers as seedPerformers } from '../data/events';
import { getSession, isGuest } from './authStore';
import { supabase } from './supabase';

// ─── Types ────────────────────────────────────────────────────────────────────

export type PerformerRecord = {
  id: string;
  userId?: string;
  stageName: string;
  bio?: string;
  photoUrl?: string;
  bookingInfo?: string;
  instagramUrl?: string;
  tiktokUrl?: string;
  websiteUrl?: string;
  commissionsEnabled?: boolean;
  commissionBlurb?: string;
  commissionPricing?: string;
  phone?: string;
  /** Home base, city level only (e.g. "Portland" / "OR"). Coordinates are filled server-side. */
  homeCity?: string;
  homeState?: string;
  homeLat?: number | null;
  homeLng?: number | null;
  createdAt?: string;
  isPromoted?: boolean;
  promotedUntil?: string | null; // real source of truth for "currently boosted" -- see lib/promotionStore.ts
  // Talent roles — populated via loadTalentRoles()
  roles?: TalentProfileRole[];
};

export type TalentProfileRole = {
  id: string;
  talentId: string;
  roleName: string;
  customName?: string;
  isPrimary: boolean;
};

export type UpcomingShow = {
  id: string;
  title: string;
  datetimeStart: string;
  venueName?: string;
  venueCity?: string;
  price: number;
  imageUrl?: string;
};

// ─── Local cache ──────────────────────────────────────────────────────────────

let _performers: PerformerRecord[] = [];
let _loaded = false;

// ─── Mappers ──────────────────────────────────────────────────────────────────

function rowToPerformer(row: Record<string, any>): PerformerRecord {
  return {
    id:                 row.id,
    userId:             row.user_id,
    stageName:          row.stage_name,
    bio:                row.bio,
    photoUrl:           row.photo_url,
    bookingInfo:        row.booking_info,
    instagramUrl:       row.instagram_url,
    tiktokUrl:          row.tiktok_url,
    websiteUrl:         row.website_url,
    commissionsEnabled: row.commissions_enabled ?? false,
    commissionBlurb:    row.commission_blurb,
    commissionPricing:  row.commission_pricing,
    phone:              row.phone ?? undefined,
    homeCity:           row.home_city ?? undefined,
    homeState:          row.home_state ?? undefined,
    homeLat:            typeof row.home_lat === 'number' ? row.home_lat : null,
    homeLng:            typeof row.home_lng === 'number' ? row.home_lng : null,
    createdAt:          row.created_at,
    isPromoted:         row.is_promoted ?? false,
    promotedUntil:      row.promoted_until,
  };
}

function seedToRecord(p: any): PerformerRecord {
  return {
    id:                 p.id,
    stageName:          p.stageName,
    bio:                p.bio,
    photoUrl:           p.photoUrl,
    bookingInfo:        p.bookingInfo,
    instagramUrl:       p.socials?.instagram,
    tiktokUrl:          p.socials?.tiktok,
    websiteUrl:         p.socials?.website,
    commissionsEnabled: p.commissionsEnabled ?? false,
    commissionBlurb:    p.commissionInfo?.blurb,
    commissionPricing:  p.commissionInfo?.pricingNotes,
  };
}

// ─── Bootstrap ───────────────────────────────────────────────────────────────

/** Load all performers from Supabase into the local cache. Falls back to seed data. */
export async function loadPerformers(): Promise<void> {
  const { data, error } = await supabase
    .from('performers')
    .select('*')
    .order('stage_name', { ascending: true });

  if (error || !data || data.length === 0) {
    _performers = seedPerformers.map(seedToRecord);
    _loaded = true;
    return;
  }

  _performers = data.map(rowToPerformer);
  _loaded = true;
}

// ─── Reads ────────────────────────────────────────────────────────────────────

export function getPerformers(): PerformerRecord[] {
  if (!_loaded) return seedPerformers.map(seedToRecord);
  return _performers;
}

/** Fetch a single performer by ID. Checks cache → Supabase → seed data. */
export async function fetchPerformerById(id: string): Promise<PerformerRecord | null> {
  // Cache hit
  const cached = _performers.find(p => p.id === id);
  if (cached) return cached;

  // Supabase lookup
  const { data, error } = await supabase
    .from('performers')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (!error && data) {
    const record = rowToPerformer(data);
    _performers = [..._performers.filter(p => p.id !== id), record];
    return record;
  }

  // Seed fallback
  const seed = seedPerformers.find((p: any) => p.id === id);
  return seed ? seedToRecord(seed) : null;
}

/** Return the cached performer profile owned by the current user, if any. */
export function getMyPerformerProfile(): PerformerRecord | null {
  const session = getSession();
  if (!session) return null;
  return _performers.find(p => p.userId === session.user.id) ?? null;
}

/** Fetch the current user's performer profile directly from Supabase. */
export async function loadMyPerformerProfile(): Promise<PerformerRecord | null> {
  const session = getSession();
  if (!session || isGuest()) return null;

  // Oldest first + limit(1) instead of maybeSingle(): if an account ever ends
  // up with two rows, maybeSingle() errors and the app wrongly decides the user
  // has NO profile — which shows "Create Talent Profile" and invites a third.
  const { data: rows, error } = await supabase
    .from('performers')
    .select('*')
    .eq('user_id', session.user.id)
    .order('created_at', { ascending: true })
    .limit(1);

  const data = rows?.[0];
  if (error || !data) return null;

  const record = rowToPerformer(data);
  const idx = _performers.findIndex(p => p.id === record.id);
  if (idx >= 0) _performers[idx] = record;
  else _performers.push(record);

  return record;
}

// ─── Mutations ────────────────────────────────────────────────────────────────

// ─── Duplicate guard ─────────────────────────────────────────────────────────
// The database refuses a second profile per account and any stage name that
// matches an existing one (case, spaces, punctuation and accents ignored) —
// see supabase/migrations/20261207_unique_performer_names.sql.

export type StageNameStatus = 'available' | 'taken' | 'unclaimed' | 'unknown';

/** Live check while someone types a stage name. 'unknown' = couldn't check (offline). */
export async function checkStageName(name: string, excludeId?: string): Promise<StageNameStatus> {
  if (!name.trim()) return 'unknown';
  const { data, error } = await supabase.rpc('stage_name_status', {
    p_name: name.trim(),
    p_exclude_id: excludeId ?? null,
  });
  if (error || typeof data !== 'string') return 'unknown';
  return data as StageNameStatus;
}

/** Strip the machine-readable prefix the database puts on its guard errors. */
export function friendlyProfileError(message: string): string {
  const m = message.match(/(STAGE_NAME_TAKEN|STAGE_NAME_UNCLAIMED|ONE_PROFILE_PER_ACCOUNT|STAGE_NAME_REQUIRED):\s*(.*)$/s);
  return m ? m[2] : message;
}

export function isDuplicateProfileError(message: string): boolean {
  return /ONE_PROFILE_PER_ACCOUNT|already have a talent profile/i.test(message);
}

/** Create a brand new performer profile for the current user. */
export async function createPerformerProfile(input: {
  stageName: string;
  bio?: string;
  photoLocalUri?: string;
  bookingInfo?: string;
  instagramUrl?: string;
  tiktokUrl?: string;
  websiteUrl?: string;
  commissionsEnabled?: boolean;
  commissionBlurb?: string;
  commissionPricing?: string;
  phone?: string;
  homeCity?: string;
  homeState?: string;
}): Promise<PerformerRecord> {
  const session = getSession();
  if (!session || isGuest()) throw new Error('Must be signed in to create a profile.');

  // Never create a second profile for the same account.
  const existing = await loadMyPerformerProfile();
  if (existing) throw new Error('You already have a talent profile. Edit that one instead of making a new one.');

  let photoUrl: string | undefined;
  if (input.photoLocalUri) {
    // Photo upload is best-effort — don't abort profile creation if it fails.
    // The most common failure is a missing storage RLS policy; the user can
    // add a photo later via Edit Profile once the policy is applied.
    try {
      photoUrl = await uploadPerformerPhoto(input.photoLocalUri);
    } catch (photoErr: any) {
      console.warn('[performerStore] Photo upload failed (continuing without photo):', photoErr?.message);
    }
  }

  const payload = {
    user_id:             session.user.id,
    stage_name:          input.stageName,
    bio:                 input.bio ?? null,
    photo_url:           photoUrl ?? null,
    booking_info:        input.bookingInfo ?? null,
    instagram_url:       normalizeSocialUrl(input.instagramUrl, 'instagram'),
    tiktok_url:          normalizeSocialUrl(input.tiktokUrl, 'tiktok'),
    website_url:         input.websiteUrl ?? null,
    commissions_enabled: input.commissionsEnabled ?? false,
    commission_blurb:    input.commissionBlurb ?? null,
    commission_pricing:  input.commissionPricing ?? null,
    phone:               input.phone ?? null,
    home_city:           input.homeCity?.trim() || null,
    home_state:          input.homeState?.trim().toUpperCase() || null,
  };

  const { data, error } = await supabase
    .from('performers')
    .insert(payload)
    .select()
    .single();

  if (error) throw new Error(friendlyProfileError(error.message));

  const record = rowToPerformer(data);
  _performers = [record, ..._performers];
  return record;
}

/**
 * Turn whatever a performer typed into a working profile link.
 * Accepts "@handle", "handle", "instagram.com/handle" or a full URL.
 * Instagram links never contain "@"; TikTok links always do.
 */
export function normalizeSocialUrl(
  raw: string | null | undefined,
  network: 'instagram' | 'tiktok',
): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  const m = v.match(/^(?:https?:\/\/)?(?:www\.)?(?:instagram\.com|tiktok\.com)\/(.+)$/i);
  if (!m && /^https?:\/\//i.test(v)) return v; // a link to some other site: keep as typed
  const handle = (m ? m[1] : v).split(/[/?#\s]/)[0].replace(/^@+/, '');
  if (!handle) return null;
  return network === 'instagram'
    ? `https://instagram.com/${handle}`
    : `https://tiktok.com/@${handle}`;
}

/** Split "Portland, OR" into city + state. Anything without a comma is treated as just a city. */
export function parseHomeBase(text: string): { homeCity: string; homeState: string } {
  const [city, ...rest] = text.split(',');
  return { homeCity: (city ?? '').trim(), homeState: rest.join(',').trim().toUpperCase() };
}

export function formatHomeBase(p: { homeCity?: string; homeState?: string }): string {
  return [p.homeCity, p.homeState].filter(Boolean).join(', ');
}

/** Ask the server to turn new home cities into map coordinates now instead of within 15 minutes. */
export function requestGeocode(): void {
  supabase.functions.invoke('geocode-events', { body: {} }).catch(() => {});
}

/** Update the current user's performer profile. */
export async function updatePerformerProfile(
  id: string,
  patch: Partial<PerformerRecord> & { photoLocalUri?: string },
): Promise<PerformerRecord> {
  const session = getSession();
  if (!session) throw new Error('Must be signed in.');

  let photoUrl = patch.photoUrl;
  if (patch.photoLocalUri) {
    photoUrl = await uploadPerformerPhoto(patch.photoLocalUri);
  }

  // Only include fields that are explicitly set
  const payload: Record<string, any> = { updated_at: new Date().toISOString() };
  if (patch.stageName !== undefined)          payload.stage_name          = patch.stageName;
  if (patch.bio !== undefined)                payload.bio                 = patch.bio;
  if (photoUrl !== undefined)                 payload.photo_url           = photoUrl;
  if (patch.bookingInfo !== undefined)        payload.booking_info        = patch.bookingInfo;
  if (patch.instagramUrl !== undefined)       payload.instagram_url       = normalizeSocialUrl(patch.instagramUrl, 'instagram');
  if (patch.tiktokUrl !== undefined)          payload.tiktok_url          = normalizeSocialUrl(patch.tiktokUrl, 'tiktok');
  if (patch.websiteUrl !== undefined)         payload.website_url         = patch.websiteUrl;
  if (patch.commissionsEnabled !== undefined) payload.commissions_enabled = patch.commissionsEnabled;
  if (patch.commissionBlurb !== undefined)    payload.commission_blurb    = patch.commissionBlurb;
  if (patch.commissionPricing !== undefined)  payload.commission_pricing  = patch.commissionPricing;
  if (patch.phone !== undefined)              payload.phone               = patch.phone;
  if (patch.homeCity !== undefined)           payload.home_city           = patch.homeCity.trim() || null;
  if (patch.homeState !== undefined)          payload.home_state          = patch.homeState.trim().toUpperCase() || null;
  if (patch.isPromoted !== undefined)         payload.is_promoted         = patch.isPromoted;

  const { data, error } = await supabase
    .from('performers')
    .update(payload)
    .eq('id', id)
    .select()
    .single();

  if (error) throw new Error(friendlyProfileError(error.message));

  const record = rowToPerformer(data);
  const idx = _performers.findIndex(p => p.id === id);
  if (idx >= 0) _performers[idx] = record;

  return record;
}

// ─── Photo upload ─────────────────────────────────────────────────────────────

/**
 * Upload a performer photo to the `performer-photos` Supabase Storage bucket.
 * Returns the public URL.
 */
export async function uploadPerformerPhoto(localUri: string): Promise<string> {
  const ext = localUri.split('.').pop()?.toLowerCase() ?? 'jpg';
  const mimeType = ext === 'png' ? 'image/png' : 'image/jpeg';
  const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

  // React Native doesn't support blob() — use ArrayBuffer instead
  const res = await fetch(localUri);
  const arrayBuffer = await res.arrayBuffer();

  const { error } = await supabase.storage
    .from('performer-photos')
    .upload(fileName, arrayBuffer, { contentType: mimeType, upsert: false });

  if (error) throw new Error(`Photo upload failed: ${error.message}`);

  const { data } = supabase.storage.from('performer-photos').getPublicUrl(fileName);
  return data.publicUrl;
}

// ─── Booking requests ─────────────────────────────────────────────────────────

export type BookingRequestStatus = 'pending' | 'accepted' | 'declined';
export type BookingRequestType   = 'booking' | 'commission';

export type BookingRequest = {
  id: string;
  performerId: string;
  requesterId: string;
  requesterName: string;
  requesterEmail: string;
  message: string;
  eventDate?: string;
  requestType: BookingRequestType;
  status: BookingRequestStatus;
  createdAt: string;
};

function rowToRequest(row: Record<string, any>): BookingRequest {
  return {
    id:             row.id,
    performerId:    row.performer_id,
    requesterId:    row.requester_id,
    requesterName:  row.requester_name,
    requesterEmail: row.requester_email,
    message:        row.message,
    eventDate:      row.event_date ?? undefined,
    requestType:    row.request_type as BookingRequestType,
    status:         row.status as BookingRequestStatus,
    createdAt:      row.created_at,
  };
}

/** Load all booking requests for a given performer ID. */
export async function loadBookingRequests(performerId: string): Promise<BookingRequest[]> {
  const { data, error } = await supabase
    .from('booking_requests')
    .select('*')
    .eq('performer_id', performerId)
    .order('created_at', { ascending: false });

  if (error) {
    console.warn('[performerStore] loadBookingRequests error:', error.message);
    return [];
  }
  return (data ?? []).map(rowToRequest);
}

/** Accept a booking request and notify the requester. */
export async function acceptBookingRequest(requestId: string, performerName: string): Promise<void> {
  const { data, error } = await supabase
    .from('booking_requests')
    .update({ status: 'accepted' })
    .eq('id', requestId)
    .select('requester_id, performer_id, request_type')
    .single();

  if (error) throw new Error(error.message);

  // Notify requester
  try {
    const { addNotification } = await import('./notificationsStore');
    await addNotification({
      userId: data.requester_id,
      type:   'booking_accepted',
      title:  `${performerName} accepted your ${data.request_type} request! 🎉`,
      body:   'Reach out to confirm details.',
      link:   `/performer/${data.performer_id}`,
    });
  } catch (_) {}
}

/** Decline a booking request and notify the requester. */
export async function declineBookingRequest(requestId: string, performerName: string): Promise<void> {
  const { data, error } = await supabase
    .from('booking_requests')
    .update({ status: 'declined' })
    .eq('id', requestId)
    .select('requester_id, performer_id, request_type')
    .single();

  if (error) throw new Error(error.message);

  // Notify requester
  try {
    const { addNotification } = await import('./notificationsStore');
    await addNotification({
      userId: data.requester_id,
      type:   'booking_declined',
      title:  `${performerName} isn't available for your ${data.request_type} request`,
      body:   'Check out other artists on Sequins.',
      link:   `/performer/${data.performer_id}`,
    });
  } catch (_) {}
}

// ─── Talent profile roles ─────────────────────────────────────────────────────

/** Load which roles a talent has listed on their profile. */
export async function loadTalentRoles(talentId: string): Promise<TalentProfileRole[]> {
  const { data, error } = await supabase
    .from('talent_profile_roles')
    .select('*')
    .eq('talent_id', talentId)
    .order('is_primary', { ascending: false });

  if (error) return [];

  return (data ?? []).map(r => ({
    id:         r.id,
    talentId:   r.talent_id,
    roleName:   r.role_name,
    customName: r.custom_name ?? undefined,
    isPrimary:  r.is_primary ?? false,
  }));
}

/** Save (replace) the full set of roles for a talent. */
export async function saveTalentRoles(
  talentId: string,
  roles: { roleName: string; customName?: string; isPrimary?: boolean }[],
): Promise<void> {
  // Delete existing then re-insert
  await supabase.from('talent_profile_roles').delete().eq('talent_id', talentId);

  if (roles.length === 0) return;

  const rows = roles.map((r, i) => ({
    talent_id:   talentId,
    role_name:   r.roleName,
    custom_name: r.customName ?? null,
    is_primary:  r.isPrimary ?? i === 0,
  }));

  const { error } = await supabase.from('talent_profile_roles').insert(rows);
  if (error) throw new Error(error.message);
}

// ─── Upcoming shows ───────────────────────────────────────────────────────────

/**
 * Fetch upcoming events for a performer.
 * Queries Supabase events with performer_ids containing this performer,
 * then falls back to static seed events for seed performers.
 */
export async function fetchPerformerUpcomingShows(performerId: string): Promise<UpcomingShow[]> {
  const now = new Date().toISOString();

  // Try Supabase events (requires performer_ids column — see SQL setup above)
  const { data, error } = await supabase
    .from('events')
    .select('id, title, datetime_start, venue_name, venue_city, ticket_price, image_url')
    .contains('performer_ids', [performerId])
    .gte('datetime_start', now)
    .order('datetime_start', { ascending: true })
    .limit(5);

  if (!error && data && data.length > 0) {
    return data.map(row => ({
      id:            row.id as string,
      title:         row.title as string,
      datetimeStart: row.datetime_start as string,
      venueName:     row.venue_name as string | undefined,
      venueCity:     row.venue_city as string | undefined,
      price:         (row.ticket_price as number) ?? 0,
      imageUrl:      row.image_url as string | undefined,
    }));
  }

  // Seed-data fallback for demo performers
  const { events: seedEvents } = require('../data/events') as typeof import('../data/events');
  return seedEvents
    .filter(e => e.performerIds?.includes(performerId) && e.dateTimeStart >= now)
    .map(e => ({
      id:            e.id,
      title:         e.title,
      datetimeStart: e.dateTimeStart,
      venueName:     e.venueName,
      venueCity:     e.city,
      price:         e.price,
      imageUrl:      e.imageUrl,
    }))
    .slice(0, 5);
}

/** Applies a paid boost after the Stripe payment sheet reports success.
 *  The server checks the payment and sets promoted_until (the app can't
 *  write those columns any more). */
export async function markPerformerPromoted(
  _performerId: string,
  paymentIntentId: string,
  _days: number,
): Promise<void> {
  const { data: res, error } = await supabase.functions.invoke('confirm-promotion', {
    body: { paymentIntentId },
  });
  if (error || res?.error) throw new Error(res?.error ?? error?.message ?? 'Could not apply the boost.');
}
