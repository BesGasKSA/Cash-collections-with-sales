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
   3. For the body, use for example:
      `مرحباً {{1}}، {{2}}. التفاصيل: {{3}}`
      Here {{1}} is the person's first name, {{2}} is the alert and {{3}} is the
      link to the app.
   4. Submit the template and wait for approval.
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

## What people can ask the chatbot

They send any message to get the menu, then send a number:

| Number | Answer |
|---|---|
| 1 | What is waiting for me now |
| 2 | My cash: what I hold, what is waiting for me to receive, what I received and deposited today |
| 3 | Sales today: own branch, own area, or all branches for company-wide roles |
| 4 | Sales yesterday |

Collectors and drivers do not get sales figures. A message from a number the app
does not know gets **no reply**. It is only written to the audit log, with the
number masked.

## Turning it off

- **Chatbot only:** untick "Answer people who message the number".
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

**لا تلصق الرمز أو السر في أي محادثة أو بريد أبداً.**
