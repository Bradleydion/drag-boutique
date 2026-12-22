// app/(tabs)/discover.tsx
// Live event feed from Supabase — promoted events float first,
// city filter derived from real data, following feed wired to performer IDs.
// 1.2.0: "near you" — location prompt, nearest-first, search an area + distance,
// searchable city picker (replaces the city pill row, which doesn't scale).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Link, router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { EventCard } from '@/components/EventCard';
import { TalentCard } from '@/components/TalentCard';
import { loadEvents, type EventRecord } from '@/lib/eventsStore';
import { getFollowedIds } from '@/lib/followStore';
import { formatHomeBase, loadPerformers, getPerformers, talentRoleName, type PerformerRecord } from '@/lib/performerStore';
import { chunk, getSavedTalentLayout, saveTalentLayout, talentColumns, type TalentLayout } from '@/lib/talentLayout';
import { isCurrentlyPromoted } from '@/lib/promotionStore';
import { isGuest } from '@/lib/authStore';
import { filterBlockedEvents, filterBlockedPerformers, loadModeration } from '@/lib/moderationStore';
import { getRole } from '@/lib/userStore';
import {
  RADIUS_OPTIONS,
  dismissPrompt,
  distanceMiles,
  formatMiles,
  getDeviceArea,
  getSavedArea,
  getSavedRadius,
  hasLocationPermission,
  saveArea,
  saveRadius,
  searchArea,
  wasPromptDismissed,
  type Area,
  type Radius,
} from '@/lib/locationStore';
import { colors } from '../../src/theme/colors';

const FAN_NUDGE_KEY = '@sequins/fanNudgeDismissed';

type DiscoverMode = 'events' | 'talent' | 'both';

/** One line of the results list. Talent cards are grouped into lines of three. */
type ListItem =
  | { type: 'event'; event: EventRecord }
  | { type: 'talent-header' }
  | { type: 'talent-row'; performer: PerformerRecord }
  | { type: 'talent-cards'; performers: PerformerRecord[] };

function listItemKey(item: ListItem): string {
  switch (item.type) {
    case 'event':         return `event-${item.event.id}`;
    case 'talent-header': return 'talent-header';
    case 'talent-row':    return `talent-${item.performer.id}`;
    case 'talent-cards':  return `talent-cards-${item.performers[0].id}`;
  }
}

// ─── Filter types ─────────────────────────────────────────────────────────────

type DateFilter = 'all' | 'this-week' | 'this-month';
type SortBy     = 'nearest' | 'date' | 'price-asc' | 'price-desc';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Miles from the chosen area to a performer's home city, or null if either is unknown. */
function talentDistance(p: PerformerRecord, area: Area | null): number | null {
  if (!area || typeof p.homeLat !== 'number' || typeof p.homeLng !== 'number') return null;
  return distanceMiles(area, { lat: p.homeLat, lng: p.homeLng });
}

/** Miles from the chosen area to the event's venue, or null if either is unknown. */
function eventDistance(e: EventRecord, area: Area | null): number | null {
  if (!area || typeof e.venue?.lat !== 'number' || typeof e.venue?.lng !== 'number') return null;
  return distanceMiles(area, { lat: e.venue.lat, lng: e.venue.lng });
}

function filterAndSort(
  allEvents: EventRecord[],
  query: string,
  city: string,
  dateFilter: DateFilter,
  sortBy: SortBy,
  area: Area | null,
  radius: Radius,
): EventRecord[] {
  const now = Date.now();
  const todayStart = startOfDay(new Date());
  const weekEnd  = todayStart + 7  * 86_400_000;
  const monthEnd = todayStart + 30 * 86_400_000;
  const q = query.toLowerCase().trim();
  const dist = new Map<string, number | null>();
  for (const e of allEvents) dist.set(e.id, eventDistance(e, area));

  const filtered = allEvents.filter(e => {
    if (!e.datetimeStart || new Date(e.datetimeStart).getTime() < now) return false;

    if (q) {
      const haystack = [
        e.title,
        e.venue?.name,
        e.venue?.city,
        e.venue?.state,
        e.description,
        e.hostName,
      ].filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    if (city !== 'All Cities') {
      const evCity = [e.venue?.city, e.venue?.state].filter(Boolean).join(', ');
      if (evCity !== city) return false;
    } else if (area && radius !== 'any') {
      // Distance filter only applies when no specific city is picked.
      // A show we can't place yet (just published, or an address we couldn't look
      // up) stays in the list: better shown without a distance than hidden.
      const d = dist.get(e.id);
      if (d != null && d > radius) return false;
    }

    const t = new Date(e.datetimeStart).getTime();
    if (dateFilter === 'this-week'  && t > weekEnd)  return false;
    if (dateFilter === 'this-month' && t > monthEnd) return false;

    return true;
  });

  const byDate = (a: EventRecord, b: EventRecord) =>
    new Date(a.datetimeStart!).getTime() - new Date(b.datetimeStart!).getTime();

  // Promoted always float to top (only while the paid boost hasn't expired);
  // within each group apply user's sort
  return filtered.sort((a, b) => {
    const aPromoted = isCurrentlyPromoted(a.isPromoted, a.promotedUntil);
    const bPromoted = isCurrentlyPromoted(b.isPromoted, b.promotedUntil);
    if (aPromoted && !bPromoted) return -1;
    if (!aPromoted && bPromoted) return 1;
    if (sortBy === 'price-asc')  return (a.ticketing?.price ?? 0) - (b.ticketing?.price ?? 0);
    if (sortBy === 'price-desc') return (b.ticketing?.price ?? 0) - (a.ticketing?.price ?? 0);
    if (sortBy === 'nearest' && area) {
      const da = dist.get(a.id), db = dist.get(b.id);
      if (da == null && db != null) return 1;
      if (db == null && da != null) return -1;
      if (da != null && db != null) {
        // Shows within ~2 mi of each other count as "same spot" — soonest first.
        if (Math.abs(da - db) > 2) return da - db;
      }
    }
    return byDate(a, b);
  });
}

// ─── Pill ─────────────────────────────────────────────────────────────────────

function Pill({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        paddingHorizontal: 14, paddingVertical: 8,
        borderRadius: 20, borderWidth: 1,
        borderColor: active ? colors.teal : colors.border,
        backgroundColor: active ? colors.teal + '22' : colors.surface,
        marginRight: 8, marginVertical: 4, alignSelf: 'center',
      }}
    >
      <Text style={{
        color: active ? colors.teal : colors.textSecondary,
        fontWeight: active ? '700' : '400',
        fontSize: 13, lineHeight: 18,
      }}>
        {label}
      </Text>
    </Pressable>
  );
}

// ─── Cards / rows switch ──────────────────────────────────────────────────────

function LayoutToggle({ value, onChange }: { value: TalentLayout; onChange: (v: TalentLayout) => void }) {
  return (
    <View style={{ flexDirection: 'row', borderRadius: 10, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
      {([['cards', 'grid', 'Show talent as cards'], ['rows', 'list', 'Show talent as rows']] as const).map(([val, icon, label]) => (
        <Pressable
          key={val}
          onPress={() => onChange(val)}
          hitSlop={6}
          testID={`talent-layout-${val}`}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ selected: value === val }}
          style={{ paddingHorizontal: 12, paddingVertical: 7, backgroundColor: value === val ? colors.teal : colors.surface }}
        >
          <Ionicons name={icon} size={17} color={value === val ? colors.offWhite : colors.textMuted} />
        </Pressable>
      ))}
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function Discover() {
  const [allEvents, setAllEvents]   = useState<EventRecord[]>([]);
  const [allTalent, setAllTalent]   = useState<PerformerRecord[]>([]);
  const [loading,   setLoading]     = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [mode,      setMode]        = useState<DiscoverMode>('events');

  const [talentLayout, setTalentLayout] = useState<TalentLayout>('cards');
  const columns = talentColumns(useWindowDimensions().width);
  const hasLoaded = useRef(false);

  useEffect(() => { getSavedTalentLayout().then(setTalentLayout); }, []);

  function pickTalentLayout(next: TalentLayout) {
    setTalentLayout(next);
    saveTalentLayout(next);
  }

  const [query,      setQuery]      = useState('');
  const [city,       setCity]       = useState('All Cities');
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [sortBy,     setSortBy]     = useState<SortBy>('date');

  // ── Near you ──
  const [area,       setArea]       = useState<Area | null>(null);
  const [radius,     setRadius]     = useState<Radius>(50);
  const [promptHidden, setPromptHidden] = useState(true);
  const [locNote,    setLocNote]    = useState<string | null>(null);
  const [locBusy,    setLocBusy]    = useState(false);
  const [sheetOpen,  setSheetOpen]  = useState(false);
  const [areaQuery,  setAreaQuery]  = useState('');
  const [areaError,  setAreaError]  = useState<string | null>(null);
  const [cityQuery,  setCityQuery]  = useState('');

  useEffect(() => {
    (async () => {
      const [saved, savedRadius, dismissed] = await Promise.all([
        getSavedArea(), getSavedRadius(), wasPromptDismissed(),
      ]);
      setRadius(savedRadius);
      if (saved) { setArea(saved); setSortBy('nearest'); }
      setPromptHidden(dismissed || !!saved);
      // If they chose "my location" before and still allow it, refresh quietly.
      if (saved?.source === 'device' && await hasLocationPermission()) {
        const r = await getDeviceArea(false);
        if (r.ok) { setArea(r.area); saveArea(r.area); }
      }
    })();
  }, []);

  function applyArea(next: Area) {
    setArea(next);
    saveArea(next);
    setCity('All Cities');
    setSortBy('nearest');
    setPromptHidden(true);
    setLocNote(null);
  }

  async function useMyLocation() {
    setLocBusy(true);
    const r = await getDeviceArea(true);
    setLocBusy(false);
    if (r.ok) { applyArea(r.area); setSheetOpen(false); return; }
    setLocNote(
      r.reason === 'blocked'
        ? 'Location is turned off for Sequins. You can turn it on in Settings, or search a city or ZIP instead.'
        : r.reason === 'denied'
          ? 'No problem. You can search a city or ZIP code instead.'
          : 'We couldn’t get your location right now. Try searching a city or ZIP code.',
    );
  }

  async function runAreaSearch() {
    setAreaError(null);
    setLocBusy(true);
    const r = await searchArea(areaQuery);
    setLocBusy(false);
    if (r.area) { applyArea(r.area); setAreaQuery(''); setSheetOpen(false); }
    else setAreaError(r.error ?? 'Couldn’t find that place.');
  }

  function pickRadius(r: Radius) {
    setRadius(r);
    saveRadius(r);
  }

  function pickCity(c: string) {
    setCity(c);
    setSheetOpen(false);
    setCityQuery('');
    if (c !== 'All Cities') { setPromptHidden(true); dismissPrompt(); }
  }

  function notNow() {
    setPromptHidden(true);
    dismissPrompt();
  }

  // Fan profile nudge — start as true (hidden) to avoid a flash before AsyncStorage loads.
  const [nudgeDismissed, setNudgeDismissed] = useState(true);

  useEffect(() => {
    AsyncStorage.getItem(FAN_NUDGE_KEY).then(val => {
      setNudgeDismissed(val === 'true');
    });
  }, []);

  async function dismissNudge() {
    setNudgeDismissed(true);
    await AsyncStorage.setItem(FAN_NUDGE_KEY, 'true');
  }

  async function fetchAll(isRefresh = false) {
    // Only the first load shows the full-screen spinner. Coming back to this tab
    // updates quietly, so people keep their place in the list.
    if (isRefresh) setRefreshing(true);
    else if (!hasLoaded.current) setLoading(true);
    const [evData] = await Promise.all([
      loadEvents(),
      loadPerformers(),
      loadModeration().catch(() => {}),
    ]);
    // Hide anything from accounts I blocked, and anything I reported.
    setAllEvents(filterBlockedEvents(evData));
    setAllTalent(filterBlockedPerformers(getPerformers()));
    hasLoaded.current = true;
    setRefreshing(false);
    setLoading(false);
  }

  // Reload whenever tab comes into focus
  useFocusEffect(useCallback(() => { fetchAll(); }, []));

  // Derive city list from live events
  const cityOptions = useMemo(() => {
    const cities = Array.from(new Set(
      allEvents
        .map(e => [e.venue?.city, e.venue?.state].filter(Boolean).join(', '))
        .filter(Boolean),
    )).sort();
    return ['All Cities', ...cities];
  }, [allEvents]);

  // Following feed — events where any followed performer is tagged
  const followedEvents = useMemo(() => {
    const followedIds = getFollowedIds();
    if (followedIds.length === 0) return [];
    const now = Date.now();
    return allEvents
      .filter(e =>
        e.datetimeStart &&
        new Date(e.datetimeStart).getTime() > now &&
        (e.performerIds ?? []).some(pid => followedIds.includes(pid)),
      )
      .slice(0, 10);
  }, [allEvents]);

  const results = useMemo(
    () => filterAndSort(allEvents, query, city, dateFilter, sortBy, area, radius),
    [allEvents, query, city, dateFilter, sortBy, area, radius],
  );

  const talentResults = useMemo(() => {
    const q = query.toLowerCase().trim();
    return allTalent
      .filter(p => !q || [p.stageName, formatHomeBase(p), ...(p.roles ?? []).map(talentRoleName)]
        .join(' ').toLowerCase().includes(q))
      .sort((a, b) => {
        const aPromoted = isCurrentlyPromoted(a.isPromoted, a.promotedUntil);
        const bPromoted = isCurrentlyPromoted(b.isPromoted, b.promotedUntil);
        if (aPromoted && !bPromoted) return -1;
        if (!aPromoted && bPromoted) return 1;
        // Nearest first when we know where the fan is; talent without a home city goes last.
        // (Never hidden by the distance filter — most profiles don't have a city yet.)
        const da = talentDistance(a, area), db = talentDistance(b, area);
        if (da == null && db != null) return 1;
        if (db == null && da != null) return -1;
        if (da != null && db != null) return da - db;
        return 0;
      });
  }, [allTalent, query, area]);

  const defaultSort: SortBy = area ? 'nearest' : 'date';
  const activeFilterCount = [
    city !== 'All Cities',
    dateFilter !== 'all',
    sortBy !== defaultSort,
  ].filter(Boolean).length;

  const filteredCities = useMemo(() => {
    const q = cityQuery.toLowerCase().trim();
    return cityOptions.filter(c => c !== 'All Cities' && (!q || c.toLowerCase().includes(q)));
  }, [cityOptions, cityQuery]);

  const areaSummary = city !== 'All Cities'
    ? city
    : area
      ? `${radius === 'any' ? 'All distances from' : `Within ${radius} mi of`} ${area.label}`
      : 'All cities';

  const showEvents = mode === 'events' || mode === 'both';
  const showTalent = mode === 'talent' || mode === 'both';

  const listItems = useMemo<ListItem[]>(() => {
    const events: ListItem[] = showEvents ? results.map(event => ({ type: 'event', event })) : [];
    if (!showTalent) return events;
    const talent: ListItem[] = talentLayout === 'cards'
      ? chunk(talentResults, columns).map(performers => ({ type: 'talent-cards', performers }))
      : talentResults.map(performer => ({ type: 'talent-row', performer }));
    return [...events, { type: 'talent-header' }, ...talent];
  }, [showEvents, showTalent, results, talentResults, talentLayout, columns]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }} edges={['left', 'right', 'bottom']}>

      {/* ── Fan profile nudge ────────────────────────────────────────────── */}
      {getRole() === 'fan' && !isGuest() && !nudgeDismissed && (
        <View style={{
          marginHorizontal: 16,
          marginTop: 10,
          marginBottom: 2,
          backgroundColor: colors.teal + '18',
          borderRadius: 14,
          padding: 14,
          flexDirection: 'row',
          alignItems: 'flex-start',
          borderWidth: 1,
          borderColor: colors.teal + '55',
          gap: 12,
        }}>
          <Text style={{ fontSize: 22, lineHeight: 28 }}>✦</Text>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.teal, fontWeight: '800', fontSize: 14, marginBottom: 3 }}>
              Complete your profile
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 12, lineHeight: 17 }}>
              Add your name, save payment info for easy checkout, and share a bit about yourself.
            </Text>
            <Pressable onPress={() => router.push('/(tabs)/profile')} style={{ marginTop: 8 }}>
              <Text style={{ color: colors.teal, fontWeight: '700', fontSize: 13 }}>
                Set up your profile →
              </Text>
            </Pressable>
          </View>
          <Pressable onPress={dismissNudge} hitSlop={10} style={{ paddingTop: 2 }}>
            <Text style={{ color: colors.textMuted, fontSize: 18, lineHeight: 22 }}>✕</Text>
          </Pressable>
        </View>
      )}

      {/* ── Mode toggle ───────────────────────────────────────────────────── */}
      <View style={{ flexDirection: 'row', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, gap: 8 }}>
        {(['events', 'talent', 'both'] as DiscoverMode[]).map(m => (
          <Pressable
            key={m}
            onPress={() => setMode(m)}
            style={{
              flex: 1,
              paddingVertical: 8,
              borderRadius: 10,
              alignItems: 'center',
              backgroundColor: mode === m ? colors.teal : colors.surface,
              borderWidth: 1,
              borderColor: mode === m ? colors.teal : colors.border,
            }}
          >
            <Text style={{
              color: mode === m ? colors.navy : colors.textMuted,
              fontWeight: '800',
              fontSize: 13,
              textTransform: 'capitalize',
            }}>{m === 'both' ? 'Both' : m === 'events' ? 'Events' : 'Talent'}</Text>
          </Pressable>
        ))}
      </View>

      {/* ── Search bar ────────────────────────────────────────────────────── */}
      <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10 }}>
        <View style={{
          flexDirection: 'row', alignItems: 'center',
          backgroundColor: colors.surface, borderRadius: 12,
          borderWidth: 1, borderColor: colors.border,
          paddingHorizontal: 12, gap: 8,
        }}>
          <Text style={{ fontSize: 16, color: colors.textMuted }}>🔍</Text>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={mode === 'talent' ? 'Search names, roles, cities…' : 'Search events, venues, cities…'}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={{ flex: 1, color: colors.textPrimary, fontSize: 15, paddingVertical: 11 }}
          />
          {query.length > 0 && (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <Text style={{ color: colors.textMuted, fontSize: 18, lineHeight: 22 }}>✕</Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* ── Near you prompt (first visit) ─────────────────────────────────── */}
      {!area && !promptHidden && (
        <View style={{
          marginHorizontal: 16, marginBottom: 8, padding: 14, borderRadius: 14,
          backgroundColor: colors.teal + '18', borderWidth: 1, borderColor: colors.teal + '55',
        }}>
          <Text style={{ color: colors.teal, fontWeight: '800', fontSize: 15 }}>📍 See shows near you</Text>
          <Text style={{ color: colors.textSecondary, fontSize: 13, lineHeight: 18, marginTop: 4 }}>
            Share your location and we’ll put the closest shows first. It stays on your phone. We never save it or share it.
          </Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
            <Pressable
              onPress={useMyLocation}
              disabled={locBusy}
              style={{ flex: 1, backgroundColor: colors.teal, borderRadius: 10, paddingVertical: 10, alignItems: 'center' }}
            >
              {locBusy
                ? <ActivityIndicator color={colors.navy} />
                : <Text style={{ color: colors.navy, fontWeight: '800', fontSize: 14 }}>Use my location</Text>}
            </Pressable>
            <Pressable
              onPress={() => setSheetOpen(true)}
              style={{ flex: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center', borderWidth: 1, borderColor: colors.teal }}
            >
              <Text style={{ color: colors.teal, fontWeight: '700', fontSize: 14 }}>Pick a city</Text>
            </Pressable>
          </View>
          <Pressable onPress={notNow} hitSlop={8} style={{ alignSelf: 'center', marginTop: 10 }}>
            <Text style={{ color: colors.textMuted, fontSize: 13 }}>Not now</Text>
          </Pressable>
          {!!locNote && (
            <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 8, lineHeight: 17 }}>{locNote}</Text>
          )}
        </View>
      )}

      {/* ── Area / city bar (events: filter + sort; talent: sort by distance) ── */}
      {(
        <Pressable
          onPress={() => setSheetOpen(true)}
          style={{
            marginHorizontal: 16, marginBottom: 4, paddingHorizontal: 12, paddingVertical: 10,
            borderRadius: 12, borderWidth: 1,
            borderColor: area || city !== 'All Cities' ? colors.teal : colors.border,
            backgroundColor: colors.surface,
            flexDirection: 'row', alignItems: 'center', gap: 8,
          }}
        >
          <Text style={{ fontSize: 15 }}>📍</Text>
          <Text style={{ flex: 1, color: colors.textPrimary, fontSize: 14, fontWeight: '600' }} numberOfLines={1}>
            {areaSummary}
          </Text>
          <Text style={{ color: colors.teal, fontSize: 13, fontWeight: '700' }}>Change</Text>
        </Pressable>
      )}

      {/* ── Date + Sort pills (these only apply to events) ─────────────────── */}
      {showEvents && <ScrollView
        horizontal showsHorizontalScrollIndicator={false}
        style={{ flexShrink: 0, height: 52, marginBottom: 4 }}
        contentContainerStyle={{ paddingHorizontal: 16, alignItems: 'center' }}
      >
        {([
          ['all',        'Any Date'],
          ['this-week',  'This Week'],
          ['this-month', 'This Month'],
        ] as [DateFilter, string][]).map(([val, label]) => (
          <Pill key={val} label={label} active={dateFilter === val} onPress={() => setDateFilter(val)} />
        ))}

        <View style={{ width: 1, height: 20, backgroundColor: colors.border, marginHorizontal: 8 }} />

        {([
          ...(area ? [['nearest', 'Nearest'] as [SortBy, string]] : []),
          ['date',       'Soonest'],
          ['price-asc',  'Price ↑'],
          ['price-desc', 'Price ↓'],
        ] as [SortBy, string][]).map(([val, label]) => (
          <Pill key={val} label={label} active={sortBy === val} onPress={() => setSortBy(val)} />
        ))}
      </ScrollView>}

      {loading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="large" color={colors.teal} />
          <Text style={{ color: colors.textMuted, marginTop: 12, fontSize: 14 }}>Finding shows near you…</Text>
        </View>
      ) : (
        <FlatList
          data={listItems}
          keyExtractor={listItemKey}
          ListHeaderComponent={showEvents && !showTalent ? (
            <View>
              {/* Following feed */}
              {followedEvents.length > 0 && (
                <View style={{ marginBottom: 8 }}>
                  <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8, textTransform: 'uppercase', letterSpacing: 0.8 }}>
                    Following
                  </Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 12, paddingBottom: 4 }}>
                    {followedEvents.map(event => (
                      <Link key={event.id} href={`/event/${event.id}`} asChild>
                        <Pressable style={{ width: 240 }}><EventCard event={event} compact /></Pressable>
                      </Link>
                    ))}
                  </ScrollView>
                </View>
              )}
              {results.length === 0 && area && radius !== 'any' && city === 'All Cities' && (
                <View style={{ marginHorizontal: 16, marginBottom: 10, padding: 14, borderRadius: 12, backgroundColor: colors.surface }}>
                  <Text style={{ color: colors.textPrimary, fontSize: 14, fontWeight: '700' }}>
                    No shows within {radius} mi of {area.label} yet
                  </Text>
                  <Pressable onPress={() => pickRadius('any')} style={{ marginTop: 6 }}>
                    <Text style={{ color: colors.teal, fontSize: 13, fontWeight: '700' }}>Show all distances →</Text>
                  </Pressable>
                </View>
              )}
              {/* Results header */}
              <View style={{ paddingHorizontal: 16, paddingBottom: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                  {results.length === 0 ? 'No events found' : `${results.length} event${results.length === 1 ? '' : 's'}`}
                  {activeFilterCount > 0 ? ` · ${activeFilterCount} filter${activeFilterCount > 1 ? 's' : ''} active` : ''}
                </Text>
                {activeFilterCount > 0 && (
                  <Pressable onPress={() => { setCity('All Cities'); setDateFilter('all'); setSortBy(defaultSort); setQuery(''); }}>
                    <Text style={{ color: colors.teal, fontSize: 13, fontWeight: '700' }}>Clear all</Text>
                  </Pressable>
                )}
              </View>
            </View>
          ) : null}
          renderItem={({ item }) => {
            if (item.type === 'talent-header') {
              return (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 6, paddingBottom: 10 }}>
                  <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                    {talentResults.length === 0 ? 'No talent found' : `${talentResults.length} talent`}
                  </Text>
                  <LayoutToggle value={talentLayout} onChange={pickTalentLayout} />
                </View>
              );
            }
            if (item.type === 'talent-cards') {
              return (
                <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, marginBottom: 10 }}>
                  {item.performers.map(p => (
                    <Link key={p.id} href={`/performer/${p.id}`} asChild>
                      <Pressable style={{ flex: 1 }} testID="talent-card"><TalentCard performer={p} /></Pressable>
                    </Link>
                  ))}
                  {/* Empty slots keep a short last line the same card size */}
                  {Array.from({ length: columns - item.performers.length }, (_, i) => <View key={`empty-${i}`} style={{ flex: 1 }} />)}
                </View>
              );
            }
            if (item.type === 'talent-row') {
              const p = item.performer;
              return (
                <Link href={`/performer/${p.id}`} asChild>
                  <Pressable style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border, gap: 12 }}>
                    {p.photoUrl ? (
                      <Image source={{ uri: p.photoUrl }} style={{ width: 52, height: 52, borderRadius: 26, borderWidth: isCurrentlyPromoted(p.isPromoted, p.promotedUntil) ? 2 : 0, borderColor: '#F59E0B' }} />
                    ) : (
                      <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}>
                        <Text style={{ fontSize: 24 }}>💃</Text>
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: isCurrentlyPromoted(p.isPromoted, p.promotedUntil) ? '#F59E0B' : colors.textPrimary, fontWeight: '800', fontSize: 15 }}>{p.stageName}</Text>
                      {formatHomeBase(p) ? (
                        <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                          📍 {formatHomeBase(p)}{talentDistance(p, area) != null ? ` · ${formatMiles(talentDistance(p, area)!)} away` : ''}
                        </Text>
                      ) : null}
                      {p.bookingInfo ? <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>{p.bookingInfo}</Text> : null}
                    </View>
                    <Text style={{ color: colors.teal, fontSize: 22 }}>›</Text>
                  </Pressable>
                </Link>
              );
            }
            const e = item.event;
            const miles = eventDistance(e, area);
            return (
              <Link href={`/event/${e.id}`} asChild>
                <Pressable style={{ paddingHorizontal: 16, marginBottom: 16 }}>
                  <EventCard event={e} />
                  {miles != null && (
                    <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 6, marginLeft: 4 }}>
                      📍 {formatMiles(miles)} away{e.venue?.city ? ` · ${e.venue.city}` : ''}
                    </Text>
                  )}
                </Pressable>
              </Link>
            );
          }}
          contentContainerStyle={{ paddingBottom: 32 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => fetchAll(true)}
              tintColor={colors.teal}
            />
          }
        />
      )}

      {/* ── Area / city sheet ─────────────────────────────────────────────── */}
      <Modal visible={sheetOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setSheetOpen(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 }}>
            <Text style={{ color: colors.textPrimary, fontSize: 18, fontWeight: '800' }}>Where are you looking?</Text>
            <Pressable onPress={() => setSheetOpen(false)} hitSlop={10}>
              <Text style={{ color: colors.teal, fontSize: 15, fontWeight: '700' }}>Done</Text>
            </Pressable>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40 }}>
            {/* My location */}
            <Pressable
              onPress={useMyLocation}
              disabled={locBusy}
              style={{
                flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 12,
                backgroundColor: area?.source === 'device' ? colors.teal + '22' : colors.surface,
                borderWidth: 1, borderColor: area?.source === 'device' ? colors.teal : colors.border,
              }}
            >
              <Text style={{ fontSize: 18 }}>📍</Text>
              <Text style={{ flex: 1, color: colors.textPrimary, fontSize: 15, fontWeight: '700' }}>Use my current location</Text>
              {locBusy && <ActivityIndicator color={colors.teal} />}
            </Pressable>
            {!!locNote && (
              <View style={{ marginTop: 8 }}>
                <Text style={{ color: colors.textSecondary, fontSize: 13, lineHeight: 18 }}>{locNote}</Text>
                {locNote.includes('Settings') && (
                  <Pressable onPress={() => Linking.openSettings()} style={{ marginTop: 4 }}>
                    <Text style={{ color: colors.teal, fontSize: 13, fontWeight: '700' }}>Open Settings →</Text>
                  </Pressable>
                )}
              </View>
            )}

            {/* Search an area */}
            <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 20, marginBottom: 8 }}>
              Search an area
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                value={areaQuery}
                onChangeText={t => { setAreaQuery(t); setAreaError(null); }}
                onSubmitEditing={runAreaSearch}
                placeholder="City or ZIP code"
                placeholderTextColor={colors.textMuted}
                returnKeyType="search"
                autoCorrect={false}
                style={{
                  flex: 1, color: colors.textPrimary, fontSize: 15, paddingHorizontal: 12, paddingVertical: 11,
                  backgroundColor: colors.surface, borderRadius: 12, borderWidth: 1, borderColor: colors.border,
                }}
              />
              <Pressable
                onPress={runAreaSearch}
                disabled={locBusy || areaQuery.trim().length < 2}
                style={{
                  paddingHorizontal: 16, borderRadius: 12, justifyContent: 'center',
                  backgroundColor: areaQuery.trim().length < 2 ? colors.surface : colors.teal,
                }}
              >
                <Text style={{ color: areaQuery.trim().length < 2 ? colors.textMuted : colors.navy, fontWeight: '800' }}>Go</Text>
              </Pressable>
            </View>
            {!!areaError && <Text style={{ color: '#F87171', fontSize: 13, marginTop: 6 }}>{areaError}</Text>}
            {area?.source === 'search' && (
              <Text style={{ color: colors.textSecondary, fontSize: 13, marginTop: 6 }}>Showing shows near {area.label}</Text>
            )}

            {/* Distance */}
            {area && (
              <>
                <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 20, marginBottom: 4 }}>
                  How far?
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {RADIUS_OPTIONS.map(r => (
                    <Pill
                      key={String(r)}
                      label={r === 'any' ? 'Any distance' : `${r} mi`}
                      active={city === 'All Cities' && radius === r}
                      onPress={() => { pickRadius(r); setCity('All Cities'); }}
                    />
                  ))}
                </View>
              </>
            )}

            {/* Cities */}
            <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 20, marginBottom: 8 }}>
              Or pick a city
            </Text>
            <TextInput
              value={cityQuery}
              onChangeText={setCityQuery}
              placeholder="Filter cities…"
              placeholderTextColor={colors.textMuted}
              autoCorrect={false}
              style={{
                color: colors.textPrimary, fontSize: 15, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 6,
                backgroundColor: colors.surface, borderRadius: 12, borderWidth: 1, borderColor: colors.border,
              }}
            />
            {[...(cityQuery ? [] : ['All Cities']), ...filteredCities].map(c => (
              <Pressable
                key={c}
                onPress={() => pickCity(c)}
                style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 13, borderBottomWidth: 1, borderColor: colors.border }}
              >
                <Text style={{ flex: 1, color: city === c ? colors.teal : colors.textPrimary, fontSize: 15, fontWeight: city === c ? '800' : '400' }}>
                  {c === 'All Cities' && area ? `All cities (use distance above)` : c}
                </Text>
                {city === c && <Text style={{ color: colors.teal, fontSize: 16 }}>✓</Text>}
              </Pressable>
            ))}
            {filteredCities.length === 0 && !!cityQuery && (
              <Text style={{ color: colors.textMuted, fontSize: 13, marginTop: 10 }}>
                No shows listed in “{cityQuery}” yet. Try “Search an area” above to find shows nearby.
              </Text>
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

    </SafeAreaView>
  );
}
