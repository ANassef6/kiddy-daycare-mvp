// KID-2587: shared keys for form-response deduplication.
//
// Logged-in parents are identified by their account id. The public
// share-token form has no account, so the browser keeps an opaque respondent
// id in an HttpOnly cookie and repeated submits from that browser map to the
// same key. Both keys live in `form_response.respondent_key` behind the
// partial unique index from migration 0072.

export const FORM_RESPONDENT_COOKIE = "kiddy_form_respondent";

const RESPONDENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function formRespondentAccountKey(accountId: string): string {
  return `account:${accountId}`;
}

export function formRespondentAnonKey(respondentId: string): string {
  return `anon:${respondentId.toLowerCase()}`;
}

// Only accept a well-formed UUID from the cookie; anything else is treated as
// absent so a malformed/forged value never becomes a database key.
export function readFormRespondentId(raw: string | null | undefined): string | null {
  const value = String(raw ?? "").trim();
  return RESPONDENT_ID_RE.test(value) ? value.toLowerCase() : null;
}
