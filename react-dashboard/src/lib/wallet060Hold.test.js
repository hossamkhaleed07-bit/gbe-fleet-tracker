// Wallet (060) is on hold: the menu link and the invoices grid's wallet state (Cancel /
// Reject) stay off until WALLET_060_ENABLED is switched on again.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WALLET_060_ENABLED } from "./wallet";

const src = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");

describe("Wallet (060) on hold", () => {
  it("is switched off", () => {
    expect(WALLET_060_ENABLED).toBe(false);
  });

  it("the menu hides the Wallet link and, for a viewer, the whole empty group", () => {
    const layout = src("components/Layout.jsx");
    expect(layout).toContain('visibleFuelInvoiceLinks.filter(l => WALLET_060_ENABLED || l.key !== "fuel-invoice-wallet")');
    expect(layout).toContain("(isViewer && WALLET_060_ENABLED)");
  });

  it("the invoices grid loads no wallet state, so Cancel / Reject never show", () => {
    const grid = src("components/FuelInvoiceGrid.jsx");
    expect(grid).toMatch(/const refreshWallet = \(\) => \(WALLET_060_ENABLED \? loadInvoiceWalletState\(\)/);
    // the buttons only render for a row that has wallet state
    expect(grid).toMatch(/const w = row\?\.id && walletState \? walletState\[row\.id\] : null;\s*if \(!w\) return null;/);
  });
});
