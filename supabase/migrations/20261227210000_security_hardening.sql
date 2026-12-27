-- Close direct-API access that bypassed the app's own checks. Every table and
-- function in `public` is reachable with the anon key that ships in the browser,
-- so these rules have to hold in the database, not only in the app.

-- 1. Views run with owner rights and skip RLS. v_quiz_questions_public is simple
--    enough for Postgres to make it writable, which let anyone edit or delete
--    quiz questions (and, by cascade, answers). All public views are read-only.
revoke insert, update, delete, truncate on
  public.v_quiz_questions_public,
  public.v_quiz_leaderboard,
  public.v_quiz_standing,
  public.v_leaderboard_overall,
  public.v_recap_reaction_counts
from public, anon, authenticated;

-- 2. unsubscribe_token is a credential, but every signed-in user could read
--    everyone's. Column grants replace the table grant, so a NEW profiles column
--    that the app reads through a user session needs its own grant select.
revoke select on public.profiles from anon, authenticated;
grant select (
  id, display_name, is_admin, created_at, updated_at, email_prefs, timezone,
  prediction_reminder_opt_out, quiz_reminder_opt_out,
  welcome_email_sent_at, welcome_seen_at
) on public.profiles to anon, authenticated;

-- 3. Pool members could read each other's wagered picks before the round closed.
--    The commitment on the intent is a hash of guessable picks, so it is hidden
--    until then too. Owners keep their own rows through the owner policy.
drop policy wager_intents_select_members on public.wager_intents;
create policy wager_intents_select_members on public.wager_intents
  for select to authenticated
  using (
    public.is_group_member(group_id)
    and exists (
      select 1 from public.wager_rounds wr
      where wr.id = wager_intents.wager_round_id and wr.closes_at <= now()
    )
  );

-- Visibility of a snapshot follows visibility of its intent.
drop policy wager_entry_predictions_select_via_intent on public.wager_entry_predictions;
create policy wager_entry_predictions_select_via_intent on public.wager_entry_predictions
  for select to authenticated
  using (
    exists (
      select 1 from public.wager_intents wi
      where wi.id = wager_entry_predictions.intent_id
    )
  );

-- 4. Same function as 20260722211921, plus the caller check at the top.
create or replace function public.create_wager_intent_and_snapshot(
  p_user_id uuid,
  p_group_id uuid,
  p_round_id uuid,
  p_wallet_link_id uuid,
  p_pick_commitment bytea default null,
  p_canonicalization_version smallint default 1,
  p_eligibility_check jsonb default '{}'::jsonb,
  p_consent_version text default null
)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  v_membership record;
  v_wager_round record;
  v_round record;
  v_close timestamptz;
  v_intent_id uuid;
  v_idempotency_key uuid;
  v_fixture_count int;
  v_prediction_count int;
  v_pred record;
begin
  -- This runs with owner rights, so the caller may only act for themselves.
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'Cannot create a wager intent for another user';
  end if;

  -- Validate membership
  select * into v_membership
  from public.group_members
  where group_id = p_group_id and user_id = p_user_id;

  if not found then
    raise exception 'User is not a member of this pool';
  end if;

  -- Validate wallet link is active and owned by this user
  if not exists (
    select 1 from public.wallet_links
    where id = p_wallet_link_id
      and user_id = p_user_id
      and is_active = true
  ) then
    raise exception 'Wallet is not linked or link is not active';
  end if;

  -- Validate wager round exists and is initialized
  select * into v_wager_round
  from public.wager_rounds
  where group_id = p_group_id and round_id = p_round_id
    and state = 'initialized'
  for update;

  if not found then
    raise exception 'Wager round is not initialized or not in initialized state';
  end if;

  -- Validate round is still open
  v_close := v_wager_round.closes_at;
  if v_close <= now() then
    raise exception 'Wager round has closed';
  end if;

  -- Count eligible, non-cancelled fixtures for this round
  select count(*) into v_fixture_count
  from public.matches
  where round_id = p_round_id and status <> 'cancelled';

  if v_fixture_count = 0 then
    raise exception 'Round has no eligible fixtures';
  end if;

  -- Count user predictions for those fixtures
  select count(*) into v_prediction_count
  from public.predictions p
  join public.matches m on m.id = p.match_id
  where p.user_id = p_user_id
    and m.round_id = p_round_id
    and m.status <> 'cancelled';

  if v_prediction_count < v_fixture_count then
    raise exception 'Not all fixtures have predictions (% of %)',
      v_prediction_count, v_fixture_count;
  end if;

  -- Lock predictions to prevent concurrent changes during snapshot
  perform 1 from public.predictions p
  join public.matches m on m.id = p.match_id
  where p.user_id = p_user_id
    and m.round_id = p_round_id
    and m.status <> 'cancelled'
  for update;

  -- Create the intent
  v_idempotency_key := gen_random_uuid();

  insert into public.wager_intents (
    user_id, group_id, round_id, wallet_link_id,
    wager_round_id, pick_commitment, canonicalization_version,
    idempotency_key, state, eligibility_check, consent_version,
    consent_accepted_at
  ) values (
    p_user_id, p_group_id, p_round_id, p_wallet_link_id,
    v_wager_round.id, p_pick_commitment, p_canonicalization_version,
    v_idempotency_key, 'preparing',
    p_eligibility_check, p_consent_version,
    case when p_consent_version is not null then now() else null end
  )
  returning id into v_intent_id;

  -- Snapshot predictions (linked to intent for now; entry_id filled after confirmation)
  insert into public.wager_entry_predictions (
    intent_id, entry_id, match_id, home_goals, away_goals, source_submitted_at
  )
  select
    v_intent_id,
    null,
    p.match_id,
    p.home_goals,
    p.away_goals,
    p.submitted_at
  from public.predictions p
  join public.matches m on m.id = p.match_id
  where p.user_id = p_user_id
    and m.round_id = p_round_id
    and m.status <> 'cancelled';

  return v_intent_id;
end;
$$;

-- 5. A wallet link is only valid after the server verifies a signature, but
--    players could insert one directly. The wallet routes now write with the
--    service role; players keep read access to their own rows.
drop policy wallet_links_insert_owner on public.wallet_links;
drop policy wallet_links_update_owner on public.wallet_links;
drop policy wallet_link_challenges_insert_owner on public.wallet_link_challenges;

-- 6. submitted_at breaks leaderboard ties, so players must not choose it.
--    current_user is the API role for player writes; service-role writes and
--    seeds keep the value they pass.
create or replace function public.stamp_prediction_submitted_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    new.submitted_at := now();
  end if;
  return new;
end;
$$;

create trigger trg_predictions_stamp_submitted_at
  before insert or update on public.predictions
  for each row execute function public.stamp_prediction_submitted_at();

-- 7. Players could grant themselves any number of streak freezes.
create or replace function public.grant_streak_freeze(p_kind text, p_amount smallint)
returns smallint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_week_start date;
  v_amount smallint;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if p_kind not in ('quiz', 'prediction') then
    raise exception 'invalid kind';
  end if;

  -- Monday 00:00:00 UTC of the current week (date_trunc('week') is Monday-based).
  v_week_start := (date_trunc('week', (now() at time zone 'utc')))::date;

  insert into public.streak_freezes (user_id, kind, row_kind, week_start, amount)
  -- The allowance is fixed here (WEEKLY_FREEZE_ALLOWANCE in lib/streak-freeze.ts);
  -- p_amount stays for signature compatibility and is ignored.
  values (v_uid, p_kind, 'grant', v_week_start, 1)
  on conflict (user_id, kind, week_start) where row_kind = 'grant'
  do nothing;

  select amount into v_amount
  from public.streak_freezes
  where user_id = v_uid and kind = p_kind and row_kind = 'grant'
    and week_start = v_week_start;

  return coalesce(v_amount, 1::smallint);
end;
$$;

-- 8. Maintenance functions are for the server only. The scoring trigger calls
--    compute_match_scores, so it runs with owner rights to keep working when an
--    admin edits a match through their own session.
alter function public.trg_recompute_scores() security definer set search_path = public;
revoke execute on function public.compute_match_scores(uuid) from public, anon, authenticated;
revoke execute on function public.check_round_close_shortening(uuid) from public, anon, authenticated;
revoke execute on function public.flag_rounds_for_shortening() from public, anon, authenticated;
grant execute on function public.compute_match_scores(uuid) to service_role;
grant execute on function public.check_round_close_shortening(uuid) to service_role;
grant execute on function public.flag_rounds_for_shortening() to service_role;
