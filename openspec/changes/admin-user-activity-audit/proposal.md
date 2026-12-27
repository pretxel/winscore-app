# Proposal

## Why

The admin cannot answer "does anyone use the app?" without hand-written SQL. The current activity tab shows one 7-day count and the latest events, which hides what a manual check on 2026-12-27 found: 65 accounts, 7 seen in the last 30 days, 2 making a prediction, and 3 of the 5 newest sign-ups with no prediction at all. With La Liga resuming on 2027-01-02, the owner needs to see who is active, who never started and who left.

## What Changes

- Extend the existing **Operations → Activity** tab into a user-activity audit. No new admin section.
- Show players **seen** and players **participating** over 7, 30 and 90 days, as two separate measures. This replaces the single "Active (7d)" tile.
- Show **activation** (new players who have made a prediction) and **return rate** (older players seen recently), each with its underlying counts.
- Show a six-month trend of sign-ups, predicting players and predictions.
- Add a paginated player list with sign-up date, last seen, last participation and prediction count, filterable by segment: active, not activated, dormant.
- State what each measure can and cannot tell, and show an error rather than zeros when data cannot be read.
- Keep the opt-out tiles and the recent-activity feed.

Out of scope: a log of admin actions, contacting players from the list, CSV export, anonymous-visitor analytics, and any new activity tracking.

## Capabilities

### New Capabilities
- `admin-user-activity`: how the admin area measures and presents player presence, participation, activation, return rate, trend and individual activity status.

### Modified Capabilities
- `admin-operations-monitoring`: the "User activity signals are surfaced" requirement changes its recently-active aggregate to the measures defined by `admin-user-activity`, and widens the data it may read to include sign-in records.

## Impact

- **Database**: one migration adding a read-only function callable only by the service role. No table or data changes. The user must push it to production before the UI deploys.
- **Code**: `lib/operations/` (new report module, trimmed `getUserActivity`), the activity view and page under `app/[locale]/(admin)/admin/operations/`, and `lib/database.types.ts`.
- **Copy**: new `admin.operations.activity` keys in `messages/{en,es,fr,de}.json`.
- **Privacy**: sign-in timestamps become visible to admins. Email, IP address and user agent are not exposed.
- **Dependencies**: none added.
