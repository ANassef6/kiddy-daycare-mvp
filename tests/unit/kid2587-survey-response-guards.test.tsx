// KID-2587: survey response deduplication (logged-in + public share-token)
// and the localized already-responded state.
//
// These tests drive the real server actions and pages against the isolated
// SQLite mirror, so they pin the server-side enforcement a raw POST/action
// replay reaches, the database unique index, and the rendered EN/AR copy.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mockState = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));

vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = { host: "localhost" };
    const cookie = Object.entries(mockState.cookies)
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
    if (cookie) entries.cookie = cookie;
    return new Headers(entries);
  },
  cookies: () => ({
    get: (name: string) =>
      mockState.cookies[name] !== undefined ? { name, value: mockState.cookies[name] } : undefined,
    set: (name: string, value: string) => {
      mockState.cookies[name] = value;
    },
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    const err = new Error(`NEXT_REDIRECT: ${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};`;
    throw err;
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import { createSessionToken, setAccountLanguage } from "@/lib/auth";
import { ensureSchema, queryAll, queryGet, queryRun } from "@/lib/db";
import { FORM_RESPONDENT_COOKIE, readFormRespondentId } from "@/lib/form-responses";
import { ar, en } from "@/lib/i18n";
import * as store from "@/lib/store";
import ParentFormsPage from "@/app/child/forms/page";
import PublicFormFillPage from "@/app/forms/f/[token]/page";
import { seedFixture } from "../helpers";

let iid: string;
let parentId: string;
let formId: string;
let shareToken: string;

function signInParent(): void {
  mockState.cookies.kiddy_sess = createSessionToken({
    accountId: parentId,
    role: "parent",
    email: "parent@example.test",
    emailConfirmed: true,
  } as never);
}

async function redirectTargetFor(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "";
  } catch (err) {
    const digest = String((err as { digest?: unknown })?.digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2] ?? "";
    throw err;
  }
}

async function responseCount(id: string): Promise<number> {
  return Number((await queryGet("SELECT COUNT(*) AS n FROM form_response WHERE form_id = ?", id))!.n);
}

function loggedFormData(targetFormId: string, answer = "Large"): FormData {
  const form = new FormData();
  form.set("formId", targetFormId);
  form.set("field_0_key", "q1");
  form.set("field_0_label", "Comment");
  form.set("field_0", answer);
  return form;
}

function publicFormData(token: string, answer = "Large"): FormData {
  const form = new FormData();
  form.set("token", token);
  form.set("field_0", answer);
  return form;
}

async function createSurveyForm(title: string): Promise<string> {
  const form = await store.createForm({
    instituteId: iid,
    kind: "survey",
    title,
    description: "One reply only",
    fieldsJson: JSON.stringify([{ id: "q1", label: "Comment", type: "text", required: false }]),
  });
  return String(form.id);
}

beforeEach(async () => {
  mockState.cookies = {};
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  parentId = String((await queryGet("SELECT id FROM account WHERE email = 'parent@example.test'"))!.id);
  formId = await createSurveyForm("KID2587 Uniform survey");
  shareToken = await store.ensureFormShareToken(formId);
});

describe("KID-2587 Bug 1: logged-in parent duplicate submit", () => {
  it("blocks a second submit and a direct action replay; one row stays", async () => {
    signInParent();
    const { submitFormAction } = await import("@/lib/actions");

    const first = await redirectTargetFor(() => submitFormAction(loggedFormData(formId)));
    expect(first).toBe(`/child/forms?sent=${formId}`);

    const second = await redirectTargetFor(() => submitFormAction(loggedFormData(formId, "Again")));
    expect(second).toBe(`/child/forms?already=${encodeURIComponent(formId)}`);

    const replay = await redirectTargetFor(() => submitFormAction(loggedFormData(formId, "Third")));
    expect(replay).toBe(`/child/forms?already=${encodeURIComponent(formId)}`);

    expect(await responseCount(formId)).toBe(1);
    const row = (await queryGet("SELECT * FROM form_response WHERE form_id = ?", formId))!;
    expect(row.account_id).toBe(parentId);
    expect(row.respondent_key).toBe(`account:${parentId}`);
  });

  it("shows the already-responded message in the parent's language instead of a second form", async () => {
    signInParent();
    const { submitFormAction } = await import("@/lib/actions");
    await redirectTargetFor(() => submitFormAction(loggedFormData(formId)));

    const enHtml = renderToStaticMarkup(
      await ParentFormsPage({ searchParams: Promise.resolve({ open: formId }) })
    );
    expect(enHtml).toContain(en.forms.alreadyResponded);
    expect(enHtml).not.toContain('name="formId"');

    await setAccountLanguage(parentId, "ar");
    const arHtml = renderToStaticMarkup(
      await ParentFormsPage({ searchParams: Promise.resolve({ open: formId }) })
    );
    expect(arHtml).toContain(ar.forms.alreadyResponded);
    expect(arHtml).not.toContain('name="formId"');
  });

  it("blocks an account whose legacy response has a NULL respondent_key", async () => {
    // Pre-fix rows have no respondent_key: the account check still treats the
    // parent as already responded.
    await queryRun(
      "INSERT INTO form_response (id, form_id, account_id, answers_json) VALUES (?, ?, ?, ?)",
      "legacy-1",
      formId,
      parentId,
      "{}"
    );
    signInParent();
    const { submitFormAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() => submitFormAction(loggedFormData(formId)));
    expect(target).toBe(`/child/forms?already=${encodeURIComponent(formId)}`);
    expect(await responseCount(formId)).toBe(1);
  });

  it("keeps the earliest response and removes later duplicates (migration 0073)", async () => {
    // Rebuild the pre-migration shape: no account unique index, three rows for
    // the same (form, account). ensureSchema runs the mirror cleanup and
    // recreates the index.
    await queryRun("DROP INDEX IF EXISTS uq_form_resp_form_account");
    for (const [id, createdAt, answer] of [
      ["dup-2", "2026-12-16 19:48:52", "second"],
      ["dup-1", "2026-12-16 19:48:46", "first"],
      ["dup-3", "2026-12-16 19:48:57", "third"],
    ]) {
      await queryRun(
        "INSERT INTO form_response (id, form_id, account_id, answers_json, created_at) VALUES (?, ?, ?, ?, ?)",
        id,
        formId,
        parentId,
        JSON.stringify({ q1: answer }),
        createdAt
      );
    }
    await ensureSchema();
    const rows = await queryAll(
      "SELECT id, respondent_key, answers_json FROM form_response WHERE form_id = ? AND account_id = ? ORDER BY created_at",
      formId,
      parentId
    );
    expect(rows.map((r) => String(r.id))).toEqual(["dup-1"]);
    expect(rows[0].respondent_key).toBe(`account:${parentId}`);
    expect(String(rows[0].answers_json)).toContain("first");
  });

  it("enforces the unique index at the store boundary (race-safe duplicate writes)", async () => {
    const secondForm = await createSurveyForm("KID2587 Store uniqueness");
    await store.saveFormResponse({
      formId: secondForm,
      accountId: parentId,
      answersJson: "{}",
    });
    await expect(
      store.saveFormResponse({ formId: secondForm, accountId: parentId, answersJson: "{}" })
    ).rejects.toBeInstanceOf(store.DuplicateFormResponseError);
    // A raw insert with a different respondent_key still hits the direct
    // (form_id, account_id) unique index from migration 0073.
    await expect(
      queryRun(
        "INSERT INTO form_response (id, form_id, account_id, answers_json, respondent_key) VALUES (?, ?, ?, ?, ?)",
        "raw-dup",
        secondForm,
        parentId,
        "{}",
        `other:${parentId}`
      )
    ).rejects.toThrow(/unique/i);
    expect(await responseCount(secondForm)).toBe(1);
  });
});

describe("KID-2587 Bug 1: public share-token duplicate submit", () => {
  it("blocks repeated submits from the same browser cookie and renders the already state", async () => {
    const { submitPublicFormAction } = await import("@/lib/actions");

    const first = await redirectTargetFor(() => submitPublicFormAction(publicFormData(shareToken)));
    expect(first).toBe(`/forms/f/${shareToken}?sent=1`);
    const respondentId = readFormRespondentId(mockState.cookies[FORM_RESPONDENT_COOKIE]);
    expect(respondentId).toBeTruthy();

    const second = await redirectTargetFor(() =>
      submitPublicFormAction(publicFormData(shareToken, "Again"))
    );
    expect(second).toBe(`/forms/f/${shareToken}?already=1`);
    expect(await responseCount(formId)).toBe(1);

    const html = renderToStaticMarkup(
      await PublicFormFillPage({
        params: Promise.resolve({ token: shareToken }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(html).toContain(en.formsPublic.alreadyBody);
    expect(html).not.toContain('name="token"');

    // Arabic copy follows the kiddy_lang cookie on the public surface.
    mockState.cookies.kiddy_lang = "ar";
    const arHtml = renderToStaticMarkup(
      await PublicFormFillPage({
        params: Promise.resolve({ token: shareToken }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(arHtml).toContain(ar.formsPublic.alreadyBody);
    expect(arHtml).not.toContain('name="token"');
  });

  it("lets a different browser answer (one response per respondent, not per form)", async () => {
    const { submitPublicFormAction } = await import("@/lib/actions");
    await redirectTargetFor(() => submitPublicFormAction(publicFormData(shareToken, "First")));
    delete mockState.cookies[FORM_RESPONDENT_COOKIE];
    const second = await redirectTargetFor(() =>
      submitPublicFormAction(publicFormData(shareToken, "Second"))
    );
    expect(second).toBe(`/forms/f/${shareToken}?sent=1`);
    expect(await responseCount(formId)).toBe(2);
  });

  it("also blocks a signed-in parent who already answered on the logged-in path", async () => {
    signInParent();
    const { submitFormAction, submitPublicFormAction } = await import("@/lib/actions");
    await redirectTargetFor(() => submitFormAction(loggedFormData(formId)));

    const target = await redirectTargetFor(() =>
      submitPublicFormAction(publicFormData(shareToken, "Again"))
    );
    expect(target).toBe(`/forms/f/${shareToken}?already=1`);
    expect(await responseCount(formId)).toBe(1);
  });

  it("blocks replay after logout on the public path via the browser cookie", async () => {
    signInParent();
    const { submitPublicFormAction } = await import("@/lib/actions");
    const first = await redirectTargetFor(() =>
      submitPublicFormAction(publicFormData(shareToken, "First"))
    );
    expect(first).toBe(`/forms/f/${shareToken}?sent=1`);
    expect(readFormRespondentId(mockState.cookies[FORM_RESPONDENT_COOKIE])).toBeTruthy();
    const row = (await queryGet("SELECT * FROM form_response WHERE form_id = ?", formId))!;
    expect(row.account_id).toBe(parentId);

    delete mockState.cookies.kiddy_sess;
    const replay = await redirectTargetFor(() =>
      submitPublicFormAction(publicFormData(shareToken, "After logout"))
    );
    expect(replay).toBe(`/forms/f/${shareToken}?already=1`);
    expect(await responseCount(formId)).toBe(1);
  });
});
