import Link from "next/link";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAccount, homeForRole, mustChangePasswordFor, sessionFromHeaders } from "@/lib/auth";
import { isPlatformOperatorEmail, isPlatformOperatorRole } from "@/lib/platform";
import { LANG_COOKIE, getDictionary, localeOf, tenancyDisabledMessage, tr, type Locale, type TenancyDisabledReason } from "@/lib/i18n";
import { brandNameForTitle } from "@/lib/theme";
import AuthBrand from "@/components/AuthBrand";
import AuthLangToggle from "@/components/AuthLangToggle";
import LoginForm from "./login-form";

export const dynamic = "force-dynamic";

// KID-368 (DEF-004): the login screen — the first screen AR-facing parents
// see — was hardcoded English. Every string is resolved server-side from the
// lib/i18n dictionary with the SAME precedence as app/layout.tsx resolveLocale:
// the kiddy_lang cookie wins; pre-login there is no session to fall back on,
// so it is English. Guard redirects (?error=…, ?confirmed=1) keep their
// semantics; their wording now comes from the login section, and the
// interpolated daycare name sits inside a <bdi> plus dir=auto so the RTL
// bidi wrap artifacts (("?Forgot your password" etc.) cannot recur.

type LoginSearchParams = {
  confirmed?: string;
  error?: string;
  tenant?: string;
  reason?: string;
};

// KID-236/KID-245 guard redirect kinds -> dict keys (wording identical to
// what the login action itself returns after a failed gate).
const GUARD_KEYS: Record<string, string> = {
  withdrawn: "withdrawn",
  disabled: "noAccess",
  "operator-entry-invalid": "operatorEntryInvalid",
};

export default async function LoginPage({ searchParams }: { searchParams?: Promise<LoginSearchParams> }) {
  const cookieStore = await cookies();
  const cookieLang = cookieStore.get(LANG_COOKIE)?.value;
  const locale: Locale = localeOf(cookieLang);
  const dict = getDictionary(locale);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, `login.${key}`, vars);
  const params = (await searchParams) ?? {};

  // KID-2444: the v4 app launches /login on every cold start. Even when the
  // 30-day session cookie was still valid, this page always painted the
  // sign-in form, so a signed-in parent saw "login every time". Resume an
  // existing session just like the login action does. Guard notices
  // (?error=…, ?confirmed=1) must still render, and must not bounce a
  // disabled/withdrawn account between /login and its home.
  //
  // KID-2649: the resume path must apply the SAME platform guard as
  // app/platform/layout.tsx. homeForRole maps the internal `platform` role to
  // /platform without checking the PLATFORM_ADMIN_EMAIL allowlist, so a
  // platform session whose email is not allowlisted (e.g. a stale pre-rotation
  // operator session, or the staging Worker losing PLATFORM_ADMIN_EMAIL)
  // ping-ponged forever: /platform -> /login -> /platform -> … For that
  // session the form is rendered with a notice instead of redirecting.
  let operatorBlocked = false;
  if (!params.error && !params.confirmed) {
    const session = sessionFromHeaders(await headers());
    if (session) {
      if (isPlatformOperatorRole(session.role) && !isPlatformOperatorEmail(session.email)) {
        operatorBlocked = true;
      } else {
        const account = await getAccount(session.accountId);
        redirect(mustChangePasswordFor(account) ? "/change-password" : homeForRole(session.role));
      }
    }
  }

  // KID-437: the header fallback is per-origin (same rule as the KID-435
  // titles), so a tenant's own subdomain already names the daycare in the SSR
  // paint instead of flashing generic Kiddy until the client fetch lands.
  const headerBrand = (await brandNameForTitle()) || dict.app.name;

  const confirmed = params.confirmed === "1";

  // Build the guard/red notice as content (plain string or the isolated-name
  // wrong-tenant message) so the tenancy wording stays in one place (lib/i18n).
  let guard: React.ReactNode = null;
  if (params.error === "wrong-tenant") {
    const name = (params.tenant ?? "").trim().slice(0, 80);
    guard = name ? t("wrongTenantNamed", { name }) : t("wrongTenant");
  } else if (params.error === "disabled-institute") {
    // KID-245: billing block vs manual disable, in the visitor's language.
    const reason: TenancyDisabledReason = params.reason === "billing" ? "billing" : "manual";
    guard = tenancyDisabledMessage(reason, locale);
  } else if (params.error) {
    const key = GUARD_KEYS[params.error];
    guard = key ? t(key) : null;
  }
  // KID-2649: the non-allowlisted platform session is kept on the form with
  // the same red-notice styling as the other guard refusals.
  if (operatorBlocked && !guard) {
    guard = t("operatorNotAllowed");
  }

  return (
    <div className="container" style={{ maxWidth: 420, paddingTop: 80 }}>
      <AuthBrand brandName={headerBrand} />
      {/* KID-443 (defect 3): the pre-sign-in EN/AR control. The SSR paint
          already follows the kiddy_lang cookie (KID-368); the toggle is what
          lets a first-time visitor change that preference. */}
      <AuthLangToggle locale={locale} label={t("langLabel")} en={t("langEn")} ar={t("langAr")} />
      <h1 className="title mt-4">{t("signIn")}</h1>
      <p className="subtitle">{t("welcomeBack")}</p>
      {guard && !confirmed && (
        <div
          className="small"
          style={{
            background: "#fee2e2",
            border: "1px solid #dc2626",
            borderRadius: 8,
            padding: "10px 12px",
            marginBottom: 16,
          }}
          dir="auto"
        >
          <bdi>{guard}</bdi>
        </div>
      )}
      {confirmed && (
        <div
          className="small"
          style={{
            background: "#d1fae5",
            border: "1px solid #10b981",
            borderRadius: 8,
            padding: "10px 12px",
            marginBottom: 16,
          }}
          dir="auto"
        >
          {t("emailConfirmed")}
        </div>
      )}
      <LoginForm emailLabel={t("emailLabel")} passwordLabel={t("passwordLabel")} submitLabel={t("signIn")} />
      <p className="small mt-3">
        <Link href="/forgot-password">{t("forgotPassword")}</Link>
      </p>
      <p className="small mt-2">
        <Link href="/register">{t("inviteActivate")}</Link>
      </p>
    </div>
  );
}
