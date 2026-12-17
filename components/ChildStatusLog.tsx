"use client";

import { useEffect, useRef, useState } from "react";
import { deleteChildStatusAction, saveChildStatusAction } from "@/lib/actions";
import { fmtDateFor, fmtTimeFor, tr, type Dict, type Locale } from "@/lib/i18n";
import StatusChipButton from "@/components/StatusChipButton";
import DeleteEntryButton from "@/components/DeleteEntryButton";

export type ChildStatusEntry = {
  id: string;
  kind: string;
  value: string;
  note: string | null;
  recorded_by_name: string | null;
  recorded_at: string;
  canDelete: boolean;
};

type SaveResult =
  | { ok: true; entry: ChildStatusEntry }
  | { ok: false; error: string };

type DeleteResult =
  | { ok: true; deletedId: string }
  | { ok: false; error: string };

const MOODS = ["happy", "okay", "fussy", "tired"] as const;
const DIAPERS = ["wet", "soiled", "dry"] as const;
const SLEEP_VALUES = ["fellAsleep", "wokeUp"] as const;
const SICK_VALUES = ["yes", "no"] as const;

function cap(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function moodLabel(dict: Dict, value: string): string {
  if (value === "happy" || value === "okay" || value === "fussy" || value === "tired") {
    return tr(dict, `profile.${value}`);
  }
  return cap(value);
}

function diaperLabel(dict: Dict, value: string): string {
  if (value === "wet") return tr(dict, "profile.wet");
  if (value === "soiled") return tr(dict, "profile.soiled");
  if (value === "dry") return tr(dict, "profile.dryCheck");
  return cap(value);
}

function valueLabel(kind: string, value: string, dict: Dict): string {
  if (kind === "sick" && value === "yes") return tr(dict, "child.feelingSick");
  if (kind === "sick" && value === "no") return tr(dict, "child.allGood");
  if (kind === "mood") return moodLabel(dict, value);
  if (kind === "diaper") return diaperLabel(dict, value);
  if (kind === "sleep") return value === "Fell asleep" || value === "Woke up" ? value : cap(value);
  return cap(value);
}

function kindLabel(kind: string, dict: Dict): string {
  if (kind === "mood") return tr(dict, "child.mood");
  if (kind === "sleep") return tr(dict, "child.sleep");
  if (kind === "diaper") return tr(dict, "child.diaper");
  if (kind === "sick") return tr(dict, "child.sickToday");
  return cap(kind);
}

function errorKey(code: string): string {
  if (code === "sleep_state") return "profile.statusSleepStateError";
  if (code === "no_sleep") return "profile.statusNoSleepError";
  if (code === "duplicate") return "profile.statusDuplicateError";
  if (code === "not_checked_in") return "profile.statusNotCheckedInError";
  if (code === "checked_out") return "profile.statusCheckedOutError";
  if (code === "delete_forbidden") return "profile.statusDeleteForbiddenError";
  return "profile.statusInvalidError";
}

// KID-2590: the daily status log saves and deletes through inline actions and
// updates its own list state, so the staff daily page keeps its scroll
// position instead of reloading on every chip tap.
export default function ChildStatusLog({
  childId,
  statusDate,
  initialEntries,
  dict,
  locale,
  timeZone,
}: {
  childId: string;
  statusDate: string;
  initialEntries: ChildStatusEntry[];
  dict: Dict;
  locale: Locale;
  timeZone: string;
}) {
  const [entries, setEntries] = useState(initialEntries);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [customPending, setCustomPending] = useState(false);
  const customFormRef = useRef<HTMLFormElement>(null);

  useEffect(() => setEntries(initialEntries), [initialEntries]);

  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);

  const save = async (fd: FormData): Promise<boolean> => {
    setError(null);
    setNotice(null);
    fd.set("inline", "1");
    try {
      const res = (await saveChildStatusAction(fd)) as SaveResult | undefined;
      if (res && res.ok) {
        setEntries((prev) => [res.entry, ...prev.filter((entry) => entry.id !== res.entry.id)]);
        return true;
      }
      const code = res && "error" in res ? res.error : "invalid";
      setError(t(errorKey(code)));
      return false;
    } catch (err) {
      console.error("Child status save failed:", err);
      setError(t("profile.statusInvalidError"));
      return false;
    }
  };

  const remove = async (fd: FormData): Promise<boolean> => {
    setError(null);
    setNotice(null);
    fd.set("inline", "1");
    try {
      const res = (await deleteChildStatusAction(fd)) as DeleteResult | undefined;
      if (res && res.ok) {
        setEntries((prev) => prev.filter((entry) => entry.id !== res.deletedId));
        setNotice(t("profile.statusDeleted"));
        return true;
      }
      const code = res && "error" in res ? res.error : "invalid";
      setError(t(errorKey(code)));
      return false;
    } catch (err) {
      console.error("Child status delete failed:", err);
      setError(t("profile.statusInvalidError"));
      return false;
    }
  };

  return (
    <>
      <h3 className="subtitle">
        {t("profile.statusLogForDate", { date: fmtDateFor(locale, statusDate, timeZone) })}
      </h3>
      <p className="small muted">{t("profile.loggedInstantly")}</p>
      {error && (
        <p
          role="alert"
          className="small"
          style={{ color: "#dc2626", fontWeight: 600, marginTop: 8 }}
        >
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="small"
          style={{ color: "#047857", fontWeight: 600, marginTop: 8 }}
        >
          {notice}
        </p>
      )}
      <div className="row mt-2">
        <div className="col">
          <div className="label">{t("profile.mood")}</div>
          <div className="row" style={{ gap: 6 }}>
            {MOODS.map((value) => (
              <form key={value} action={async (fd) => { await save(fd); }}>
                <input type="hidden" name="childId" value={childId} />
                <input type="hidden" name="kind" value="mood" />
                <input type="hidden" name="statusDate" value={statusDate} />
                <input type="hidden" name="value" value={value} />
                <StatusChipButton className="status-chip status-chip-mood">
                  {moodLabel(dict, value)}
                </StatusChipButton>
              </form>
            ))}
          </div>
        </div>
        <div className="col">
          <div className="label">{t("profile.diaper")}</div>
          <div className="row" style={{ gap: 6 }}>
            {DIAPERS.map((value) => (
              <form key={value} action={async (fd) => { await save(fd); }}>
                <input type="hidden" name="childId" value={childId} />
                <input type="hidden" name="kind" value="diaper" />
                <input type="hidden" name="statusDate" value={statusDate} />
                <input type="hidden" name="value" value={value} />
                <StatusChipButton className="status-chip status-chip-diaper">
                  {diaperLabel(dict, value)}
                </StatusChipButton>
              </form>
            ))}
          </div>
        </div>
        <div className="col">
          <div className="label">{t("profile.sleep")}</div>
          <div className="row" style={{ gap: 6 }}>
            {SLEEP_VALUES.map((value) => (
              <form key={value} action={async (fd) => { await save(fd); }}>
                <input type="hidden" name="childId" value={childId} />
                <input type="hidden" name="kind" value="sleep" />
                <input type="hidden" name="statusDate" value={statusDate} />
                <input type="hidden" name="value" value={t(`profile.${value}`)} />
                <StatusChipButton className="status-chip status-chip-sleep">
                  {t(`profile.${value}`)}
                </StatusChipButton>
              </form>
            ))}
          </div>
        </div>
        <div className="col">
          <div className="label">{t("profile.sick")}</div>
          <div className="row" style={{ gap: 6 }}>
            {SICK_VALUES.map((value) => (
              <form key={value} action={async (fd) => { await save(fd); }}>
                <input type="hidden" name="childId" value={childId} />
                <input type="hidden" name="kind" value="sick" />
                <input type="hidden" name="statusDate" value={statusDate} />
                <input type="hidden" name="value" value={value} />
                <StatusChipButton className="status-chip status-chip-sick">
                  {value === "yes" ? t("child.feelingSick") : t("child.allGood")}
                </StatusChipButton>
              </form>
            ))}
          </div>
        </div>
      </div>

      <form
        ref={customFormRef}
        onSubmit={async (event) => {
          event.preventDefault();
          const fd = new FormData(event.currentTarget);
          setCustomPending(true);
          const ok = await save(fd);
          if (ok) customFormRef.current?.reset();
          setCustomPending(false);
        }}
        className="row mt-3"
        style={{ alignItems: "flex-end" }}
      >
        <input type="hidden" name="childId" value={childId} />
        <input type="hidden" name="statusDate" value={statusDate} />
        <div className="col field">
          <label className="label">{t("profile.customEntry")}</label>
          <div className="row">
            <select className="select" name="kind" defaultValue="mood" style={{ maxWidth: 130 }}>
              <option value="mood">{t("profile.mood")}</option>
              <option value="diaper">{t("profile.diaper")}</option>
              <option value="sleep">{t("profile.sleep")}</option>
              <option value="sick">{t("profile.sick")}</option>
            </select>
            <input
              className="input"
              name="value"
              required
              placeholder="e.g. 'Rash on arm' or '12:45-13:30'"
            />
          </div>
        </div>
        <div className="col field">
          <label className="label">{t("profile.note")}</label>
          <input className="input" name="note" placeholder={t("profile.optional")} />
        </div>
        <div>
          <button className="btn btn-ghost" type="submit" disabled={customPending}>
            {customPending ? t("common.saving") : t("profile.logStatus")}
          </button>
        </div>
      </form>

      {entries.length === 0 ? (
        <p className="muted small mt-3">{t("profile.noStatusYet")}</p>
      ) : (
        <div className="mt-3" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {entries.map((entry) => (
            <div className="list-item small daily-log-item" key={entry.id}>
              <span className={`status-chip status-chip-${entry.kind}`}>
                {kindLabel(entry.kind, dict)}
              </span>
              <div>
                <strong>{valueLabel(entry.kind, entry.value, dict)}</strong>
                {entry.note ? <span className="muted"> — {entry.note}</span> : null}
              </div>
              <span className="muted">
                {entry.recorded_at ? fmtTimeFor(locale, entry.recorded_at, timeZone) || "—" : "—"}
                {entry.recorded_by_name ? ` · ${entry.recorded_by_name}` : ""}
              </span>
              {entry.canDelete && (
                <form
                  action={async (fd) => { await remove(fd); }}
                  style={{ marginLeft: 8 }}
                >
                  <input type="hidden" name="childId" value={childId} />
                  <input type="hidden" name="statusId" value={entry.id} />
                  <input type="hidden" name="statusDate" value={statusDate} />
                  <DeleteEntryButton
                    label={t("profile.deleteStatusEntry")}
                    confirmText={t("profile.deleteStatusConfirm")}
                  />
                </form>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
