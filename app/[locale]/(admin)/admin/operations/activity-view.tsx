import { ActivityIcon } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/admin/empty-state";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { isCurrentUserAdmin } from "@/lib/admin/current-user";
import type { Locale } from "@/lib/i18n";
import { parseSegment } from "@/lib/operations/activity-audit";
import { getActivityReport } from "@/lib/operations/activity-report";
import { getUserActivity } from "@/lib/operations/queries";
import { parsePageParam } from "@/lib/pagination";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { ActivityAuditView } from "./activity-audit-view";

export async function ActivityView({
  locale,
  searchParams: sp,
}: {
  locale: Locale;
  searchParams: { [key: string]: string | string[] | undefined };
}) {
  // The layout gate does not stop this component from running, and everything
  // below reads with the service role.
  if (!(await isCurrentUserAdmin(await createServerSupabaseClient()))) return null;

  const t = await getTranslations("admin.operations");
  const format = await getFormatter();
  const now = new Date();
  const [audit, { feed, stats }] = await Promise.all([getActivityReport(now), getUserActivity()]);

  const statTiles: { key: string; value: string; sub?: string }[] = [
    { key: "totalPlayers", value: String(stats.totalPlayers) },
    {
      key: "predictionOptOut",
      value: String(stats.predictionOptOut),
      sub: t("activity.ofPlayers", { total: stats.totalPlayers }),
    },
    {
      key: "quizOptOut",
      value: String(stats.quizOptOut),
      sub: t("activity.ofPlayers", { total: stats.totalPlayers }),
    },
  ];

  return (
    <div className="space-y-8">
      {audit.ok ? (
        <ActivityAuditView
          report={audit.report}
          now={now}
          locale={locale}
          segment={parseSegment(sp.segment)}
          page={parsePageParam(sp.page)}
        />
      ) : (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4">
          <p className="font-medium text-destructive">{t("activity.audit.errorTitle")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("activity.audit.errorBody")}</p>
        </div>
      )}

      {/* Engagement aggregates */}
      <div className="grid gap-4 sm:grid-cols-3">
        {statTiles.map((tile) => (
          <Card key={tile.key} className="gap-1 p-4">
            <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              {t(`activity.stat.${tile.key}`)}
            </div>
            <div className="font-heading text-2xl font-semibold tabular-nums">{tile.value}</div>
            {tile.sub ? <div className="text-xs text-muted-foreground">{tile.sub}</div> : null}
          </Card>
        ))}
      </div>

      {/* Activity feed */}
      <section className="space-y-3">
        <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          {t("activity.feedTitle")}
        </h2>
        {feed.length === 0 ? (
          <EmptyState
            icon={<ActivityIcon />}
            title={t("activity.emptyTitle")}
            description={t("activity.emptyBody")}
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border">
            <ul>
              {feed.map((event, i) => (
                <li
                  key={`${event.type}-${event.userId}-${event.at}-${i}`}
                  className="flex items-center justify-between gap-3 border-b border-border p-3 last:border-b-0 even:bg-muted/20"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Badge variant="outline">{t(`activity.type.${event.type}`)}</Badge>
                    <span className="truncate font-medium">
                      {event.displayName ?? t("activity.unknownUser")}
                    </span>
                  </div>
                  <span title={event.at} className="shrink-0 text-xs text-muted-foreground">
                    {format.relativeTime(new Date(event.at), now)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
