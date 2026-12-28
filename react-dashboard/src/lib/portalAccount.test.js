import { describe, expect, it } from "vitest";
import { isPortalAccount } from "./portalAccount";

const session = (app, user = {}) => ({ user: { app_metadata: app, user_metadata: user } });
describe("portal accounts are refused by the dashboard", () => {
  it("only role portal_supervisor in app_metadata", () => {
    expect(isPortalAccount(session({ role: "portal_supervisor" }))).toBe(true);
    for (const role of ["admin", "fleet_manager", "viewer", "project_supervisor", undefined]) expect(isPortalAccount(session({ role }))).toBe(false);
    expect(isPortalAccount(session({}, { role: "portal_supervisor" }))).toBe(false);   // user_metadata is the user's own to edit
    for (const none of [null, undefined, {}, { user: null }]) expect(isPortalAccount(none)).toBe(false);
  });
});
