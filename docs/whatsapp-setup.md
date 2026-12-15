# WhatsApp setup / إعداد واتساب

The app can send alerts on WhatsApp and answer questions from people who message
the company number. Each person gets **only their own data**. Nothing works until
the steps below are done. Total time is about 30 minutes, plus Meta's template
review, which can take up to a day.

> **Never paste the token or the app secret in a chat, an email or a file.** Type them
> only in the app: **Admin › Settings › WhatsApp**.

## What you need

- The company WhatsApp Business number. It must **not** be in use in the WhatsApp
  or WhatsApp Business phone app. Meta's Cloud API takes the number over. If the
  number is on a phone today, delete that account first, or use a new number.
- A Facebook account that can manage the company's Meta Business account
  (business.facebook.com).
- **Business verification** (recommended before the daily reports go to
  everyone). In business.facebook.com › Security Center › Start verification,
  upload the commercial registration (السجل التجاري) and confirm the company's
  phone or domain. Until Meta verifies the business, the number can start
  conversations with at most 250 people a day and shows no verified name. Review
  usually takes a few working days.
- A payment method on the WhatsApp account (WhatsApp Manager › Payment
  settings). Replies to people who message the number are free; the alert,
  report and reminder templates are charged per message (Utility rate, about
  SAR 0.04 each in Saudi Arabia; check Meta's rate card at
  developers.facebook.com/docs/whatsapp/pricing).

## Steps

1. **Create the app.** Go to developers.facebook.com › My Apps › Create app.
   Choose **Business**, pick the company's business account, then add the
   **WhatsApp** product.
2. **Add the number.** In WhatsApp › API Setup, choose **Add phone number** and
   verify the company number with the SMS code. Copy the **Phone number ID** (a
   long number, *not* the phone number itself).
3. **Get a permanent token.**
   1. Go to business.facebook.com › Settings › Users › System users › Add, with
      the role **Admin**.
   2. Choose **Add assets** › Apps › your app › Full control.
   3. Choose **Generate token** › your app, and tick `whatsapp_business_messaging`
      and `whatsapp_business_management`.
   4. Set **Expiration: Never**.
   5. Copy the token straight into the app (step 9). Do not save it anywhere else.
4. **Get the app secret.** On developers.facebook.com, open your app › Settings ›
   Basic › App secret › Show. The chatbot uses it to check that each message
   really comes from Meta. Without it, the chatbot answers nobody.
5. **Connect the webhook.**
   1. Open WhatsApp › Configuration › Webhook › Edit.
   2. Paste the **Webhook URL** and the **Verify token**, both shown in Admin ›
      Settings › WhatsApp (use the Copy buttons).
   3. Press **Verify and save**.
6. **Subscribe to messages.** On the same page, under Webhook fields, choose
   **Manage** and subscribe to `messages`.
7. **Create the alert template.**
   1. Go to WhatsApp Manager › Message templates › Create.
   2. Set **Category** to Utility, **Name** to `bgc_notice` and **Language** to
      Arabic.
   3. For the body, use for example (Meta refuses a body that starts or ends
      with a field, so the last line is plain text):
      `مرحباً {{1}}، تنبيه من نظام تحصيل النقد: {{2}}. للتفاصيل افتح الرابط: {{3}} شكراً لك.`
      Here {{1}} is the person's first name, {{2}} is the alert and {{3}} is the
      link to the app.
   4. Submit the template and wait for approval.
   5. Create two more the same way, if you want the daily messages (all
      Utility, Arabic):
      - `bgc_daily_report`, four fields:
        `مرحباً {{1}}، تقريرك ليوم {{2}}: {{3}}. التفاصيل الكاملة: {{4}} شكراً لك.`
        ({{1}} name, {{2}} date, {{3}} the day's summary, {{4}} link)
      - `bgc_reminder`, four fields:
        `صباح الخير {{1}}، لديك {{2}} من البنود بانتظارك في نظام تحصيل النقد، أقدمها: {{3}}. افتحها من هنا: {{4}} شكراً لك.`
        ({{1}} name, {{2}} how many, {{3}} the oldest, {{4}} link)
      Keep the wording factual (no offers, no marketing), or Meta may move it to
      the Marketing category, which costs more.
8. **Add phone numbers to people.** In Users and permissions, give each person
   their mobile number. Collectors must have one. The chatbot only answers a
   number that belongs to exactly one active user.
9. **Turn it on.**
   1. In Admin › Settings › WhatsApp, enter the Phone number ID, the token and the
      app secret.
   2. Keep the template name `bgc_notice`.
   3. Tick who gets alerts. Collectors are ticked by default.
   4. Save, then press **Send me a test**. Your own user needs a mobile number for
      the test.
10. **Daily report and reminder** (same card, once `bgc_daily_report` and
    `bgc_reminder` are approved):
    1. Tick **Send each person their daily report at 9 pm** and/or **Remind each
       person of what waits for them at 8 am**.
    2. Tick who gets them (every role by default).
    3. Save, then press **Send me my report now** and **Send me my reminder now**
       to see what people will get.
    People with nothing to report, or nothing waiting, get nothing that day. Each
    job runs once a day even if the server restarts.
11. **Optional: pairing.** Tick **Ask each person to link their number with a
    code from the app first** when a phone number may change hands. Each person
    then opens the app › their account (the profile button) › **Link WhatsApp**,
    and sends the 6-digit code to the company number. Until they do, the chatbot
    asks them for the code and the daily messages skip them. Changing someone's
    number in Users unlinks it.

## What people can ask the chatbot

They send any message to get the menu, then send a number:

| Number | Answer |
|---|---|
| 1 | What is waiting for me now |
| 2 | My cash: what I hold, what is waiting for me to receive, what I received and deposited today |
| 3 | Sales today: own branch, own area, or all branches for company-wide roles |
| 4 | Sales yesterday |
| 5 | Today's report (the same summary as the 9 pm message) |

Sending **STOP** (or إيقاف / بند) stops that person's reports, reminders and
alerts on WhatsApp; **START** (or تشغيل / شروع) turns them back on. Meta requires
this. The chatbot still answers them when they ask. The card shows how many
people have stopped.

Collectors and drivers do not get sales figures. A message from a number the app
does not know gets **no reply**. It is only written to the audit log, with the
number masked.

## Turning it off

- **Chatbot only:** untick "Answer people who message the number".
- **Daily report or reminder only:** untick its box.
- **Everything:** press **Turn off**. This removes the token and the app secret,
  so Meta keeps nothing usable in the app.

---

## بالعربي باختصار

1. أنشئ تطبيقاً في developers.facebook.com من نوع Business، ثم أضف منتج WhatsApp.
2. أضف رقم الشركة. يجب ألا يكون الرقم مستخدماً في تطبيق واتساب على جوال. انسخ **Phone number ID**.
3. أنشئ مستخدم نظام (System user) بصلاحية Admin في business.facebook.com، ثم أنشئ له رمزاً دائماً بصلاحيتي `whatsapp_business_messaging` و`whatsapp_business_management`.
4. انسخ **App secret** من Settings › Basic.
5. في WhatsApp › Configuration › Webhook الصق **رابط Webhook** و**رمز التحقق**. تجدهما في التطبيق: الإدارة › الإعدادات › واتساب.
6. اشترك في `messages`.
7. أنشئ قالباً خدمياً (Utility) باسم `bgc_notice` باللغة العربية، فيه ثلاثة حقول: {{1}} الاسم، {{2}} التنبيه، {{3}} الرابط.
8. أضف رقم الجوال لكل مستخدم. المحصل يجب أن يكون له رقم.
9. أدخل القيم في التطبيق فقط، ثم اضغط «أرسل لي تجربة».
10. للتقرير اليومي (9 مساءً) والتذكير (8 صباحًا): أنشئ قالبين خدميين `bgc_daily_report` و`bgc_reminder` بأربعة حقول لكل منهما، وبعد اعتمادهما فعّل المربعين في البطاقة نفسها واضغط «أرسل لي تقريري الآن».
11. يُفضَّل توثيق النشاط التجاري في Meta (السجل التجاري) قبل الإرسال للجميع: بدونه لا يتجاوز الإرسال 250 شخصًا يوميًا.
12. التكلفة: الردود على من يراسل الرقم مجانية؛ كل تنبيه أو تقرير أو تذكير قالب مدفوع (نحو 0.04 ريال في السعودية، راجع جدول أسعار Meta).
13. من يرسل «إيقاف» تتوقف عنه الرسائل اليومية والتنبيهات، و«تشغيل» يعيدها. وخيار «ربط الرقم برمز» اختياري لزيادة الأمان.

**لا تلصق الرمز أو السر في أي محادثة أو بريد أبداً.**
