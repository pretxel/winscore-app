import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { GroupStandingsTable } from "@/components/group-standings-table";
import { LeagueStandingsTable } from "@/components/league-standings-table";
import { getLeagueFromContext } from "@/lib/competition";
import { hasGroupStage, leagueStageKey } from "@/lib/competition-schema";
import { getGroupTables, getLeagueTable } from "@/lib/group-table";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/i18n";
import { getCachedGroupTables, getCachedLeague, getCachedLeagueTable } from "@/lib/public-data";
import { maybeScheduleOpportunisticSync } from "@/lib/result-sync/opportunistic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; league: string }>;
}): Promise<Metadata> {
  const { locale, league } = await params;
  const comp = await getLeagueFromContext({ slug: league });
  const tCommon = await getTranslations({ locale, namespace: "common" });
  const leagueName = comp?.name ?? tCommon("thisLeague");
  const namespace = comp && leagueStageKey(comp.format) ? "leagueStandings" : "groupStandings";
  const t = await getTranslations({ locale, namespace });
  return {
    title: comp ? `${t("title")} · ${comp.short_name}` : t("title"),
    description: t("description", { league: leagueName }),
    alternates: { canonical: `/${league}/standings` },
    openGraph: {
      title: t("ogTitle"),
      description: t("ogDescription", { league: leagueName }),
      url: `/${league}/standings`,
      type: "website",
    },
  };
}

export default async function StandingsPage({
  params,
}: {
  params: Promise<{ locale: string; league: string }>;
}) {
  const { locale: raw, league } = await params;
  const locale: Locale = isLocale(raw) ? raw : DEFAULT_LOCALE;
  setRequestLocale(locale);

  // Cached read: the table is the same for every visitor, so it comes from the
  // league's cache entry rather than a per-request query.
  const competition = await getCachedLeague(league);
  const hasGroups = competition ? hasGroupStage(competition.format) : false;
  const hasLeague = competition ? leagueStageKey(competition.format) !== null : false;

  // Group format: render group standings grid
  if (hasGroups) {
    const t = await getTranslations("groupStandings");
    const { groups, matches } = await getCachedGroupTables(
      league,
      competition?.id ?? "",
      competition?.format ?? null,
    );

    maybeScheduleOpportunisticSync(matches, {
      slug: league,
      competitionId: competition?.id ?? "",
    });

    return (
      <main className="mx-auto max-w-4xl px-4 py-10">
        <header className="mb-8 border-b border-border pb-6">
          <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
            {t("eyebrow")}
          </p>
          <h1
            className="mt-1 font-heading text-4xl font-semibold tracking-tight sm:text-5xl"
            style={{ fontStretch: "condensed" }}
          >
            {t("headline")}
          </h1>
          <p className="mt-2 max-w-md text-sm text-muted-foreground">{t("lede")}</p>
        </header>

        {groups.length > 0 ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {groups.map((group) => (
              <GroupStandingsTable
                key={group.groupCode}
                groupCode={group.groupCode}
                rows={group.rows}
                source="results"
              />
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border bg-muted/30 p-10 text-center">
            <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
              {t("noGroupStageTitle")}
            </p>
            <p className="mx-auto mt-2 max-w-sm text-sm">{t("noGroupStageBody")}</p>
          </div>
        )}
      </main>
    );
  }

  // League format: render single league table
  if (hasLeague) {
    const t = await getTranslations("leagueStandings");
    const result = competition ? await getCachedLeagueTable(league, competition) : null;
    const matches = result?.matches ?? [];

    maybeScheduleOpportunisticSync(matches, {
      slug: league,
      competitionId: competition?.id ?? "",
    });

    return (
      <main className="mx-auto max-w-4xl px-4 py-10">
        <header className="mb-8 border-b border-border pb-6">
          <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
            {t("eyebrow")}
          </p>
          <h1
            className="mt-1 font-heading text-4xl font-semibold tracking-tight sm:text-5xl"
            style={{ fontStretch: "condensed" }}
          >
            {t("headline")}
          </h1>
          <p className="mt-2 max-w-md text-sm text-muted-foreground">{t("lede")}</p>
        </header>

        {result?.group ? (
          <LeagueStandingsTable rows={result.group.rows} />
        ) : (
          <div className="rounded-xl border border-dashed border-border bg-muted/30 p-10 text-center">
            <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
              {t("noDataTitle")}
            </p>
            <p className="mx-auto mt-2 max-w-sm text-sm">{t("noDataBody")}</p>
          </div>
        )}
      </main>
    );
  }

  // No group or league stage — empty state
  const t = await getTranslations("groupStandings");
  return (
    <main className="mx-auto max-w-4xl px-4 py-10">
      <header className="mb-8 border-b border-border pb-6">
        <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
          {t("eyebrow")}
        </p>
        <h1
          className="mt-1 font-heading text-4xl font-semibold tracking-tight sm:text-5xl"
          style={{ fontStretch: "condensed" }}
        >
          {t("headline")}
        </h1>
        <p className="mt-2 max-w-md text-sm text-muted-foreground">{t("lede")}</p>
      </header>

      <div className="rounded-xl border border-dashed border-border bg-muted/30 p-10 text-center">
        <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
          {t("noGroupStageTitle")}
        </p>
        <p className="mx-auto mt-2 max-w-sm text-sm">{t("noGroupStageBody")}</p>
      </div>
    </main>
  );
}
