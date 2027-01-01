// SQLite schema for the local zero-infra fallback. Mirrors
// supabase/migrations/0001_init.sql (Postgres) exactly.
import { normalizeSubdomainSlug } from "./subdomain";

// KID-2543: create an index only when every column it references exists.
// `CREATE TABLE IF NOT EXISTS` is a no-op on a pre-existing database, so an
// index in the first schema block can name a column that only an
// `ALTER TABLE ... ADD COLUMN` later in this function introduces. That throws
// "no such column" and aborts the entire schema pass, so every later migration
// (and the billing sweep) is skipped. These indexes are created at the end,
// behind this check, so fresh and legacy databases converge on one schema.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function createIndexIfColumns(db: any, table: string, columns: string[], sql: string): void {
  const info = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (info.length === 0) return;
  const present = new Set(info.map((c) => c.name));
  if (!columns.every((c) => present.has(c))) return;
  db.exec(sql);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sqliteSchema(db: any): void {
  db.exec(`
  CREATE TABLE IF NOT EXISTS institute (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    logo_url TEXT,
    brand_image_url TEXT,
    primary_color TEXT NOT NULL DEFAULT '#3B82F6',
    accent_color TEXT NOT NULL DEFAULT '#10B981',
    font TEXT NOT NULL DEFAULT 'Inter',
    opening_hours TEXT,
    closing_days TEXT,
    contact TEXT,
    address TEXT,
    -- KID-2437: mirror of supabase/migrations/0046 — the center's IANA
    -- timezone for every working-hours comparison (wall-clock and calendar).
    timezone TEXT NOT NULL DEFAULT 'Africa/Cairo',
    active INTEGER NOT NULL DEFAULT 1,
    -- KID-2435 v3: 'manual' or NULL. Billing no longer hard-disables (it
    -- yields read-only access); mirror of supabase/migrations/0049.
    disabled_reason TEXT,
    subdomain TEXT,
    -- KID-1329: mirror of supabase/migrations/0042 — the center-level
    -- "Allow parents to check in/out" toggle. 0 = off, anything else = on.
    allow_parent_check_inout INTEGER NOT NULL DEFAULT 1,
    -- KID-2570: the other three Parents settings toggles. Default ON so every
    -- existing center keeps the behavior it had before the settings revamp.
    -- 0 = off, anything else = on.
    allow_parent_media_tagging INTEGER NOT NULL DEFAULT 1,
    allow_parent_child_data INTEGER NOT NULL DEFAULT 1,
    allow_parent_child_contacts INTEGER NOT NULL DEFAULT 1,
    default_currency TEXT NOT NULL DEFAULT 'EGP',
    instapay_url TEXT,
    -- KID-2503: premises latitude/longitude + radius. Both coordinates unset
    -- means the check-in/out geofence is off (the historical behavior).
    premises_lat REAL,
    premises_lng REAL,
    geofence_radius_m INTEGER NOT NULL DEFAULT 150,
    -- KID-2554: operator-managed Demo-enforcement exemption. 0 = the normal
    -- KID-2552 limits apply; 1 = this daycare stays fully writable (trial
    -- read-only state, room/child caps and the bus gate do not apply).
    -- Mirror of supabase/migrations/0066.
    demo_exempt INTEGER NOT NULL DEFAULT 0,
    -- KID-2569: Communication settings. The newsfeed flag is the default for
    -- NEW posts (a poster can override per post). Messaging flags default ON
    -- to preserve current behavior; monitoring defaults OFF (opt-in).
    newsfeed_comments_enabled INTEGER NOT NULL DEFAULT 1,
    messaging_staff_parent_enabled INTEGER NOT NULL DEFAULT 1,
    messaging_staff_staff_enabled INTEGER NOT NULL DEFAULT 1,
    messaging_monitoring_enabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS branch (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT 'Main',
    address TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS room (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    branch_id TEXT REFERENCES branch(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    capacity INTEGER,
    colour TEXT NOT NULL DEFAULT '#3B82F6',
    photo_url TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS account (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'parent',
    staff_id TEXT,
    -- KID-2571: mirror of supabase/migrations/0068 — the custom role assigned
    -- to this staff-side account. NULL = the built-in account role (owner /
    -- admin / staff) behaves exactly as before; nothing gains access it
    -- didn't have. The owner is never assigned a role (implicitly all-access).
    role_id TEXT REFERENCES role(id) ON DELETE SET NULL,
    pin TEXT,
    language TEXT NOT NULL DEFAULT 'en',
    auth_user_id TEXT,
    email_confirmed INTEGER NOT NULL DEFAULT 1,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- KID-2571: one custom role per institute. permissions is a JSON array of
  -- page keys from the KID-2571 catalog (lib/permissions.ts), grouped by the
  -- sidebar's main label in the role builder. is_system marks immutable
  -- built-in rows (seeded only if ever needed — the built-in admin/staff
  -- levels are constants today, not rows). Mirror of
  -- supabase/migrations/0068.
  CREATE TABLE IF NOT EXISTS role (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    is_system INTEGER NOT NULL DEFAULT 0,
    permissions TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS staff (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'carer',
    photo_url TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    email TEXT,
    phone TEXT,
    bio TEXT,
    status TEXT,
    status_note TEXT,
    status_at TEXT,
    last_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS staff_room (
    staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
    room_id TEXT NOT NULL REFERENCES room(id) ON DELETE CASCADE,
    PRIMARY KEY (staff_id, room_id)
  );

  CREATE TABLE IF NOT EXISTS child (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    branch_id TEXT REFERENCES branch(id) ON DELETE CASCADE,
    room_id TEXT REFERENCES room(id) ON DELETE SET NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    dob TEXT,
    gender TEXT,
    photo_url TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    last_date TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS enrollment (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    start_date TEXT,
    status TEXT NOT NULL DEFAULT 'enrolled',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS child_health (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    allergies TEXT,
    conditions TEXT,
    notes TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS contact (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL,
    relationship TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    is_pickup INTEGER NOT NULL DEFAULT 0,
    is_emergency INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS family_member (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'parent',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS invite (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    child_id TEXT REFERENCES child(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    code TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    email_sent_at TEXT,
    email_error TEXT,
    resend_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_invite_email_status ON invite (email, status);
  CREATE INDEX IF NOT EXISTS idx_invite_code ON invite (code);

  CREATE TABLE IF NOT EXISTS check_in (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
    is_edit INTEGER NOT NULL DEFAULT 0,
    -- KID-2503: coordinates captured for the geofence audit trail. NULL when
    -- the center has no fence configured or the writer was an admin override.
    lat REAL,
    lng REAL,
    accuracy_m REAL,
    geofence_override INTEGER NOT NULL DEFAULT 0,
    -- Shared by KID-2447 and KID-2448: NULL = manual/staff/parent write;
    -- 'auto_end_of_day' = written by the end-of-working-hours sweep with no
    -- pickup person (migration 0051_kid2447_auto_checkout_source.sql); 'bus' =
    -- a bus off-bus transition auto-checked the child in/out (migration
    -- 0054_kid2448_bus_cycle.sql).
    source TEXT
  );

  CREATE TABLE IF NOT EXISTS attendance_schedule (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    day_of_week INTEGER,
    planned_in TEXT,
    planned_out TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- KID-489 item 5 (KID-494): bus on/off ledger (mirror of
  -- supabase/migrations/0035_kid494_bus_status.sql). Today's bus status is
  -- derived from the latest event of the day; the auto flag marks
  -- system-written (close+2h sweep) transitions.
  CREATE TABLE IF NOT EXISTS bus_event (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('on', 'off')),
    auto INTEGER NOT NULL DEFAULT 0,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_bus_event_child ON bus_event (child_id, recorded_at DESC);

  -- KID-2568: planned closing-day registry (mirror of
  -- supabase/migrations/0068_kid2568_closing_days.sql). daycare- or
  -- classroom-scoped single dates / inclusive date ranges; the legacy
  -- institute.closing_days seed column is absorbed into these rows in code.
  CREATE TABLE IF NOT EXISTS closing_day (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    scope TEXT NOT NULL DEFAULT 'daycare',
    room_id TEXT REFERENCES room(id) ON DELETE CASCADE,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    title TEXT,
    note TEXT,
    created_by TEXT REFERENCES account(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_closing_day_institute ON closing_day (institute_id);
  CREATE INDEX IF NOT EXISTS idx_closing_day_room ON closing_day (room_id);

  CREATE TABLE IF NOT EXISTS child_status (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    note TEXT,
    recorded_by_account_id TEXT REFERENCES account(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_child_status ON child_status (child_id, recorded_at DESC);

  CREATE TABLE IF NOT EXISTS daily_report (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    report_date TEXT NOT NULL,
    summary TEXT,
    observation TEXT,
    mood TEXT,
    meal TEXT,
    sleep TEXT,
    diaper TEXT,
    sick INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    created_by_account_id TEXT REFERENCES account(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (child_id, report_date)
  );

  CREATE TABLE IF NOT EXISTS newsfeed_post (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    media_url TEXT,
    -- KID-2569: per-post override of the center's newsfeed comments switch.
    -- Defaulted from institute.newsfeed_comments_enabled at creation.
    allow_comments INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS newsfeed_tag (
    post_id TEXT NOT NULL REFERENCES newsfeed_post(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, child_id)
  );

  CREATE TABLE IF NOT EXISTS newsfeed_like (
    post_id TEXT NOT NULL REFERENCES newsfeed_post(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, account_id)
  );

  CREATE TABLE IF NOT EXISTS newsfeed_comment (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES newsfeed_post(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS message (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    sender_account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    recipient_account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    thread_id TEXT,
    attachment_url TEXT,
    attachment_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- KID-56: group/class threads + per-thread participants.
  CREATE TABLE IF NOT EXISTS message_thread (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    title TEXT,
    is_group INTEGER NOT NULL DEFAULT 0,
    created_by_account_id TEXT REFERENCES account(id),
    attachment_url TEXT,
    attachment_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS message_thread_participant (
    thread_id TEXT NOT NULL REFERENCES message_thread(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    archived_at TEXT,
    PRIMARY KEY (thread_id, account_id)
  );

  -- KID-2569: monitoring audit trail — one row per owner/admin view of a
  -- staff <-> parent thread on the monitoring surface (mirror of
  -- supabase/migrations/0070_kid2569_communication_settings.sql).
  CREATE TABLE IF NOT EXISTS message_thread_view_log (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES message_thread(id) ON DELETE CASCADE,
    viewer_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    viewer_name TEXT,
    viewed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_thread_view_log_institute
    ON message_thread_view_log (institute_id, viewed_at DESC);
  CREATE INDEX IF NOT EXISTS idx_thread_view_log_thread
    ON message_thread_view_log (thread_id, viewed_at DESC);

  -- KID-2543: idx_message_thread is created at the end, after message.thread_id
  -- is guaranteed to exist on legacy databases.
  CREATE INDEX IF NOT EXISTS idx_message_unread ON message (recipient_account_id, read);

  CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    child_id TEXT REFERENCES child(id) ON DELETE CASCADE,
    account_id TEXT REFERENCES account(id) ON DELETE CASCADE,
    -- KID-2487: set when this row is a child link for a newsfeed post photo.
    post_id TEXT REFERENCES newsfeed_post(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'image',
    caption TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- KID-2543: idx_media_post is created at the end, after media.post_id exists.
  CREATE INDEX IF NOT EXISTS idx_media_child ON media (institute_id, child_id);

  CREATE TABLE IF NOT EXISTS consent_request (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT,
    child_id TEXT REFERENCES child(id) ON DELETE CASCADE,
    -- KID-2494: one value per send, so a classroom request can show every
    -- recipient together. Backfilled to the row id for older single rows.
    batch_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    -- KID-2494: who answered and when, for the per-recipient tracking list.
    responded_at TEXT,
    responded_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_consent_request_institute ON consent_request (institute_id);
  CREATE INDEX IF NOT EXISTS idx_consent_request_child ON consent_request (child_id);
  -- KID-2543: idx_consent_request_batch is created at the end, after
  -- consent_request.batch_id exists.

  CREATE TABLE IF NOT EXISTS incident_report (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    type TEXT NOT NULL DEFAULT 'incident',
    description TEXT NOT NULL,
    acknowledged INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS contact_request (
    id TEXT PRIMARY KEY,
    institute_id TEXT REFERENCES institute(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    role TEXT NOT NULL DEFAULT 'parent',
    interest TEXT NOT NULL DEFAULT 'demo',
    message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    email_sent_at TEXT,
    email_error TEXT
  );
  CREATE TABLE IF NOT EXISTS event (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    event_date TEXT NOT NULL,
    start_time TEXT,
    end_time TEXT,
    location TEXT,
    description TEXT,
    created_by_account_id TEXT REFERENCES account(id),
    classroom_id TEXT REFERENCES room(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS media_event (
    event_id TEXT NOT NULL REFERENCES event(id) ON DELETE CASCADE,
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    PRIMARY KEY (event_id, media_id)
  );

  CREATE TABLE IF NOT EXISTS form_template (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'form',
    title TEXT NOT NULL,
    description TEXT,
    fields_json TEXT NOT NULL DEFAULT '[]',
    created_by_account_id TEXT REFERENCES account(id),
    audience_channel TEXT,
    audience_room_ids TEXT,
    audience_child_ids TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS form_response (
    id TEXT PRIMARY KEY,
    form_id TEXT NOT NULL REFERENCES form_template(id) ON DELETE CASCADE,
    account_id TEXT REFERENCES account(id),
    child_id TEXT REFERENCES child(id) ON DELETE CASCADE,
    answers_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'new',
    -- KID-2587: per-respondent dedupe key ('account:<id>' / 'anon:<uuid>').
    -- Legacy duplicate rows keep NULL and are kept (mirror of migration 0072).
    respondent_key TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tag (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#3B82F6',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS child_tag (
    tag_id TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    PRIMARY KEY (tag_id, child_id)
  );

  CREATE TABLE IF NOT EXISTS drive_file (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    url TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'file',
    size_bytes INTEGER,
    description TEXT,
    child_id TEXT REFERENCES child(id) ON DELETE CASCADE,
    uploaded_by_account_id TEXT REFERENCES account(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS curriculum_area (
    id TEXT PRIMARY KEY,
    institute_id TEXT REFERENCES institute(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS curriculum_learning_point (
    id TEXT PRIMARY KEY,
    area_id TEXT NOT NULL REFERENCES curriculum_area(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    age_group TEXT NOT NULL DEFAULT '0-1y',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS curriculum_milestone (
    id TEXT PRIMARY KEY,
    learning_point_id TEXT NOT NULL REFERENCES curriculum_learning_point(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    age_group TEXT NOT NULL DEFAULT '0-1y',
    description TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_lp_area ON curriculum_learning_point (area_id);
  CREATE INDEX IF NOT EXISTS idx_milestone_lp ON curriculum_milestone (learning_point_id);

  CREATE TABLE IF NOT EXISTS learning_observation (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    account_id TEXT REFERENCES account(id),
    kind TEXT NOT NULL DEFAULT 'observation',
    title TEXT,
    body TEXT NOT NULL,
    age_group TEXT,
    curriculum_goal_ids TEXT,
    learning_point_id TEXT REFERENCES curriculum_learning_point(id) ON DELETE SET NULL,
    milestone_id TEXT REFERENCES curriculum_milestone(id) ON DELETE SET NULL,
    recorded_at TEXT,
    -- KID-2618: JSON array of { ref, name, kind } private media attachments.
    attachments TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS support_ticket (
    id TEXT PRIMARY KEY,
    institute_id TEXT REFERENCES institute(id) ON DELETE CASCADE,
    account_id TEXT REFERENCES account(id),
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS child_billing (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'CAD',
    period TEXT,
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    payment_link TEXT,
    -- KID-489 item 3 (KID-492): the parent's payment-proof upload (mirror of
    -- supabase/migrations/0034_kid489_payment_proof.sql). Nullable — invoices
    -- without a proof keep their pre-KID-492 shape. An upload never writes
    -- the status; the admin stays the only status writer.
    payment_proof_url TEXT,
    payment_proof_uploaded_at TEXT,
    payment_reference TEXT,
    -- KID-2644 + KID-2642: stamped when the invoice is marked paid — the
    -- days-to-collect moment for reminders analytics and the cash-basis
    -- collection month for the owner profit view. Legacy databases get the
    -- column via the ALTER below (mirror of 0075_kid2644_reminders.sql /
    -- 0075_kid2642_owner_expenses.sql).
    paid_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_billing_child ON child_billing (child_id);
  CREATE INDEX IF NOT EXISTS idx_event_date ON event (institute_id, event_date);
  -- KID-2543: idx_event_classroom is created at the end, after event.classroom_id
  -- exists.
  CREATE INDEX IF NOT EXISTS idx_drive_child ON drive_file (child_id);
  CREATE INDEX IF NOT EXISTS idx_obs_child ON learning_observation (child_id);
  CREATE INDEX IF NOT EXISTS idx_form_resp_form ON form_response (form_id);

  CREATE TABLE IF NOT EXISTS homework (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    child_id TEXT REFERENCES child(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS supply_request (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    child_id TEXT REFERENCES child(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    unit TEXT NOT NULL DEFAULT 'pcs',
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'needed',
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS staff_schedule (
    id TEXT PRIMARY KEY,
    staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
    day_of_week INTEGER NOT NULL DEFAULT 1,
    -- KID-2483: mirror of supabase/migrations/0056 — NULL is the weekly
    -- pattern, an ISO date is a one-off shift that overrides it.
    schedule_date TEXT,
    start_time TEXT NOT NULL DEFAULT '08:00',
    end_time TEXT NOT NULL DEFAULT '16:00',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_schedule_staff ON staff_schedule (staff_id);
  -- KID-2543: idx_schedule_date is created at the end, after
  -- staff_schedule.schedule_date exists.
  CREATE INDEX IF NOT EXISTS idx_schedule_staff_day ON staff_schedule (staff_id, day_of_week);

  -- KID-2483: mirror of supabase/migrations/0056 — the rooms worked per shift.
  CREATE TABLE IF NOT EXISTS staff_schedule_room (
    schedule_id TEXT NOT NULL REFERENCES staff_schedule(id) ON DELETE CASCADE,
    room_id TEXT NOT NULL REFERENCES room(id) ON DELETE CASCADE,
    PRIMARY KEY (schedule_id, room_id)
  );
  CREATE INDEX IF NOT EXISTS idx_schedule_room_room ON staff_schedule_room (room_id);

  CREATE TABLE IF NOT EXISTS notification_pref (
    account_id TEXT NOT NULL,
    activity TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'inapp',
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (account_id, activity, channel)
  );

  -- KID-474: durable notifications with per-account read state (mirror of
  -- supabase/migrations/0031_parent_notifications.sql). The ref column is the
  -- stable per-source-event emission id, unique per account so a replayed
  -- write can never produce a duplicate item.
  CREATE TABLE IF NOT EXISTS notification (
    id TEXT PRIMARY KEY,
    institute_id TEXT REFERENCES institute(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    activity TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'activity',
    payload TEXT NOT NULL DEFAULT '{}',
    ref TEXT NOT NULL DEFAULT '',
    read_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, ref)
  );

  CREATE TABLE IF NOT EXISTS staff_status (
    id TEXT PRIMARY KEY,
    staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    note TEXT,
    -- KID-2503: geofence audit data for staff check-in/out.
    lat REAL,
    lng REAL,
    accuracy_m REAL,
    geofence_override INTEGER NOT NULL DEFAULT 0,
    created_by_account_id TEXT REFERENCES account(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_staff_status ON staff_status (staff_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_staff_schedule_staff_day ON staff_schedule (staff_id, day_of_week);
  CREATE INDEX IF NOT EXISTS idx_notification_account_recent ON notification (account_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_notification_unread ON notification (account_id, read_at);

  -- KID-480: web push subscriptions (mirror of
  -- supabase/migrations/0043_push_subscriptions.sql). One row per browser
  -- registration; endpoint is UNIQUE so subscribe upserts by it. Per-activity
  -- delivery gating stays in notification_pref (channel 'push'), and the
  -- sender lazily deletes stale rows when the push service reports 404/410.
  CREATE TABLE IF NOT EXISTS push_subscription (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_push_subscription_account
    ON push_subscription (account_id);
  CREATE INDEX IF NOT EXISTS idx_billing_institute ON child_billing (institute_id, due_date);
  -- KID-2543: idx_form_resp_status is created at the end, after
  -- form_response.status exists.
  CREATE INDEX IF NOT EXISTS idx_child_status ON child (institute_id, status);
  CREATE INDEX IF NOT EXISTS idx_child_last_date ON child (last_date);
  -- KID-2543: idx_staff_last_date is created at the end, after staff.last_date
  -- exists.

  -- KID-113: audit log for admin "Resend activation" attempts.
  CREATE TABLE IF NOT EXISTS activation_resend_log (
    id TEXT PRIMARY KEY,
    target_email TEXT NOT NULL,
    admin_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    channel TEXT NOT NULL DEFAULT 'supabase',
    status TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_activation_resend_email ON activation_resend_log (target_email, created_at);
  CREATE INDEX IF NOT EXISTS idx_activation_resend_admin ON activation_resend_log (admin_account_id, created_at);

  -- KID-236: audit trail for the platform operator's "Enter as admin" view.
  -- Mirror of supabase/migrations/0026_platform_access_log.sql: one row per
  -- enter / exit / refused event; the partial unique index on the nonce makes
  -- grant consumption atomic, so a replayed single-use grant can never start
  -- a second operator-view session (refusal rows keep the nonce NULL so they
  -- never consume the grant they name).
  CREATE TABLE IF NOT EXISTS platform_access_log (
    id TEXT PRIMARY KEY,
    event TEXT NOT NULL CHECK (event IN ('enter', 'exit', 'refused')),
    operator_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    operator_email TEXT NOT NULL,
    institute_id TEXT,
    nonce TEXT,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_platform_access_institute ON platform_access_log (institute_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_platform_access_operator ON platform_access_log (operator_email, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS uq_platform_access_nonce ON platform_access_log (nonce) WHERE nonce IS NOT NULL;

  -- KID-244: mirror of supabase/migrations/0027_daycare_billing.sql — one row
  -- per institute with its subscription settings (plan + EGP amounts); the
  -- signup month stays free because the store writes first_cycle_start as the
  -- 1st of the month AFTER created_at. Existing institutes are backfilled to
  -- these same defaults in the block below.
  CREATE TABLE IF NOT EXISTS daycare_billing (
    institute_id TEXT PRIMARY KEY REFERENCES institute(id) ON DELETE CASCADE,
    plan TEXT NOT NULL DEFAULT 'demo' CHECK (plan IN ('demo', 'monthly')),
    monthly_rate_egp INTEGER NOT NULL DEFAULT 500,
    per_child_rate_egp INTEGER NOT NULL DEFAULT 50,
    free_child_threshold INTEGER NOT NULL DEFAULT 10,
    first_cycle_start TEXT,
    founding_client INTEGER NOT NULL DEFAULT 0,
    founding_started_at TEXT,
    pilot_end_date TEXT,
    -- KID-2435 v3: last day of the paid month (mirror of 0049). NULL = active.
    cancel_at TEXT,
    -- KID-2435: the contracted band, or '' for automatic (cycle-peak) band
    -- selection (mirror of 0052).
    band_key TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_daycare_billing_plan ON daycare_billing (plan);

  -- KID-2435 v3: mirror of supabase/migrations/0050_kid2435_branch_billing.sql
  -- — the branch is the subscription record (pricing plan v3, billing rule
  -- 12). One row per branch with its own plan, cycle, founding status, pilot
  -- dates and cancellation date. daycare_billing stays as the group-level
  -- defaults row the create form and owner portal read.
  CREATE TABLE IF NOT EXISTS branch_billing (
    branch_id TEXT PRIMARY KEY REFERENCES branch(id) ON DELETE CASCADE,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    plan TEXT NOT NULL DEFAULT 'demo' CHECK (plan IN ('demo', 'monthly', 'annual')),
    monthly_rate_egp INTEGER NOT NULL DEFAULT 500,
    per_child_rate_egp INTEGER NOT NULL DEFAULT 50,
    free_child_threshold INTEGER NOT NULL DEFAULT 10,
    first_cycle_start TEXT,
    founding_client INTEGER NOT NULL DEFAULT 0,
    founding_started_at TEXT,
    pilot_end_date TEXT,
    cancel_at TEXT,
    -- KID-2435: the contracted band, or '' for automatic (cycle-peak) band
    -- selection (mirror of 0052).
    band_key TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_branch_billing_institute ON branch_billing (institute_id);
  CREATE INDEX IF NOT EXISTS idx_branch_billing_plan ON branch_billing (plan);
  CREATE INDEX IF NOT EXISTS idx_branch_billing_founding ON branch_billing (founding_client);
  -- KID-2543: idx_branch_billing_band is created at the end, after
  -- branch_billing.band_key exists.

  -- KID-245: mirror of supabase/migrations/0028_daycare_invoice.sql — one
  -- invoice per billed cycle, (institute_id, cycle_month) unique so the lazy
  -- generator stays idempotent. cycle_month is the FIRST month of the billed
  -- cycle (YYYY-MM). Billing is monthly only (KID-2435 v3); the plan CHECK
  -- keeps 'annual' so historic rows still read. Amounts are integers in EGP; the formula
  -- fields snapshot the configuration the invoice was computed with, and
  -- total_amount is manually overridable before payment (manual_adjustment
  -- carries the operator's note). Lifecycle: pending -> overdue (past
  -- due_date, daycare auto-disabled) -> paid (daycare re-activated).
  CREATE TABLE IF NOT EXISTS daycare_invoice (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    -- KID-2435 v3: the branch subscription this invoice belongs to (mirror of
    -- 0050). Nullable for legacy rows the migration backfills to Main.
    branch_id TEXT REFERENCES branch(id) ON DELETE CASCADE,
    cycle_month TEXT NOT NULL,
    plan TEXT NOT NULL DEFAULT 'monthly' CHECK (plan IN ('demo', 'monthly', 'annual')),
    max_active_children INTEGER NOT NULL DEFAULT 0,
    billable_children INTEGER NOT NULL DEFAULT 0,
    flat_rate_amount INTEGER NOT NULL DEFAULT 0,
    incremental_rate INTEGER NOT NULL DEFAULT 0,
    incremental_amount INTEGER NOT NULL DEFAULT 0,
    total_amount INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'EGP',
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'overdue')),
    paid_at TEXT,
    manual_adjustment TEXT,
    -- KID-737: the daycare owner's subscription-payment proof (mirror of
    -- supabase/migrations/0037_kid737_platform_payment.sql). Nullable —
    -- invoices without a proof keep their pre-KID-737 shape. An upload never
    -- writes the status; the operator stays the only status writer.
    payment_proof_url TEXT,
    payment_proof_uploaded_at TEXT,
    payment_reference TEXT,
    -- KID-2435: pricing-v2 snapshot (mirror of migration 0047). The historic
    -- formula columns stay; these record the configured band and founding/
    -- glide/credit values the invoice was issued with.
    band_key TEXT NOT NULL DEFAULT '',
    band_name TEXT NOT NULL DEFAULT '',
    standard_monthly_egp INTEGER NOT NULL DEFAULT 0,
    standard_amount_egp INTEGER NOT NULL DEFAULT 0,
    applied_monthly_rate_exact REAL NOT NULL DEFAULT 0,
    applied_monthly_rate INTEGER NOT NULL DEFAULT 0,
    founding_applied INTEGER NOT NULL DEFAULT 0,
    founding_term_index INTEGER NOT NULL DEFAULT 0,
    glide_capped INTEGER NOT NULL DEFAULT 0,
    pilot_credit_egp INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- KID-2543: uq_daycare_invoice_branch_cycle and idx_daycare_invoice_branch
  -- are created at the end, after daycare_invoice.branch_id is guaranteed to
  -- exist on legacy databases.
  CREATE INDEX IF NOT EXISTS idx_daycare_invoice_status_due
    ON daycare_invoice (status, due_date);
  CREATE INDEX IF NOT EXISTS idx_daycare_invoice_institute
    ON daycare_invoice (institute_id, cycle_month DESC);

  -- KID-2434/2435: mirror of the pricing-band migrations — the six
  -- operator-editable standard monthly bands plus the demo and founding-
  -- cohort policy. KID-2435 v3 dropped the annual product entirely. The seed
  -- rows are the approved KID-2433 monthly values.
  CREATE TABLE IF NOT EXISTS pricing_band (
    key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    min_children INTEGER NOT NULL CHECK (min_children >= 1),
    max_children INTEGER CHECK (max_children IS NULL OR max_children >= min_children),
    monthly_egp INTEGER NOT NULL CHECK (monthly_egp >= 0),
    per_child_overage_egp INTEGER NOT NULL DEFAULT 0 CHECK (per_child_overage_egp >= 0),
    founding_monthly_egp INTEGER CHECK (founding_monthly_egp IS NULL OR founding_monthly_egp >= 0),
    bus_tracking_included INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_pricing_band_order ON pricing_band (sort_order);

  CREATE TABLE IF NOT EXISTS pricing_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  INSERT OR IGNORE INTO pricing_band
    (key, name, min_children, max_children, monthly_egp,
     per_child_overage_egp, founding_monthly_egp, bus_tracking_included, sort_order)
  VALUES
    ('seed', 'Seed', 1, 15, 600, 0, 510, 1, 1),
    ('core', 'Core', 16, 30, 950, 0, 810, 1, 2),
    ('standard', 'Standard', 31, 50, 1400, 0, 1190, 1, 3),
    ('plus', 'Plus', 51, 80, 1900, 0, 1620, 1, 4),
    ('enterprise', 'Enterprise', 81, 120, 2500, 0, 2130, 1, 5),
    ('enterprise_plus', 'Enterprise+', 121, NULL, 2500, 20, NULL, 1, 6);

  INSERT OR IGNORE INTO pricing_config (key, value) VALUES
    ('demo.trial_days', '30'),
    ('demo.room_limit', '1'),
    ('demo.child_limit', '20'),
    ('demo.branded_app', '1'),
    -- KID-2552 (pricing plan v3 rule 10): bus tracking is excluded from Demo.
    ('demo.bus_tracking', '0'),
    ('founding.enabled', '1'),
    ('founding.cap', '10'),
    ('founding.offer_days', '90'),
    ('founding.launch_date', ''),
    ('founding.pilot_fee_egp', '350'),
    ('founding.pilot_days', '30'),
    ('founding.pilot_room_limit', '1'),
    ('founding.pilot_child_limit', '20'),
    ('founding.pilot_credit_days', '14'),
    ('billing.grace_days', '7');

  -- KID-258 A1 (KID-264): mirror of supabase/migrations/
  -- 0029_enhancement_request.sql — the daycare owner's "Enhancements
  -- requests" record. The app never calls the sync target; the Vikunja sync
  -- agent writes Vikunja results back through the write-back route. Lifecycle:
  -- queued -> linear_created -> synced (terminal); sync_error is a retryable
  -- OPEN state. customer_request is the denormalized daycare NAME (e.g.
  -- "Sunshine") captured at submit time so the sync agent never needs a
  -- second tenant lookup.
  CREATE TABLE IF NOT EXISTS enhancement_request (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'linear_created', 'synced', 'sync_error')),
    linear_issue_id TEXT,
    linear_issue_url TEXT,
    priority TEXT,
    estimate INTEGER,
    due_date TEXT,
    expected_delivery TEXT,
    sync_error_detail TEXT,
    customer_request TEXT,
    requested_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_synced_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_enhancement_request_institute
    ON enhancement_request (institute_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_enhancement_request_status
    ON enhancement_request (status, created_at);
  CREATE INDEX IF NOT EXISTS idx_enhancement_request_requested_by
    ON enhancement_request (requested_by_account_id);
  -- One OPEN request per (daycare, exact title) — the schema-level half of
  -- the A1 de-dup (the action gives the friendly message; this makes a
  -- concurrent-submit race impossible even if both queries pass).
  CREATE UNIQUE INDEX IF NOT EXISTS uq_enhancement_request_open_title
    ON enhancement_request (institute_id, title)
    WHERE status <> 'synced';

  -- KID-477: mirror of supabase/migrations/0030_audit_event.sql — one row per
  -- user-visible mutation (institute-scoped, add-only, never read for
  -- behavior). metadata/request_path are TEXT on both engines so the JSON
  -- payload stays byte-compatible.
  CREATE TABLE IF NOT EXISTS audit_event (
    id TEXT PRIMARY KEY,
    institute_id TEXT REFERENCES institute(id) ON DELETE CASCADE,
    actor_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    actor_name TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    summary TEXT NOT NULL DEFAULT '',
    metadata TEXT,
    request_path TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_audit_institute_created ON audit_event (institute_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_event (entity_type, entity_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_event (actor_account_id, created_at DESC);

  -- KID-481: mirror of supabase/migrations/0044_tool_usage_event.sql — one row
  -- per recorded tool usage (KID-481 Insights). Same event style as
  -- audit_event above: add-only, tenant-scoped, bounded JSON metadata.
  -- occurred_at stays TEXT on SQLite (identity with every other table here);
  -- toolInsights() compares it lexicographically like listAuditEvents does.
  CREATE TABLE IF NOT EXISTS tool_usage_event (
    id TEXT PRIMARY KEY,
    institute_id TEXT REFERENCES institute(id) ON DELETE CASCADE,
    account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    tool_key TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'portal',
    metadata TEXT,
    occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_tool_usage_institute_when ON tool_usage_event (institute_id, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tool_usage_tool_when ON tool_usage_event (tool_key, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tool_usage_account_when ON tool_usage_event (account_id, occurred_at DESC);

  -- KID-737: mirror of supabase/migrations/0037_kid737_platform_payment.sql
  -- part 1 — the platform-wide operator settings (tenant-less: it lives
  -- outside any institute). KID-737 writes exactly one row, key
  -- 'instapay_url' (lib/platform-settings.ts); deleting the row is how a
  -- cleared link is represented.
  CREATE TABLE IF NOT EXISTS platform_setting (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '',
    updated_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- KID-745: mirror of supabase/migrations/0038_kid745_contract.sql — one
  -- row per daycare holding its contract draft (content task) and the
  -- CURRENT signed contract. The signed columns (url + file name + date +
  -- uploader) always move together: an upload replaces the whole snapshot,
  -- never a stale piece of it. uploaded_by_account_id is SET NULL so
  -- deleting an account never breaks the contract row.
  CREATE TABLE IF NOT EXISTS daycare_contract (
    institute_id TEXT PRIMARY KEY REFERENCES institute(id) ON DELETE CASCADE,
    template_version TEXT,
    draft_url TEXT,
    draft_url_ar TEXT,
    draft_url_en TEXT,
    draft_generated_at TEXT,
    signed_url TEXT,
    signed_file_name TEXT,
    signed_uploaded_at TEXT,
    uploaded_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- KID-2478: mirror of supabase/migrations/0055_kid2478_bulk_upload.sql —
  -- one row per Excel upload (children or staff) with the bounded JSON report
  -- the operator downloads afterwards. details never holds passwords.
  CREATE TABLE IF NOT EXISTS bulk_upload (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('children', 'staff')),
    actor_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    file_name TEXT NOT NULL DEFAULT '',
    total_rows INTEGER NOT NULL DEFAULT 0,
    created_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    details TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_bulk_upload_institute
    ON bulk_upload (institute_id, created_at DESC);

  -- KID-2644: mirror of supabase/migrations/0075_kid2644_reminders.sql —
  -- per-institute reminder configuration (fee offsets + attendance cutoff),
  -- the parent's per-notification answer, and per-account digest/quiet-hour
  -- preferences. A response never changes an invoice status.
  CREATE TABLE IF NOT EXISTS reminder_setting (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    fee_before_days INTEGER NOT NULL DEFAULT 3,
    fee_on_due INTEGER NOT NULL DEFAULT 1,
    fee_after_days INTEGER NOT NULL DEFAULT 5,
    attendance_cutoff TEXT NOT NULL DEFAULT '09:00',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_reminder_setting_institute
    ON reminder_setting (institute_id);

  CREATE TABLE IF NOT EXISTS reminder_response (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    notification_id TEXT NOT NULL REFERENCES notification(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    child_id TEXT REFERENCES child(id) ON DELETE SET NULL,
    billing_id TEXT REFERENCES child_billing(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    response TEXT NOT NULL,
    will_pay_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_reminder_response_unique
    ON reminder_response (notification_id, account_id);
  CREATE INDEX IF NOT EXISTS idx_reminder_response_institute
    ON reminder_response (institute_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS reminder_pref (
    account_id TEXT PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
    digest_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_start TEXT,
    quiet_end TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- KID-2647: mirror of supabase/migrations/0076_kid2647_push_delivery.sql —
  -- one row per web-push send attempt (per account subscription) with the
  -- delivery outcome and the short failure reason, so the owner analytics
  -- can report an honest push delivery-failure rate. Written best-effort by
  -- the sender in lib/push.ts.
  CREATE TABLE IF NOT EXISTS push_delivery (
    id TEXT PRIMARY KEY,
    institute_id TEXT REFERENCES institute(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    activity TEXT,
    kind TEXT NOT NULL,
    ref TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    outcome TEXT NOT NULL CHECK (outcome IN ('delivered', 'failed')),
    last_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_push_delivery_institute
    ON push_delivery (institute_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_push_delivery_account
    ON push_delivery (account_id, created_at DESC);

  -- KID-2640: mirror of supabase/migrations/0077_kid2640_push_device.sql —
  -- native-app device tokens (FCM/APNs). A token is unique per platform so a
  -- re-registration or a different account on the same install re-points the
  -- row. Sent through FCM HTTP v1 / APNs by lib/push.ts alongside web-push.
  CREATE TABLE IF NOT EXISTS push_device (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('android', 'ios')),
    token TEXT NOT NULL,
    device_id TEXT,
    app_version TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_push_device_token
    ON push_device (platform, token);
  CREATE INDEX IF NOT EXISTS idx_push_device_account
    ON push_device (account_id);
  CREATE INDEX IF NOT EXISTS idx_push_device_install
    ON push_device (platform, device_id);

  -- KID-2642: mirror of supabase/migrations/0075_kid2642_owner_expenses.sql —
  -- the owner-only expense ledger, its categories, the monthly recurrence
  -- confirmations and the month-close lock. The owner profit view is
  -- cash-basis and month-bounded by the CENTER timezone: expense_date is the
  -- center-local YYYY-MM-DD the owner picked, so month grouping is the date
  -- prefix; child_billing.paid_at (below) carries the collection moment for
  -- fee income.
  CREATE TABLE IF NOT EXISTS expense_category (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'expense',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_category_name
    ON expense_category (institute_id, name);

  CREATE TABLE IF NOT EXISTS expense (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    branch_id TEXT REFERENCES branch(id) ON DELETE SET NULL,
    category_id TEXT REFERENCES expense_category(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'expense',
    expense_date TEXT NOT NULL,
    vendor TEXT,
    amount_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT,
    vat_cents INTEGER NOT NULL DEFAULT 0,
    payment_method TEXT NOT NULL DEFAULT 'cash',
    status TEXT NOT NULL DEFAULT 'approved',
    paid INTEGER NOT NULL DEFAULT 1,
    note TEXT,
    receipt_ref TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    source_id TEXT,
    submitted_by TEXT REFERENCES account(id),
    approved_by TEXT REFERENCES account(id),
    approved_at TEXT,
    created_by TEXT REFERENCES account(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_expense_inst_date ON expense (institute_id, expense_date);
  CREATE INDEX IF NOT EXISTS idx_expense_branch ON expense (branch_id);
  CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_source
    ON expense (institute_id, source, source_id)
    WHERE source_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS expense_recurrence (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    branch_id TEXT REFERENCES branch(id) ON DELETE SET NULL,
    category_id TEXT REFERENCES expense_category(id) ON DELETE SET NULL,
    vendor TEXT,
    amount_cents INTEGER NOT NULL DEFAULT 0,
    payment_method TEXT NOT NULL DEFAULT 'cash',
    day_of_month INTEGER NOT NULL DEFAULT 1,
    note TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    last_posted_month TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_expense_recurrence_inst
    ON expense_recurrence (institute_id, active);

  CREATE TABLE IF NOT EXISTS expense_month_close (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'closed',
    closed_by TEXT,
    closed_at TEXT,
    reopen_reason TEXT,
    reopened_by TEXT,
    reopened_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_month_close
    ON expense_month_close (institute_id, month);
  `);

  // KID-2660: mirror of supabase/migrations/0066_kid2660_homework_status.sql —
  // per-child homework status (Done / Pending / No reply yet) with
  // last-update-wins plus an append-only trail. A missing homework_status row
  // IS the "no reply yet" default (lazy resolution — no mass backfill).
  db.exec(`
  CREATE TABLE IF NOT EXISTS homework_status (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    homework_id TEXT NOT NULL REFERENCES homework(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'no_reply' CHECK (status IN ('no_reply', 'done', 'pending')),
    updated_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    updated_by_role TEXT NOT NULL DEFAULT 'staff',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE UNIQUE INDEX IF NOT EXISTS uq_homework_status
    ON homework_status (homework_id, child_id);
  CREATE INDEX IF NOT EXISTS idx_homework_status_child ON homework_status (child_id);

  CREATE TABLE IF NOT EXISTS homework_status_history (
    id TEXT PRIMARY KEY,
    institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
    homework_id TEXT NOT NULL REFERENCES homework(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('no_reply', 'done', 'pending')),
    updated_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
    updated_by_role TEXT NOT NULL DEFAULT 'staff',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_homework_status_history
    ON homework_status_history (homework_id, child_id, updated_at DESC);
  `);

  // KID-746: mirror of supabase/migrations/0039_kid746_contract_drafts.sql —
  // one column per language for the auto-generated bilingual drafts.
  const contractCols = db.prepare("PRAGMA table_info(daycare_contract)").all() as { name: string }[];
  if (contractCols.length > 0 && !contractCols.some((c) => c.name === "draft_url_ar")) {
    db.exec("ALTER TABLE daycare_contract ADD COLUMN draft_url_ar TEXT");
  }
  if (contractCols.length > 0 && !contractCols.some((c) => c.name === "draft_url_en")) {
    db.exec("ALTER TABLE daycare_contract ADD COLUMN draft_url_en TEXT");
  }

  // KID-2642: child_billing.paid_at — the fee-collection moment for the
  // owner profit view's cash-basis income, on databases created before 0075.
  const childBillingCols = db.prepare("PRAGMA table_info(child_billing)").all() as { name: string }[];
  if (childBillingCols.length > 0 && !childBillingCols.some((c) => c.name === "paid_at")) {
    db.exec("ALTER TABLE child_billing ADD COLUMN paid_at TEXT");
  }

  // Idempotent column backfills for databases created before these columns
  // existed (CREATE TABLE IF NOT EXISTS does not alter existing tables).
  // KID-2480: mirror of supabase/migrations/0056_kid2480_event_classroom.sql.
  // Existing events stay center-wide (NULL = every family).
  const eventCols = db.prepare("PRAGMA table_info(event)").all() as { name: string }[];
  if (eventCols.length > 0 && !eventCols.some((c) => c.name === "classroom_id")) {
    db.exec("ALTER TABLE event ADD COLUMN classroom_id TEXT REFERENCES room(id) ON DELETE SET NULL");
  }
  const roomCols = db.prepare("PRAGMA table_info(room)").all() as { name: string }[];
  if (!roomCols.some((c) => c.name === "colour")) {
    db.exec("ALTER TABLE room ADD COLUMN colour TEXT NOT NULL DEFAULT '#3B82F6'");
  }
  // KID-2487: mirror of supabase/migrations/0058. Existing media rows have no
  // newsfeed post link (NULL) and keep rendering exactly as before.
  const mediaCols = db.prepare("PRAGMA table_info(media)").all() as { name: string }[];
  if (mediaCols.length > 0 && !mediaCols.some((c) => c.name === "post_id")) {
    db.exec("ALTER TABLE media ADD COLUMN post_id TEXT REFERENCES newsfeed_post(id) ON DELETE CASCADE");
    db.exec("CREATE INDEX IF NOT EXISTS idx_media_post ON media (post_id)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_media_child ON media (institute_id, child_id)");
  }
  // KID-2494: mirror of supabase/migrations/0059. Existing consent rows get
  // their own batch id, so the detail view can still open them. The response
  // columns stay NULL until a parent answers.
  const consentCols = db.prepare("PRAGMA table_info(consent_request)").all() as { name: string }[];
  if (!consentCols.some((c) => c.name === "batch_id")) {
    db.exec("ALTER TABLE consent_request ADD COLUMN batch_id TEXT");
    db.exec("UPDATE consent_request SET batch_id = id WHERE batch_id IS NULL");
  }
  if (!consentCols.some((c) => c.name === "responded_at")) {
    db.exec("ALTER TABLE consent_request ADD COLUMN responded_at TEXT");
  }
  if (!consentCols.some((c) => c.name === "responded_by_account_id")) {
    db.exec("ALTER TABLE consent_request ADD COLUMN responded_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_consent_request_institute ON consent_request (institute_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_consent_request_child ON consent_request (child_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_consent_request_batch ON consent_request (batch_id)");
  // KID-2483: mirror of supabase/migrations/0056 for databases created before
  // a shift could target a specific date.
  const scheduleCols = db.prepare("PRAGMA table_info(staff_schedule)").all() as { name: string }[];
  if (scheduleCols.length > 0 && !scheduleCols.some((c) => c.name === "schedule_date")) {
    db.exec("ALTER TABLE staff_schedule ADD COLUMN schedule_date TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_schedule_date ON staff_schedule (schedule_date)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_schedule_staff_day ON staff_schedule (staff_id, day_of_week)");
  }
  // KID-2481: mirror of supabase/migrations/0061_kid2481_room_photo.sql.
  if (!roomCols.some((c) => c.name === "photo_url")) {
    db.exec("ALTER TABLE room ADD COLUMN photo_url TEXT");
  }
  // KID-2447 + KID-2448: mirror of the two migrations that add the
  // shared nullable check_in.source marker for databases created before it
  // existed.
  const checkInCols = db.prepare("PRAGMA table_info(check_in)").all() as { name: string }[];
  if (!checkInCols.some((c) => c.name === "source")) {
    db.exec("ALTER TABLE check_in ADD COLUMN source TEXT");
  }
  // KID-2503: mirror of supabase/migrations/0057 for databases created before
  // the geofence audit columns existed.
  if (!checkInCols.some((c) => c.name === "lat")) {
    db.exec("ALTER TABLE check_in ADD COLUMN lat REAL");
  }
  if (!checkInCols.some((c) => c.name === "lng")) {
    db.exec("ALTER TABLE check_in ADD COLUMN lng REAL");
  }
  if (!checkInCols.some((c) => c.name === "accuracy_m")) {
    db.exec("ALTER TABLE check_in ADD COLUMN accuracy_m REAL");
  }
  if (!checkInCols.some((c) => c.name === "geofence_override")) {
    db.exec("ALTER TABLE check_in ADD COLUMN geofence_override INTEGER NOT NULL DEFAULT 0");
  }
  const staffStatusCols = db.prepare("PRAGMA table_info(staff_status)").all() as { name: string }[];
  if (!staffStatusCols.some((c) => c.name === "lat")) {
    db.exec("ALTER TABLE staff_status ADD COLUMN lat REAL");
  }
  if (!staffStatusCols.some((c) => c.name === "lng")) {
    db.exec("ALTER TABLE staff_status ADD COLUMN lng REAL");
  }
  if (!staffStatusCols.some((c) => c.name === "accuracy_m")) {
    db.exec("ALTER TABLE staff_status ADD COLUMN accuracy_m REAL");
  }
  if (!staffStatusCols.some((c) => c.name === "geofence_override")) {
    db.exec("ALTER TABLE staff_status ADD COLUMN geofence_override INTEGER NOT NULL DEFAULT 0");
  }
  // KID-2479: mirror of supabase/migrations/0064_kid2479_supply_child.sql.
  // SQLite cannot add a foreign key to an existing table; the column is the
  // only difference and the app validates the child against the centre.
  const supplyCols = db.prepare("PRAGMA table_info(supply_request)").all() as { name: string }[];
  if (!supplyCols.some((c) => c.name === "child_id")) {
    db.exec("ALTER TABLE supply_request ADD COLUMN child_id TEXT");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_supply_child ON supply_request (child_id)");
  const instCols = db.prepare("PRAGMA table_info(institute)").all() as { name: string }[];
  if (!instCols.some((c) => c.name === "contact")) {
    db.exec("ALTER TABLE institute ADD COLUMN contact TEXT");
  }
  if (!instCols.some((c) => c.name === "address")) {
    db.exec("ALTER TABLE institute ADD COLUMN address TEXT");
  }
  // KID-199.3: mirror of supabase/migrations/0022_institute_active.sql.
  if (!instCols.some((c) => c.name === "active")) {
    db.exec("ALTER TABLE institute ADD COLUMN active INTEGER NOT NULL DEFAULT 1");
  }
  // KID-199.3r: mirror of supabase/migrations/0024_institute_subdomain.sql.
  // The unique index is created after the backfill below so two legacy rows
  // whose names normalize to the same slug never collide mid-backfill.
  if (!instCols.some((c) => c.name === "subdomain")) {
    db.exec("ALTER TABLE institute ADD COLUMN subdomain TEXT");
  }
  // KID-1329: mirror of supabase/migrations/0042_kid1329_parent_checkin_toggle.sql
  // for databases created before the toggle existed.
  if (!instCols.some((c) => c.name === "allow_parent_check_inout")) {
    db.exec("ALTER TABLE institute ADD COLUMN allow_parent_check_inout INTEGER NOT NULL DEFAULT 1");
  }
  // KID-2570: mirror of supabase/migrations/0069 — the three new Parents
  // settings toggles. Default ON for every existing center.
  if (!instCols.some((c) => c.name === "allow_parent_media_tagging")) {
    db.exec("ALTER TABLE institute ADD COLUMN allow_parent_media_tagging INTEGER NOT NULL DEFAULT 1");
  }
  if (!instCols.some((c) => c.name === "allow_parent_child_data")) {
    db.exec("ALTER TABLE institute ADD COLUMN allow_parent_child_data INTEGER NOT NULL DEFAULT 1");
  }
  if (!instCols.some((c) => c.name === "allow_parent_child_contacts")) {
    db.exec("ALTER TABLE institute ADD COLUMN allow_parent_child_contacts INTEGER NOT NULL DEFAULT 1");
  }
  // KID-2435 v3: mirror of supabase/migrations/0049. Billing no longer
  // hard-disables an account; record why a row is inactive and re-enable the
  // rows the overdue sweep disabled under the old rule.
  if (!instCols.some((c) => c.name === "disabled_reason")) {
    db.exec("ALTER TABLE institute ADD COLUMN disabled_reason TEXT");
    db.exec("UPDATE institute SET disabled_reason = 'manual' WHERE active = 0");
    db.exec(`UPDATE institute SET disabled_reason = 'billing'
      WHERE active = 0 AND EXISTS (
        SELECT 1 FROM daycare_invoice di
        WHERE di.institute_id = institute.id AND di.status = 'overdue'
      )`);
    db.exec("UPDATE institute SET active = 1, disabled_reason = NULL WHERE disabled_reason = 'billing'");
  }
  // KID-2437: mirror of supabase/migrations/0046_kid2437_institute_timezone.sql.
  // Existing centers backfill to Africa/Cairo (all current tenants are
  // Egyptian) and keep their stored opening hours as center-local wall clock.
  if (!instCols.some((c) => c.name === "timezone")) {
    db.exec("ALTER TABLE institute ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Africa/Cairo'");
  }
  // KID-2503: mirror of supabase/migrations/0057_premises_geofence.sql.
  if (!instCols.some((c) => c.name === "premises_lat")) {
    db.exec("ALTER TABLE institute ADD COLUMN premises_lat REAL");
  }
  if (!instCols.some((c) => c.name === "premises_lng")) {
    db.exec("ALTER TABLE institute ADD COLUMN premises_lng REAL");
  }
  if (!instCols.some((c) => c.name === "geofence_radius_m")) {
    db.exec("ALTER TABLE institute ADD COLUMN geofence_radius_m INTEGER NOT NULL DEFAULT 150");
  }
  // KID-2554: mirror of supabase/migrations/0066_kid2554_demo_exempt.sql.
  if (!instCols.some((c) => c.name === "demo_exempt")) {
    db.exec("ALTER TABLE institute ADD COLUMN demo_exempt INTEGER NOT NULL DEFAULT 0");
  }
  // KID-2569: mirror of supabase/migrations/0070 — Communication settings for
  // databases created before the columns existed. The defaults reproduce the
  // current behavior (newsfeed comments + both messaging directions ON,
  // monitoring OFF).
  if (!instCols.some((c) => c.name === "newsfeed_comments_enabled")) {
    db.exec("ALTER TABLE institute ADD COLUMN newsfeed_comments_enabled INTEGER NOT NULL DEFAULT 1");
  }
  if (!instCols.some((c) => c.name === "messaging_staff_parent_enabled")) {
    db.exec("ALTER TABLE institute ADD COLUMN messaging_staff_parent_enabled INTEGER NOT NULL DEFAULT 1");
  }
  if (!instCols.some((c) => c.name === "messaging_staff_staff_enabled")) {
    db.exec("ALTER TABLE institute ADD COLUMN messaging_staff_staff_enabled INTEGER NOT NULL DEFAULT 1");
  }
  if (!instCols.some((c) => c.name === "messaging_monitoring_enabled")) {
    db.exec("ALTER TABLE institute ADD COLUMN messaging_monitoring_enabled INTEGER NOT NULL DEFAULT 0");
  }
  // KID-2569: per-post comments override for databases created before it.
  // Existing posts keep comments on (the implicit pre-migration behavior).
  const newsfeedPostCols = db.prepare("PRAGMA table_info(newsfeed_post)").all() as { name: string }[];
  if (newsfeedPostCols.length > 0 && !newsfeedPostCols.some((c) => c.name === "allow_comments")) {
    db.exec("ALTER TABLE newsfeed_post ADD COLUMN allow_comments INTEGER NOT NULL DEFAULT 1");
    db.exec("CREATE INDEX IF NOT EXISTS idx_newsfeed_post_comments ON newsfeed_post (institute_id, allow_comments)");
  }
  try {
    db.exec("UPDATE institute SET timezone = 'Africa/Cairo' WHERE timezone IS NULL OR TRIM(timezone) = ''");
  } catch {}
  try {
    const pending = db
      .prepare("SELECT id, name FROM institute WHERE subdomain IS NULL")
      .all() as { id: string; name: string }[];
    if (pending.length > 0) {
      // Same normalization rule as supabase/migrations/0024 (lib/subdomain.ts).
      const taken = new Set(
        (
          db
            .prepare("SELECT DISTINCT subdomain FROM institute WHERE subdomain IS NOT NULL")
            .all() as { subdomain: string }[]
        ).map((r) => String(r.subdomain))
      );
      const counts = new Map<string, number>();
      const update = db.prepare("UPDATE institute SET subdomain = ? WHERE id = ?");
      for (const row of pending) {
        const base = normalizeSubdomainSlug(row.name);
        if (!base) continue; // no usable slug: stays NULL, operator sets one
        let n = (counts.get(base) ?? 0) + 1;
        while (taken.has(n === 1 ? base : `${base}-${n}`)) n += 1;
        const slug = n === 1 ? base : `${base}-${n}`;
        taken.add(slug);
        counts.set(base, n);
        update.run(slug, row.id);
      }
    }
  } catch {}
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_institute_subdomain ON institute (subdomain) WHERE subdomain IS NOT NULL"
  );
  // KID-244: mirror of supabase/migrations/0027_daycare_billing.sql — every
  // institute that predates the table gets a default-settings row (demo plan,
  // 500/50/10, 24000 EGP) with first_cycle_start = the 1st of the month after
  // its creation ('start of month' first, then '+1 month', so a created_at on
  // the 29th-31st lands in the immediately NEXT month, not two months later).
  try {
    db.exec(`INSERT OR IGNORE INTO daycare_billing
      (institute_id, plan, first_cycle_start)
      SELECT id, 'demo', strftime('%Y-%m-01', created_at, 'start of month', '+1 month')
      FROM institute`);
  } catch {}

  const staffCols = db.prepare("PRAGMA table_info(staff)").all() as { name: string }[];
  if (!staffCols.some((c) => c.name === "photo_url")) {
    db.exec("ALTER TABLE staff ADD COLUMN photo_url TEXT");
  }
  // KID-495: mirror of supabase/migrations/0036_kid495_temp_password.sql.
  const accountCols = db.prepare("PRAGMA table_info(account)").all() as { name: string }[];
  if (!accountCols.some((c) => c.name === "must_change_password")) {
    db.exec("ALTER TABLE account ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
  }
  // KID-2571: mirror of supabase/migrations/0068 — the custom-role link on
  // legacy account tables. NULL stays "built-in role, unchanged behavior".
  if (!accountCols.some((c) => c.name === "role_id")) {
    db.exec("ALTER TABLE account ADD COLUMN role_id TEXT REFERENCES role(id) ON DELETE SET NULL");
  }
  // KID-737: mirror of supabase/migrations/0037_kid737_platform_payment.sql
  // part 2 — the daycare_invoice proof columns for databases created before
  // they existed (the CREATE above only helps fresh databases).
  const invoiceCols = db.prepare("PRAGMA table_info(daycare_invoice)").all() as { name: string }[];
  if (!invoiceCols.some((c) => c.name === "payment_proof_url")) {
    db.exec("ALTER TABLE daycare_invoice ADD COLUMN payment_proof_url TEXT");
  }
  if (!invoiceCols.some((c) => c.name === "payment_proof_uploaded_at")) {
    db.exec("ALTER TABLE daycare_invoice ADD COLUMN payment_proof_uploaded_at TEXT");
  }
  if (!invoiceCols.some((c) => c.name === "payment_reference")) {
    db.exec("ALTER TABLE daycare_invoice ADD COLUMN payment_reference TEXT");
  }
  // KID-2644: mirror of migration 0065 — child_billing.paid_at for the
  // days-to-collect metric, on databases created before it existed.
  try {
    const billingCols = db.prepare("PRAGMA table_info(child_billing)").all() as { name: string }[];
    if (billingCols.length > 0 && !billingCols.some((c) => c.name === "paid_at")) {
      db.exec("ALTER TABLE child_billing ADD COLUMN paid_at TEXT");
    }
  } catch {}
  // KID-2435: mirror of migration 0047 — the pricing-v2 snapshot columns for
  // databases created before they existed.
  for (const [col, ddl] of [
    ["band_key", "TEXT NOT NULL DEFAULT ''"],
    ["band_name", "TEXT NOT NULL DEFAULT ''"],
    ["standard_monthly_egp", "INTEGER NOT NULL DEFAULT 0"],
    ["standard_amount_egp", "INTEGER NOT NULL DEFAULT 0"],
    ["applied_monthly_rate_exact", "REAL NOT NULL DEFAULT 0"],
    ["applied_monthly_rate", "INTEGER NOT NULL DEFAULT 0"],
    ["founding_applied", "INTEGER NOT NULL DEFAULT 0"],
    ["founding_term_index", "INTEGER NOT NULL DEFAULT 0"],
    ["glide_capped", "INTEGER NOT NULL DEFAULT 0"],
    ["pilot_credit_egp", "INTEGER NOT NULL DEFAULT 0"],
  ]) {
    if (!invoiceCols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE daycare_invoice ADD COLUMN ${col} ${ddl}`);
    }
  }
  const billingCols = db.prepare("PRAGMA table_info(daycare_billing)").all() as { name: string }[];
  if (!billingCols.some((c) => c.name === "founding_client")) {
    db.exec("ALTER TABLE daycare_billing ADD COLUMN founding_client INTEGER NOT NULL DEFAULT 0");
  }
  if (!billingCols.some((c) => c.name === "founding_started_at")) {
    db.exec("ALTER TABLE daycare_billing ADD COLUMN founding_started_at TEXT");
  }
  if (!billingCols.some((c) => c.name === "pilot_end_date")) {
    db.exec("ALTER TABLE daycare_billing ADD COLUMN pilot_end_date TEXT");
  }
  // KID-2435 v3: mirror of supabase/migrations/0049 — cancellation date.
  if (!billingCols.some((c) => c.name === "cancel_at")) {
    db.exec("ALTER TABLE daycare_billing ADD COLUMN cancel_at TEXT");
  }
  // KID-2435: mirror of 0052 — the operator-selected contracted band.
  if (!billingCols.some((c) => c.name === "band_key")) {
    db.exec("ALTER TABLE daycare_billing ADD COLUMN band_key TEXT NOT NULL DEFAULT ''");
  }
  const branchBillingCols = db.prepare("PRAGMA table_info(branch_billing)").all() as { name: string }[];
  if (!branchBillingCols.some((c) => c.name === "band_key")) {
    db.exec("ALTER TABLE branch_billing ADD COLUMN band_key TEXT NOT NULL DEFAULT ''");
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_branch_billing_band ON branch_billing (band_key)"
  );
  // KID-2435: mirror of 0052 — bus tracking is included in every paid band
  // and branded app is always on for demo accounts.
  db.exec("UPDATE pricing_band SET bus_tracking_included = 1");
  db.exec(
    "UPDATE pricing_config SET value = '1' WHERE key = 'demo.branded_app'"
  );
  // KID-2552: mirror of 0065 — demo bus tracking returns to OFF (pricing plan
  // v3 section 5 rule 10: bus tracking is excluded from Demo). Runs once per
  // database; the `kid2552.demo_bus_gate` marker keeps operator edits made
  // afterwards on /platform/pricing durable across restarts.
  db.exec(
    "INSERT OR IGNORE INTO pricing_config (key, value) VALUES ('kid2552.demo_bus_gate', 'pending')"
  );
  db.exec(
    "UPDATE pricing_config SET value = '0' WHERE key = 'demo.bus_tracking' AND (SELECT value FROM pricing_config WHERE key = 'kid2552.demo_bus_gate') = 'pending'"
  );
  db.exec(
    "UPDATE pricing_config SET value = 'done' WHERE key = 'kid2552.demo_bus_gate'"
  );
  // KID-2435 v3: mirror of 0050 — the branch is the subscription record.
  // Add the invoice branch anchor for databases created before it, move the
  // unique rule from (institute_id, cycle_month) to (branch_id, cycle_month),
  // give every institute a branch, and backfill one branch_billing row per
  // branch (the first branch copies today's group row).
  if (!invoiceCols.some((c) => c.name === "branch_id")) {
    db.exec("ALTER TABLE daycare_invoice ADD COLUMN branch_id TEXT REFERENCES branch(id) ON DELETE CASCADE");
  }
  db.exec("DROP INDEX IF EXISTS uq_daycare_invoice_cycle");
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_daycare_invoice_branch_cycle ON daycare_invoice (branch_id, cycle_month)"
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_daycare_invoice_branch ON daycare_invoice (branch_id, cycle_month DESC)"
  );
  db.exec(`INSERT OR IGNORE INTO branch (id, institute_id, name)
    SELECT 'main-' || id, id, 'Main' FROM institute
    WHERE NOT EXISTS (SELECT 1 FROM branch b WHERE b.institute_id = institute.id)`);
  db.exec(`INSERT OR IGNORE INTO branch_billing
      (branch_id, institute_id, plan, monthly_rate_egp, per_child_rate_egp,
       free_child_threshold, first_cycle_start, founding_client,
       founding_started_at, pilot_end_date, cancel_at, band_key, updated_at)
    SELECT br.id, br.institute_id, COALESCE(db.plan, 'demo'),
      COALESCE(db.monthly_rate_egp, 500), COALESCE(db.per_child_rate_egp, 50),
      COALESCE(db.free_child_threshold, 10),
      COALESCE(db.first_cycle_start, strftime('%Y-%m-01', br.created_at, 'start of month', '+1 month')),
      COALESCE(db.founding_client, 0), db.founding_started_at, db.pilot_end_date,
      db.cancel_at, COALESCE(db.band_key, ''), COALESCE(db.updated_at, datetime('now'))
    FROM branch br
    LEFT JOIN daycare_billing db ON db.institute_id = br.institute_id
    WHERE NOT EXISTS (SELECT 1 FROM branch_billing bb WHERE bb.branch_id = br.id)`);
  db.exec(`UPDATE daycare_invoice SET branch_id = (
      SELECT br.id FROM branch br WHERE br.institute_id = daycare_invoice.institute_id
      ORDER BY br.created_at, br.id LIMIT 1)
    WHERE branch_id IS NULL`);
  const obsCols = db.prepare("PRAGMA table_info(learning_observation)").all() as { name: string }[];
  if (!obsCols.some((c) => c.name === "age_group")) {
    db.exec("ALTER TABLE learning_observation ADD COLUMN age_group TEXT");
  }
  if (!obsCols.some((c) => c.name === "learning_point_id")) {
    db.exec("ALTER TABLE learning_observation ADD COLUMN learning_point_id TEXT REFERENCES curriculum_learning_point(id) ON DELETE SET NULL");
  }
  if (!obsCols.some((c) => c.name === "milestone_id")) {
    db.exec("ALTER TABLE learning_observation ADD COLUMN milestone_id TEXT REFERENCES curriculum_milestone(id) ON DELETE SET NULL");
  }
  // KID-2618: mirror of 0074 — observation attachments JSON for existing DBs.
  if (!obsCols.some((c) => c.name === "attachments")) {
    db.exec("ALTER TABLE learning_observation ADD COLUMN attachments TEXT");
  }
  try {
    const formCols = db.prepare("PRAGMA table_info(form_template)").all() as { name: string }[];
    if (!formCols.some((c) => c.name === "share_token")) {
      db.exec("ALTER TABLE form_template ADD COLUMN share_token TEXT");
    }
    // KID-2485: mirror of 0057_kid2485_survey_audience.sql — the stored survey
    // audience for databases created before these columns existed.
    for (const col of ["audience_channel", "audience_room_ids", "audience_child_ids"]) {
      if (!formCols.some((c) => c.name === col)) {
        db.exec(`ALTER TABLE form_template ADD COLUMN ${col} TEXT`);
      }
    }
  } catch {}

  // KID-53 part 2: additive column + table backfills for databases created
  // before these columns existed.
  try {
    const obsCols2 = db.prepare("PRAGMA table_info(learning_observation)").all() as { name: string }[];
    if (!obsCols2.some((c) => c.name === "curriculum_goal_ids")) {
      db.exec("ALTER TABLE learning_observation ADD COLUMN curriculum_goal_ids TEXT");
    }
  } catch {}
  try {
    const staffCols2 = db.prepare("PRAGMA table_info(staff)").all() as { name: string }[];
    for (const [col, ddl] of [
      ["email", "ALTER TABLE staff ADD COLUMN email TEXT"],
      ["phone", "ALTER TABLE staff ADD COLUMN phone TEXT"],
      ["bio", "ALTER TABLE staff ADD COLUMN bio TEXT"],
      ["status", "ALTER TABLE staff ADD COLUMN status TEXT"],
      ["status_note", "ALTER TABLE staff ADD COLUMN status_note TEXT"],
      ["status_at", "ALTER TABLE staff ADD COLUMN status_at TEXT"],
      ["last_date", "ALTER TABLE staff ADD COLUMN last_date TEXT"],
    ] as const) {
      if (!staffCols2.some((c) => c.name === col)) db.exec(ddl);
    }
  } catch {}
  try {
    const obsCols = db.prepare("PRAGMA table_info(learning_observation)").all() as { name: string }[];
    if (!obsCols.some((c) => c.name === "age_group")) {
      db.exec("ALTER TABLE learning_observation ADD COLUMN age_group TEXT");
    }
    if (!obsCols.some((c) => c.name === "learning_point_id")) {
      db.exec("ALTER TABLE learning_observation ADD COLUMN learning_point_id TEXT REFERENCES curriculum_learning_point(id) ON DELETE SET NULL");
    }
    if (!obsCols.some((c) => c.name === "milestone_id")) {
      db.exec("ALTER TABLE learning_observation ADD COLUMN milestone_id TEXT REFERENCES curriculum_milestone(id) ON DELETE SET NULL");
    }
  } catch {}
  // KID-477: mirror of the 0030 additive daily_report columns — rows drafted
  // before the migration stay NULL ("Created by …" only).
  try {
    const reportCols = db.prepare("PRAGMA table_info(daily_report)").all() as { name: string }[];
    if (reportCols.length > 0 && !reportCols.some((c) => c.name === "updated_at")) {
      db.exec("ALTER TABLE daily_report ADD COLUMN updated_at TEXT");
    }
    if (reportCols.length > 0 && !reportCols.some((c) => c.name === "updated_by_account_id")) {
      db.exec("ALTER TABLE daily_report ADD COLUMN updated_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL");
    }
  } catch {}
  try {
    const frCols = db.prepare("PRAGMA table_info(form_response)").all() as { name: string }[];
    if (!frCols.some((c) => c.name === "status")) {
      db.exec("ALTER TABLE form_response ADD COLUMN status TEXT NOT NULL DEFAULT 'new'");
    }
    // KID-2587: respondent dedupe key (mirror of 0072). Legacy rows stay NULL.
    if (frCols.length > 0 && !frCols.some((c) => c.name === "respondent_key")) {
      db.exec("ALTER TABLE form_response ADD COLUMN respondent_key TEXT");
    }
  } catch {}
  try {
    const inviteCols = db.prepare("PRAGMA table_info(invite)").all() as { name: string }[];
    for (const [col, ddl] of [
      ["email_sent_at", "ALTER TABLE invite ADD COLUMN email_sent_at TEXT"],
      ["email_error", "ALTER TABLE invite ADD COLUMN email_error TEXT"],
      ["resend_count", "ALTER TABLE invite ADD COLUMN resend_count INTEGER NOT NULL DEFAULT 0"],
    ] as const) {
      if (!inviteCols.some((c) => c.name === col)) db.exec(ddl);
    }
  } catch {}
  // KID-56: thread column for databases created before threads existed.
  try {
    const msgCols = db.prepare("PRAGMA table_info(message)").all() as { name: string }[];
    if (!msgCols.some((c) => c.name === "thread_id")) {
      db.exec("ALTER TABLE message ADD COLUMN thread_id TEXT");
    }
  } catch {}
  // KID-182: mirror of supabase/migrations/0021_message_thread_attachment.sql.
  // Composer attachments live on the thread; columns are added for databases
  // created before the migration and stay absent otherwise.
  try {
    const threadCols = db.prepare("PRAGMA table_info(message_thread)").all() as { name: string }[];
    if (threadCols.length > 0 && !threadCols.some((c) => c.name === "attachment_url")) {
      db.exec("ALTER TABLE message_thread ADD COLUMN attachment_url TEXT");
    }
    if (threadCols.length > 0 && !threadCols.some((c) => c.name === "attachment_name")) {
      db.exec("ALTER TABLE message_thread ADD COLUMN attachment_name TEXT");
    }
  } catch {}
  // KID-2455: mirror of supabase/migrations/0053_kid2455_message_attachments_archive.sql.
  // Each message can carry one attachment; the archive flag is per viewer on
  // the participant row so one participant never hides a thread for another.
  try {
    const msgAttachmentCols = db.prepare("PRAGMA table_info(message)").all() as { name: string }[];
    if (msgAttachmentCols.length > 0 && !msgAttachmentCols.some((c) => c.name === "attachment_url")) {
      db.exec("ALTER TABLE message ADD COLUMN attachment_url TEXT");
    }
    if (msgAttachmentCols.length > 0 && !msgAttachmentCols.some((c) => c.name === "attachment_name")) {
      db.exec("ALTER TABLE message ADD COLUMN attachment_name TEXT");
    }
  } catch {}
  try {
    const participantCols = db.prepare("PRAGMA table_info(message_thread_participant)").all() as { name: string }[];
    if (participantCols.length > 0 && !participantCols.some((c) => c.name === "archived_at")) {
      db.exec("ALTER TABLE message_thread_participant ADD COLUMN archived_at TEXT");
    }
  } catch {}
  // KID-112: invite carries the relationship role; legacy free-text
  // relationships map to the 4 canonical roles; missing lookup indexes.
  try {
    const inviteCols = db.prepare("PRAGMA table_info(invite)").all() as { name: string }[];
    if (!inviteCols.some((c) => c.name === "role")) {
      db.exec("ALTER TABLE invite ADD COLUMN role TEXT NOT NULL DEFAULT 'parent'");
    }
  } catch {}
  // KID-238: mirror of supabase/migrations/0025_contact_request_mail.sql —
  // best-effort platform-inbox notification outcome per public contact request.
  try {
    const contactRequestCols = db.prepare("PRAGMA table_info(contact_request)").all() as { name: string }[];
    if (!contactRequestCols.some((c) => c.name === "email_sent_at")) {
      db.exec("ALTER TABLE contact_request ADD COLUMN email_sent_at TEXT");
    }
    if (!contactRequestCols.some((c) => c.name === "email_error")) {
      db.exec("ALTER TABLE contact_request ADD COLUMN email_error TEXT");
    }
  } catch {}
  try {
    db.exec(`UPDATE contact SET relationship = CASE
      WHEN lower(relationship) IN ('parent', 'family', 'pickup', 'no_access') THEN lower(relationship)
      WHEN lower(relationship) LIKE '%pick%' OR lower(relationship) LIKE '%driver%' OR lower(relationship) LIKE '%nanny%' THEN 'pickup'
      WHEN lower(relationship) LIKE '%no%access%' OR lower(relationship) LIKE '%block%'
        OR lower(relationship) LIKE '%suspend%' OR lower(relationship) LIKE '%unpaid%'
        OR lower(relationship) LIKE '%inactive%' OR lower(relationship) LIKE '%disable%' THEN 'no_access'
      WHEN lower(relationship) LIKE '%grand%' OR lower(relationship) LIKE '%aunt%'
        OR lower(relationship) LIKE '%uncle%' OR lower(relationship) LIKE '%cousin%'
        OR lower(relationship) LIKE '%brother%' OR lower(relationship) LIKE '%sister%'
        OR lower(relationship) LIKE '%sibling%' OR lower(relationship) LIKE '%relative%'
        OR lower(relationship) LIKE '%family%' OR lower(relationship) LIKE '%step%'
        OR lower(relationship) LIKE '%kin%' THEN 'family'
      ELSE 'parent' END
      WHERE lower(relationship) NOT IN ('parent', 'family', 'pickup', 'no_access')
        OR relationship <> lower(relationship)`);
    db.exec(`UPDATE family_member SET role = CASE
      WHEN lower(role) IN ('parent', 'family', 'pickup', 'no_access') THEN lower(role)
      WHEN lower(role) LIKE '%pick%' OR lower(role) LIKE '%driver%' OR lower(role) LIKE '%nanny%' THEN 'pickup'
      WHEN lower(role) LIKE '%no%access%' OR lower(role) LIKE '%block%'
        OR lower(role) LIKE '%suspend%' OR lower(role) LIKE '%unpaid%'
        OR lower(role) LIKE '%inactive%' OR lower(role) LIKE '%disable%' THEN 'no_access'
      WHEN lower(role) LIKE '%grand%' OR lower(role) LIKE '%aunt%'
        OR lower(role) LIKE '%uncle%' OR lower(role) LIKE '%cousin%'
        OR lower(role) LIKE '%brother%' OR lower(role) LIKE '%sister%'
        OR lower(role) LIKE '%sibling%' OR lower(role) LIKE '%relative%'
        OR lower(role) LIKE '%family%' OR lower(role) LIKE '%step%'
        OR lower(role) LIKE '%kin%' THEN 'family'
      ELSE 'parent' END
      WHERE lower(role) NOT IN ('parent', 'family', 'pickup', 'no_access')
        OR role <> lower(role)`);
    db.exec("UPDATE invite SET role = 'parent' WHERE role NOT IN ('parent', 'family', 'pickup', 'no_access')");
    db.exec("CREATE INDEX IF NOT EXISTS idx_contact_child ON contact (child_id)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_family_member_account ON family_member (account_id, child_id)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_invite_code ON invite (code)");
    // KID-142: mirror of supabase/migrations/0017_family_member_unique.sql.
    // linkFamily() is an upsert, so (account_id, child_id) must be unique or
    // re-linking the same pair silently inserts duplicate rows.
    db.exec(`DELETE FROM family_member WHERE id NOT IN (
      SELECT keep_id FROM (
        SELECT id AS keep_id,
               ROW_NUMBER() OVER (
                 PARTITION BY account_id, child_id
                 ORDER BY created_at DESC, id DESC
               ) AS rn
        FROM family_member
      ) WHERE rn = 1
    )`);
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_family_member_account_child ON family_member (account_id, child_id)");
    // KID-149: mirror of supabase/migrations/0019_institute_scope_repair.sql.
    // Repairs a database on which the *unscoped* 0018 already ran. That version
    // is skipped once it is in the ledger, so its cross-tenant rows can only be
    // removed by a later file.
    //
    // Eligibility is the same id test the migration uses. 0018 is the only
    // writer that mints a family_member id as 32 lowercase hex characters, and
    // every application write goes through uid(), which always contains a
    // hyphen — so a hyphenated row is never a candidate however it looks. Only
    // rows the unscoped backfill could have written are therefore in scope, and
    // a link the application made is never at risk.
    //
    // A candidate goes only when the account is not on file at that child's
    // centre by either first-class source: no invite addressed to it there, and
    // no link it holds there that this repair did not itself create. The second
    // condition is what stops a pair of bad rows at one centre from vindicating
    // each other. Not-found is correct: on a database where 0018 never applied
    // there is nothing to delete and this is a no-op.
    db.exec(`DELETE FROM family_member
      WHERE length(family_member.id) = 32
        AND family_member.id = lower(family_member.id)
        AND instr(family_member.id, '-') = 0
        AND EXISTS (
          SELECT 1 FROM contact co
          JOIN child c ON c.id = co.child_id
          JOIN account a ON a.id = family_member.account_id
          WHERE co.child_id = c.id
            AND co.email IS NOT NULL AND trim(co.email) <> ''
            AND lower(trim(co.email)) = lower(trim(a.email))
        )
        AND NOT EXISTS (
          SELECT 1 FROM invite i
          JOIN account a ON a.id = family_member.account_id
          JOIN child c ON c.id = family_member.child_id
          WHERE lower(trim(i.email)) = lower(trim(a.email))
            AND i.institute_id = c.institute_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM family_member fm2
          JOIN child c2 ON c2.id = fm2.child_id
          JOIN child c3 ON c3.id = family_member.child_id
          WHERE fm2.account_id = family_member.account_id
            AND c2.institute_id = c3.institute_id
            AND NOT (length(fm2.id) = 32 AND fm2.id = lower(fm2.id) AND instr(fm2.id, '-') = 0)
        )`);
    // KID-146: mirror of supabase/migrations/0018_sibling_family_link_backfill.sql.
    // Contacts that predate the KID-142 auto-link have no family_member row, and
    // familiesForAccount() reads family_member alone — so the parent never sees
    // those children. Create the missing links. Insert-only (existing rows keep
    // their role) and idempotent via the 0017 unique index, which must exist
    // before this runs. The id expression is the SQLite stand-in for Postgres
    // md5(...): lower(hex(randomblob(16))).
    //
    // KID-149: the `EXISTS` below is the institute boundary. `account` has no
    // institute column, so an account's institutes are derived from two
    // first-class sources — the invite rows addressed to it (registerAction
    // will not create a parent account without an invite code, and that row
    // survives registration) and the family_member links it already holds. A
    // same-email contact at a centre the account has no association with gets no
    // link. An account with neither source gets no links at all, which is the
    // documented zero-link edge case. See the migration header for the full rule.
    db.exec(`INSERT INTO family_member (id, account_id, child_id, role)
      SELECT lower(hex(randomblob(16))), ranked.account_id, ranked.child_id, ranked.role
      FROM (
        SELECT matched.account_id, matched.child_id, matched.role,
          ROW_NUMBER() OVER (
            PARTITION BY matched.account_id, matched.child_id
            ORDER BY CASE matched.role
              WHEN 'parent' THEN 0
              WHEN 'family' THEN 1
              WHEN 'pickup' THEN 2
              ELSE 3
            END, matched.role
          ) AS rn
        FROM (
          SELECT a.id AS account_id, c.id AS child_id,
            CASE
              WHEN lower(trim(co.relationship)) IN ('parent', 'family', 'pickup', 'no_access')
                THEN lower(trim(co.relationship))
              ELSE 'parent'
            END AS role
          FROM contact co
          JOIN child c ON c.id = co.child_id
          JOIN account a ON a.role = 'parent'
            AND lower(trim(a.email)) = lower(trim(co.email))
          WHERE co.email IS NOT NULL AND trim(co.email) <> ''
            AND EXISTS (
              SELECT 1 FROM (
                SELECT c2.institute_id
                FROM family_member fm
                JOIN child c2 ON c2.id = fm.child_id
                WHERE fm.account_id = a.id
                UNION
                SELECT i.institute_id
                FROM invite i
                WHERE lower(trim(i.email)) = lower(trim(a.email))
              ) owned
              WHERE owned.institute_id = c.institute_id
            )
        ) matched
      ) ranked
      WHERE ranked.rn = 1
      ON CONFLICT (account_id, child_id) DO NOTHING`);
    } catch {}
    // KID-173: mirror of supabase/migrations/0020_staff_login_link.sql.
    try {
      db.exec(`UPDATE account
        SET staff_id = (
          SELECT s.id
          FROM staff s
          WHERE s.institute_id IS NOT NULL
            AND lower(trim(s.full_name)) = lower(trim(account.full_name))
            AND NOT EXISTS (SELECT 1 FROM account a2 WHERE a2.staff_id = s.id)
            AND (
              EXISTS (
                SELECT 1 FROM (
                  SELECT c2.institute_id FROM family_member fm JOIN child c2 ON c2.id = fm.child_id WHERE fm.account_id = account.id
                  UNION
                  SELECT i.institute_id FROM invite i WHERE lower(trim(i.email)) = lower(trim(account.email))
                ) owned
                WHERE owned.institute_id = s.institute_id
              )
              OR (
                (SELECT COUNT(*) FROM institute) = 1
                AND s.institute_id = (SELECT id FROM institute ORDER BY created_at LIMIT 1)
              )
            )
          ORDER BY s.created_at ASC, s.id ASC
          LIMIT 1
        )
        WHERE staff_id IS NULL AND role <> 'parent'`);
    } catch {}

  // KID-2576: mirror of supabase/migrations/0071. One "Administrator" custom
  // role per center with the full page checklist minus the owner-exclusive
  // pages, assigned to every existing admin-tier account that has no role yet.
  // Idempotent through the NOT EXISTS / role_id IS NULL guards.
  try {
    db.exec(`INSERT INTO role (id, institute_id, name, is_system, permissions)
      SELECT lower(hex(randomblob(16))), i.id, 'Administrator', 0,
        '["dashboard","newsfeed","calendar","events","drive","children","attendance","consents","supplies","rooms","learning","learning-activities","learning-homework","staff","staff-schedule","staff-hours","report-center","tags","forms","surveys","performance","finance"]'
      FROM institute i
      WHERE NOT EXISTS (
        SELECT 1 FROM role r WHERE r.institute_id = i.id AND r.name = 'Administrator'
      )`);
    db.exec(`UPDATE account
      SET role_id = (
        SELECT r.id FROM role r
        JOIN staff s ON s.institute_id = r.institute_id
        WHERE s.id = account.staff_id
          AND r.name = 'Administrator'
        LIMIT 1
      )
      WHERE role = 'admin' AND role_id IS NULL AND staff_id IS NOT NULL`);
  } catch (err) {
    console.error("KID-2576 Administrator role backfill failed:", err);
  }

  // KID-2543: indexes that reference a column added by an ALTER TABLE in this
  // function. They run last so a pre-existing database (where the first block's
  // CREATE TABLE IF NOT EXISTS was a no-op) has every column before the index
  // is attempted, and the column check keeps a re-run idempotent.
  createIndexIfColumns(
    db,
    "message",
    ["thread_id", "created_at"],
    "CREATE INDEX IF NOT EXISTS idx_message_thread ON message (thread_id, created_at)"
  );
  createIndexIfColumns(
    db,
    "media",
    ["post_id"],
    "CREATE INDEX IF NOT EXISTS idx_media_post ON media (post_id)"
  );
  createIndexIfColumns(
    db,
    "consent_request",
    ["batch_id"],
    "CREATE INDEX IF NOT EXISTS idx_consent_request_batch ON consent_request (batch_id)"
  );
  createIndexIfColumns(
    db,
    "event",
    ["classroom_id"],
    "CREATE INDEX IF NOT EXISTS idx_event_classroom ON event (classroom_id)"
  );
  createIndexIfColumns(
    db,
    "staff_schedule",
    ["schedule_date"],
    "CREATE INDEX IF NOT EXISTS idx_schedule_date ON staff_schedule (schedule_date)"
  );
  createIndexIfColumns(
    db,
    "staff",
    ["last_date"],
    "CREATE INDEX IF NOT EXISTS idx_staff_last_date ON staff (last_date)"
  );
  createIndexIfColumns(
    db,
    "form_response",
    ["form_id", "status"],
    "CREATE INDEX IF NOT EXISTS idx_form_resp_status ON form_response (form_id, status)"
  );
  // KID-2587 follow-up (migration 0073): collapse duplicate account responses
  // keeping the earliest created_at (id tie-break), then enforce one response
  // per (form, account). The cleanup runs only until the unique index exists
  // so legacy local databases converge without deleting rows on every boot.
  try {
    const hasAccountUnique = db
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'index' AND name = 'uq_form_resp_form_account'")
      .get();
    if (!hasAccountUnique) {
      db.exec(`DELETE FROM form_response
        WHERE account_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM form_response keep
          WHERE keep.form_id = form_response.form_id
            AND keep.account_id = form_response.account_id
            AND (
              keep.created_at < form_response.created_at
              OR (keep.created_at = form_response.created_at AND keep.id < form_response.id)
            )
        )`);
      db.exec(
        "UPDATE form_response SET respondent_key = 'account:' || account_id WHERE account_id IS NOT NULL AND respondent_key IS NULL"
      );
    }
  } catch {}
  // KID-2587: one keyed response per form; legacy NULL-keyed duplicates stay.
  createIndexIfColumns(
    db,
    "form_response",
    ["form_id", "respondent_key"],
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_form_resp_respondent_unique ON form_response (form_id, respondent_key) WHERE respondent_key IS NOT NULL"
  );
  createIndexIfColumns(
    db,
    "form_response",
    ["form_id", "account_id"],
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_form_resp_form_account ON form_response (form_id, account_id) WHERE account_id IS NOT NULL"
  );
  createIndexIfColumns(
    db,
    "branch_billing",
    ["band_key"],
    "CREATE INDEX IF NOT EXISTS idx_branch_billing_band ON branch_billing (band_key)"
  );
  createIndexIfColumns(
    db,
    "daycare_invoice",
    ["branch_id", "cycle_month"],
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_daycare_invoice_branch_cycle ON daycare_invoice (branch_id, cycle_month)"
  );
  createIndexIfColumns(
    db,
    "daycare_invoice",
    ["branch_id", "cycle_month"],
    "CREATE INDEX IF NOT EXISTS idx_daycare_invoice_branch ON daycare_invoice (branch_id, cycle_month DESC)"
  );
}
