// KID-2569: Settings > Communication > Newsfeed posts. One center-wide switch
// that sets the default for NEW posts; a poster can still turn comments off on
// a single post. The switch is enforced in the data layer (comments are hidden
// and refused when a post has them off).
import { redirect } from "next/navigation";
import InlineSaveForm from "@/components/InlineSaveForm";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { isAdminRole } from "@/lib/role";
import { customPageGranted } from "@/lib/roles-store";
import { getInstitute } from "@/lib/store";
import { saveNewsfeedSettingsAction } from "@/lib/actions";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { messagingFlagsFromInstitute } from "@/lib/messaging-policy";

export const dynamic = "force-dynamic";

export default async function PortalSettingsNewsfeedPage(
  props: {
    searchParams?: Promise<{ saved?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  if (!isAdminRole(session.role) && !(await customPageGranted(session.accountId, "settings-newsfeed"))) {
    redirect("/portal/dashboard");
  }
  const { dict } = await i18nForAccount(session.accountId);
  const iid = await resolveTenantInstituteId();
  if (!iid) {
    redirect("/portal/dashboard");
  }
  const institute = await getInstitute(iid);
  const flags = messagingFlagsFromInstitute(institute);
  const t = (key: string) => tr(dict, key);

  return (
    <div>
      <h1 className="title">{t("settings.newsfeedSettingsTitle")}</h1>
      {searchParams?.saved === "1" && (
        <div
          role="status"
          className="card"
          style={{ padding: "10px 12px", marginBottom: 16, borderLeft: "4px solid #047857" }}
          dir="auto"
        >
          <bdi>{t("settings.communicationSaved")}</bdi>
        </div>
      )}
      <p className="subtitle">{t("settings.newsfeedSettingsHint")}</p>

      <InlineSaveForm className="card" action={saveNewsfeedSettingsAction} dict={dict} successMessage={t("settings.communicationSaved")}>
        <div className="field">
          <label className="label" htmlFor="newsfeed-comments-enabled">
            {t("settings.newsfeedCommentsEnabled")}
          </label>
          <input type="hidden" name="newsfeedCommentsEnabled" value="0" />
          <div className="row" style={{ alignItems: "center", gap: 10 }}>
            <input
              id="newsfeed-comments-enabled"
              name="newsfeedCommentsEnabled"
              type="checkbox"
              value="1"
              style={{ width: 20, height: 20, flex: "none" }}
              defaultChecked={flags.newsfeedComments}
            />
            <span className="small muted">{t("settings.newsfeedCommentsEnabledHint")}</span>
          </div>
        </div>
        <div className="mt-3">
          <button className="btn btn-primary" type="submit">
            {t("settings.saveCenterDetails")}
          </button>
        </div>
      </InlineSaveForm>
    </div>
  );
}
