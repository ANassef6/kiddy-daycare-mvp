import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/require";
import {
  getChild,
  isChildVisibleToAccount,
  todayStatus,
  reportFor,
  attendanceHistoryForChild,
  listContacts,
  newsfeedForChild,
  incidentsForChild,
  statusesForChild,
  listChildBilling,
  latestBusEvent,
  busPhaseForCount,
  busBadgeIsStale,
  centerToday,
  familyAccessForAccount,
  familyRoleForChild,
  parentCheckInOutAllowed,
  parentPermissionsForInstitute,
  listMedia,
  getInstitute,
  closingBannerFor,
} from "@/lib/store";
import { geofenceFromInstitute } from "@/lib/geofence";
import { CheckInButton } from "@/components/CheckInButton";
import { CheckInStatusBadge, ChildAttendanceTimes, ChildBusBadge } from "@/components/CheckInLiveParts";
import ClosingDayBanner from "@/components/ClosingDayBanner";
import Avatar from "@/components/Avatar";
import NewsfeedLikeButton from "@/components/NewsfeedLikeButton";
import NewsfeedEngagement from "@/components/NewsfeedEngagement";
import ExpandableText from "@/components/ExpandableText";
import ContactBadges from "@/components/ContactBadges";
import DailyReportDateNav from "@/components/DailyReportDateNav";
import Attribution from "@/components/Attribution";
import MediaUploadForm from "@/components/MediaUploadForm";
import { mediaUploadLabels } from "@/lib/media-i18n";
import { MAX_PHOTO_UPLOAD_BYTES } from "@/lib/media-limits";
import { MAX_PAYMENT_PROOF_BYTES } from "@/lib/payment-proof";
import { getBranding } from "@/lib/theme";
import { firstInstituteId } from "@/lib/helpers";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import { configuredReportDate, todayIso } from "@/lib/report-dates";
import { isPlatformOperatorRole } from "@/lib/platform";
import { isAdminRole } from "@/lib/role";
import {
  uploadPaymentProofAction,
  updateOwnChildDataAction,
  uploadOwnChildPhotoAction,
  removeOwnChildPhotoAction,
  addOwnChildContactAction,
  updateOwnChildContactAction,
  deleteOwnChildContactAction,
} from "@/lib/actions";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateFor, fmtDateTimeFor, fmtTimeFor, tr } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
import { signedUrlsForRefs, storageSrcFor } from "@/lib/storage";
import { queryGet } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function ChildDetailPage(
  props: {
    params: Promise<{ id: string }>;
    // KID-472 item 4: ?date= selects which past day's report the parent reads.
    // KID-489 item 3 (KID-492): ?error= surfaces the upload rejection reason,
    // ?proof=uploaded surfaces the success state.
    searchParams?: Promise<{ date?: string; error?: string; proof?: string; saved?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const session = await requireSession();
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const child = await getChild(params.id);
  if (!child) notFound();

  // KID-372: a raw child id in the URL is not authorization. The portal twin
  // (app/portal/children/[id]/page.tsx) refuses out-of-scope children; this
  // parent surface used to render today's report, statuses, contacts and
  // incidents for ANY child id. Parents pass only through their own family
  // link, staff through the KID-103 classroom scope (lib/store.ts), and the
  // legacy first-institute fallback (empty request tenant) never renders a
  // child — fail closed exactly like the kid152/kid212 refusals.
  const requestIid = await firstInstituteId();
  const visible = requestIid
    ? await isChildVisibleToAccount(requestIid, session.accountId, String(child.id))
    : false;
  if (!visible && !(isPlatformOperatorRole(session.role) && requestIid)) notFound();
  // KID-2503: the parent/child check-in control captures the device position
  // when the center configured a premises fence. The server still decides.
  // Admins can override the fence from management surfaces, so their own
  // child check-in/out control does not need to capture a position.
  const geofenceOn = requestIid
    ? geofenceFromInstitute(await getInstitute(String(requestIid))) !== null
    : false;
  const requireChildLocation = geofenceOn && !isAdminRole(session.role);
  // KID-2481: a room photo renders beside the room name on the parent surface,
  // with the room colour dot as the fallback.
  const roomPhotoSrc = await storageSrcFor(child.room_photo_url);
  await recordToolUsage({ instituteId: String(child.institute_id ?? "") || null, accountId: session.accountId, toolKey: "children", source: "child", metadata: null });
  // KID-2568: the check-in screen shows today's closure banner for the child's
  // scope — daycare-wide closings always, classroom closings for this child's room.
  const closingBanner = await closingBannerFor(
    String(child.institute_id ?? ""),
    [child.room_id]
  );

  // KID-112: the family link decides what a parent-role account may read here.
  // KID-1329: pickup links render a dedicated minimal branch — the spec allows
  // them the child name/photo and today's pickup time control ONLY; reports,
  // invoices, newsfeed, contacts, statuses, incidents and the parent
  // check-in/out surface stay hidden. Non-parent sessions (staff) keep the
  // full parent-style read.
  const access = session.role === "parent"
    ? (await familyAccessForAccount(session.accountId)) ?? "parent"
    : "parent";

  if (access === "pickup") {
    const status = await todayStatus(child.id);
    const checkedIn = status.isCheckedIn;
    const branding = await getBranding();
    return (
      <div>
        <Link className="small muted" href="/child">← {t("child.backToChildren")}</Link>

        <ClosingDayBanner data={closingBanner} dict={dict} />

        <div className="card mt-3">
          <div className="status-card">
            <div className="row" style={{ alignItems: "center", gap: 12 }}>
              <Avatar src={await storageSrcFor(child.photo_url)} name={`${child.first_name} ${child.last_name}`} size={56} color={branding.primaryColor} />
              <div>
                <div style={{ fontWeight: 800, fontSize: 22 }}>
                  {child.first_name} {child.last_name}
                </div>
              </div>
            </div>
            <CheckInStatusBadge
              childId={String(child.id)}
              checkedIn={checkedIn}
              labels={{ checkedIn: t("attendees.checkedIn"), notCheckedIn: t("attendees.notCheckedInYet") }}
            />
          </div>

          {/* Today's pickup time: set / update / cancel runs through the same
              check-in/out control the pickup loop uses. */}
          <div className="mt-4">
            <CheckInButton childId={child.id as string} checkedIn={checkedIn} dict={dict} requireLocation={requireChildLocation} />
          </div>

          <ChildAttendanceTimes
            childId={String(child.id)}
            initialCheckedInAt={status.checkedIn ? String(status.checkedIn.recorded_at) : null}
            initialCheckedOutAt={status.checkedOut ? String(status.checkedOut.recorded_at) : null}
            initialAutoOut={status.checkedOut?.source === "auto_end_of_day"}
            dict={dict}
            locale={locale}
            timeZone={timeZone}
          />
        </div>
      </div>
    );
  }

  // KID-1329: the center may turn parent check-in/out OFF. The server action
  // then rejects the write; here the parent-facing control disappears while
  // the attendance status stays visible. Staff sessions are unaffected.
  let parentCheckInOpen = true;
  if (session.role === "parent" && requestIid) {
    parentCheckInOpen = await parentCheckInOutAllowed(String(requestIid));
  }
  const canCheckInOut = session.role !== "parent" || parentCheckInOpen;

  // KID-2570: "Manage child data" / "Manage child contacts". Only a full
  // `parent` family link may edit (family/pickup stay limited by KID-112),
  // and only while the matching center toggle is ON. The server actions repeat
  // every one of these checks; this only decides the visible controls.
  const linkRole =
    session.role === "parent"
      ? await familyRoleForChild(session.accountId, String(child.id))
      : null;
  const isFullParent = session.role === "parent" && linkRole === "parent";
  const parentPermissions = requestIid
    ? await parentPermissionsForInstitute(String(requestIid))
    : { checkInOut: true, mediaTagging: true, childData: true, childContacts: true };
  const canManageChildData = isFullParent && parentPermissions.childData;
  const canManageContacts = isFullParent && parentPermissions.childContacts;
  const saveBanner =
    searchParams?.saved === "childData"
      ? t("child.childDataSaved")
      : searchParams?.saved === "childPhoto"
        ? t("child.childDataSaved")
        : searchParams?.saved === "contacts"
          ? t("child.contactsSaved")
          : null;

  // KID-472 item 4: today stays the default; a `?date=` value the parent
  // navigates to is read-only for that day (validated server-side first).
  const today = todayIso();
  const reportDate = configuredReportDate(searchParams?.date, today);
  const status = await todayStatus(child.id);
  const checkedIn = status.isCheckedIn;
  // KID-494/KID-2448: the parent sees the current bus cycle state derived from
  // the bus ledger — the same write path the staff roster and the sweep use.
  // The day is the center-local one, matching setBusStatus.
  const busDay = requestIid ? await centerToday(String(requestIid)) : today;
  const bus = await latestBusEvent(String(child.id), busDay);
  // KID-2504: attendance is authoritative for the CURRENT state. A manual
  // check-out (or re-check-in) written after the latest bus event supersedes
  // the ledger, so the stale phase is not shown. The ledger is not mutated.
  const busStale = bus
    ? busBadgeIsStale(bus.recorded_at, status.lastEvent?.recorded_at)
    : false;
  const showBus = !!bus && !busStale;
  const busPhase = showBus ? busPhaseForCount(Number(bus!.day_count ?? 0)) : null;
  const onBus = showBus ? String(bus!.type) === "on" : false;
  const [report, contacts, feed, incidents, statuses, invoices, media, viewerRow, attendanceHistory] = await Promise.all([
    reportFor(child.id, reportDate),
    listContacts(child.id),
    newsfeedForChild(child.id, session.accountId),
    incidentsForChild(child.id),
    statusesForChild(child.id, today),
    // KID-489 item 2 (KID-491): the parent's own invoices for this child. The
    // KID-372 gate above already refused any child the account has no
    // family link to, so this read can only surface the viewer's own
    // family's billing data — never another daycare family's.
    listChildBilling(child.id),
    // KID-2487: the child's photo media, including newsfeed photos tagged to
    // this child. The child access gate above already authorized the viewer.
    requestIid ? listMedia(requestIid, child.id) : Promise.resolve([]),
    queryGet("SELECT full_name FROM account WHERE id = ?", session.accountId),
    // KID-2651: the selected day's check-in/out ledger, same source the staff
    // daily-tab history card reads. The KID-372 gate above already
    // authorized this child for the viewer.
    attendanceHistoryForChild(String(child.id), { from: reportDate, to: reportDate }),
  ]);
  const currentUser = {
    id: String(session.accountId),
    full_name: String(viewerRow?.full_name ?? ""),
    role: String(session.role),
  };
  // KID-1177: the proof links resolve to short-lived signed URLs here, in the
  // authorized render context; legacy public URLs pass through unchanged.
  const proofHrefs = await signedUrlsForRefs(
    invoices.map((b) => String(b.payment_proof_url ?? ""))
  );
  // KID-2453: newsfeed attachments may be private R2 refs now.
  const feedMediaSrcs = await signedUrlsForRefs(feed.map((p: any) => String(p.media_url ?? "")));
  // KID-2487: child media (including tagged newsfeed photos) uses the same
  // private-REF → signed-URL resolution as the staff profile gallery.
  const mediaSrcs = await signedUrlsForRefs(media.map((m: any) => String(m.url ?? "")));

  const meal = safeJson(report?.meal);
  const sleep = report?.sleep ? String(report.sleep) : "";
  const branding = await getBranding();

  return (
    <div>
      <Link className="small muted" href="/child">← {t("child.backToChildren")}</Link>

      <ClosingDayBanner data={closingBanner} dict={dict} />

      {/* KID-2570: parent-app outcome banners for the child-data and contact
          forms. The server actions redirect back here with a reason. */}
      {saveBanner && (
        <div role="status" className="card mt-3" style={{ borderLeft: "4px solid #047857" }}>
          <p className="small" style={{ margin: 0 }}>{saveBanner}</p>
        </div>
      )}
      {(searchParams?.error === "parentToggle" ||
        searchParams?.error === "parentOnly" ||
        searchParams?.error === "childName" ||
        searchParams?.error === "childDob" ||
        searchParams?.error === "childGender" ||
        searchParams?.error === "photoType" ||
        searchParams?.error === "photoSize" ||
        searchParams?.error === "photoUpload" ||
        searchParams?.error === "contactName" ||
        searchParams?.error === "contactRelationship" ||
        searchParams?.error === "contactNotFound") && (
        <div role="alert" className="card mt-3" style={{ borderLeft: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>
            {searchParams.error === "parentToggle"
              ? t("child.parentToggleOff")
              : searchParams.error === "parentOnly"
                ? t("child.parentOnly")
                : searchParams.error === "childName"
                  ? t("child.childNameError")
                  : searchParams.error === "childDob"
                    ? t("child.childDobError")
                    : searchParams.error === "childGender"
                      ? t("child.childGenderError")
                      : searchParams.error === "photoType"
                        ? t("child.photoTypeError")
                        : searchParams.error === "photoSize"
                          ? t("child.photoSizeError")
                          : searchParams.error === "photoUpload"
                            ? t("child.photoUploadError")
                            : searchParams.error === "contactName"
                              ? t("child.contactNameError")
                              : searchParams.error === "contactRelationship"
                                ? t("child.contactRelationshipError")
                                : t("child.contactNotFound")}
          </p>
        </div>
      )}

      <div className="card mt-3" id="attendance">
        <div className="status-card">
          <div className="row" style={{ alignItems: "center", gap: 12 }}>
            {/* #5a child avatar placeholder (photo upload later) — KID-1177:
                the stored photo ref resolves to a signed URL before render. */}
            <Avatar src={await storageSrcFor(child.photo_url)} name={`${child.first_name} ${child.last_name}`} size={56} color={branding.primaryColor} />
            <div>
              <div style={{ fontWeight: 800, fontSize: 22 }}>
                {child.first_name} {child.last_name}
              </div>
              <div className="row muted small" style={{ alignItems: "center", gap: 6 }}>
                {roomPhotoSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={roomPhotoSrc}
                    alt={String(child.room_name ?? "")}
                    width={20}
                    height={20}
                    style={{ width: 20, height: 20, borderRadius: 6, objectFit: "cover" }}
                  />
                ) : child.room_colour ? (
                  <span
                    className="room-dot"
                    aria-hidden="true"
                    style={{ background: String(child.room_colour), width: 10, height: 10 }}
                  />
                ) : null}
                <span>{child.dob ?? t("child.noDob")} · {child.room_name ?? t("child.noRoom")}</span>
              </div>
            </div>
          </div>
          <CheckInStatusBadge
            childId={String(child.id)}
            checkedIn={checkedIn}
            labels={{ checkedIn: t("attendees.checkedIn"), notCheckedIn: t("attendees.notCheckedInYet") }}
          />
          {/* KID-494/KID-2448: the parent-facing bus badge with the two
              morning and two afternoon wordings, so "on bus" is never
              ambiguous about which way the child is travelling. */}
          <ChildBusBadge
            childId={String(child.id)}
            visible={showBus}
            onBus={onBus}
            label={
              busPhase === "morning_on"
                ? t("attendees.busOnMorning")
                : busPhase === "morning_off"
                  ? t("attendees.busOffMorning")
                  : busPhase === "afternoon_on"
                    ? t("attendees.busOnAfternoon")
                    : busPhase === "afternoon_off"
                      ? t("attendees.busOffAfternoon")
                      : onBus
                        ? t("attendees.busOn")
                        : t("attendees.busOff")
            }
          />
        </div>

        {/* KID-1329: the parent check-in/out control follows the center's
            "Allow parents to check in/out" toggle; the attendance status above
            stays visible either way. */}
        {canCheckInOut && (
          <div className="mt-4">
            <CheckInButton childId={child.id as string} checkedIn={checkedIn} dict={dict} requireLocation={requireChildLocation} />
          </div>
        )}

        <ChildAttendanceTimes
          childId={String(child.id)}
          initialCheckedInAt={status.checkedIn ? String(status.checkedIn.recorded_at) : null}
          initialCheckedOutAt={status.checkedOut ? String(status.checkedOut.recorded_at) : null}
          initialAutoOut={status.checkedOut?.source === "auto_end_of_day"}
          dict={dict}
          locale={locale}
          timeZone={timeZone}
        />
      </div>

      {/* KID-2570: "Manage child data" — parents edit their child's profile and
          health fields while the center toggle is ON. Room, enrollment status
          and last date stay center-managed (not shown here). */}
      {canManageChildData && (
        <details className="card mt-3">
          <summary style={{ cursor: "pointer", fontWeight: 700 }}>{t("child.editChildData")}</summary>
          <p className="small muted mt-2">{t("child.editChildDataHint")}</p>
          <form action={updateOwnChildDataAction}>
            <input type="hidden" name="childId" value={String(child.id)} />
            <div className="row">
              <div className="col field">
                <label className="label">{t("profile.firstName")}</label>
                <input className="input" name="firstName" defaultValue={String(child.first_name ?? "")} required />
              </div>
              <div className="col field">
                <label className="label">{t("profile.lastName")}</label>
                <input className="input" name="lastName" defaultValue={String(child.last_name ?? "")} required />
              </div>
            </div>
            <div className="row">
              <div className="col field">
                <label className="label">{t("profile.dateOfBirth")}</label>
                <input className="input" name="dob" type="date" defaultValue={child.dob ? String(child.dob).slice(0, 10) : ""} />
              </div>
              <div className="col field">
                <label className="label">{t("profile.gender")}</label>
                <select className="select" name="gender" defaultValue={String(child.gender ?? "")}>
                  <option value="">—</option>
                  <option value="male">{t("profile.male")}</option>
                  <option value="female">{t("profile.female")}</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label className="label">{t("common.allergies")}</label>
              <input className="input" name="allergies" defaultValue={String(child.allergies ?? "")} />
            </div>
            <div className="field">
              <label className="label">{t("child.healthConditions")}</label>
              <input className="input" name="conditions" defaultValue={String(child.conditions ?? "")} />
            </div>
            <div className="field">
              <label className="label">{t("child.healthNotes")}</label>
              <textarea className="textarea" name="healthNotes" defaultValue={String(child.notes ?? "")} />
            </div>
            <button className="btn btn-primary" type="submit">{t("profile.saveChanges")}</button>
          </form>
          {/* KID-2650: the same MediaUploadForm wrapper every other photo
              path uses — phone photos are resized/re-encoded on the device
              and stream to private storage, so a 6 MB+ camera shot no longer
              dies inside the 6 MB server-action body limit with no visible
              error. The server action keeps its multipart fallback. */}
          <MediaUploadForm
            action={uploadOwnChildPhotoAction}
            maxImageBytes={MAX_PHOTO_UPLOAD_BYTES}
            labels={mediaUploadLabels(dict)}
            className="mt-3"
            style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
            directUpload={{ purpose: "photo", entityType: "child", entityId: String(child.id) }}
          >
            <input type="hidden" name="childId" value={String(child.id)} />
            <input className="input" type="file" name="file" accept="image/*" required style={{ maxWidth: 260 }} />
            <button className="btn btn-ghost small" type="submit">{child.photo_url ? t("profile.changePhoto") : t("profile.addPhoto")}</button>
          </MediaUploadForm>
          {child.photo_url && (
            <form action={removeOwnChildPhotoAction} className="mt-2">
              <input type="hidden" name="childId" value={String(child.id)} />
              <button className="btn btn-ghost small" type="submit">{t("profile.removePhoto")}</button>
            </form>
          )}
        </details>
      )}

      <h2 className="title mt-5">{t("child.todaysUpdates")}</h2>
      {statuses.length === 0 ? (
        <p className="muted small">{t("child.noUpdatesYet")}</p>
      ) : (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {statuses.map((s: any) => (
            <div className="list-item small" key={s.id}>
              <span className={`status-chip status-chip-${String(s.kind)}`}>{kindLabel(String(s.kind))}</span>
              <div>
                <strong>{statusValue(String(s.kind), String(s.value), t)}</strong>
                {s.note ? <span className="muted"> — {s.note}</span> : null}
              </div>
              <span className="muted">{time(s.recorded_at, locale, timeZone)}</span>
            </div>
          ))}
        </div>
      )}

      <h2 className="title mt-5">
        {reportDate === today
          ? t("child.todaysReport")
          : t("child.reportForDate", { date: fmtDateFor(locale, reportDate, timeZone) })}
      </h2>
      <DailyReportDateNav
        basePath={`/child/${child.id}`}
        date={reportDate}
        today={today}
        labels={{
          prev: t("child.reportPrevDay"),
          next: t("child.reportNextDay"),
          today: t("child.reportTodayChip"),
          pickDate: t("child.reportPickDate"),
        }}
      />
      {/* KID-2651: the selected day's check-in/out in the daily report section
          — a check-in never creates or populates the staff-written
          daily_report row, so the ledger is read directly here (same source
          the staff history card uses). Parent-appropriate content only:
          in/out labels and center-local times; no staff metadata (no geofence
          override flags, no recorder names). */}
      <div className="card mb-2">
        <p className="subtitle" style={{ margin: 0 }}>{t("child.attendanceTitle")}</p>
        {attendanceHistory.length === 0 ? (
          <p className="muted small mt-2">{t("child.attendanceNone")}</p>
        ) : (
          <div className="mt-3" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {attendanceHistory.map((e: any) => {
              const isIn = String(e.type) === "in";
              const autoOut = !isIn && String(e.source) === "auto_end_of_day";
              const timeLabel = fmtTimeFor(locale, e.recorded_at, timeZone) || "—";
              return (
                <div className="list-item small" key={String(e.id)}>
                  <span className={`badge ${isIn ? "badge-green" : "badge-gray"}`}>
                    {t(isIn ? "attendance.historyIn" : "attendance.historyOut")}
                  </span>
                  <div>
                    <strong>
                      {isIn
                        ? t("attendees.checkedInAt", { time: timeLabel })
                        : t(autoOut ? "attendees.autoCheckedOutAt" : "attendees.checkedOutAt", { time: timeLabel })}
                    </strong>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {report ? (
        <div className="card">
          {report.mood && (
            <p className="small"><strong>{t("child.mood")}:</strong> {capital(report.mood)}</p>
          )}
          {report.summary && <p className="mt-2">{report.summary}</p>}
          {report.observation && (
            <p className="muted small mt-2"><strong>{t("child.observation")}:</strong> {report.observation}</p>
          )}
          {meal?.breakfast || meal?.lunch || meal?.snack ? (
            <div className="row mt-3">
              {meal.breakfast && (<div className="col card small"><strong>{t("child.breakfast")}</strong><div>{meal.breakfast}</div></div>)}
              {meal.lunch && (<div className="col card small"><strong>{t("child.lunch")}</strong><div>{meal.lunch}</div></div>)}
              {meal.snack && (<div className="col card small"><strong>{t("child.snack")}</strong><div>{meal.snack}</div></div>)}
            </div>
          ) : null}
          {sleep && <p className="muted small mt-2"><strong>{t("child.sleep")}:</strong> {sleep}</p>}
          {report.diaper && <p className="muted small mt-2"><strong>{t("child.diaper")}:</strong> {report.diaper}</p>}
          {report.sick ? <p className="muted small mt-2" style={{ color: "#b91c1c" }}><strong>{t("child.sickToday")}</strong></p> : null}
          {report.note && <p className="muted small mt-2"><strong>{t("common.notes")}:</strong> {report.note}</p>}
          <Attribution
            locale={locale}
            timeZone={timeZone}
            createdBy={report.created_by_name ?? null}
            createdAt={report.created_at ?? null}
            updatedBy={report.updated_by_name ?? null}
            updatedAt={report.updated_at ?? null}
          />
        </div>
      ) : (
        <p className="muted small">
          {reportDate === today ? t("child.noReportYet") : t("child.noReportForDate")}
        </p>
      )}

      {/* KID-684: the invoice deep-link anchor (`/child/<id>#invoices`). */}
      <h2 className="title mt-5" id="invoices">{t("child.invoicesTitle")}</h2>
      {searchParams?.error?.startsWith("proof") && (
        <div role="alert" className="card mb-2" style={{ borderLeft: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>
            {searchParams.error === "proofSize"
              ? t("child.payProofErrorSize")
              : searchParams.error === "proofUpload"
                ? t("child.payProofErrorUpload")
                : t("child.payProofErrorType")}
          </p>
        </div>
      )}
      {searchParams?.proof === "uploaded" && (
        <div role="status" className="card mb-2" style={{ borderLeft: "4px solid #047857" }}>
          <p className="small" style={{ margin: 0 }}>{t("child.payProofPendingReview")}</p>
        </div>
      )}
      {invoices.length === 0 ? (
        <p className="muted small">{t("child.noInvoices")}</p>
      ) : (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {invoices.map((b: any) => (
            <div className="list-item small" key={b.id}>
              <div>
                <strong>{b.period ?? b.description}</strong>
                {b.due_date ? (
                  <div className="muted">{t("child.invoiceDue", { date: fmtDateFor(locale, b.due_date, timeZone) })}</div>
                ) : null}
              </div>
              <div style={{ textAlign: "right", display: "flex", alignItems: "center", gap: 10 }}>
                <div>
                  <strong>
                    {String(b.currency ?? DEFAULT_CURRENCY)} {((Number(b.amount_cents) || 0) / 100).toFixed(2)}
                  </strong>
                  <div>
                    <span className={`badge ${b.status === "paid" ? "badge-green" : b.status === "overdue" ? "badge-red" : "badge-gray"}`}>{String(b.status ?? "pending")}</span>
                  </div>
                </div>
                {b.payment_link && b.status !== "paid" && (
                  <a className="btn btn-accent" href={String(b.payment_link)} target="_blank" rel="noreferrer">
                    {t("child.payWithInstapay")}
                  </a>
                )}
              </div>
              {b.status !== "paid" && (
                <div className="mt-2" style={{ borderTop: "1px solid #e5e7eb", paddingTop: 8 }}>
                  {b.payment_proof_url && proofHrefs.get(String(b.payment_proof_url)) && (
                    <div className="mb-2">
                      <a className="small" href={proofHrefs.get(String(b.payment_proof_url))!} target="_blank" rel="noreferrer">
                        {t("child.payProofView")}
                      </a>
                      {b.payment_reference ? (
                        <span className="muted small"> · {String(b.payment_reference)}</span>
                      ) : null}
                    </div>
                  )}
                  {/* KID-2650: the payment-proof form joins the shared media
                      pipeline — image proofs compress on the device, PDFs and
                      everything else keep the 5 MB proof cap, and a failure
                      shows as a form error instead of a silent no-op. */}
                  <MediaUploadForm
                    action={uploadPaymentProofAction}
                    maxImageBytes={MAX_PAYMENT_PROOF_BYTES}
                    maxFileBytes={MAX_PAYMENT_PROOF_BYTES}
                    labels={mediaUploadLabels(dict)}
                    directUpload={{ purpose: "proof", entityType: "billing", entityId: String(b.id) }}
                  >
                    <input type="hidden" name="childId" value={String(child.id)} />
                    <input type="hidden" name="billingId" value={String(b.id)} />
                    <label className="label small">{t("child.payProofUpload")}</label>
                    <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <input
                        className="input"
                        name="file"
                        type="file"
                        accept=".png,.jpg,.jpeg,.webp,.pdf,image/png,image/jpeg,image/webp,application/pdf"
                        required
                        style={{ maxWidth: 260 }}
                      />
                      <input
                        className="input"
                        name="paymentReference"
                        placeholder={t("child.payProofPlaceholder")}
                        style={{ maxWidth: 200 }}
                      />
                      <button className="btn btn-ghost small" type="submit">
                        {b.payment_proof_url ? t("child.payProofReplace") : t("child.payProofUpload")}
                      </button>
                    </div>
                  </MediaUploadForm>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <h2 className="title mt-5">{t("child.newsfeed")}</h2>
      {feed.length === 0 ? (
        <p className="muted small">{t("child.nothingPostedFor", { name: child.first_name })}</p>
      ) : (
        feed.map((post: any) => (
          <div className="card mb-4" key={post.id}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <div className="small muted">{post.author_name} · {fmtDateTimeFor(locale, post.created_at, timeZone)}</div>
              <NewsfeedLikeButton
                postId={String(post.id)}
                initialLiked={!!post.liked}
                initialLikers={post.likers ?? []}
                currentUser={currentUser}
                dict={dict}
              />
            </div>
            <ExpandableText className="mt-2" text={post.body} seeMore={t("common.seeMore")} seeLess={t("common.seeLess")} />
            {post.media_url && <img src={feedMediaSrcs.get(String(post.media_url)) ?? ""} alt="" style={{ width: "100%", maxHeight: 360, objectFit: "cover", borderRadius: 8, marginTop: 10 }} />}
            {/* KID-2590 fix: the child profile feed shows likers, comments and
                the inline composer beneath each post, collapsible in place. */}
            <NewsfeedEngagement
              postId={String(post.id)}
              initialLikers={post.likers ?? []}
              initialCommentCount={Number(post.comment_count ?? 0)}
              initialComments={post.comments ?? []}
              allowComments={Number(post.allow_comments ?? 1) !== 0}
              placeholder={t("newsfeed.addCommentPlaceholder")}
              submitLabel={t("newsfeed.comment")}
              dict={dict}
            />
          </div>
        ))
      )}

      <h2 className="title mt-5">{t("profile.media", { count: media.length })}</h2>
      {media.length === 0 ? (
        <p className="muted small">{t("profile.noMedia")}</p>
      ) : (
        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          {media.map((m: any) => {
            const src = mediaSrcs.get(String(m.url ?? "")) ?? String(m.url ?? "");
            const isVideo = String(m.kind ?? "") === "video";
            return (
              <a
                key={String(m.id)}
                href={src}
                target="_blank"
                rel="noreferrer"
                style={{ display: "block", width: 120, height: 120, borderRadius: 10, overflow: "hidden", border: "1px solid var(--color-border)" }}
              >
                {isVideo ? (
                  <video src={src} muted playsInline style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                ) : (
                  <img src={src} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                )}
              </a>
            );
          })}
        </div>
      )}

      <h2 className="title mt-5">{t("child.pickupContacts")}</h2>
      {contacts.length === 0 ? (
        <p className="muted small">{t("child.noContacts")}</p>
      ) : (
        contacts.map((c: any) => (
          <div className="card mb-2" key={c.id}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <div style={{ fontWeight: 600 }}>{c.full_name} <span className="muted">({c.relationship})</span></div>
                <div className="muted small">{c.phone}{c.email ? ` · ${c.email}` : ""}</div>
              </div>
              <ContactBadges isPickup={c.is_pickup} isEmergency={c.is_emergency} dict={dict} />
            </div>
            {/* KID-2570: "Manage child contacts" — a full parent may edit or
                remove a contact only while the center toggle is ON. */}
            {canManageContacts && (
              <details className="mt-2">
                <summary className="small" style={{ cursor: "pointer", fontWeight: 600 }}>{t("profile.editContact")}</summary>
                <form action={updateOwnChildContactAction} className="mt-2">
                  <input type="hidden" name="childId" value={String(child.id)} />
                  <input type="hidden" name="contactId" value={String(c.id)} />
                  <div className="field">
                    <label className="label">{t("profile.fullName")}</label>
                    <input className="input" name="fullName" defaultValue={String(c.full_name ?? "")} required />
                  </div>
                  <div className="field">
                    <label className="label">{t("profile.relationship")}</label>
                    <select className="select" name="relationship" defaultValue={String(c.relationship ?? "parent")}>
                      <option value="parent">{t("profile.relParent")}</option>
                      <option value="family">{t("profile.relFamily")}</option>
                      <option value="pickup">{t("profile.relPickup")}</option>
                    </select>
                  </div>
                  <div className="row">
                    <div className="col field">
                      <label className="label">{t("common.phone")}</label>
                      <input className="input" name="phone" defaultValue={String(c.phone ?? "")} />
                    </div>
                    <div className="col field">
                      <label className="label">{t("common.email")}</label>
                      <input className="input" type="email" name="email" defaultValue={String(c.email ?? "")} />
                    </div>
                  </div>
                  <label className="row small" style={{ alignItems: "center", gap: 8 }}>
                    <input type="checkbox" name="isPickup" defaultChecked={!!c.is_pickup} /> {t("profile.authorizedPickup")}
                  </label>
                  <label className="row small mt-2" style={{ alignItems: "center", gap: 8 }}>
                    <input type="checkbox" name="isEmergency" defaultChecked={!!c.is_emergency} /> {t("profile.emergencyContact")}
                  </label>
                  <button className="btn btn-primary small mt-3" type="submit">{t("profile.saveChanges")}</button>
                </form>
                <form action={deleteOwnChildContactAction} className="mt-2">
                  <input type="hidden" name="childId" value={String(child.id)} />
                  <input type="hidden" name="contactId" value={String(c.id)} />
                  <button className="btn btn-ghost small" type="submit">{t("common.delete")}</button>
                </form>
              </details>
            )}
          </div>
        ))
      )}

      {canManageContacts && (
        <details className="card mt-3">
          <summary style={{ cursor: "pointer", fontWeight: 700 }}>{t("child.manageContacts")}</summary>
          <form action={addOwnChildContactAction} className="mt-3">
            <input type="hidden" name="childId" value={String(child.id)} />
            <div className="field">
              <label className="label">{t("profile.fullName")}</label>
              <input className="input" name="fullName" required />
            </div>
            <div className="field">
              <label className="label">{t("profile.relationship")}</label>
              <select className="select" name="relationship" defaultValue="family">
                <option value="parent">{t("profile.relParent")}</option>
                <option value="family">{t("profile.relFamily")}</option>
                <option value="pickup">{t("profile.relPickup")}</option>
              </select>
            </div>
            <div className="row">
              <div className="col field">
                <label className="label">{t("common.phone")}</label>
                <input className="input" name="phone" />
              </div>
              <div className="col field">
                <label className="label">{t("common.email")}</label>
                <input className="input" type="email" name="email" />
              </div>
            </div>
            <label className="row small" style={{ alignItems: "center", gap: 8 }}>
              <input type="checkbox" name="isPickup" /> {t("profile.authorizedPickup")}
            </label>
            <label className="row small mt-2" style={{ alignItems: "center", gap: 8 }}>
              <input type="checkbox" name="isEmergency" /> {t("profile.emergencyContact")}
            </label>
            <button className="btn btn-primary mt-3" type="submit">{t("profile.addContactBtn")}</button>
          </form>
        </details>
      )}

      {incidents.length > 0 && (
        <>
          <h2 className="title mt-5">{t("child.incidentReports")}</h2>
          {incidents.map((i: any) => (
            <div className="card mb-3" key={i.id}>
              <div className="small muted">{capital(i.type)} · {fmtDateTimeFor(locale, i.created_at, timeZone)}</div>
              <p className="mt-2">{i.description}</p>
              <span className={i.acknowledged ? "badge badge-green" : "badge badge-red"}>
                {i.acknowledged ? t("child.acknowledged") : t("child.needsAcknowledgement")}
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function safeJson(v: unknown): Record<string, string> {
  if (!v) return {};
  try {
    return JSON.parse(String(v)) as Record<string, string>;
  } catch {
    return {};
  }
}
function time(iso?: unknown, locale: "en" | "ar" = "en", timeZone: string = "Africa/Cairo"): string {
  if (!iso) return "—";
  return fmtTimeFor(locale, iso, timeZone) || "—";
}
function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function capital(s: unknown) {
  return capitalize(String(s ?? ""));
}
function kindLabel(kind: string): string {
  return capitalize(kind);
}
function statusValue(kind: string, value: string, t: (k: string, v?: Record<string, string | number>) => string): string {
  if (kind === "sick" && value === "yes") return t("child.feelingSick");
  if (kind === "sick" && value === "no") return t("child.allGood");
  return capitalize(value);
}