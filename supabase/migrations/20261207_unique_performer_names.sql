-- No two performer profiles may share a stage name, and one account gets one profile.
--
-- Names are compared loosely so look-alikes are caught too:
--   "Baby Carrot", "baby  carrot", "Baby-Carrot" and "Bäby Carrot" all count as the same name.
--
-- Enforced by a trigger (not a unique index) so it works today even though one
-- legacy duplicate ("baby carrot", same account, Oct 20 + Dec 6) still exists.
-- Once that duplicate is resolved, the unique indexes at the bottom can be added
-- as a belt-and-braces guarantee.

create or replace function public.normalize_stage_name(p text)
returns text
language sql
immutable
set search_path to 'public'
as $$
  select regexp_replace(
    lower(translate(coalesce(p, ''),
      'ÀÁÂÃÄÅàáâãäåÈÉÊËèéêëÌÍÎÏìíîïÒÓÔÕÖØòóôõöøÙÚÛÜùúûüÝýÿÑñÇç',
      'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOOooooooUUUUuuuuYyyNnCc')),
    '[^a-z0-9]', '', 'g');
$$;

create or replace function public.enforce_unique_performer()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_clash record;
begin
  if public.normalize_stage_name(new.stage_name) = '' then
    raise exception 'STAGE_NAME_REQUIRED: Please enter a stage name.' using errcode = 'P0001';
  end if;

  -- One profile per account.
  if new.user_id is not null
     and (TG_OP = 'INSERT' or new.user_id is distinct from old.user_id) then
    if exists (select 1 from performers p where p.user_id = new.user_id and p.id <> new.id) then
      raise exception 'ONE_PROFILE_PER_ACCOUNT: You already have a talent profile. Edit that one instead of making a new one.'
        using errcode = 'P0001';
    end if;
  end if;

  -- No duplicate stage names.
  if TG_OP = 'INSERT'
     or public.normalize_stage_name(new.stage_name) is distinct from public.normalize_stage_name(old.stage_name) then
    select p.id, p.user_id into v_clash
    from performers p
    where public.normalize_stage_name(p.stage_name) = public.normalize_stage_name(new.stage_name)
      and p.id <> new.id
    limit 1;

    if found then
      if v_clash.user_id is null then
        raise exception 'STAGE_NAME_UNCLAIMED: There is already an unclaimed profile for "%". If it''s you, claim it instead of making a new one.', new.stage_name
          using errcode = 'P0001';
      else
        raise exception 'STAGE_NAME_TAKEN: "%" is already on Sequins. If that''s you, sign in with the account you used before, or email bradleydion@thebradleyproject.com.', new.stage_name
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists performers_unique_guard on public.performers;
create trigger performers_unique_guard
  before insert or update of stage_name, user_id on public.performers
  for each row execute function public.enforce_unique_performer();

-- Live check for the create/edit screens while the performer types.
-- Returns 'available' | 'taken' | 'unclaimed'.
create or replace function public.stage_name_status(p_name text, p_exclude_id text default null)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    (select case when p.user_id is null then 'unclaimed' else 'taken' end
       from performers p
      where public.normalize_stage_name(p.stage_name) = public.normalize_stage_name(p_name)
        and (p_exclude_id is null or p.id <> p_exclude_id)
      limit 1),
    'available');
$$;

grant execute on function public.stage_name_status(text, text) to anon, authenticated;

create index if not exists performers_norm_stage_name_idx
  on public.performers (public.normalize_stage_name(stage_name));

-- AFTER the baby carrot duplicate is resolved, run these for a hard guarantee:
--   create unique index performers_one_per_user on public.performers (user_id) where user_id is not null;
--   create unique index performers_unique_stage_name on public.performers (public.normalize_stage_name(stage_name));
