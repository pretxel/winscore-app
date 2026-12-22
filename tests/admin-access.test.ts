import { readdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Every round action and every admin page must settle who is asking before it
// creates a service-role client or reads anything but the caller's profile.
// Pages are discovered from disk, so a new admin page is covered by default.

type Caller = "signed-out" | "non-admin" | "admin";
let caller: Caller = "signed-out";

const rpcMock = vi.fn(async () => ({ data: null, error: null }));
const createAdminMock = vi.fn(() => ({ rpc: rpcMock }));
const serverFromMock = vi.fn();
const revalidateMock = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: revalidateMock, updateTag: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
  setRequestLocale: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabaseClient: createAdminMock }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    auth: {
      getUser: async () => ({ data: { user: caller === "signed-out" ? null : { id: "u1" } } }),
    },
    from: serverFromMock,
  })),
}));

beforeEach(() => {
  caller = "signed-out";
  vi.clearAllMocks();
  serverFromMock.mockImplementation(() => ({
    select: () => ({
      eq: () => ({ single: async () => ({ data: { is_admin: caller === "admin" } }) }),
    }),
  }));
});

const ID = "11111111-1111-4111-8111-111111111111";

function form(): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries({
    locale: "en",
    id: ID,
    round_id: ID,
    match_id: ID,
    competition_id: ID,
    round_key: "r1",
    opens_at: "2026-08-01T00:00:00Z",
  })) {
    f.set(k, v);
  }
  return f;
}

const ROUND_ACTIONS = [
  ["createRound", "create_competition_round"],
  ["updateRound", "update_competition_round"],
  ["assignFixtureToRound", "assign_fixture_to_round"],
  ["unassignFixture", "unassign_fixture_from_round"],
  ["markRoundReviewed", "mark_round_reviewed"],
  ["closeRound", "close_round"],
] as const;

describe("round admin actions", () => {
  it("covers every exported action", async () => {
    const actions = await import("@/app/[locale]/(admin)/admin/rounds/actions");
    expect(Object.keys(actions).sort()).toEqual(ROUND_ACTIONS.map(([name]) => name).sort());
  });

  for (const [name, rpc] of ROUND_ACTIONS) {
    it.each([
      ["signed-out", "Not signed in"],
      ["non-admin", "Admin only"],
    ] as const)(`${name} refuses a %s caller before using the input`, async (who, message) => {
      caller = who;
      const actions = await import("@/app/[locale]/(admin)/admin/rounds/actions");
      const input = form();
      const get = vi.spyOn(input, "get");
      await expect(actions[name](input)).rejects.toThrow(message);
      expect(get).not.toHaveBeenCalled();
      expect(createAdminMock).not.toHaveBeenCalled();
      expect(revalidateMock).not.toHaveBeenCalled();
    });

    it(`${name} runs for an admin`, async () => {
      caller = "admin";
      const actions = await import("@/app/[locale]/(admin)/admin/rounds/actions");
      await expect(actions[name](form())).rejects.toThrow("REDIRECT:/en/admin/rounds");
      expect(rpcMock).toHaveBeenCalledExactlyOnceWith(rpc, expect.any(Object));
    });
  }
});

const ADMIN_ROOT = "app/[locale]/(admin)/admin";
const pages = readdirSync(ADMIN_ROOT, { recursive: true, encoding: "utf8" })
  .filter((f) => /(^|[\\/])page\.tsx$/.test(f))
  .map((f) => join(ADMIN_ROOT, f));

describe("admin pages", () => {
  it("finds the admin pages", () => {
    expect(pages.length).toBeGreaterThanOrEqual(10);
  });

  for (const page of pages) {
    const props = () => ({
      params: Promise.resolve({ locale: "es", id: ID, matchId: ID }),
      searchParams: Promise.resolve({}),
    });
    const load = () => import(join(process.cwd(), page));
    const expectNoReads = () => {
      expect(createAdminMock).not.toHaveBeenCalled();
      for (const [table] of serverFromMock.mock.calls) expect(table).toBe("profiles");
    };

    it(`${page} sends a signed-out visitor to sign-in without reading data`, async () => {
      const { default: Page } = await load();
      await expect(Page(props())).rejects.toThrow("REDIRECT:/es/sign-in?next=%2Fes%2Fadmin");
      expectNoReads();
    });

    it(`${page} shows a non-admin the forbidden notice without reading data`, async () => {
      caller = "non-admin";
      const { default: Page } = await load();
      expect(renderToStaticMarkup(await Page(props()))).toContain("forbiddenTitle");
      expectNoReads();
    });

    it.each(["signed-out", "non-admin"] as const)(
      `${page} metadata reads no data for a %s visitor`,
      async (who) => {
        caller = who;
        const { generateMetadata } = await load();
        await generateMetadata?.(props());
        expectNoReads();
      },
    );
  }
});
