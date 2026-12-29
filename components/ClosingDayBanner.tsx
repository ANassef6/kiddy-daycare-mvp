import { closingDatesLabel } from "@/lib/closing-days";
import { tr, type Dict } from "@/lib/i18n";

// KID-2568: the shared home-surface closure banner — reads the same
// closing-day registry the check-in gate enforces, via store.closingBannerFor
// (pages await the data; this component stays synchronous so static render
// never suspends). Renders null on open days.
export type ClosingBannerData = {
  instituteName: string;
  today: string;
  closings: { scope: string; roomName: string | null; startDate: string; endDate: string }[];
};

export default function ClosingDayBanner({ data, dict }: { data: ClosingBannerData; dict: Dict }) {
  if (!data || data.closings.length === 0) return null;
  return (
    <div id="closings" role="status" className="card" style={{ padding: "10px 12px", marginBottom: 16, borderLeft: "4px solid #b45309" }} dir="auto">
      {data.closings.map((c, i) => {
        const name =
          c.scope === "classroom"
            ? tr(dict, "feed.closingClassName", { room: c.roomName ?? "" })
            : data.instituteName;
        return (
          <p key={i} className="small" style={{ margin: 0, fontWeight: 600 }}>
            <bdi>{tr(dict, "feed.closingBody", { name, dates: closingDatesLabel(c.startDate, c.endDate) })}</bdi>
          </p>
        );
      })}
    </div>
  );
}
