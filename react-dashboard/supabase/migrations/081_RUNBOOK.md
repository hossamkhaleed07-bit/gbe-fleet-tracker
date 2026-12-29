# تشغيل 081: صفحة المستخدمين

## الطوارئ: لو الداشبورد قفل أو ظهر خطأ من قاعدة البيانات بعد 081

الصق البلوك ده **كله** في Supabase ← **SQL Editor** وشغّله. بيشتغل لوحده، وما بيمسحش أي بيانات، وبيسري فورًا. لازم آخر نتيجة تكون `ok = true`. بعدها ابعتلي رسالة الخطأ.

```sql
-- =====================================================================
-- 081_emergency.sql   Emergency only: the dashboard is locked, or shows a database error, after 081.
--
-- Paste ALL of it in the SQL Editor and run it.  It needs nothing from 081, deletes nothing, and
-- applies at once: roles come from the sign-in token again, exactly as before 081.
-- While it is on, an account that was stopped, or has a temporary password, is limited only by
-- Supabase's own sign-in, as before 081.
-- =====================================================================
create or replace function private.app_role() returns text
language sql stable
as $$
  select coalesce((select auth.jwt()) -> 'app_metadata' ->> 'role', '')
$$;

do $$ begin
  if to_regprocedure('public.my_account()') is not null then      -- no open page is signed out by mistake
    execute 'create or replace function public.my_account() returns jsonb language sql stable set search_path = '''' as ''select ''''{"state": "ok"}''''::jsonb''';
  end if;
end $$;

select 'app_role is the old version again' as what, not prosecdef and md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g'))) = 'a689efce2f27228ee83a084e6db46212' as ok
from pg_proc where oid = 'private.app_role()'::regprocedure;
```

بيرجّع `app_role` زي ما كانت قبل 081 بالظبط: كل واحد بصلاحياته من نظام الدخول. لحد ما نرجّع 081، الحساب المتوقف أو اللي عليه كلمة مرور مؤقتة بيقفله نظام الدخول بس (زي قبل 081).

**بعد ما نعرف السبب ونصلّحه**، البلوك ده بيشغّل 081 تاني (ما تشغّلوش غير لما أقولك):

```sql
do $$ declare f text; begin
  for f in select after from private.users_081_saved where after is not null loop execute f; end loop;
end $$;
```

---

**الترتيب مهم:** قاعدة البيانات ← فحص كلمة المرور ← الدالتين ← الـ merge.

## بيعمل إيه

- بيضيف 3 جداول مقفولة (الأقسام، بيانات المستخدمين، سجل التغييرات)، ودوال للـ admin.
- بيغيّر دالة واحدة موجودة: `private.app_role`. بعد كده الإيقاف وتغيير الدور وكلمة المرور الجديدة بيسروا فورًا، مش بعد ساعة.
- بيقفل `stations` و `vehicles` قدام الحسابات المقفولة بس.
- صلاحيات الحسابات الموجودة ما بتتغيّرش، وما حدش محتاج يعمل خروج ودخول. الملف نفسه بيتأكد من كل حساب قبل ما يخلص، ولو حساب واحد هيتقفل بيقف وما بيغيّرش حاجة.

## 1. قاعدة البيانات

1. افتح Supabase ← **SQL Editor** ← استعلام جديد.
2. الصق ملف `081_users.sql` **كله** وشغّله **مرة واحدة**. ما تحددش جزء منه: لو في نص متحدد، المحرر بيشغّل المتحدد بس. لو المحرر حذّرك إن الاستعلام بيغيّر حاجات، وافق.
3. النتيجة بتظهر على طول: **10 سطور**. الصقها هنا. لازم `ok` تكون `true` في كلهم.
   - لو ظهرت رسالة أولها `STOP`، أو أي خطأ تاني: ما فيش حاجة اتغيّرت. ابعتلي الرسالة.
   - لو الخطأ فيه `lock timeout`: الجدول كان مشغول. ما فيش حاجة اتغيّرت، شغّل الملف تاني.
4. افتح الداشبورد بحسابك، وافتح Invoices و Fleet. لازم يشتغلوا زي الأول. وافتح فورم السواقين واتأكد إن المحطات والعربيات ظاهرة. لو في مشكلة: بلوك الطوارئ فوق.

## 2. قبل نشر الدالتين: إعدادات الدخول

في Supabase ← **Authentication** ← **Sign In / Providers**:

| الإعداد | لازم يكون |
|---|---|
| **Minimum password length** (جوه Email) | **10 أو أقل**. لو أكتر من 10، **ما تنشرش** وابعتلي الرقم: كلمة المرور اللي هيختارها المستخدم ممكن تترفض |
| **Password requirements** | «حروف وأرقام» أو من غير شروط. لو بيطلب رموز، ابعتلي قبل النشر |
| **Email** | مفعّل |
| **Allow new users to sign up** | مقفول |

ابعتلي الرقم اللي لقيته.

## 3. نشر الدالتين

افتح PowerShell وشغّل الأوامر واحد ورا التاني:

```powershell
cd C:\dev\gbe-users-081\react-dashboard
```

```powershell
npx.cmd supabase login
```

```powershell
npx.cmd supabase functions deploy dashboard-users dashboard-password --project-ref icgzjqzjmzvhnezpignp --use-api
```

- الأمر بينشر الدالتين دول بس. دوال المشرفين التلاتة ما بتتنشرش تاني.
- **ما تشغّلش** `supabase db push` ولا `supabase config push`.
- لو ظهر `unknown flag`، شيل `--use-api` وعيد الأمر.
- في Dashboard ← **Edge Functions** لازم الاسمين يظهروا، و **Verify JWT** يكون مقفول فيهم. ده مقصود: كل دالة بتسأل Supabase مين اللي بينادي.
- مفيش أي مفتاح محتاج يتنسخ. ما تبعتش `service_role` لأي حد.

## 4. الـ merge

بعد ما أشوف الـ10 سطور، والرقم من الخطوة 2، والدالتين منشورين.

## 5. تجربة على الـ live (بحساب تجربة، مش حساب حقيقي)

**انتبه:** لحد 082 النوع الوحيد المتاح هو «مدير النظام»، يعني حساب التجربة هيبقى له كل الصلاحيات. اعمل الخطوات ورا بعض وأوقفه في الآخر.

1. **المستخدمون** ← **إضافة مستخدم**. خد كلمة المرور المؤقتة.
2. ادخل بيه من متصفح تاني: لازم تظهر شاشة اختيار كلمة المرور بس.
3. اختار كلمة مرور: الداشبورد بيفتح.
4. اعمله **إيقاف** وصفحته مفتوحة: لازم يتقفل خلال دقيقة، وما يقدرش يدخل تاني.
5. اتأكد إن السجل فيه الخطوات دي كلها ومن غير أي كلمة مرور. سيب الحساب متوقف.
6. ادخل بوابة المشرفين بحساب مشرف: لازم تشتغل زي الأول.

تغيير الدور والمشروع بيتجرّب مع 082.

## من بعد 081

- **تغيير الدور أو المشروع أو الإيقاف من صفحة المستخدمين بس.** لو اتغيّر من Supabase مباشرة، الحساب هيتقفل ويظهر «لم يكتمل»، و«إكمال» بيرجّع القيم المحفوظة في الصفحة.
- لو `081_verify.sql` اتشغّل بعد كده، السطرين 2 و10 ممكن يبقوا `false` عادي: حساب متوقف، أو كلمة مرور مؤقتة، أو سطر جديد في السجل.

## الرجوع الكامل (مش للطوارئ)

1. رجّع الـ merge.
2. لو في كلمات مرور مؤقتة أو حسابات «لم يكتمل»، خلّصها الأول: الملف بيقف لوحده لو لقاها.
3. صدّر السجل: `select * from public.access_audit_log order by id;`
4. شغّل `081_rollback.sql` كله مرة واحدة. لو السجل فيه تغييرات، الملف بيقف وبيقولك تعمل إيه.
5. امسح الدالتين `dashboard-users` و `dashboard-password` من Edge Functions.

اللي اتوقف أو اتغيّر دوره في آخر ساعة ممكن يرجع له الوصول القديم لحد ما الـ token بتاعه يخلص (ساعة بالكتير).
