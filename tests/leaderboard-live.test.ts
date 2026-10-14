import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// --- createBrowserSupabaseClient ------------------------------------------

const createBrowserClientMock = vi.fn((..._args: unknown[]) => ({}));

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: (...args: unknown[]) => createBrowserClientMock(...args),
}));

describe("createBrowserSupabaseClient", () => {
  beforeEach(() => {
    vi.resetModules();
    createBrowserClientMock.mockClear();
  });

  it("sends the league as x-league, outside the shared singleton", async () => {
    const { createBrowserSupabaseClient } = await import("@/lib/supabase/browser");
    createBrowserSupabaseClient("liga-mx-apertura-2026");

    const options = createBrowserClientMock.mock.calls[0][2] as {
      isSingleton?: boolean;
      global?: { headers?: Record<string, string> };
    };
    expect(options.global?.headers).toEqual({ "x-league": "liga-mx-apertura-2026" });
    // The ssr singleton is whichever client was created first; a scoped
    // client must not be it, or a later call would drop its header.
    expect(options.isSingleton).toBe(false);
  });

  it("keeps one client per league", async () => {
    createBrowserClientMock.mockImplementation(() => ({}));
    const { createBrowserSupabaseClient } = await import("@/lib/supabase/browser");

    const a = createBrowserSupabaseClient("la-liga-2026-2027");
    const b = createBrowserSupabaseClient("la-liga-2026-2027");
    const c = createBrowserSupabaseClient("world-cup-2026");

    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(createBrowserClientMock).toHaveBeenCalledTimes(2);
  });

  it("stays the unscoped singleton when no league is given", async () => {
    const { createBrowserSupabaseClient } = await import("@/lib/supabase/browser");
    createBrowserSupabaseClient();
    expect(createBrowserClientMock.mock.calls[0][2]).toBeUndefined();
  });
});

// --- LeaderboardLive ------------------------------------------------------
// Rendered by calling the component with React's hooks stubbed: the effect
// runs inline, which is all that is needed to see which client it builds.

const browserClientMock = vi.fn();
const setRowsMock = vi.fn();

vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, setRowsMock],
  useEffect: (fn: () => void) => {
    fn();
  },
}));

vi.mock("@/components/leaderboard-table", () => ({ LeaderboardTable: () => null }));

describe("LeaderboardLive", () => {
  let onScoreChange: (() => void) | undefined;
  const fromMock = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    onScoreChange = undefined;
    fromMock.mockReset();
    fromMock.mockImplementation(() => ({
      select: () => ({
        order: async () => ({ data: [{ user_id: "u1", rank: 1 }], error: null }),
      }),
    }));
    browserClientMock.mockReset();
    browserClientMock.mockImplementation(() => ({
      from: fromMock,
      channel: () => {
        const channel = {
          on: (_event: string, _filter: unknown, cb: () => void) => {
            onScoreChange = cb;
            return channel;
          },
          subscribe: () => channel,
        };
        return channel;
      },
      removeChannel: vi.fn(),
    }));
    vi.doMock("@/lib/supabase/browser", () => ({
      createBrowserSupabaseClient: (...args: unknown[]) => browserClientMock(...args),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("@/lib/supabase/browser");
  });

  it("re-fetches the board through a client scoped to its own league", async () => {
    const { LeaderboardLive } = await import("@/components/leaderboard-live");
    LeaderboardLive({
      league: "champions-league-2026-2027",
      initialRows: [],
      labels: {} as never,
    });

    expect(browserClientMock).toHaveBeenCalledWith("champions-league-2026-2027");

    onScoreChange?.();
    await vi.runAllTimersAsync();
    expect(fromMock).toHaveBeenCalledWith("v_leaderboard_overall");
    expect(setRowsMock).toHaveBeenCalledWith([{ user_id: "u1", rank: 1 }]);
  });
});
