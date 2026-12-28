// Passwords of the supervisor portal.  The rules are shared with the portal's own form.
const latin = (v) => String(v).replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6f0);

export const MIN_LENGTH = 10;
// null = good, or the first rule it breaks: "short" | "long" | "letters" | "nid" | "same"
export function passwordProblem(password, nid, current) {
  const p = String(password ?? "");
  if ([...p].length < MIN_LENGTH) return "short";
  if (new TextEncoder().encode(p).length > 72) return "long";     // bcrypt reads no further
  if (!/\p{L}/u.test(p) || !/\p{Nd}/u.test(p)) return "letters";
  if (nid && latin(p).replace(/\D/g, "").includes(nid)) return "nid";
  if (current !== undefined && p === current) return "same";
  return null;
}

// "Kf7m-Qx3p-Tn8w": no characters that look alike, about 69 bits.
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const LIMIT = 256 - (256 % LETTERS.length);
export function randomPassword() {
  for (;;) {
    const out = [];
    while (out.length < 12) {
      for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < LIMIT && out.length < 12) out.push(LETTERS[b % LETTERS.length]);
    }
    const p = [0, 4, 8].map(i => out.slice(i, i + 4).join("")).join("-");
    if (/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p)) return p;
  }
}
