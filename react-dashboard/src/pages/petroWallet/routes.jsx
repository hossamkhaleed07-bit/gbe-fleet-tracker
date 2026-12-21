// Routes of the PetroApp Wallet, under /fuel-invoice/petroapp-wallet (the shell,
// PetroAppWallet.jsx, renders each page in its <Outlet>).  Every page loads on demand.
import { lazy } from "react";
import { Route } from "react-router-dom";

const named = (load, name) => lazy(() => load().then(m => ({ default: m[name] })));
const cost = () => import("./Cost");
const statement = () => import("./Statement");
const advances = () => import("./Advances");
const settlements = () => import("./Settlements");

const Main = lazy(() => import("./Main"));
const Recharges = lazy(() => import("./Recharges"));
const Statement = lazy(statement);
const Day = named(statement, "PetroWalletDay");
const Cost = lazy(cost);
const Card = named(cost, "PetroWalletCard");
const Project = named(cost, "PetroWalletProject");
const Advances = lazy(advances);
const Person = named(advances, "PetroWalletPerson");
const Settlements = lazy(settlements);
const Code = named(settlements, "PetroWalletCode");
const Checks = named(settlements, "PetroWalletChecks");
const Accounting = lazy(() => import("./Accounting"));
const Services = lazy(() => import("./Services"));
const Consumption = lazy(() => import("./Consumption"));
const Mapping = lazy(() => import("./Mapping"));

// Called inside <Route path="/fuel-invoice/petroapp-wallet" element={<PetroAppWallet />}>.
export function petroWalletRoutes() {
  return (
    <>
      <Route index element={<Main />} />
      <Route path="recharges" element={<Recharges />} />
      <Route path="consumption" element={<Consumption />} />
      <Route path="mapping" element={<Mapping />} />
      <Route path="statement" element={<Statement />} />
      <Route path="statement/:date" element={<Day />} />
      <Route path="cost" element={<Cost />} />
      <Route path="cost/card/:card" element={<Card />} />
      <Route path="cost/project/:branch" element={<Project />} />
      <Route path="cost/other" element={<Project other />} />
      <Route path="advances" element={<Advances />} />
      <Route path="advances/:person" element={<Person />} />
      <Route path="settlements" element={<Settlements />} />
      <Route path="settlements/:code" element={<Code />} />
      <Route path="checks" element={<Checks />} />
      <Route path="accounting" element={<Accounting />} />
      <Route path="services" element={<Services />} />
    </>
  );
}
