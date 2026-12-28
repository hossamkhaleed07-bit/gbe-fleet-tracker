// Shared by the admin's Supervisor Settlements page and the supervisors' portal, which must not
// load any admin code.
const s = (v) => String(v ?? "").trim();
export const nidDigits = (v) => s(v).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/\D/g, "");
export const nidOk = (v) => nidDigits(v).length === 10;

// "30 ديسمبر 10:12 ص" (Riyadh time, Latin digits as everywhere in the app)
export function fmtAt(at, lang) {
  if (!at) return "—";
  const part = (options) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { ...options, timeZone: "Asia/Riyadh" }).format(new Date(at));
  return `${part({ day: "numeric", month: "long" })} ${part({ hour: "numeric", minute: "2-digit", hour12: true })}`;
}
