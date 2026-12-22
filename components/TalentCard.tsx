// components/TalentCard.tsx
// Small photo card for the talent grid on Discover: photo, name, home base.
// Talent who haven't added a home base show their main role there instead.
import { Image, Text, View } from 'react-native';
import { formatHomeBase, talentRoleSummary, type PerformerRecord } from '@/lib/performerStore';
import { isCurrentlyPromoted } from '@/lib/promotionStore';
import { colors } from '../src/theme/colors';

const GOLD = '#F59E0B';

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map(w => Array.from(w)[0] ?? '').join('').toUpperCase();
}

export function TalentCard({ performer }: { performer: PerformerRecord }) {
  const promoted = isCurrentlyPromoted(performer.isPromoted, performer.promotedUntil);
  const detail = formatHomeBase(performer) || talentRoleSummary(performer);

  return (
    <View style={{
      flex: 1,
      backgroundColor: colors.surface,
      borderRadius: 12,
      overflow: 'hidden',
      borderWidth: promoted ? 2 : 1,
      borderColor: promoted ? GOLD : colors.border,
    }}>
      {performer.photoUrl ? (
        <Image source={{ uri: performer.photoUrl }} style={{ width: '100%', aspectRatio: 1 }} resizeMode="cover" />
      ) : (
        <View style={{ width: '100%', aspectRatio: 1, backgroundColor: colors.teal + '33', alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: colors.accent, fontSize: 30, fontWeight: '800' }} maxFontSizeMultiplier={1.2}>
            {initials(performer.stageName)}
          </Text>
        </View>
      )}
      <View style={{ paddingHorizontal: 7, paddingVertical: 8 }}>
        <Text
          style={{ color: promoted ? GOLD : colors.textPrimary, fontWeight: '800', fontSize: 13, lineHeight: 17 }}
          numberOfLines={2}
          maxFontSizeMultiplier={1.3}
        >
          {performer.stageName}
        </Text>
        {!!detail && (
          <Text
            style={{ color: colors.textSecondary, fontSize: 11, lineHeight: 15, marginTop: 2 }}
            numberOfLines={2}
            maxFontSizeMultiplier={1.3}
          >
            {detail}
          </Text>
        )}
      </View>
    </View>
  );
}
