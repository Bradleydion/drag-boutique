// app/performer/[id]/edit.tsx
// Profile edit screen — only reachable by the profile owner.
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PrimaryButton } from '../../../components/PrimaryButton';
import { RolePicker, type SelectedRole } from '../../../components/RolePicker';
import {
  checkStageName,
  fetchPerformerById,
  updatePerformerProfile,
  type StageNameStatus,
  loadTalentRoles,
  saveTalentRoles,
  formatHomeBase,
  parseHomeBase,
  requestGeocode,
  type PerformerRecord,
} from '../../../lib/performerStore';
import { getSession, updateDisplayName } from '../../../lib/authStore';
import { AccessRestricted } from '../../../components/AccessRestricted';
import { type RoleKey } from '../../../lib/eventRolesStore';
import { loadSubscription } from '../../../lib/subscriptionStore';
import { purchaseBoost, isCurrentlyPromoted, boostPriceLabel, PROMOTION_DAYS } from '../../../lib/promotionStore';
import { useStripe } from '@stripe/stripe-react-native';
import { colors as C } from '../../../src/theme/colors';
import { goBack } from '../../../lib/nav';
import { ProgressMeter } from '../../../components/ProgressMeter';
import { performerProgressItems } from '../../../lib/profileCompletion';

export default function EditPerformerProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();

  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(false);
  const [isOwner, setIsOwner]   = useState(true);

  // Form fields
  const [stageName,         setStageName]         = useState('');
  const [bio,               setBio]               = useState('');
  const [bookingInfo,       setBookingInfo]       = useState('');
  const [instagramUrl,      setInstagramUrl]      = useState('');
  const [tiktokUrl,         setTiktokUrl]         = useState('');
  const [websiteUrl,        setWebsiteUrl]        = useState('');
  const [commissionsOn,     setCommissionsOn]     = useState(false);
  const [commissionBlurb,   setCommissionBlurb]   = useState('');
  const [commissionPricing, setCommissionPricing] = useState('');
  const [phone,             setPhone]             = useState('');
  const [homeBase,          setHomeBase]          = useState('');
  const [initialHomeBase,   setInitialHomeBase]   = useState('');
  const [promotedUntil,     setPromotedUntil]     = useState<string | null | undefined>(undefined);
  const [promoting,         setPromoting]         = useState(false);
  const { initPaymentSheet, presentPaymentSheet } = useStripe();
  const [photoUri,          setPhotoUri]          = useState<string | undefined>();
  const [existingPhotoUrl,  setExistingPhotoUrl]  = useState<string | undefined>();
  const [selectedRoles,     setSelectedRoles]     = useState<SelectedRole[]>([]);
  const [nameStatus,        setNameStatus]        = useState<StageNameStatus>('unknown');

  const GOLD = '#F59E0B';

  // The Promote button's price depends on the account (see boostPriceLabel)
  const [, rerenderAfterSubLoad] = useState(0);
  useEffect(() => {
    loadSubscription().then(() => rerenderAfterSubLoad(n => n + 1));
  }, []);

  // Load current profile values
  useEffect(() => {
    if (!id) return;
    fetchPerformerById(id).then((p: PerformerRecord | null) => {
      if (!p) { goBack('/(tabs)/profile'); return; }
      setStageName(p.stageName ?? '');
      setBio(p.bio ?? '');
      setBookingInfo(p.bookingInfo ?? '');
      setInstagramUrl(p.instagramUrl ?? '');
      setTiktokUrl(p.tiktokUrl ?? '');
      setWebsiteUrl(p.websiteUrl ?? '');
      setCommissionsOn(p.commissionsEnabled ?? false);
      setCommissionBlurb(p.commissionBlurb ?? '');
      setCommissionPricing(p.commissionPricing ?? '');
      setPhone(p.phone ?? '');
      setHomeBase(formatHomeBase(p));
      setInitialHomeBase(formatHomeBase(p));
      setPromotedUntil(p.promotedUntil ?? null);
      setExistingPhotoUrl(p.photoUrl);
      setIsOwner(p.userId === getSession()?.user?.id);

      // Load existing talent roles
      loadTalentRoles(id).then(roles => {
        setSelectedRoles(roles.map(r => ({
          roleName: r.roleName as RoleKey,
          customName: r.customName,
          isPrimary: r.isPrimary,
        })));
      });

      setLoading(false);
    });
  }, [id]);

  // ── Photo picker ──────────────────────────────────────────────────────────

  async function pickPhoto() {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission needed', 'Please allow photo library access to update your profile photo.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
    });
    if (!result.canceled && result.assets[0]) {
      setPhotoUri(result.assets[0].uri);
    }
  }

  // ── Save ──────────────────────────────────────────────────────────────────

  async function handleSave() {
    if (!stageName.trim()) {
      Alert.alert('Required', 'Stage name cannot be empty.');
      return;
    }
    if (!id) return;
    setSaving(true);
    try {
      await updatePerformerProfile(id, {
        stageName:          stageName.trim(),
        bio:                bio.trim() || undefined,
        photoLocalUri:      photoUri,
        bookingInfo:        bookingInfo.trim() || undefined,
        instagramUrl:       instagramUrl.trim() || undefined,
        tiktokUrl:          tiktokUrl.trim() || undefined,
        websiteUrl:         websiteUrl.trim() || undefined,
        commissionsEnabled: commissionsOn,
        commissionBlurb:    commissionsOn ? (commissionBlurb.trim() || undefined) : undefined,
        commissionPricing:  commissionsOn ? (commissionPricing.trim() || undefined) : undefined,
        phone:              phone.trim() || undefined,
        ...parseHomeBase(homeBase),
      });
      if (homeBase.trim() && homeBase.trim() !== initialHomeBase) requestGeocode();
      // Keep the Profile tab header in sync with the stage name.
      await updateDisplayName(stageName.trim()).catch(() => {});
      await saveTalentRoles(id, selectedRoles);
      Alert.alert('Saved!', 'Your profile has been updated.', [
        { text: 'OK', onPress: () => goBack('/(tabs)/profile') },
      ]);
    } catch (e: any) {
      Alert.alert('Error', e?.message ?? 'Could not save. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  const inputStyle = {
    backgroundColor: C.surface,
    borderRadius: 10,
    padding: 12,
    color: C.textPrimary,
    marginTop: 6,
    fontSize: 15,
  } as const;

  const labelStyle = { color: C.textPrimary, fontWeight: '800' as const, fontSize: 14 };
  const sectionLabel = { color: C.textMuted, fontSize: 11, fontWeight: '700' as const, textTransform: 'uppercase' as const, letterSpacing: 0.8, marginBottom: 12 };

  if (loading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: C.navy }}>
        <Stack.Screen options={{ title: 'Edit Profile', headerBackTitle: 'Back', headerStyle: { backgroundColor: C.navy }, headerTintColor: C.teal, headerTitleStyle: { color: C.textPrimary } }} />
        <ActivityIndicator color={C.teal} style={{ marginTop: 80 }} />
      </SafeAreaView>
    );
  }

  if (!isOwner) {
    return <AccessRestricted title="Not your profile" body="You can only edit your own talent profile." />;
  }

  const displayPhoto = photoUri ?? existingPhotoUrl;

  const progressItems = performerProgressItems({
    stageName, photo: !!displayPhoto, bio, bookingInfo, instagramUrl, tiktokUrl, websiteUrl,
    rolesCount: selectedRoles.length,
  });

  async function onStageNameBlur() {
    if (!stageName.trim()) return;
    setNameStatus(await checkStageName(stageName, id));
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.navy }}>
      <Stack.Screen
        options={{
          title: 'Edit Profile',
          headerBackTitle: 'Back',
          headerStyle: { backgroundColor: C.navy },
          headerTintColor: C.teal,
          headerTitleStyle: { color: C.textPrimary },
        }}
      />

      <View style={{ flex: 1 }}>


        <KeyboardAwareScrollView bottomOffset={24} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>

        <ProgressMeter items={progressItems} title="Profile strength" />

        {/* ── Profile photo ─────────────────────────────────────────────── */}
        <View style={{ alignItems: 'center', marginBottom: 28 }}>
          <Pressable onPress={pickPhoto} style={{ alignItems: 'center' }}>
            {displayPhoto ? (
              <Image
                source={{ uri: displayPhoto }}
                style={{ width: 120, height: 120, borderRadius: 60, borderWidth: 3, borderColor: C.teal }}
              />
            ) : (
              <View style={{ width: 120, height: 120, borderRadius: 60, backgroundColor: C.surface, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: C.border, borderStyle: 'dashed' }}>
                <Ionicons name="camera" size={36} color={C.textMuted} />
              </View>
            )}
            <View style={{ marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Ionicons name="camera-outline" size={14} color={C.teal} />
              <Text style={{ color: C.teal, fontWeight: '700', fontSize: 13 }}>
                {displayPhoto ? 'Change Photo' : 'Add Photo'}
              </Text>
            </View>
          </Pressable>
        </View>

        {/* ── Basics ───────────────────────────────────────────────────── */}
        <Text style={sectionLabel}>Basics</Text>

        <Text style={labelStyle}>Stage Name *</Text>
        <TextInput
          value={stageName}
          onChangeText={v => { setStageName(v); setNameStatus('unknown'); }}
          onBlur={onStageNameBlur}
          placeholder="Your stage name"
          placeholderTextColor={C.textMuted}
          autoCorrect={false}
          style={inputStyle}
        />
        {(nameStatus === 'taken' || nameStatus === 'unclaimed') && (
          <Text style={{ color: C.coral, fontSize: 12, marginTop: 4 }}>
            Another profile already uses that name. Pick a different spelling.
          </Text>
        )}

        <View style={{ height: 14 }} />
        <Text style={labelStyle}>Bio</Text>
        <TextInput
          value={bio}
          onChangeText={setBio}
          placeholder="Tell fans who you are…"
          placeholderTextColor={C.textMuted}
          multiline
          style={[inputStyle, { minHeight: 96, textAlignVertical: 'top' }]}
        />

        <View style={{ height: 14 }} />
        <Text style={labelStyle}>Location / Booking Info</Text>
        <TextInput
          value={bookingInfo}
          onChangeText={setBookingInfo}
          placeholder="e.g. Portland-based. Travel negotiable."
          placeholderTextColor={C.textMuted}
          style={inputStyle}
        />

        {/* ── Roles ────────────────────────────────────────────────────── */}
        <View style={{ height: 24 }} />
        <Text style={sectionLabel}>What you do</Text>
        <Text style={labelStyle}>Talent Roles</Text>
        <Text style={{ color: C.textMuted, fontSize: 12, marginTop: 2, marginBottom: 10 }}>
          Select every role you're confident filling. Long-press to set your primary.
        </Text>
        <RolePicker selected={selectedRoles} onChange={setSelectedRoles} />

        <View style={{ height: 20 }} />
        <Text style={labelStyle}>Home base</Text>
        <TextInput
          value={homeBase}
          onChangeText={setHomeBase}
          placeholder="Portland, OR"
          placeholderTextColor={C.textMuted}
          autoCapitalize="words"
          autoCorrect={false}
          style={inputStyle}
        />
        <Text style={{ color: C.textMuted, fontSize: 11, marginTop: 4 }}>
          City and state, so fans and hosts nearby can find you. Only your city is shown, never an address.
        </Text>

        {/* ── Payments ─────────────────────────────────────────────────── */}
        <View style={{ height: 24 }} />
        <Text style={sectionLabel}>Payments</Text>

        <Text style={labelStyle}>Phone (for host contact)</Text>
        <TextInput
          value={phone}
          onChangeText={setPhone}
          placeholder="+1 503 555 0100"
          placeholderTextColor={C.textMuted}
          keyboardType="phone-pad"
          style={inputStyle}
        />
        <Text style={{ color: C.textMuted, fontSize: 11, marginTop: 4 }}>
          Only visible to hosts who book you. Used for SMS/WhatsApp coordination.
        </Text>

        {/* ── Social links ─────────────────────────────────────────────── */}
        <View style={{ height: 24 }} />
        <Text style={sectionLabel}>Social Links</Text>

        <Text style={labelStyle}>Instagram</Text>
        <TextInput
          value={instagramUrl}
          onChangeText={setInstagramUrl}
          placeholder="@yourhandle or profile link"
          placeholderTextColor={C.textMuted}
          autoCapitalize="none"
          keyboardType="url"
          style={inputStyle}
        />

        <View style={{ height: 14 }} />
        <Text style={labelStyle}>TikTok</Text>
        <TextInput
          value={tiktokUrl}
          onChangeText={setTiktokUrl}
          placeholder="@yourhandle or profile link"
          placeholderTextColor={C.textMuted}
          autoCapitalize="none"
          keyboardType="url"
          style={inputStyle}
        />

        <View style={{ height: 14 }} />
        <Text style={labelStyle}>Website</Text>
        <TextInput
          value={websiteUrl}
          onChangeText={setWebsiteUrl}
          placeholder="https://yourwebsite.com"
          placeholderTextColor={C.textMuted}
          autoCapitalize="none"
          keyboardType="url"
          style={inputStyle}
        />

        {/* ── Commissions ──────────────────────────────────────────────── */}
        <View style={{ height: 24 }} />
        <View style={{ backgroundColor: C.surface, borderRadius: 14, padding: 16, borderWidth: 1, borderColor: commissionsOn ? C.teal + '55' : C.border }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View>
              <Text style={{ color: C.textPrimary, fontWeight: '800', fontSize: 15 }}>Commissions</Text>
              <Text style={{ color: C.textMuted, fontSize: 12, marginTop: 2 }}>Accept custom orders from fans</Text>
            </View>
            <Switch
              value={commissionsOn}
              onValueChange={setCommissionsOn}
              trackColor={{ false: C.border, true: C.teal }}
              thumbColor="#fff"
            />
          </View>

          {commissionsOn && (
            <View style={{ marginTop: 16, gap: 12 }}>
              <View>
                <Text style={{ color: C.textSecondary, fontWeight: '700', fontSize: 13, marginBottom: 6 }}>What you offer</Text>
                <TextInput
                  value={commissionBlurb}
                  onChangeText={setCommissionBlurb}
                  placeholder="e.g. Custom wig styling + costumes"
                  placeholderTextColor={C.textMuted}
                  style={inputStyle}
                />
              </View>
              <View>
                <Text style={{ color: C.textSecondary, fontWeight: '700', fontSize: 13, marginBottom: 6 }}>Pricing notes</Text>
                <TextInput
                  value={commissionPricing}
                  onChangeText={setCommissionPricing}
                  placeholder="e.g. Starting at $150"
                  placeholderTextColor={C.textMuted}
                  style={inputStyle}
                />
              </View>
            </View>
          )}
        </View>

        {/* ── Promote ──────────────────────────────────────────────────── */}
        <View style={{ height: 24 }} />
        <View style={{
          backgroundColor: isCurrentlyPromoted(true, promotedUntil) ? GOLD + '14' : C.surface,
          borderRadius: 14,
          borderWidth: isCurrentlyPromoted(true, promotedUntil) ? 2 : 1,
          borderColor: isCurrentlyPromoted(true, promotedUntil) ? GOLD : C.border,
          padding: 16,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <Text style={{ fontSize: 18, color: GOLD }}>✦</Text>
            <View>
              <Text style={{ color: isCurrentlyPromoted(true, promotedUntil) ? GOLD : C.textPrimary, fontWeight: '900', fontSize: 15 }}>
                {isCurrentlyPromoted(true, promotedUntil) ? 'Currently promoted' : 'Promote my profile'}
              </Text>
              <Text style={{ color: C.textMuted, fontSize: 12, marginTop: 2 }}>Gold ring on your avatar</Text>
            </View>
          </View>
          <Text style={{ color: C.textMuted, fontSize: 13, lineHeight: 19, marginBottom: 12 }}>
            {isCurrentlyPromoted(true, promotedUntil)
              ? `Boosted until ${new Date(promotedUntil!).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}.`
              : `Get a gold ring around your avatar in Discover for ${PROMOTION_DAYS} days — making you easier to spot.`}
          </Text>
          <Pressable
            onPress={async () => {
              if (!id) return;
              setPromoting(true);
              try {
                const r = await purchaseBoost('performer', id, { initPaymentSheet, presentPaymentSheet });
                if (r === 'cancelled') return;
                const base = Math.max(Date.now(), promotedUntil ? new Date(promotedUntil).getTime() : 0);
                setPromotedUntil(new Date(base + PROMOTION_DAYS * 24 * 60 * 60 * 1000).toISOString());
                Alert.alert('✦ Promoted!', `Your profile is now boosted for ${PROMOTION_DAYS} days.`);
              } catch (err) {
                Alert.alert('Error', err instanceof Error ? err.message : 'Could not start promotion.');
              } finally {
                setPromoting(false);
              }
            }}
            disabled={promoting}
            style={{
              backgroundColor: GOLD, borderRadius: 10, paddingVertical: 12, alignItems: 'center',
              opacity: promoting ? 0.7 : 1,
            }}
          >
            {promoting ? <ActivityIndicator color={C.navy} /> : (
              <Text style={{ color: '#1A1A2E', fontWeight: '800', fontSize: 14 }}>
                {isCurrentlyPromoted(true, promotedUntil) ? `Renew — ${boostPriceLabel()}` : `Promote — ${boostPriceLabel()}`}
              </Text>
            )}
          </Pressable>
        </View>

        {/* ── Save ─────────────────────────────────────────────────────── */}
        <View style={{ height: 28 }} />
        {saving ? (
          <ActivityIndicator color={C.teal} />
        ) : (
          <PrimaryButton title="Save Changes" onPress={handleSave} />
        )}
        <View style={{ height: 12 }} />
        <Pressable onPress={() => goBack('/(tabs)/profile')} hitSlop={12} accessibilityRole="button">
          <Text style={{ color: C.textSecondary, textAlign: 'center', textDecorationLine: 'underline' }}>
            Cancel
          </Text>
        </Pressable>

      </KeyboardAwareScrollView>
        </View>
    </SafeAreaView>
  );
}
