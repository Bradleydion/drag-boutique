// lib/settlementStore.ts
// Settle Show (Dec 2026). Ticket money for held sales stays with Sequins until
// the show ends; then the host settles (or Sequins auto-settles 48h after the
// show): booked talent get their agreed pay, the host gets the rest.
// All money moves in the settle-show Edge Function.

import { supabase } from './supabase';

export type SettleLineupRow = {
  inviteId: string;
  name: string;
  role: string;
  agreed: number;
  amount: number;
  alreadyPaid: boolean;
  noShow: boolean;
  payoutsReady: boolean;
};

export type SettlementRecord = {
  id: string;
  status: 'processing' | 'settled' | 'needs_host' | 'failed';
  settled_by: 'host' | 'auto' | null;
  gross_cents: number;
  talent_cents: number;
  owed_cents: number;
  host_cents: number;
  topup_cents: number;
  settled_at: string | null;
  error: string | null;
};

export type SettleQuote = {
  showOver: boolean;
  showEnd: string;
  autoSettleAt: string;
  settlement: SettlementRecord | null;
  ticketCount: number;
  gross: number;
  talentTotal: number;
  owedKept: number;
  shortfall: number;
  hostPayout: number;
  lineup: SettleLineupRow[];
};

export type SettleItemInput = { inviteId: string; amount?: number; noShow?: boolean };

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('settle-show', { body });
  if (error) {
    // Supabase wraps non-2xx; dig out our { error } message.
    let msg = error.message ?? 'Something went wrong.';
    try {
      const ctx = (error as unknown as { context?: Response }).context;
      if (ctx && typeof ctx.json === 'function') msg = (await ctx.json())?.error ?? msg;
    } catch { /* keep msg */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export function getSettleQuote(eventId: string, occurrenceStart?: string | null, items?: SettleItemInput[]) {
  return call<SettleQuote>({ action: 'quote', eventId, occurrenceStart: occurrenceStart ?? null, items });
}

export function createSettleTopUp(eventId: string, occurrenceStart: string | null, items: SettleItemInput[]) {
  return call<{ clientSecret: string; paymentIntentId: string; amount: number }>(
    { action: 'topup', eventId, occurrenceStart, items },
  );
}

export function settleShow(
  eventId: string,
  occurrenceStart: string | null,
  items: SettleItemInput[],
  topupPaymentIntentId?: string | null,
) {
  return call<{ settled?: boolean; needsTopUp?: boolean; shortfall?: number; alreadySettled?: boolean; busy?: boolean; settlement?: SettlementRecord }>(
    { action: 'settle', eventId, occurrenceStart, items, topupPaymentIntentId: topupPaymentIntentId ?? null },
  );
}

/** Dates of a recurring show that have held ticket sales (newest first). */
export async function loadHeldDates(eventId: string): Promise<string[]> {
  const { data } = await supabase
    .from('tickets')
    .select('occurrence_start')
    .eq('event_id', eventId)
    .eq('funds_held', true)
    .not('occurrence_start', 'is', null);
  const set = new Set<string>();
  for (const r of data ?? []) if (r.occurrence_start) set.add(new Date(r.occurrence_start).toISOString());
  return [...set].sort().reverse();
}
