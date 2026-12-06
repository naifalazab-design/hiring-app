# تطبيق التعيين (Supabase)

المشرف يصوّر **الهوية/الإقامة** و**البطاقة البنكية**، والتطبيق يقرأ البيانات تلقائياً ويعرضها للمراجعة، ثم يضيف تاريخ المباشرة واسم من باشر معه وتاريخ الإيقاف، ويضغط **تأكيد وحفظ**.

- لا يوجد أي مفتاح API على جوالات المشرفين: قراءة الصور تتم على الخادم (Supabase Edge Function) والمفتاح محفوظ كـ Secret في Supabase فقط.
- كل الموظفين في جدول واحد `employees`، والصور في مخزن خاص `onboarding`.
- المشرف يفعّل جواله برابط تفعيل (يحتوي رمز التطبيق فقط).

## البنية
| الجزء | الملف |
|---|---|
| الواجهة (GitHub Pages) | `index.html` |
| قاعدة البيانات + المخزن | `supabase/migrations/0001_init.sql` |
| قراءة الصور بـ Claude | `supabase/functions/extract` |
| حفظ الموظف والصور | `supabase/functions/save` |

## Secrets في Supabase
- `ANTHROPIC_API_KEY`: مفتاح Claude (للخادم فقط)
- `APP_PASSCODE`: رمز التطبيق للمشرفين

## عرض البيانات
Supabase Dashboard ← Table Editor ← `employees` (يمكن التصدير CSV)، والصور في Storage ← `onboarding`.
