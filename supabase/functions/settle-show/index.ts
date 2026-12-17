import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import Stripe from 'npm:stripe@16';
import { createClient } from 'jsr:@supabase/supabase-js@2';

// ── Settle Show (Dec 2026) ───────────────────────────────────────────────────
// Ticket sales made with HOLD_TICKET_FUNDS on stay in the Sequins balance until
// the show is over. This function splits one show date's money:
//   booked talent get their agreed pay (no Sequins cut),
//   Sequins keeps any balance the host owes from cancelled shows,
//   the host gets the rest.
//
// Actions
//   quote   (host)  → what settling would pay right now, with the lineup
//   topup   (host)  → PaymentIntent for the shortfall when sales don't cover talent pay
//   settle  (host)  → pay everyone. Body: eventId, occurrenceStart?, items?, topupPaymentIntentId?
//                      items: [{ inviteId, amount (dollars), noShow }]
//   auto    (cron)  → settle every show date that ended 48h+ ago, retry held talent pay.
//                      Needs header x-cron-secret = Vault secret settle_cron_secret.
//
// Settling is once per show date (unique event_id + occurrence_key).

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', { apiVersion: '2024-06-20' });
const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');

const AUTO_SETTLE_HOURS = 48;
const DEFAULT_SHOW_HOURS = 4;   // when a show has no end time

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

type EventRow = {
  id: string; host_id: string; title: string | null; datetime_start: string | null; datetime_end: string | null;
  is_recurring: boolean | null; cancelled_at: string | null; cancelled_occurrences: string[] | null;
};

// ── helpers ──────────────────────────────────────────────────────────────────
function occurrenceKey(occurrenceStart: string | null | undefined): string {
  return occurrenceStart ? new Date(occurrenceStart).toISOString() : 'single';
}

function showEnd(ev: EventRow, occurrenceStart: string | null): Date {
  const start = new Date(occurrenceStart ?? ev.datetime_start ?? 0);
  const origStart = ev.datetime_start ? new Date(ev.datetime_start).getTime() : NaN;
  const origEnd = ev.datetime_end ? new Date(ev.datetime_end).getTime() : NaN;
  const duration = origEnd > origStart ? origEnd - origStart : DEFAULT_SHOW_HOURS * 3600_000;
  return new Date(start.getTime() + duration);
}

async function notify(userId: string | null | undefined, title: string, body: string, link: string) {
  if (!userId) return;
  const { error } = await admin.from('notifications').insert({ user_id: userId, type: 'payout', title, body, link });
  if (error) { console.warn('notify failed', error.message); return; }
  try {
    const { data: tokens } = await admin.from('user_push_tokens').select('token').eq('user_id', userId);
    if (!tokens?.length) return;
    await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tokens.map(({ token }: { token: string }) => ({ to: token, title, body, data: { link }, sound: 'default' }))),
    });
  } catch (e) { console.warn('push failed', e); }
}

async function payoutAccountFor(userId: string | null | undefined) {
  if (!userId) return null;
  const { data } = await admin.from('payout_accounts')
    .select('stripe_account_id, payouts_enabled').eq('user_id', userId).maybeSingle();
  return data?.stripe_account_id && data.payouts_enabled ? data.stripe_account_id as string : null;
}

/** What the host still owes Sequins from cancelled shows (cents). Mirrors create-payment-intent. */
async function hostOutstandingCents(hostId: string): Promise<number> {
  const [{ data: charges }, { data: collections }] = await Promise.all([
    admin.from('host_charges').select('amount').eq('host_id', hostId).eq('status', 'owed'),
    admin.from('host_charge_collections').select('amount, status').eq('host_id', hostId).in('status', ['pending', 'collected']),
  ]);
  const cents = (n: unknown) => Math.round(Number(n) * 100);
  const owed = (charges ?? []).reduce((s: number, c: { amount: number }) => s + cents(c.amount), 0);
  const done = (collections ?? []).reduce((s: number, c: { amount: number }) => s + cents(c.amount), 0);
  return Math.max(0, owed - done);
}

type HeldTicket = { id: string; price: number; stripe_payment_intent_id: string };

async function heldTickets(ev: EventRow, occurrenceStart: string | null): Promise<HeldTicket[]> {
  let q = admin.from('tickets')
    .select('id, price, stripe_payment_intent_id, occurrence_start')
    .eq('event_id', ev.id)
    .eq('funds_held', true)
    .in('payment_status', ['paid', 'refund_requested']);
  q = occurrenceStart ? q.eq('occurrence_start', new Date(occurrenceStart).toISOString()) : q;
  const { data } = await q;
  return (data ?? []).filter((t: HeldTicket) => !!t.stripe_payment_intent_id);
}

type LineupRow = {
  inviteId: string; talentId: string | null; talentUserId: string | null; name: string;
  role: string; agreedCents: number; alreadyPaid: boolean; payoutsReady: boolean;
};

async function lineup(ev: EventRow, settlementId: string | null): Promise<LineupRow[]> {
  const { data: rows } = await admin.from('event_talent')
    .select('id, talent_id, pay_agreed, payment_status, status, event_roles!event_talent_event_role_id_fkey (role_name, custom_name)')
    .eq('event_id', ev.id).eq('status', 'accepted');
  const out: LineupRow[] = [];
  for (const r of rows ?? []) {
    const agreed = Number(r.pay_agreed ?? 0);
    if (agreed <= 0) continue;
    const { data: perf } = await admin.from('performers').select('user_id, stage_name').eq('id', r.talent_id).maybeSingle();
    // One-off shows: paid by card already counts. Recurring shows pay per date.
    let alreadyPaid = !ev.is_recurring && r.payment_status === 'paid';
    if (settlementId) {
      const { data: item } = await admin.from('show_settlement_items').select('status')
        .eq('settlement_id', settlementId).eq('event_talent_id', r.id).maybeSingle();
      if (item?.status === 'paid') alreadyPaid = true;
    }
    const er = (Array.isArray(r.event_roles) ? r.event_roles[0] : r.event_roles) as { role_name?: string; custom_name?: string } | null;
    const role = er?.custom_name || er?.role_name || 'Talent';
    out.push({
      inviteId: r.id, talentId: r.talent_id, talentUserId: perf?.user_id ?? null,
      name: perf?.stage_name ?? 'Talent', role, agreedCents: agreed, alreadyPaid,
      payoutsReady: !!(await payoutAccountFor(perf?.user_id)),
    });
  }
  return out;
}

// Pay `amount` to `destination`, drawing on the show's charges (source_transaction)
// so a transfer never waits on the rest of the Sequins balance. `pool` tracks how
// much of each charge is still unspent and is updated in place.
type Pool = { chargeId: string; left: number }[];
async function payOut(amount: number, destination: string, group: string, pool: Pool, keyBase: string, meta: Record<string, string>) {
  const ids: string[] = [];
  let remaining = amount;
  let n = 0;
  for (const slot of pool) {
    if (remaining <= 0) break;
    if (slot.left <= 0) continue;
    const take = Math.min(slot.left, remaining);
    const t = await stripe.transfers.create({
      amount: take, currency: 'usd', destination, transfer_group: group,
      source_transaction: slot.chargeId, metadata: meta,
    }, { idempotencyKey: `${keyBase}-${n++}` });
    ids.push(t.id);
    slot.left -= take;
    remaining -= take;
  }
  if (remaining > 0) {
    // Pool used up (shouldn't happen; amounts are capped). Pay from the balance.
    const t = await stripe.transfers.create({
      amount: remaining, currency: 'usd', destination, transfer_group: group, metadata: meta,
    }, { idempotencyKey: `${keyBase}-rest` });
    ids.push(t.id);
  }
  return ids;
}

async function buildPool(tickets: HeldTicket[], extraPi?: string | null): Promise<Pool> {
  const pool: Pool = [];
  const pis = tickets.map((t) => ({ pi: t.stripe_payment_intent_id, cap: Math.round(Number(t.price) * 100) }));
  if (extraPi) pis.push({ pi: extraPi, cap: Number.MAX_SAFE_INTEGER });
  for (const { pi: piId, cap } of pis) {
    const pi = await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] });
    const charge = pi.latest_charge as Stripe.Charge | null;
    if (!charge) continue;
    const left = Math.min(cap, charge.amount - charge.amount_refunded);
    if (left > 0) pool.push({ chargeId: charge.id, left });
  }
  return pool;
}

// ── core ─────────────────────────────────────────────────────────────────────
type ItemInput = { inviteId: string; amount?: number; noShow?: boolean };

async function computePlan(ev: EventRow, occurrenceStart: string | null, items: ItemInput[] | undefined, settlementId: string | null) {
  const tickets = await heldTickets(ev, occurrenceStart);
  const gross = tickets.reduce((s, t) => s + Math.round(Number(t.price) * 100), 0);
  const people = await lineup(ev, settlementId);
  const plan = people.map((p) => {
    const input = items?.find((i) => i.inviteId === p.inviteId);
    const noShow = !!input?.noShow;
    const amount = p.alreadyPaid || noShow ? 0
      : input?.amount != null ? Math.max(0, Math.round(Number(input.amount) * 100)) : p.agreedCents;
    return { ...p, noShow, amountCents: amount };
  });
  const talent = plan.reduce((s, p) => s + p.amountCents, 0);
  const owed = await hostOutstandingCents(ev.host_id);
  const afterTalent = gross - talent;
  const owedKept = Math.max(0, Math.min(owed, afterTalent));
  return {
    tickets, gross, plan, talent, owed, owedKept,
    shortfall: Math.max(0, -afterTalent),
    host: Math.max(0, afterTalent - owedKept),
    ticketCount: tickets.length,
  };
}

async function loadEvent(eventId: string): Promise<EventRow | null> {
  const { data } = await admin.from('events')
    .select('id, host_id, title, datetime_start, datetime_end, is_recurring, cancelled_at, cancelled_occurrences')
    .eq('id', eventId).maybeSingle();
  return data as EventRow | null;
}

async function settle(ev: EventRow, occurrenceStart: string | null, by: 'host' | 'auto', items?: ItemInput[], topupPi?: string | null) {
  const key = occurrenceKey(occurrenceStart);
  const group = `show_${ev.id}_${key === 'single' ? 'single' : new Date(key).getTime()}`;

  // Claim this show date. Unique (event_id, occurrence_key) stops double settling.
  const { data: existing } = await admin.from('show_settlements').select('*')
    .eq('event_id', ev.id).eq('occurrence_key', key).maybeSingle();
  if (existing && ['settled', 'processing'].includes(existing.status)) {
    const fresh = existing.status === 'processing' && Date.now() - new Date(existing.created_at).getTime() < 10 * 60_000;
    if (existing.status === 'settled' || fresh) return { alreadySettled: existing.status === 'settled', busy: fresh, settlement: existing };
  }
  let settlementId: string;
  if (existing) {
    settlementId = existing.id;
    await admin.from('show_settlements').update({ status: 'processing', error: null }).eq('id', settlementId);
  } else {
    const { data: row, error } = await admin.from('show_settlements').insert({
      event_id: ev.id, occurrence_key: key, occurrence_start: occurrenceStart, host_id: ev.host_id, status: 'processing',
    }).select('id').single();
    if (error) return { busy: true };
    settlementId = row.id;
  }

  try {
    const p = await computePlan(ev, occurrenceStart, items, settlementId);

    // Shortfall: sales don't cover talent pay.
    let topupCents = 0;
    if (topupPi) {
      const pi = await stripe.paymentIntents.retrieve(topupPi);
      if (pi.status !== 'succeeded' || pi.metadata?.settlement_key !== `${ev.id}:${key}`) throw new Error('The top-up payment didn’t go through.');
      topupCents = pi.amount;
    }
    if (p.shortfall > topupCents) {
      await admin.from('show_settlements').update({
        status: 'needs_host', gross_cents: p.gross, talent_cents: p.talent,
        error: `Ticket sales are ${money(p.shortfall - topupCents)} short of the agreed talent pay.`,
      }).eq('id', settlementId);
      if (by === 'auto') {
        await notify(ev.host_id, 'Settle your show',
          `${ev.title ?? 'Your show'}: ticket sales are ${money(p.shortfall)} short of your lineup’s agreed pay. Open Settle Show to cover it or adjust amounts.`,
          `/event/${ev.id}/settle`);
      }
      return { needsTopUp: true, shortfall: p.shortfall - topupCents };
    }
    const hostCents = p.host + topupCents - Math.min(topupCents, p.shortfall);

    const pool = await buildPool(p.tickets, topupPi);
    const showName = ev.title ?? 'your show';

    // 1. Talent
    let talentPaid = 0;
    for (const person of p.plan) {
      if (person.alreadyPaid) continue;
      const base = {
        settlement_id: settlementId, event_talent_id: person.inviteId, talent_id: person.talentId,
        talent_user_id: person.talentUserId, role_label: person.role, agreed_cents: person.agreedCents, amount_cents: person.amountCents,
      };
      if (person.noShow || person.amountCents <= 0) {
        await admin.from('show_settlement_items').upsert({ ...base, status: 'no_show' }, { onConflict: 'settlement_id,event_talent_id' });
        continue;
      }
      const dest = await payoutAccountFor(person.talentUserId);
      if (!dest) {
        // Money stays with Sequins until they finish Payout Setup; the cron retries.
        await admin.from('show_settlement_items').upsert({ ...base, status: 'held', error: 'Payout Setup not finished' }, { onConflict: 'settlement_id,event_talent_id' });
        await notify(person.talentUserId, 'You have pay waiting',
          `${money(person.amountCents)} for ${showName} is waiting for you. Finish Payout Setup in your Profile to get it.`, '/payouts/setup');
        continue;
      }
      const ids = await payOut(person.amountCents, dest, group, pool, `settle-${settlementId}-${person.inviteId}`,
        { type: 'talent_pay', event_id: ev.id, invite_id: person.inviteId, settlement_id: settlementId });
      await admin.from('show_settlement_items').upsert({ ...base, status: 'paid', transfer_ids: ids, paid_at: new Date().toISOString(), error: null }, { onConflict: 'settlement_id,event_talent_id' });
      if (!ev.is_recurring) {
        await admin.from('event_talent').update({ payment_status: 'paid', paid_at: new Date().toISOString() }).eq('id', person.inviteId);
      }
      talentPaid += person.amountCents;
      await notify(person.talentUserId, 'You got paid',
        `${money(person.amountCents)} for ${showName} is on its way to your bank.`, '/(tabs)/profile');
    }

    // 2. Host
    let hostIds: string[] = [];
    if (hostCents > 0) {
      const dest = await payoutAccountFor(ev.host_id);
      if (!dest) throw new Error('Host Payout Setup isn’t finished.');
      hostIds = await payOut(hostCents, dest, group, pool, `settle-${settlementId}-host`,
        { type: 'host_settlement', event_id: ev.id, settlement_id: settlementId });
    }

    // 3. Balance the host owes from cancelled shows: kept by Sequins (no transfer).
    //    Recorded after the host payout so a failed run can't record it twice.
    if (p.owedKept > 0) {
      await admin.from('host_charge_collections').insert({
        host_id: ev.host_id, payment_intent_id: `settlement:${settlementId}`, amount: p.owedKept / 100, status: 'collected',
      });
    }

    const { data: done } = await admin.from('show_settlements').update({
      status: 'settled', settled_by: by, gross_cents: p.gross, topup_cents: topupCents, talent_cents: talentPaid,
      owed_cents: p.owedKept, host_cents: hostCents, host_transfer_ids: hostIds, settled_at: new Date().toISOString(), error: null,
    }).eq('id', settlementId).select().single();

    await notify(ev.host_id, by === 'auto' ? 'Your show was settled' : 'Show settled',
      `${showName}: ${money(hostCents)} is on its way to your bank${talentPaid > 0 ? `, and your lineup got ${money(talentPaid)}` : ''}.`,
      `/event/${ev.id}/settle`);
    return { settled: true, settlement: done };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('settle failed', ev.id, key, msg);
    await admin.from('show_settlements').update({ status: 'failed', error: msg }).eq('id', settlementId);
    throw e;
  }
}

/** Pay talent whose share was held because Payout Setup wasn't done. */
async function retryHeld() {
  const { data: held } = await admin.from('show_settlement_items')
    .select('id, settlement_id, event_talent_id, talent_user_id, amount_cents, show_settlements!inner(event_id, occurrence_key)')
    .eq('status', 'held').limit(50);
  let paid = 0;
  for (const it of held ?? []) {
    const dest = await payoutAccountFor(it.talent_user_id);
    if (!dest) continue;
    try {
      const s = it.show_settlements as unknown as { event_id: string; occurrence_key: string };
      const t = await stripe.transfers.create({
        amount: it.amount_cents, currency: 'usd', destination: dest,
        transfer_group: `show_${s.event_id}_${s.occurrence_key === 'single' ? 'single' : new Date(s.occurrence_key).getTime()}`,
        metadata: { type: 'talent_pay', settlement_id: it.settlement_id, invite_id: it.event_talent_id ?? '' },
      }, { idempotencyKey: `held-${it.id}` });
      await admin.from('show_settlement_items').update({ status: 'paid', transfer_ids: [t.id], paid_at: new Date().toISOString(), error: null }).eq('id', it.id);
      const { data: st } = await admin.from('show_settlements').select('talent_cents').eq('id', it.settlement_id).maybeSingle();
      await admin.from('show_settlements').update({ talent_cents: Number(st?.talent_cents ?? 0) + it.amount_cents }).eq('id', it.settlement_id);
      await notify(it.talent_user_id, 'You got paid', `${money(it.amount_cents)} is on its way to your bank.`, '/(tabs)/profile');
      paid++;
    } catch (e) {
      await admin.from('show_settlement_items').update({ error: e instanceof Error ? e.message : String(e) }).eq('id', it.id);
    }
  }
  return paid;
}

async function autoSettle() {
  // Show dates with held, unrefunded tickets.
  const { data: rows } = await admin.from('tickets')
    .select('event_id, occurrence_start')
    .eq('funds_held', true).in('payment_status', ['paid', 'refund_requested']).limit(5000);
  const seen = new Set<string>();
  const results: Record<string, unknown>[] = [];
  for (const r of rows ?? []) {
    const k = `${r.event_id}|${occurrenceKey(r.occurrence_start)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const ev = await loadEvent(String(r.event_id));
    if (!ev) continue;
    const occ = r.occurrence_start ?? null;
    if (Date.now() < showEnd(ev, occ).getTime() + AUTO_SETTLE_HOURS * 3600_000) continue;
    const { data: s } = await admin.from('show_settlements').select('status, settled_at, created_at')
      .eq('event_id', ev.id).eq('occurrence_key', occurrenceKey(occ)).maybeSingle();
    if (s?.status === 'settled') continue;
    // needs_host: the host was notified; they settle it themselves.
    if (s?.status === 'needs_host') continue;
    try {
      const out = await settle(ev, occ, 'auto');
      results.push({ event: ev.id, occ, ...out });
    } catch (e) {
      results.push({ event: ev.id, occ, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const heldPaid = await retryHeld();
  return { checked: seen.size, results, heldPaid };
}

// ── HTTP ─────────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action ?? 'quote';

    if (action === 'auto') {
      // The cron job sends a secret kept in Supabase Vault (migration settle_shows_cron).
      const provided = req.headers.get('x-cron-secret') ?? '';
      const { data: ok } = await admin.rpc('settle_cron_secret_ok', { p_secret: provided });
      if (ok !== true) return json({ error: 'Forbidden' }, 403);
      return json(await autoSettle());
    }

    // Host actions: the signed-in user must be the host.
    const jwt = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: 'Please sign in again.' }, 401);

    const { eventId, occurrenceStart, items, topupPaymentIntentId } = body;
    if (!eventId) return json({ error: 'eventId is required' }, 400);
    const ev = await loadEvent(String(eventId));
    if (!ev) return json({ error: 'Event not found.' }, 404);
    if (ev.host_id !== user.id) return json({ error: 'Only the host can settle this show.' }, 403);
    if (ev.is_recurring && !occurrenceStart) return json({ error: 'Pick which date to settle.' }, 400);
    const occ = occurrenceStart ? new Date(occurrenceStart).toISOString() : null;
    const key = occurrenceKey(occ);

    const { data: existing } = await admin.from('show_settlements').select('*')
      .eq('event_id', ev.id).eq('occurrence_key', key).maybeSingle();
    const end = showEnd(ev, occ);
    const showOver = Date.now() >= end.getTime();

    if (action === 'quote') {
      const p = await computePlan(ev, occ, items, existing?.id ?? null);
      return json({
        showOver,
        showEnd: end.toISOString(),
        autoSettleAt: new Date(end.getTime() + AUTO_SETTLE_HOURS * 3600_000).toISOString(),
        settlement: existing ?? null,
        ticketCount: p.ticketCount,
        gross: p.gross / 100,
        talentTotal: p.talent / 100,
        owedKept: p.owedKept / 100,
        shortfall: p.shortfall / 100,
        hostPayout: p.host / 100,
        lineup: p.plan.map((x) => ({
          inviteId: x.inviteId, name: x.name, role: x.role, agreed: x.agreedCents / 100,
          amount: x.amountCents / 100, alreadyPaid: x.alreadyPaid, noShow: x.noShow, payoutsReady: x.payoutsReady,
        })),
      });
    }

    if (!showOver) return json({ error: 'You can settle once the show has ended.' }, 400);
    if (existing?.status === 'settled') return json({ error: 'This show has already been settled.', settlement: existing }, 400);

    if (action === 'topup') {
      const p = await computePlan(ev, occ, items, existing?.id ?? null);
      if (p.shortfall <= 0) return json({ error: 'Ticket sales already cover your lineup.' }, 400);
      const pi = await stripe.paymentIntents.create({
        amount: p.shortfall, currency: 'usd', automatic_payment_methods: { enabled: true },
        transfer_group: `show_${ev.id}_${key === 'single' ? 'single' : new Date(key).getTime()}`,
        description: `Talent pay top-up: ${ev.title ?? 'show'}`,
        metadata: { type: 'settlement_topup', event_id: ev.id, host_id: ev.host_id, settlement_key: `${ev.id}:${key}` },
      });
      return json({ clientSecret: pi.client_secret, paymentIntentId: pi.id, amount: p.shortfall / 100 });
    }

    if (action === 'settle') {
      const out = await settle(ev, occ, 'host', items, topupPaymentIntentId ?? null);
      return json(out);
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (err) {
    console.error('settle-show error:', err);
    return json({ error: err instanceof Error ? err.message : 'Internal server error' }, 500);
  }
});
