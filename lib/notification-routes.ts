export type NotificationRoutePayload = Record<string, unknown>;

const NOTIFICATIONS = "/child/notifications";

function text(payload: NotificationRoutePayload, ...keys: string[]): string {
  for (const key of keys) {
    const value = payload[key];
    if (value !== null && value !== undefined && String(value) !== "") return String(value);
  }
  return "";
}

function anchor(base: string, id: string): string {
  return id ? `${base}#${id}` : base;
}

function consentAnchor(payload: NotificationRoutePayload): string {
  const consentId = text(payload, "consentId", "consent_id", "id");
  return consentId ? `consent-${consentId}` : "";
}

function incidentAnchor(payload: NotificationRoutePayload): string {
  const incidentId = text(payload, "incidentId", "incident_id", "id");
  return incidentId ? `incident-${incidentId}` : "";
}

function eventAnchor(payload: NotificationRoutePayload): string {
  const eventId = text(payload, "eventId", "event_id", "activityId", "activity_id", "id");
  return eventId ? `event-${eventId}` : "";
}

function observationAnchor(payload: NotificationRoutePayload): string {
  const observationId = text(payload, "observationId", "observation_id", "id");
  return observationId ? `observation-${observationId}` : "";
}

/** KID-2609: every durable notification kind routes to its related entity on
 *  the parent surface. No kind falls back to the notification list itself
 *  unless the payload truly has no entity to point at. */
export function parentNotificationHref(
  kind: string,
  payload: NotificationRoutePayload = {}
): string {
  switch (kind) {
    case "message":
      return payload.threadId
        ? `/child/messages?thread=${encodeURIComponent(String(payload.threadId))}`
        : "/child/messages";
    case "announcement":
    case "newsfeed":
    case "newsfeed_post": {
      const postId = text(payload, "postId", "post_id");
      return anchor("/child/newsfeed", postId ? `post-${postId}` : "");
    }
    case "daily_report": {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/child/${encodeURIComponent(childId)}` : NOTIFICATIONS;
    }
    case "invoice_created":
    case "invoice":
    case "billing": {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/child/${encodeURIComponent(childId)}#invoices` : NOTIFICATIONS;
    }
    // KID-2644: a fee reminder opens the exact invoice; an attendance
    // exception opens the child's attendance section.
    case "fee_reminder": {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/child/${encodeURIComponent(childId)}#invoices` : NOTIFICATIONS;
    }
    case "attendance_exception": {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/child/${encodeURIComponent(childId)}#attendance` : NOTIFICATIONS;
    }
    case "bus_on":
    case "bus_off":
    case "check_in":
    case "check_out":
    case "checkin":
    case "checkout":
    case "attendance":
    case "attendance_check_in":
    case "attendance_check_out":
    case "pickup_time": {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/child/${encodeURIComponent(childId)}#attendance` : NOTIFICATIONS;
    }
    case "consent":
    case "consent_request":
    case "consent_created":
    case "consent_response":
      return anchor("/child/consents", consentAnchor(payload));
    case "incident":
    case "incident_created":
    case "incident_acknowledged":
    case "accident":
      return anchor("/child/incidents", incidentAnchor(payload));
    case "event":
    case "event_created":
    case "activity":
    case "activity_created":
      return anchor("/child/events", eventAnchor(payload));
    case "observation":
    case "observation_created":
      return anchor("/child/learning", observationAnchor(payload));
    case "form":
    case "form_created":
    case "survey": {
      const formId = text(payload, "formId", "form_id", "surveyId", "survey_id", "id");
      return formId ? `/child/forms?open=${encodeURIComponent(formId)}` : "/child/forms";
    }
    // KID-2568: closure notices land on the home surface's closing banner.
    case "closing_created":
    case "closing_updated":
    case "closing_cancelled":
      return "/child#closings";
    case "auto_checkout":
      return "/child";
    case "chatwoot_message":
      return "/child/support";
    case "contract_draft": {
      const deepLink = text(payload, "deepLink", "deep_link");
      return deepLink.startsWith("/") && !deepLink.startsWith("//") ? deepLink : "/platform";
    }
    case "test":
      return NOTIFICATIONS;
    default: {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/child/${encodeURIComponent(childId)}` : NOTIFICATIONS;
    }
  }
}

/** KID-2609: the staff/admin/owner counterpart of parentNotificationHref.
 *  Every kind returns a real portal target (never null), so every row in the
 *  portal notification center is clickable. */
export function staffNotificationHref(
  kind: string,
  payload: NotificationRoutePayload = {}
): string {
  switch (kind) {
    case "message": {
      const threadId = text(payload, "threadId", "thread_id");
      return threadId
        ? `/portal/messages?thread=${encodeURIComponent(threadId)}`
        : "/portal/messages";
    }
    case "announcement":
    case "newsfeed":
    case "newsfeed_post": {
      const postId = text(payload, "postId", "post_id");
      return anchor("/portal/newsfeed", postId ? `post-${postId}` : "");
    }
    case "daily_report": {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/portal/children/${encodeURIComponent(childId)}` : "/portal/children";
    }
    case "invoice_created":
    case "invoice":
    case "billing": {
      const childId = text(payload, "childId", "child_id");
      return childId
        ? `/portal/children/${encodeURIComponent(childId)}/billing`
        : "/portal/finance";
    }
    case "bus_on":
    case "bus_off":
    case "check_in":
    case "check_out":
    case "checkin":
    case "checkout":
    case "attendance":
    case "attendance_check_in":
    case "attendance_check_out": {
      const childId = text(payload, "childId", "child_id");
      return childId
        ? `/portal/children/${encodeURIComponent(childId)}`
        : "/portal/attendance";
    }
    case "consent":
    case "consent_request":
    case "consent_created":
    case "consent_response": {
      const batchId = text(payload, "batchId", "batch_id");
      const consentId = text(payload, "consentId", "consent_id", "id");
      if (batchId) {
        return anchor(
          `/portal/consents/${encodeURIComponent(batchId)}`,
          consentId ? `consent-${consentId}` : ""
        );
      }
      return anchor("/portal/consents", consentId ? `batch-${consentId}` : "");
    }
    case "incident":
    case "incident_created":
    case "incident_acknowledged":
    case "accident":
      return anchor("/portal/incidents", incidentAnchor(payload));
    case "event":
    case "event_created":
    case "activity":
    case "activity_created":
      return anchor("/portal/events", eventAnchor(payload));
    case "observation":
    case "observation_created":
      return anchor("/portal/learning", observationAnchor(payload));
    case "form":
    case "form_created": {
      const formId = text(payload, "formId", "form_id", "id");
      return formId ? `/portal/forms?open=${encodeURIComponent(formId)}` : "/portal/forms";
    }
    case "survey": {
      const formId = text(payload, "formId", "form_id", "surveyId", "survey_id", "id");
      return formId ? `/portal/surveys?open=${encodeURIComponent(formId)}` : "/portal/surveys";
    }
    case "closing_created":
    case "closing_updated":
    case "closing_cancelled":
      return "/portal/settings/closings";
    case "chatwoot_message":
      return "/portal/support-inbox";
    case "pickup_time": {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/portal/children/${encodeURIComponent(childId)}` : "/portal/attendance";
    }
    case "auto_checkout":
      return "/portal/attendance";
    case "staff_checkin":
    case "staff_checkout": {
      const staffId = text(payload, "staffId", "staff_id");
      return staffId ? `/portal/staff/${encodeURIComponent(staffId)}` : "/portal/staff";
    }
    case "contract_draft": {
      const deepLink = text(payload, "deepLink", "deep_link");
      return deepLink.startsWith("/") && !deepLink.startsWith("//") ? deepLink : "/platform";
    }
    // KID-2660: homework deadline reminders open the Homework tab (anchored
    // to the child section when the payload carries the child).
    case "reminder":
    case "homework":
    case "homework_reminder": {
      const childId = text(payload, "childId", "child_id");
      return childId ? anchor("/child/homework", `hw-${childId}`) : "/child/homework";
    }
    case "test":
      return "/portal/notifications";
    default: {
      const childId = text(payload, "childId", "child_id");
      return childId ? `/portal/children/${encodeURIComponent(childId)}` : "/portal/notifications";
    }
  }
}

/** Roles that use the parent /child shell (family links include pickup). */
export function isParentSurfaceRole(role: string): boolean {
  return role === "parent" || role === "family" || role === "pickup";
}
