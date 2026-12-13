// lib/locationStore.ts
// "Near you" for Discover. The phone's location (or an area the user searched)
// is kept ON THE DEVICE only — it's used to sort/filter shows and is never sent
// to our servers or saved to anyone's account. Typed area searches are looked up
// by the geocode-events edge function and not stored.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { supabase } from '@/lib/supabase';

export type Area = {
  lat: number;
  lng: number;
  label: string;               // "Portland, OR" or "Near you"
  source: 'device' | 'search';
};

export type Radius = 25 | 50 | 100 | 'any';
export const RADIUS_OPTIONS: Radius[] = [25, 50, 100, 'any'];

const AREA_KEY   = '@sequins/discoverArea';
const RADIUS_KEY = '@sequins/discoverRadius';
const PROMPT_KEY = '@sequins/locationPromptDismissed';

// ~1 km precision is plenty for "how far is this show" and keeps it less precise.
const round = (n: number) => Math.round(n * 100) / 100;

export async function getSavedArea(): Promise<Area | null> {
  try {
    const raw = await AsyncStorage.getItem(AREA_KEY);
    return raw ? (JSON.parse(raw) as Area) : null;
  } catch { return null; }
}

export async function saveArea(area: Area | null) {
  try {
    if (area) await AsyncStorage.setItem(AREA_KEY, JSON.stringify(area));
    else await AsyncStorage.removeItem(AREA_KEY);
  } catch { /* non-critical */ }
}

export async function getSavedRadius(): Promise<Radius> {
  try {
    const raw = await AsyncStorage.getItem(RADIUS_KEY);
    if (raw === 'any') return 'any';
    const n = Number(raw);
    return (n === 25 || n === 50 || n === 100) ? n : 50;
  } catch { return 50; }
}

export async function saveRadius(r: Radius) {
  try { await AsyncStorage.setItem(RADIUS_KEY, String(r)); } catch { /* non-critical */ }
}

export async function wasPromptDismissed(): Promise<boolean> {
  try { return (await AsyncStorage.getItem(PROMPT_KEY)) === 'true'; } catch { return false; }
}

export async function dismissPrompt() {
  try { await AsyncStorage.setItem(PROMPT_KEY, 'true'); } catch { /* non-critical */ }
}

/** True if the user already said yes in Settings (so we can refresh silently). */
export async function hasLocationPermission(): Promise<boolean> {
  try {
    const { status } = await Location.getForegroundPermissionsAsync();
    return status === 'granted';
  } catch { return false; }
}

export type DeviceResult =
  | { ok: true; area: Area }
  | { ok: false; reason: 'denied' | 'blocked' | 'unavailable' };

/**
 * Ask for (or reuse) "while using the app" location and turn it into an Area.
 * `ask: false` never shows the system prompt — used to refresh on app open.
 */
export async function getDeviceArea(ask = true): Promise<DeviceResult> {
  try {
    let perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') {
      if (!ask) return { ok: false, reason: 'denied' };
      if (!perm.canAskAgain) return { ok: false, reason: 'blocked' };
      perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') {
        return { ok: false, reason: perm.canAskAgain ? 'denied' : 'blocked' };
      }
    }
    const pos =
      (await Location.getLastKnownPositionAsync({ maxAge: 30 * 60_000 })) ??
      (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
    if (!pos) return { ok: false, reason: 'unavailable' };

    const lat = round(pos.coords.latitude);
    const lng = round(pos.coords.longitude);
    let label = 'Near you';
    try {
      const [place] = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng });
      const city = place?.city || place?.subregion || place?.district;
      if (city) label = [city, place?.region].filter(Boolean).join(', ');
    } catch { /* label stays "Near you" */ }

    return { ok: true, area: { lat, lng, label, source: 'device' } };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

/** Look up a typed city, ZIP code or neighborhood. */
export async function searchArea(query: string): Promise<{ area?: Area; error?: string }> {
  const q = query.trim();
  if (q.length < 2) return { error: 'Type a city or ZIP code.' };
  const { data, error } = await supabase.functions.invoke('geocode-events', { body: { query: q } });
  if (error || !data || typeof data.lat !== 'number') {
    return { error: 'We couldn’t find that place. Try a city name or ZIP code.' };
  }
  return { area: { lat: data.lat, lng: data.lng, label: data.label || q, source: 'search' } };
}

/** Straight-line distance in miles (haversine). */
export function distanceMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 3958.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function formatMiles(mi: number): string {
  if (mi < 1) return 'Under 1 mi';
  if (mi < 10) return `${mi.toFixed(1).replace(/\.0$/, '')} mi`;
  return `${Math.round(mi)} mi`;
}
