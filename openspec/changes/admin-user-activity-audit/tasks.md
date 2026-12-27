# Tasks

## 1. Database report

- [x] 1.1 Create the migration with `supabase migration new admin_user_activity_report` and implement the function from design decision 1; verify on a local database that it returns every non-admin profile once and six months, including zero months
- [x] 1.2 Add the EXECUTE revokes and the `service_role` grant from design decision 2; verify locally that `anon` and `authenticated` are denied and `service_role` succeeds
- [x] 1.3 Add `tests/admin-user-activity-sql.test.ts` covering the fixed search path, the grants, the admin exclusion and the absence of email, IP and user-agent output; verify it passes with `pnpm test`
- [x] 1.4 Add the function to `lib/database.types.ts`; verify with `pnpm typecheck`

## 2. Audit rules

- [x] 2.1 Implement window counts, activation and return rate in `lib/operations/activity-audit.ts`; verify unit tests cover exact window boundaries, a sign-in without participation, and empty denominators
- [x] 2.2 Implement segments, segment counts, last-seen ordering and pagination; verify unit tests cover segment precedence, counts summing to the total, null dates, unknown segments and out-of-range pages
- [x] 2.3 Implement the server-only report reader with an explicit error result; verify a mocked RPC error returns the error result and not an empty report

## 3. Activity view

- [x] 3.1 Read the relevant guides in `node_modules/next/dist/docs/`, then pass `locale` and `searchParams` to `ActivityView` and check `isCurrentUserAdmin` before any read; verify a test shows that a non-admin triggers no admin-client call
- [x] 3.2 Add the audit copy to `messages/en.json`, `es.json`, `fr.json` and `de.json`, including both measurement notes; verify `tests/i18n.test.ts` passes
- [x] 3.3 Build the presence, participation, activation and return-rate tiles, including the no-data state; verify a render test shows rates with their counts
- [x] 3.4 Build the six-month trend as a semantic table with decorative bars and a partial-month label; verify a render test finds every month and value as text
- [x] 3.5 Build the segment filters and paginated player list with an empty state; verify that changing filter resets the page and that generated URLs keep `view=activity`
- [x] 3.6 Add the audit error state and load the feed independently; verify a test with a failed audit shows the error, no audit counts, and the feed
- [x] 3.7 Remove `activeLast7d` from `getUserActivity` along with its unused copy; verify no references remain and the opt-out tiles still render

## 4. Integration checks

- [x] 4.1 Run `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`; verify all succeed
- [x] 4.2 Check the view in a browser at 375 px and desktop widths, in light and dark themes, in en/es/fr/de and by keyboard; verify no horizontal page scroll and visible focus
- [ ] 4.3 Ask the user to dry-run and push the migration, then compare the view's window counts with a read-only SQL query on production at the same moment; verify they match with admins excluded
