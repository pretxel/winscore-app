-- ===========================================================================
-- Admin user-activity report
-- ---------------------------------------------------------------------------
-- One read-only snapshot behind Operations → Activity: when each player was
-- last seen and last took part, plus a six-month trend.
--
-- Presence lives in auth.users / auth.sessions, which PostgREST does not expose
-- and service_role cannot select from auth.sessions, so the function runs as its
-- owner. It never returns email, IP or user agent, and only service_role may
-- execute it: the admin check happens in the app before the call, because a
-- service-role call carries no auth.uid() for is_admin() to inspect.
--
-- Returns jsonb rather than a set so PostgREST's row cap cannot truncate it.
-- ===========================================================================

create function public.admin_user_activity_report(p_now timestamptz default now())
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with players as (
    select id, display_name, created_at
    from public.profiles
    where is_admin = false
  ),
  -- Each source is reduced to one row per user before joining, so the joins
  -- cannot multiply counts.
  picks as (
    select user_id, count(*) as total, max(submitted_at) as last_at
    from public.predictions
    group by user_id
  ),
  participation as (
    select user_id, max(at) as last_at
    from (
      select user_id, last_at as at from picks
      union all
      select user_id, answered_at from public.quiz_answers
      union all
      select user_id, joined_at from public.group_members
      union all
      select user_id, created_at from public.recap_reactions
    ) actions
    group by user_id
  ),
  sessions as (
    -- refreshed_at is a timestamp without time zone holding UTC.
    select user_id,
      max(greatest(created_at, updated_at, refreshed_at at time zone 'UTC')) as last_at
    from auth.sessions
    group by user_id
  ),
  months as (
    select
      m as month_start,
      m at time zone 'UTC' as from_at,
      (m + interval '1 month') at time zone 'UTC' as to_at
    from generate_series(
      date_trunc('month', p_now at time zone 'UTC') - interval '5 months',
      date_trunc('month', p_now at time zone 'UTC'),
      interval '1 month'
    ) m
  )
  select jsonb_build_object(
    'players', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id,
        'display_name', p.display_name,
        'signed_up_at', p.created_at,
        -- greatest() ignores nulls. Participation is included because signing
        -- out deletes the session row.
        'last_seen_at', greatest(u.last_sign_in_at, s.last_at, a.last_at),
        'last_participated_at', a.last_at,
        'prediction_count', coalesce(k.total, 0)
      )), '[]'::jsonb)
      from players p
      left join auth.users u on u.id = p.id
      left join sessions s on s.user_id = p.id
      left join participation a on a.user_id = p.id
      left join picks k on k.user_id = p.id
    ),
    'months', (
      select jsonb_agg(jsonb_build_object(
        'month', to_char(mo.month_start, 'YYYY-MM'),
        'signups', (
          select count(*) from players p
          where p.created_at >= mo.from_at and p.created_at < mo.to_at
        ),
        'predicting_players', t.predicting_players,
        'predictions', t.predictions
      ) order by mo.month_start)
      from months mo
      cross join lateral (
        select count(distinct pr.user_id) as predicting_players, count(*) as predictions
        from public.predictions pr
        join players p on p.id = pr.user_id
        where pr.submitted_at >= mo.from_at and pr.submitted_at < mo.to_at
      ) t
    )
  );
$$;

revoke all on function public.admin_user_activity_report(timestamptz)
  from public, anon, authenticated;
grant execute on function public.admin_user_activity_report(timestamptz) to service_role;
