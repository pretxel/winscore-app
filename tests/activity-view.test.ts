import { createFormatter, createTranslator } from "next-intl";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@/lib/i18n";

const NOW = new Date("2026-12-27T12:00:00.000Z");
const { state, rpc, createAdmin } = vi.hoisted(() => ({
  state: { locale: "en", isAdmin: true },
  rpc: vi.fn(),
  createAdmin: vi.fn(),
}));

vi.mock("next-intl/server", async () => {
  const fs = await import("node:fs");
  return {
    getTranslations: async (namespace: string) =>
      createTranslator({
        locale: state.locale,
        namespace,
        messages: JSON.parse(fs.readFileSync(`messages/${state.locale}.json`, "utf8")),
        onError: (e) => {
          throw e;
        },
      }),
    getFormatter: async () => createFormatter({ locale: state.locale, timeZone: "UTC" }),
  };
});
vi.mock("@/lib/admin/current-user", () => ({ isCurrentUserAdmin: async () => state.isAdmin }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabaseClient: createAdmin }));

import { ActivityView } from "@/app/[locale]/(admin)/admin/operations/activity-view";

// Any PostgREST chain resolves to the rows for its table.
function table(name: string) {
  const data =
    name === "profiles"
      ? [{ id: "p1", display_name: "Feed Fan", created_at: NOW.toISOString() }]
      : [];
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "limit", "in", "gte"]) chain[m] = () => chain;
  // Awaitable, like the query builder.
  chain.then = (resolve: (v: unknown) => void) => resolve({ data, count: 21, error: null });
  return chain;
}

const player = (i: number, over = {}) => ({
  id: `p${String(i).padStart(3, "0")}`,
  display_name: `Player ${i}`,
  signed_up_at: "2026-12-20T00:00:00+00:00",
  last_seen_at: "2026-12-21T00:00:00+00:00",
  last_participated_at: null,
  prediction_count: 0,
  ...over,
});
const months = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"].map(
  (month, i) => ({ month, signups: i + 100, predicting_players: i + 200, predictions: i + 300 }),
);

async function render(searchParams: Record<string, string> = {}) {
  const view = (await ActivityView({ locale: "en", searchParams })) as ReactElement | null;
  const stream = await renderToReadableStream(view);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "").replaceAll("&amp;", "&");
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  state.locale = "en";
  state.isAdmin = true;
  createAdmin.mockReset().mockReturnValue({ rpc, from: table });
  rpc.mockReset().mockResolvedValue({
    data: {
      players: [
        player(1, { prediction_count: 4 }),
        ...Array.from({ length: 24 }, (_, i) => player(i + 2)),
      ],
      months,
    },
    error: null,
  });
});

describe("ActivityView", () => {
  it("reads nothing for a non-admin", async () => {
    state.isAdmin = false;
    expect(await ActivityView({ locale: "en", searchParams: {} })).toBeNull();
    expect(createAdmin).not.toHaveBeenCalled();
  });

  it("shows rates with their counts, and no data instead of 0%", async () => {
    const html = await render();
    expect(html).toContain("4%");
    expect(html).toContain("1 of 25");
    // Everyone is new, so nobody is eligible for the return rate.
    expect(html).toContain("No data");
  });

  it("lists every month and value as text and marks the current one", async () => {
    const html = await render();
    for (const label of ["Jul 2026", "Aug 2026", "Sep 2026", "Oct 2026", "Nov 2026", "Dec 2026"]) {
      expect(html).toContain(label);
    }
    for (const m of months) {
      for (const v of [m.signups, m.predicting_players, m.predictions]) {
        expect(html).toContain(`>${v}<`);
      }
    }
    expect(html.match(/In progress/g)).toHaveLength(1);
  });

  it("keeps the filter while paging and drops the page when filtering", async () => {
    const html = await render({ segment: "not_activated", page: "2" });
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual([
      "/en/admin/operations?view=activity",
      "/en/admin/operations?view=activity&segment=active",
      "/en/admin/operations?view=activity&segment=not_activated",
      "/en/admin/operations?view=activity&segment=dormant",
      "/en/admin/operations?view=activity&segment=not_activated",
    ]);
    expect(html).toContain("Page 2 of 2");
  });

  it("shows an empty state with the filters still available", async () => {
    const html = await render({ segment: "active" });
    expect(html).toContain("No players here");
    expect(html).toContain("segment=not_activated");
  });

  it("replaces the figures with an error but keeps the feed when the audit fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const html = await render();
    expect(html).toContain('role="alert"');
    expect(html).toContain("Activity audit unavailable");
    expect(html).not.toContain("Participating");
    expect(html).not.toContain("Activation");
    expect(html).toContain("Feed Fan");
    expect(html).toContain("Prediction opt-outs");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("renders in every locale without a missing message", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      state.locale = locale;
      expect(await render()).toContain("UTC");
      expect(await render({ segment: "active" })).not.toContain("admin.operations");
    }
  });
});
