import { UsersIcon } from "lucide-react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/admin/empty-state";
import { LocalTime } from "@/components/local-time";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { type Locale, localePath } from "@/lib/i18n";
import {
  type ActivityReport,
  activationRate,
  listPlayers,
  type Rate,
  returnRate,
  SEGMENTS,
  type Segment,
  segmentCounts,
  windowCounts,
} from "@/lib/operations/activity-audit";
import { cn } from "@/lib/utils";

const LABEL = "font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground";
const HEADING =
  "font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground";
const PLAYER_GRID = "md:grid md:grid-cols-[minmax(0,1fr)_7.5rem_7.5rem_7.5rem_5.5rem] md:gap-3";

const SEGMENT_VARIANT = {
  active: "default",
  not_activated: "outline",
  dormant: "secondary",
} as const satisfies Record<Segment, string>;

export async function ActivityAuditView({
  report,
  now,
  locale,
  segment,
  page,
}: {
  report: ActivityReport;
  now: Date;
  locale: Locale;
  segment?: Segment;
  page: number;
}) {
  const t = await getTranslations("admin.operations.activity.audit");
  const format = await getFormatter();
  const { players, months } = report;

  const windows = windowCounts(players, now);
  const counts = segmentCounts(players, now);
  const { rows, info } = listPlayers(players, { segment, page, now });
  const peak = Math.max(1, ...months.map((m) => m.predicting_players));
  const currentMonth = now.toISOString().slice(0, 7);

  const href = (next: { segment?: Segment; page?: number }) => {
    const params = new URLSearchParams({ view: "activity" });
    if (next.segment) params.set("segment", next.segment);
    if (next.page && next.page > 1) params.set("page", String(next.page));
    return localePath(locale, `/admin/operations?${params.toString()}`);
  };

  const rateTile = (key: "activation" | "return", rate: Rate) => (
    <Card className="gap-1 p-4">
      <h3 className={LABEL}>{t(`${key}.label`)}</h3>
      <div className="font-heading text-2xl font-semibold tabular-nums">
        {rate.ratio === null
          ? t("noData")
          : format.number(rate.ratio, { style: "percent", maximumFractionDigits: 0 })}
      </div>
      {rate.ratio === null ? null : (
        <div className="text-sm tabular-nums">
          {t("rateOf", { count: rate.count, total: rate.total })}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t(`${key}.hint`)}</p>
    </Card>
  );

  const filter = (label: string, count: number, value: Segment | undefined) => (
    <Link
      key={value ?? "all"}
      href={href({ segment: value })}
      aria-current={segment === value ? "true" : undefined}
      className={cn(
        "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
        segment === value
          ? "border-transparent bg-primary/10 text-foreground"
          : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {label} <span className="tabular-nums">{count}</span>
    </Link>
  );

  const pageLink = (label: string, target: number, enabled: boolean) =>
    enabled ? (
      <Link
        href={href({ segment, page: target })}
        className="rounded-md border border-border px-3 py-1.5 hover:bg-muted"
      >
        {label}
      </Link>
    ) : (
      <span className="rounded-md border border-border px-3 py-1.5 text-muted-foreground opacity-50">
        {label}
      </span>
    );

  // Label is visible on phones; the column header takes over from `md` up.
  const cell = (label: string, value: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-3 text-sm md:block">
      <span className="text-xs text-muted-foreground md:sr-only">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
  const date = (iso: string | null) =>
    iso ? <LocalTime iso={iso} format="date" /> : <span>{t("never")}</span>;

  return (
    <>
      <section className="space-y-3">
        <h2 className={HEADING}>{t("windowsTitle")}</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          {windows.map((w) => (
            <Card key={w.days} className="gap-2 p-4">
              <h3 className={LABEL}>{t("lastDays", { days: w.days })}</h3>
              <dl className="grid grid-cols-2 gap-3">
                <div className="flex flex-col-reverse justify-end">
                  <dt className="text-xs text-muted-foreground">{t("seen")}</dt>
                  <dd className="font-heading text-2xl font-semibold tabular-nums">{w.seen}</dd>
                </div>
                <div className="flex flex-col-reverse justify-end">
                  <dt className="text-xs text-muted-foreground">{t("participating")}</dt>
                  <dd className="font-heading text-2xl font-semibold tabular-nums">
                    {w.participating}
                  </dd>
                </div>
              </dl>
            </Card>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{t("presenceNote")}</p>
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        {rateTile("activation", activationRate(players, now))}
        {rateTile("return", returnRate(players, now))}
      </div>

      <section className="space-y-3">
        <h2 id="activity-trend" className={HEADING}>
          {t("trendTitle")}
        </h2>
        <div className="overflow-hidden rounded-xl border border-border">
          <table aria-labelledby="activity-trend" className="w-full text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {t("colMonth")}
                </th>
                <th scope="col" className="px-2 py-2 text-right font-medium">
                  {t("colSignups")}
                </th>
                <th scope="col" className="px-2 py-2 text-right font-medium sm:text-left">
                  {t("colPredicting")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("colPredictions")}
                </th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month} className="border-b border-border last:border-b-0">
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    {format.dateTime(new Date(`${m.month}-01T00:00:00Z`), {
                      month: "short",
                      year: "numeric",
                      timeZone: "UTC",
                    })}
                    {m.month === currentMonth ? (
                      <span className="block text-xs font-normal text-muted-foreground">
                        {t("partialMonth")}
                      </span>
                    ) : null}
                  </th>
                  <td className="px-2 py-2 text-right tabular-nums">{m.signups}</td>
                  <td className="px-2 py-2 text-right tabular-nums sm:w-2/5 sm:text-left">
                    <div className="flex items-center justify-end gap-2 sm:justify-start">
                      <span className="sm:w-8">{m.predicting_players}</span>
                      <span aria-hidden className="hidden h-2 flex-1 sm:block">
                        <span
                          className="block h-full rounded-full bg-primary"
                          style={{ width: `${(m.predicting_players / peak) * 100}%` }}
                        />
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{m.predictions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">{t("trendNote")}</p>
      </section>

      <section className="space-y-3">
        <h2 className={HEADING}>{t("playersTitle")}</h2>
        <nav aria-label={t("filterLabel")} className="flex flex-wrap gap-1.5">
          {filter(t("all"), players.length, undefined)}
          {SEGMENTS.map((s) => filter(t(`segment.${s}`), counts[s], s))}
        </nav>
        <p className="text-xs text-muted-foreground">{t("segmentNote")}</p>

        {rows.length === 0 ? (
          <EmptyState icon={<UsersIcon />} title={t("emptyTitle")} description={t("emptyBody")} />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border">
            <div
              aria-hidden
              className={cn(
                "hidden border-b border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground",
                PLAYER_GRID,
              )}
            >
              <span>{t("colPlayer")}</span>
              <span>{t("colSignedUp")}</span>
              <span>{t("colLastSeen")}</span>
              <span>{t("colLastParticipated")}</span>
              <span>{t("colPredictions")}</span>
            </div>
            <ul>
              {rows.map((p) => (
                <li
                  key={p.id}
                  className={cn(
                    "space-y-1 border-b border-border p-3 last:border-b-0 even:bg-muted/20 md:items-center md:space-y-0",
                    PLAYER_GRID,
                  )}
                >
                  <div className="flex min-w-0 items-center justify-between gap-2 md:justify-start">
                    <span className="truncate font-medium">
                      {p.display_name ?? t("unknownPlayer")}
                    </span>
                    <Badge variant={SEGMENT_VARIANT[p.segment]}>{t(`segment.${p.segment}`)}</Badge>
                  </div>
                  {cell(t("colSignedUp"), date(p.signed_up_at))}
                  {cell(t("colLastSeen"), date(p.last_seen_at))}
                  {cell(t("colLastParticipated"), date(p.last_participated_at))}
                  {cell(t("colPredictions"), p.prediction_count)}
                </li>
              ))}
            </ul>
          </div>
        )}

        {info.totalPages > 1 ? (
          <nav
            aria-label={t("paginationLabel")}
            className="flex items-center justify-between gap-3 text-sm"
          >
            {pageLink(t("prev"), info.page - 1, info.page > 1)}
            <span className="font-mono text-xs text-muted-foreground">
              {t("page", { page: info.page, total: info.totalPages })}
            </span>
            {pageLink(t("next"), info.page + 1, info.page < info.totalPages)}
          </nav>
        ) : null}
      </section>
    </>
  );
}
