-- Full-access accounts (Dec 22, 2026)
--
-- subscriptions.free_boosts marks an account that can promote its own shows and
-- performer profile without paying. Used for the Sequins owner account. App
-- users can read their own row but have no write policy on subscriptions, so
-- nobody can turn this on for themselves.
--
-- To give an account full access (Pro with no practical end date + free boosts):
--   insert into public.subscriptions (user_id, tier, status, current_period_end, free_boosts)
--   select id, 'pro', 'active', '2100-01-01 07:59:00+00', true from auth.users where email = '...'
--   on conflict (user_id) do update set tier = 'pro', status = 'active',
--     current_period_end = excluded.current_period_end, free_boosts = true, updated_at = now();

alter table public.subscriptions
  add column if not exists free_boosts boolean not null default false;

-- Applies a 7-day boost with no payment. Security definer, so the
-- guard_promotion_columns trigger lets the change through; the checks below are
-- what keep it to full-access accounts and their own listings.
create or replace function public.apply_free_boost(p_target_type text, p_target_id text)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_until timestamptz;
begin
  if v_user is null or not exists (
    select 1 from subscriptions s where s.user_id = v_user and s.free_boosts
  ) then
    raise exception 'Free boosts are not available on this account.' using errcode = '42501';
  end if;

  -- Stack on top of time already left, same as a paid boost (confirm-promotion).
  if p_target_type = 'event' then
    update events
       set is_promoted = true,
           promoted_until = greatest(now(), coalesce(promoted_until, now())) + interval '7 days',
           promotion_payment_intent_id = 'free_boost'
     where id::text = p_target_id and host_id = v_user::text
     returning promoted_until into v_until;
  elsif p_target_type = 'performer' then
    update performers
       set is_promoted = true,
           promoted_until = greatest(now(), coalesce(promoted_until, now())) + interval '7 days',
           promotion_payment_intent_id = 'free_boost'
     where id = p_target_id and user_id = v_user
     returning promoted_until into v_until;
  else
    raise exception 'Unknown boost target.';
  end if;

  if v_until is null then
    raise exception 'You can only promote your own shows and profile.' using errcode = '42501';
  end if;
  return v_until;
end;
$$;

revoke execute on function public.apply_free_boost(text, text) from public, anon;
grant execute on function public.apply_free_boost(text, text) to authenticated;
