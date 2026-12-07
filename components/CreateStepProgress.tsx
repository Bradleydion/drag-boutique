// components/CreateStepProgress.tsx
// "Step 2 of 5 · Venue" bar at the top of every event-creation step.
// Marks the step as reached so a saved draft knows where to resume.
import { useEffect } from 'react';
import { CREATE_STEPS, markStepReached, type CreateStepKey } from '../lib/createEventStore';
import { ProgressMeter } from './ProgressMeter';

export function CreateStepProgress({ step }: { step: CreateStepKey }) {
  useEffect(() => { markStepReached(step); }, [step]);
  const current = CREATE_STEPS.findIndex(s => s.key === step);
  const items = CREATE_STEPS.map((s, i) => ({
    key: s.key,
    label: s.key === 'review' ? 'Review & publish your show' : s.label,
    done: i < current,
  }));
  return (
    <ProgressMeter
      compact
      title={`Step ${current + 1} of ${CREATE_STEPS.length} · ${CREATE_STEPS[current].label}`}
      items={items}
      footer={current === CREATE_STEPS.length - 1
        ? 'Last step — publish and your show is live.'
        : `${CREATE_STEPS.length - current - 1} more after this. Your progress is saved, so you can finish later.`}
    />
  );
}
