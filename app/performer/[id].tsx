// app/performer/[id].tsx
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { Ionicons } from '@expo/vector-icons';
import { PrimaryButton } from '@/components/PrimaryButton';
import { isGuest, getSession } from '@/lib/authStore';
import {
  fetchPerformerById,
  formatHomeBase,
  loadTalentRoles,
  type PerformerRecord,
} from '@/lib/performerStore';
import {
  followPerformer,
  getFollowerCount,
  isFollowing,
  unfollowPerformer,
} from '@/lib/followStore';
import { createTipIntent } from '@/lib/tipStore';
import { isUnclaimedHost, loadPerformerEvents, type EventRecord } from '@/lib/eventsStore';
import { goBack } from '@/lib/nav';
import { sharePerformer } from '@/lib/share';
import { ReportBlockMenu } from '@/components/ReportBlockMenu';
import { useStripe } from '@stripe/stripe-react-native';
import * as Linking from 'expo-linking';
import { Link, Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ProgressMeter } from '@/components/ProgressMeter';
import { performerProgressItems } from '@/lib/profileCompletion';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors } from '../../src/theme/colors';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatShowDate(iso?: string) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric',
    });
  } catch { return iso; }
}

// ─── Component ────────────────────────────────────────────────────────────────

// The native back button did nothing on this screen for testers (iOS 26,
// build 5). Same fix as event/[id]: an explicit button that always goes
// somewhere, falling back to Discover when there's no history.
const headerBack = () => (
  <Pressable onPress={() => goBack('/(tabs)/discover')} hitSlop={12} style={{ paddingRight: 8 }}>
    <Ionicons name="chevron-back" size={26} color={colors.teal} />
  </Pressable>
);

export default function PerformerProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();

  const [performer, setPerformer]     = useState<PerformerRecord | null>(null);
  const [loading, setLoading]         = useState(true);
  const [following, setFollowing]     = useState(false);
  const [followerCount, setFollowerCount] = useState(0);
  const [followLoading, setFollowLoading] = useState(false);
  const [upcomingShows, setUpcomingShows] = useState<EventRecord[]>([]);
  const [showTipInput, setShowTipInput] = useState(false);
  const [tipAmount, setTipAmount] = useState('');
  const [tipping, setTipping] = useState(false);
  const { initPaymentSheet, presentPaymentSheet } = useStripe();

  const currentUserId = getSession()?.user?.id;
  const isOwner = !!performer?.userId && performer.userId === currentUserId;
  const [rolesCount, setRolesCount] = useState<number | undefined>(undefined);

  // Owner coming back from Edit: refresh so the progress bar reflects the save.
  useFocusEffect(
    useCallback(() => {
      if (!id || !isOwner) return;
      fetchPerformerById(id).then(p => { if (p) setPerformer(p); });
      loadTalentRoles(id).then(r => setRolesCount(r.length)).catch(() => {});
    }, [id, isOwner]),
  );

  useEffect(() => {
    if (!id) return;
    setLoading(true);

    Promise.all([
      fetchPerformerById(id),
      getFollowerCount(id),
      loadPerformerEvents(id),
    ]).then(([p, count, shows]) => {
      setPerformer(p);
      setFollowing(isFollowing(id));
      setFollowerCount(count);
      setUpcomingShows(shows.slice(0, 5));
      setLoading(false);
    });
  }, [id]);

  // ── Follow / unfollow ──────────────────────────────────────────────────────

  async function handleFollow() {
    if (isGuest()) {
      Alert.alert(
        'Create an Account',
        'You need an account to follow artists.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Sign Up', onPress: () => router.push('/auth') },
        ],
      );
      return;
    }
    if (!performer) return;
    setFollowLoading(true);
    try {
      if (following) {
        await unfollowPerformer(performer.id);
        setFollowing(false);
        setFollowerCount(c => Math.max(0, c - 1));
      } else {
        await followPerformer(performer.id);
        setFollowing(true);
        setFollowerCount(c => c + 1);
      }
    } catch {
      Alert.alert('Error', 'Could not update follow. Please try again.');
    } finally {
      setFollowLoading(false);
    }
  }

  // ── Loading / not found ────────────────────────────────────────────────────

  if (loading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
        <Stack.Screen options={{ title: 'Artist', headerBackTitle: 'Back', headerLeft: headerBack, headerStyle: { backgroundColor: colors.navy }, headerTintColor: colors.teal, headerTitleStyle: { color: colors.textPrimary } }} />
        <ActivityIndicator color={colors.teal} style={{ marginTop: 80 }} />
      </SafeAreaView>
    );
  }

  if (!performer) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
        <Stack.Screen options={{ title: 'Artist', headerBackTitle: 'Back', headerLeft: headerBack, headerStyle: { backgroundColor: colors.navy }, headerTintColor: colors.teal, headerTitleStyle: { color: colors.textPrimary } }} />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <Text style={{ color: colors.textPrimary, fontSize: 18, fontWeight: '700' }}>Artist not found.</Text>
          <View style={{ height: 16 }} />
          <PrimaryButton title="Back to Discover" onPress={() => router.push('/(tabs)/discover')} />
        </View>
      </SafeAreaView>
    );
  }

  // ── Main render ────────────────────────────────────────────────────────────

  const p = performer;

  async function handleTip() {
    if (!p?.userId) {
      Alert.alert('Tipping unavailable', 'This performer hasn\u2019t set up tipping yet.');
      return;
    }
    const amt = parseFloat(tipAmount);
    if (!amt || amt <= 0) {
      Alert.alert('Enter an amount', 'Please enter how much you\u2019d like to tip.');
      return;
    }

    setTipping(true);
    try {
      const { clientSecret } = await createTipIntent(amt, p.id, p.userId, p.stageName);

      const { error: initError } = await initPaymentSheet({
        merchantDisplayName: 'Sequins',
        paymentIntentClientSecret: clientSecret,
        defaultBillingDetails: {},
        appearance: {
          colors: {
            primary: colors.teal,
            background: colors.navy,
            componentBackground: colors.surface,
            componentBorder: colors.border,
            primaryText: colors.textPrimary,
            componentText: colors.textPrimary, // typed card number/expiry/CVC
            icon: colors.textSecondary,
            secondaryText: colors.textSecondary,
            placeholderText: colors.textMuted,
          },
        },
      });
      if (initError) throw new Error(initError.message);

      const { error: presentError } = await presentPaymentSheet();
      if (presentError) {
        if (presentError.code === 'Canceled') return;
        throw new Error(presentError.message);
      }

      Alert.alert('\ud83d\udc96 Tip sent!', `Your $${amt.toFixed(2)} tip to ${p.stageName} is on its way.`);
      setTipAmount('');
      setShowTipInput(false);
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Could not send tip. Please try again.');
    } finally {
      setTipping(false);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
      <Stack.Screen
        options={{
          title: p.stageName,
          headerBackTitle: 'Back', headerLeft: headerBack,
          headerStyle: { backgroundColor: colors.navy },
          headerTintColor: colors.teal,
          headerTitleStyle: { color: colors.textPrimary },
          headerRight: isOwner
            ? () => (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                  <Pressable onPress={() => sharePerformer(p)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Share my profile">
                    <Ionicons name="share-outline" size={22} color={colors.teal} />
                  </Pressable>
                  <Pressable
                    onPress={() => router.push(`/performer/${p.id}/edit` as any)}
                    hitSlop={10}
                    style={{ marginRight: 4 }}
                  >
                    <Text style={{ color: colors.teal, fontSize: 15, fontWeight: '700' }}>Edit</Text>
                  </Pressable>
                </View>
              )
            : () => (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Pressable onPress={() => sharePerformer(p)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Share this profile" style={{ padding: 4 }}>
                    <Ionicons name="share-outline" size={22} color={colors.teal} />
                  </Pressable>
                  <ReportBlockMenu
                    targetType="performer"
                    targetId={p.id}
                    targetLabel={p.stageName}
                    ownerId={p.userId}
                    ownerName={p.stageName}
                    onHidden={() => goBack('/(tabs)/discover')}
                  />
                </View>
              ),
        }}
      />

      <KeyboardAwareScrollView bottomOffset={24} keyboardShouldPersistTaps="handled" style={{ backgroundColor: colors.navy }} contentContainerStyle={{ paddingBottom: 40 }}>

        {/* ── Hero photo ────────────────────────────────────────────────── */}
        {p.photoUrl ? (
          <Image
            source={{ uri: p.photoUrl }}
            style={{ width: '100%', height: 300 }}
            resizeMode="cover"
          />
        ) : (
          <View style={{ width: '100%', height: 200, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: 64 }}>💃</Text>
          </View>
        )}

        <View style={{ padding: 16 }}>

          {/* ── Name + followers + follow button ──────────────────────── */}
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 8 }}>
            <View style={{ flex: 1, marginRight: 12 }}>
              <Text style={{ color: colors.textPrimary, fontSize: 28, fontWeight: '900' }}>
                {p.stageName}
              </Text>
              <Text style={{ color: colors.textMuted, fontSize: 13, marginTop: 4 }}>
                {formatHomeBase(p) ? `📍 ${formatHomeBase(p)} · ` : ''}{followerCount} {followerCount === 1 ? 'follower' : 'followers'}
              </Text>
            </View>

            {!isOwner && (
              <Pressable
                onPress={handleFollow}
                disabled={followLoading}
                style={{
                  paddingHorizontal: 20,
                  paddingVertical: 9,
                  borderRadius: 20,
                  borderWidth: 1.5,
                  borderColor: colors.teal,
                  backgroundColor: following ? colors.teal + '22' : colors.teal,
                  marginTop: 4,
                }}
              >
                <Text style={{ color: following ? colors.teal : colors.navy, fontWeight: '700', fontSize: 14 }}>
                  {followLoading ? '…' : following ? 'Following' : 'Follow'}
                </Text>
              </Pressable>
            )}
          </View>

          {/* ── Bio ────────────────────────────────────────────────────── */}
          {p.bio ? (
            <Text style={{ color: colors.textSecondary, marginTop: 4, lineHeight: 22, fontSize: 15 }}>
              {p.bio}
            </Text>
          ) : null}

          {p.bookingInfo ? (
            <Text style={{ color: colors.accent, marginTop: 8, fontWeight: '600', fontSize: 14 }}>
              📍 {p.bookingInfo}
            </Text>
          ) : null}

          {/* ── Social links ───────────────────────────────────────────── */}
          {(p.instagramUrl || p.tiktokUrl || p.websiteUrl) && (
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
              {p.instagramUrl && (
                <Pressable
                  onPress={() => Linking.openURL(p.instagramUrl!).catch(() => {})}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.surface, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, borderWidth: 1, borderColor: colors.border }}
                >
                  <Ionicons name="logo-instagram" size={16} color="#E1306C" />
                  <Text style={{ color: colors.textPrimary, fontWeight: '600', fontSize: 13 }}>Instagram</Text>
                </Pressable>
              )}
              {p.tiktokUrl && (
                <Pressable
                  onPress={() => Linking.openURL(p.tiktokUrl!).catch(() => {})}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.surface, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, borderWidth: 1, borderColor: colors.border }}
                >
                  <Ionicons name="logo-tiktok" size={16} color={colors.textPrimary} />
                  <Text style={{ color: colors.textPrimary, fontWeight: '600', fontSize: 13 }}>TikTok</Text>
                </Pressable>
              )}
              {p.websiteUrl && (
                <Pressable
                  onPress={() => Linking.openURL(p.websiteUrl!).catch(() => {})}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.surface, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, borderWidth: 1, borderColor: colors.border }}
                >
                  <Ionicons name="globe-outline" size={16} color={colors.teal} />
                  <Text style={{ color: colors.textPrimary, fontWeight: '600', fontSize: 13 }}>Website</Text>
                </Pressable>
              )}
            </View>
          )}

          {/* ── Action buttons ─────────────────────────────────────────── */}
          {!isOwner && (
            <View style={{ marginTop: 20, gap: 10 }}>
              {showTipInput ? (
                <View style={{ backgroundColor: colors.surface, borderRadius: 14, padding: 16, borderWidth: 1, borderColor: colors.border, gap: 10 }}>
                  <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 14 }}>
                    Send {p.stageName} a tip
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {[5, 10, 20].map(preset => (
                      <Pressable
                        key={preset}
                        onPress={() => setTipAmount(String(preset))}
                        style={{
                          backgroundColor: tipAmount === String(preset) ? colors.teal : colors.background,
                          borderRadius: 10,
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                          borderWidth: 1,
                          borderColor: colors.border,
                        }}
                      >
                        <Text style={{ color: tipAmount === String(preset) ? colors.navy : colors.textPrimary, fontWeight: '700' }}>
                          ${preset}
                        </Text>
                      </Pressable>
                    ))}
                    <TextInput
                      value={tipAmount}
                      onChangeText={setTipAmount}
                      placeholder="Custom $"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="decimal-pad"
                      style={{
                        flex: 1,
                        backgroundColor: colors.background,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: colors.border,
                        color: colors.textPrimary,
                        paddingHorizontal: 12,
                      }}
                    />
                  </View>
                  <PrimaryButton
                    title={tipping ? 'Opening payment…' : 'Send Tip'}
                    onPress={tipping ? () => {} : handleTip}
                  />
                  <Text style={{ color: colors.textMuted, fontSize: 11, textAlign: 'center' }}>
                    100% of your tip goes to {p.stageName} — Sequins never takes a cut.
                  </Text>
                </View>
              ) : (
                <PrimaryButton
                  title="💸 Send a Tip"
                  onPress={() => setShowTipInput(true)}
                />
              )}
              <PrimaryButton
                title="Request Booking"
                variant="ghost"
                onPress={() => router.push(`/performer/${p.id}/book` as any)}
              />
              {p.commissionsEnabled && (
                <PrimaryButton
                  title="Request Commission"
                  variant="ghost"
                  onPress={() => router.push((`/performer/${p.id}/book?type=commission`) as any)}
                />
              )}
            </View>
          )}

          {isOwner && (
            <View style={{ marginTop: 20, gap: 10 }}>
              <ProgressMeter
                title="Finish your profile"
                showChecklist
                doneMessage="Your profile is complete — hosts and fans see the full picture. ✨"
                items={performerProgressItems(
                  {
                    stageName: p.stageName,
                    photo: !!p.photoUrl,
                    bio: p.bio,
                    bookingInfo: p.bookingInfo,
                    instagramUrl: p.instagramUrl,
                    tiktokUrl: p.tiktokUrl,
                    websiteUrl: p.websiteUrl,
                    rolesCount,
                  },
                  () => router.push(`/performer/${p.id}/edit` as any),
                )}
              />
              <PrimaryButton
                title="✏️ Edit My Profile"
                onPress={() => router.push(`/performer/${p.id}/edit` as any)}
              />
              <PrimaryButton
                variant="ghost"
                title="📬 Booking Requests"
                onPress={() => router.push(`/performer/${p.id}/requests` as any)}
              />
            </View>
          )}

          {/* ── Commissions info ───────────────────────────────────────── */}
          {p.commissionsEnabled && (p.commissionBlurb || p.commissionPricing) && (
            <View style={{ marginTop: 24, backgroundColor: colors.surface, borderRadius: 14, padding: 16, borderWidth: 1, borderColor: colors.border }}>
              <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 8 }}>
                Commissions Open
              </Text>
              {p.commissionBlurb ? (
                <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 15 }}>{p.commissionBlurb}</Text>
              ) : null}
              {p.commissionPricing ? (
                <Text style={{ color: colors.textSecondary, fontSize: 13, marginTop: 4 }}>{p.commissionPricing}</Text>
              ) : null}
            </View>
          )}

          {/* ── Upcoming shows ─────────────────────────────────────────── */}
          {upcomingShows.length > 0 && (
            <View style={{ marginTop: 28 }}>
              <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 12 }}>
                Upcoming Shows
              </Text>
              <View style={{ gap: 10 }}>
                {upcomingShows.map(show => (
                  <Link key={show.id} href={`/event/${show.id}` as any} asChild>
                    <Pressable style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: colors.border }}>
                      {show.imageUrl && (
                        <Image source={{ uri: show.imageUrl }} style={{ width: 72, height: 72 }} resizeMode="cover" />
                      )}
                      <View style={{ flex: 1, padding: 12 }}>
                        <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 14 }} numberOfLines={1}>
                          {show.title}
                        </Text>
                        <Text style={{ color: colors.accent, fontSize: 12, marginTop: 2 }}>
                          {formatShowDate(show.datetimeStart)}
                        </Text>
                        {!!show.venue?.name && (
                          <Text style={{ color: colors.textMuted, fontSize: 11, marginTop: 1 }} numberOfLines={1}>
                            {show.venue.name}{show.venue.city ? ` · ${show.venue.city}` : ''}
                          </Text>
                        )}
                      </View>
                      <View style={{ paddingRight: 12 }}>
                        <Text style={{ color: colors.teal, fontWeight: '800', fontSize: 13 }}>
                          {isUnclaimedHost(show.hostId) ? 'Venue tickets' : show.ticketing?.price ? `$${show.ticketing.price}` : 'Free'}
                        </Text>
                      </View>
                    </Pressable>
                  </Link>
                ))}
              </View>
            </View>
          )}

        </View>
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}
