// app/(tabs)/profile.tsx
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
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
import * as WebBrowser from 'expo-web-browser';
import * as ImagePicker from 'expo-image-picker';
import { deleteAccount, getEmail, getSession, isGuest, removeAvatar, signOut, updateDisplayName, uploadAvatar } from '../../lib/authStore';
import { getFollowedIds } from '../../lib/followStore';
import { getPayoutAccount, loadPayoutAccount, type PayoutAccount } from '../../lib/payoutStore';
import { getSubscription, loadSubscription, isPro } from '../../lib/subscriptionStore';
import { getTickets, loadTickets, type Ticket } from '../../lib/ticketStore';
import { deleteListing, getMyListings, loadListings, markSold, type Listing } from '../../lib/marketplaceStore';
import { loadMyPerformerProfile, fetchPerformerById, loadTalentRoles, updatePerformerProfile, type PerformerRecord } from '../../lib/performerStore';
import { progressPercent } from '../../components/ProgressMeter';
import { performerProgressItems } from '../../lib/profileCompletion';
import { loadEvents, loadPerformerEvents, loadHostEvents, getHostEvents, type EventRecord } from '../../lib/eventsStore';
import { clearRole, getRole } from '../../lib/userStore';
import { colors } from '../../src/theme/colors';
import { appVersionLabel } from '../../lib/appVersion';

// Role-specific sections shown beneath the main profile card
const ROLE_SECTIONS: Record<string, { emoji: string; label: string; sublabel: string }[]> = {
  artist: [
    { emoji: '🎭', label: 'Performer Profile', sublabel: 'Edit your public page, bio & photos' },
    { emoji: '🗓', label: 'Bookings', sublabel: 'View upcoming and past gigs' },
    { emoji: '📬', label: 'Event Invites', sublabel: 'Respond to role invitations from hosts' },
    { emoji: '💰', label: 'Earnings', sublabel: 'Tips, bookings, and commissions' },
    { emoji: '🏦', label: 'Payout Setup', sublabel: 'Connect Stripe to receive commissions & tips' },
    { emoji: '📈', label: 'Your Rankings', sublabel: 'See where you rank in Discover' },
  ],
  host: [
    { emoji: '🎪', label: 'My Events', sublabel: 'Manage events you\'ve created' },
    { emoji: '👥', label: 'Staff Roster', sublabel: 'Manage DJs, door crew, tip takers' },
    { emoji: '🧾', label: 'Invoices', sublabel: 'View and send event invoices' },
    { emoji: '💸', label: 'Payouts', sublabel: 'Pay staff via Stripe' },
    { emoji: '🏦', label: 'Payout Setup', sublabel: 'Connect Stripe to receive ticket sale payouts' },
    { emoji: '👑', label: 'Subscription', sublabel: 'Free plan — 1 event/month' },
    { emoji: '📈', label: 'Your Rankings', sublabel: 'See where your events rank in Discover' },
  ],
  fan: [
    { emoji: '🎟️', label: 'My Tickets', sublabel: 'Your purchased event tickets' },
    { emoji: '⭐', label: 'Following', sublabel: 'Artists and venues you follow' },
    { emoji: '💝', label: 'Tips Sent', sublabel: 'Your tipping history' },
  ],
};

const ROLE_COLORS: Record<string, string> = {
  artist: colors.coral,
  host:   colors.peach,
  fan:    colors.teal,
};

const ROLE_LABELS: Record<string, string> = {
  artist: '💃 Talent',
  host:   '🎪 Host',
  fan:    '🎟️ Fan',
};

function getInitials(name?: string, email?: string): string {
  if (name?.trim()) return name.trim().slice(0, 2).toUpperCase();
  if (email) return email.slice(0, 2).toUpperCase();
  return '??';
}

// "Bussy Syrup · 67% done — next: add a profile photo". Keeps the unfinished
// profile in view every time they open the Profile tab (Zeigarnik effect).
function profileSublabel(p: PerformerRecord, rolesCount?: number): string {
  const items = performerProgressItems({
    stageName: p.stageName, photo: !!p.photoUrl, bio: p.bio, bookingInfo: p.bookingInfo,
    instagramUrl: p.instagramUrl, tiktokUrl: p.tiktokUrl, websiteUrl: p.websiteUrl, rolesCount,
  });
  const pct = progressPercent(items);
  const next = items.find(i => !i.done);
  if (!next || rolesCount === undefined) return p.stageName;
  return `${p.stageName} · ${pct}% done — next: ${next.label.toLowerCase()}`;
}

export default function ProfileTab() {
  const email = getEmail();
  const guest = isGuest();
  const meta = getSession()?.user?.user_metadata ?? {};
  const displayNameFromMeta = meta.display_name as string | undefined;
  // Host details saved by host/setup.tsx
  const hostName = (meta.venue_name as string | undefined)?.trim();
  const hostCity = (meta.city as string | undefined)?.trim();
  const hostBio  = (meta.host_bio as string | undefined)?.trim();
  const hostType = meta.host_type as string | undefined;
  // Bumped on focus so the header and host card re-read the refreshed session
  // after returning from the host or performer edit screens.
  const [, setFocusTick] = useState(0);
  const role = getRole() ?? 'fan';

  const [editingName,      setEditingName]      = useState(false);
  const [nameInput,        setNameInput]        = useState(displayNameFromMeta ?? '');
  const [events,           setEvents]           = useState<EventRecord[]>([]);
  const [myTickets,        setMyTickets]        = useState<Ticket[]>([]);
  const [myListings,       setMyListings]       = useState<Listing[]>([]);
  const [myArtistProfile,  setMyArtistProfile]  = useState<PerformerRecord | null>(null);
  const [myRolesCount,     setMyRolesCount]     = useState<number | undefined>(undefined);
  const [myUpcomingShows,  setMyUpcomingShows]  = useState<EventRecord[]>([]);
  const [myHostEvents,     setMyHostEvents]     = useState<EventRecord[]>([]);
  const [followedProfiles, setFollowedProfiles] = useState<PerformerRecord[]>([]);
  const [myPayoutAccount,   setMyPayoutAccount]   = useState<PayoutAccount | null>(null);
  const [mySubscription,    setMySubscription]    = useState(getSubscription());

  // Reload tickets, listings, performer profile, and upcoming shows on focus.
  useFocusEffect(
    useCallback(() => {
      setFocusTick(t => t + 1);
      if (!guest) {
        loadEvents().then(evs => setEvents(evs));
        loadTickets().then(() => setMyTickets(getTickets()));
        loadListings().then(() => setMyListings(getMyListings()));
        if (role === 'host') {
          loadHostEvents().then(() => setMyHostEvents(getHostEvents()));
        }
        if (role === 'host' || role === 'artist') {
          loadPayoutAccount().then(() => setMyPayoutAccount(getPayoutAccount()));
        }
        if (role === 'host') {
          loadSubscription().then(() => setMySubscription(getSubscription()));
        }
        // Load followed performer profiles from Supabase
        const followedIds = getFollowedIds();
        if (followedIds.length > 0) {
          Promise.all(followedIds.map(id => fetchPerformerById(id).catch(() => null)))
            .then(profiles => setFollowedProfiles(profiles.filter(Boolean) as PerformerRecord[]));
        } else {
          setFollowedProfiles([]);
        }
        if (role === 'host') {
          // Artist-hosts can also have a performer page.
          loadMyPerformerProfile().then(profile => {
            setMyArtistProfile(profile);
            if (profile) loadTalentRoles(profile.id).then(r => setMyRolesCount(r.length)).catch(() => {});
          });
        }
        if (role === 'artist') {
          loadMyPerformerProfile().then(profile => {
            setMyArtistProfile(profile);
            if (profile) {
              loadTalentRoles(profile.id).then(r => setMyRolesCount(r.length)).catch(() => {});
              loadPerformerEvents(profile.id).then(shows => setMyUpcomingShows(shows.slice(0, 5)));
            } else {
              setMyUpcomingShows([]);
            }
          });
        }
      }
    }, [guest, role]),
  );

  const [savingPhoto, setSavingPhoto] = useState(false);

  // Change the profile picture at the top of the Profile tab. Works for every
  // role (saved on the account). A Talent account's performer photo is
  // updated too, so their public page matches.
  async function pickAvatar() {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission needed', 'Please allow photo library access to change your profile photo.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
    });
    if (result.canceled || !result.assets[0]) return;
    setSavingPhoto(true);
    try {
      const url = await uploadAvatar(result.assets[0].uri, result.assets[0].mimeType);
      if (role === 'artist' && myArtistProfile) {
        const updated = await updatePerformerProfile(myArtistProfile.id, { photoUrl: url });
        setMyArtistProfile(updated);
      }
      setFocusTick(t => t + 1);
    } catch (e: any) {
      Alert.alert('Could not update photo', e?.message ?? 'Please try again.');
    } finally {
      setSavingPhoto(false);
    }
  }

  function handleAvatarPress() {
    if (guest) return;
    const hasOwnPhoto = !!(getSession()?.user?.user_metadata?.avatar_url);
    Alert.alert('Profile photo', undefined, [
      { text: hasOwnPhoto ? 'Change photo' : 'Add a photo', onPress: pickAvatar },
      ...(hasOwnPhoto ? [{
        text: 'Remove photo',
        style: 'destructive' as const,
        onPress: async () => {
          try { await removeAvatar(); setFocusTick(t => t + 1); }
          catch (e: any) { Alert.alert('Could not remove photo', e?.message ?? 'Please try again.'); }
        },
      }] : []),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  }

  async function saveName() {
    await updateDisplayName(nameInput);
    setEditingName(false);
  }

  function handleOpenLegal() {
    Alert.alert('Legal', 'Choose a document to view', [
      { text: 'Privacy Policy', onPress: () => WebBrowser.openBrowserAsync('https://www.thebradleyproject.com/privacy') },
      { text: 'Terms of Service', onPress: () => WebBrowser.openBrowserAsync('https://www.thebradleyproject.com/terms') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  async function handleSignOut() {
    Alert.alert('Sign Out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: async () => {
          await signOut();
          router.replace('/auth');
        },
      },
    ]);
  }

  async function handleDeleteAccount() {
    Alert.alert(
      'Delete Account',
      'This will permanently delete your account and all your data. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete Account',
          style: 'destructive',
          onPress: () => {
            // Second confirmation — makes it harder to do accidentally.
            Alert.alert(
              'Are you absolutely sure?',
              'Your account, tickets, listings, and profile will be gone forever.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Yes, delete everything',
                  style: 'destructive',
                  onPress: async () => {
                    try {
                      await deleteAccount();
                      router.replace('/auth');
                    } catch (e: any) {
                      Alert.alert('Account not deleted', e?.message ?? 'Could not delete account. Please try again or contact support.');
                    }
                  },
                },
              ],
            );
          },
        },
      ],
    );
  }

  async function handleChangeRole() {
    Alert.alert('Change Role', 'This will take you back to role selection.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Continue',
        onPress: async () => {
          await clearRole();
          router.replace('/onboarding');
        },
      },
    ]);
  }

  const followedPerformers = followedProfiles;
  const baseSections = ROLE_SECTIONS[role] ?? ROLE_SECTIONS.fan;
  // Artist-hosts (or hosts who also made a performer page) get a shortcut to it.
  const sections = role === 'host' && (myArtistProfile || hostType === 'artist')
    ? [ROLE_SECTIONS.artist[0], ROLE_SECTIONS.artist.find(x => x.label === 'Event Invites')!, ...baseSections]
    : baseSections;
  const roleColor = ROLE_COLORS[role] ?? colors.teal;
  const roleLabel = ROLE_LABELS[role] ?? 'Fan';
  // Name shown on the Profile card: whatever the user named themselves
  // (display name, host name, or stage name) before falling back to the email.
  const chosenName = displayNameFromMeta?.trim()
    || (role === 'host' ? hostName : undefined)
    || (role === 'artist' ? myArtistProfile?.stageName : undefined)
    || undefined;
  const initials = getInitials(chosenName, email);
  // Read fresh each render (focus tick bumps re-render after a change).
  const accountAvatar = (getSession()?.user?.user_metadata?.avatar_url as string | undefined)?.trim();
  const avatarUrl = accountAvatar || myArtistProfile?.photoUrl || undefined;
  const displayName = chosenName || (email ? email.split('@')[0] : 'Guest');

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
      <KeyboardAwareScrollView bottomOffset={24} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: 48 }}>

        {/* Avatar + name card */}
        <View style={{
          backgroundColor: colors.surface,
          borderRadius: 20,
          padding: 24,
          alignItems: 'center',
          borderWidth: 1,
          borderColor: colors.border,
          marginBottom: 20,
        }}>
          {/* Avatar circle — tap to add/change/remove the profile photo */}
          <Pressable
            onPress={handleAvatarPress}
            disabled={guest || savingPhoto}
            accessibilityRole="button"
            accessibilityLabel="Change profile photo"
            style={{ marginBottom: 12 }}
          >
            <View style={{
              width: 80, height: 80, borderRadius: 40,
              backgroundColor: roleColor,
              alignItems: 'center', justifyContent: 'center',
              overflow: 'hidden',
            }}>
              {avatarUrl ? (
                <Image source={{ uri: avatarUrl }} style={{ width: 80, height: 80 }} />
              ) : (
                <Text style={{ color: colors.navy, fontSize: 28, fontWeight: '900' }}>{initials}</Text>
              )}
              {savingPhoto && (
                <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#0008', alignItems: 'center', justifyContent: 'center' }}>
                  <ActivityIndicator color="#fff" />
                </View>
              )}
            </View>
            {!guest && (
              <View style={{
                position: 'absolute', right: -2, bottom: -2,
                width: 28, height: 28, borderRadius: 14,
                backgroundColor: colors.surface,
                borderWidth: 2, borderColor: roleColor,
                alignItems: 'center', justifyContent: 'center',
              }}>
                <Text style={{ fontSize: 13 }}>📷</Text>
              </View>
            )}
          </Pressable>

          {/* Display name (editable) */}
          {editingName ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <TextInput
                value={nameInput}
                onChangeText={setNameInput}
                placeholder="Your name"
                placeholderTextColor={colors.textMuted}
                autoFocus
                style={{
                  color: colors.textPrimary,
                  fontSize: 18,
                  fontWeight: '700',
                  borderBottomWidth: 2,
                  borderBottomColor: colors.teal,
                  paddingBottom: 4,
                  minWidth: 120,
                  textAlign: 'center',
                }}
              />
              <Pressable onPress={saveName}>
                <Text style={{ color: colors.teal, fontWeight: '700', fontSize: 15 }}>Save</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={() => { setNameInput(chosenName ?? ''); setEditingName(true); }}
              style={{ marginBottom: 8 }}
            >
              <Text style={{ color: colors.textPrimary, fontSize: 20, fontWeight: '800', textAlign: 'center' }}>
                {displayName}{' '}
                <Text style={{ color: colors.textMuted, fontSize: 14, fontWeight: '400' }}>✎</Text>
              </Text>
            </Pressable>
          )}

          {/* Role badge */}
          <View style={{
            backgroundColor: roleColor + '22',
            borderRadius: 20,
            paddingHorizontal: 14,
            paddingVertical: 5,
            borderWidth: 1,
            borderColor: roleColor,
            marginBottom: 8,
          }}>
            <Text style={{ color: roleColor, fontWeight: '700', fontSize: 13 }}>{roleLabel}</Text>
          </View>

          {/* Auth method */}
          <Text style={{ color: colors.textMuted, fontSize: 13 }}>
            {guest ? 'Browsing as guest' : email ?? ''}
          </Text>

          {/* Guest upgrade prompt */}
          {guest && (
            <Pressable
              onPress={() => router.push('/auth')}
              style={{
                marginTop: 14,
                backgroundColor: colors.teal,
                borderRadius: 10,
                paddingHorizontal: 20,
                paddingVertical: 10,
              }}
            >
              <Text style={{ color: colors.navy, fontWeight: '800', fontSize: 14 }}>
                Create an Account
              </Text>
            </Pressable>
          )}
        </View>

        {/* ── Host profile card ─────────────────────────────────────────── */}
        {role === 'host' && !guest && (
          <View style={{
            backgroundColor: colors.surface,
            borderRadius: 16,
            padding: 18,
            borderWidth: 1,
            borderColor: colors.border,
            marginBottom: 24,
          }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 10 }}>
              <Text style={{ flex: 1, color: colors.textMuted, fontSize: 12, fontWeight: '700', letterSpacing: 1 }}>
                YOUR HOST PROFILE
              </Text>
              <Pressable
                onPress={() => router.push('/host/setup?edit=1' as any)}
                accessibilityRole="button"
                hitSlop={10}
              >
                <Text style={{ color: colors.teal, fontWeight: '700', fontSize: 14 }}>
                  {hostName ? 'Edit' : 'Set up'}
                </Text>
              </Pressable>
            </View>
            {hostName ? (
              <>
                <Text style={{ color: colors.textPrimary, fontSize: 18, fontWeight: '800' }}>{hostName}</Text>
                <Text style={{ color: colors.textSecondary, fontSize: 13, marginTop: 2 }}>
                  {[hostType === 'artist' ? 'Artist Host' : 'Venue / Business', hostCity].filter(Boolean).join(' · ')}
                </Text>
                {hostBio ? (
                  <Text style={{ color: colors.textPrimary, fontSize: 14, lineHeight: 20, marginTop: 10 }}>
                    {hostBio}
                  </Text>
                ) : (
                  <Text style={{ color: colors.textMuted, fontSize: 13, marginTop: 10 }}>
                    Add a few lines about your shows so performers and fans know what to expect.
                  </Text>
                )}
              </>
            ) : (
              <Text style={{ color: colors.textMuted, fontSize: 13, lineHeight: 19 }}>
                Add your host name, city and a short bio so performers know who's inviting them.
              </Text>
            )}
          </View>
        )}

        {/* Role-specific sections */}
        <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '700', letterSpacing: 1, marginBottom: 10 }}>
          {roleLabel.toUpperCase().replace(/[^A-Z ]/g, '').trim()} FEATURES
        </Text>
        <View style={{ gap: 10, marginBottom: 24 }}>
          {sections.map((item) => {
            const isMyTickets        = item.label === 'My Tickets';
            const isPerformerProfile = item.label === 'Performer Profile';
            const isBookings         = item.label === 'Bookings';
            const isEventInvites     = item.label === 'Event Invites';
            const isMyEvents         = item.label === 'My Events';
            const isStaffRoster      = item.label === 'Staff Roster';
            const isPayoutSetup      = item.label === 'Payout Setup';
            const isSubscription     = item.label === 'Subscription';
            const isRankings         = item.label === 'Your Rankings';

            const sublabel = isMyTickets && myTickets.length > 0
              ? `${myTickets.length} ticket${myTickets.length === 1 ? '' : 's'} purchased`
              : isPerformerProfile && myArtistProfile
              ? profileSublabel(myArtistProfile, myRolesCount)
              : isPerformerProfile && !myArtistProfile
              ? 'Tap to create your public talent page'
              : isBookings && myArtistProfile
              ? 'View and respond to booking requests'
              : isBookings
              ? 'Create your talent profile first'
              : isEventInvites && !myArtistProfile
              ? 'Create your talent profile first'
              : isPayoutSetup && myPayoutAccount?.onboarding_complete && myPayoutAccount?.payouts_enabled
              ? 'Active — payouts are ready'
              : isPayoutSetup && myPayoutAccount
              ? 'Setup in progress — tap to continue'
              : isSubscription
              ? (isPro() ? '👑 Pro — unlimited events' : 'Free plan — 1 event/month')
              : item.sublabel;

            const upcomingHostEvent = myHostEvents.find(e =>
              !e.datetimeStart || new Date(e.datetimeStart) >= new Date(),
            );

            const onPress = isMyTickets
              ? () => router.push('/(tabs)/tickets')
              : isMyEvents
              ? () => router.push('/(tabs)/organize' as any)
              : isStaffRoster
              ? () => upcomingHostEvent
                  ? router.push(`/event/${upcomingHostEvent.id}/roster` as any)
                  : router.push('/(tabs)/organize' as any)
              : isPerformerProfile && myArtistProfile
              ? () => router.push(`/performer/${myArtistProfile.id}` as any)
              : isPerformerProfile
              ? () => router.push('/performer/create' as any)
              : isBookings && myArtistProfile
              ? () => router.push(`/performer/${myArtistProfile.id}/requests` as any)
              : isBookings
              ? () => router.push('/performer/create' as any)
              : isEventInvites && myArtistProfile
              ? () => router.push(`/performer/${myArtistProfile.id}/invites` as any)
              : isEventInvites
              ? () => router.push('/performer/create' as any)
              : isPayoutSetup
              ? () => router.push('/payouts/setup' as any)
              : isSubscription
              ? () => router.push('/subscription' as any)
              : isRankings
              ? () => router.push('/promotion/rankings' as any)
              : () => Alert.alert('Coming Soon', `${item.label} will be available in a future update.`);

            const isActive = (isMyTickets && myTickets.length > 0)
              || (isPerformerProfile && !!myArtistProfile)
              || (isBookings && !!myArtistProfile)
              || (isEventInvites && !!myArtistProfile)
              || isMyEvents
              || isStaffRoster
              || (isPayoutSetup && !!myPayoutAccount?.onboarding_complete && !!myPayoutAccount?.payouts_enabled)
              || (isSubscription && isPro());

            return (
              <Pressable
                key={item.label}
                onPress={onPress}
                style={{
                  backgroundColor: colors.surface,
                  borderRadius: 14,
                  padding: 16,
                  flexDirection: 'row',
                  alignItems: 'center',
                  borderWidth: 1,
                  borderColor: isActive ? colors.teal + '55' : colors.border,
                  gap: 14,
                }}
              >
                <Text style={{ fontSize: 24 }}>{item.emoji}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 15 }}>{item.label}</Text>
                  <Text style={{ color: isActive ? colors.teal : colors.textSecondary, fontSize: 13, marginTop: 2 }}>
                    {sublabel}
                  </Text>
                </View>
                <Text style={{ color: colors.textMuted, fontSize: 18 }}>›</Text>
              </Pressable>
            );
          })}
        </View>

        {/* ── Talent setup CTA — shown when role=artist but no profile yet ── */}
        {role === 'artist' && !myArtistProfile && !guest && (
          <Pressable
            onPress={() => router.push('/performer/create' as any)}
            style={{
              backgroundColor: colors.coral + '18',
              borderRadius: 18,
              padding: 20,
              borderWidth: 2,
              borderColor: colors.coral,
              marginBottom: 24,
              alignItems: 'center',
              gap: 10,
            }}
          >
            <Text style={{ fontSize: 40 }}>🎭</Text>
            <Text style={{ color: colors.coral, fontWeight: '900', fontSize: 18, textAlign: 'center' }}>
              Set up your talent profile
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 14, textAlign: 'center', lineHeight: 20 }}>
              Create your public page so hosts can discover you, book you, and send event invites.
            </Text>
            <View style={{
              backgroundColor: colors.coral,
              borderRadius: 12,
              paddingHorizontal: 24,
              paddingVertical: 12,
              marginTop: 4,
            }}>
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 15 }}>Create Talent Profile →</Text>
            </View>
          </Pressable>
        )}

        {/* ── My Upcoming Shows — artist with a profile and tagged events ── */}
        {role === 'artist' && myArtistProfile && myUpcomingShows.length > 0 && (
          <>
            <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '700', letterSpacing: 1, marginBottom: 10 }}>
              MY UPCOMING SHOWS ({myUpcomingShows.length})
            </Text>
            <View style={{
              backgroundColor: colors.surface,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: colors.border,
              marginBottom: 24,
              overflow: 'hidden',
            }}>
              {myUpcomingShows.map((show, index) => {
                const dateStr = show.datetimeStart
                  ? new Date(show.datetimeStart).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                  : '';
                const location = [show.venue?.city, show.venue?.state].filter(Boolean).join(', ');
                return (
                  <Pressable
                    key={show.id}
                    onPress={() => router.push(`/event/${show.id}` as any)}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      padding: 14,
                      gap: 12,
                      borderTopWidth: index === 0 ? 0 : 1,
                      borderTopColor: colors.border,
                    }}
                  >
                    {show.imageUrl ? (
                      <Image source={{ uri: show.imageUrl }} style={{ width: 44, height: 44, borderRadius: 8 }} />
                    ) : (
                      <View style={{
                        width: 44, height: 44, borderRadius: 8,
                        backgroundColor: colors.navy,
                        alignItems: 'center', justifyContent: 'center',
                      }}>
                        <Text style={{ fontSize: 20 }}>🎭</Text>
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 14 }} numberOfLines={1}>
                        {show.title}
                      </Text>
                      <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2 }}>
                        {dateStr}{location ? ` · ${location}` : ''}
                      </Text>
                    </View>
                    <Text style={{ color: colors.textMuted, fontSize: 18 }}>›</Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}

        {/* Following section — only shown when the user follows at least one artist */}
        {followedPerformers.length > 0 && (
          <>
            <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '700', letterSpacing: 1, marginBottom: 10 }}>
              FOLLOWING ({followedPerformers.length})
            </Text>
            <View style={{
              backgroundColor: colors.surface,
              borderRadius: 14,
              padding: 16,
              borderWidth: 1,
              borderColor: colors.border,
              marginBottom: 24,
            }}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 16 }}
              >
                {followedPerformers.map(p => (
                  <Pressable
                    key={p.id}
                    onPress={() => router.push(`/performer/${p.id}`)}
                    style={{ alignItems: 'center', width: 68 }}
                  >
                    {p.photoUrl ? (
                      <Image
                        source={{ uri: p.photoUrl }}
                        style={{ width: 56, height: 56, borderRadius: 28, borderWidth: 2, borderColor: roleColor }}
                      />
                    ) : (
                      <View style={{
                        width: 56, height: 56, borderRadius: 28,
                        backgroundColor: roleColor + '33',
                        borderWidth: 2, borderColor: roleColor,
                        alignItems: 'center', justifyContent: 'center',
                      }}>
                        <Text style={{ color: roleColor, fontWeight: '800', fontSize: 18 }}>
                          {p.stageName.slice(0, 1).toUpperCase()}
                        </Text>
                      </View>
                    )}
                    <Text
                      numberOfLines={2}
                      style={{ color: colors.textSecondary, fontSize: 11, marginTop: 6, textAlign: 'center', lineHeight: 14 }}
                    >
                      {p.stageName}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          </>
        )}

        {/* Upcoming tickets preview */}
        {myTickets.length > 0 && (
          <>
            <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '700', letterSpacing: 1, marginBottom: 10 }}>
              MY TICKETS ({myTickets.length})
            </Text>
            <View style={{
              backgroundColor: colors.surface,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: colors.border,
              marginBottom: 24,
              overflow: 'hidden',
            }}>
              {myTickets.slice(0, 3).map((ticket, index) => {
                const ev = events.find(e => e.id === ticket.event_id);
                if (!ev) return null;
                const dateStr = new Date(ev.datetimeStart ?? '').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
                return (
                  <Pressable
                    key={ticket.id}
                    onPress={() => router.push('/(tabs)/tickets')}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      padding: 14,
                      gap: 12,
                      borderTopWidth: index === 0 ? 0 : 1,
                      borderTopColor: colors.border,
                    }}
                  >
                    <Image source={{ uri: ev.imageUrl }} style={{ width: 44, height: 44, borderRadius: 8 }} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 14 }} numberOfLines={1}>
                        {ev.title}
                      </Text>
                      <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2 }}>
                        {dateStr} · {ev.venue?.city}
                      </Text>
                    </View>
                    <View style={{
                      backgroundColor: colors.teal + '22',
                      borderRadius: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderWidth: 1,
                      borderColor: colors.teal,
                    }}>
                      <Text style={{ color: colors.teal, fontSize: 11, fontWeight: '700' }}>🎟️</Text>
                    </View>
                  </Pressable>
                );
              })}
              {myTickets.length > 3 && (
                <Pressable
                  onPress={() => router.push('/(tabs)/tickets')}
                  style={{ padding: 14, borderTopWidth: 1, borderTopColor: colors.border, alignItems: 'center' }}
                >
                  <Text style={{ color: colors.teal, fontWeight: '700', fontSize: 13 }}>
                    View all {myTickets.length} tickets →
                  </Text>
                </Pressable>
              )}
            </View>
          </>
        )}

        {/* My Listings — only shown for artist/host with active listings */}
        {(role === 'artist' || role === 'host') && (
          <>
            <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '700', letterSpacing: 1, marginBottom: 10 }}>
              MY LISTINGS {myListings.length > 0 ? `(${myListings.length})` : ''}
            </Text>
            {myListings.length === 0 ? (
              <Pressable
                onPress={() => router.push('/marketplace/create')}
                style={{
                  backgroundColor: colors.surface,
                  borderRadius: 14,
                  padding: 18,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderStyle: 'dashed',
                  alignItems: 'center',
                  marginBottom: 24,
                  gap: 6,
                }}
              >
                <Text style={{ fontSize: 24, color: '#F59E0B' }}>✦</Text>
                <Text style={{ color: colors.textSecondary, fontWeight: '700', fontSize: 14 }}>List Something</Text>
                <Text style={{ color: colors.textMuted, fontSize: 12 }}>Post wigs, costumes, commissions & more</Text>
              </Pressable>
            ) : (
              <View style={{
                backgroundColor: colors.surface,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: colors.border,
                marginBottom: 24,
                overflow: 'hidden',
              }}>
                {myListings.map((listing, index) => (
                  <View
                    key={listing.id}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      padding: 14,
                      gap: 12,
                      borderTopWidth: index === 0 ? 0 : 1,
                      borderTopColor: colors.border,
                    }}
                  >
                    <Image
                      source={{ uri: listing.imageUrls[0] }}
                      style={{ width: 44, height: 44, borderRadius: 8 }}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 14 }} numberOfLines={1}>
                        {listing.title}
                      </Text>
                      <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2 }}>
                        {listing.price === 0 ? 'Commission' : `$${listing.price}`} · {listing.category}
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <Pressable
                        onPress={() =>
                          Alert.alert('Mark as Sold?', `Remove "${listing.title}" from the marketplace?`, [
                            { text: 'Cancel', style: 'cancel' },
                            {
                              text: 'Mark Sold',
                              onPress: async () => {
                                await markSold(listing.id);
                                setMyListings(getMyListings());
                              },
                            },
                          ])
                        }
                        style={{ backgroundColor: colors.teal + '22', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: colors.teal }}
                      >
                        <Text style={{ color: colors.teal, fontSize: 11, fontWeight: '700' }}>Sold</Text>
                      </Pressable>
                      <Pressable
                        onPress={() =>
                          Alert.alert('Delete Listing?', 'This will permanently remove your listing.', [
                            { text: 'Cancel', style: 'cancel' },
                            {
                              text: 'Delete',
                              style: 'destructive',
                              onPress: async () => {
                                await deleteListing(listing.id);
                                setMyListings(getMyListings());
                              },
                            },
                          ])
                        }
                        style={{ backgroundColor: colors.danger + '22', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: colors.danger + '66' }}
                      >
                        <Text style={{ color: colors.danger, fontSize: 11, fontWeight: '700' }}>Delete</Text>
                      </Pressable>
                    </View>
                  </View>
                ))}
                <Pressable
                  onPress={() => router.push('/marketplace/create')}
                  style={{ padding: 14, borderTopWidth: 1, borderTopColor: colors.border, alignItems: 'center' }}
                >
                  <Text style={{ color: colors.teal, fontWeight: '700', fontSize: 13 }}>+ Add Another Listing</Text>
                </Pressable>
              </View>
            )}
          </>
        )}

        {/* Settings */}
        <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '700', letterSpacing: 1, marginBottom: 10 }}>
          ACCOUNT
        </Text>
        <View style={{ gap: 10 }}>
          <Pressable
            onPress={handleChangeRole}
            style={{
              backgroundColor: colors.surface,
              borderRadius: 14,
              padding: 16,
              flexDirection: 'row',
              alignItems: 'center',
              borderWidth: 1,
              borderColor: colors.border,
              gap: 14,
            }}
          >
            <Text style={{ fontSize: 22 }}>🔄</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 15 }}>Change Role</Text>
              <Text style={{ color: colors.textSecondary, fontSize: 13, marginTop: 2 }}>Switch between Fan, Artist, or Host</Text>
            </View>
            <Text style={{ color: colors.textMuted, fontSize: 18 }}>›</Text>
          </Pressable>

          {!isGuest() && (
          <Pressable
            onPress={() => router.push('/blocked' as any)}
            style={{
              backgroundColor: colors.surface,
              borderRadius: 14,
              padding: 16,
              flexDirection: 'row',
              alignItems: 'center',
              borderWidth: 1,
              borderColor: colors.border,
              gap: 14,
            }}
          >
            <Text style={{ fontSize: 22 }}>🚫</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 15 }}>Blocked accounts</Text>
              <Text style={{ color: colors.textSecondary, fontSize: 13, marginTop: 2 }}>People you've blocked on Sequins</Text>
            </View>
            <Text style={{ color: colors.textMuted, fontSize: 18 }}>›</Text>
          </Pressable>
          )}

          <Pressable
            onPress={handleOpenLegal}
            style={{
              backgroundColor: colors.surface,
              borderRadius: 14,
              padding: 16,
              flexDirection: 'row',
              alignItems: 'center',
              borderWidth: 1,
              borderColor: colors.border,
              gap: 14,
            }}
          >
            <Text style={{ fontSize: 22 }}>📜</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.textPrimary, fontWeight: '700', fontSize: 15 }}>Legal</Text>
              <Text style={{ color: colors.textSecondary, fontSize: 13, marginTop: 2 }}>Privacy Policy & Terms of Service</Text>
            </View>
            <Text style={{ color: colors.textMuted, fontSize: 18 }}>›</Text>
          </Pressable>

          <Pressable
            onPress={handleSignOut}
            style={{
              backgroundColor: colors.surface,
              borderRadius: 14,
              padding: 16,
              flexDirection: 'row',
              alignItems: 'center',
              borderWidth: 1,
              borderColor: colors.border,
              gap: 14,
            }}
          >
            <Text style={{ fontSize: 22 }}>🚪</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.danger, fontWeight: '700', fontSize: 15 }}>Sign Out</Text>
            </View>
          </Pressable>

          {/* Delete account — only shown to authenticated (non-guest) users */}
          {!guest && (
            <Pressable
              onPress={handleDeleteAccount}
              style={{
                backgroundColor: colors.surface,
                borderRadius: 14,
                padding: 16,
                flexDirection: 'row',
                alignItems: 'center',
                borderWidth: 1,
                borderColor: colors.danger + '55',
                gap: 14,
              }}
            >
              <Text style={{ fontSize: 22 }}>🗑️</Text>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.danger, fontWeight: '700', fontSize: 15 }}>Delete Account</Text>
                <Text style={{ color: colors.textMuted, fontSize: 13, marginTop: 2 }}>Permanently remove your account and data</Text>
              </View>
            </Pressable>
          )}

          {/* Community Resources */}
          <Pressable
            onPress={() => router.push('/resources' as any)}
            style={{
              backgroundColor: '#4C1D95',
              borderRadius: 14,
              padding: 16,
              flexDirection: 'row',
              alignItems: 'center',
              borderWidth: 1,
              borderColor: '#7C3AED',
              gap: 14,
            }}
          >
            <Text style={{ fontSize: 22 }}>🏳️‍🌈</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: '#E9D5FF', fontWeight: '800', fontSize: 15 }}>Community Resources</Text>
              <Text style={{ color: '#C4B5FD', fontSize: 13, marginTop: 2 }}>Crisis lines, Portland orgs, health & legal support</Text>
            </View>
            <Text style={{ color: '#A78BFA', fontSize: 18 }}>›</Text>
          </Pressable>
        </View>

        <Text
          selectable
          style={{ color: colors.textMuted, fontSize: 12, textAlign: 'center', marginTop: 8, marginBottom: 24 }}
        >
          Sequins v{appVersionLabel()}
        </Text>

      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}
