// Accounts of the supervisors' portal (077) carry app_metadata.role = "portal_supervisor".
// They must never open the dashboard: it signs them out here, and the database gives them no
// table anyway.  Not to be confused with "project_supervisor", a dashboard role.
export const PORTAL_ROLE = "portal_supervisor";
export const isPortalAccount = (session) => session?.user?.app_metadata?.role === PORTAL_ROLE;
