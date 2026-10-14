-- The weekly and per-stage leaderboards return nothing to the anon role.
--
-- Both functions ran as the caller (security invoker). Since the leaderboard
-- page started reading them through the cookie-free public client — so the
-- result can be cached and shared — the caller is always `anon`, and RLS on
-- scores and profiles (`scores_select_authenticated`,
-- `profiles_select_authenticated`) hid every row: the "this week" and "by
-- stage" boards rendered empty for everyone, signed in or not.
--
-- They now run as their owner, exactly like leaderboard_for_phase and the
-- v_leaderboard_overall view, which anon already reads. What they expose is
-- the same aggregate those do: display name, points and hit counts per
-- non-admin player, scoped to active_competition_id(). A pinned search_path
-- keeps the definer context from resolving objects through the caller's.

alter function public.leaderboard_for_window(timestamptz, timestamptz) security definer;
alter function public.leaderboard_for_window(timestamptz, timestamptz) set search_path = public;

alter function public.leaderboard_for_stage(text) security definer;
alter function public.leaderboard_for_stage(text) set search_path = public;
