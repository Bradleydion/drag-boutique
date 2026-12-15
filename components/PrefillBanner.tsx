// components/PrefillBanner.tsx
// Shown at the top of a setup screen when we've pre-filled fields from the
// user's other profile (performer → host or host → performer). Everything
// stays editable; "Clear all" empties the pre-filled fields in one tap.

import { Pressable, Text, View } from 'react-native';
import { colors } from '../src/theme/colors';

type Props = {
  from: string;          // e.g. "your performer profile"
  accent: string;
  onClear: () => void;
};

export function PrefillBanner({ from, accent, onClear }: Props) {
  return (
    <View style={{
      backgroundColor: accent + '18',
      borderRadius: 12,
      padding: 14,
      borderWidth: 1,
      borderColor: accent + '55',
      marginBottom: 20,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    }}>
      <Text style={{ fontSize: 22 }}>✨</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.textPrimary, fontWeight: '800', fontSize: 14 }}>
          We filled this in from {from}
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2, lineHeight: 17 }}>
          Change anything you like, or start fresh.
        </Text>
      </View>
      <Pressable onPress={onClear} hitSlop={10} accessibilityRole="button">
        <Text style={{ color: accent, fontWeight: '800', fontSize: 13, textDecorationLine: 'underline' }}>
          Clear all
        </Text>
      </Pressable>
    </View>
  );
}
