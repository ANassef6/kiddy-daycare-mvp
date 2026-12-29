import Link from "next/link";
import AcknowledgeIncidentButton from "@/components/AcknowledgeIncidentButton";
import { storageSrcFor, signedUrlsForRefs } from "@/lib/storage";
import { parseObservationAttachments } from "@/lib/observation-attachments";
import ObservationAttachments from "@/components/ObservationAttachments";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/require";
import {
  getChild,
  listContacts,
  listRooms,
  reportFor,
  incidentsForChild,
  todayStatus,
  statusesForChild,
  observationsForChild,
  listChildBilling,
  listMedia,
  listConsents,
  isChildInScope,
  getInstitute,
  attendanceHistoryForChild,
} from "@/lib/store";
import { DEFAULT_CURRENCY, normalizeCurrency } from "@/lib/currency";
import {
  updateChildDetailsAction,
  addContactAction,
  createIncidentAction,
  uploadPhotoAction,
  removeChildPhotoAction,
} from "@/lib/actions";
import Avatar from "@/components/Avatar";
import ExpandableText from "@/components/ExpandableText";
import ContactInviteActions from "@/components/ContactInviteActions";
import InviteQrImage from "@/components/InviteQrImage";
import { contactInviteState } from "@/lib/contact-invite-state";
import { parentInviteQr, inviteQrImgSrc, type ParentInviteQr } from "@/lib/invite-qr";
import RelationshipSelect from "@/components/RelationshipSelect";
import MediaDownloadAll from "@/components/MediaDownloadAll";
import { getBranding } from "@/lib/theme";
import { firstInstituteId, cap } from "@/lib/helpers";
import ChildProfileTabs from "@/components/ChildProfileTabs";
import DailyReportDateNav from "@/components/DailyReportDateNav";
import DailyReportForm from "@/components/DailyReportForm";
import AttendanceHistoryList from "@/components/AttendanceHistoryList";
import Attribution from "@/components/Attribution";
import { curriculumTree, ensureCurriculumSeeded } from "@/lib/curriculum";
import ObservationModalTrigger from "@/components/ObservationModalTrigger";
import MediaUploadForm from "@/components/MediaUploadForm";
import ChildStatusLog from "@/components/ChildStatusLog";
import { mediaUploadLabels } from "@/lib/media-i18n";
import { MAX_PHOTO_UPLOAD_BYTES } from "@/lib/media-limits";
import { queryGet, type Row } from "@/lib/db";
import { CONTACT_RELATIONSHIP_LABELS } from "@/lib/contact-relationship";
import { i18nForAccount } from "@/lib/i18n-session";
import { configuredReportDate, todayIso } from "@/lib/report-dates";
import { fmtDateFor, fmtDateTimeFor, tr, type Locale } from "@/lib/i18n";
import { zonedDateKey } from "@/lib/timezone";
import { isAdminRole } from "@/lib/role";
import { canDeleteAttendanceRecord } from "@/lib/attendance-permissions";

export const dynamic = "force-dynamic";

const MOODS = ["happy", "okay", "fussy", "tired"] as const;

export default async function PortalChildPage(
  props: {
    params: Promise<{ id: string }>;
    // KID-180: the Add-contact action lands back here with the family tab +
    // the invite outcome, so the view the staff was working in survives submit.
    searchParams: Promise<{ tab?: string; date?: string; error?: string; invite?: string; email?: string; activationUrl?: string; inviteDetail?: string; parent?: string; deleted?: string; histDeleted?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const session = await requireSession();
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  // KID-2413 bug 7: the incident form refuses an empty description server-side.
  const incidentDescriptionError = searchParams.error === "incidentDescription";
  const child = await getChild(params.id);
  if (!child) notFound();
  // KID-103: direct URLs to out-of-scope children are hidden.
  const iid = await firstInstituteId();
  if (iid && !(await isChildInScope(iid, session.accountId, String(child.id)))) {
    notFound();
  }
  // KID-1328 defense-in-depth: even if a future scope helper regresses, the
  // rendered record itself must belong to the request tenant — never render
  // another institute's child.
  if (iid && String(child.institute_id ?? "") !== iid) {
    notFound();
  }

  // KID-472 item 4 / KID-2553: `?date=` (validated — anything malformed falls
  // back to today) is the single day selector for the whole tab. The daily
  // report, status log and check-in/out history all read this day, so the page
  // has no competing date controls.
  const today = todayIso();
  const reportDate = configuredReportDate(searchParams.date, today);
  const [report, contacts, incidents, status, dayStatuses, observations, billing, media, consents, rooms, attendanceHistory] =
    await Promise.all([
      reportFor(child.id, reportDate),
      listContacts(child.id),
      incidentsForChild(child.id),
      todayStatus(child.id),
      statusesForChild(child.id, reportDate, 30, timeZone),
      observationsForChild(child.id),
      listChildBilling(child.id),
      iid ? listMedia(iid, child.id) : Promise.resolve([]),
      iid ? listConsents(iid) : Promise.resolve([]),
      iid ? listRooms(iid) : Promise.resolve([]),
      attendanceHistoryForChild(child.id, { from: reportDate, to: reportDate }),
    ]);
  const meal = safeJson(report?.meal);
  const branding = await getBranding();
  // KID-489 item 1 (KID-490): the invoice tab's display fallback follows the
  // center's default currency; each invoice row keeps its stored currency.
  const center = iid ? await getInstitute(iid) : undefined;
  const centerCurrency = normalizeCurrency(center?.default_currency, DEFAULT_CURRENCY);
  // KID-113: batched unactivated-state lookup for every contact email (one
  // query, no N+1) so the family tab can show "Resend activation" next to
  // the role for pending accounts only.
  // KID-115: batched pending-invite lookup (one query) so contacts with no
  // login account yet still get a "Resend invite" affordance — the GoTrue
  // button above correctly stays hidden for them, which left admins with no
  // resend path on this page at all.
  const { activationByEmails } = await import("@/lib/activation");
  const { pendingInviteByEmails } = await import("@/lib/invite-email");
  // Either lookup failing must never 500 the whole page (production hides
  // the cause behind a digest) — degrade to no affordance and log loudly.
  const [activation, pendingInvites] = await Promise.all([
    activationByEmails((contacts as any[]).map((c: any) => c.email)).catch(
      (err): Map<string, { email: string; unactivated: boolean }> => {
        console.error(`KID-115 child ${child.id}: activation lookup failed:`, err);
        return new Map();
      }
    ),
    pendingInviteByEmails((contacts as any[]).map((c: any) => c.email)).catch(
      (err): Map<string, any> => {
        console.error(`KID-115 child ${child.id}: pending-invite lookup failed:`, err);
        return new Map();
      }
    ),
  ]);
  try {
    await ensureCurriculumSeeded();
  } catch {}
  // KID-2646: a scannable QR invite per pending-invite contact. The deep link
  // is the same activation URL the email fallback carries; a QR failure
  // degrades to "no QR block" and must never 500 the profile page.
  const inviteQrByEmail = new Map<string, ParentInviteQr>();
  for (const [email, invite] of pendingInvites) {
    const contactName = String(
      (contacts as any[]).find((c) => String(c?.email ?? "").trim().toLowerCase() === email)?.full_name ?? ""
    ).trim();
    const qr = await parentInviteQr(invite as Row, "", contactName ? { name: contactName } : undefined).catch(
      (err): ParentInviteQr | null => {
        console.error(`KID-2646 child ${child.id}: QR invite for ${email} failed:`, err);
        return null;
      }
    );
    if (qr) inviteQrByEmail.set(email, qr);
  }
  let areas: any[] = [];
  try {
    areas = await curriculumTree();
  } catch {
    areas = [];
  }

  const me = await queryGet("SELECT full_name, email FROM account WHERE id = ?", session.accountId);
  const byName = String(me?.full_name ?? me?.email ?? session.accountId);
  // KID-2618: sign observation attachment REFs for the learning tab.
  const observationAttachments = new Map(
    (observations as any[]).map((o) => [String(o.id), parseObservationAttachments(o.attachments)])
  );
  const observationAttachmentSrcs = await signedUrlsForRefs(
    Array.from(observationAttachments.values()).flat().map((a) => a.ref)
  );

  const tabs = [
    {
      id: "daily",
      label:
        reportDate === today
          ? t("profile.todaysDailyReport")
          : t("profile.dailyReportForDate", { date: fmtDateFor(locale, reportDate, timeZone) }),
      node: dailyReportTab(
        child,
        report,
        today,
        dayStatuses,
        dict,
        reportDate,
        locale,
        timeZone,
        session.role,
        session.accountId,
        attendanceHistory
      ),
    },
    {
      id: "about",
      label: t("profile.about", { name: child.first_name }),
      node: aboutTab(child, status, rooms, dict, locale, timeZone),
    },
    {
      id: "family",
      label: t("profile.pickupAndFamilyContacts"),
      node: contactsTab(child, contacts, dict, activation, pendingInvites, inviteQrByEmail),
    },
    {
      id: "media",
      label: t("profile.media", { count: media.length }),
      node: await mediaTab(media, dict),
    },
    {
      id: "documents",
      label: t("profile.signedDocuments"),
      node: documentsTab(consents, dict, locale, timeZone),
    },
    {
      id: "schedules",
      label: `${t("profile.schedules")} (${t("profile.beta")})`,
      node: schedulesTab(child, dict),
    },
    {
      id: "invoices",
      label: t("profile.invoices"),
      node: invoicesTab(child, billing, dict, centerCurrency),
    },
    {
      id: "learning",
      label: t("profile.learningHistory"),
      node: learningTab(
        child,
        areas,
        observations,
        byName,
        dict,
        locale,
        timeZone,
        observationAttachments,
        observationAttachmentSrcs
      ),
    },
    {
      id: "incident",
      label: t("profile.incidentsAndAccidents"),
      node: incidentsTab(child, incidents, dict, locale, timeZone, searchParams.error === "incident-description"),
    },
  ];

  // KID-180: only a tab id the profile actually offers may be preselected —
  // anything else falls back to the default first tab.
  const requestedTab = String(searchParams.tab ?? "").trim();
  const initialTab = tabs.some((t) => t.id === requestedTab) ? requestedTab : undefined;
  // KID-180: invite outcome of the Add-contact auto-send (and future paths).
  const inviteStatus = String(searchParams.invite ?? "").trim();
  const inviteEmail = String(searchParams.email ?? "").trim();
  const inviteActivationUrl = String(searchParams.activationUrl ?? "").trim();
  // KID-2646: the email-fallback banner gets the same link as a QR so the
  // admin can hand the parent their phone instead of retyping the URL.
  const bannerQrImg =
    inviteActivationUrl &&
    (inviteStatus === "pending" || (inviteStatus && inviteStatus !== "sent" && inviteStatus !== "activated"))
      ? await inviteQrImgSrc(inviteActivationUrl)
      : null;
  const inviteDetail = String(searchParams.inviteDetail ?? "").trim();
  const relationshipError = searchParams.error === "relationship";
  // KID-2454: the status-log guard rejected a duplicate sleep state or an
  // accidental double-tap; say why instead of dropping the submit silently.
  // KID-2549: a checked-out child is refused too, and a refused delete says so.
  const statusError =
    searchParams.error === "sleep_state"
      ? "profile.statusSleepStateError"
      : searchParams.error === "duplicate"
        ? "profile.statusDuplicateError"
        : searchParams.error === "no_sleep"
          ? "profile.statusNoSleepError"
          : searchParams.error === "not_checked_in"
            ? "profile.statusNotCheckedInError"
            : searchParams.error === "checked_out"
              ? "profile.statusCheckedOutError"
              : searchParams.error === "delete_forbidden"
                ? "profile.statusDeleteForbiddenError"
                : searchParams.error === "attendance_delete_forbidden"
                  ? "attendance.deleteForbiddenError"
                  : searchParams.error === "attendance_delete_dependent"
                    ? "attendance.deleteDependentError"
                    : null;
  const statusDeleted = searchParams.deleted === "1";
  // KID-2553: an attendance delete reports its own outcome so the banner does
  // not call a check-in/out row a status entry.
  const attendanceDeleted = searchParams.histDeleted === "1";
  // KID-2450: server-side photo cap refusal (old clients / direct posts).
  const photoError = searchParams.error === "photoType" || searchParams.error === "photoSize";
  // KID-2482: update refused because no classroom was selected.
  const classroomError = searchParams.error === "classroom";
  // KID-733: the Add-a-child flow reports its parent-login outcome here
  // (created = fresh login, linked = the guardian email already had a parent
  // account and it was connected to this child) — the same banner the children
  // list shows, so the message follows the enrollment back to its child.
  const loginOutcome = String(searchParams.parent ?? "").trim();
  const loginOutcomeEmail = String(searchParams.email ?? "").trim();

  return (
    <div>
      {loginOutcome && (
        <div
          role="status"
          className="card mt-3"
          style={{ borderLeft: `4px solid ${loginOutcome === "created" || loginOutcome === "linked" ? "#047857" : "#b91c1c"}` }}
        >
          <div className="small">
            <p style={{ margin: "0 0 4px" }}>
              <strong>{t("children.parentLoginCreated")}</strong>
            </p>
            {loginOutcome === "linked" && (
              <p style={{ margin: "0 0 4px" }} className="muted">
                {t("children.parentLoginLinked")}
              </p>
            )}
            <p style={{ margin: 0 }} className="muted">
              {t("children.parentLoginCreatedHint")}
              {loginOutcomeEmail ? <> — <strong>{loginOutcomeEmail}</strong></> : null}
            </p>
          </div>
        </div>
      )}
      {classroomError && (
        <div
          role="alert"
          className="card mt-3"
          style={{ borderLeft: "4px solid #b91c1c" }}
        >
          <p className="small" style={{ margin: 0 }}>
            {t("childrenAdd.classroomRequiredError")}
          </p>
        </div>
      )}
      {relationshipError && (
        <div
          role="alert"
          className="card mt-3"
          style={{ borderLeft: "4px solid #b91c1c" }}
        >
          <p className="small" style={{ margin: 0 }}>
            {t("profile.contactRelationshipInvalid")}
          </p>
        </div>
      )}
      {statusError && (
        <div
          role="alert"
          className="card mt-3"
          style={{ borderLeft: "4px solid #b91c1c" }}
        >
          <p className="small" style={{ margin: 0 }}>
            {t(statusError)}
          </p>
        </div>
      )}
      {statusDeleted && (
        <div role="status" className="card mt-3" style={{ borderLeft: "4px solid #047857" }}>
          <p className="small" style={{ margin: 0 }}>{t("profile.statusDeleted")}</p>
        </div>
      )}
      {attendanceDeleted && (
        <div role="status" className="card mt-3" style={{ borderLeft: "4px solid #047857" }}>
          <p className="small" style={{ margin: 0 }}>{t("attendance.historyDeleted")}</p>
        </div>
      )}
      {photoError && (
        <div role="alert" className="card mt-3" style={{ borderLeft: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>{t("profile.photoError")}</p>
        </div>
      )}
      {inviteStatus && (
        <div
          role="status"
          className="card mt-3"
          style={{
            borderLeft: `4px solid ${
              inviteStatus === "sent" || inviteStatus === "activated"
                ? "#047857"
                : inviteStatus === "pending"
                  ? "#b45309"
                  : "#b91c1c"
            }`,
          }}
        >
          {inviteStatus === "sent" && (
            <p className="small" style={{ margin: 0 }}>
              {t("profile.contactInviteBannerSent", { email: inviteEmail })}
            </p>
          )}
          {inviteStatus === "activated" && (
            <p className="small" style={{ margin: 0 }}>
              {t("profile.contactInviteBannerActivated", { email: inviteEmail })}
            </p>
          )}
          {inviteStatus === "pending" && (
            <div className="small">
              <p style={{ margin: "0 0 8px" }}>
                {t("profile.contactInviteBannerPending", { email: inviteEmail })}
              </p>
              {inviteActivationUrl && (
                <p style={{ margin: "0 0 8px", overflowWrap: "anywhere" }}>
                  <a href={inviteActivationUrl}>{inviteActivationUrl}</a>
                </p>
              )}
              {bannerQrImg && (
                <InviteQrImage
                  src={bannerQrImg}
                  testId="invite-banner-qr"
                  alt={t("profile.contactInviteQrShow")}
                  style={{ marginBottom: 8 }}
                />
              )}
              {inviteDetail && <p className="muted" style={{ margin: 0 }}>{inviteDetail}</p>}
            </div>
          )}
          {inviteStatus !== "sent" && inviteStatus !== "pending" && inviteStatus !== "activated" && (
            <div className="small">
              <p style={{ margin: "0 0 8px" }}>{t("profile.contactInviteBannerFailed")}</p>
              {inviteActivationUrl && (
                <p style={{ margin: "0 0 8px", overflowWrap: "anywhere" }}>
                  <a href={inviteActivationUrl}>{inviteActivationUrl}</a>
                </p>
              )}
              {bannerQrImg && (
                <InviteQrImage
                  src={bannerQrImg}
                  testId="invite-banner-qr"
                  alt={t("profile.contactInviteQrShow")}
                  style={{ marginBottom: 8 }}
                />
              )}
              {inviteDetail && <p className="muted" style={{ margin: 0 }}>{inviteDetail}</p>}
            </div>
          )}
        </div>
      )}
      <Link className="small muted" href="/portal/children">← {t("profile.backToChildren")}</Link>
      <div className="row" style={{ alignItems: "center", gap: 14, marginTop: 8 }}>
        <Avatar src={await storageSrcFor(child.photo_url)} name={`${child.first_name} ${child.last_name}`} size={56} color={branding.primaryColor} />
        <div style={{ flex: 1 }}>
          <h1 className="title mt-1" style={{ marginBottom: 0 }}>{child.first_name} {child.last_name}</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            {t("profile.room", { room: child.room_name ?? "—" })} · {child.dob ? t("profile.dob", { date: fmtDateFor(locale, child.dob, timeZone) }) : ""}{child.gender ? ` · ${cap(child.gender)}` : ""} · {t("profile.today")}{" "}
            {status.lastEvent ? cap(status.lastEvent.type) : t("profile.notReportedYet")}
          </p>
        </div>
        <MediaUploadForm
          action={uploadPhotoAction}
          maxImageBytes={MAX_PHOTO_UPLOAD_BYTES}
          labels={mediaUploadLabels(dict)}
          style={{ display: "flex", gap: 8, alignItems: "center" }}
          directUpload={{ purpose: "photo", entityType: "child", entityId: child.id as string }}
        >
          <input type="hidden" name="entityType" value="child" />
          <input type="hidden" name="entityId" value={child.id as string} />
          <input type="file" name="file" accept="image/*" required id={`photo-${child.id}`} style={{ display: "none" }} />
          <label htmlFor={`photo-${child.id}`} className="btn btn-ghost" style={{ cursor: "pointer", fontSize: 13 }}>{child.photo_url ? t("profile.changePhoto") : t("profile.addPhoto")}</label>
          <button className="btn btn-primary" type="submit" style={{ fontSize: 13 }}>{t("profile.save")}</button>
        </MediaUploadForm>
        {child.photo_url ? (
          <form action={removeChildPhotoAction}>
            <input type="hidden" name="childId" value={child.id as string} />
            <button className="btn btn-ghost" type="submit" style={{ fontSize: 13 }}>{t("profile.removePhoto")}</button>
          </form>
        ) : null}
        <Link href={`/portal/children/${child.id}/development`} className="btn btn-ghost" style={{ fontSize: 13 }}>{t("profile.development")}</Link>
      </div>
      <div style={{ marginTop: 18 }}>
        <ChildProfileTabs tabs={tabs} initialTab={initialTab} />
      </div>
    </div>
  );
}

function dailyReportTab(
  child: any,
  report: any,
  today: string,
  dayStatuses: any[],
  dict: any,
  reportDate: string,
  locale: any,
  timeZone: string,
  viewerRole: string,
  viewerAccountId: string,
  attendanceHistory: any[]
) {
  const meal = safeJson(report?.meal);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  // KID-2549: owner/admin may remove any entry; a teacher may remove only their
  // own entries from the current center-local day. The server action repeats
  // this check, so the affordance is only a hint.
  const centerToday = zonedDateKey(new Date(), timeZone);
  const canDeleteEntry = (s: any) =>
    isAdminRole(viewerRole) ||
    (viewerRole === "staff" &&
      String(s.recorded_by_account_id ?? "") === viewerAccountId &&
      zonedDateKey(new Date(String(s.recorded_at)), timeZone) === centerToday);
  // KID-2553: attendance rows use the same ladder plus a manual-source
  // restriction, shared with the server action through one helper.
  // KID-2549 follow-up (founder review): an "in" with a newer "out" on the
  // same day cannot be removed, because that would leave an orphan check-out.
  // The history is newest first, so a newer "out" is any "out" earlier in the
  // array. The server action repeats this so a raw POST is refused too.
  const canDeleteAttendance = (e: any, index: number) =>
    canDeleteAttendanceRecord({
      role: viewerRole,
      accountId: viewerAccountId,
      record: e,
      centerToday,
      timeZone,
    }) &&
    !(
      String(e.type) === "in" &&
      attendanceHistory.slice(0, index).some((later: any) => String(later.type) === "out")
    );
  const attendanceHistoryView = attendanceHistory.map((e: any, index: number) => {
    const source = String(e.source ?? "");
    return {
      id: String(e.id),
      type: String(e.type) === "in" ? ("in" as const) : ("out" as const),
      timeLabel: fmtDateTimeFor(locale, e.recorded_at, timeZone),
      sourceLabel:
        source === "bus"
          ? t("attendance.historySourceBus")
          : source === "auto_end_of_day"
            ? t("attendance.historySourceAuto")
            : t("attendance.historySourceManual"),
      sourceBus: source === "bus",
      edited: Number(e.is_edit) === 1,
      byName: String(e.recorded_by_name ?? "—"),
      canDelete: canDeleteAttendance(e, index),
    };
  });
  const statusEntries = dayStatuses.map((s: any) => ({
    id: String(s.id),
    kind: String(s.kind),
    value: String(s.value),
    note: s.note == null ? null : String(s.note),
    recorded_by_name: s.recorded_by_name == null ? null : String(s.recorded_by_name),
    recorded_at: String(s.recorded_at),
    canDelete: canDeleteEntry(s),
  }));
  return (
    <div>
      <DailyReportDateNav
        basePath={`/portal/children/${child.id}`}
        tab="daily"
        date={reportDate}
        today={today}
        formId="daily-report-form"
        labels={{
          prev: t("profile.reportPrevDay"),
          next: t("profile.reportNextDay"),
          today: t("profile.reportTodayChip"),
          pickDate: t("profile.reportPickDate"),
          unsaved: t("profile.unsavedConfirm"),
        }}
      />
      <div className="card mb-4">
        <h3 className="subtitle">
          {reportDate === today
            ? t("profile.todaysDailyReport")
            : t("profile.dailyReportForDate", { date: fmtDateFor(locale, reportDate, timeZone) })}
        </h3>
        {report?.saved_by_name && (
          <p className="small muted" style={{ marginTop: -4 }}>
            {t("profile.lastSavedBy")} <strong>{report.saved_by_name}</strong>
            {report?.saved_at ? ` · ${fmtDateTimeFor(locale, report.saved_at, timeZone)}` : ""}
          </p>
        )}
        <Attribution
          locale={locale}
          timeZone={timeZone}
          createdBy={report?.created_by_name ?? null}
          createdAt={report?.created_at ?? null}
          updatedBy={report?.updated_by_name ?? null}
          updatedAt={report?.updated_at ?? null}
        />
        <DailyReportForm
          childId={String(child.id)}
          reportDate={reportDate}
          dict={dict}
          moods={MOODS.map((m) => ({ value: m, label: mo(t, m) }))}
          initial={{
            summary: String(report?.summary ?? ""),
            mood: String(report?.mood ?? ""),
            sleep: String(report?.sleep ?? ""),
            diaper: String(report?.diaper ?? ""),
            breakfast: String(meal?.breakfast ?? ""),
            lunch: String(meal?.lunch ?? ""),
            snack: String(meal?.snack ?? ""),
            observation: String(report?.observation ?? ""),
            note: String(report?.note ?? ""),
            sick: !!report?.sick,
          }}
          labels={{
            summary: t("profile.summary"),
            mood: t("profile.mood"),
            sleep: t("profile.sleep"),
            diaper: t("profile.diaper"),
            breakfast: t("child.breakfast"),
            lunch: t("child.lunch"),
            snack: t("child.snack"),
            observation: t("profile.observation"),
            note: t("profile.note"),
            markAsSick: t("profile.markAsSick"),
            saveReport: t("profile.saveReport"),
          }}
        />
      </div>

      <div className="card mb-4">
        <ChildStatusLog
          childId={String(child.id)}
          statusDate={reportDate}
          initialEntries={statusEntries}
          dict={dict}
          locale={locale}
          timeZone={timeZone}
        />
      </div>

      <div className="card mb-4">
        <h3 className="subtitle">
          {t("attendance.historyForDate", { date: fmtDateFor(locale, reportDate, timeZone) })}
        </h3>
        <p className="small muted">{t("attendance.historyHint")}</p>

        <AttendanceHistoryList
          childId={String(child.id)}
          reportDate={reportDate}
          rows={attendanceHistoryView}
          dict={dict}
          emptyLabel={t("attendance.historyEmpty")}
        />
      </div>
    </div>
  );
}

function aboutTab(child: any, status: any, rooms: any[], dict: any, locale: Locale, timeZone: string) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const rows: [string, string][] = [
    [t("profile.fullName"), `${child.first_name} ${child.last_name}`],
    [t("profile.dateOfBirth"), child.dob ? fmtDateFor(locale, child.dob, timeZone) : "—"],
    [t("profile.gender"), child.gender ? cap(child.gender) : "—"],
    [t("common.room"), child.room_name ?? "—"],
    [t("profile.enrolled"), child.enrolled_at ? fmtDateFor(locale, child.enrolled_at, timeZone) : "—"],
    [t("profile.status"), child.status ? cap(String(child.status).replace("_", " ")) : t("profile.active")],
    [t("profile.lastDate"), child.last_date ? fmtDateFor(locale, child.last_date, timeZone) : "—"],
    [t("profile.checkInToday"), status.lastEvent ? cap(status.lastEvent.type) : t("profile.notYet")],
  ];
  return (
    <div className="grid">
      <div className="card">
        <h3 className="subtitle">{t("profile.about", { name: child.first_name })}</h3>
        <table className="table">
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <td className="muted" style={{ width: 180 }}>{k}</td>
                <td><strong>{v}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
        <Link className="btn btn-ghost small mt-3" href={`/portal/children/${child.id}/development`}>{t("profile.learningHistory")} →</Link>
      </div>
      <div className="card">
        <h3 className="subtitle">{t("profile.editDetails")}</h3>
        <form action={updateChildDetailsAction}>
          <input type="hidden" name="childId" value={child.id as string} />
          <div className="row">
            <div className="col field"><label className="label">{t("profile.firstName")}</label><input className="input" name="firstName" defaultValue={String(child.first_name ?? "")} required /></div>
            <div className="col field"><label className="label">{t("profile.lastName")}</label><input className="input" name="lastName" defaultValue={String(child.last_name ?? "")} required /></div>
          </div>
          <div className="row">
            <div className="col field"><label className="label">{t("profile.dateOfBirth")}</label><input className="input" name="dob" type="date" defaultValue={child.dob ? String(child.dob).slice(0, 10) : ""} /></div>
            <div className="col field"><label className="label">{t("profile.gender")}</label>
              <select className="select" name="gender" defaultValue={String(child.gender ?? "")}>
                <option value="">—</option>
                <option value="male">{t("profile.male")}</option>
                <option value="female">{t("profile.female")}</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label className="label">{t("common.room")} <span style={{ color: "#b91c1c" }}>*</span></label>
            <select className="select" name="roomId" required defaultValue={String(child.room_id ?? "")}>
              <option value="" disabled>{t("childrenAdd.selectOption")}</option>
              {(rooms as any[]).map((r: any) => (
                <option key={r.id} value={String(r.id)}>{r.name}</option>
              ))}
            </select>
          </div>
          <div className="row">
            <div className="col field">
              <label className="label">{t("profile.status")}</label>
              <select className="select" name="status" defaultValue={String(child.status ?? "active")}>
                <option value="active">{t("profile.active")}</option>
                <option value="on_hold">{t("profile.onHold")}</option>
                <option value="pending">{t("profile.pending")}</option>
                <option value="withdrawn">{t("profile.withdrawn")}</option>
              </select>
            </div>
            <div className="col field">
              <label className="label">{t("profile.lastDate")}</label>
              <input className="input" name="lastDate" type="date" defaultValue={child.last_date ? String(child.last_date).slice(0, 10) : ""} />
            </div>
          </div>
          <p className="small muted">{t("profile.lastDateHint")}</p>
          <button className="btn btn-primary" type="submit">{t("profile.saveChanges")}</button>
        </form>
      </div>
    </div>
  );
}

function contactsTab(child: any, contacts: any[], dict: any, activation?: Map<string, { email: string; unactivated: boolean }>, pendingInvites?: Map<string, any>, inviteQrByEmail?: Map<string, ParentInviteQr>) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  return (
    <div className="grid">
      <div className="card">
        <h3 className="subtitle">{t("profile.pickupAndFamilyContacts")}</h3>
        {contacts.length === 0 ? <p className="muted small">{t("profile.noneContact")}</p> : null}
        {contacts.map((c: any) => {
          // KID-171 (D1): one resolver decides the state from account presence
          // and confirmation. The old inline test (`!showActivation &&
          // !inviteId && validEmail`) could not tell "no account" from "account
          // confirmed", so an activated parent fell through to "Send invite".
          const email = String(c?.email ?? "").trim();
          const state = contactInviteState({
            email,
            account: activation?.get(email.toLowerCase()),
            pendingInviteId: pendingInviteIdForContact(c, pendingInvites),
          });
          // KID-2646: contacts with a pending invite get the scannable QR of
          // the same deep link — show on screen or print for walk-in parents.
          const qr = state.kind === "resend_invite" ? inviteQrByEmail?.get(email.toLowerCase()) ?? null : null;
          return (
          <div className="list-item" key={c.id}>
            <div className="small"><strong>{c.full_name}</strong> ({contactRoleLabel(c.relationship)})<br /><span className="muted">{c.phone}</span>{c.email ? <><br /><span className="muted">{c.email}</span></> : null}<ContactInviteActions state={state} childId={String(child.id)} relationship={String(c.relationship ?? "parent")} activatedLabel={t("profile.contactActivated")} qr={qr} qrLabels={{ show: t("profile.contactInviteQrShow"), hint: t("profile.contactInviteQrHint"), code: t("profile.contactInviteQrCode") }} /></div>
            <div>{c.is_pickup && <span className="badge">{t("child.pickup")}</span>}{c.is_emergency && <span className="badge badge-red">{t("child.emergency")}</span>}</div>
          </div>
          );
        })}
      </div>
      <div className="card">
        <h3 className="subtitle">{t("profile.addContact")}</h3>
        <form action={addContactAction}>
          <input type="hidden" name="childId" value={child.id as string} />
          <div className="field"><label className="label">{t("profile.fullName")}</label><input className="input" name="fullName" required /></div>
          <div className="field"><label className="label">{t("profile.relationship")}</label><RelationshipSelect name="relationship" labels={{ parent: t("profile.relParent"), family: t("profile.relFamily"), pickup: t("profile.relPickup"), no_access: t("profile.relNoAccess") }} /></div>
          <div className="field"><label className="label">{t("common.phone")}</label><input className="input" name="phone" /></div>
          <div className="field"><label className="label">{t("common.email")}</label><input className="input" name="email" /></div>
          <label className="row small" style={{ alignItems: "center", gap: 8 }}><input type="checkbox" name="isPickup" /> {t("profile.authorizedPickup")}</label>
          <label className="row small mt-2" style={{ alignItems: "center", gap: 8 }}><input type="checkbox" name="isEmergency" /> {t("profile.emergencyContact")}</label>
          <div className="mt-3"><button className="btn btn-ghost" type="submit">{t("profile.addContactBtn")}</button></div>
        </form>
      </div>
    </div>
  );
}

// KID-1177: media hrefs resolve to signed URLs for private refs; legacy
// public/external/data URLs pass through. Async only because the signed-URL
// mint is a server call.
async function mediaTab(media: any[], dict: any) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const srcs = await signedUrlsForRefs(media.map((m: any) => String(m.url)));
  const srcFor = (m: any) => (srcs.get(String(m.url)) ?? String(m.url)) || "";
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <h3 className="subtitle">{t("profile.media", { count: media.length })}</h3>
        <MediaDownloadAll files={(media as any[]).map((m: any) => ({ url: srcFor(m), caption: String(m.caption ?? "") }))} />
      </div>
      {media.length === 0 ? <p className="muted small">{t("profile.noMedia")}</p> : null}
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        {media.map((m: any) => (
          <a key={m.id} href={srcFor(m)} target="_blank" rel="noreferrer" style={{ display: "block", width: 120, height: 120, borderRadius: 10, overflow: "hidden", border: "1px solid var(--color-border)" }}>
            {/* KID-2487: a tagged post video renders as video, same as photos. */}
            {String(m.kind ?? "") === "video" ? (
              <video src={srcFor(m)} muted playsInline style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            ) : (
              <img src={srcFor(m)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            )}
          </a>
        ))}
      </div>
    </div>
  );
}

function documentsTab(consents: any[], dict: any, locale: Locale, timeZone: string) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  return (
    <div className="card">
      <h3 className="subtitle">{t("profile.signedDocuments")}</h3>
      {consents.length === 0 ? <p className="muted small">{t("profile.noDocuments")}</p> : null}
      {consents.map((c: any) => (
        <div className="list-item small" key={c.id}>
          <div><strong>{c.title}</strong><br /><span className="muted">{fmtDateFor(locale, c.created_at, timeZone)} — {c.description ?? ""}</span></div>
          <span className="badge badge-green">{c.consentee_name ? t("profile.signed", { name: c.consentee_name }) : cap(c.status ?? "open")}</span>
        </div>
      ))}
    </div>
  );
}

function schedulesTab(child: any, dict: any) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  return (
    <div className="card">
      <h3 className="subtitle">{t("profile.schedules")} <span className="badge badge-gray">{t("profile.beta")}</span></h3>
      <p className="muted small">{t("profile.scheduleHint", { name: child.first_name })}</p>
    </div>
  );
}

function invoicesTab(child: any, billing: any[], dict: any, centerCurrency: string) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const totals = billing.reduce((acc: any, b: any) => acc + Number(b.amount ?? 0), 0);
  const overdue = billing.filter((b: any) => b.status === "overdue").length;
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <h3 className="subtitle">{t("profile.invoices")}</h3>
        <Link href={`/portal/children/${child.id}/billing`} className="btn btn-accent small">{t("profile.manageBilling")}</Link>
      </div>
      <p className="small">
        {t("profile.invoiceSummary", { count: billing.length, total: `${centerCurrency} ${totals.toFixed(2)}`, overdue })}
      </p>
      {billing.length === 0 ? <p className="muted small">{t("profile.noInvoices")}</p> : null}
      {billing.map((b: any) => (
        <div className="list-item small" key={b.id}>
          <div><strong>{b.period ?? t("profile.invoice")}</strong><br /><span className="muted">{b.reference ?? b.id}</span></div>
          <div style={{ textAlign: "right" }}>
            <strong>{String(b.currency ?? centerCurrency)} {Number(b.amount ?? 0).toFixed(2)}</strong><br />
            <span className={`badge ${b.status === "paid" || b.status === "approved" ? "badge-green" : b.status === "overdue" ? "badge-red" : "badge-gray"}`}>{cap(b.status ?? "draft")}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function learningTab(
  child: any,
  areas: any[],
  observations: any[],
  byName: string,
  dict: any,
  locale: Locale,
  timeZone: string,
  observationAttachments: Map<string, import("@/lib/observation-attachments").ObservationAttachment[]>,
  observationAttachmentSrcs: Map<string, string | null>
) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  return (
    <div className="grid">
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <h3 className="subtitle">{t("profile.learningHistory")}</h3>
          <Link className="btn btn-ghost small" href={`/portal/children/${child.id}/development`}>{t("profile.fullDevelopment")}</Link>
        </div>
        {observations.length === 0 ? <p className="muted small">{t("profile.noObservationsYet")}</p> : null}
        {observations.slice(0, 6).map((o: any) => (
          <div className="list-item small" key={o.id}>
            <div>
              <span className="badge">{cap(o.kind)}</span>{" "}
              <strong>{o.title ?? t("learning.observation")}</strong>
              <span className="muted"> · {fmtDateFor(locale, o.recorded_at ?? o.created_at, timeZone)}</span>
              {o.milestone_name && <div className="mt-1"><span className="badge badge-green">{o.milestone_name}</span></div>}
              {o.body ? <ExpandableText className="muted mt-1" text={o.body} seeMore={t("common.seeMore")} seeLess={t("common.seeLess")} /> : null}
              <ObservationAttachments
                attachments={observationAttachments.get(String(o.id)) ?? []}
                srcs={observationAttachmentSrcs}
              />
            </div>
          </div>
        ))}
      </div>
      <div className="card">
        <h3 className="subtitle">{t("profile.logObservation")}</h3>
        <p className="small muted">{t("profile.learningHint")}</p>
        <ObservationModalTrigger
          childChoices={[
            { id: String(child.id), first_name: String(child.first_name ?? ""), last_name: String(child.last_name ?? "") },
          ]}
          areas={areas}
          byName={byName}
          defaultChildId={String(child.id)}
          locale={locale as any}
          dict={dict}
        />
      </div>
    </div>
  );
}

function incidentsTab(child: any, incidents: any[], dict: any, locale: Locale, timeZone: string, descriptionError = false) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  return (
    <div className="grid">
      <div className="card">
        <h3 className="subtitle">{t("profile.incidentsAndAccidents")}</h3>
        {incidents.length === 0 ? <p className="muted small">{t("profile.noneIncident")}</p> : null}
        {incidents.map((i: any) => (
          <div className="list-item small" key={i.id}>
            <div><strong>{cap(i.type)}</strong> — {fmtDateFor(locale, i.created_at, timeZone)}<br /><span className="muted">{i.description}</span></div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
              <AcknowledgeIncidentButton
                incidentId={String(i.id)}
                acknowledged={!!i.acknowledged}
                portal
                dict={dict}
                ackedLabel={t("profile.acked")}
                openLabel={t("profile.open")}
                buttonLabel={t("profile.acknowledge")}
              />
            </div>
          </div>
        ))}
      </div>
      <div className="card">
        <h3 className="subtitle">{t("profile.logIncidentTitle")}</h3>
        {descriptionError && (
          <div role="alert" className="card mb-3" style={{ borderLeft: "4px solid #b91c1c" }}>
            <p className="small" style={{ margin: 0 }}>{t("profile.incidentDescriptionRequired")}</p>
          </div>
        )}
        <form action={createIncidentAction}>
          <input type="hidden" name="childId" value={child.id as string} />
          <div className="field"><label className="label">{t("profile.type")}</label>
            <select className="select" name="type"><option value="incident">{t("profile.incident")}</option><option value="accident">{t("profile.accident")}</option></select>
          </div>
          <div className="field"><label className="label">{t("common.description")}</label><textarea className="textarea" name="description" required /></div>
          <button className="btn btn-danger" type="submit">{t("profile.logIncidentBtn")}</button>
        </form>
      </div>
    </div>
  );
}

function safeJson(v: unknown): Record<string, string> {
  if (!v) return {};
  try { return JSON.parse(String(v)); } catch { return {}; }
}

// KID-113: canonical role label when the relationship is one of the 4 enum
// values (KID-112); legacy free text renders as-is until migrated.
function contactRoleLabel(relationship: unknown): string {
  const raw = String(relationship ?? "");
  const key = raw.trim().toLowerCase();
  const labels = CONTACT_RELATIONSHIP_LABELS as Record<string, string>;
  return labels[key] ?? (raw || "—");
}

// KID-115: pending-invite lookup for a contact's email. Returns the invite id
// or null. Whether that invite is worth an affordance is
// `contactInviteState`'s call, not this one's — an activated account outranks a
// leftover invite row.
function pendingInviteIdForContact(
  contact: any,
  pendingInvites?: Map<string, any>
): string | null {
  const email = String(contact?.email ?? "").trim().toLowerCase();
  if (!email || !pendingInvites) return null;
  const invite = pendingInvites.get(email);
  return invite ? String(invite.id) : null;
}
function capital(s: unknown) { const v = String(s ?? ""); return v.charAt(0).toUpperCase() + v.slice(1); }
function mo(t: any, value: string): string {
  if (value === "happy" || value === "okay" || value === "fussy" || value === "tired") return t(`profile.${value}`);
  return cap(value);
}