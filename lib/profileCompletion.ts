// lib/profileCompletion.ts
// What makes a talent profile "complete". Shared by the create screen, edit
// screen, the owner's view of their public page, and the Profile tab row so
// the percentage is the same everywhere.
import type { ProgressItem } from '../components/ProgressMeter';

export type ProfileFields = {
  stageName?: string | null;
  photo?: boolean;            // has an uploaded or newly picked photo
  bio?: string | null;
  bookingInfo?: string | null;
  instagramUrl?: string | null;
  tiktokUrl?: string | null;
  websiteUrl?: string | null;
  rolesCount?: number;        // talent roles selected (undefined = unknown, counted as not done)
};

const filled = (v?: string | null) => !!v && v.trim().length > 0;

export function performerProgressItems(
  f: ProfileFields,
  onPress?: (key: string) => void,
): ProgressItem[] {
  const tap = onPress ? (key: string) => () => onPress(key) : () => undefined;
  return [
    { key: 'name',   label: 'Stage name',                 done: filled(f.stageName),  onPress: tap('name') },
    { key: 'photo',  label: 'Add a profile photo',        done: !!f.photo,            onPress: tap('photo'),
      hint: 'fans and hosts scroll right past blank circles' },
    { key: 'bio',    label: 'Write a short bio',          done: filled(f.bio) && (f.bio!.trim().length >= 20), onPress: tap('bio'),
      hint: 'a sentence or two about your vibe' },
    { key: 'roles',  label: 'Pick your talent roles',     done: (f.rolesCount ?? 0) > 0, onPress: tap('roles'),
      hint: 'hosts search by role when they book' },
    { key: 'where',  label: 'Add where you’re based',     done: filled(f.bookingInfo), onPress: tap('where'),
      hint: 'so local hosts find you' },
    { key: 'social', label: 'Link your Instagram or TikTok', done: filled(f.instagramUrl) || filled(f.tiktokUrl) || filled(f.websiteUrl), onPress: tap('social'),
      hint: 'lets fans see your looks' },
  ];
}
