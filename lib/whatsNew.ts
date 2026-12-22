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
  '1.3.1': {
    headline: 'Meet the talent 💃',
    items: [
      {
        emoji: '🖼️',
        title: 'Talent cards',
        body: 'Discover now shows performers as photo cards. Prefer the list? Tap the rows button and we’ll remember.',
      },
      {
        emoji: '🏠',
        title: 'Performers: add your home base',
        body: 'Your city now shows on your card, so local fans and hosts can find you. Add it under Edit Profile.',
      },
      {
        emoji: '🔎',
        title: 'Search by role',
        body: 'Looking for a DJ or an MC? Type it in the Talent search.',
      },
    ],
  },
  '1.3.0': {
    headline: 'Settle Show 💸',
    items: [
      {
        emoji: '🔒',
        title: 'Ticket money waits for the show',
        body: 'Hosts: ticket sales are now held until your show is over, so refunds and cancellations never come out of your pocket.',
      },
      {
        emoji: '💸',
        title: 'Pay your whole lineup in one tap',
        body: 'After the show, open Settle in Organize. Everyone gets the pay they agreed to, you get the rest. Forget to settle? We do it for you 48 hours after the show.',
      },
      {
        emoji: '🔢',
        title: 'See your app version',
        body: 'The version and build number are at the bottom of your Profile, handy if you ever need help.',
      },
    ],
  },
  '1.2.1': {
    headline: 'Make your profile yours ✨',
    items: [
      {
        emoji: '📷',
        title: 'Add your photo',
        body: 'Tap the circle at the top of your Profile to add or change your picture, whether you’re a fan, talent or host.',
      },
      {
        emoji: '🔄',
        title: 'Your details come with you',
        body: 'Switching between Talent and Host? Your name, city and bio are filled in for you. Change anything, or tap Clear all to start fresh.',
      },
    ],
  },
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

// Compare "1.2.10" style versions numerically. <0 if a<b, 0 if equal, >0 if a>b.
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The release to show right now, or null. Only for signed-in (non-guest)
 * accounts older than a day, so brand-new users don't get an "update" card.
 * Brand-new accounts are marked as seen so they never get this version's card.
 * Someone who skipped versions (e.g. 1.1.0 → 1.2.1) gets every announced
 * release they missed in one card, newest first, under the current headline.
 */
export async function getPendingWhatsNew(): Promise<WhatsNewRelease | null> {
  const version = currentVersion();
  const release = RELEASES[version];
  if (!release) return null;
  const session = getSession();
  if (!session || isGuest()) return null;
  try {
    const seen = await AsyncStorage.getItem(SEEN_KEY);
    if (seen === version) return null;
    const created = Date.parse((session.user as any)?.created_at ?? '');
    if (!Number.isNaN(created) && Date.now() - created < DAY) {
      await AsyncStorage.setItem(SEEN_KEY, version);
      return null;
    }
    const missed = Object.keys(RELEASES)
      .filter(v => compareVersions(v, version) <= 0 && (!seen || compareVersions(v, seen) > 0))
      .sort((a, b) => compareVersions(b, a));
    return { headline: release.headline, items: missed.flatMap(v => RELEASES[v].items) };
  } catch {
    return null;
  }
}

export async function markWhatsNewSeen(): Promise<void> {
  try { await AsyncStorage.setItem(SEEN_KEY, currentVersion()); } catch { /* non-critical */ }
}
