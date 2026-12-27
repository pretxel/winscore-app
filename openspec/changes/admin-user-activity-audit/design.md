# Design

## Context

See proposal.md for motivation. What shapes the approach:

- `/admin/operations?view=activity` already exists. `getUserActivity` in `lib/operations/queries.ts` feeds it with several PostgREST queries, ignores their errors (a failure renders as 0), and counts admins in "Active (7d)" while excluding them from the player total.
- Sign-in data lives in `auth.users.last_sign_in_at` and `auth.sessions`. The `auth` schema is not exposed through PostgREST, and in production `service_role` has no SELECT on `auth.sessions`; `postgres` does.
- `predictions.submitted_at` is overwritten on every edit (both submit actions upsert it). There is no first-saved timestamp.
- Production is small: 65 profiles (1 admin), 1,412 predictions, 126 sessions.
- `cacheComponents` is on; the operations page opts out with `instant = false`.
- Admin pages share one gate, `adminGate`, backed by the per-request `getAdminAccess` lookup in `lib/admin/access.ts`.

## Goals / Non-Goals

**Goals:**
- One read that yields a consistent snapshot for every figure.
- Classification and rate rules in pure, unit-tested TypeScript.

**Non-Goals:**
- Exact historical activity. Existing data cannot provide it.
- Snapshots, caching or materialized views at this scale.

## Decisions

### 1. One `security definer` function returning JSON

Add `public.admin_user_activity_report(p_now timestamptz)`, `stable`, `security definer`, `set search_path = ''` with fully qualified names. It returns one `jsonb` object:

- `players`: per non-admin profile, `id`, `display_name`, `signed_up_at`, `last_seen_at`, `last_participated_at`, `prediction_count`
- `months`: six zero-filled UTC months with `signups`, `predicting_players`, `predictions`

Each source table is aggregated by user before joining, so joins cannot multiply counts. `last_seen_at` is the greatest of the last sign-in, session `created_at` / `updated_at` / `refreshed_at`, and last participation. `refreshed_at` has no time zone and is read as UTC. Including participation guarantees that participating players are a subset of seen players even after sessions are deleted.

A JSON scalar avoids PostgREST's row cap, which would silently truncate a set-returning function.

*Alternatives:* `auth.admin.listUsers()` gives last sign-in but not session renewals, so a player with a long-lived session looks absent. Granting `service_role` access to `auth.sessions` exposes more than needed. A view in `public` risks exposure through the Data API.

### 2. Execution limited to the service role

The migration revokes EXECUTE from `public`, `anon` and `authenticated`, then grants it to `service_role`. The function has no `is_admin()` check because service-role calls carry no `auth.uid()`. Authorization therefore happens in the application: the activity view checks `getAdminAccess` before creating the admin client or reading anything, in addition to the shared page gate.

### 3. Rules live in `lib/operations/activity-audit.ts`

Pure functions take the report and `now`, and return window counts, rates, segments and the filtered page. A thin server-only reader calls the RPC and returns either the report or an error; it never substitutes an empty report. Windows are rolling and inclusive of their lower bound (`at >= now - N days`). `paginate` and `parsePageParam` from `lib/pagination.ts` are reused, with 20 players per page.

*Alternative:* filtering and pagination in SQL. It scales further but puts the rules where this repo has no executable tests. Revisit at about 5,000 players or if the read exceeds 500 ms.

### 4. Extend the Activity tab

Order, from overall answer to detail:

1. Seen and participating at 7 / 30 / 90 days
2. Activation and return rate, with counts
3. Six-month trend
4. Segment filters with counts, then the player list
5. Opt-out tiles and the existing feed

The URL uses `view=activity&segment=<active|not_activated|dormant>&page=<n>`, following `runs-view.tsx`. The trend is a semantic table with a decorative CSS bar for predicting players, so no chart library is needed. The list uses the stacked-on-mobile, grid-on-desktop row pattern from `runs-view.tsx`. Dates use the existing `LocalTime` component.

`getUserActivity` keeps the feed and opt-out counts and drops the replaced `activeLast7d`. The feed loads independently of the audit, so an audit failure cannot remove it.

## Risks / Trade-offs

- [Edits move predictions between months, undercounting the past] → Disclosed beside the trend. A `first_submitted_at` column would fix only future data and is left for a separate change.
- [Signing out deletes sessions, losing renewal times] → Last sign-in and participation remain as lower bounds.
- [The `auth` schema belongs to Supabase and may change] → Only the function depends on it, and a failure shows the error state.
- [A definer function is a privileged entry point] → Fixed search path, explicit revokes, no email/IP/user-agent output, and a test of the grants.
- [Small samples make percentages misleading] → Counts always accompany rates.

## Migration Plan

1. Create the migration with `supabase migration new admin_user_activity_report`.
2. The user dry-runs and pushes it to production. It only adds a function, so the current app is unaffected.
3. Deploy the UI. If it ships first, the audit shows its error state and the feed still works.

Rollback: revert the UI, then drop the function in a new migration.
