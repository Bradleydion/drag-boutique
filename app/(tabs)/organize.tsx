// app/(tabs)/organize.tsx
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getEffectiveRole } from '../../lib/userStore';
import TalentBookingsScreen from '../../components/TalentBookingsScreen';
import { loadHostEvents, getHostEvents, deleteEvent, getActiveTicketCount, rollToNextOccurrence, EventRecord } from '../../lib/eventsStore';
import { supabase } from '../../lib/supabase';
import { canCreateNewEvent } from '../../lib/subscriptionStore';
import { colors } from '../../src/theme/colors';
import { draftProgress, getDraft, hasDraft, hydrateDraft, resetDraft } from '../../lib/createEventStore';
import { ProgressMeter } from '../../components/ProgressMeter';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDate(iso?: string) {
  if (!iso) return 'Date TBD';
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit',
    });
  } catch { return iso; }
}

function isUpcoming(e: EventRecord) {
  if (!e.datetimeStart) return true;
  if (e.isRecurring) return rollToNextOccurrence(e) !== null; // series still has dates ahead
  return new Date(e.datetimeStart) >= new Date();
}

async function goToCreateEvent(path: string = '/event/create/basics') {
  await hydrateDraft();
  const check = await canCreateNewEvent();
  if (!check.allowed) {
    Alert.alert(
      'Free plan limit reached',
      'The free plan is limited to 1 new event per month. Upgrade to Sequins Pro for unlimited events.',
      [
        { text: 'Not now', style: 'cancel' },
        { text: 'Upgrade', onPress: () => router.push('/subscription' as any) },
      ],
    );
    return;
  }
  router.push(path as any);
}

// ─── Unfinished draft ─────────────────────────────────────────────────────────
// A show the host started but didn't publish. Shown above their events so the
// half-done task stays in view until they finish or discard it.

function DraftCard({ onDiscard }: { onDiscard: () => void }) {
  const d = getDraft();
  const { done, total, resume } = draftProgress();
  return (
    <View style={{
      backgroundColor: colors.surface, borderRadius: 14, padding: 16, marginHorizontal: 16, marginBottom: 12,
      borderWidth: 1, borderColor: colors.peach + '88',
    }}>
      <Text style={{ color: colors.peach, fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8 }}>
        Unfinished show
      </Text>
      <Text style={{ color: colors.textPrimary, fontSize: 17, fontWeight: '800', marginTop: 4, marginBottom: 12 }} numberOfLines={1}>
        {d.title?.trim() || 'Untitled show'}
      </Text>
      <ProgressMeter
        compact
        title="Almost ready to publish"
        items={Array.from({ length: total }, (_, i) => ({ key: String(i), label: '', done: i < done }))}
        footer={`Pick up at ${resume.label}. Everything you entered is saved.`}
      />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Pressable
          onPress={() => goToCreateEvent(resume.path)}
          style={{ flex: 1, backgroundColor: colors.coral, borderRadius: 12, paddingVertical: 11, alignItems: 'center' }}
          accessibilityRole="button"
        >
          <Text style={{ color: colors.offWhite, fontWeight: '800' }}>Finish this show →</Text>
        </Pressable>
        <Pressable
          onPress={() => Alert.alert('Discard this draft?', 'Everything you entered for this show will be cleared.', [
            { text: 'Keep it', style: 'cancel' },
            { text: 'Discard', style: 'destructive', onPress: onDiscard },
          ])}
          style={{ paddingVertical: 11, paddingHorizontal: 14 }}
          accessibilityRole="button"
        >
          <Text style={{ color: colors.textMuted, fontWeight: '700' }}>Discard</Text>
        </Pressable>
      </View>
    </View>
  );
}

// ─── Event Card ───────────────────────────────────────────────────────────────

function EventCard({ event, onDelete, pendingRefunds = 0 }: { event: EventRecord; onDelete: () => void; pendingRefunds?: number; }) {
  const cancelled = !!event.cancelledAt;
  const upcoming = isUpcoming(event) && !cancelled;
  const price = event.ticketing?.price;

  return (
    <View style={{
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
      marginBottom: 12,
    }}>
      {/* Status badge */}
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 8 }}>
        <View style={{
          backgroundColor: cancelled ? colors.danger + '22' : upcoming ? colors.teal + '22' : colors.border,
          borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3,
        }}>
          <Text style={{
            color: cancelled ? colors.danger : upcoming ? colors.teal : colors.textMuted,
            fontSize: 10, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6,
          }}>
            {cancelled ? 'Cancelled' : upcoming ? 'Upcoming' : 'Past'}
          </Text>
        </View>
        {typeof price === 'number' && (
          <Text style={{ color: colors.textMuted, fontSize: 12 }}>
            {price === 0 ? 'Free' : `$${price} tickets`}
          </Text>
        )}
      </View>

      {/* Title */}
      <Text style={{ color: colors.textPrimary, fontWeight: '800', fontSize: 16, marginBottom: 4 }}>
        {event.title}
      </Text>

      {/* Date + Venue */}
      <Text style={{ color: colors.textSecondary, fontSize: 13, marginBottom: 2 }}>
        🗓 {formatDate(event.datetimeStart)}
      </Text>
      {event.venue?.name && (
        <Text style={{ color: colors.textSecondary, fontSize: 13 }}>
          📍 {event.venue.name}{event.venue.city ? `, ${event.venue.city}` : ''}
        </Text>
      )}

      {/* Analytics button — full width */}
      <Pressable
        onPress={() => router.push(`/event/${event.id}/analytics` as any)}
        style={{
          flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
          gap: 8, marginTop: 14,
          backgroundColor: '#F59E0B' + '18',
          borderRadius: 10, paddingVertical: 10,
          borderWidth: 1, borderColor: '#F59E0B' + '55',
        }}
      >
        <Text style={{ color: '#F59E0B', fontWeight: '800', fontSize: 13 }}>📊 View Analytics</Text>
      </Pressable>

      {/* Action buttons — row 2 */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        {upcoming && (
          <Pressable
            onPress={() => router.push(`/event/${event.id}/checkin` as any)}
            style={{
              flexGrow: 1, flexBasis: '30%',
              backgroundColor: colors.coral,
              borderRadius: 10,
              paddingVertical: 10,
              alignItems: 'center',
            }}
          >
            <Text style={{ color: colors.offWhite, fontWeight: '800', fontSize: 12 }} numberOfLines={1}>
              🚪 Check-In
            </Text>
          </Pressable>
        )}
        <Pressable
          onPress={() => router.push(`/event/${event.id}/roster` as any)}
          style={{
            flexGrow: 1, flexBasis: '30%',
            backgroundColor: '#6366F1' + '22',
            borderRadius: 10,
            paddingVertical: 10,
            alignItems: 'center',
            borderWidth: 1,
            borderColor: '#6366F1' + '55',
          }}
        >
          <Text style={{ color: '#6366F1', fontWeight: '700', fontSize: 12 }} numberOfLines={1}>👥 Roster</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push(`/event/${event.id}/edit` as any)}
          style={{
            flexGrow: 1, flexBasis: '30%',
            backgroundColor: colors.teal + '22',
            borderRadius: 10,
            paddingVertical: 10,
            alignItems: 'center',
            borderWidth: 1,
            borderColor: colors.teal + '55',
          }}
        >
          <Text style={{ color: colors.teal, fontWeight: '700', fontSize: 12 }} numberOfLines={1}>✏️ Edit</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push(`/event/${event.id}/refunds` as any)}
          style={{
            flexGrow: 1, flexBasis: '30%',
            backgroundColor: '#F05D5E' + '18',
            borderRadius: 10,
            paddingVertical: 10,
            alignItems: 'center',
            borderWidth: 1,
            borderColor: '#F05D5E' + '55',
          }}
        >
          <Text style={{ color: '#F05D5E', fontWeight: '700', fontSize: 12 }} numberOfLines={1}>💳 Refunds</Text>
          {pendingRefunds > 0 && (
            <View style={{
              position: 'absolute', top: -6, right: -6, minWidth: 20, height: 20, borderRadius: 10,
              backgroundColor: '#F05D5E', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5,
            }}>
              <Text style={{ color: '#fff', fontSize: 11, fontWeight: '900' }}>{pendingRefunds}</Text>
            </View>
          )}
        </Pressable>
        <Pressable
          onPress={() => router.push(`/event/${event.id}/settle` as any)}
          style={{
            flexGrow: 1, flexBasis: '30%',
            backgroundColor: '#34D399' + '18',
            borderRadius: 10,
            paddingVertical: 10,
            alignItems: 'center',
            borderWidth: 1,
            borderColor: '#34D399' + '55',
          }}
        >
          <Text style={{ color: '#34D399', fontWeight: '700', fontSize: 12 }} numberOfLines={1}>💸 Settle</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push(`/event/${event.id}` as any)}
          style={{
            flexGrow: 1, flexBasis: '30%',
            backgroundColor: colors.border,
            borderRadius: 10,
            paddingVertical: 10,
            alignItems: 'center',
          }}
        >
          <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 12 }} numberOfLines={1}>View</Text>
        </Pressable>
        {upcoming && (
          <Pressable
            onPress={() => router.push(`/event/${event.id}/cancel` as any)}
            style={{
              backgroundColor: colors.danger + '14',
              borderRadius: 10,
              paddingVertical: 10,
              alignItems: 'center',
              borderWidth: 1,
              borderColor: colors.danger + '55',
              flexGrow: 1, flexBasis: '30%',
            }}
            accessibilityLabel="Cancel show"
          >
            <Text style={{ color: colors.danger, fontWeight: '700', fontSize: 12 }} numberOfLines={1}>🚫 Cancel show</Text>
          </Pressable>
        )}
        <Pressable
          onPress={onDelete}
          style={{
            backgroundColor: colors.danger + '22',
            borderRadius: 10,
            paddingVertical: 10,
            paddingHorizontal: 12,
            alignItems: 'center',
            flexGrow: 1, flexBasis: '30%',
          }}
          accessibilityLabel="Delete event"
        >
          <Text style={{ color: colors.danger, fontWeight: '700', fontSize: 12 }}>✕ Delete</Text>
        </Pressable>
      </View>
    </View>
  );
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function OrganizeTab() {
  const role = getEffectiveRole();
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refundCounts, setRefundCounts] = useState<Record<string, number>>({});
  const [showDraft, setShowDraft] = useState(false);

  useFocusEffect(
    useCallback(() => {
      if (role !== 'host') return;
      hydrateDraft().then(() => setShowDraft(hasDraft()));
    }, [role]),
  );

  useFocusEffect(
    useCallback(() => {
      if (role !== 'host') return; // only the Host branch below needs this list
      setLoading(true);
      loadHostEvents().then(async () => {
        const evs = getHostEvents();
        setEvents(evs);
        setLoading(false);
        // Pending refund requests per event → red badge on each Refunds button.
        if (evs.length) {
          const { data } = await supabase
            .from('tickets')
            .select('event_id')
            .in('event_id', evs.map(e => e.id))
            .eq('payment_status', 'refund_requested');
          const counts: Record<string, number> = {};
          (data ?? []).forEach((t: { event_id: string }) => { counts[t.event_id] = (counts[t.event_id] ?? 0) + 1; });
          setRefundCounts(counts);
        }
      });
    }, [role]),
  );

  async function handleDelete(event: EventRecord) {
    // A show people hold tickets to can't just be deleted: their money (or
    // their spot) would vanish. Upcoming shows go through Cancel Show, which
    // refunds everyone; past shows stay for the record.
    const holders = event.cancelledAt ? 0 : await getActiveTicketCount(event.id);
    if (holders > 0) {
      if (isUpcoming(event)) {
        Alert.alert(
          'People have tickets to this show',
          `${holders} ${holders === 1 ? 'person has' : 'people have'} a ticket. Cancel the show instead so everyone is refunded and notified.`,
          [
            { text: 'Not now', style: 'cancel' },
            { text: 'Cancel show', style: 'destructive', onPress: () => router.push(`/event/${event.id}/cancel` as any) },
          ],
        );
      } else {
        Alert.alert('Can’t delete this show', 'People bought tickets to it, so it stays in your history.');
      }
      return;
    }
    Alert.alert('Delete this event?', `“${event.title}” will be removed. This can't be undone.`, [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteEvent(event.id);
            setEvents(getHostEvents());
          } catch {
            Alert.alert('Error', 'Could not delete this event. Please try again.');
          }
        },
      },
    ]);
  }

  // Talent: this tab is "My Bookings" instead of "Create" (Week 2 role-aware
  // nav) — a completely different screen, not a locked-out version of this one.
  if (role === 'artist') {
    return <TalentBookingsScreen />;
  }

  // Fan (and guests, who are treated as Fan): this tab is hidden entirely in
  // app/(tabs)/_layout.tsx via href: null, so this is just a safety-net
  // fallback for anyone who reaches the route directly.
  if (role !== 'host') {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
        <View style={{ padding: 28, alignItems: 'center', marginTop: 40 }}>
          <Text style={{ fontSize: 40, marginBottom: 16 }}>🎭</Text>
          <Text style={{ color: colors.textPrimary, fontSize: 20, fontWeight: '800', textAlign: 'center' }}>
            Host-only feature
          </Text>
          <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 8, lineHeight: 22 }}>
            Switch to the Host role to create and manage events.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const upcoming = events.filter(isUpcoming);
  const past     = events.filter(e => !isUpcoming(e));

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }} edges={['left', 'right', 'bottom']}>

      {/* Header */}
      <View style={{
        paddingHorizontal: 20,
        paddingTop: 16,
        paddingBottom: 12,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}>
        <Text style={{ color: colors.textPrimary, fontSize: 26, fontWeight: '900' }}>My Events</Text>
        <Pressable
          onPress={() => goToCreateEvent()}
          style={{
            backgroundColor: colors.coral,
            borderRadius: 12,
            paddingHorizontal: 16,
            paddingVertical: 9,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <Text style={{ color: colors.offWhite, fontWeight: '800', fontSize: 14 }}>✦ New Event</Text>
        </Pressable>
      </View>

      {showDraft && <DraftCard onDiscard={() => { resetDraft(); setShowDraft(false); }} />}

      {loading ? (
        <ActivityIndicator color={colors.teal} style={{ marginTop: 60 }} />
      ) : events.length === 0 ? (
        // Empty state
        <View style={{ alignItems: 'center', marginTop: 60, paddingHorizontal: 32 }}>
          <Text style={{ fontSize: 48, marginBottom: 16 }}>🎪</Text>
          <Text style={{ color: colors.textPrimary, fontSize: 20, fontWeight: '800', textAlign: 'center' }}>
            No events yet
          </Text>
          <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 8, lineHeight: 22 }}>
            Create your first event and sell tickets directly through Sequins.
          </Text>
          <Pressable
            onPress={() => goToCreateEvent()}
            style={{
              backgroundColor: colors.coral,
              borderRadius: 14,
              paddingVertical: 14,
              paddingHorizontal: 28,
              marginTop: 28,
            }}
          >
            <Text style={{ color: colors.offWhite, fontWeight: '800', fontSize: 16 }}>
              Create Your First Event ✦
            </Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={[...upcoming, ...past]}
          keyExtractor={item => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          ListHeaderComponent={
            upcoming.length > 0 ? (
              <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 12 }}>
                Upcoming · {upcoming.length}
              </Text>
            ) : null
          }
          renderItem={({ item, index }) => (
            <>
              {/* Section divider between upcoming and past */}
              {index === upcoming.length && past.length > 0 && (
                <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 8, marginBottom: 12 }}>
                  Past · {past.length}
                </Text>
              )}
              <EventCard event={item} onDelete={() => handleDelete(item)} pendingRefunds={refundCounts[item.id] ?? 0} />
            </>
          )}
        />
      )}

    </SafeAreaView>
  );
}
