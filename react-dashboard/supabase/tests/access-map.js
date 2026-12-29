// The map of 082 (section 4 of the design): what each page of the checklist opens.  The matrix
// and "is everything in the map" tests compare the real database with this list.
const L = (s) => s.split(" ").filter(Boolean);
// key, menu group, has Edit, what one project means: "" limited to it, company = shows all, refused, or that project only
export const MODULES = [ // key, group, hasEdit, onlyProject|none
 ["overview","reports",0],["form_response","reports",1],["records","reports",1],["attendance","reports",1],["driver_compare","reports",0],["driver_performance","reports",0],["stations","reports",0],
 ["fleet","management",1,"company"],["drivers","management",1],["oil_changes","management",1,"refused"],
 ["project_performance","project",0],["project_rca","project",1],
 ["fuel_invoices","invoices",1,"company"],["usage_report","invoices",0,"company"],["petroapp_wallet","invoices",1,"company"],["da_directory","invoices",1,"company"],["supervisor_settlements","invoices",1,"company"],
 ["fuel_approver","fuel",1],["fuel_requests","fuel",1],["fuel_missing_form","fuel",0],["automatic_fuel","fuel",1,"FDP"]];
const REP = "overview form_response records driver_compare driver_performance";
const DET = "overview form_response records driver_compare fuel_approver fuel_requests";
// table: [read modules, insert modules, update modules, project rule]
export const TABLES = {
 drivers: [L(REP+" attendance stations fleet drivers oil_changes project_performance project_rca fuel_approver fuel_requests fuel_missing_form automatic_fuel"), ["drivers"], ["drivers"], "project"],
 shift_entries: [L(REP+" attendance stations drivers oil_changes project_performance project_rca fuel_approver fuel_requests fuel_missing_form"), [], L("form_response records"), "driver"],
 reinforcement_requests: [L(REP+" oil_changes fuel_approver fuel_requests fuel_missing_form"), [], L("fuel_approver fuel_requests"), "driver", "status = 'pending'"],
 driver_attendance: [L("overview attendance driver_performance fuel_approver fuel_requests"), ["attendance"], ["attendance"], "project+driver"],
 submission_reasons: [["project_rca"], ["project_rca"], ["project_rca"], "project+driver"],
 automatic_fuel_allocations: [L(REP+" fuel_approver fuel_requests automatic_fuel"), [], [], "project"],
 stations: [L(DET), [], [], "open"],
 vehicles: [L(DET+" fleet drivers oil_changes petroapp_wallet"), ["fleet"], L("fleet oil_changes"), "open"],
 automatic_fuel_settings: [["automatic_fuel"]], automatic_fuel_driver_amounts: [["automatic_fuel"]], automatic_fuel_amount_changes: [["automatic_fuel"]],
 oil_changes: [L("oil_changes petroapp_wallet"), ["oil_changes"], ["oil_changes"]],
 oil_model_defaults: [L("oil_changes petroapp_wallet"), ["oil_changes"], ["oil_changes"]],
 oil_settings: [["oil_changes"], [], ["oil_changes"]], oil_driver_notices: [["oil_changes"], ["oil_changes"], []], oil_notifications: [["oil_changes"]],
 fuel_invoice_records: [L("fuel_invoices usage_report petroapp_wallet da_directory supervisor_settlements"), ["fuel_invoices"], ["fuel_invoices"], "settled"],
 fuel_invoice_da_directory: [L("fuel_invoices da_directory")], fuel_invoice_da_directory_history: [["da_directory"]],
 fuel_invoice_status_history: [["petroapp_wallet"]], petroapp_branch_projects: [L("petroapp_wallet usage_report")],
 petroapp_service_invoices: [L("petroapp_wallet oil_changes")], petroapp_service_invoice_lines: [["petroapp_wallet"]], petroapp_service_invoice_voids: [["petroapp_wallet"]],
 petroapp_settlement_dates: [["petroapp_wallet"]], petroapp_wallet_checks: [["petroapp_wallet"]], petroapp_wallet_entries: [["petroapp_wallet"]], petroapp_wallet_entry_history: [["petroapp_wallet"]],
 supervisor_settlements: [["supervisor_settlements"]], supervisor_settlement_history: [["supervisor_settlements"]], supervisor_cards: [["supervisor_settlements"]], supervisor_portal_settings: [["supervisor_settlements"]],
};
export const BUCKETS = { "oil-invoices": [["oil_changes"], ["oil_changes"]], "petroapp-service-invoices": [L("petroapp_wallet oil_changes"), ["petroapp_wallet"]] };
const f = (m, l, names) => L(names).map(n => [n, m, l]);
export const FUNCTIONS = [
 ...f("petroapp_wallet","view","petroapp_branch_mapping petroapp_cost_split petroapp_outstanding_invoices petroapp_service_oil_matches petroapp_wallet_day_invoices petroapp_wallet_statement petroapp_wallet_summary"),
 ...f("petroapp_wallet","edit","petroapp_service_invoice_add petroapp_service_invoice_attach_pdf petroapp_set_branch_project petroapp_wallet_add_entry petroapp_wallet_add_opening_correction petroapp_wallet_edit_recharge petroapp_wallet_import_recharges petroapp_wallet_import_settlement petroapp_wallet_save_check petroapp_wallet_set_settlement_date petroapp_wallet_set_threshold"),
 ...f("automatic_fuel","edit","auto_fuel_adjust_allocation auto_fuel_clear_unentitled auto_fuel_invoice_review auto_fuel_mark_unentitled auto_fuel_mark_worked auto_fuel_reconciliation auto_fuel_restore_allocation auto_fuel_set_default auto_fuel_set_driver_amount auto_fuel_undo_worked auto_fuel_unexplained_fills auto_fuel_void_allocations"),
 ...f("da_directory","view","da_directory_rules"), ...f("da_directory","edit","da_directory_import da_directory_save"),
 ...f("oil_changes","view","oil_fleet_status oil_valid_readings"), ...f("oil_changes","edit","mark_oil_notifications_read"),
 ...f("fuel_invoices","edit","reserve_invoice_sort_orders"),
 ...f("drivers","edit","driver_activity_after set_driver_leaving_details"), ["set_active_status","drivers+fleet","edit"],
 ...f("supervisor_settlements","view","supervisor_admin_changed supervisor_admin_month supervisor_admin_review supervisor_admin_unsent"),
 ...f("supervisor_settlements","edit","supervisor_admin_approve supervisor_admin_return supervisor_admin_close"),
];
// Tables no checklist user may read or write, and why the map has nothing for them
export const REFUSED_TABLES = {
 "administrators' bell": L("admin_notifications"),
 "no page reads them directly": L("automatic_fuel_forgot_form automatic_fuel_unentitled driver_status_history petroapp_branch_project_log petroapp_settlement_batches petroapp_settlement_batch_invoices petroapp_wallet_settings"),
 "supervisors' accounts": L("supervisors supervisor_account_log supervisor_login_attempts supervisor_name_lookups"),
 "unused, locked by 073": L("vendors fuel_invoice_records_backup_empty_rows form_submissions shifts media_audits trip_kpis"),
 "the hidden old wallet (060)": L("wallet_account_allocations wallet_accounts wallet_categories wallet_invoice_rules wallet_periods wallet_postings wallet_settings wallet_transactions"),
 "accounts and access (081, 082)": L("departments profiles access_audit_log modules user_permissions"),
};
// Functions a signed-in account may call that refuse every checklist user
export const REFUSED_FUNCTIONS = {
 "delete-like, administrators only": L("petroapp_service_invoice_void"),
 "administrators' bell": L("mark_admin_notifications_read"),
 "supervisors' accounts and cards": L("supervisor_admin_save supervisor_admin_set_active supervisor_admin_link_account supervisor_admin_mark_reset supervisor_admin_set_card supervisor_admin_move_card supervisor_admin_exceptions"),
 "the hidden old wallet (060); some check what they were sent before the role": L("wallet_account_summary wallet_allocate_category wallet_category_summary wallet_close_period wallet_overview wallet_post_pending_invoices wallet_reallocate wallet_reconciliation wallet_reverse_invoice wallet_set_account_allocation wallet_set_company_budget wallet_top_up wallet_transfer wallet_unposted_invoices"),
 "the supervisor portal, for its own accounts": L("supervisor_portal_changed supervisor_portal_driver_name supervisor_portal_history supervisor_portal_invoices supervisor_portal_me supervisor_portal_month supervisor_portal_submit"),
 "the Users page": L("user_admin_list user_admin_log user_admin_check_new user_admin_save user_admin_set_active user_admin_mark_reset user_admin_read user_access_list user_access_check_new user_access_save"),
};
// Open to every signed-in account, or to supervisor portal accounts, with a check of their own
export const OTHER_FUNCTIONS = {
 "the drivers' form": L("get_driver_name get_reinforcement_cooldown submit_reinforcement_request submit_shift_entry"),
 "about the caller only": L("my_account"),
};
