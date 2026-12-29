// KID-2643 Wave 2B: authorization for the payroll download APIs.
//
// GET /api/payroll/payslip/[lineId] and GET /api/payroll/runs/[id]/payments
// are invoked directly as route handlers: a NextRequest carries a minted
// kiddy_sess cookie while next/headers is mocked to serve it (same pattern
// as kid443-assetlinks), because both routes read the session through
// sessionFromHeaders(headers()).
//
// Pinned:
//   1. no session → 401 on both routes,
//   2. a role with no role_permission row → opaque 404 on both; the owner
//      gets 200 with a %PDF body / a CSV body with header + net amounts,
//   3. branch isolation: an admin scoped to branch A gets 200 for branch-A
//      lines and 404 for branch-B lines; a run holding a branch-B line has
//      no payments CSV for them (but a branch-A-only run does),
//   4. self-service: an account linked to staff X reads X's approved-run
//      payslip with no payroll permission — never another staff's line,
//      never a draft-run line, never the payments CSV,
//   5. draft lines and draft runs have no downloads, even for the owner,
//   6. cross-tenant: a session resolving to another institute gets 404.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

let mockHeaders: Record<string, string> = {};
vi.mock("next/headers", () => ({
  headers: () => ({
    get: (key: string) => mockHeaders[key.toLowerCase()] ?? null,
  }),
}));

import { createAccount, createSessionToken } from "@/lib/auth";
import {
  approveRun,
  getOrCreateRun,
  rebuildRunLines,
  setRolePermission,
  upsertPayConfig,
  type PayrollScope,
} from "@/lib/payroll";
import { GET as payslipGET } from "@/app/api/payroll/payslip/[lineId]/route";
import { GET as paymentsGET } from "@/app/api/payroll/runs/[id]/payments/route";
import { queryGet, queryRun, uid } from "@/lib/db";
import { seedFixture } from "../helpers";

const COOKIE = "kiddy_sess";
const MONTH = "2026-03";
const DRAFT_MONTH = "2026-04";
const EXTRA_MONTH = "2026-05";
const ownerScope: PayrollScope = { can: true, allBranches: true, branchIds: [] };

let iid: string;
let ownerAcc: string;
let deniedAcc: string;
let branchAcc: string;
let selfAcc: string;
let otherTenantAcc: string;
let branchA: string;
let branchB: string;
let staffA: string;
let staffB: string;
let staffX: string;
let approvedRunId: string;
let draftRunId: string;
let lineAId: string;
let lineBId: string;
let lineXId: string;
let draftLineXId: string;

function setSession(accountId: string, role: string): void {
  const token = createSessionToken({
    accountId,
    role,
    email: "kid2643-session@test.local",
    emailConfirmed: true,
  });
  mockHeaders = { cookie: `${COOKIE}=${encodeURIComponent(token)}` };
}

function clearSession(): void {
  mockHeaders = {};
}

function payslipRequest(lineId: string): NextRequest {
  return new NextRequest(`http://localhost/api/payroll/payslip/${lineId}`);
}

function paymentsRequest(runId: string): NextRequest {
  return new NextRequest(`http://localhost/api/payroll/runs/${runId}/payments`);
}

function lineParams(lineId: string) {
  return { params: Promise.resolve({ lineId }) };
}

function runParams(runId: string) {
  return { params: Promise.resolve({ id: runId }) };
}

async function insertBranch(name: string): Promise<string> {
  const id = uid();
  await queryRun("INSERT INTO branch (id, institute_id, name) VALUES (?, ?, ?)", id, iid, name);
  return id;
}

async function insertStaff(name: string): Promise<string> {
  const id = uid();
  await queryRun("INSERT INTO staff (id, institute_id, full_name, role) VALUES (?, ?, ?, 'carer')", id, iid, name);
  return id;
}

async function lineIdFor(runId: string, staffId: string): Promise<string> {
  const row = await queryGet(
    "SELECT id FROM payroll_run_line WHERE run_id = ? AND staff_id = ?",
    runId,
    staffId
  );
  if (!row) throw new Error(`fixture: no line for staff ${staffId} in run ${runId}`);
  return String(row.id);
}

beforeEach(async () => {
  await seedFixture();
  clearSession();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  ownerAcc = String((await queryGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1"))!.id);

  branchA = await insertBranch("Alpha");
  branchB = await insertBranch("Beta");
  staffA = await insertStaff("Amira");
  staffB = await insertStaff("Bilal");
  staffX = await insertStaff("Salma");

  // Monthly pay, no schedules/events: net = base pay for every line.
  await upsertPayConfig(iid, ownerScope, { staffId: staffA, branchId: branchA, salaryType: "monthly", basePay: 3000 }, ownerAcc);
  await upsertPayConfig(iid, ownerScope, { staffId: staffB, branchId: branchB, salaryType: "monthly", basePay: 2500 }, ownerAcc);
  await upsertPayConfig(iid, ownerScope, { staffId: staffX, branchId: branchA, salaryType: "monthly", basePay: 2000 }, ownerAcc);

  // Approved run (frozen snapshot) with a line per staff, plus a draft run.
  approvedRunId = String((await getOrCreateRun(iid, MONTH, ownerAcc)).id);
  await rebuildRunLines(iid, ownerScope, approvedRunId);
  await approveRun(iid, ownerScope, approvedRunId, ownerAcc);
  draftRunId = String((await getOrCreateRun(iid, DRAFT_MONTH, ownerAcc)).id);
  await rebuildRunLines(iid, ownerScope, draftRunId);

  lineAId = await lineIdFor(approvedRunId, staffA);
  lineBId = await lineIdFor(approvedRunId, staffB);
  lineXId = await lineIdFor(approvedRunId, staffX);
  draftLineXId = await lineIdFor(draftRunId, staffX);

  // Accounts: denied (no role_permission row), branch-A-scoped admin,
  // self-service staff account, and a second daycare's owner-linked account.
  deniedAcc = String(
    (
      await createAccount({
        email: "kid2643-denied@test.local",
        password: "password",
        fullName: "Denied Carer",
        role: "carer",
      })
    ).id
  );
  branchAcc = String(
    (
      await createAccount({
        email: "kid2643-admin@test.local",
        password: "password",
        fullName: "Branch Admin",
        role: "admin",
      })
    ).id
  );
  await setRolePermission(iid, "admin", branchA, true, ownerAcc);
  selfAcc = String(
    (
      await createAccount({
        email: "kid2643-self@test.local",
        password: "password",
        fullName: "Self Carer",
        role: "carer",
      })
    ).id
  );
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", staffX, selfAcc);

  const inst2 = uid();
  await queryRun("INSERT INTO institute (id, name, timezone) VALUES (?, ?, 'UTC')", inst2, "Other Center");
  const staff2 = uid();
  await queryRun("INSERT INTO staff (id, institute_id, full_name, role) VALUES (?, ?, ?, 'carer')", staff2, inst2, "Other Staff");
  otherTenantAcc = String(
    (
      await createAccount({
        email: "kid2643-other@test.local",
        password: "password",
        fullName: "Other Owner",
        role: "owner",
      })
    ).id
  );
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", staff2, otherTenantAcc);
});

describe("KID-2643 payroll download APIs", () => {
  it("answers 401 without a session on both routes", async () => {
    clearSession();
    expect((await payslipGET(payslipRequest(lineAId), lineParams(lineAId))).status).toBe(401);
    expect((await paymentsGET(paymentsRequest(approvedRunId), runParams(approvedRunId))).status).toBe(401);
  });

  it("a role without payroll permission gets an opaque 404; the owner gets the downloads", async () => {
    setSession(deniedAcc, "carer");
    expect((await payslipGET(payslipRequest(lineAId), lineParams(lineAId))).status).toBe(404);
    expect((await paymentsGET(paymentsRequest(approvedRunId), runParams(approvedRunId))).status).toBe(404);

    setSession(ownerAcc, "owner");
    const missing = await payslipGET(payslipRequest("no-such-line"), lineParams("no-such-line"));
    expect(missing.status).toBe(404);

    const pdf = await payslipGET(payslipRequest(lineAId), lineParams(lineAId));
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toContain("application/pdf");
    expect(pdf.headers.get("content-disposition")).toContain(
      'inline; filename="payslip-Amira-2026-03.pdf"'
    );
    const pdfText = new TextDecoder().decode(await pdf.arrayBuffer());
    expect(pdfText.startsWith("%PDF")).toBe(true);
    expect(pdfText).toContain("3000.00");

    const csv = await paymentsGET(paymentsRequest(approvedRunId), runParams(approvedRunId));
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.headers.get("content-disposition")).toContain(
      'attachment; filename="payments-2026-03.csv"'
    );
    const csvText = await csv.text();
    expect(csvText).toContain('"staff","branch","month","salary type","gross","total deductions","net"');
    expect(csvText).toContain('"Amira"');
    expect(csvText).toContain("3000.00");
    expect(csvText).toContain('"Bilal"');
    expect(csvText).toContain("2500.00");
  });

  it("branch isolation: a branch-A-scoped admin cannot touch branch-B payslips or a mixed-run CSV", async () => {
    setSession(branchAcc, "admin");
    expect((await payslipGET(payslipRequest(lineBId), lineParams(lineBId))).status).toBe(404);
    const ok = await payslipGET(payslipRequest(lineAId), lineParams(lineAId));
    expect(ok.status).toBe(200);
    // The approved run holds Bilal's branch-B line → the whole list is out of scope.
    expect((await paymentsGET(paymentsRequest(approvedRunId), runParams(approvedRunId))).status).toBe(404);

    // A run holding only branch-A lines IS downloadable for the scoped admin.
    await upsertPayConfig(iid, ownerScope, { staffId: staffB, branchId: branchB, salaryType: "monthly", basePay: 2500, status: "inactive" }, ownerAcc);
    const runA = String((await getOrCreateRun(iid, EXTRA_MONTH, ownerAcc)).id);
    await rebuildRunLines(iid, ownerScope, runA);
    await approveRun(iid, ownerScope, runA, ownerAcc);
    const csvA = await paymentsGET(paymentsRequest(runA), runParams(runA));
    expect(csvA.status).toBe(200);
    const csvAText = await csvA.text();
    expect(csvAText).toContain('"Amira"');
    expect(csvAText).not.toContain('"Bilal"');
  });

  it("self-service: own approved-run payslip only — no other staff, no draft line, no CSV", async () => {
    setSession(selfAcc, "carer");
    const own = await payslipGET(payslipRequest(lineXId), lineParams(lineXId));
    expect(own.status).toBe(200);
    expect(own.headers.get("content-type")).toContain("application/pdf");
    const ownText = new TextDecoder().decode(await own.arrayBuffer());
    expect(ownText.startsWith("%PDF")).toBe(true);
    expect(ownText).toContain("2000.00");

    expect((await payslipGET(payslipRequest(lineAId), lineParams(lineAId))).status).toBe(404);
    expect((await payslipGET(payslipRequest(lineBId), lineParams(lineBId))).status).toBe(404);
    expect((await payslipGET(payslipRequest(draftLineXId), lineParams(draftLineXId))).status).toBe(404);
    expect((await paymentsGET(paymentsRequest(approvedRunId), runParams(approvedRunId))).status).toBe(404);
  });

  it("draft lines and draft runs have no downloads, even for the owner", async () => {
    setSession(ownerAcc, "owner");
    expect((await payslipGET(payslipRequest(draftLineXId), lineParams(draftLineXId))).status).toBe(404);
    expect((await paymentsGET(paymentsRequest(draftRunId), runParams(draftRunId))).status).toBe(404);
  });

  it("a cross-tenant session gets 404 on both routes", async () => {
    setSession(otherTenantAcc, "owner");
    expect((await payslipGET(payslipRequest(lineAId), lineParams(lineAId))).status).toBe(404);
    expect((await payslipGET(payslipRequest(lineXId), lineParams(lineXId))).status).toBe(404);
    expect((await paymentsGET(paymentsRequest(approvedRunId), runParams(approvedRunId))).status).toBe(404);
  });
});
