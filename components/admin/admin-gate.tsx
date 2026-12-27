import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { getAdminAccess } from "@/lib/admin/access";
import { type Locale, localePath } from "@/lib/i18n";

// Shared gate for the admin layout and every admin page. Signed-out visitors
// are redirected to sign-in; non-admins get the forbidden notice to return;
// admins get null and the caller carries on. Await it before loading anything:
//
//   const denied = await adminGate(locale);
//   if (denied) return denied;
export async function adminGate(locale: Locale): Promise<ReactNode> {
  const access = await getAdminAccess();
  if (access === "admin") return null;
  if (access === "signed-out") {
    redirect(
      `${localePath(locale, "/sign-in")}?next=${encodeURIComponent(localePath(locale, "/admin"))}`,
    );
  }

  const t = await getTranslations({ locale, namespace: "admin" });
  return (
    <main className="mx-auto max-w-md px-6 py-20 text-center">
      <h1 className="text-2xl font-bold">{t("forbiddenTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("forbiddenBody")}</p>
      <Link href={localePath(locale, "/")} className="mt-6 inline-block text-sm underline">
        {t("goHome")}
      </Link>
    </main>
  );
}
