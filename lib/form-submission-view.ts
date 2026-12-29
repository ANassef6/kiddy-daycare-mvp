import { fmtDateTimeFor, type Locale } from "@/lib/i18n";

export type FormSubmissionView = {
  id: string;
  respondent_name: string | null;
  first_name: string | null;
  last_name: string | null;
  answers_json: string;
  status: string;
  created_at_label: string;
};

// KID-2589: client-side inline panels load responses through a server action,
// so raw store rows are normalized to plain serializable display fields here.
export function toFormSubmissionView(
  row: Record<string, unknown>,
  locale: Locale,
  timeZone: string
): FormSubmissionView {
  return {
    id: String(row.id ?? ""),
    respondent_name: row.respondent_name == null ? null : String(row.respondent_name),
    first_name: row.first_name == null ? null : String(row.first_name),
    last_name: row.last_name == null ? null : String(row.last_name),
    answers_json: String(row.answers_json ?? "{}"),
    status: String(row.status ?? "new"),
    created_at_label: fmtDateTimeFor(locale, row.created_at, timeZone),
  };
}
