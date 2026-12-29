import { requireSession } from "@/lib/require";
import { NextResponse } from "next/server";
import { firstInstituteId } from "@/lib/helpers";
import { getInstitute } from "@/lib/store";
import { DEFAULT_CURRENCY, normalizeCurrency } from "@/lib/currency";

export const dynamic = "force-dynamic";

function csv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

export async function GET(req: Request) {
  const session = await requireSession();
  const url = new URL(req.url);
  const type = url.searchParams.get("type") ?? "billing";
  const child = (url.searchParams.get("child") ?? "").toLowerCase();
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  const status = url.searchParams.get("status") ?? "";
  const instituteId = await firstInstituteId();
  let rows: Record<string, unknown>[] = [];
  let name = `${type}-export.csv`;

  // KID-2642: the owner profit view's exports. Owner-only on the server like
  // every profit-view surface — any other role gets a 403 and the attempt is
  // logged. Formats: CSV (default), PDF (`format=pdf`) and Excel
  // (`format=xlsx`, expense list only). The numbers come from the same
  // monthlySummary/listExpenses reads the on-screen view uses, so exports
  // always match what the owner sees.
  if (type === "profit" || type === "expenses") {
    const { isOwnerRole } = await import("@/lib/role");
    if (!isOwnerRole(session.role)) {
      console.error("KID-2642 refused an owner-only export by role:", session.role, session.email ?? "");
      return NextResponse.json(
        { error: { code: "forbidden", message: "Owner only." } },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!instituteId) {
      return NextResponse.json(
        { error: { code: "no_institute", message: "No daycare found." } },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    const format = url.searchParams.get("format") ?? "csv";
    const month = /^\d{4}-\d{2}$/.test(url.searchParams.get("month") ?? "") ? url.searchParams.get("month")! : "";
    const iid = String(instituteId);
    const center = await getInstitute(iid);
    const centerCurrency = normalizeCurrency(center?.default_currency, DEFAULT_CURRENCY);

    if (type === "profit") {
      const { monthlySummary, monthlyTrend } = await import("@/lib/expenses");
      const monthKey = month || (await (await import("@/lib/expenses")).currentMonthKey(iid));
      const summary = await monthlySummary(iid, monthKey);
      const trend = await monthlyTrend(iid, monthKey, 6);
      const money = (c: number) => (Number(c ?? 0) / 100).toFixed(2);
      rows = [
        ...summary.byBranch.map((b) => ({
          month: summary.month,
          scope: "branch",
          branch: b.branchName || "(unassigned)",
          collected_income: money(b.collectedIncomeCents),
          paid_expenses: money(b.paidExpensesCents),
          net_profit_cash_basis: money(b.netProfitCents),
          bills_due: money(b.billsDueCents),
          unpaid_fees: money(summary.unpaidFeesCents),
          currency: centerCurrency,
        })),
        {
          month: summary.month,
          scope: "consolidated",
          branch: "",
          collected_income: money(summary.collectedIncomeCents),
          paid_expenses: money(summary.paidExpensesCents),
          net_profit_cash_basis: money(summary.netProfitCents),
          bills_due: money(summary.billsDueCents),
          unpaid_fees: money(summary.unpaidFeesCents),
          currency: centerCurrency,
        },
        ...trend.map((p) => ({
          month: p.month,
          scope: "trend",
          branch: "",
          collected_income: money(p.collectedIncomeCents),
          paid_expenses: money(p.paidExpensesCents),
          net_profit_cash_basis: money(p.netProfitCents),
          bills_due: "",
          unpaid_fees: "",
          currency: centerCurrency,
        })),
      ];
      name = `profit-${monthKey}.csv`;
      if (format === "pdf") {
        const { renderSimplePdf } = await import("@/lib/pdf-lite");
        const lines = [
          { text: "Owner profit view (cash basis)", bold: true, size: 14 },
          { text: `${center?.name ?? ""} — ${monthKey} — ${centerCurrency}`, size: 10, gapBefore: 4 },
          { text: "", size: 6 },
          { text: "Collected income: " + money(summary.collectedIncomeCents) + " " + centerCurrency },
          { text: "Paid expenses: " + money(summary.paidExpensesCents) + " " + centerCurrency },
          { text: "NET PROFIT (cash basis): " + money(summary.netProfitCents) + " " + centerCurrency, bold: true },
          { text: "Unpaid fees (not collected): " + money(summary.unpaidFeesCents) + " " + centerCurrency },
          { text: "Bills due (approved, unpaid — outside profit): " + money(summary.billsDueCents) + " " + centerCurrency },
          { text: "", size: 8 },
          { text: "By branch", bold: true, size: 11 },
          ...summary.byBranch.map((b) => ({
            text: (b.branchName || "(unassigned)") + " — income " + money(b.collectedIncomeCents) +
              ", expenses " + money(b.paidExpensesCents) + ", profit " + money(b.netProfitCents) +
              ", bills due " + money(b.billsDueCents),
          })),
          { text: "", size: 8 },
          { text: "6-month trend", bold: true, size: 11 },
          ...trend.map((p) => ({
            text: p.month + " — income " + money(p.collectedIncomeCents) + ", expenses " +
              money(p.paidExpensesCents) + ", profit " + money(p.netProfitCents),
          })),
          { text: "", size: 8 },
          { text: "Largest expense categories", bold: true, size: 11 },
          ...summary.topCategories.map((c) => ({ text: c.name + " — " + money(c.cents) + " " + centerCurrency })),
        ];
        return new Response(renderSimplePdf(lines) as unknown as BodyInit, {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename="profit-${monthKey}.pdf"`,
          },
        });
      }
    } else {
      // Expense list — the same rows the ledger tab shows for the month.
      const { listExpenses } = await import("@/lib/expenses");
      const monthKey = month || (await (await import("@/lib/expenses")).currentMonthKey(iid));
      const expenses = await listExpenses(iid, { month: monthKey });
      rows = expenses.map((e) => ({
        date: String(e.expense_date ?? ""),
        branch: String(e.branch_name ?? ""),
        category: String(e.category_name ?? ""),
        kind: String(e.kind ?? "expense"),
        vendor: String(e.vendor ?? ""),
        amount: (Number(e.amount_cents ?? 0) / 100).toFixed(2),
        vat: (Number(e.vat_cents ?? 0) / 100).toFixed(2),
        paid_from: String(e.payment_method ?? ""),
        paid: Number(e.paid) ? "yes" : "no",
        status: String(e.status ?? ""),
        source: String(e.source ?? "manual"),
        receipt: e.receipt_ref ? "yes" : "no",
        note: String(e.note ?? ""),
        currency: String(e.currency ?? centerCurrency),
      }));
      name = `expenses-${monthKey}.csv`;
      if (format === "xlsx") {
        const { writeXlsx } = await import("@/lib/xlsx-write");
        const headers = rows.length ? Object.keys(rows[0]) : ["date"];
        const buffer = writeXlsx({
          name: "Expenses",
          columns: headers.map((h) => ({ header: h, width: 16 })),
          sampleRow: rows.length ? headers.map((h) => String(rows[0][h] ?? "")) : headers.map(() => ""),
          dataRows: rows.map((r) => headers.map((h) => String(r[h] ?? ""))),
        });
        return new Response(new Uint8Array(buffer) as unknown as BodyInit, {
          headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="expenses-${monthKey}.xlsx"`,
          },
        });
      }
      if (format === "pdf") {
        const { renderSimplePdf } = await import("@/lib/pdf-lite");
        const lines = [
          { text: "Expense list", bold: true, size: 14 },
          { text: `${center?.name ?? ""} — ${monthKey}`, size: 10, gapBefore: 4 },
          { text: "", size: 6 },
          ...expenses.map((e) => ({
            text: String(e.expense_date ?? "") + "  " + String(e.category_name ?? "") + "  " +
              String(e.vendor ?? "") + "  " + (Number(e.amount_cents ?? 0) / 100).toFixed(2) + " " +
              String(e.currency ?? centerCurrency) + "  " + String(e.status ?? ""),
          })),
        ];
        return new Response(renderSimplePdf(lines) as unknown as BodyInit, {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename="expenses-${monthKey}.pdf"`,
          },
        });
      }
    }
    // CSV falls through to the shared csv() writer below.
  }

  if (type === "billing") {
    // KID-489 item 1 (KID-490): blank currencies fall back to the center's
    // default currency instead of a hardcoded AED.
    const center = instituteId ? await getInstitute(instituteId) : undefined;
    const centerCurrency = normalizeCurrency(center?.default_currency, DEFAULT_CURRENCY);
    const { listInstituteBilling } = await import("@/lib/store");
    rows = ((await listInstituteBilling(instituteId)) as Record<string, unknown>[]).map((r) => ({
      reference: r.reference ?? r.id,
      child: `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim(),
      payer: r.payer_name ?? "",
      payer_phone: r.payer_phone ?? "",
      period: r.period ?? "",
      due_date: r.due_date ?? "",
      currency: r.currency ?? centerCurrency,
      status: r.status ?? "draft",
      discount: r.discount ?? "",
      total: r.amount ?? 0,
    }));
    if (child) rows = rows.filter((r) => String(r.child).toLowerCase().includes(child));
    if (status) rows = rows.filter((r) => String(r.status) === status);
    if (from) rows = rows.filter((r) => String(r.due_date ?? "") >= from);
    if (to) rows = rows.filter((r) => String(r.due_date ?? "") <= to);
    name = "billing-export.csv";
  } else if (type === "attendance") {
    const { attendanceOn, centerToday, getCenterSchedule } = await import("@/lib/store");
    const { zonedWallClock } = await import("@/lib/timezone");
    const { isIsoDate, shiftIsoDate } = await import("@/lib/report-dates");
    // KID-2437: the export default is the center-local day.
    const today = await centerToday(instituteId);
    const dayParam = url.searchParams.get("day") ?? "";
    // KID-2550: honor a chosen day, or a from/to range capped at 30 days,
    // instead of always exporting today.
    let days: string[];
    if (isIsoDate(dayParam)) {
      days = [String(dayParam)];
    } else if (isIsoDate(from) || isIsoDate(to)) {
      const end = isIsoDate(to) ? String(to) : isIsoDate(from) ? String(from) : today;
      const requestedStart = isIsoDate(from) ? String(from) : end;
      const earliest = shiftIsoDate(end, -29);
      const start = requestedStart > end ? end : requestedStart < earliest ? earliest : requestedStart;
      days = [];
      for (let d = start; d <= end && days.length < 30; d = shiftIsoDate(d, 1)) days.push(d);
    } else {
      days = [today];
    }
    // KID-2496: export timestamps on the center clock, not raw UTC.
    const timeZone = instituteId ? (await getCenterSchedule(instituteId)).timeZone : undefined;
    rows = [];
    // Scope checks: the export uses the same classroom-scoped read as the page.
    for (const day of days) {
      const dayRows = (await attendanceOn(instituteId, day, {
        accountId: session.accountId,
      })) as Record<string, unknown>[];
      rows.push(
        ...dayRows.map((r) => ({
          day,
          child: `${r.first_name} ${r.last_name}`,
          room: r.room_name ?? "",
          status: r.last_event ?? "absent",
          checked_in: timeZone ? zonedWallClock(r.checked_in_at, timeZone) : r.checked_in_at ?? "",
          checked_in_source: r.checked_in_source ?? "",
          checked_out: timeZone ? zonedWallClock(r.checked_out_at, timeZone) : r.checked_out_at ?? "",
          checked_out_source: r.checked_out_source ?? "",
        }))
      );
    }
    name =
      days.length === 1
        ? `attendance-${days[0]}.csv`
        : `attendance-${days[0]}-to-${days[days.length - 1]}.csv`;
  } else if (type === "children") {
    const gender = (url.searchParams.get("gender") ?? "").toLowerCase();
    const maxAge = Number(url.searchParams.get("maxAge") ?? "") || null;
    const child = (url.searchParams.get("child") ?? "").toLowerCase();
    const roomId = (url.searchParams.get("roomId") ?? "").toLowerCase();
    const enrolledFrom = url.searchParams.get("enrolledFrom") ?? "";
    const keepCols = (url.searchParams.get("cols") ?? "")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    const { listChildren } = await import("@/lib/store");
    let kids = ((await listChildren(instituteId, { accountId: session.accountId })) as Record<string, unknown>[]);
    if (child) kids = kids.filter((k) => `${k.first_name} ${k.last_name}`.toLowerCase().includes(child));
    if (gender) kids = kids.filter((k) => String((k as any).gender ?? "").toLowerCase() === gender);
    if (roomId) kids = kids.filter((k) => String((k as any).room_id ?? "").toLowerCase() === roomId);
    if (enrolledFrom) {
      kids = kids.filter((k) => {
        const ea = (k as any).enrolled_at ? String((k as any).enrolled_at).slice(0, 10) : "";
        return ea >= enrolledFrom;
      });
    }
    if (maxAge !== null) {
      kids = kids.filter((k) => {
        const dob = (k as any).dob as string | undefined;
        if (!dob) return false;
        const age = (Date.now() - new Date(dob).getTime()) / (365.25 * 24 * 3600 * 1000);
        return age < maxAge;
      });
    }
    const COL_FNS: Record<string, (k: any) => unknown> = {
      name: (k) => `${k.first_name} ${k.last_name}`.trim(),
      room: (k) => k.room_name ?? "",
      dob: (k) => k.dob ?? "",
      age: (k) => (k.dob ? Math.floor((Date.now() - new Date(k.dob).getTime()) / (365.25 * 24 * 3600 * 1000)) : ""),
      gender: (k) => k.gender ?? "",
      allergies: (k) => k.allergies ?? "",
    };
    const columns = keepCols.length > 0 ? keepCols.filter((c) => c in COL_FNS) : Object.keys(COL_FNS);
    rows = kids.map((k) => Object.fromEntries(columns.map((c) => [c, COL_FNS[c](k)])));
    name = "children-smart-list.csv";
  } else if (type === "staff-hours") {
    // KID-2484 item 7: the report center exports the same Expected vs Actual
    // staff-hours report the working-hours tab shows, for the chosen range.
    const { resolveTenantInstituteId } = await import("@/lib/tenant");
    const { isAdminRole } = await import("@/lib/role");
    const { staffIdForAccount } = await import("@/lib/auth");
    const { listStaff, listStaffSchedulesForStaffIds, staffStatusEventsBetween } =
      await import("@/lib/store");
    const { normalizeTimeZone, localDayBoundsUtc, zonedDateKey } =
      await import("@/lib/timezone");
    const { computeStaffHoursRows, decimalHours, resolveHoursFilter } =
      await import("@/lib/staff-hours");
    const staffHoursInstituteId = await resolveTenantInstituteId();
    const center = staffHoursInstituteId
      ? await getInstitute(staffHoursInstituteId)
      : undefined;
    const timeZone = normalizeTimeZone(center?.timezone);
    const today = zonedDateKey(new Date(), timeZone);
    const filter = resolveHoursFilter(
      { view: "range", from: from || today, to: to || today },
      today
    );
    const allStaff = staffHoursInstituteId
      ? await listStaff(staffHoursInstituteId)
      : [];
    // KID-2484: non-admin staff may only export their own working-hours row,
    // matching the working-hours tab's visibility rule.
    const myStaffId = isAdminRole(session.role)
      ? ""
      : String((await staffIdForAccount(session.accountId)) ?? "");
    const staff = isAdminRole(session.role)
      ? allStaff
      : allStaff.filter((s: any) => String(s.id) === myStaffId);
    const staffIds = staff.map((s: any) => String(s.id));
    const scheduleRows = await listStaffSchedulesForStaffIds(staffIds);
    const fromBounds = localDayBoundsUtc(filter.from, timeZone);
    const toBounds = localDayBoundsUtc(filter.to, timeZone);
    const statusRows = await staffStatusEventsBetween(
      staffIds,
      new Date(fromBounds.start.getTime() - 2 * 86_400_000),
      new Date(toBounds.end.getTime() + 86_400_000)
    );
    const schedulesByStaff: Record<string, any[]> = {};
    for (const row of scheduleRows) {
      const key = String(row.staff_id);
      (schedulesByStaff[key] ??= []).push(row);
    }
    const statusesByStaff: Record<string, any[]> = {};
    for (const row of statusRows) {
      const key = String(row.staff_id);
      (statusesByStaff[key] ??= []).push(row);
    }
    const computed = computeStaffHoursRows({
      staffIds,
      schedulesByStaff,
      statusesByStaff,
      days: filter.days,
      timeZone,
      now: new Date(),
      rangeEnd: toBounds.end,
      upcoming: filter.from > filter.today,
    });
    rows = computed.map((hours, index) => {
      const s: any = staff[index];
      return {
        staff: s.full_name ?? "",
        role: s.role ?? "",
        expected_hours: decimalHours(hours.expected),
        actual_hours: decimalHours(hours.actual.minutes),
        difference_hours: decimalHours(hours.delta.minutes),
        status: hours.delta.status,
        open_checkin: hours.actual.open ? "yes" : "no",
        missing_checkout: hours.actual.missingCheckout ? "yes" : "no",
        period_from: filter.from,
        period_to: filter.to,
      };
    });
    name =
      filter.from === filter.to
        ? `staff-hours-${filter.from}.csv`
        : `staff-hours-${filter.from}-to-${filter.to}.csv`;
  }

  return new Response(csv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
    },
  });
}
