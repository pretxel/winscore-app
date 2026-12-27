import { setRequestLocale } from "next-intl/server";
import { adminGate } from "@/components/admin/admin-gate";
import { AdminShell } from "@/components/admin/admin-shell";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/i18n";

// TODO: Cache Components adoption. Refactor this route so this opt-out can be removed.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default async function AdminLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale: raw } = await params;
  const locale: Locale = isLocale(raw) ? raw : DEFAULT_LOCALE;
  setRequestLocale(locale);

  const denied = await adminGate(locale);
  if (denied) return denied;

  return <AdminShell locale={locale}>{children}</AdminShell>;
}
