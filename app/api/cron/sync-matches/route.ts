import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { leagueTag } from "@/lib/cache-tags";
import { forEachLiveLeague } from "@/lib/cron/for-each-league";
import { env } from "@/lib/env";
import { generatePendingImagePrompts } from "@/lib/matches/match-image-prompt";
import { requestPendingRenders } from "@/lib/matches/match-image-render";
import { generatePendingSummaries } from "@/lib/matches/match-summary";
import { captureRankSnapshot } from "@/lib/notifications/rank-snapshot";
import {
  dispatchResultEmails,
  dispatchStandingChangedPush,
} from "@/lib/notifications/result-emails";
import { recordRun } from "@/lib/operations/record-run";
import { isOperationEnabled } from "@/lib/operations/settings";
import { availableProviders, runSync } from "@/lib/result-sync/core";
import { syncLiveEvents } from "@/lib/result-sync/events";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

function unauthorized() {
  return new NextResponse("unauthorized", { status: 401 });
}

function skipped(reason: string) {
  return new NextResponse(null, {
    status: 204,
    headers: { "x-skipped": reason },
  });
}

export async function GET(request: NextRequest) {
  // Auth: require Bearer ${CRON_SECRET}. In non-prod with no secret set, allow.
  const auth = request.headers.get("authorization");
  const isProd = process.env.NODE_ENV === "production";
  if (env.cronSecret) {
    if (auth !== `Bearer ${env.cronSecret}`) return unauthorized();
  } else if (isProd) {
    return skipped("missing-env");
  }

  // Admin kill switch (operation_settings): a paused job's cron invocation is
  // a cheap no-op. Manual "Run now" bypasses this by design.
  if (!(await isOperationEnabled("sync_matches"))) return skipped("disabled");

  // A missing FOOTBALL_DATA_TOKEN only skips the primary provider; the run
  // proceeds on whatever sources remain. Nothing available → degrade cleanly.
  if (availableProviders().length === 0) return skipped("missing-env");

  // Record one operation_runs row for this execution. A thrown runSync is
  // recorded (status='error') and RE-THROWN, so the route still 500s exactly as
  // before. The recorded summary is the same object returned to the caller.
  let leaguesProcessed = 0;
  const { summary: response } = await recordRun("sync_matches", "cron", async () => {
    // Run the full sync pipeline once per live league, each pass scoped to that
    // league via the x-league header + its competition id. Pre-cutover (no live
    // league) it runs once unscoped, reproducing the single-active behavior.
    const { results, leaguesProcessed: n } = await forEachLiveLeague(async (ctx) => {
      const scoped = () => createAdminSupabaseClient(ctx.slug);

      // Snapshot every ranked player's current overall rank BEFORE runSync()
      // recomputes scores — this MUST run first, since after the recompute
      // v_leaderboard_overall reflects the new standing and the previous-rank
      // baseline (used to render "you moved up N to #X") would be lost. Isolated:
      // a failure is logged and never aborts the sync.
      try {
        await captureRankSnapshot(scoped());
      } catch (err) {
        console.error("[cron:sync-matches] rank snapshot failed:", err);
      }

      const summary = await runSync({
        competitionId: ctx.competitionId,
        leagueSlug: ctx.slug,
      });

      // Ingest ESPN play-by-play for any match the sync left live. Isolated:
      // event ingestion is additive to the score/status writes, which have
      // already committed by here, and any failure is logged, never thrown.
      let events = 0;
      try {
        events = await syncLiveEvents(scoped(), ctx.competitionId);
      } catch (err) {
        console.error("[cron:sync-matches] event ingestion failed:", err);
      }

      // Email players whose standing changed on a match that just finalized.
      // Isolated: any failure is logged and never fails the sync — the sync's
      // score/match writes have already committed by here.
      let emailed = 0;
      try {
        const dispatch = await dispatchResultEmails(ctx.branding.emailFromName, ctx.slug);
        emailed = dispatch.emailed;
      } catch (err) {
        console.error("[cron:sync-matches] result-email dispatch failed:", err);
      }

      // Standing-changed Web Push rides the SAME finalize moment, reusing the
      // already-snapshotted rank delta. Isolated: any failure is logged and never
      // aborts the sync or the result-email send. No-ops when VAPID is unset.
      let pushed = 0;
      try {
        const push = await dispatchStandingChangedPush(ctx.slug);
        pushed = push.pushed;
      } catch (err) {
        console.error("[cron:sync-matches] standing-changed push failed:", err);
      }

      // Generate AI recaps for matches that just went final. Isolated like the
      // steps above: score/match writes have already committed, and any failure
      // is logged, never thrown. No-ops when OPENROUTER_API_KEY is unset.
      let summaries = 0;
      let summaryErrors = 0;
      try {
        const pass = await generatePendingSummaries(scoped(), {
          competitionId: ctx.competitionId,
        });
        summaries = pass.generated;
        // Surfaced so a pass that generates nothing is distinguishable from one
        // with nothing to generate: a dead OpenRouter key errors on every
        // candidate, which used to be invisible here.
        summaryErrors = pass.errors;
      } catch (err) {
        summaryErrors++;
        console.error("[cron:sync-matches] summary generation failed:", err);
      }

      // Derive the comic image PROMPT for any active summary that has content but
      // no image_prompt yet. Runs AFTER the summary pass so it picks up summaries
      // created earlier in this same run. Isolated + no-ops without OpenRouter.
      let imagePrompts = 0;
      try {
        const pass = await generatePendingImagePrompts(scoped());
        imagePrompts = pass.generated;
      } catch (err) {
        console.error("[cron:sync-matches] image prompt generation failed:", err);
      }

      // Request the Leonardo RENDER for any active summary that now has a prompt
      // but no render row. Runs AFTER the prompt pass so it picks up prompts just
      // written. The render finalizes async via /api/callback-image. Isolated +
      // no-ops without LEONARDO_API_KEY.
      let renders = 0;
      try {
        const pass = await requestPendingRenders(scoped());
        renders = pass.requested;
      } catch (err) {
        console.error("[cron:sync-matches] image render request failed:", err);
      }

      // Drop the league's cached reads (leaderboard, fixtures, tables, match
      // pages) now that every write of this pass has landed; nothing else
      // tells the cache that results or scores moved. Stale-while-revalidate:
      // the next visitor triggers the refresh. Isolated like the steps above.
      if (ctx.slug) {
        try {
          revalidateTag(leagueTag(ctx.slug), "max");
        } catch (err) {
          console.error("[cron:sync-matches] cache invalidation failed:", err);
        }
      }

      return {
        ...summary,
        events,
        emailed,
        pushed,
        summaries,
        summaryErrors,
        imagePrompts,
        renders,
      };
    });
    leaguesProcessed = n;

    // Aggregate every league's pass into one summary: numeric fields sum; the
    // provider source is the first non-"none" source seen across the leagues.
    const source = results.find((r) => r.source !== "none")?.source ?? "none";
    const sums = results.reduce(
      (a, r) => ({
        fetched: a.fetched + r.fetched,
        matched: a.matched + r.matched,
        live: a.live + r.live,
        final: a.final + r.final,
        recomputed: a.recomputed + r.recomputed,
        unmatched: a.unmatched + r.unmatched,
        errors: a.errors + r.errors,
        stale: a.stale + r.stale,
        staleResolved: a.staleResolved + r.staleResolved,
        rescheduled: a.rescheduled + r.rescheduled,
        cancelled: a.cancelled + r.cancelled,
        postponed: a.postponed + r.postponed,
        events: a.events + r.events,
        emailed: a.emailed + r.emailed,
        pushed: a.pushed + r.pushed,
        summaries: a.summaries + r.summaries,
        summaryErrors: a.summaryErrors + r.summaryErrors,
        imagePrompts: a.imagePrompts + r.imagePrompts,
        renders: a.renders + r.renders,
      }),
      {
        fetched: 0,
        matched: 0,
        live: 0,
        final: 0,
        recomputed: 0,
        unmatched: 0,
        errors: 0,
        stale: 0,
        staleResolved: 0,
        rescheduled: 0,
        cancelled: 0,
        postponed: 0,
        events: 0,
        emailed: 0,
        pushed: 0,
        summaries: 0,
        summaryErrors: 0,
        imagePrompts: 0,
        renders: 0,
      },
    );
    return { ...sums, source };
  });

  const logged = { ...response, leaguesProcessed };
  console.log(`[cron:sync-matches] summary:`, JSON.stringify(logged));
  return NextResponse.json(logged);
}
