# خادم وقاعدة بيانات فلسطين بلس (Palestine Plus)

خادم Node.js خفيف مع قاعدة بيانات SQLite جاهز للرفع المباشر على **Railway**.

## خطوات الرفع على Railway
1. ارفع محتويات هذا المجلد إلى مستودع على GitHub.
2. في Railway اضغط **New Project → Deploy from GitHub Repo** واختر المستودع.
3. سيبدأ الخادم تلقائياً عبر `node server.js`.
4. من إعدادات الخدمة في Railway اضغط **Generate Domain** للحصول على رابط الخادم (مثل `https://xxx.up.railway.app`).
5. *(موصى به لحفظ البيانات عند إعادة التشغيل)*: أضف **Volume** في Railway على المسار `/data` وأضف متغير البيئة `DATA_DIR=/data`.

> **ملاحظة:** أول حساب يُسجَّل في التطبيق يحصل تلقائياً على صلاحيات الإدارة (`isAdmin = 1`).
