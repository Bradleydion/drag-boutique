// app/event/[id]/settle.tsx
// Host-only: Settle Show. After the show ends, pays the lineup their agreed
// pay out of ticket sales and sends the host the rest. If the host doesn't
// settle, Sequins does it automatically 48 hours after the show.

import { Stack, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useStripe } from '@stripe/stripe-react-native';
import { fetchEventById, type EventRecord } from '../../../lib/eventsStore';
import { getSession } from '../../../lib/authStore';
import { AccessRestricted } from '../../../components/AccessRestricted';
import {
  createSettleTopUp,
  getSettleQuote,
  loadHeldDates,
  settleShow,
  type SettleItemInput,
  type SettleQuote,
} from '../../../lib/settlementStore';
import { formatEventShort, formatEventDay } from '../../../lib/eventTime';
import { colors } from '../../../src/theme/colors';
import { goBack } from '../../../lib/nav';

const money = (n: number) => `$${n.toFixed(2)}`;

export default function SettleShowScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { initPaymentSheet, presentPaymentSheet } = useStripe();
  const [event, setEvent] = useState<EventRecord | null>(null);
  const [dates, setDates] = useState<string[]>([]);
  const [occ, setOcc] = useState<string | null>(null);
  const [quote, setQuote] = useState<SettleQuote | null>(null);
  const [edits, setEdits] = useState<Record<string, { amount: string; noShow: boolean }>>({});
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);

  const items: SettleItemInput[] = useMemo(
    () => Object.entries(edits).map(([inviteId, e]) => ({
      inviteId, noShow: e.noShow, amount: e.amount.trim() === '' ? undefined : Number(e.amount),
    })),
    [edits],
  );

  const loadQuote = useCallback(async (ev: EventRecord, date: string | null, its?: SettleItemInput[]) => {
    if (ev.isRecurring && !date) { setQuote(null); return; }
    try {
      setQuote(await getSettleQuote(ev.id, date, its));
    } catch (e) {
      Alert.alert('Couldn’t load', e instanceof Error ? e.message : 'Try again.');
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    const ev = await fetchEventById(id);
    setEvent(ev);
    if (ev?.isRecurring) {
      const ds = await loadHeldDates(ev.id);
      setDates(ds);
      const pick = occ ?? ds.find(d => new Date(d) <= new Date()) ?? ds[0] ?? null;
      setOcc(pick);
      if (ev) await loadQuote(ev, pick);
    } else if (ev) {
      await loadQuote(ev, null);
    }
    setLoading(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));

  async function pickDate(d: string) {
    if (!event) return;
    setOcc(d);
    setEdits({});
    setLoading(true);
    await loadQuote(event, d);
    setLoading(false);
  }

  function setEdit(inviteId: string, patch: Partial<{ amount: string; noShow: boolean }>, agreed: number) {
    setEdits(prev => {
      const cur = prev[inviteId] ?? { amount: agreed.toFixed(2), noShow: false };
      return { ...prev, [inviteId]: { ...cur, ...patch } };
    });
  }

  // Re-price when the host changes an amount or a no-show (debounced).
  useEffect(() => {
    if (!event || items.length === 0) return;
    const t = setTimeout(() => { loadQuote(event, occ, items); }, 400);
    return () => clearTimeout(t);
  }, [items, event, occ, loadQuote]);

  async function runSettle(topupPi?: string) {
    if (!event) return;
    setWorking(true);
    try {
      const out = await settleShow(event.id, occ, items, topupPi);
      if (out.needsTopUp && out.shortfall) {
        await askTopUp(out.shortfall);
        return;
      }
      if (out.busy) {
        Alert.alert('Already in progress', 'This show is being settled right now. Check back in a minute.');
      } else {
        Alert.alert('Settled 🎉', 'Everyone’s pay is on its way. Bank transfers usually land in 2 business days.');
      }
      await refresh();
    } catch (e) {
      Alert.alert('Couldn’t settle', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setWorking(false);
    }
  }

  async function askTopUp(shortfall: number) {
    if (!event) return;
    Alert.alert(
      'Ticket sales are short',
      `Sales don’t cover your lineup’s pay. You can cover the ${money(shortfall)} difference by card, or lower amounts / mark no-shows first.`,
      [
        { text: 'Adjust first', style: 'cancel' },
        {
          text: `Pay ${money(shortfall)}`,
          onPress: async () => {
            setWorking(true);
            try {
              const { clientSecret, paymentIntentId } = await createSettleTopUp(event.id, occ, items);
              const { error: initError } = await initPaymentSheet({ merchantDisplayName: 'Sequins', paymentIntentClientSecret: clientSecret });
              if (initError) throw new Error(initError.message);
              const { error: presentError } = await presentPaymentSheet();
              if (presentError) {
                if (presentError.code === 'Canceled') return;
                throw new Error(presentError.message);
              }
              await runSettle(paymentIntentId);
            } catch (e) {
              Alert.alert('Payment failed', e instanceof Error ? e.message : 'Try again.');
            } finally {
              setWorking(false);
            }
          },
        },
      ],
    );
  }

  function confirmSettle() {
    if (!quote) return;
    const people = quote.lineup.filter(l => !l.alreadyPaid && !l.noShow && l.amount > 0).length;
    Alert.alert(
      'Settle & pay everyone?',
      `${people > 0 ? `${people} ${people === 1 ? 'person' : 'people'} on your lineup get ${money(quote.talentTotal)}. ` : ''}You get ${money(quote.hostPayout)}. This can’t be undone.`,
      [{ text: 'Not yet', style: 'cancel' }, { text: 'Settle', onPress: () => runSettle() }],
    );
  }

  const isHost = event?.hostId === getSession()?.user?.id;
  if (!loading && event && !isHost) {
    return <AccessRestricted title="Host-only screen" body="Only this event's host can settle it." />;
  }

  const s = quote?.settlement;
  const settled = s?.status === 'settled';

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: colors.navy }}>
      <Stack.Screen options={{ title: 'Settle Show', headerStyle: { backgroundColor: colors.navy }, headerTintColor: colors.textPrimary }} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 48, gap: 14 }} keyboardShouldPersistTaps="handled">
        <Text style={{ color: colors.textPrimary, fontSize: 20, fontWeight: '900' }}>{event?.title ?? 'Settle Show'}</Text>

        {event?.isRecurring && (
          dates.length === 0 && !loading ? (
            <Text style={{ color: colors.textMuted }}>No ticket sales to settle yet.</Text>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {dates.map(d => (
                <Pressable
                  key={d}
                  onPress={() => pickDate(d)}
                  style={{
                    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, borderWidth: 1,
                    borderColor: d === occ ? colors.teal : colors.border,
                    backgroundColor: d === occ ? colors.teal + '22' : 'transparent',
                  }}
                >
                  <Text style={{ color: d === occ ? colors.teal : colors.textSecondary, fontWeight: '700', fontSize: 12 }}>
                    {formatEventDay(d, event.timezone)}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )
        )}

        {loading || !quote ? (
          loading ? <ActivityIndicator color={colors.teal} style={{ marginTop: 40 }} /> : null
        ) : (
          <>
            {settled ? (
              <View style={card}>
                <Text style={{ color: '#34D399', fontWeight: '900', fontSize: 16 }}>✅ Settled</Text>
                <Text style={{ color: colors.textSecondary, fontSize: 13, lineHeight: 19 }}>
                  {s?.settled_by === 'auto' ? 'Sequins settled this automatically' : 'You settled this'}
                  {s?.settled_at ? ` on ${new Date(s.settled_at).toLocaleDateString()}` : ''}.
                </Text>
                <Row label="Ticket sales" value={money((s?.gross_cents ?? 0) / 100)} />
                {(s?.topup_cents ?? 0) > 0 && <Row label="You added" value={money((s?.topup_cents ?? 0) / 100)} />}
                <Row label="Paid to your lineup" value={money((s?.talent_cents ?? 0) / 100)} />
                {(s?.owed_cents ?? 0) > 0 && <Row label="Toward your balance owed" value={`−${money((s?.owed_cents ?? 0) / 100)}`} />}
                <Row label="Sent to you" value={money((s?.host_cents ?? 0) / 100)} strong />
              </View>
            ) : (
              <>
                <View style={card}>
                  <Text style={{ color: colors.textSecondary, fontSize: 13, lineHeight: 19 }}>
                    {quote.showOver
                      ? `Not settled yet. If you don’t settle, Sequins will do it automatically on ${formatEventShort(quote.autoSettleAt, event?.timezone)} using the pay below.`
                      : `You can settle once the show ends (${formatEventShort(quote.showEnd, event?.timezone)}). Ticket money is held until then so refunds never come out of your pocket.`}
                  </Text>
                  {s?.status === 'needs_host' && s.error ? (
                    <Text style={{ color: '#F05D5E', fontSize: 13, fontWeight: '700' }}>{s.error}</Text>
                  ) : null}
                </View>

                <Text style={sectionLabel}>Your lineup</Text>
                {quote.lineup.length === 0 ? (
                  <Text style={{ color: colors.textMuted, fontSize: 13 }}>No paid bookings on this show.</Text>
                ) : quote.lineup.map(l => {
                  const e = edits[l.inviteId];
                  const noShow = e?.noShow ?? l.noShow;
                  return (
                    <View key={l.inviteId} style={[card, { opacity: l.alreadyPaid ? 0.6 : 1 }]}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                        <Text style={{ color: colors.textPrimary, fontWeight: '800' }}>{l.name}</Text>
                        <Text style={{ color: colors.textMuted, fontSize: 12 }}>{l.role}</Text>
                      </View>
                      {l.alreadyPaid ? (
                        <Text style={{ color: '#34D399', fontSize: 13 }}>Already paid</Text>
                      ) : (
                        <>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={{ color: colors.textSecondary }}>$</Text>
                            <TextInput
                              editable={!noShow && quote.showOver}
                              keyboardType="decimal-pad"
                              value={e?.amount ?? l.agreed.toFixed(2)}
                              onChangeText={t => setEdit(l.inviteId, { amount: t.replace(/[^0-9.]/g, '') }, l.agreed)}
                              style={{
                                flex: 1, color: colors.textPrimary, borderWidth: 1, borderColor: colors.border,
                                borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8,
                              }}
                            />
                            <Text style={{ color: colors.textMuted, fontSize: 12 }}>agreed {money(l.agreed)}</Text>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ color: colors.textSecondary, fontSize: 13 }}>Didn’t perform (no-show)</Text>
                            <Switch
                              value={noShow}
                              disabled={!quote.showOver}
                              onValueChange={v => setEdit(l.inviteId, { noShow: v }, l.agreed)}
                            />
                          </View>
                          {!l.payoutsReady && (
                            <Text style={{ color: '#F59E0B', fontSize: 12 }}>
                              Hasn’t finished Payout Setup. Their pay waits with Sequins until they do.
                            </Text>
                          )}
                        </>
                      )}
                    </View>
                  );
                })}

                <View style={card}>
                  <Row label={`Ticket sales (${quote.ticketCount})`} value={money(quote.gross)} />
                  <Row label="Lineup pay" value={`−${money(quote.talentTotal)}`} />
                  {quote.owedKept > 0 && <Row label="Toward your balance owed" value={`−${money(quote.owedKept)}`} />}
                  {quote.shortfall > 0 && <Row label="Short by" value={money(quote.shortfall)} warn />}
                  <Row label="You’ll receive" value={money(quote.hostPayout)} strong />
                </View>

                <Pressable
                  onPress={confirmSettle}
                  disabled={!quote.showOver || working}
                  style={{
                    backgroundColor: quote.showOver ? colors.teal : colors.border,
                    borderRadius: 12, paddingVertical: 14, alignItems: 'center',
                  }}
                >
                  <Text style={{ color: colors.navy, fontWeight: '900', fontSize: 15 }}>
                    {working ? 'Settling…' : 'Settle & pay everyone'}
                  </Text>
                </Pressable>
              </>
            )}
          </>
        )}

        <Pressable onPress={() => goBack('/(tabs)/organize')} hitSlop={12} style={{ marginTop: 12, alignItems: 'center' }}>
          <Text style={{ color: colors.teal, fontWeight: '700' }}>← Back</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const card = {
  backgroundColor: colors.surface, borderRadius: 14, padding: 16,
  borderWidth: 1, borderColor: colors.border, gap: 10,
} as const;
const sectionLabel = { color: colors.textMuted, fontSize: 12, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase', marginTop: 6 } as const;

function Row({ label, value, strong, warn }: { label: string; value: string; strong?: boolean; warn?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={{ color: strong ? colors.textPrimary : colors.textSecondary, fontWeight: strong ? '900' : '500' }}>{label}</Text>
      <Text style={{ color: warn ? '#F05D5E' : strong ? colors.teal : colors.textPrimary, fontWeight: strong ? '900' : '700' }}>{value}</Text>
    </View>
  );
}
