import Link from "next/link";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { queryGet } from "@/lib/db";
import {
  listChildren,
  listRoomsScoped,
  listStaff,
  checkedInNow,
  recentReports,
  listContactRequests,
  runAutoCheckoutSweep,
  centerToday,
  listStaffSchedulesForDate,
  listClosingDays,
} from "@/lib/store";
import { i18nForAccount } from "@/lib/i18n-session";
import { isAdminRole } from "@/lib/role";
import { fmtDateFor, fmtTimeFor, tr } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
// KID-2568: the home-surface closure banner reads the same closing-day
// registry the check-in gate enforces.
import { closingCoversDate, closingDatesLabel, type ClosingDayLike } from "@/lib/closing-days";

export const dynamic = "force-dynamic";

export default async function PortalDashboard() {
  const session = await requireSession();
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const instituteId = await resolveTenantInstituteId();
  if (!instituteId) {
    return (
      <p className="muted">
        {tr(dict, "dashboard.noInstitute", { cmd: "pnpm db:init" })}
      </p>
    );
  }
  await recordToolUsage({ instituteId: String(instituteId ?? "") || null, accountId: session.accountId, toolKey: "dashboard", source: "portal", metadata: null });
  // KID-58: auto check-out sweep also fires when the portal loads so nobody
  // stays checked-in past closing +3h even if a scheduler never runs.
  await runAutoCheckoutSweep(instituteId);
  // KID-103: dashboard cards reflect only the account's assigned classrooms.
  const [children, rooms, staff, checkedIn] = await Promise.all([
    listChildren(instituteId, { accountId: session.accountId }),
    listRoomsScoped(instituteId, session.accountId),
    listStaff(instituteId),
    checkedInNow(instituteId, session.accountId),
  ]);
  const [consentCount, incidentCount] = await Promise.all([
    queryGet("SELECT COUNT(*) c FROM consent_request WHERE status='pending'"),
    queryGet("SELECT COUNT(*) c FROM incident_report WHERE acknowledged=0"),
  ]);
  const inquiries = await listContactRequests(5);
  const openConsents = ((consentCount as any)?.c as number) ?? 0;
  const openIncidents = ((incidentCount as any)?.c as number) ?? 0;
  const reports = await recentReports(instituteId, 1, session.accountId);
  const latestReport = reports[0];
  const today = await centerToday(instituteId);
  const staffToday = await listStaffSchedulesForDate(instituteId, today);

  // KID-2568: the closure banner for the affected scope — a daycare-wide
  // closing affects everyone; a classroom closing affects the viewer when a
  // visible child (their own, or one in an assigned classroom) sits in that
  // room. Children already carry room_id from listChildren.
  const allClosings = (await listClosingDays(instituteId)) as unknown as Record<string, unknown>[];
  const daycareName = String((await queryGet("SELECT name FROM institute WHERE id = ?", instituteId))?.name ?? "");
  const todayClosings = allClosings
    .map((c) => ({
      scope: String(c.scope ?? ""),
      roomId: c.room_id ? String(c.room_id) : null,
      roomName: c.room_name ? String(c.room_name) : null,
      startDate: String(c.start_date ?? ""),
      endDate: String(c.end_date ?? ""),
      title: c.title ? String(c.title) : null,
    }))
    .filter((c) => closingCoversDate(c as ClosingDayLike, today));
  const viewerRoomIds = new Set(children.map((c: any) => String(c.room_id ?? "")));
  const bannerClosings = todayClosings.filter(
    (c) =>
      c.scope === "daycare" ||
      (c.scope === "classroom" && viewerRoomIds.has(String(c.roomId ?? "")))
  );

  return (
    <div>
      <h1 className="title">{tr(dict, "dashboard.title")}</h1>
      {bannerClosings.length > 0 && (
        <div role="status" className="card" style={{ padding: "10px 12px", marginBottom: 16, borderLeft: "4px solid #b45309" }} dir="auto">
          {bannerClosings.map((c, i) => {
            const name =
              c.scope === "classroom"
                ? tr(dict, "feed.closingClassName", { room: c.roomName ?? "" })
                : daycareName;
            return (
              <p key={i} className="small" style={{ margin: 0, fontWeight: 600 }}>
                <bdi>{tr(dict, "feed.closingBody", { name, dates: closingDatesLabel(c.startDate, c.endDate) })}</bdi>
              </p>
            );
          })}
        </div>
      )}
      <div className="grid mb-4">
        <Link href="/portal/children" className="card" style={{ textDecoration: "none", color: "inherit" }}><div style={{ fontSize: 28, fontWeight: 800 }}>{children.length}</div><div className="muted">{tr(dict, "dashboard.children")}</div></Link>
        <Link href="/portal/attendance" className="card" style={{ textDecoration: "none", color: "inherit" }}><div style={{ fontSize: 28, fontWeight: 800 }}>{checkedIn.length}</div><div className="muted">{tr(dict, "dashboard.checkedInNow")}</div></Link>
        <Link href="/portal/staff" className="card" style={{ textDecoration: "none", color: "inherit" }}><div style={{ fontSize: 28, fontWeight: 800 }}>{staff.length}</div><div className="muted">{tr(dict, "dashboard.staff")}</div></Link>
        <Link href="/portal/rooms" className="card" style={{ textDecoration: "none", color: "inherit" }}><div style={{ fontSize: 28, fontWeight: 800 }}>{rooms.length}</div><div className="muted">{tr(dict, "dashboard.rooms")}</div></Link>
      </div>

      <div className="grid mb-4">
        <div className="card">
          <h3 className="subtitle">{tr(dict, "dashboard.checkedInRightNow")}</h3>
          {checkedIn.length === 0 ? (
            <p className="muted small">{tr(dict, "dashboard.noOneCheckedIn")}</p>
          ) : (
            checkedIn.map((c: any) => (
              <div className="list-item" key={c.id}>
                <Link href={`/portal/children/${c.id}`} style={{ fontWeight: 600 }}>
                  {c.first_name} {c.last_name}
                </Link>
                <span className="small muted">
                  {c.room_name ?? tr(dict, "dashboard.noRoom")} · {fmtTimeFor(locale, c.checked_in_at, timeZone)}
                </span>
              </div>
            ))
          )}
          <Link className="small mt-2" href="/portal/attendance">{tr(dict, "dashboard.viewFullAttendance")} →</Link>
        </div>
        <div className="card">
          <h3 className="subtitle">{tr(dict, "dashboard.staffOnDuty")}</h3>
          {staffToday.length === 0 ? (
            <p className="muted small">{tr(dict, "dashboard.noStaffScheduled")}</p>
          ) : (
            staffToday.map((s: any) => (
              <div className="list-item" key={s.id}>
                <span className="small">
                  <strong>{s.full_name}</strong> · {s.start_time}–{s.end_time}
                </span>
                <span className="small muted">
                  {Array.isArray(s.room_names) && s.room_names.length > 0
                    ? s.room_names.join(", ")
                    : tr(dict, "dashboard.noRoom")}
                </span>
              </div>
            ))
          )}
          {isAdminRole(session.role) && (
            <Link className="small mt-2" href="/portal/staff/schedule">{tr(dict, "dashboard.viewStaffSchedule")} →</Link>
          )}
        </div>
      </div>

      <div className="grid mb-4">
        <Link href="/portal/consents" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <h3 className="subtitle">{tr(dict, "dashboard.pendingConsents")}</h3>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{openConsents}</div>
          <span className="small mt-2" style={{ fontWeight: 600 }}>{tr(dict, "dashboard.openConsents")} →</span>
        </Link>
        <Link href="/portal/incidents" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <h3 className="subtitle">{tr(dict, "dashboard.incidentsToAcknowledge")}</h3>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{openIncidents}</div>
          <span className="small mt-2" style={{ fontWeight: 600 }}>{tr(dict, "dashboard.openIncidents")} →</span>
        </Link>
        <Link href="/portal/report-center#filtered" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <h3 className="subtitle">{tr(dict, "dashboard.latestDailyReport")}</h3>
          {latestReport ? (
            <p className="small mt-1">
              <strong>{latestReport.first_name} {latestReport.last_name}</strong> —{" "}
              {fmtDateFor(locale, latestReport.report_date, timeZone)}
            </p>
          ) : (
            <p className="muted small mt-1">{tr(dict, "dashboard.noneYetToday")}</p>
          )}
          <span className="small mt-2" style={{ fontWeight: 600 }}>{tr(dict, "dashboard.openReports")} →</span>
        </Link>
      </div>

      <div className="grid mb-4">
        <div className="card">
          <h3 className="subtitle">{tr(dict, "dashboard.demoInquiries")}</h3>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{inquiries.length}</div>
          <p className="muted small mt-1">{tr(dict, "dashboard.newestSubmissions")}</p>
          <Link className="small mt-2" href="/portal/forms?view=inquiries">{tr(dict, "dashboard.openInquiries")} →</Link>
        </div>
      </div>
    </div>
  );
}
