import { requireFamilyPage } from "@/lib/require";
import { listForms, responsesByAccount, getForm, childIdsForAccount } from "@/lib/store";
import { firstInstituteId, safeJson, cap } from "@/lib/helpers";
import ParentFormCard from "@/components/ParentFormCard";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
import { surveyVisibleToChildren } from "@/lib/survey-audience";
import Link from "next/link";

export const dynamic = "force-dynamic";
type Field = { id: string; label: string; type: string; required?: boolean; options?: string[] };

// KID-368 (DEF-004): localize the form-template kind coming from the portal
// builder enum (form | survey | list); unknown kinds keep the capitalized raw
// value so nothing silently loses meaning.
function formKindLabel(kind: string, t: (key: string) => string): string {
  switch (kind) {
    case "form": return t("forms.kindForm");
    case "survey": return t("forms.kindSurvey");
    case "list": return t("forms.kindList");
    default: return cap(kind);
  }
}

export default async function ParentFormsPage({ searchParams }: { searchParams: Promise<{ sent?: string; open?: string; already?: string }> }) {
  const session = await requireFamilyPage("/child/forms");
  const { dict } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const instituteId = await firstInstituteId();
  if (!instituteId) return <p className="muted">{t("forms.noInstitute")}</p>;
  await recordToolUsage({ instituteId: String(instituteId ?? "") || null, accountId: session.accountId, toolKey: "forms", source: "child", metadata: null });
  const [allForms, mine] = await Promise.all([listForms(instituteId), responsesByAccount(session.accountId)]);
  // KID-2485: a targeted survey is shown only to families with a child in its
  // audience. Forms, lists, and pre-change surveys (NULL audience) stay
  // visible to everyone, exactly as before.
  let forms = allForms;
  if (session.role === "parent") {
    const myChildIds = await childIdsForAccount(session.accountId);
    forms = allForms.filter(
      (f: any) => String(f.kind ?? "form") !== "survey" || surveyVisibleToChildren(f, myChildIds)
    );
  }
  const search = await searchParams;
  const openId = search.open || search.sent;
  // KID-2587: one response per parent per form — already-answered forms show
  // the already-responded state instead of the fill-in button/second form.
  const respondedFormIds = new Set(mine.map((r: any) => String(r.form_id)));
  const alreadyId = search.already ? String(search.already) : "";

  return (
    <div>
      <h1 className="title">{t("forms.title")}</h1>
      <div className="subtitle">{t("forms.subtitle")}</div>

      {search.sent && <p className="badge badge-green mb-4" style={{ display: "inline-block" }}>{t("forms.sent")}</p>}
      {alreadyId && (
        <div role="alert" className="card mb-4" style={{ borderLeft: "4px solid #b45309" }}>
          <p className="small" style={{ margin: 0 }}>{t("forms.alreadyResponded")}</p>
        </div>
      )}

      {forms.length === 0 && <p className="muted">{t("forms.empty")}</p>}
      {forms.map((f: any) => {
        const fields = safeJson<Field[]>(f.fields_json, []);
        const formKey = String(f.id);
        const responded = respondedFormIds.has(formKey);
        const isOpen = openId !== undefined && String(openId) === formKey;
        return (
          <ParentFormCard
            key={f.id}
            formId={formKey}
            title={String(f.title ?? "")}
            kindLabel={formKindLabel(String(f.kind ?? "form"), t)}
            description={String(f.description ?? "")}
            responseCount={Number(f.response_count ?? 0)}
            fields={fields}
            initiallyOpen={isOpen}
            initiallyResponded={responded}
            initiallyAlready={!!alreadyId && alreadyId === formKey}
            dict={dict}
          />
        );
      })}

      <h3 className="subtitle mt-4">{t("forms.mySubmissions")}</h3>
      {mine.length === 0 && <p className="muted small">{t("forms.noSubmissions")}</p>}
      {mine.map((r: any) => (
        <div className="list-item small" key={r.id}>
          <div dir="auto"><strong>{r.form_title}</strong> <span className="muted">({formKindLabel(String(r.form_kind ?? r.kind ?? "form"), t)})</span></div>
          <span className="badge badge-green">{t("forms.submitted")}</span>
        </div>
      ))}
    </div>
  );
}
