// lib/whatsNew.ts
// One-time "What's new" card shown to returning, signed-in users the first time
// they open a new app version. Add an entry to RELEASES each time an update
// has something worth announcing; versions without an entry show nothing.
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { getSession, isGuest } from '@/lib/authStore';

export type WhatsNewItem = { emoji: string; title: string; body: string };
export type WhatsNewRelease = { headline: string; items: WhatsNewItem[] };

export const RELEASES: Record<string, WhatsNewRelease> = {
  '1.2.0': {
    headline: 'Shows near you ✨',
    items: [
      {
        emoji: '📍',
        title: 'Closest shows first',
        body: 'Share your location and Discover puts the nearest shows at the top, with how far away each one is. Your location stays on your phone.',
      },
      {
        emoji: '🔎',
        title: 'Search any area',
        body: 'Planning a trip? Type a city or ZIP code and pick how far to look: 25, 50 or 100 miles.',
      },
      {
        emoji: '🎟️',
        title: 'Get tickets in one tap',
        body: 'Shows we list from venues now have a button that takes you straight to their ticket page.',
      },
      {
        emoji: '💃',
        title: 'Find local talent',
        body: 'Performers can add their home city, and the Talent tab shows who’s nearest to you.',
      },
    ],
  },
};

const SEEN_KEY = '@sequins/whatsNewSeenVersion';
const DAY = 24 * 60 * 60 * 1000;

export function currentVersion(): string {
  return Constants.expoConfig?.version ?? '';
}

/**
 * The release to show right now, or null. Only for signed-in (non-guest)
 * accounts older than a day, so brand-new users don't get an "update" card.
 * Brand-new accounts are marked as seen so they never get this version's card.
 */
export async function getPendingWhatsNew(): Promise<WhatsNewRelease | null> {
  const version = currentVersion();
  const release = RELEASES[version];
  if (!release) return null;
  const session = getSession();
  if (!session || isGuest()) return null;
  try {
    if ((await AsyncStorage.getItem(SEEN_KEY)) === version) return null;
    const created = Date.parse((session.user as any)?.created_at ?? '');
    if (!Number.isNaN(created) && Date.now() - created < DAY) {
      await AsyncStorage.setItem(SEEN_KEY, version);
      return null;
    }
  } catch {
    return null;
  }
  return release;
}

export async function markWhatsNewSeen(): Promise<void> {
  try { await AsyncStorage.setItem(SEEN_KEY, currentVersion()); } catch { /* non-critical */ }
}
