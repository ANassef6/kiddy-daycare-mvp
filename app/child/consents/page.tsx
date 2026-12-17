import { requireFamilyPage } from "@/lib/require";
import { familiesForAccount } from "@/lib/store";
import { queryAll } from "@/lib/db";
import ConsentDecision from "@/components/ConsentDecision";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
import type { Row } from "@/lib/db";

export const dynamic = "force-dynamic";

// KID-368 (DEF-004): consent status comes from the DB as the bare enum
// (pending | approved | denied); localize the badge for each state.

export default async function ParentConsentsPage() {
  const session = await requireFamilyPage("/child/consents");
  const { dict } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const families = await familiesForAccount(session.accountId);
  const usageInstituteId = String((families[0] as Row)?.institute_id ?? "") || null;
  await recordToolUsage({ instituteId: usageInstituteId, accountId: session.accountId, toolKey: "consents", source: "child", metadata: null });
  const childIds = families.map((f) => f.id as string);
  const consents = childIds.length
    ? await queryAll(
        `SELECT cr.*, c.first_name FROM consent_request cr
         LEFT JOIN child c ON c.id = cr.child_id
         WHERE cr.child_id IN (${childIds.map(() => "?").join(",")})
         ORDER BY cr.created_at DESC`,
        ...childIds
      )
    : [];

  return (
    <div>
      <h1 className="title">{t("consents.title")}</h1>
      {consents.length === 0 ? (
        <p className="muted">{t("consents.empty")}</p>
      ) : (
        consents.map((c: any) => {
          return (
            <div className="card mb-4" key={c.id} id={`consent-${c.id}`}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontWeight: 700 }}>{c.title}</div>
                  <div className="muted small">{c.first_name}</div>
                </div>
                <ConsentDecision
                  consentId={String(c.id)}
                  initialStatus={String(c.status ?? "pending")}
                  dict={dict}
                  labels={{
                    approved: t("consents.statusApproved"),
                    denied: t("consents.statusDenied"),
                    pending: t("consents.statusPending"),
                    approve: t("consents.approve"),
                    deny: t("consents.deny"),
                  }}
                />
              </div>
              {c.body && <p className="mt-2" dir="auto">{c.body}</p>}
            </div>
          );
        })
      )}
    </div>
  );
}
