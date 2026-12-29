# تشغيل 082: صلاحيات مخصصة لكل مستخدم

## الطوارئ: لو الداشبورد قفل أو ظهر خطأ من قاعدة البيانات بعد 082

الصق البلوك ده **كله** في Supabase ← **SQL Editor** وشغّله. بيشتغل لوحده، وما بيمسحش أي بيانات، وبيسري فورًا. لازم النتيجة تكون `ok = true`. بعدها ابعتلي رسالة الخطأ.

```sql
-- =====================================================================
-- 082_emergency.sql   Emergency only: the dashboard is locked, or shows a database error, after 082.
--
-- Paste ALL of it in the SQL Editor and run it.  It deletes nothing and applies at once: 082
-- answers "no" to everything, without reading any table, so the old roles work exactly as before
-- 082.  Until it is turned on again, checklist ("Custom access") accounts see no data.
-- If the dashboard is still locked after this, run the emergency block of 081 too.
-- =====================================================================
do $$ begin
  if to_regprocedure('private.can_any(text[],text)') is null then raise exception 'STOP: 082 is not installed. Use the emergency block of 081.'; end if;
end $$;
create or replace function private.can_any(p_modules text[], p_level text) returns boolean language sql immutable set search_path = '' as $$ select false $$;
create or replace function private.can(p_module text, p_level text) returns boolean language sql immutable set search_path = '' as $$ select false $$;
create or replace function private.can_driver(p_identity text) returns boolean language sql immutable set search_path = '' as $$ select false $$;
create or replace function private.my_scope() returns text language sql immutable set search_path = '' as $$ select ''::text $$;
create or replace function private.not_custom() returns boolean language sql stable set search_path = '' as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'custom'
$$;
create or replace function public.my_account() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('state', private.account_gate(auth.uid(), auth.jwt() -> 'app_metadata' ->> 'role', auth.jwt() -> 'app_metadata' ->> 'project', auth.jwt() ->> 'session_id'))
$$;

select '082 is switched off' as what, count(*) = 5 as ok from pg_proc
where oid in ('private.can_any(text[],text)'::regprocedure, 'private.can(text,text)'::regprocedure, 'private.can_driver(text)'::regprocedure, 'private.my_scope()'::regprocedure, 'private.not_custom()'::regprocedure)
  and prosrc !~ 'app_role|public\.';
```

الأدوار القديمة ومدير النظام بيرجعوا زي ما كانوا قبل 082 بالظبط. حسابات «صلاحيات مخصصة» ما بتشوفش أي بيانات لحد ما نشغّل 082 تاني.

**لو لسه مقفول بعد البلوك ده**، المشكلة من 081. الصق ده كمان:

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

**بعد ما نعرف السبب ونصلّحه**، البلوك ده بيشغّل 081 و 082 تاني (ما تشغّلوش غير لما أقولك):

```sql
do $$ declare f text; begin
  for f in select after from private.users_081_saved where after is not null union all select after from private.users_082_saved where after is not null loop execute f; end loop;
end $$;
```

---

**الترتيب مهم:** قاعدة البيانات ← الـ10 سطور ← دالة `dashboard-users` ← الـ merge ← التجربة.

الصفحة اللي على الـ live دلوقتي بتفضل شغّالة عادي في كل خطوة، حتى لو وقفت بين خطوتين. النوع الجديد «صلاحيات مخصصة» بيظهر بعد الـ merge بس.

## بيعمل إيه

- بيضيف جدولين مقفولين: قائمة الصفحات (21)، وعلامات كل مستخدم.
- بيضيف 54 سياسة لحسابات «صلاحيات مخصصة» بس. ولا واحدة فيهم بتسمح بالحذف.
- بيغيّر سطر واحد في 46 دالة موجودة، علشان تسأل القائمة كمان.
- الأدوار القديمة، والبوابة، وفورم السواقين ما بيتغيّروش، وما حدش محتاج يعمل خروج ودخول. الملف بيتأكد من كل حساب قبل ما يخلص، ولو حساب واحد هيتغيّر بيقف وما بيغيّرش حاجة.

## 1. قاعدة البيانات

1. افتح Supabase ← **SQL Editor** ← استعلام جديد.
2. الصق ملف `082_user_access.sql` **كله** وشغّله **مرة واحدة**. ما تحددش جزء منه: لو في نص متحدد، المحرر بيشغّل المتحدد بس. لو المحرر حذّرك إن الاستعلام بيغيّر حاجات، وافق.
3. النتيجة **10 سطور**. الصقها هنا. لازم `ok` تكون `true` في كلهم.
   - لو ظهرت رسالة أولها `STOP`، أو أي خطأ تاني: ما فيش حاجة اتغيّرت. ابعتلي الرسالة.
   - لو الخطأ فيه `lock timeout`: الجدول كان مشغول. ما فيش حاجة اتغيّرت، شغّل الملف تاني.
4. افتح الداشبورد بحسابك، وافتح Invoices و Records و Users. وافتح فورم السواقين واتأكد إن المحطات والعربيات ظاهرة. لو في مشكلة: بلوك الطوارئ فوق.

| السطر | بيتأكد من |
|---|---|
| 1 | 21 صفحة في القائمة، منهم 14 ليهم «تعديل» |
| 2 | ما فيش حساب اتنقل: 0 حسابات و 0 علامات |
| 3 و 4 | السياسات الجديدة كلها موجودة: 50 على الجداول و 4 على الملفات |
| 5 | ولا سياسة جديدة بتسمح بالحذف |
| 6 | الـ46 دالة فيهم السطر الجديد، مرة واحدة |
| 7 | المحطات والعربيات بس مفتوحين للكل، والاتنين بيسألوا القائمة |
| 8 | ما حدش بيقرا أو يكتب الجداول الجديدة مباشرة |
| 9 | الدوال الجديدة بيناديها أصحابها بس |
| 10 | 081 لسه شغّال، و `app_role` ما اتغيّرتش |

## 2. نشر الدالة

دالة **واحدة** بس: `dashboard-users`. الباقي، ومعاهم `dashboard-password`، ما بيتنشرش تاني. افتح PowerShell وشغّل الأوامر واحد ورا التاني:

```powershell
cd C:\dev\gbe-users-082\react-dashboard
```

```powershell
npx.cmd supabase functions deploy dashboard-users --project-ref icgzjqzjmzvhnezpignp --use-api
```

- لو قال إنك مش داخل، شغّل `npx.cmd supabase login` وعيد الأمر.
- **ما تشغّلش** `supabase db push` ولا `supabase config push`.
- **Verify JWT** لازم يفضل مقفول للدالة، زي ما هو دلوقتي.
- بعدها افتح صفحة المستخدمين اللي على الـ live واتأكد إنها بتفتح.

## 3. الـ merge

بعد ما أشوف الـ10 سطور، والدالة منشورة.

## 4. التجربة على الـ live (بحساب تجربة)

1. أضف حساب تجربة «صلاحيات مخصصة» بصفحة واحدة: الفواتير، عرض.
2. ادخل بيه من متصفح تاني: بعد كلمة المرور لازم تظهر الفواتير بس، ومن غير أزرار تعديل.
3. خلّيها «تعديل» وهو فاتح: خلال دقيقة الصفحة بتتحدّث لوحدها وتظهر الأزرار، ومن غير حذف. الفاتورة المسوّاة عليها قفل.
4. اختار مشروع ADM وصفحة السجلات: لازم يشوف سواقين ADM بس.
5. شيل كل العلامات: لازم تظهر رسالة «لم تُحدد لك أي صفحة».
6. اتأكد إن السجل فيه كل خطوة، من القديم للجديد، وبعدين أوقف الحساب.
7. ادخل بحساب من الأدوار القديمة، وببوابة المشرفين: لازم يشتغلوا زي الأول.
8. بعد كده انقل الحسابات **واحد واحد**، وراجع «ما سيتغير» قبل الحفظ.

لو نقلت حساب وحصلت مشكلة: من **تعديل** اختار دوره القديم. بيرجع زي ما كان، بنفس مشروعه.

## من بعد 082

- لو `082_verify.sql` اتشغّل بعد أول حساب مخصص، السطر 2 هيبقى `false` عادي.
- أي صفحة أو جدول أو دالة جديدة لازم تتضاف لخريطة الصلاحيات. في اختبار بيقف لو اتنست.

## الرجوع الكامل (مش للطوارئ)

1. رجّع كل حساب «صلاحيات مخصصة» لدوره القديم أو لمدير النظام من صفحة المستخدمين، **حتى المتوقف**. الملف بيقف لوحده لو لقى حساب.
2. رجّع الـ merge.
3. شغّل `082_rollback.sql` كله مرة واحدة. لازم السطرين يبقوا `true`.
4. دالة `dashboard-users` الجديدة بتشتغل مع 081 لوحده، فمش لازم ترجع.

لو عايز ترجّع 081 كمان: 082 الأول وبعده 081. ملف 081 بيقف طول ما 082 موجود.
