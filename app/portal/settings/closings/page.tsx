// KID-2568: Center > Closings — the planned closing-day registry. Owner/admin
// create daycare-wide or per-classroom closings (single date or inclusive
// range), edit them and cancel them; every mutation notifies all parents +
// all staff and lands on the audit trail.
import { redirect } from "next/navigation";
import Link from "next/link";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { isAdminRole } from "@/lib/role";
import { customPageGranted } from "@/lib/roles-store";
import { listClosingDays, listRooms } from "@/lib/store";
import { cancelClosingDayAction } from "@/lib/actions";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateFor, tr } from "@/lib/i18n";
import { ClosingDayEditor } from "@/components/ClosingDayEditor";

export const dynamic = "force-dynamic";

export default async function PortalSettingsClosingsPage(
  props: {
    searchParams?: Promise<{ saved?: string; cancelled?: string; error?: string; edit?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  if (!isAdminRole(session.role) && !(await customPageGranted(session.accountId, "settings-closings"))) {
    redirect("/portal/dashboard");
  }
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);
  const iid = await resolveTenantInstituteId();
  if (!iid) {
    redirect("/portal/dashboard");
  }
  const [closings, rooms] = await Promise.all([listClosingDays(iid), listRooms(iid)]);
  const editing = searchParams?.edit
    ? closings.find((c) => String(c.id) === String(searchParams.edit)) ?? null
    : null;

  const banner =
    searchParams?.saved === "1"
      ? tr(dict, "settings.closingSaved")
      : searchParams?.cancelled === "1"
        ? tr(dict, "settings.closingCancelled")
        : searchParams?.error === "dates"
          ? tr(dict, "settings.closingErrorDates")
          : searchParams?.error === "room"
            ? tr(dict, "settings.closingErrorRoom")
            : searchParams?.error === "notfound"
              ? tr(dict, "settings.closingErrorNotFound")
              : null;

  const scopeName = (c: Record<string, unknown>): string =>
    String(c.scope) === "classroom"
      ? tr(dict, "feed.closingClassName", { room: String(c.room_name ?? "") })
      : tr(dict, "settings.closingScopeDaycare");

  return (
    <div>
      <h1 className="title">{tr(dict, "settings.closingDaysTitle")}</h1>
      {banner && (
        <div
          role={searchParams?.error ? "alert" : "status"}
          className="card"
          style={{
            padding: "10px 12px",
            marginBottom: 16,
            borderLeft: searchParams?.error ? "4px solid #b91c1c" : "4px solid #047857",
          }}
          dir="auto"
        >
          <bdi>{banner}</bdi>
        </div>
      )}
      <p className="subtitle">{tr(dict, "settings.closingDaysHint")}</p>

      <ClosingDayEditor
        rooms={rooms.map((r) => ({ id: String(r.id), name: String(r.name) }))}
        editing={editing}
        t={{
          scope: tr(dict, "settings.closingScope"),
          scopeDaycare: tr(dict, "settings.closingScopeDaycare"),
          scopeClassroom: tr(dict, "settings.closingScopeClassroom"),
          room: tr(dict, "settings.closingRoom"),
          roomAny: tr(dict, "settings.closingRoomAny"),
          startDate: tr(dict, "settings.closingStartDate"),
          endDate: tr(dict, "settings.closingEndDate"),
          dateHint: tr(dict, "settings.closingDateHint"),
          titleLabel: tr(dict, "settings.closingTitleLabel"),
          noteLabel: tr(dict, "settings.closingNoteLabel"),
          create: tr(dict, "settings.closingCreate"),
          update: tr(dict, "settings.closingUpdate"),
        }}
      />

      <div className="card mb-4">
        {closings.length === 0 ? (
          <p className="muted small">{tr(dict, "settings.closingDaysNone")}</p>
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th>{tr(dict, "settings.closingScope")}</th>
                <th>{tr(dict, "settings.closingStartDate")}</th>
                <th>{tr(dict, "settings.closingEndDate")}</th>
                <th>{tr(dict, "settings.closingTitleLabel")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {closings.map((c: Record<string, unknown>) => {
                const id = String(c.id);
                const single = String(c.start_date) === String(c.end_date);
                return (
                  <tr key={id}>
                    <td style={{ fontWeight: 600 }}>
                      {scopeName(c)}
                      {c.note ? (
                        <span className="small muted" style={{ display: "block" }}>
                          {tr(dict, "feed.closingNoteMeta", { note: String(c.note) })}
                        </span>
                      ) : null}
                    </td>
                    <td>{fmtDateFor(locale, String(c.start_date), timeZone)}</td>
                    <td>{single ? "—" : fmtDateFor(locale, String(c.end_date), timeZone)}</td>
                    <td>{c.title ? String(c.title) : "—"}</td>
                    <td>
                      <div className="row" style={{ gap: 6, alignItems: "center" }}>
                        <Link
                          href={`/portal/settings/closings?edit=${id}`}
                          className="small"
                          style={{ fontWeight: 600 }}
                        >
                          {tr(dict, "settings.closingEdit")}
                        </Link>
                        <form action={cancelClosingDayAction}>
                          <input type="hidden" name="id" value={id} />
                          <button className="btn btn-ghost" type="submit" style={{ fontSize: 13 }}>
                            {tr(dict, "settings.closingCancel")}
                          </button>
                        </form>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
