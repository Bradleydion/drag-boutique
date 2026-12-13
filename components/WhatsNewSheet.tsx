// components/WhatsNewSheet.tsx
// Shows the current version's "What's new" card once (see lib/whatsNew.ts).
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { getPendingWhatsNew, markWhatsNewSeen, type WhatsNewRelease } from '@/lib/whatsNew';
import { colors } from '../src/theme/colors';

export function WhatsNewSheet() {
  const [release, setRelease] = useState<WhatsNewRelease | null>(null);

  useEffect(() => {
    // Small delay so it appears after the tab screen has drawn, not over a blank screen.
    const t = setTimeout(() => { getPendingWhatsNew().then(setRelease).catch(() => {}); }, 800);
    return () => clearTimeout(t);
  }, []);

  if (!release) return null;

  function close() {
    markWhatsNewSeen();
    setRelease(null);
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 20 }}>
        <View style={{
          backgroundColor: colors.navy, borderRadius: 20, padding: 22, maxHeight: '85%',
          borderWidth: 1, borderColor: colors.teal + '66',
        }}>
          <Text style={{ color: colors.teal, fontSize: 12, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase' }}>
            What’s new in Sequins
          </Text>
          <Text style={{ color: colors.textPrimary, fontSize: 24, fontWeight: '900', marginTop: 6, marginBottom: 14 }}>
            {release.headline}
          </Text>
          <ScrollView style={{ flexGrow: 0 }}>
            {release.items.map(item => (
              <View key={item.title} style={{ flexDirection: 'row', gap: 12, marginBottom: 16 }}>
                <Text style={{ fontSize: 24, lineHeight: 30 }}>{item.emoji}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.textPrimary, fontSize: 15, fontWeight: '800' }}>{item.title}</Text>
                  <Text style={{ color: colors.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 2 }}>{item.body}</Text>
                </View>
              </View>
            ))}
          </ScrollView>
          <Pressable
            onPress={close}
            style={{ backgroundColor: colors.teal, borderRadius: 12, paddingVertical: 13, alignItems: 'center', marginTop: 6 }}
          >
            <Text style={{ color: colors.navy, fontWeight: '900', fontSize: 15 }}>Let’s go</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}
