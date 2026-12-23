// lib/talentLayout.ts
// How Discover shows talent: photo cards (default) or the detailed rows.
// Remembered on this device.
import AsyncStorage from '@react-native-async-storage/async-storage';

export type TalentLayout = 'cards' | 'rows';

const LAYOUT_KEY = '@sequins/talentLayout';

export async function getSavedTalentLayout(): Promise<TalentLayout> {
  try {
    return (await AsyncStorage.getItem(LAYOUT_KEY)) === 'rows' ? 'rows' : 'cards';
  } catch { return 'cards'; }
}

export async function saveTalentLayout(layout: TalentLayout) {
  try { await AsyncStorage.setItem(LAYOUT_KEY, layout); } catch { /* non-critical */ }
}

/** Three across on phones; more on iPad so the cards don't get huge. */
export function talentColumns(windowWidth: number): number {
  return windowWidth >= 700 ? 5 : 3;
}

/** Split a list into rows of `size` for a grid. The last row may be short. */
export function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}
