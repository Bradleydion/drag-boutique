// components/ProgressMeter.tsx
// One progress bar used everywhere something can be "almost done":
// talent profiles, event creation, Shop listings.
//
// Built around the Zeigarnik effect — people remember (and come back to) tasks
// they've started but not finished. So the meter always:
//   1. shows how far along they already are (never starts at a cold 0%),
//   2. names the very next thing left to do, and
//   3. optionally lists the open items so the gap is concrete, not vague.
import { Ionicons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
import { colors as C } from '../src/theme/colors';

export type ProgressItem = {
  key: string;
  label: string;
  done: boolean;
  /** Short nudge shown when this is the next open item, e.g. "Profiles with a photo get 3× more taps". */
  hint?: string;
  onPress?: () => void;
};

type Props = {
  items: ProgressItem[];
  /** Heading above the bar. Defaults to "Profile strength". */
  title?: string;
  /** Show every item as a checklist under the bar. */
  showChecklist?: boolean;
  /** Smaller variant for headers of multi-step flows. */
  compact?: boolean;
  /** Message once everything is done. */
  doneMessage?: string;
  /** Replaces the "Next up: …" line. */
  footer?: string;
};

export function progressPercent(items: ProgressItem[]): number {
  if (items.length === 0) return 100;
  return Math.round((items.filter(i => i.done).length / items.length) * 100);
}

export function ProgressMeter({ items, title = 'Profile strength', showChecklist, compact, doneMessage, footer }: Props) {
  const done = items.filter(i => i.done).length;
  const total = items.length;
  const pct = progressPercent(items);
  const next = items.find(i => !i.done);
  const complete = !next;
  const barColor = complete ? C.success : pct >= 60 ? C.teal : C.peach;

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: pct }}
      accessibilityLabel={`${title}: ${done} of ${total} done`}
      style={{
        backgroundColor: C.surface,
        borderRadius: 14,
        padding: compact ? 12 : 16,
        borderWidth: 1,
        borderColor: complete ? C.success + '55' : C.border,
        marginBottom: compact ? 16 : 20,
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Text style={{ color: C.textPrimary, fontWeight: '800', fontSize: compact ? 13 : 15 }}>{title}</Text>
        <Text style={{ color: barColor, fontWeight: '900', fontSize: compact ? 13 : 15 }}>
          {compact ? `${done}/${total} done` : `${pct}%`}
        </Text>
      </View>

      <View style={{ height: compact ? 6 : 8, borderRadius: 4, backgroundColor: C.border, marginTop: 8, overflow: 'hidden' }}>
        <View style={{ width: `${Math.max(pct, 4)}%`, height: '100%', backgroundColor: barColor, borderRadius: 4 }} />
      </View>

      <Text style={{ color: C.textSecondary, fontSize: 12, marginTop: 8, lineHeight: 17 }}>
        {footer ? footer : complete
          ? (doneMessage ?? 'All done — looking sharp. ✨')
          : <>
              <Text style={{ color: C.textPrimary, fontWeight: '700' }}>
                {total - done === 1 ? 'One thing left: ' : 'Next up: '}
              </Text>
              {next!.label}{next!.hint ? ` — ${next!.hint}` : ''}
            </>}
      </Text>

      {showChecklist && !complete && (
        <View style={{ marginTop: 12, gap: 8 }}>
          {items.map(item => (
            <Pressable
              key={item.key}
              disabled={!item.onPress || item.done}
              onPress={item.onPress}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
              accessibilityRole={item.onPress && !item.done ? 'button' : undefined}
            >
              <Ionicons
                name={item.done ? 'checkmark-circle' : 'ellipse-outline'}
                size={18}
                color={item.done ? C.success : C.textMuted}
              />
              <Text style={{
                flex: 1,
                color: item.done ? C.textMuted : C.textPrimary,
                textDecorationLine: item.done ? 'line-through' : 'none',
                fontSize: 13,
              }}>
                {item.label}
              </Text>
              {item.onPress && !item.done && <Ionicons name="chevron-forward" size={14} color={C.teal} />}
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}
