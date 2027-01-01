// ---------- Notification emails (2026-10-09) ----------
// The user: "the mail sent to the users to take actions, and the status updates on
// the request they created, has no design". Every email about a request is drawn
// here, in one layout, in the reader's own language (userLang_): the company band
// with the logo, what happened in one line, the amount on a slip that names who
// hands it to whom, the request's details, the cash worked through to the net
// (the same parts as cashCalcRows_ in the client), what it carries, where it
// stands, and one button that opens that very request in the app (?open=...,
// read by the client's openFromLink_). A plain-text copy goes with it.
// Sending is best-effort everywhere, as before: a mail failure never fails an action.

var NM_ = {
  en: {
    dir: 'ltr', org: 'Best Gas Carrier Co.', app: 'Cash Collection',
    tag: { action: 'Action needed', bad: 'Needs attention', good: 'Completed', info: 'Status update', warn: 'Alert' },
    kind: { car_to_location: 'Car to branch handover', location_to_cluster: 'Branch to area handover', cluster_to_collector: 'Area to collector handover', collector_to_collector: 'Collector to collector handover', deposit: 'Bank deposit', batch: 'Area upload' },
    st: { pending: 'Waiting for receipt', pending_deputy: 'Waiting for the operations check', confirmed: 'Received', disputed: 'Disputed', returned: 'Returned for correction', rejected: 'Rejected', completed: 'Deposited', deputy_approved: 'Approved', approving: 'Being approved', voided: 'Cancelled' },
    ev: {
      collector_receive: { s: 'Collection request for you: {amount} SAR from {branch}', h: 'Please collect {amount} SAR', l: '{by} approved collection request {no} sent by area manager {from} for {branch}. Collect the cash from the branch, count it, then confirm what you actually received with the button below.', b: 'Receive the request now', t: 'action' },
      confirm_receipt: { s: 'Confirm receipt: {amount} SAR from {from}', h: 'Cash is on its way to you', l: '{from} has handed you {amount} SAR. Count it, then confirm the amount you actually received.', b: 'Confirm receipt', t: 'action' },
      deputy_validate: { s: 'Check needed: {from}\'s handover of {amount} SAR', h: 'A handover is waiting for your check', l: '{from} is sending {amount} SAR to {to}. It reaches the collector only after you check it.', b: 'Review the request', t: 'action' },
      deputy_validate_rev: { s: 'Corrected handover (version {rev}) waiting for your check', h: 'A corrected handover is back for your check', l: '{from} corrected the handover you returned and sent it again: {amount} SAR to {to}.', b: 'Review the request', t: 'action' },
      returned: { s: 'Returned for correction: your handover of {amount} SAR', h: 'Your handover was returned', l: '{by} returned your handover of {amount} SAR to {to}. The cash is back with you: correct the request and send it again.', b: 'Correct and send again', t: 'bad' },
      confirmed: { s: 'Received in full: your handover of {amount} SAR', h: 'Your handover was received', l: '{to} confirmed receiving the full {amount} SAR.', b: 'View the request', t: 'good' },
      confirmed_short: { s: 'Received short: your handover of {declared} SAR', h: 'Your handover was received short', l: '{to} received {amount} SAR of the {declared} SAR you declared. The difference is recorded against this request.', b: 'View the request', t: 'bad' },
      confirmed_over: { s: 'Received over: your handover of {declared} SAR', h: 'Your handover was received with more cash', l: '{to} received {amount} SAR where you declared {declared} SAR. The difference is recorded against this request.', b: 'View the request', t: 'warn' },
      validated: { s: 'Checked and sent on: your handover of {amount} SAR', h: 'Your handover passed the operations check', l: '{by} checked your handover of {amount} SAR and sent it to {to} to receive.', b: 'View the request', t: 'good' },
      disputed: { s: 'Disputed: handover of {amount} SAR from {from}', h: 'A handover was disputed', l: '{by} disputed the handover of {amount} SAR from {from} to {to}. It stays on hold until finance or an administrator settles it.', b: 'Review the dispute', t: 'bad' },
      disputed_sender: { s: 'Your handover of {amount} SAR was disputed', h: 'Your handover was disputed', l: '{by} disputed your handover of {amount} SAR to {to}. Finance or an administrator will settle it.', b: 'View the request', t: 'bad' },
      resolved_confirm: { s: 'Dispute settled: handover of {amount} SAR accepted', h: 'The dispute was settled', l: '{by} settled the dispute and accepted the handover at {amount} SAR.', b: 'View the request', t: 'good' },
      resolved_reject: { s: 'Dispute settled: handover of {amount} SAR rejected', h: 'The handover was rejected', l: '{by} rejected the handover of {amount} SAR. Its cash went back to {from} to be handed over again.', b: 'View the request', t: 'bad' },
      shortfall: { s: 'Received short: {short} SAR missing on {no}', h: 'A handover was received short', l: '{to} received {amount} SAR of the {declared} SAR {from} declared.', b: 'Open the request', t: 'warn' },
      deposit_confirm: { s: 'Deposit to confirm: {amount} SAR from {from}', h: 'A collector recorded a bank deposit', l: '{from} recorded a deposit of {amount} SAR. Check it against the bank statement, then confirm it or reject it with a reason.', b: 'Confirm or reject', t: 'info' },
      deposit_rejected: { s: 'Deposit rejected by the accountant: {from}, {amount} SAR', h: 'A deposit was rejected', l: '{by} rejected the deposit of {amount} SAR recorded by {from}. Reason: {why}. The requests it closed are back with the collector.', b: 'Open the deposit', t: 'bad' },
      deposit_partial: { s: 'Part deposit: {from} banked {amount} SAR of {due}', h: 'A collector banked part of what he holds', l: '{from} banked {amount} SAR of {due} SAR due. It settled his oldest requests; {open} request(s) stay with him and he still owes {owed} SAR. His balance was last zero on {zero}.', b: 'Open the deposit', t: 'warn' },
      deposit_late: { s: 'Deposit recorded late: {from}, banked {bank}', h: 'A collector recorded an old deposit', l: '{from} recorded today a deposit of {amount} SAR that he says he banked on {bank}. His reason: {why}. Only the cash he had received by that day was taken.', b: 'Open the deposit', t: 'warn' },
      deposit_short: { s: 'Deposit short by {short} SAR: {from}', h: 'A collector deposited less than due', l: '{from} banked {amount} SAR while {declared} SAR was due: {short} SAR short. The deficit stays on his balance and is owed with his next deposit.', b: 'Open the deposit', t: 'bad' },
      receipt_mismatch: { s: 'Deposit receipt does not match: {amount} SAR from {from}', h: 'A deposit receipt does not match', l: '{from} banked {amount} SAR, but the receipt he uploaded does not match what he entered. The deposit is recorded; check the receipt.', b: 'Open the deposit', t: 'warn' },
      receipt_unread: { s: 'Deposit receipt unclear: {amount} SAR from {from}', h: 'A deposit receipt could not be read', l: '{from} banked {amount} SAR, but the receipt he uploaded could not be read. The deposit is recorded; check the receipt.', b: 'Open the deposit', t: 'warn' },
      overage: { s: 'Received over: {short} SAR more on {no}', h: 'A handover was received with more cash', l: '{to} received {amount} SAR where {from} declared {declared} SAR.', b: 'Open the request', t: 'warn' },
      large_info: { s: 'Large handover received: {amount} SAR', h: 'A large handover was received', l: '{to} received {amount} SAR from {from}, above the {limit} SAR limit. Finance or an administrator gives it a second sign-off; nothing is needed from you.', b: 'View the request', t: 'info' },
      large: { s: 'Second sign-off needed: {amount} SAR', h: 'A large handover needs a second sign-off', l: '{to} received {amount} SAR from {from}, above the {limit} SAR limit. It has moved on; a second sign-off from finance or an administrator is still required.', b: 'Give the second sign-off', t: 'action' },
      stale: { s: 'Waiting {hours} hours: {amount} SAR not yet received', h: 'A handover has waited too long', l: '{from} handed over {amount} SAR to {to} {hours} hours ago and it has not been confirmed yet.', b: 'Open the request', t: 'warn' },
      held: { s: 'Held {hours} hours: {amount} SAR not passed on', h: 'Cash has been held too long', l: '{to} has held {amount} SAR for {hours} hours without passing it to the next step.', b: 'Open the request', t: 'warn' },
      batch_pending: { s: 'Area upload of {amount} SAR waiting for your approval', h: 'An area upload is waiting for your approval', l: '{from} uploaded the day of {place}: {amount} SAR in cash to hand over.', b: 'Review the upload', t: 'action' },
      batch_rejected: { s: 'Your area upload of {amount} SAR was rejected', h: 'Your area upload was rejected', l: '{by} rejected your upload of {amount} SAR. Correct it and send it again.', b: 'Correct the upload', t: 'bad' },
      batch_approved: { s: 'Approved: your area upload of {amount} SAR', h: 'Your area upload was approved', l: '{by} approved your upload of {amount} SAR. It is now on its way to the collectors.', b: 'View the upload', t: 'good' },
      stock_short: { s: 'Sold without stock: {item} at {branch}', h: 'A sale was saved without stock', l: '{by} saved a sale of {sold} {item} at {branch} on {date} with only {onHand} on hand. The sale is kept; the stock is short by {short} until a purchase, a transfer or a count covers it.', b: 'Open the stock', t: 'warn', item: 'Stock item', onHand: 'On hand before the sale', sold: 'Selling', short: 'Short by', date: 'Sale date', place: 'Branch' },
      risk: { s: 'High-severity report: {title}', h: 'A high-severity report was filed', l: '{by} filed a high-severity report. Review it in the risk register.', b: 'Open the register', t: 'warn' }
    },
    f: { no: 'Request number', kind: 'Type', from: 'From', to: 'To', place: 'Branch', area: 'Area', city: 'City', created: 'Created', status: 'Status now', declared: 'Declared', received: 'Received', short: 'Short', over: 'Over', reason: 'Reason', note: 'Note', disputeNote: 'Dispute note', resolution: 'Settlement note', correction: 'What was corrected', rev: 'Version', prev: 'Previous version', ref: 'Bank reference', hours: 'Waiting', limit: 'Limit', title: 'Title', desc: 'Description', by: 'Reported by', severity: 'Severity', amount: 'Amount', handedBy: 'Handed over by', receivedBy: 'Received by' },
    sec: { details: 'Request details', calc: 'How the amount is worked out', carries: 'What it carries', stages: 'Where it stands', more: 'and {n} more' },
    calc: { storeCash: 'Branch cash sales', carCash: 'Car cash sales', posCash: 'POS cash sales', otherCash: 'Other collections', creditFee: 'Credit customers\' delivery fees', chFee: 'Sales channels\' delivery fees', over: 'Received over', totalIn: 'Total collected', delivery: 'Delivery fees paid to the bank (before VAT)', credit: 'Credit sales', creditFeeOff: 'Credit delivery fees, paid later', commission: 'Customer commissions', chCom: 'Sales channel commissions', discount: 'Discounts', transfer: 'Customer bank transfers', expense: 'Expenses paid out', banked: 'POS settlements (الموازنات), banked by the device', short: 'Received short', totalOut: 'Total deductions', diff: 'Unexplained difference', net: 'Net cash' },
    stg: ['Entered', 'Branch', 'Area', 'Operations check', 'Collector', 'Bank'],
    sar: 'SAR', amountTo: 'to hand over', amountGot: 'received',
    fallback: 'If the button does not open, copy this link into your browser:',
    why: 'You receive this because you take part in this request in Best Gas Cash Collection. It was sent automatically; replies are not read.',
    hi: 'Hello {name},'
  },
  ar: {
    dir: 'rtl', org: 'شركة الناقل الأفضل للغاز', app: 'تحصيل النقدية',
    tag: { action: 'مطلوب إجراء منك', bad: 'يحتاج انتباهك', good: 'تم بنجاح', info: 'تحديث الحالة', warn: 'تنبيه' },
    kind: { car_to_location: 'تسليم من السيارة إلى الفرع', location_to_cluster: 'تسليم من الفرع إلى المنطقة', cluster_to_collector: 'تسليم من المنطقة إلى المحصّل', collector_to_collector: 'تسليم من محصّل إلى محصّل', deposit: 'إيداع بنكي', batch: 'رفع بيانات المنطقة' },
    st: { pending: 'بانتظار الاستلام', pending_deputy: 'بانتظار تحقق العمليات', confirmed: 'تم الاستلام', disputed: 'معترض عليه', returned: 'أُعيد للتصحيح', rejected: 'مرفوض', completed: 'تم الإيداع', deputy_approved: 'معتمد', approving: 'قيد الاعتماد', voided: 'ملغى' },
    ev: {
      collector_receive: { s: 'طلب تحصيل بانتظار استلامك: {amount} ريال من فرع {branch}', h: 'مطلوب منك استلام {amount} ريال', l: 'اعتمد {by} طلب التحصيل رقم {no} المرسل من مدير المنطقة {from} عن فرع {branch}. نرجو منك استلام المبلغ من الفرع وعدّه، ثم تأكيد ما استلمته فعلاً من الزر أدناه. إن اختلف المبلغ فاكتب ما عددته، ويُسجَّل الفرق ويُبلَّغ عنه.', b: 'استلام الطلب الآن', t: 'action' },
      confirm_receipt: { s: 'أكّد الاستلام: {amount} ريال من {from}', h: 'نقدية في طريقها إليك', l: 'سلّمك {from} مبلغ {amount} ريال. عُدّ المبلغ ثم أكّد ما استلمته فعلاً.', b: 'تأكيد الاستلام', t: 'action' },
      deputy_validate: { s: 'مطلوب تحققك: تسليم {from} بمبلغ {amount} ريال', h: 'طلب تسليم بانتظار تحققك', l: 'يرسل {from} مبلغ {amount} ريال إلى {to}، ولا يصل إلى المحصّل إلا بعد تحققك.', b: 'مراجعة الطلب', t: 'action' },
      deputy_validate_rev: { s: 'طلب مصحَّح (النسخة {rev}) بانتظار تحققك', h: 'عاد إليك طلب مصحَّح للتحقق', l: 'صحّح {from} الطلب الذي أعدته وأرسله من جديد: {amount} ريال إلى {to}.', b: 'مراجعة الطلب', t: 'action' },
      returned: { s: 'أُعيد للتصحيح: طلب تسليمك بمبلغ {amount} ريال', h: 'أُعيد طلب تسليمك', l: 'أعاد {by} طلب تسليمك بمبلغ {amount} ريال إلى {to}. النقدية عادت إليك: صحّح الطلب وأرسله من جديد.', b: 'تصحيح وإعادة الإرسال', t: 'bad' },
      confirmed: { s: 'تم الاستلام كاملاً: تسليمك بمبلغ {amount} ريال', h: 'تم استلام تسليمك', l: 'أكّد {to} استلام المبلغ كاملاً: {amount} ريال.', b: 'عرض الطلب', t: 'good' },
      confirmed_short: { s: 'استُلم ناقصاً: تسليمك بمبلغ {declared} ريال', h: 'استُلم تسليمك بنقص', l: 'استلم {to} مبلغ {amount} ريال من أصل {declared} ريال أعلنتها. سُجّل الفرق على هذا الطلب.', b: 'عرض الطلب', t: 'bad' },
      confirmed_over: { s: 'استُلم بزيادة: تسليمك بمبلغ {declared} ريال', h: 'استُلم تسليمك بزيادة', l: 'استلم {to} مبلغ {amount} ريال بينما أعلنت {declared} ريال. سُجّل الفرق على هذا الطلب.', b: 'عرض الطلب', t: 'warn' },
      validated: { s: 'تم التحقق والإرسال: تسليمك بمبلغ {amount} ريال', h: 'اجتاز طلبك تحقق العمليات', l: 'تحقق {by} من تسليمك بمبلغ {amount} ريال وأرسله إلى {to} لاستلامه.', b: 'عرض الطلب', t: 'good' },
      disputed: { s: 'اعتراض: تسليم بمبلغ {amount} ريال من {from}', h: 'تم الاعتراض على تسليم', l: 'اعترض {by} على تسليم {amount} ريال من {from} إلى {to}. يبقى معلّقاً حتى تبتّ فيه المالية أو الإدارة.', b: 'مراجعة الاعتراض', t: 'bad' },
      disputed_sender: { s: 'اعتُرض على تسليمك بمبلغ {amount} ريال', h: 'تم الاعتراض على تسليمك', l: 'اعترض {by} على تسليمك بمبلغ {amount} ريال إلى {to}. ستبتّ فيه المالية أو الإدارة.', b: 'عرض الطلب', t: 'bad' },
      resolved_confirm: { s: 'حُسم الاعتراض: قُبل التسليم بمبلغ {amount} ريال', h: 'حُسم الاعتراض', l: 'حسم {by} الاعتراض وقبل التسليم بمبلغ {amount} ريال.', b: 'عرض الطلب', t: 'good' },
      resolved_reject: { s: 'حُسم الاعتراض: رُفض التسليم بمبلغ {amount} ريال', h: 'رُفض التسليم', l: 'رفض {by} التسليم بمبلغ {amount} ريال، وعادت النقدية إلى {from} ليسلّمها من جديد.', b: 'عرض الطلب', t: 'bad' },
      shortfall: { s: 'استلام ناقص: ينقص {short} ريال في {no}', h: 'استُلم تسليم بنقص', l: 'استلم {to} مبلغ {amount} ريال من أصل {declared} ريال أعلنها {from}.', b: 'فتح الطلب', t: 'warn' },
      deposit_confirm: { s: 'إيداع بانتظار تأكيدك: {amount} ريال من {from}', h: 'محصّل سجّل إيداعًا بنكيًا', l: 'سجّل {from} إيداعًا بمبلغ {amount} ريال. راجعه مع كشف البنك ثم أكّده أو ارفضه مع ذكر السبب.', b: 'أكّد أو ارفض', t: 'info' },
      deposit_rejected: { s: 'رفض المحاسب إيداعًا: {from}، {amount} ريال', h: 'رُفض إيداع', l: 'رفض {by} إيداع {from} بمبلغ {amount} ريال. السبب: {why}. عادت الطلبات التي أغلقها إلى المحصّل.', b: 'فتح الإيداع', t: 'bad' },
      deposit_partial: { s: 'إيداع جزئي: أودع {from} {amount} ريال من {due}', h: 'محصّل أودع جزءًا مما بحوزته', l: 'أودع {from} مبلغ {amount} ريال من {due} ريال مستحقة. سُدّدت به أقدم طلباته؛ ويبقى معه {open} طلب ويُستحق عليه {owed} ريال. آخر يوم كان رصيده فيه صفرًا: {zero}.', b: 'فتح الإيداع', t: 'warn' },
      deposit_late: { s: 'إيداع مسجّل متأخرًا: {from}، أُودع في {bank}', h: 'محصّل سجّل إيداعًا قديمًا', l: 'سجّل {from} اليوم إيداعًا بمبلغ {amount} ريال يقول إنه أودعه في {bank}. السبب: {why}. أُخذ فقط ما كان قد استلمه حتى ذلك اليوم.', b: 'فتح الإيداع', t: 'warn' },
      deposit_short: { s: 'إيداع ناقص {short} ريال: {from}', h: 'محصّل أودع أقل من المستحق', l: 'أودع {from} مبلغ {amount} ريال والمستحق {declared} ريال: بعجز {short} ريال. يبقى العجز في رصيده ويُستحق مع إيداعه التالي.', b: 'فتح الإيداع', t: 'bad' },
      receipt_mismatch: { s: 'إيصال إيداع غير مطابق: {amount} ريال من {from}', h: 'إيصال إيداع لا يطابق المُدخل', l: 'أودع {from} مبلغ {amount} ريال، لكن الإيصال المرفوع لا يطابق ما أدخله. سُجّل الإيداع؛ يُرجى مراجعة الإيصال.', b: 'فتح الإيداع', t: 'warn' },
      receipt_unread: { s: 'إيصال إيداع غير واضح: {amount} ريال من {from}', h: 'تعذّرت قراءة إيصال إيداع', l: 'أودع {from} مبلغ {amount} ريال، لكن تعذّرت قراءة الإيصال المرفوع. سُجّل الإيداع؛ يُرجى مراجعة الإيصال.', b: 'فتح الإيداع', t: 'warn' },
      overage: { s: 'استلام بزيادة: {short} ريال زيادة في {no}', h: 'استُلم تسليم بزيادة', l: 'استلم {to} مبلغ {amount} ريال بينما أعلن {from} مبلغ {declared} ريال.', b: 'فتح الطلب', t: 'warn' },
      large_info: { s: 'استُلم تسليم كبير: {amount} ريال', h: 'استُلم تسليم كبير', l: 'استلم {to} مبلغ {amount} ريال من {from}، وهو فوق حد {limit} ريال. تعطيه المالية أو الإدارة موافقة ثانية، ولا شيء مطلوب منك.', b: 'عرض الطلب', t: 'info' },
      large: { s: 'مطلوب موافقة ثانية: {amount} ريال', h: 'تسليم كبير يحتاج موافقة ثانية', l: 'استلم {to} مبلغ {amount} ريال من {from}، وهو فوق حد {limit} ريال. انتقل المبلغ للمرحلة التالية، ويبقى مطلوباً توقيع ثانٍ من المالية أو الإدارة.', b: 'إعطاء الموافقة الثانية', t: 'action' },
      stale: { s: 'بانتظار منذ {hours} ساعة: {amount} ريال لم يُستلم بعد', h: 'تسليم تأخر تأكيده', l: 'سلّم {from} مبلغ {amount} ريال إلى {to} قبل {hours} ساعة ولم يُؤكَّد استلامه بعد.', b: 'فتح الطلب', t: 'warn' },
      held: { s: 'محتفظ به منذ {hours} ساعة: {amount} ريال لم يُسلَّم', h: 'نقدية محتفظ بها لفترة طويلة', l: 'يحتفظ {to} بمبلغ {amount} ريال منذ {hours} ساعة دون تسليمه للمرحلة التالية.', b: 'فتح الطلب', t: 'warn' },
      batch_pending: { s: 'رفع بيانات منطقة بمبلغ {amount} ريال بانتظار اعتمادك', h: 'رفع بيانات منطقة بانتظار اعتمادك', l: 'رفع {from} يوم {place}: {amount} ريال نقداً للتسليم.', b: 'مراجعة الرفع', t: 'action' },
      batch_rejected: { s: 'رُفض رفع بياناتك بمبلغ {amount} ريال', h: 'رُفض رفع بياناتك', l: 'رفض {by} رفعك بمبلغ {amount} ريال. صحّحه وأرسله من جديد.', b: 'تصحيح الرفع', t: 'bad' },
      batch_approved: { s: 'اعتُمد رفع بياناتك بمبلغ {amount} ريال', h: 'اعتُمد رفع بياناتك', l: 'اعتمد {by} رفعك بمبلغ {amount} ريال، وهو الآن في طريقه إلى المحصّلين.', b: 'عرض الرفع', t: 'good' },
      stock_short: { s: 'بيع بلا مخزون: {item} في {branch}', h: 'سُجّل بيع دون مخزون كافٍ', l: 'سجّل {by} بيع {sold} من {item} في {branch} بتاريخ {date} والمتوفر {onHand} فقط. البيع محفوظ، والمخزون ناقص بمقدار {short} حتى يغطيه شراء أو تحويل أو جرد.', b: 'فتح المخزون', t: 'warn', item: 'الصنف المخزني', onHand: 'المتوفر قبل البيع', sold: 'الكمية المباعة', short: 'النقص', date: 'تاريخ البيع', place: 'الفرع' },
      risk: { s: 'بلاغ عالي الخطورة: {title}', h: 'سُجّل بلاغ عالي الخطورة', l: 'سجّل {by} بلاغاً عالي الخطورة. راجعه في سجل المخاطر.', b: 'فتح السجل', t: 'warn' }
    },
    f: { no: 'رقم الطلب', kind: 'النوع', from: 'من', to: 'إلى', place: 'الفرع', area: 'المنطقة', city: 'المدينة', created: 'تاريخ الإنشاء', status: 'الحالة الآن', declared: 'المُعلن', received: 'المُستلم', short: 'النقص', over: 'الزيادة', reason: 'السبب', note: 'ملاحظة', disputeNote: 'سبب الاعتراض', resolution: 'ملاحظة الحسم', correction: 'ما تم تصحيحه', rev: 'النسخة', prev: 'النسخة السابقة', ref: 'المرجع البنكي', hours: 'مدة الانتظار', limit: 'الحد', title: 'العنوان', desc: 'الوصف', by: 'المُبلِّغ', severity: 'الخطورة', amount: 'المبلغ', handedBy: 'سلّمه', receivedBy: 'استلمه' },
    sec: { details: 'تفاصيل الطلب', calc: 'كيف حُسب المبلغ', carries: 'ما يتضمنه', stages: 'أين وصل الطلب', more: 'و{n} أخرى' },
    calc: { storeCash: 'مبيعات الفرع النقدية', carCash: 'مبيعات السيارات النقدية', posCash: 'مبيعات أجهزة نقاط البيع النقدية', otherCash: 'تحصيلات أخرى', creditFee: 'رسوم توصيل عملاء الآجل', chFee: 'رسوم توصيل قنوات البيع', over: 'زيادة في الاستلام', totalIn: 'إجمالي المحصَّل', delivery: 'رسوم توصيل مدفوعة للبنك (قبل الضريبة)', credit: 'مبيعات آجلة', creditFeeOff: 'رسوم توصيل الآجل، تُحصَّل لاحقاً', commission: 'عمولات العملاء', chCom: 'عمولات قنوات البيع', discount: 'الخصومات', transfer: 'تحويلات العملاء البنكية', expense: 'مصروفات مدفوعة', banked: 'الموازنات: مبيعات شبكة أجهزة POS المودعة مباشرة', short: 'نقص في الاستلام', totalOut: 'إجمالي الخصومات', diff: 'فرق غير مفسَّر', net: 'صافي النقدية' },
    stg: ['الإدخال', 'الفرع', 'المنطقة', 'تحقق العمليات', 'المحصّل', 'البنك'],
    sar: 'ريال', amountTo: 'للتسليم', amountGot: 'مُستلم',
    fallback: 'إن لم يفتح الزر، انسخ هذا الرابط في المتصفح:',
    why: 'وصلتك هذه الرسالة لأنك طرف في هذا الطلب في نظام تحصيل النقدية لدى الناقل الأفضل للغاز. أُرسلت تلقائياً ولا تُقرأ الردود عليها.',
    hi: 'مرحباً {name}،'
  },
  ur: {
    dir: 'rtl', org: 'بیسٹ گیس کیریئر کمپنی', app: 'کیش کلیکشن',
    tag: { action: 'آپ کی کارروائی درکار ہے', bad: 'توجہ درکار ہے', good: 'مکمل ہو گیا', info: 'حالت کی تازہ کاری', warn: 'انتباہ' },
    kind: { car_to_location: 'گاڑی سے برانچ کو حوالگی', location_to_cluster: 'برانچ سے علاقے کو حوالگی', cluster_to_collector: 'علاقے سے کلکٹر کو حوالگی', collector_to_collector: 'کلکٹر سے کلکٹر کو حوالگی', deposit: 'بینک ڈپازٹ', batch: 'علاقے کا اپ لوڈ' },
    st: { pending: 'وصولی کا انتظار', pending_deputy: 'آپریشنز کی جانچ کا انتظار', confirmed: 'وصول ہو گیا', disputed: 'اعتراض شدہ', returned: 'درستی کے لیے واپس', rejected: 'مسترد', completed: 'جمع ہو گیا', deputy_approved: 'منظور', approving: 'منظوری جاری', voided: 'منسوخ' },
    ev: {
      collector_receive: { s: 'آپ کے لیے وصولی کی درخواست: {branch} سے {amount} ریال', h: 'براہ کرم {amount} ریال وصول کریں', l: '{by} نے ایریا منیجر {from} کی {branch} کے لیے وصولی کی درخواست {no} منظور کی۔ برانچ سے نقدی وصول کریں، گنیں، پھر نیچے کے بٹن سے اصل وصول شدہ رقم کی تصدیق کریں۔', b: 'ابھی درخواست وصول کریں', t: 'action' },
      confirm_receipt: { s: 'وصولی کی تصدیق کریں: {from} سے {amount} ریال', h: 'نقدی آپ کی طرف آ رہی ہے', l: '{from} نے آپ کو {amount} ریال حوالے کیے ہیں۔ گن کر جو رقم واقعی ملی اس کی تصدیق کریں۔', b: 'وصولی کی تصدیق کریں', t: 'action' },
      deputy_validate: { s: 'جانچ درکار: {from} کی {amount} ریال کی حوالگی', h: 'ایک حوالگی آپ کی جانچ کی منتظر ہے', l: '{from} {amount} ریال {to} کو بھیج رہے ہیں۔ یہ آپ کی جانچ کے بعد ہی کلکٹر تک پہنچے گی۔', b: 'درخواست دیکھیں', t: 'action' },
      deputy_validate_rev: { s: 'درست شدہ حوالگی (ورژن {rev}) آپ کی جانچ کی منتظر', h: 'درست شدہ حوالگی دوبارہ جانچ کے لیے آئی ہے', l: '{from} نے واپس کی گئی حوالگی درست کر کے دوبارہ بھیجی: {amount} ریال {to} کو۔', b: 'درخواست دیکھیں', t: 'action' },
      returned: { s: 'درستی کے لیے واپس: آپ کی {amount} ریال کی حوالگی', h: 'آپ کی حوالگی واپس کر دی گئی', l: '{by} نے {to} کو {amount} ریال کی آپ کی حوالگی واپس کر دی۔ نقدی آپ کے پاس واپس ہے: درخواست درست کر کے دوبارہ بھیجیں۔', b: 'درست کر کے دوبارہ بھیجیں', t: 'bad' },
      confirmed: { s: 'مکمل وصول: آپ کی {amount} ریال کی حوالگی', h: 'آپ کی حوالگی وصول ہو گئی', l: '{to} نے پوری {amount} ریال کی وصولی کی تصدیق کر دی۔', b: 'درخواست دیکھیں', t: 'good' },
      confirmed_short: { s: 'کم وصول: آپ کی {declared} ریال کی حوالگی', h: 'آپ کی حوالگی کم وصول ہوئی', l: '{to} کو آپ کے اعلان کردہ {declared} ریال میں سے {amount} ریال ملے۔ فرق اس درخواست پر درج ہے۔', b: 'درخواست دیکھیں', t: 'bad' },
      confirmed_over: { s: 'زیادہ وصول: آپ کی {declared} ریال کی حوالگی', h: 'آپ کی حوالگی زیادہ وصول ہوئی', l: '{to} کو {amount} ریال ملے جبکہ آپ نے {declared} ریال کا اعلان کیا تھا۔ فرق اس درخواست پر درج ہے۔', b: 'درخواست دیکھیں', t: 'warn' },
      validated: { s: 'جانچ مکمل: آپ کی {amount} ریال کی حوالگی آگے بھیج دی گئی', h: 'آپ کی حوالگی آپریشنز کی جانچ سے گزر گئی', l: '{by} نے آپ کی {amount} ریال کی حوالگی جانچ کر {to} کو وصولی کے لیے بھیج دی۔', b: 'درخواست دیکھیں', t: 'good' },
      disputed: { s: 'اعتراض: {from} کی {amount} ریال کی حوالگی', h: 'ایک حوالگی پر اعتراض ہوا', l: '{by} نے {from} سے {to} کو {amount} ریال کی حوالگی پر اعتراض کیا۔ فنانس یا ایڈمن کے فیصلے تک یہ رکی رہے گی۔', b: 'اعتراض دیکھیں', t: 'bad' },
      disputed_sender: { s: 'آپ کی {amount} ریال کی حوالگی پر اعتراض ہوا', h: 'آپ کی حوالگی پر اعتراض ہوا', l: '{by} نے {to} کو آپ کی {amount} ریال کی حوالگی پر اعتراض کیا۔ فنانس یا ایڈمن فیصلہ کریں گے۔', b: 'درخواست دیکھیں', t: 'bad' },
      resolved_confirm: { s: 'اعتراض طے: {amount} ریال کی حوالگی قبول', h: 'اعتراض طے ہو گیا', l: '{by} نے اعتراض طے کر کے {amount} ریال پر حوالگی قبول کر لی۔', b: 'درخواست دیکھیں', t: 'good' },
      resolved_reject: { s: 'اعتراض طے: {amount} ریال کی حوالگی مسترد', h: 'حوالگی مسترد ہو گئی', l: '{by} نے {amount} ریال کی حوالگی مسترد کر دی۔ نقدی دوبارہ حوالگی کے لیے {from} کے پاس واپس گئی۔', b: 'درخواست دیکھیں', t: 'bad' },
      shortfall: { s: 'کم وصولی: {no} میں {short} ریال کم', h: 'ایک حوالگی کم وصول ہوئی', l: '{to} کو {from} کے اعلان کردہ {declared} ریال میں سے {amount} ریال ملے۔', b: 'درخواست کھولیں', t: 'warn' },
      deposit_confirm: { s: 'تصدیق کے لیے جمع: {from} سے {amount} ریال', h: 'کلیکٹر نے بینک جمع درج کی', l: '{from} نے {amount} ریال کی جمع درج کی۔ بینک اسٹیٹمنٹ سے ملا کر تصدیق کریں یا وجہ کے ساتھ مسترد کریں۔', b: 'تصدیق یا مسترد', t: 'info' },
      deposit_rejected: { s: 'اکاؤنٹنٹ نے جمع مسترد کی: {from}، {amount} ریال', h: 'جمع مسترد ہوئی', l: '{by} نے {from} کی {amount} ریال کی جمع مسترد کی۔ وجہ: {why}۔ اس سے بند درخواستیں کلیکٹر کو واپس ہو گئیں۔', b: 'جمع کھولیں', t: 'bad' },
      deposit_partial: { s: 'جزوی جمع: {from} نے {due} میں سے {amount} ریال جمع کیے', h: 'کلیکٹر نے اپنے پاس رقم کا کچھ حصہ جمع کیا', l: '{from} نے واجب {due} ریال میں سے {amount} ریال جمع کیے۔ اس سے سب سے پرانی درخواستیں ادا ہوئیں؛ {open} درخواستیں اس کے پاس ہیں اور اس پر {owed} ریال باقی ہیں۔ اس کا بیلنس آخری بار {zero} کو صفر تھا۔', b: 'جمع کھولیں', t: 'warn' },
      deposit_late: { s: 'دیر سے درج جمع: {from}، بینک میں {bank}', h: 'کلیکٹر نے پرانی جمع درج کی', l: '{from} نے آج {amount} ریال کی جمع درج کی جو اس کے مطابق {bank} کو بینک میں جمع ہوئی۔ وجہ: {why}۔ صرف وہ رقم لی گئی جو اس دن تک اسے مل چکی تھی۔', b: 'جمع کھولیں', t: 'warn' },
      deposit_short: { s: 'جمع {short} ریال کم: {from}', h: 'کلیکٹر نے واجب سے کم جمع کیا', l: '{from} نے {amount} ریال جمع کیے جبکہ {declared} ریال واجب تھے: {short} ریال کم۔ کمی اس کے بیلنس میں رہتی ہے اور اگلی جمع کے ساتھ واجب ہے۔', b: 'جمع کھولیں', t: 'bad' },
      receipt_mismatch: { s: 'جمع کی رسید مطابق نہیں: {from} سے {amount} ریال', h: 'جمع کی رسید درج شدہ سے مطابق نہیں', l: '{from} نے {amount} ریال جمع کیے، لیکن اپلوڈ کی گئی رسید درج شدہ معلومات سے مطابق نہیں۔ جمع درج ہو گیا ہے؛ رسید چیک کریں۔', b: 'جمع کھولیں', t: 'warn' },
      receipt_unread: { s: 'جمع کی رسید واضح نہیں: {from} سے {amount} ریال', h: 'جمع کی رسید پڑھی نہ جا سکی', l: '{from} نے {amount} ریال جمع کیے، لیکن اپلوڈ کی گئی رسید پڑھی نہ جا سکی۔ جمع درج ہو گیا ہے؛ رسید چیک کریں۔', b: 'جمع کھولیں', t: 'warn' },
      overage: { s: 'زیادہ وصولی: {no} میں {short} ریال زیادہ', h: 'ایک حوالگی زیادہ وصول ہوئی', l: '{to} کو {amount} ریال ملے جبکہ {from} نے {declared} ریال کا اعلان کیا تھا۔', b: 'درخواست کھولیں', t: 'warn' },
      large_info: { s: 'بڑی حوالگی وصول ہوئی: {amount} ریال', h: 'ایک بڑی حوالگی وصول ہوئی', l: '{to} کو {from} سے {amount} ریال ملے، جو {limit} ریال کی حد سے زیادہ ہے۔ فنانس یا ایڈمن دوسری منظوری دیں گے؛ آپ سے کچھ درکار نہیں۔', b: 'درخواست دیکھیں', t: 'info' },
      large: { s: 'دوسری منظوری درکار: {amount} ریال', h: 'بڑی حوالگی کو دوسری منظوری درکار ہے', l: '{to} کو {from} سے {amount} ریال ملے، جو {limit} ریال کی حد سے زیادہ ہے۔ رقم آگے جا چکی ہے؛ فنانس یا ایڈمن کی دوسری منظوری ابھی باقی ہے۔', b: 'دوسری منظوری دیں', t: 'action' },
      stale: { s: '{hours} گھنٹے سے انتظار: {amount} ریال ابھی وصول نہیں', h: 'ایک حوالگی بہت دیر سے منتظر ہے', l: '{from} نے {hours} گھنٹے پہلے {to} کو {amount} ریال حوالے کیے اور ابھی تصدیق نہیں ہوئی۔', b: 'درخواست کھولیں', t: 'warn' },
      held: { s: '{hours} گھنٹے سے رکھی: {amount} ریال آگے نہیں بھیجے گئے', h: 'نقدی بہت دیر سے رکھی ہوئی ہے', l: '{to} کے پاس {amount} ریال {hours} گھنٹے سے ہیں اور اگلے مرحلے کو نہیں دیے گئے۔', b: 'درخواست کھولیں', t: 'warn' },
      batch_pending: { s: '{amount} ریال کا علاقائی اپ لوڈ آپ کی منظوری کا منتظر', h: 'ایک علاقائی اپ لوڈ آپ کی منظوری کا منتظر ہے', l: '{from} نے {place} کا دن اپ لوڈ کیا: حوالگی کے لیے {amount} ریال نقد۔', b: 'اپ لوڈ دیکھیں', t: 'action' },
      batch_rejected: { s: 'آپ کا {amount} ریال کا اپ لوڈ مسترد ہو گیا', h: 'آپ کا علاقائی اپ لوڈ مسترد ہو گیا', l: '{by} نے آپ کا {amount} ریال کا اپ لوڈ مسترد کر دیا۔ درست کر کے دوبارہ بھیجیں۔', b: 'اپ لوڈ درست کریں', t: 'bad' },
      batch_approved: { s: 'منظور: آپ کا {amount} ریال کا علاقائی اپ لوڈ', h: 'آپ کا علاقائی اپ لوڈ منظور ہو گیا', l: '{by} نے آپ کا {amount} ریال کا اپ لوڈ منظور کر دیا۔ اب یہ کلکٹرز کی طرف جا رہا ہے۔', b: 'اپ لوڈ دیکھیں', t: 'good' },
      stock_short: { s: 'اسٹاک کے بغیر فروخت: {branch} میں {item}', h: 'ایک فروخت اسٹاک کے بغیر محفوظ ہوئی', l: '{by} نے {date} کو {branch} میں {item} کی {sold} فروخت محفوظ کی جبکہ صرف {onHand} موجود تھے۔ فروخت محفوظ ہے؛ خریداری، منتقلی یا گنتی سے پورا ہونے تک اسٹاک {short} کم ہے۔', b: 'اسٹاک کھولیں', t: 'warn', item: 'اسٹاک آئٹم', onHand: 'فروخت سے پہلے موجود', sold: 'فروخت', short: 'کمی', date: 'فروخت کی تاریخ', place: 'برانچ' },
      risk: { s: 'انتہائی سنگین رپورٹ: {title}', h: 'ایک انتہائی سنگین رپورٹ درج ہوئی', l: '{by} نے ایک انتہائی سنگین رپورٹ درج کی۔ رسک رجسٹر میں دیکھیں۔', b: 'رجسٹر کھولیں', t: 'warn' }
    },
    f: { no: 'درخواست نمبر', kind: 'قسم', from: 'از', to: 'بنام', place: 'برانچ', area: 'علاقہ', city: 'شہر', created: 'تاریخ', status: 'موجودہ حالت', declared: 'اعلان کردہ', received: 'وصول شدہ', short: 'کمی', over: 'زیادتی', reason: 'وجہ', note: 'نوٹ', disputeNote: 'اعتراض کی وجہ', resolution: 'فیصلے کا نوٹ', correction: 'کیا درست کیا گیا', rev: 'ورژن', prev: 'پچھلا ورژن', ref: 'بینک حوالہ', hours: 'انتظار', limit: 'حد', title: 'عنوان', desc: 'تفصیل', by: 'رپورٹ کنندہ', severity: 'سنگینی', amount: 'رقم', handedBy: 'حوالے کرنے والا', receivedBy: 'وصول کرنے والا' },
    sec: { details: 'درخواست کی تفصیل', calc: 'رقم کا حساب', carries: 'اس میں شامل', stages: 'درخواست کہاں ہے', more: 'اور {n} مزید' },
    calc: { storeCash: 'برانچ کی نقد فروخت', carCash: 'گاڑیوں کی نقد فروخت', posCash: 'POS کی نقد فروخت', otherCash: 'دیگر وصولیاں', creditFee: 'ادھار گاہکوں کی ڈیلیوری فیس', chFee: 'سیلز چینلز کی ڈیلیوری فیس', over: 'زیادہ وصولی', totalIn: 'کل وصولی', delivery: 'بینک کو ادا شدہ ڈیلیوری فیس (ٹیکس سے پہلے)', credit: 'ادھار فروخت', creditFeeOff: 'ادھار ڈیلیوری فیس، بعد میں وصول', commission: 'گاہکوں کا کمیشن', chCom: 'سیلز چینلز کا کمیشن', discount: 'رعایتیں', transfer: 'گاہکوں کی بینک ٹرانسفر', expense: 'ادا شدہ اخراجات', banked: 'موازنات: POS مشینوں سے براہِ راست جمع', short: 'کم وصولی', totalOut: 'کل کٹوتیاں', diff: 'غیر واضح فرق', net: 'خالص نقدی' },
    stg: ['اندراج', 'برانچ', 'علاقہ', 'آپریشنز جانچ', 'کلکٹر', 'بینک'],
    sar: 'ریال', amountTo: 'حوالگی کے لیے', amountGot: 'وصول شدہ',
    fallback: 'اگر بٹن نہ کھلے تو یہ لنک براؤزر میں کاپی کریں:',
    why: 'آپ کو یہ پیغام اس لیے ملا کیونکہ آپ بیسٹ گیس کیش کلیکشن میں اس درخواست کا حصہ ہیں۔ یہ خودکار طور پر بھیجا گیا؛ جوابات پڑھے نہیں جاتے۔',
    hi: 'السلام علیکم {name}،'
  }
};

function nmMoney_(n) {
  var v = Math.round(Math.abs(Number(n || 0)) * 100) / 100;
  var p = v.toFixed(2).split('.');
  return p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + p[1];
}
function nmWhen_(iso) {
  if (!iso) return '';
  try { return Utilities.formatDate(new Date(iso), 'Asia/Riyadh', 'yyyy-MM-dd HH:mm'); } catch (e) { return String(iso).slice(0, 16).replace('T', ' '); }
}
// one id map per sheet per request: a deposit escalated to eight people used to parse the sheets hundreds of times
function nmById_(sheet, id) {
  if (!id) return null;
  var ex = exec_(); ex.nmMaps = ex.nmMaps || {};
  var m = ex.nmMaps[sheet];
  if (!m) { m = Object.create(null); readSheet(sheet).forEach(function (r) { if (r && r.id) m[r.id] = r; }); ex.nmMaps[sheet] = m; }
  return m[id] || null;
}
function nmUser_(id) { return nmById_(SHEETS.USERS, id); }
function nmName_(id) { var u = nmUser_(id); return u ? u.name : ''; }
function nmRole_(id, lang) { var u = nmUser_(id); return u ? roleNameIn_(u.role, lang) : ''; }
// the branch, its area and city a handover belongs to
function nmPlace_(h) {
  var loc = nmById_(SHEETS.LOCATIONS, h.locationId);
  var cid = h.clusterId || (loc && loc.clusterId);
  var cl = nmById_(SHEETS.CLUSTERS, cid);
  return { branch: loc ? loc.name : '', area: cl ? cl.name : '', city: loc ? (loc.city || '') : '' };
}
// the link that opens this request in the app: ?open=<what>:<id>
function nmLink_(what, id) { return DEFAULT_APP_URL + '?open=' + encodeURIComponent(what + ':' + id); }

// The cash statement, the same parts and order as cashCalcRows_ in the client.
function nmCalc_(b, c) {
  b = b || {};
  function n(k) { return Number(b[k] || 0); }
  var ins = [], outs = [], short = n('shortfall');
  function add(list, key, v) { if (Math.abs(v) > 0.004) list.push([c.calc[key], v]); }
  add(ins, 'storeCash', n('storeCash')); add(ins, 'carCash', n('carCash')); add(ins, 'posCash', n('posCash'));
  add(ins, 'otherCash', n('otherCash')); add(ins, 'creditFee', n('creditDeliveryFees')); add(ins, 'chFee', n('channelDeliveryFees'));
  if (short < 0) add(ins, 'over', -short);
  add(outs, 'delivery', n('deliveryFee') - n('vatOnDelivery')); add(outs, 'credit', n('creditSales'));
  add(outs, 'creditFeeOff', n('creditDeliveryUnpaid')); add(outs, 'commission', n('creditCommissions')); add(outs, 'chCom', n('channelCommissions'));
  add(outs, 'discount', n('discounts')); add(outs, 'transfer', n('bankTransfers')); add(outs, 'expense', n('expenses'));
  add(outs, 'banked', n('directDeposit'));
  if (short > 0) add(outs, 'short', short);
  if (!ins.length && !outs.length) return null;
  function sum(l) { return l.reduce(function (a, r) { return a + r[1]; }, 0); }
  // what the parts leave unexplained, as brkParts_ shows it, so the statement always adds up
  var gap = Math.round((sum(ins) - sum(outs) - n('netCashOwed')) * 100) / 100;
  if (gap > 0.004) outs.push([c.calc.diff, gap]); else if (gap < -0.004) ins.push([c.calc.diff, -gap]);
  return { ins: ins, totalIn: sum(ins), outs: outs, totalOut: sum(outs), net: n('netCashOwed') };
}

// Which step of the chain a handover stands at: [index, done]
function nmStage_(h) {
  var at = { car_to_location: 1, location_to_cluster: 2, cluster_to_collector: h.status === 'pending_deputy' || h.status === 'returned' ? 3 : 4, collector_to_collector: 4, deposit: 5, batch: 3 }[h.kind] || 1;
  var done = h.status === 'confirmed' || h.status === 'completed' || h.status === 'deputy_approved';
  if (h.kind === 'deposit') done = !!h.reconciled;
  return { at: at, done: done, bad: h.status === 'returned' || h.status === 'disputed' || h.status === 'rejected' };
}

// What a handover carries: its transactions (rows of one number merged) or the handovers under it.
function nmCarries_(h, c) {
  var rows = [];
  if (Array.isArray(h.sourceEntryIds) && h.sourceEntryIds.length) {
    var groups = {}, order = [];
    h.sourceEntryIds.forEach(function (id) {
      var e = nmById_(SHEETS.ENTRIES, id);
      if (!e || e.voided) return;
      var k = e.txNo || e.submissionId || e.id;
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(e);
    });
    order.forEach(function (k) {
      var g = groups[k], e0 = g[0], loc = nmById_(SHEETS.LOCATIONS, e0.locationId);
      rows.push([e0.txNo || '', e0.date || '', loc ? loc.name : '', computeNet_(g).netCashOwed]);
    });
  }
  (Array.isArray(h.sourceHandoffIds) ? h.sourceHandoffIds : []).forEach(function (id) {
    var s = nmById_(SHEETS.HANDOFFS, id); if (!s) return;
    var p = nmPlace_(s);
    rows.push([s.txNo || '', riyadhDay_(s.confirmedAt || s.createdAt || ''), p.branch || nmName_(s.fromUserId), Number(s.amount || 0)]);
  });
  return rows;
}

// One handover email. ev: a key of NM_[lang].ev; x: { by, reason, hours, limit, open }
function nmHandoffMail_(u, ev, h, x) { try { nmHandoffMailIn_(u, ev, h, x); } catch (e) { console.error('mail ' + ev + ': ' + e); } }
function nmBatchMail_(u, ev, b, x) { try { nmBatchMailIn_(u, ev, b, x); } catch (e) { console.error('mail ' + ev + ': ' + e); } }
function nmRiskMail_(u, item, reporter) { try { nmRiskMailIn_(u, item, reporter); } catch (e) { console.error('mail risk: ' + e); } }
// A person who is not a party to the handover and has no company-wide view gets the alert without its
// statement and transactions: those are what the app itself does not show them.
var NM_FULL_ROLES_ = ['admin', 'finance', 'accountant', 'operations_manager', 'deputy_operations_manager'];
function nmHandoffMailIn_(u, ev, h, x) {
  // blind counting: the notice of a handover to receive does not name its amount (2026-12-06)
  if ((ev === 'confirm_receipt' || ev === 'collector_receive') && blindReceipt_() && h && h.status === 'pending') h = blindCopy_(h);
  if (!h || !nmReach_(u)) return;
  x = x || {};
  var lang = userLang_(u), c = NM_[lang] || NM_.en, E = c.ev[ev]; if (!E) return;
  var p = nmPlace_(h), declared = h.originalAmount != null ? Number(h.originalAmount) : Number(h.amount);
  var toName = h.toUserId ? nmName_(h.toUserId) : (lang === 'en' ? 'the bank' : lang === 'ur' ? 'بینک' : 'البنك');
  var vars = { amount: nmMoney_(h.amount), declared: nmMoney_(declared), short: nmMoney_(h.shortfall), from: nmName_(h.fromUserId), to: toName,
    by: x.by ? nmName_(x.by) : '', no: h.txNo || '', rev: h.revision || '', branch: p.branch || p.area || '', hours: x.hours != null ? Math.round(x.hours) : '', limit: x.limit != null ? nmMoney_(x.limit) : '', bank: x.bankDate || '', why: x.reason || '', due: x.due != null ? nmMoney_(x.due) : '', owed: x.owed != null ? nmMoney_(x.owed) : '', open: x.open != null ? String(x.open) : '', zero: x.zero || '-' };
  var facts = [[c.f.no, h.txNo || String(h.id).slice(0, 8), true], [c.f.kind, c.kind[h.kind] || h.kind],
    [c.f.place, p.branch], [c.f.area, p.area], [c.f.city, p.city], [c.f.created, nmWhen_(h.createdAt), true], [c.f.status, c.st[h.status] || h.status]];
  if (h.revision > 1) facts.push([c.f.rev, String(h.revision), true]);
  if (h.bankReference) facts.push([c.f.ref, h.bankReference, true]);
  if (x.hours != null) facts.push([c.f.hours, Math.round(x.hours) + ' h', true]);
  var chips = [];
  if (h.originalAmount != null && Math.abs(Number(h.shortfall || 0)) > 0.004) {
    chips.push([c.f.declared, nmMoney_(declared), 'info'], [c.f.received, nmMoney_(h.amount), 'good'],
      [Number(h.shortfall) > 0 ? c.f.short : c.f.over, nmMoney_(h.shortfall), Number(h.shortfall) > 0 ? 'bad' : 'warn']);
  }
  // a receipt that reads another amount: both figures and the difference between them
  if (ev === 'receipt_mismatch') {
    var rg = receiptGap_(h), rl = { en: ['Entered', 'On the receipt', 'Receipt higher by', 'Receipt lower by'], ar: ['المُدخل', 'في الإيصال', 'الإيصال أعلى بـ', 'الإيصال أقل بـ'], ur: ['درج شدہ', 'رسید میں', 'رسید زیادہ ہے', 'رسید کم ہے'] }[lang] || null;
    if (rg != null && rl) chips.push([rl[0], nmMoney_(h.amount), 'info'], [rl[1], nmMoney_(h.receiptCheck.readAmount), 'info'], [rl[rg > 0 ? 2 : 3], nmMoney_(Math.abs(rg)), 'bad']);
  }
  var notes = [];
  if (x.reason) notes.push([c.f.reason, x.reason, 'bad']);
  if (ev.indexOf('disputed') === 0 && h.disputeNote) notes.push([c.f.disputeNote, h.disputeNote, 'bad']);
  if (ev.indexOf('resolved') === 0 && h.resolutionNote) notes.push([c.f.resolution, h.resolutionNote, 'info']);
  if (ev === 'deputy_validate_rev') {
    var was = (h.history || [])[(h.history || []).length - 1] || {};
    if (was.returnReason) notes.push([c.f.reason, was.returnReason, 'bad']);
    if (h.correctionNote) notes.push([c.f.correction, h.correctionNote, 'info']);
    if (was.amount != null) facts.push([c.f.prev, nmMoney_(was.amount) + ' ' + c.sar, true]);
  }
  if (ev === 'validated' && h.deputyNote) notes.push([c.f.note, h.deputyNote, 'info']);
  var full = u.id === h.fromUserId || u.id === h.toUserId || u.id === h.createdBy || NM_FULL_ROLES_.indexOf(u.role) >= 0;
  var carries = full ? nmCarries_(h, c) : [];
  var st = nmStage_(h);
  var got = h.status === 'confirmed' || h.status === 'completed';
  var link = nmLink_((typeof x.open === 'string' && x.open) || 'view', h.id);
  nmSend_(u, c, lang, {
    ev: ev, subject: fill_(E.s, vars), tone: E.t, head: fill_(E.h, vars), lead: fill_(E.l, vars), name: firstName_(u.name),
    amount: Number(h.amount), amountNote: got ? c.amountGot : c.amountTo, chips: chips,
    route: { from: nmName_(h.fromUserId), fromRole: nmRole_(h.fromUserId, lang), to: toName, toRole: h.toUserId ? nmRole_(h.toUserId, lang) : '' },
    facts: facts, notes: notes, calc: full ? nmCalc_(h.breakdown, c) : null, carries: carries, stages: st, button: E.b, link: link
  });
}

function nmBatchMailIn_(u, ev, batch, x) {
  if (!batch || !nmReach_(u)) return;
  x = x || {};
  var lang = userLang_(u), c = NM_[lang] || NM_.en, E = c.ev[ev]; if (!E) return;
  var cl = batch.clusterId ? getById_(SHEETS.CLUSTERS, batch.clusterId) : null;
  var net = Number((batch.breakdown || {}).netCashOwed || 0);
  var vars = { amount: nmMoney_(net), from: nmName_(batch.uploadedBy), by: x.by ? nmName_(x.by) : '', place: cl ? cl.name : '' };
  var facts = [[c.f.kind, c.kind.batch], [c.f.area, cl ? cl.name : ''], [c.f.created, nmWhen_(batch.createdAt), true], [c.f.status, c.st[batch.status] || batch.status]];
  if (batch.revision > 1) facts.push([c.f.rev, String(batch.revision), true]);
  var notes = [];
  if (batch.rejectionNote && ev === 'batch_rejected') notes.push([c.f.reason, batch.rejectionNote, 'bad']);
  var carries = (batch.perLocation || []).map(function (pl) {
    var loc = getById_(SHEETS.LOCATIONS, pl.locationId);
    return ['', '', loc ? loc.name : '', Number((pl.breakdown || pl).netCashOwed || pl.amount || 0)];
  });
  nmSend_(u, c, lang, {
    subject: fill_(E.s, vars), tone: E.t, head: E.h, lead: fill_(E.l, vars), name: firstName_(u.name),
    amount: net, amountNote: c.amountTo, chips: [],
    route: { from: nmName_(batch.uploadedBy), fromRole: nmRole_(batch.uploadedBy, lang), to: cl ? cl.name : '', toRole: '' },
    facts: facts, notes: notes, calc: nmCalc_(batch.breakdown, c), carries: carries,
    stages: { at: 3, done: batch.status === 'deputy_approved', bad: batch.status === 'rejected' }, button: E.b, link: nmLink_(x.open || 'batch', batch.id)
  });
}

function nmRiskMailIn_(u, item, reporter) {
  if (!nmReach_(u)) return;
  var lang = userLang_(u), c = NM_[lang] || NM_.en, E = c.ev.risk;
  var vars = { title: item.title || '', by: reporter ? reporter.name || '' : '' };
  nmSend_(u, c, lang, {
    subject: fill_(E.s, vars), tone: E.t, head: E.h, lead: fill_(E.l, vars), name: firstName_(u.name),
    facts: [[c.f.title, item.title || ''], [c.f.by, vars.by], [c.f.created, nmWhen_(item.createdAt || new Date().toISOString()), true]],
    notes: [[c.f.desc, item.description || '', 'bad']], button: E.b, link: nmLink_('risk_high', item.id || '')
  });
}

// A sale saved without stock (2026-10-18): g {locationId, itemId, lines: [entries]},
// once per branch and item a day (stockShortAfterSave_).
function nmStockShortMail_(u, g, it, by) { try { nmStockShortMailIn_(u, g, it, by); } catch (e) { console.error('mail stock_short: ' + e); } }
function nmStockShortMailIn_(u, g, it, by) {
  if (!nmReach_(u) || !g || !g.lines || !g.lines.length) return;
  var lang = userLang_(u), c = NM_[lang] || NM_.en, E = c.ev.stock_short;
  var f = g.lines[0].stockShort, pl = nmPlace_({ locationId: g.locationId });
  var q = function (n) { return String(Math.round(Number(n || 0) * 1000) / 1000); };
  var item = (it ? it.name : '') + (f.state ? ' (' + (lang === 'ar' ? (f.state === 'full' ? 'مليان' : 'فارغ') : lang === 'ur' ? (f.state === 'full' ? 'بھرا' : 'خالی') : f.state) + ')' : '');
  var vars = { item: item, branch: pl.branch, by: by ? by.name || '' : '', sold: q(f.sold), onHand: q(f.onHand), short: q(f.shortBy), date: g.lines[0].date };
  nmSend_(u, c, lang, {
    subject: fill_(E.s, vars), tone: E.t, head: E.h, lead: fill_(E.l, vars), name: firstName_(u.name),
    facts: [[E.place, pl.branch], [c.f.area, pl.area], [E.item, item], [E.date, vars.date, true], [E.onHand, vars.onHand, true], [E.sold, vars.sold, true], [E.short, vars.short, true]],
    notes: [], button: E.b, link: nmLink_('stock_short', g.locationId + '|' + g.itemId + '|' + (f.state || ''))
  });
}

// Builds and sends: the HTML and its plain-text twin.
// The same words go out as a push notification to the person's devices (Push.gs, 2026-10-26):
// the subject as its title, the headline as its body, the same ?open= link. Someone without
// email (a driver who signs in by iqama) gets the push alone.
function nmSend_(u, c, lang, o) {
  if (u.email) { try { sendMail_(u.email, o.subject, nmText_(c, o), nmHtml_(c, lang, o)); } catch (e) { /* email is best-effort */ } }
  try { pushTo_(u.id, { title: o.subject, body: o.head, open: o.link, lang: lang, dir: c.dir }); } catch (e) { /* so is push */ }
  // and on WhatsApp to the roles chosen in Admin › Settings › WhatsApp (WhatsApp.gs, 2026-12-06)
  try { waNotice_(u, o); } catch (e) { /* best-effort too */ }
}

function nmText_(c, o) {
  var L = [fill_(c.hi, { name: o.name }), '', o.head, o.lead, ''];
  if (o.amount != null) L.push(c.f.amount + ': ' + nmMoney_(o.amount) + ' ' + c.sar, '');
  if (o.route && o.route.from) L.push(c.f.from + ': ' + o.route.from + '  ›  ' + c.f.to + ': ' + o.route.to);
  (o.facts || []).forEach(function (f) { if (f[1]) L.push(f[0] + ': ' + f[1]); });
  (o.notes || []).forEach(function (n) { L.push('', n[0] + ': ' + n[1]); });
  if (o.calc) {
    L.push('', c.sec.calc);
    o.calc.ins.forEach(function (r) { L.push('  + ' + r[0] + ': ' + nmMoney_(r[1])); });
    L.push('  = ' + c.calc.totalIn + ': ' + nmMoney_(o.calc.totalIn));
    o.calc.outs.forEach(function (r) { L.push('  - ' + r[0] + ': ' + nmMoney_(r[1])); });
    if (o.calc.outs.length) L.push('  = ' + c.calc.totalOut + ': ' + nmMoney_(o.calc.totalOut));
    L.push('  ' + c.calc.net + ': ' + nmMoney_(o.calc.net));
  }
  L.push('', o.button + ': ' + o.link, '', c.why);
  return L.join('\n');
}

// ---------- The email frame (2026-10-25) ----------
// The user: "use all designing skills and improve the mail sent to the users". Every email the
// system sends (notifications, the invitation, the sign-in details) is drawn in this one frame:
// the brand band in the logo's own green (#4D6D51, the PNG's background, so the logo sits in it
// with no visible square), a status line with a mark in the event's tone, the content, and one
// quiet footer. Tables and inline styles only (Outlook, Gmail); the IBM Plex Sans Arabic link and
// the <style> block are extras for the clients that read them (Apple Mail, iOS, Outlook for Mac):
// the app's own typeface, tighter margins on a phone, and a dark mode. Everything still reads in
// a client that drops them.
var MAIL_ = {
  G: '#4D6D51', DEEP: '#1F3327', CREAM: '#F2EEE4', PAPER: '#FAF8F3', INK: '#18211B', BODY: '#3B463E', MUTED: '#66716A', LINE: '#E5E0D3', GOLD: '#E8C98A',
  TONE: { action: ['#8F5300', '#FCF0DB', '#E0A43A', '!'], bad: ['#A3322A', '#FBE7E4', '#D9786C', '!'], good: ['#2F6B3F', '#E3F0E5', '#6FAF7F', '✓'], warn: ['#865600', '#FCF3DE', '#D9B25A', '!'], info: ['#4D6D51', '#EBEFE7', '#9FB59E', 'i'] }
};
function mailFont_(rtl) { return rtl ? "'IBM Plex Sans Arabic',Tahoma,'Segoe UI',Arial,sans-serif" : "'IBM Plex Sans Arabic','Segoe UI',Helvetica,Arial,sans-serif"; }
// <head>, the hidden preview line and the canvas up to the card. width is the card's max width.
function mailOpen_(lang, dir, title, preheader, width) {
  var e = htmlEsc_, M = MAIL_;
  return '<!DOCTYPE html><html lang="' + lang + '" dir="' + dir + '" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head>' +
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">' +
    '<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->' +
    '<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap" rel="stylesheet">' +
    '<style>body{margin:0;padding:0;-webkit-text-size-adjust:100%}a{text-decoration:none}' +
    '@media (max-width:520px){.m-px{padding-left:18px!important;padding-right:18px!important}.m-h1{font-size:21px!important}.m-amt{font-size:32px!important}.m-hide{display:none!important}.m-logo{width:62px!important;height:62px!important}}' +
    '@media (prefers-color-scheme:dark){.m-bg{background:#121815!important}.m-card{background:#1B231E!important}.m-ink{color:#EEF2EC!important}.m-body{color:#C8D1C7!important}.m-muted{color:#98A699!important}' +
    '.m-paper{background:#212B24!important;border-color:#33402F!important}.m-line{border-color:#33402F!important}.m-chip{background:#26312A!important}.m-tl{color:#EEF2EC!important}.m-red{color:#F0958A!important}}' +
    '</style><title>' + e(title) + '</title></head>' +
    '<body class="m-bg" style="margin:0;padding:0;background:' + M.CREAM + ';">' +
    '<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">' + e(preheader) + '&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>' +
    '<table role="presentation" class="m-bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + M.CREAM + '" style="background:' + M.CREAM + ';"><tr><td align="center" style="padding:24px 10px 32px;">' +
    '<!--[if mso]><table role="presentation" width="' + width + '" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->' +
    '<table role="presentation" class="m-card" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:' + width + 'px;background:#ffffff;border-radius:24px;overflow:hidden;">';
}
// The brand band: the logo on its own green, the company and the system.
function mailBrand_(org, app, appUrl, rtl) {
  var e = htmlEsc_, M = MAIL_, F = mailFont_(rtl);
  return '<tr><td align="center" bgcolor="' + M.G + '" style="background:' + M.G + ';padding:30px 24px 26px;">' +
    '<img class="m-logo" src="' + e(appUrl + 'assets/mail-logo.png') + '" width="76" height="76" alt="' + e(org) + '" style="display:block;margin:0 auto;border:0;width:76px;height:76px;">' +
    '<div style="font-family:' + F + ';color:#ffffff;font-size:17px;font-weight:bold;line-height:1.4;margin-top:12px;">' + e(org) + '</div>' +
    (app ? '<div style="font-family:' + F + ';color:#DCE6D8;font-size:13px;line-height:1.5;">' + e(app) + '</div>' : '') +
    '</td></tr>';
}
// The status line: a round mark in the tone's colour and what kind of message this is.
function mailStatus_(tone, label, rtl) {
  var e = htmlEsc_, T = MAIL_.TONE[tone] || MAIL_.TONE.info, F = mailFont_(rtl), D = ' dir="' + (rtl ? 'rtl' : 'ltr') + '"';
  return '<tr><td style="height:5px;line-height:5px;font-size:1px;background:' + T[2] + ';">&nbsp;</td></tr>' +
    '<tr><td class="m-px"' + D + ' style="padding:22px 30px 0;text-align:' + (rtl ? 'right' : 'left') + ';">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0"' + D + ' style="display:inline-table;"><tr>' +
    '<td width="24" valign="middle"><div style="width:24px;height:24px;border-radius:12px;background:' + T[0] + ';color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;line-height:24px;text-align:center;">' + T[3] + '</div></td>' +
    '<td class="m-tl" valign="middle" style="padding-' + (rtl ? 'right' : 'left') + ':9px;font-family:' + F + ';font-size:13px;font-weight:bold;color:' + T[0] + ';">' + e(label) + '</td>' +
    '</tr></table></td></tr>';
}
// The one action. Outlook gets a VML button of the same size.
function mailButton_(label, href, rtl, color) {
  var e = htmlEsc_, F = mailFont_(rtl), L = e(href), C = color || MAIL_.G;
  return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">' +
    '<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="' + L + '" style="height:56px;v-text-anchor:middle;width:360px;" arcsize="30%" stroke="f" fillcolor="' + C + '"><w:anchorlock/><center style="color:#ffffff;font-family:Tahoma,Arial,sans-serif;font-size:17px;font-weight:bold;">' + e(label) + '</center></v:roundrect><![endif]-->' +
    '<!--[if !mso]><!-- --><a href="' + L + '" target="_blank" style="display:block;max-width:400px;margin:0 auto;background:' + C + ';color:#ffffff;font-family:' + F + ';font-size:17px;font-weight:bold;line-height:58px;text-align:center;text-decoration:none;border-radius:16px;">' + e(label) + '</a><!--<![endif]-->' +
    '</td></tr></table>';
}
// The quiet end: the link written out, why this came, and the company line under the card.
function mailClose_(o) {
  var e = htmlEsc_, M = MAIL_, rtl = o.rtl, F = mailFont_(rtl), D = ' dir="' + (rtl ? 'rtl' : 'ltr') + '"', A = rtl ? 'right' : 'left';
  var out = '';
  if (o.link) out += '<tr><td class="m-px m-muted"' + D + ' style="padding:24px 30px 0;font-family:' + F + ';font-size:12px;line-height:1.7;color:' + M.MUTED + ';text-align:' + A + ';">' + e(o.fallback) +
    '<div dir="ltr" style="margin-top:4px;font-family:Arial,sans-serif;font-size:11.5px;word-break:break-all;text-align:left;"><a href="' + e(o.link) + '" style="color:' + M.G + ';">' + e(o.link) + '</a></div></td></tr>';
  out += '<tr><td class="m-px m-muted"' + D + ' style="padding:20px 30px 26px;font-family:' + F + ';font-size:12px;line-height:1.8;color:' + M.MUTED + ';text-align:' + A + ';"><div class="m-line" style="border-top:1px solid ' + M.LINE + ';padding-top:16px;">' + e(o.why) + '</div></td></tr>';
  out += '</table><!--[if mso]></td></tr></table><![endif]-->';
  out += '<div class="m-muted" dir="' + (o.footDir || (rtl ? 'rtl' : 'ltr')) + '" style="max-width:' + o.width + 'px;margin:16px auto 0;font-family:' + F + ';font-size:11.5px;line-height:1.7;color:' + M.MUTED + ';text-align:center;">' + e(o.foot) + '</div>';
  out += '</td></tr></table></body></html>';
  return out;
}
function mailInitials_(name) {
  var p = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!p.length) return '';
  var a = p[0].charAt(0), b = p.length > 1 ? p[p.length - 1].charAt(0) : '';
  return /[A-Za-z]/.test(a) ? (a + b).toUpperCase() : a + (b ? ' ' + b : '');
}

function nmHtml_(c, lang, o) {
  var e = htmlEsc_, M = MAIL_, rtl = c.dir === 'rtl', A = rtl ? 'right' : 'left', B = rtl ? 'left' : 'right', D = ' dir="' + c.dir + '"';
  var FONT = mailFont_(rtl), NUM = "'IBM Plex Sans Arabic','Segoe UI',Tahoma,Arial,sans-serif";
  var G = M.G, INK = M.INK, BODY = M.BODY, MUTED = M.MUTED, LINE = M.LINE, PAPER = M.PAPER, TONE = M.TONE;
  function sp(h) { return '<tr><td style="height:' + h + 'px;line-height:' + h + 'px;font-size:1px;">&nbsp;</td></tr>'; }
  function money(v, size, color, cls) { return '<span dir="ltr"' + (cls ? ' class="' + cls + '"' : '') + ' style="font-family:' + NUM + ';font-size:' + size + 'px;font-weight:bold;color:' + color + ';white-space:nowrap;">' + e(nmMoney_(v)) + '</span>'; }
  function secHead(t) { return '<div class="m-ink"' + D + ' style="font-family:' + FONT + ';font-size:14px;font-weight:bold;color:' + INK + ';text-align:' + A + ';padding:0 0 10px;">' + e(t) + '</div>'; }
  function who(name, role, align) {
    var ini = mailInitials_(name);
    return '<table role="presentation" cellpadding="0" cellspacing="0" border="0"' + D + ' align="' + align + '"><tr>' +
      (ini ? '<td valign="middle" width="38"><div style="width:34px;height:34px;border-radius:17px;background:' + M.CREAM + ';color:' + G + ';font-family:' + FONT + ';font-size:13px;font-weight:bold;line-height:34px;text-align:center;">' + e(ini) + '</div></td>' : '') +
      '<td valign="middle"' + D + ' style="padding-' + (rtl ? 'right' : 'left') + ':8px;text-align:' + A + ';font-family:' + FONT + ';"><div style="color:#ffffff;font-size:14.5px;font-weight:bold;line-height:1.35;">' + e(name) + '</div>' +
      (role ? '<div style="color:#BFD0BC;font-size:12px;line-height:1.4;">' + e(role) + '</div>' : '') + '</td></tr></table>';
  }
  var out = [mailOpen_(lang, c.dir, o.subject, o.lead, 600), mailBrand_(c.org, c.app, DEFAULT_APP_URL, rtl), mailStatus_(o.tone, c.tag[o.tone] || c.tag.info, rtl)];

  // what happened, in one heading and one sentence
  out.push('<tr><td class="m-px"' + D + ' style="padding:16px 30px 0;text-align:' + A + ';font-family:' + FONT + ';">' +
    '<div class="m-muted" style="font-size:14px;color:' + MUTED + ';">' + e(fill_(c.hi, { name: o.name })) + '</div>' +
    '<div class="m-ink m-h1" style="font-size:25px;line-height:1.35;font-weight:bold;color:' + INK + ';margin-top:6px;">' + e(o.head) + '</div>' +
    '<div class="m-body" style="font-size:15.5px;line-height:1.85;color:' + BODY + ';margin-top:8px;">' + e(o.lead) + '</div></td></tr>');

  // the slip: the amount, and who hands it to whom
  if (o.amount != null) {
    var slip = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + M.DEEP + '" style="background:' + M.DEEP + ';border-radius:20px;">' +
      '<tr><td align="center" style="padding:24px 18px 18px;font-family:' + FONT + ';">' +
        '<div style="color:#BFD0BC;font-size:13px;">' + e(c.f.amount) + (o.amountNote ? ' · ' + e(o.amountNote) : '') + '</div>' +
        '<div style="margin-top:6px;line-height:1.1;">' + money(o.amount, 40, '#ffffff', 'm-amt') + '&nbsp;<span style="font-family:' + FONT + ';font-size:15px;color:' + M.GOLD + ';font-weight:bold;">' + e(c.sar) + '</span></div>' +
      '</td></tr>';
    if (o.route && (o.route.from || o.route.to)) {
      slip += '<tr><td style="padding:0 18px;"><div style="border-top:2px dashed #3E5A46;height:0;line-height:0;font-size:0;">&nbsp;</div></td></tr>' +
        '<tr><td style="padding:16px 18px 20px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"' + D + '><tr>' +
        '<td width="44%" valign="middle"' + D + ' style="text-align:' + A + ';"><div style="font-family:' + FONT + ';color:#9FB59E;font-size:11.5px;padding-bottom:6px;">' + e(c.f.from) + '</div>' + who(o.route.from, o.route.fromRole, A) + '</td>' +
        '<td width="12%" align="center" valign="middle" style="color:' + M.GOLD + ';font-family:Arial,sans-serif;font-size:22px;font-weight:bold;">' + (rtl ? '&#8592;' : '&#8594;') + '</td>' +
        '<td width="44%" valign="middle"' + D + ' style="text-align:' + B + ';"><div style="font-family:' + FONT + ';color:#9FB59E;font-size:11.5px;padding-bottom:6px;text-align:' + B + ';">' + e(c.f.to) + '</div>' + who(o.route.to, o.route.toRole, B) + '</td>' +
        '</tr></table></td></tr>';
    }
    slip += '</table>';
    out.push('<tr><td class="m-px" style="padding:22px 30px 0;">' + slip + '</td></tr>');
  }
  // declared / received / short
  if (o.chips && o.chips.length) {
    out.push('<tr><td class="m-px" style="padding:12px 27px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"' + D + '><tr>' +
      o.chips.map(function (ch) { var t = TONE[ch[2]] || TONE.info; return '<td width="33%" valign="top"><div class="m-chip" style="margin:0 3px;background:' + t[1] + ';border-radius:14px;padding:11px 8px;text-align:center;font-family:' + FONT + ';"><div style="font-size:11.5px;color:' + t[0] + ';">' + e(ch[0]) + '</div><div style="margin-top:3px;">' + money(ch[1].replace(/,/g, ''), 16, t[0]) + '</div></div></td>'; }).join('') +
      '</tr></table></td></tr>');
  }
  // reasons and notes, where the eye lands next
  (o.notes || []).forEach(function (n) {
    if (!n[1]) return;
    var t = TONE[n[2]] || TONE.info;
    out.push('<tr><td class="m-px" style="padding:14px 30px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
      '<td class="m-chip"' + D + ' style="background:' + t[1] + ';border-' + (rtl ? 'right' : 'left') + ':4px solid ' + t[2] + ';border-radius:12px;padding:13px 15px;text-align:' + A + ';font-family:' + FONT + ';">' +
      '<div style="font-size:12px;font-weight:bold;color:' + t[0] + ';">' + e(n[0]) + '</div>' +
      '<div class="m-ink" dir="auto" style="font-size:14.5px;line-height:1.7;color:' + INK + ';margin-top:3px;white-space:pre-wrap;">' + e(n[1]) + '</div></td></tr></table></td></tr>');
  });
  // the one action
  out.push('<tr><td class="m-px" style="padding:24px 30px 0;">' + mailButton_(o.button, o.link, rtl) + '</td></tr>');

  // the request's details
  var facts = (o.facts || []).filter(function (f) { return f[1] !== '' && f[1] != null; });
  if (facts.length) {
    out.push('<tr><td class="m-px" style="padding:28px 30px 0;">' + secHead(c.sec.details) +
      '<table role="presentation" class="m-paper" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + PAPER + '" style="background:' + PAPER + ';border:1px solid ' + LINE + ';border-radius:16px;">' +
      facts.map(function (f, i) {
        var top = i ? 'border-top:1px solid ' + LINE + ';' : '';
        return '<tr><td class="m-muted m-line"' + D + ' style="padding:11px 15px;' + top + 'font-family:' + FONT + ';font-size:13px;color:' + MUTED + ';text-align:' + A + ';">' + e(f[0]) + '</td>' +
          '<td class="m-ink m-line"' + D + ' style="padding:11px 15px;' + top + 'font-family:' + FONT + ';font-size:14px;font-weight:bold;color:' + INK + ';text-align:' + B + ';">' + (f[2] ? '<span dir="ltr">' + e(f[1]) + '</span>' : e(f[1])) + '</td></tr>';
      }).join('') + '</table></td></tr>');
  }

  // how the amount is worked out: collected, deductions, net
  if (o.calc) {
    var k = o.calc;
    function line(label, v, sign, strong, color) {
      return '<tr><td class="' + (strong ? 'm-ink' : 'm-body') + '"' + D + ' style="padding:8px 15px;font-family:' + FONT + ';font-size:' + (strong ? 14 : 13.5) + 'px;' + (strong ? 'font-weight:bold;' : '') + 'color:' + (strong ? INK : BODY) + ';text-align:' + A + ';">' + e(label) + '</td>' +
        '<td style="padding:8px 15px;text-align:' + B + ';white-space:nowrap;">' + (sign ? '<span style="font-family:Arial,sans-serif;font-size:13px;color:' + MUTED + ';">' + sign + '</span>&nbsp;' : '') + money(v, strong ? 14.5 : 13.5, color || INK, color ? 'm-red' : 'm-ink') + '</td></tr>';
    }
    function rule() { return '<tr><td colspan="2" style="padding:2px 15px;"><div class="m-line" style="border-top:1px solid ' + LINE + ';height:0;font-size:0;line-height:0;">&nbsp;</div></td></tr>'; }
    var calc = k.ins.map(function (r) { return line(r[0], r[1], '+', false); }).join('') + rule() + line(c.calc.totalIn, k.totalIn, '', true);
    if (k.outs.length) calc += k.outs.map(function (r) { return line(r[0], r[1], '−', false, '#A3322A'); }).join('') + rule() + line(c.calc.totalOut, k.totalOut, '−', true, '#A3322A');
    calc += '<tr><td' + D + ' bgcolor="' + G + '" style="background:' + G + ';padding:13px 15px;border-radius:' + (rtl ? '0 0 15px 0' : '0 0 0 15px') + ';font-family:' + FONT + ';font-size:15px;font-weight:bold;color:#ffffff;text-align:' + A + ';">' + e(c.calc.net) + '</td>' +
      '<td bgcolor="' + G + '" style="background:' + G + ';padding:13px 15px;border-radius:' + (rtl ? '0 0 0 15px' : '0 0 15px 0') + ';text-align:' + B + ';">' + money(k.net, 17, '#ffffff') + '</td></tr>';
    out.push('<tr><td class="m-px" style="padding:26px 30px 0;">' + secHead(c.sec.calc) +
      '<table role="presentation" class="m-line" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ' + LINE + ';border-radius:16px;">' + sp(6) + calc + '</table></td></tr>');
  }

  // what it carries
  if (o.carries && o.carries.length) {
    var max = 8, shown = o.carries.slice(0, max);
    out.push('<tr><td class="m-px" style="padding:26px 30px 0;">' + secHead(c.sec.carries + ' (' + o.carries.length + ')') +
      '<table role="presentation" class="m-line" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ' + LINE + ';border-radius:16px;">' +
      shown.map(function (r, i) {
        var top = i ? 'border-top:1px solid ' + LINE + ';' : '';
        return '<tr><td class="m-line"' + D + ' style="padding:11px 15px;' + top + 'text-align:' + A + ';font-family:' + FONT + ';">' +
          '<div class="m-ink" style="font-size:14px;font-weight:bold;color:' + INK + ';">' + e(r[2] || r[0]) + '</div>' +
          '<div class="m-muted" style="font-size:12px;color:' + MUTED + ';"><span dir="ltr">' + e([r[0], r[1]].filter(Boolean).join('  ·  ')) + '</span></div></td>' +
          '<td class="m-line" style="padding:11px 15px;' + top + 'text-align:' + B + ';">' + money(r[3], 14, INK, 'm-ink') + '</td></tr>';
      }).join('') +
      (o.carries.length > max ? '<tr><td colspan="2" class="m-muted m-line"' + D + ' style="padding:10px 15px;border-top:1px solid ' + LINE + ';font-family:' + FONT + ';font-size:12.5px;color:' + MUTED + ';text-align:' + A + ';">' + e(fill_(c.sec.more, { n: o.carries.length - max })) + '</td></tr>' : '') +
      '</table></td></tr>');
  }

  // where it stands: the chain, step by step
  if (o.stages) {
    var s = o.stages;
    out.push('<tr><td class="m-px" style="padding:26px 30px 0;">' + secHead(c.sec.stages) +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"' + D + '><tr>' +
      c.stg.map(function (label, i) {
        var done = i < s.at || (i === s.at && s.done), now = i === s.at && !s.done;
        var fill = done ? G : now ? (s.bad ? '#A3322A' : '#C98A1B') : '#ffffff', ring = done ? G : now ? fill : '#C9C3B4';
        var bar = i < c.stg.length - 1 ? (i < s.at ? G : LINE) : 'transparent';
        return '<td width="16%" valign="top" align="center" style="padding:0 1px;">' +
          '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
          '<td width="50%" style="font-size:0;line-height:0;"><div style="height:3px;background:' + (i ? (i <= s.at ? G : LINE) : 'transparent') + ';">&nbsp;</div></td>' +
          '<td style="font-size:0;line-height:0;"><div style="width:16px;height:16px;border-radius:8px;background:' + fill + ';border:3px solid ' + ring + ';margin:0 auto;">&nbsp;</div></td>' +
          '<td width="50%" style="font-size:0;line-height:0;"><div style="height:3px;background:' + bar + ';">&nbsp;</div></td></tr></table>' +
          '<div class="' + (now ? 'm-ink' : 'm-muted') + '" style="font-family:' + FONT + ';font-size:11px;line-height:1.35;margin-top:7px;color:' + (now ? INK : done ? BODY : MUTED) + ';' + (now ? 'font-weight:bold;' : '') + '">' + e(label) + '</div></td>';
      }).join('') + '</tr></table></td></tr>');
  }

  out.push(mailClose_({ rtl: rtl, link: o.link, fallback: c.fallback, why: c.why, foot: c.org + ' · ' + c.app + ' · ' + new Date().getFullYear(), width: 600 }));
  return out.join('');
}

// ---------- A test email to the approvers (2026-10-27) ----------
// The user: "ensure the mail is delivered to the operations manager and the deputy to approve
// their pending requests; send them a test mail". Admin only. Sends the same frame every
// notification uses, in each person's language, to every active user of the chosen roles (by
// default the two area approvers), and answers who was sent to and what happened, per person.
var NM_TEST_ = {
  en: { s: 'Test email: notifications reach you', h: 'Your notifications are working', l: 'This is a test from Best Gas Cash Collection. When a request needs your approval, an email like this one arrives with a button that opens it.', b: 'Open the app' },
  ar: { s: 'رسالة تجريبية: الإشعارات تصلك', h: 'إشعاراتك تعمل', l: 'هذه رسالة تجريبية من نظام تحصيل النقدية. عندما يحتاج طلب إلى اعتمادك تصلك رسالة مثل هذه مع زر يفتحه مباشرة.', b: 'فتح النظام' },
  ur: { s: 'آزمائشی ای میل: اطلاعات آپ تک پہنچ رہی ہیں', h: 'آپ کی اطلاعات کام کر رہی ہیں', l: 'یہ بیسٹ گیس کیش کلیکشن کی آزمائشی ای میل ہے۔ جب کسی درخواست کو آپ کی منظوری درکار ہو گی تو اسی طرح کی ای میل ایک بٹن کے ساتھ آئے گی جو اسے کھول دے گا۔', b: 'ایپ کھولیں' }
};
function actionAdminSendTestMail_(req, user) {
  if (user.role !== 'admin') return { ok: false, error: 'forbidden' };
  var roles = Array.isArray(req.roles) && req.roles.length ? req.roles.filter(function (r) { return typeof r === 'string'; }).slice(0, 10) : AREA_APPROVER_ROLES_.slice();
  var people = readSheet(SHEETS.USERS).filter(function (u) { return u.active !== false && roles.indexOf(u.role) >= 0; });
  var out = people.map(function (u) {
    var lang = userLang_(u), c = NM_[lang] || NM_.en, T = NM_TEST_[lang] || NM_TEST_.en;
    var r = { name: u.name || '', role: u.role, email: u.email || '', sent: false, pushed: false, error: '' };
    var o = { subject: T.s, tone: 'good', head: T.h, lead: T.l, name: firstName_(u.name), button: T.b, link: DEFAULT_APP_URL, facts: [], notes: [] };
    if (u.email) {
      try { var via = sendMail_(u.email, o.subject, nmText_(c, o), nmHtml_(c, lang, o)); r.sent = via !== 'none'; if (!r.sent && u.noEmail === true) r.error = 'emails_stopped'; }
      catch (e) { r.error = String(e && e.message || e).slice(0, 160); }
    } else r.error = 'no_email';
    try { if (pushHasDevice_(u.id)) { pushTo_(u.id, { title: o.subject, body: o.head, open: DEFAULT_APP_URL, lang: lang, dir: c.dir }); r.pushed = true; } } catch (eP) {}
    return r;
  });
  logAudit_('admin_test_mail', user.id, roles.join(',') + ' ' + out.filter(function (x) { return x.sent; }).length + '/' + out.length);
  var quota = null; try { quota = MailApp.getRemainingDailyQuota(); } catch (eQ) {}
  return { ok: true, roles: roles, people: out, quota: quota };
}
