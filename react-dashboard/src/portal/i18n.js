// The portal's words: simple formal Arabic, as in the approved design, and English.
import { createContext, useContext } from "react";

export const TEXT = {
  ar: {
    title: "بوابة المشرفين", tagline: "أكمل بيانات فواتير الوقود الخاصة ببطاقتك", other: "English",
    loading: "جارٍ التحميل…", retry: "إعادة المحاولة", back: "رجوع", signOut: "خروج", show: "إظهار", hide: "إخفاء", none: "لا توجد",
    login: {
      nid: "رقم الهوية (10 أرقام)", password: "كلمة المرور", go: "دخول", going: "جارٍ الدخول…", forgot: "نسيت كلمة المرور؟ اطلب كلمة جديدة من الإدارة.",
      lockHint: "بعد 5 محاولات غير صحيحة يتوقف الدخول 15 دقيقة.",
      needNid: "اكتب رقم الهوية من 10 أرقام.", needPassword: "اكتب كلمة المرور.",
      ended: "انتهت الجلسة. سجّل الدخول مرة أخرى.",
    },
    first: {
      title: "تغيير كلمة المرور", why: "كلمة المرور الحالية مؤقتة. اختر كلمة مرور خاصة بك للمتابعة.", current: "كلمة المرور المؤقتة", next: "كلمة المرور الجديدة", again: "تأكيد كلمة المرور الجديدة",
      rules: "10 أحرف على الأقل، فيها حروف وأرقام، ولا تحتوي على رقم هويتك.", save: "حفظ ومتابعة", saving: "جارٍ الحفظ…", mismatch: "الكلمتان غير متطابقتين.",
    },
    rule: {
      short: "كلمة المرور أقل من 10 أحرف.", long: "كلمة المرور طويلة جدًا.", letters: "يجب أن تحتوي على حروف وأرقام.", nid: "يجب ألا تحتوي على رقم هويتك.",
      same: "اختر كلمة مختلفة عن الكلمة المؤقتة.", weak: "كلمة المرور سهلة التخمين. اختر كلمة أخرى.",
    },
    list: {
      hello: "مرحبًا {name}", noCard: "لا توجد بطاقة مسجّلة باسمك", search: "بحث برقم الفاتورة", date: "التاريخ", from: "من", to: "إلى", clear: "مسح",
      tabs: { all: "الكل", todo: "للإكمال", review: "مراجعة", returned: "معادة", approved: "معتمدة" },
      empty: "لا توجد فواتير هنا.", emptyAll: "لا توجد فواتير على بطاقتك حتى الآن.", noMatch: "لا توجد نتائج مطابقة.", admin: "الإدارة:",
    },
    month: {
      label: "استهلاك الشهر", title: "استهلاك {month}:", sar: "ريال", sup_use: "استخدامي", da_use: "المناديب", not_completed: "لم تكتمل", other: "استخدام آخر",
      previous: "الشهر السابق", current: "الشهر الحالي", failed: "تعذّر تحميل الإجمالي.", noCard: "لم تكن لديك بطاقة مسجّلة في هذا الشهر.",
    },
    tag: { todo: "للإكمال", review: "قيد المراجعة", returned: "معادة للتصحيح", approved: "معتمدة", office: "أكملتها الإدارة", closed: "أغلقتها الإدارة" },
    invoice: {
      complete: "إكمال الفاتورة", returned: "معادة للتصحيح", details: "تفاصيل الفاتورة", vat: "شامل ضريبة", number: "رقم الفاتورة", date: "التاريخ", card: "البطاقة", fuel: "نوع الوقود",
      petrol: "بنزين {n}", diesel: "ديزل", who: "من استخدم الوقود؟", da: "مندوب", sup: "استخدامي أنا",
      daNid: "رقم هوية المندوب", myNid: "رقم هويتك", daHint: "اكتب رقم هوية المندوب الذي استخدم الوقود في هذه الفاتورة.", myHint: "يُضاف تلقائيًا لأنك من استخدم الوقود.",
      needUse: "اختر من استخدم الوقود.", needNid: "رقم الهوية يجب أن يكون 10 أرقام.",
      notes: "ملاحظات (اختياري)", notesHint: "أي توضيح للإدارة", review: "مراجعة قبل الإرسال", adminNote: "تعليق الإدارة", resend: "إعادة الإرسال للمراجعة",
      sent: "ما أرسلته", use: "نوع الاستخدام", nid: "رقم الهوية", note: "ملاحظات", history: "سجل الفاتورة", historyFailed: "تعذّر تحميل السجل.",
      office: "أكملت الإدارة هذه الفاتورة. لا يلزمك أي إجراء.", closed: "أغلقت الإدارة هذه الفاتورة. لا يلزمك أي إجراء.", inReview: "الفاتورة بانتظار رد الإدارة.", approved: "اعتمدت الإدارة هذه الفاتورة.",
      gone: "هذه الفاتورة غير متاحة.",
    },
    changed: { title: "عدّلتها الإدارة بعد الاعتماد", now: "الآن", cost: "المبلغ (ريال)", empty: "فارغ" },
    confirm: {
      title: "تأكيد الإرسال", final: "لا يمكنك التعديل بعد الإرسال، إلا إذا أعادت الإدارة الفاتورة.",
      send: "إرسال للمراجعة", sending: "جارٍ الإرسال…", edit: "تعديل",
    },
    driver: { looking: "جارٍ البحث عن الاسم…", found: "المندوب:", no_name: "موجود في قائمة المناديب بدون اسم.", missing: "غير موجود في قائمة المناديب." },
    warn: { title: "الرقم غير موجود في قائمة المناديب", text: "رقم الهوية {nid} غير موجود في قائمة المناديب. تأكد من الرقم قبل الإرسال.", fix: "تصحيح الرقم", anyway: "إرسال على أي حال" },
    done: { title: "تم إرسال الفاتورة", text: "تجدها في قسم \"مراجعة\" حتى ترد الإدارة.", home: "العودة إلى فواتيري" },
    event: { submitted: "أرسلتها أنت", resubmitted: "أعدت إرسالها", returned: "أعادتها الإدارة", approved: "اعتمدتها الإدارة", closed: "أغلقتها الإدارة" },
    error: {
      NETWORK: "تعذّر الاتصال. تأكد من الإنترنت وحاول مرة أخرى.", FAILED: "حدث خطأ. حاول مرة أخرى بعد قليل.", TRY_LATER: "الخدمة مشغولة. حاول مرة أخرى بعد دقائق.", NOT_READY: "البوابة غير مفعّلة بعد. تواصل مع الإدارة.",
      LOGIN_FAILED: "رقم الهوية أو كلمة المرور غير صحيحة.", LOCKED: "توقف الدخول مؤقتًا بعد 5 محاولات غير صحيحة. حاول بعد الساعة {time}، أو اطلب كلمة مرور جديدة من الإدارة.",
      CURRENT_WRONG: "كلمة المرور المؤقتة غير صحيحة.", SIGN_IN_AGAIN: "تم حفظ كلمة المرور الجديدة. سجّل الدخول بها.",
      NO_ACCESS: "انتهت الجلسة أو أُوقف الحساب. سجّل الدخول مرة أخرى أو تواصل مع الإدارة.",
      INVOICE_NOT_FOUND: "هذه الفاتورة لم تعد متاحة لك.", FINISHED: "انتهت مراجعة هذه الفاتورة، ولا يمكن تعديلها.", ALREADY_SUBMITTED: "هذه الفاتورة مُرسلة بالفعل، وهي بانتظار رد الإدارة.",
      CHANGED_RELOAD: "تغيّرت الفاتورة أثناء عملك. راجعها ثم أرسلها مرة أخرى.", DONE_BY_OFFICE: "أكملت الإدارة هذه الفاتورة. لا يلزمك أي إجراء.",
      NID_INVALID: "رقم الهوية يجب أن يكون 10 أرقام.", NOTE_TOO_LONG: "الملاحظات طويلة. الحد الأقصى 1000 حرف.",
    },
  },
  en: {
    title: "Supervisors' Portal", tagline: "Complete the fuel invoices of your card", other: "العربية",
    loading: "Loading…", retry: "Try again", back: "Back", signOut: "Sign out", show: "Show", hide: "Hide", none: "None",
    login: {
      nid: "ID number (10 digits)", password: "Password", go: "Sign in", going: "Signing in…", forgot: "Forgot your password? Ask the office for a new one.",
      lockHint: "After 5 wrong attempts, sign-in stops for 15 minutes.",
      needNid: "Enter your 10-digit ID number.", needPassword: "Enter your password.",
      ended: "Your session ended. Please sign in again.",
    },
    first: {
      title: "Change password", why: "Your current password is temporary. Choose your own to continue.", current: "Temporary password", next: "New password", again: "Confirm new password",
      rules: "At least 10 characters, with letters and digits, and without your ID number.", save: "Save and continue", saving: "Saving…", mismatch: "The two passwords don't match.",
    },
    rule: {
      short: "The password is shorter than 10 characters.", long: "The password is too long.", letters: "It must have letters and digits.", nid: "It must not contain your ID number.",
      same: "Choose a password different from the temporary one.", weak: "This password is easy to guess. Choose another one.",
    },
    list: {
      hello: "Hello {name}", noCard: "No card is registered to you", search: "Search by invoice number", date: "Date", from: "From", to: "To", clear: "Clear",
      tabs: { all: "All", todo: "To do", review: "In review", returned: "Returned", approved: "Approved" },
      empty: "No invoices here.", emptyAll: "No invoices on your card yet.", noMatch: "No matching invoices.", admin: "Office:",
    },
    month: {
      label: "Monthly fuel", title: "{month} fuel:", sar: "SAR", sup_use: "My use", da_use: "Drivers", not_completed: "Not completed", other: "Other use",
      previous: "Previous month", current: "This month", failed: "The total couldn't be loaded.", noCard: "No card was registered to you in this month.",
    },
    tag: { todo: "To complete", review: "In review", returned: "Returned", approved: "Approved", office: "Completed by the office", closed: "Closed by the office" },
    invoice: {
      complete: "Complete invoice", returned: "Returned for correction", details: "Invoice details", vat: "Includes VAT", number: "Invoice number", date: "Date", card: "Card", fuel: "Fuel type",
      petrol: "Petrol {n}", diesel: "Diesel", who: "Who used the fuel?", da: "A driver", sup: "I used it",
      daNid: "Driver's ID number", myNid: "Your ID number", daHint: "Enter the ID number of the driver who used the fuel on this invoice.", myHint: "Added automatically because you used the fuel.",
      needUse: "Choose who used the fuel.", needNid: "The ID number must have 10 digits.",
      notes: "Notes (optional)", notesHint: "Anything the office should know", review: "Review before sending", adminNote: "Office comment", resend: "Send again for review",
      sent: "What you sent", use: "Use type", nid: "ID number", note: "Notes", history: "Invoice history", historyFailed: "The history couldn't be loaded.",
      office: "The office completed this invoice. You don't need to do anything.", closed: "The office closed this invoice. You don't need to do anything.", inReview: "Waiting for the office to reply.", approved: "The office approved this invoice.",
      gone: "This invoice isn't available.",
    },
    changed: { title: "Changed by the office after approval", now: "Now", cost: "Amount (SAR)", empty: "Empty" },
    confirm: {
      title: "Confirm and send", final: "You can't edit it after sending, unless the office returns it.",
      send: "Send for review", sending: "Sending…", edit: "Edit",
    },
    driver: { looking: "Looking up the name…", found: "Driver:", no_name: "In the driver list, without a name.", missing: "Not in the driver list." },
    warn: { title: "Not in the driver list", text: "ID number {nid} isn't in the driver list. Check it before sending.", fix: "Correct it", anyway: "Send anyway" },
    done: { title: "Invoice sent", text: "You'll find it under \"In review\" until the office replies.", home: "Back to my invoices" },
    event: { submitted: "You sent it", resubmitted: "You sent it again", returned: "Returned by the office", approved: "Approved by the office", closed: "Closed by the office" },
    error: {
      NETWORK: "Couldn't connect. Check your internet and try again.", FAILED: "Something went wrong. Try again in a moment.", TRY_LATER: "The service is busy. Try again in a few minutes.", NOT_READY: "The portal isn't enabled yet. Contact the office.",
      LOGIN_FAILED: "The ID number or password is wrong.", LOCKED: "Sign-in is paused after 5 wrong attempts. Try again after {time}, or ask the office for a new password.",
      CURRENT_WRONG: "The temporary password is wrong.", SIGN_IN_AGAIN: "Your new password is saved. Sign in with it.",
      NO_ACCESS: "Your session ended or the account was stopped. Sign in again or contact the office.",
      INVOICE_NOT_FOUND: "This invoice is no longer available to you.", FINISHED: "The review of this invoice is finished, so it can't be edited.", ALREADY_SUBMITTED: "This invoice was already sent and is waiting for the office.",
      CHANGED_RELOAD: "The invoice changed while you were working. Check it and send again.", DONE_BY_OFFICE: "The office completed this invoice. You don't need to do anything.",
      NID_INVALID: "The ID number must have 10 digits.", NOTE_TOO_LONG: "The notes are too long. The limit is 1000 characters.",
    },
  },
};
export function translate(lang, key, vars) {
  const text = key.split(".").reduce((o, k) => o?.[k], TEXT[lang]);
  return typeof text !== "string" ? key : text.replace(/\{(\w+)\}/g, (_, k) => vars?.[k] ?? "");
}
export const Lang = createContext(null);
export const useText = () => useContext(Lang);      // { t, lang, switchLang, errorText }
