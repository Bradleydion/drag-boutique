-- Settle Show + delayed host payouts — Dec 16, 2026
-- Plan: Sequins project doc claude/settle-show-and-delayed-payouts-plan.md
--
-- New ticket sales (when the HOLD_TICKET_FUNDS secret is "on") stay in the
-- Sequins platform balance instead of going to the host at purchase. After the
-- show, the money is split: booked talent get their agreed pay, the host gets
-- the rest. The host can tap Settle Show any time after the show ends;
-- otherwise the settle-show cron does it 48 hours after the show.

-- ── tickets: which sales are being held ──────────────────────────────────────
alter table public.tickets
  add column if not exists funds_held boolean not null default false;

-- ── One row per show date being settled ──────────────────────────────────────
create table if not exists public.show_settlements (
  id               uuid primary key default gen_random_uuid(),
  event_id         uuid not null references public.events(id) on delete cascade,
  occurrence_key   text not null,          -- ISO start of the date, or 'single'
  occurrence_start timestamptz,
  host_id          text not null,
  status           text not null default 'processing'
                     check (status in ('processing','settled','needs_host','failed')),
  settled_by       text check (settled_by in ('host','auto')),
  gross_cents      integer not null default 0,  -- ticket prices of held, unrefunded tickets
  topup_cents      integer not null default 0,  -- host card payment to cover a shortfall
  talent_cents     integer not null default 0,
  owed_cents       integer not null default 0,  -- balance from cancelled shows, kept by Sequins
  host_cents       integer not null default 0,
  host_transfer_ids text[] not null default '{}',
  refunded_after_cents integer not null default 0, -- refunds approved after settling
  error            text,
  settled_at       timestamptz,
  created_at       timestamptz not null default now(),
  unique (event_id, occurrence_key)
);

create table if not exists public.show_settlement_items (
  id              uuid primary key default gen_random_uuid(),
  settlement_id   uuid not null references public.show_settlements(id) on delete cascade,
  event_talent_id uuid references public.event_talent(id) on delete set null,
  talent_id       text,
  talent_user_id  uuid,
  role_label      text,
  agreed_cents    integer not null default 0,
  amount_cents    integer not null default 0,
  status          text not null default 'pending'
                    check (status in ('pending','paid','held','no_show')),
  transfer_ids    text[] not null default '{}',
  error           text,
  paid_at         timestamptz,
  created_at      timestamptz not null default now(),
  unique (settlement_id, event_talent_id)
);

alter table public.show_settlements enable row level security;
alter table public.show_settlement_items enable row level security;

-- Read-only from the app. All writes go through the settle-show function.
drop policy if exists "hosts read own settlements" on public.show_settlements;
create policy "hosts read own settlements" on public.show_settlements
  for select using (host_id = auth.uid()::text);

drop policy if exists "hosts and talent read settlement items" on public.show_settlement_items;
create policy "hosts and talent read settlement items" on public.show_settlement_items
  for select using (
    talent_user_id = auth.uid()
    or exists (select 1 from public.show_settlements s
               where s.id = settlement_id and s.host_id = auth.uid()::text)
  );

revoke insert, update, delete on public.show_settlements, public.show_settlement_items from anon, authenticated;

-- ── event_talent: pay can't be changed from the app ──────────────────────────
-- Before: talent could edit their own pay_agreed after accepting, and the app
-- marked staff "paid" itself. Now pay_agreed is always the role's posted pay
-- (set at acceptance), and payment fields are server-only. Changes from the
-- app to those columns are silently ignored, so old app builds that still call
-- markInvitePaid() don't show an error (the webhook records the payment now).
create or replace function public.event_talent_guard_client_write()
returns trigger language plpgsql set search_path = public as $$  -- not SECURITY DEFINER: current_user must be the caller
begin
  if current_user not in ('authenticated', 'anon') then
    return new;  -- service_role / SQL editor
  end if;

  if tg_op = 'INSERT' then
    new.pay_agreed := null;
    new.payment_status := 'unpaid';
    new.stripe_payment_intent_id := null;
    new.paid_at := null;
    return new;
  end if;

  new.payment_status := old.payment_status;
  new.stripe_payment_intent_id := old.stripe_payment_intent_id;
  new.paid_at := old.paid_at;

  if new.status = 'accepted' and old.status is distinct from 'accepted' then
    select r.pay_amount into new.pay_agreed from public.event_roles r where r.id = new.event_role_id;
  elsif new.status <> 'accepted' then
    new.pay_agreed := null;
  else
    new.pay_agreed := old.pay_agreed;
  end if;
  return new;
end $$;

drop trigger if exists event_talent_aa_guard_client_write on public.event_talent;
create trigger event_talent_aa_guard_client_write
  before insert or update on public.event_talent
  for each row execute function public.event_talent_guard_client_write();

alter table public.event_talent alter column payment_status set default 'unpaid';

-- ── Auto-settle every hour ───────────────────────────────────────────────────
-- Applied separately as migration settle_shows_cron (Dec 17): a random secret
-- in Vault (settle_cron_secret), public.settle_cron_secret_ok() for the
-- function to check it, and pg_cron job 'settle-shows' at :07 every hour.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'settle_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'settle_cron_secret', 'settle-show cron auth');
  end if;
end $$;

create or replace function public.settle_cron_secret_ok(p_secret text)
returns boolean language sql security definer set search_path = public, vault as $fn$
  select coalesce(length(p_secret) >= 32 and p_secret = (select decrypted_secret from vault.decrypted_secrets where name = 'settle_cron_secret'), false);
$fn$;
revoke all on function public.settle_cron_secret_ok(text) from public, anon, authenticated;
grant execute on function public.settle_cron_secret_ok(text) to service_role;

select cron.schedule('settle-shows', '7 * * * *', $cron$
  select net.http_post(
    url := 'https://vrlsphktnvxrbuwwuvpk.supabase.co/functions/v1/settle-show',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'settle_cron_secret')
    ),
    body := '{"action":"auto"}'::jsonb,
    timeout_milliseconds := 120000
  );
$cron$);
