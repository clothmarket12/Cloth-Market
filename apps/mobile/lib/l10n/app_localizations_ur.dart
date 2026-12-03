// ignore: unused_import
import 'package:intl/intl.dart' as intl;

import 'app_localizations.dart';

// ignore_for_file: type=lint

/// The translations for Urdu (`ur`).
class AppLocalizationsUr extends AppLocalizations {
  AppLocalizationsUr([String locale = 'ur']) : super(locale);

  @override
  String get appTitle => 'کلاتھ مارکیٹ پوس';

  @override
  String get devLoginSubtitle => 'اسٹاف او ٹی پی سائن اِن اور ڈیو کنکشن';

  @override
  String get apiBaseUrl => 'اے پی آئی بیس یو آر ایل';

  @override
  String get devBaseUrlHelp =>
      'ایمولیٹر: 10.0.2.2 · آئی او ایس سم: localhost · ڈیوائس: پی سی لین آئی پی';

  @override
  String get devBaseUrlHelpRelease =>
      'ایمولیٹر: 10.0.2.2 · آئی او ایس سم: localhost · سیلف ہوسٹڈ: https';

  @override
  String get chipEmulator => 'ایمولیٹر';

  @override
  String get chipUsbAdbReverse => 'یو ایس بی (adb ریورس)';

  @override
  String chipLan(String ip) {
    return 'لین $ip';
  }

  @override
  String get phoneNumber => 'فون نمبر';

  @override
  String get sendOtp => 'او ٹی پی بھیجیں';

  @override
  String get sixDigitOtp => '6 ہندسوں کا او ٹی پی';

  @override
  String get twoFaCode => 'ٹو فیکٹر کوڈ (اگر فعال ہو)';

  @override
  String get verifyOtpSignIn => 'او ٹی پی کی تصدیق کریں اور سائن اِن کریں';

  @override
  String get tenantIdDev => 'ٹیننٹ آئی ڈی (ڈیو)';

  @override
  String get userIdDev => 'یوزر آئی ڈی (ڈیو)';

  @override
  String get continueAction => 'جاری رکھیں';

  @override
  String get otpSent => 'او ٹی پی بھیج دیا گیا';

  @override
  String otpSentDevCode(String code) {
    return 'او ٹی پی بھیج دیا گیا (ڈیو کوڈ: $code)';
  }

  @override
  String get languageLabel => 'زبان';

  @override
  String get languageEnglish => 'EN';

  @override
  String get languageUrdu => 'اردو';

  @override
  String get tabPos => 'پوس';

  @override
  String get tabInventory => 'اسٹاک';

  @override
  String get tabOrders => 'آرڈرز';

  @override
  String get tabReturns => 'واپسی';

  @override
  String get tabToday => 'آج';

  @override
  String get scanAndSell => 'اسکین کریں اور بیچیں';

  @override
  String get scanBarcode => 'بارکوڈ اسکین کریں';

  @override
  String get sessionExpiredNotice =>
      'آپ کا سیشن ختم ہو گیا ہے۔ براہ کرم دوبارہ سائن اِن کریں۔';

  @override
  String get signOutSwitchShop => 'سائن آؤٹ / دکان تبدیل کریں';

  @override
  String offlineSalesNeedAttention(int failed, int pending) {
    return '$failed آف لائن سیلز پر توجہ درکار ہے ($pending زیر التوا) — جائزہ لینے کے لیے تھپتھپائیں';
  }

  @override
  String offlineSalesQueued(int count) {
    return '$count آف لائن سیلز قطار میں ہیں — جائزہ یا سنک کے لیے تھپتھپائیں';
  }

  @override
  String get review => 'جائزہ';

  @override
  String get searchNameOrSku => 'نام یا ایس کے یو تلاش کریں';

  @override
  String get searchHint => 'مثلاً قمیض یا SKU';

  @override
  String get search => 'تلاش کریں';

  @override
  String get add => 'شامل کریں';

  @override
  String variantOption(String label, String price, int stock) {
    return '$label — $price ($stock)';
  }

  @override
  String get cart => 'ٹوکری';

  @override
  String cartLineTitle(String name, String sku) {
    return '$name · $sku';
  }

  @override
  String stockLimitMessage(int stock, String sku) {
    return 'اسٹاک میں $sku کے صرف $stock یونٹ ہیں۔';
  }

  @override
  String unknownBarcode(String code) {
    return 'نامعلوم بارکوڈ $code — پہلے پروڈکٹ بنائیں۔';
  }

  @override
  String subtotal(String amount) {
    return 'ذیلی کل: $amount';
  }

  @override
  String taxGst(String amount) {
    return 'ٹیکس (جی ایس ٹی): $amount';
  }

  @override
  String taxGstRate(String rate, String amount) {
    return 'ٹیکس ($rate% جی ایس ٹی): $amount';
  }

  @override
  String get discount => 'رعایت';

  @override
  String get percent => 'فیصد';

  @override
  String get rupees => 'روپے';

  @override
  String get value => 'رقم';

  @override
  String discountLine(String amount) {
    return 'رعایت: −$amount';
  }

  @override
  String get customerPhoneOptional => 'کسٹمر فون (اختیاری)';

  @override
  String get cashReceived => 'موصول شدہ نقد';

  @override
  String get exact => 'ٹھیک رقم';

  @override
  String get receivedRs => 'موصول (روپے)';

  @override
  String changeLabel(String amount) {
    return 'واپسی $amount';
  }

  @override
  String chargeTotal(String total) {
    return 'وصول کریں $total';
  }

  @override
  String get saleComplete => 'فروخت مکمل';

  @override
  String saleCompleteBody(
    String order,
    String invoice,
    String total,
    String change,
  ) {
    return 'آرڈر $order\nانوائس $invoice\nکل $total\nواپسی $change';
  }

  @override
  String saleTotalMismatch(String committed, String expected) {
    return 'انتباہ: سرور نے یہ فروخت $committed پر ریکارڈ کی ہے، لیکن وصول شدہ نقد کی کل رقم $expected ہے۔ دی گئی واپسی اور دکان کی ٹیکس/رعایت ترتیبات چیک کریں۔';
  }

  @override
  String get newSale => 'نئی فروخت';

  @override
  String get offlineSaleSaved =>
      'کوئی کنکشن نہیں — فروخت آف لائن محفوظ ہو گئی۔ یہ خود بخود سنک ہو گی۔';

  @override
  String get managerPinRequired => 'مینیجر پن درکار ہے';

  @override
  String get managerPinRequiredBody =>
      '20% سے زیادہ رعایت کے لیے 4 سے 6 ہندسوں کا مینیجر پن درکار ہے (ڈیفالٹ ڈیو پن: 1234)۔';

  @override
  String get managerPinPromptLabel => 'مینیجر پن (4-6 ہندسے)';

  @override
  String get managerPhone => 'مینیجر کا فون';

  @override
  String get cancel => 'منسوخ کریں';

  @override
  String get verify => 'تصدیق کریں';

  @override
  String offlineCatalog(int count) {
    return 'آف لائن موڈ — کیشڈ کیٹلاگ دکھایا جا رہا ہے ($count آئٹمز)';
  }

  @override
  String get ordersSearchHint => 'آرڈر نمبر یا فون تلاش کریں';

  @override
  String get filterAll => 'تمام';

  @override
  String get statusPending => 'زیر التوا';

  @override
  String get statusApproved => 'منظور شدہ';

  @override
  String get statusConfirmed => 'تصدیق شدہ';

  @override
  String get statusProcessing => 'پروسیسنگ میں';

  @override
  String get statusShipped => 'شپ شدہ';

  @override
  String get statusDelivered => 'ڈیلیور شدہ';

  @override
  String get statusReturned => 'واپس شدہ';

  @override
  String get statusRefunded => 'ریفنڈ شدہ';

  @override
  String get statusCancelled => 'منسوخ شدہ';

  @override
  String get statusRejected => 'مسترد شدہ';

  @override
  String fulfillTitle(String number) {
    return 'آرڈر مکمل کریں $number';
  }

  @override
  String get courierLabel => 'کورئیر (مثلاً TCS، لیپرڈز، خود)';

  @override
  String get trackingNumber => 'ٹریکنگ نمبر';

  @override
  String get dispatch => 'بھیجیں';

  @override
  String codDeliveryTitle(String number) {
    return 'سی او ڈی ڈیلیوری · $number';
  }

  @override
  String cashCollectedLabel(String max) {
    return 'وصول شدہ نقد (روپے، زیادہ سے زیادہ $max)';
  }

  @override
  String get confirm => 'تصدیق کریں';

  @override
  String pickupOtpTitle(String number) {
    return 'پک اپ او ٹی پی · $number';
  }

  @override
  String pickupCodeMessage(String code) {
    return 'کسٹمر / کورئیر پک اپ کوڈ: $code';
  }

  @override
  String verifyPickupTitle(String number) {
    return 'پک اپ کی تصدیق · $number';
  }

  @override
  String get enterPickupOtp => '4 ہندسوں کا پک اپ او ٹی پی درج کریں';

  @override
  String get close => 'بند کریں';

  @override
  String get noOrders => 'ابھی کوئی آرڈر نہیں';

  @override
  String orderNumberStatus(String number, String status) {
    return '$number · $status';
  }

  @override
  String orderSourcePrice(String source, String price) {
    return '$source · $price';
  }

  @override
  String get pickupOtp => 'پک اپ او ٹی پی';

  @override
  String get verifyPickup => 'پک اپ کی تصدیق';

  @override
  String get ship => 'شپ کریں';

  @override
  String get markDelivered => 'ڈیلیورڈ کریں';

  @override
  String get previous => 'پچھلا';

  @override
  String get next => 'اگلا';

  @override
  String pageInfo(int page, int total) {
    return 'صفحہ $page ($total آرڈرز)';
  }

  @override
  String stockPageInfo(int page, int total) {
    return 'صفحہ $page ($total پروڈکٹس)';
  }

  @override
  String get returnRequests => 'واپسی کی درخواستیں';

  @override
  String get posReturnTooltip => 'دکان پر پوس واپسی';

  @override
  String get refresh => 'تازہ کریں';

  @override
  String get returnsSearchHint =>
      'آرڈر نمبر، ایس کے یو، آئٹم، فون سے تلاش کریں...';

  @override
  String get retry => 'دوبارہ کوشش کریں';

  @override
  String get noReturnRequests => 'واپسی کی کوئی درخواست نہیں ملی۔';

  @override
  String get posReturn => 'پوس واپسی';

  @override
  String get returnRequestFallback => 'واپسی کی درخواست';

  @override
  String skuLine(String sku) {
    return 'ایس کے یو: $sku';
  }

  @override
  String orderCustomerLine(String order, String phone) {
    return 'آرڈر: $order · کسٹمر: $phone';
  }

  @override
  String qtyLine(int qty) {
    return 'مقدار: $qty';
  }

  @override
  String reasonLine(String reason) {
    return 'وجہ: $reason';
  }

  @override
  String resolutionLine(String resolution) {
    return 'حل: $resolution';
  }

  @override
  String createdLine(String date) {
    return 'بنائی گئی: $date';
  }

  @override
  String get refund => 'رقم واپسی';

  @override
  String get restockAndRefund => 'دوبارہ اسٹاک اور رقم واپسی';

  @override
  String get replace => 'تبدیل کریں';

  @override
  String get reject => 'مسترد کریں';

  @override
  String get rejectReturnTitle => 'واپسی کی درخواست مسترد کریں';

  @override
  String itemLine(String name, String sku) {
    return 'آئٹم: $name ($sku)';
  }

  @override
  String get rejectionNote => 'مسترد کرنے کی وجہ / نوٹ';

  @override
  String get rejectionHint => 'مثلاً واپسی کی مدت ختم، کسٹمر سے آئٹم خراب ہوا';

  @override
  String get posReturnDialogTitle => 'دکان پر پوس واپسی';

  @override
  String get posReturnDescription =>
      'موجودہ انوائس کے خلاف فوری کسٹمر واپسی کریں۔';

  @override
  String get invoiceNumberOrId => 'انوائس نمبر یا آئی ڈی';

  @override
  String get invoiceHint => 'مثلاً INV-2026-000001';

  @override
  String get variantId => 'ویریئنٹ آئی ڈی';

  @override
  String get variantIdHint => 'واپس کیے گئے ویریئنٹ کی UUID';

  @override
  String get quantity => 'مقدار';

  @override
  String get cash => 'نقد';

  @override
  String get original => 'اصل طریقہ';

  @override
  String get reasonLabel => 'وجہ';

  @override
  String get processReturn => 'واپسی پراسیس کریں';

  @override
  String get fillPosReturnFields =>
      'براہ کرم انوائس، ویریئنٹ آئی ڈی اور درست مقدار درج کریں۔';

  @override
  String get returnRejected => 'واپسی کی درخواست مسترد کر دی گئی۔';

  @override
  String get returnApproved => 'واپسی کی درخواست کامیابی سے منظور کر لی گئی۔';

  @override
  String get returnAlreadyResolved =>
      'یہ واپسی کی درخواست پہلے ہی حل ہو چکی ہے۔';

  @override
  String get managerAuthorization => 'مینیجر کی اجازت';

  @override
  String get returnsElevationReason =>
      'واپسی کی درخواستیں حل کرنے کے لیے مینیجر پن کی اجازت درکار ہے۔';

  @override
  String get posReturnElevationReason =>
      'پوس واپسی کے لیے مینیجر پن کی اجازت درکار ہے۔';

  @override
  String get codDeliveredElevationReason =>
      'COD نقد وصولی درج کرنے کے لیے مینیجر پن کی اجازت درکار ہے۔';

  @override
  String get paidCancelElevationReason =>
      'ادا شدہ آرڈر منسوخ کرنے سے سیل واپس ہو جاتی ہے اور ادائیگی رقم واپس ہوتی ہے۔ مینیجر کی اجازت درکار ہے۔';

  @override
  String get posReturnSuccess => 'پوس واپسی کامیابی سے مکمل ہو گئی۔';

  @override
  String get posReturnKeyConflict =>
      'اس ریٹرن کی پچھلی جمع آوری کی تفصیلات مختلف ہیں۔ کیا اسے نئی ریٹرن کے طور پر ریکارڈ کریں؟';

  @override
  String get receipt => 'رسید';

  @override
  String receiptError(String error) {
    return 'رسید لوڈ نہیں ہو سکی: $error';
  }

  @override
  String get receiptShareUnavailable =>
      'رسید کھولنے کے لیے کوئی ایپ دستیاب نہیں ہے۔';

  @override
  String get voidInvoiceTooltip => 'انوائس کالعدم کریں';

  @override
  String get voidInvoiceDialogTitle => 'انوائس کالعدم کریں';

  @override
  String get voidInvoiceAction => 'انوائس کالعدم کریں';

  @override
  String get voidInvoiceDescription =>
      'انوائس کالعدم کرنے سے فروخت واپس ہو جاتی ہے، اشیاء دوبارہ اسٹاک ہو جاتی ہیں اور ادائیگی واپس کر دی جاتی ہے۔';

  @override
  String get voidInvoiceNumberRequired => 'براہ کرم انوائس نمبر درج کریں۔';

  @override
  String get voidInvoiceReasonDefault => 'کاؤنٹر سے کالعدم';

  @override
  String voidInvoiceElevationReason(String invoice) {
    return 'انوائس $invoice کالعدم کرنے سے فروخت واپس ہو جاتی ہے، اشیاء دوبارہ اسٹاک ہو جاتی ہیں اور ادائیگی واپس کر دی جاتی ہے۔ مینیجر کی اجازت درکار ہے۔';
  }

  @override
  String get invoiceVoided => 'انوائس کالعدم کر دی گئی۔';

  @override
  String get inventoryAndStock => 'انوینٹری اور اسٹاک';

  @override
  String get stockSearchHint => 'پروڈکٹ، ایس کے یو یا بارکوڈ تلاش کریں...';

  @override
  String get allItems => 'تمام آئٹمز';

  @override
  String get lowStockOnly => 'صرف کم اسٹاک';

  @override
  String get noLowStock => 'اس وقت کوئی پروڈکٹ کم اسٹاک پر نہیں ہے۔';

  @override
  String get allStatuses => 'تمام';

  @override
  String get statusActive => 'فعال';

  @override
  String get statusDraft => 'ڈرافٹ';

  @override
  String get statusArchived => 'آرکائیو شدہ';

  @override
  String get noProducts => 'کوئی پروڈکٹ نہیں ملا۔';

  @override
  String inStock(int count) {
    return '$count اسٹاک میں';
  }

  @override
  String get outOfStock => 'اسٹاک ختم';

  @override
  String stockNegative(int count) {
    return '$count (منفی)';
  }

  @override
  String stockLeftLow(int count) {
    return '$count باقی (کم)';
  }

  @override
  String thresholdLine(int threshold) {
    return 'حد: $threshold';
  }

  @override
  String get adjust => 'ایڈجسٹ کریں';

  @override
  String adjustStockTitle(String sku) {
    return 'اسٹاک ایڈجسٹ کریں: $sku';
  }

  @override
  String currentStockLine(int count) {
    return 'موجودہ اسٹاک: $count';
  }

  @override
  String get quickPresets => 'فوری اختیارات:';

  @override
  String get adjustmentDelta => 'ایڈجسٹمنٹ ڈیلٹا (+ / -)';

  @override
  String get deltaHint => 'مثلاً 5 یا -2';

  @override
  String get reasonCountAdjustment => 'انوینٹری گنتی / آڈٹ';

  @override
  String get reasonReceived => 'شپمنٹ موصول ہوئی';

  @override
  String get reasonDamaged => 'خراب / منسوخ';

  @override
  String get reasonSale => 'دستی پوس سیل ایڈجسٹمنٹ';

  @override
  String get reasonReturn => 'کسٹمر واپسی دوبارہ اسٹاک';

  @override
  String get noteOptional => 'نوٹ (اختیاری)';

  @override
  String get noteHint => 'مثلاً اسٹوریج میں باکس خراب ہو گیا';

  @override
  String projectedStock(int current, int projected) {
    return 'متوقع اسٹاک: $current → $projected';
  }

  @override
  String get negativeStockWarning =>
      '⚠️ منفی اسٹاک ایڈجسٹمنٹ کے لیے مینیجر پن کی اجازت درکار ہے۔';

  @override
  String get apply => 'لاگو کریں';

  @override
  String negativeStockElevationReason(String sku, int projected) {
    return 'منفی اسٹاک کی اجازت ($sku: $projected) کے لیے مینیجر پن درکار ہے۔';
  }

  @override
  String get adjustNegativeReason =>
      'منفی اسٹاک ایڈجسٹ کرنے کے لیے مینیجر پن درکار ہے۔';

  @override
  String stockAdjusted(String sku, int delta, int newStock) {
    return '$sku: اسٹاک $delta سے ایڈجسٹ ہوا (نیا اسٹاک: $newStock)';
  }

  @override
  String get salesToday => 'آج کی فروخت';

  @override
  String get avgOrder => 'اوسط آرڈر';

  @override
  String get lowStock => 'کم اسٹاک';

  @override
  String get refunds => 'رقم واپسی';

  @override
  String get paymentMix => 'ادائیگیوں کی ترکیب';

  @override
  String get noPayments => 'ابھی کوئی ادائیگی نہیں';

  @override
  String get lowStockAlerts => 'کم اسٹاک الرٹس';

  @override
  String stockLeftMin(int stock, int threshold) {
    return '$stock باقی (کم از کم $threshold)';
  }

  @override
  String get managerPinLabel => 'مینیجر پن (4–6 ہندسے)';

  @override
  String get managerPhoneLabel => 'مینیجر کا فون';

  @override
  String get authorize => 'اجازت دیں';

  @override
  String get pleaseEnterManagerPhone => 'براہ کرم مینیجر کا فون نمبر درج کریں۔';

  @override
  String get pinLengthError => 'مینیجر پن 4 سے 6 ہندسوں کا ہونا چاہیے۔';

  @override
  String get invalidPin => 'غلط پن یا غیر مجاز کردار۔';

  @override
  String get physicalInventoryReconciliation => 'فزیکل انوینٹری مصالحت';

  @override
  String reconcileElevationReason(String id) {
    return 'کسٹمر نے آف لائن آئٹمز لے لیے۔ انوینٹری ایڈجسٹ اور سیل $id سنک کرنے کے لیے مینیجر پن درج کریں۔';
  }

  @override
  String reconciliationNote(String id) {
    return 'آف لائن سیل $id کی مصالحت';
  }

  @override
  String get inventoryReconciled =>
      'انوینٹری مصالحت ہو گئی اور سیل سنک ہو گئی۔';

  @override
  String reconciliationFailed(String error) {
    return 'مصالحت ناکام: $error';
  }

  @override
  String reconcileAdjustmentFailed(String skus) {
    return 'سٹاک ایڈجسٹمنٹ ناکام: $skus۔ سیل سنک نہیں ہوا۔';
  }

  @override
  String get reconcileStillQueued =>
      'انوینٹری مصالحت ہو گئی، لیکن ڈیوائس ابھی آف لائن ہے۔ سیل دوبارہ منسلک ہونے پر خودکار سنک ہو جائے گی۔';

  @override
  String get reverifyPinAction => 'پن دوبارہ تصدیق کریں';

  @override
  String get reverifyPinTitle => 'مینیجر پن دوبارہ تصدیق کریں';

  @override
  String reverifyPinReason(String id) {
    return 'سیل $id کی پچھلی پن منظوری ایک بار کی تھی اور دوبارہ استعمال نہیں ہو سکتی۔ اس سیل کو دوبارہ مجاز کرنے کے لیے مینیجر پن درج کریں۔';
  }

  @override
  String get reverifyPinSynced =>
      'پن دوبارہ تصدیق ہو گیا۔ سیل کامیابی سے سنک ہو گئی۔';

  @override
  String get reverifyPinStillQueued =>
      'پن دوبارہ تصدیق ہو گیا، لیکن سیل ابھی قطار میں ہے۔ اپ ڈیٹ شدہ تنازع کا جائزہ لیں۔';

  @override
  String get modifyItemsTitle => 'سیل کے آئٹمز تبدیل کریں';

  @override
  String get modifyItemsDescription =>
      'سنک کی خرابی دور کرنے کے لیے متضاد آئٹمز ہٹائیں یا ان کی مقدار کم کریں۔';

  @override
  String get item => 'آئٹم';

  @override
  String get originalPaid => 'اصل ادائیگی:';

  @override
  String get newTotal => 'نیا کل:';

  @override
  String refundCashToCustomer(String amount) {
    return 'کسٹمر کو $amount نقد واپس کریں۔';
  }

  @override
  String get saveAndResync => 'محفوظ کریں اور دوبارہ سنک کریں';

  @override
  String get itemsModified =>
      'سیل کے آئٹمز تبدیل ہو گئے اور دوبارہ سنک کے لیے قطار میں ڈال دیے گئے۔';

  @override
  String get saleAlreadySyncedError =>
      'یہ سیل پہلے ہی سنک ہو چکی ہے — رقم واپس کرنے سے پہلے سرور پر اس کا جائزہ لیں۔';

  @override
  String get collectAdditionalCash =>
      'نیا کل وصول شدہ نقد سے زیادہ ہے۔ محفوظ کرنے سے پہلے اضافی نقد وصول کریں۔';

  @override
  String get customerPaidDifference => 'کسٹمر نے بقایا رقم ادا کر دی';

  @override
  String offlineQueueCorrupt(int count) {
    return 'کچھ قطار میں موجود سیلز پڑھی نہیں جا سکیں۔ $count قطاریں جائزے کے لیے الگ رکھی گئیں۔';
  }

  @override
  String get discardReasonCancelled => 'کسٹمر نے منسوخ کیا / سامان واپس';

  @override
  String get discardReasonDuplicate => 'ڈپلیکیٹ آف لائن اندراج';

  @override
  String get discardReasonTraining => 'ٹریننگ / ٹیسٹ ٹرانزیکشن';

  @override
  String get discardReasonManager => 'مینیجر کی مجاز رٹ آف';

  @override
  String get auditedDiscard => 'آڈٹ شدہ منسوخی';

  @override
  String cashRecorded(String amount) {
    return '⚠️ ریکارڈ شدہ نقد: $amount';
  }

  @override
  String get discardWarning =>
      'منسوخ کرنے سے یہ آف لائن سیل رجسٹر کی قطار سے ہٹ جائے گی اور سیلز رپورٹس میں انوائس ریکارڈ نہیں ہو گی۔';

  @override
  String get auditReason => 'آڈٹ کی وجہ';

  @override
  String get additionalNotes => 'اضافی نوٹس';

  @override
  String get confirmDiscard => 'منسوخی کی تصدیق کریں';

  @override
  String saleDiscarded(String reason) {
    return 'آف لائن سیل منسوخ کر دی گئی۔ وجہ: $reason';
  }

  @override
  String get offlineSalesQueue => 'آف لائن سیلز قطار';

  @override
  String get allSynced => 'تمام آف لائن ٹرانزیکشنز کامیابی سے سنک ہو گئی ہیں۔';

  @override
  String deadLetterConflict(int count) {
    return 'ڈیڈ لیٹر تنازع ($count)';
  }

  @override
  String queuedOfflineSales(int count) {
    return 'قطار میں آف لائن سیلز ($count)';
  }

  @override
  String conflictLabel(String type) {
    return 'تنازع: $type';
  }

  @override
  String get checkoutRejectedFallback =>
      'آف لائن ری پلے کے دوران بیک اینڈ نے چیک آؤٹ مسترد کر دیا۔';

  @override
  String saleIdLine(String id) {
    return 'سیل آئی ڈی: $id';
  }

  @override
  String cashLine(String amount) {
    return 'نقد: $amount';
  }

  @override
  String get saleItems => 'سیل آئٹمز:';

  @override
  String qtyNameSku(int qty, String name, String sku) {
    return '${qty}x $name ($sku)';
  }

  @override
  String get resolutionActions => 'حل کے اقدامات:';

  @override
  String get reconcileStockSync => 'اسٹاک مصالحت اور سنک (تجویز کردہ)';

  @override
  String get modifyItems => 'آئٹمز تبدیل کریں';

  @override
  String get discardSale => 'سیل منسوخ کریں';

  @override
  String pendingSaleLine(int items, String amount) {
    return '$items آئٹمز · کل: $amount';
  }

  @override
  String queuedAt(String createdAt) {
    return 'قطار میں $createdAt';
  }

  @override
  String get syncAll => 'سب سنک کریں';

  @override
  String get notifTitle => 'اطلاعات';

  @override
  String get notifEmpty => 'ابھی کوئی اطلاع نہیں ہے۔';

  @override
  String get notifMarkAllRead => 'سب کو پڑھا ہوا بنائیں';

  @override
  String get notifLoadError => 'اطلاعات لوڈ نہیں ہو سکیں۔ کنکشن چیک کریں۔';

  @override
  String get notifTimeNow => 'ابھی ابھی';

  @override
  String notifTimeMin(String m) {
    return '$m منٹ قبل';
  }

  @override
  String notifTimeHour(String h) {
    return '$h گھنٹے قبل';
  }

  @override
  String notifTimeDay(String d) {
    return '$d دن قبل';
  }

  @override
  String get notifBellTooltip => 'اطلاعات';

  @override
  String notifUnreadBadge(String count) {
    return '$count نئی اطلاعات';
  }

  @override
  String notifSaleCompleted(String order, String total) {
    return 'فروخت $order مکمل ہوئی — $total۔';
  }

  @override
  String notifOrderPlaced(String order, String total) {
    return 'آرڈر $order درج ہو گیا — کل رقم $total۔';
  }

  @override
  String notifOrderShipped(String order, String tracking) {
    return 'آرڈر $order روانہ ہو چکا ہے۔ ٹریکنگ: $tracking';
  }

  @override
  String notifOrderDelivered(String order, String shop) {
    return 'آرڈر $order ڈیلیور ہو گیا — $shop سے خریداری کا شکریہ!';
  }

  @override
  String notifOrderCancelled(String order) {
    return 'آرڈر $order منسوخ کر دیا گیا۔';
  }

  @override
  String notifReturnApproved(String order, String resolution) {
    return 'آرڈر $order کی واپسی منظور ہو گئی — $resolution۔';
  }

  @override
  String notifReturnRejected(String order, String reason) {
    return 'آرڈر $order کی واپسی مسترد کر دی گئی۔ $reason';
  }

  @override
  String notifSubscriptionActivated(String plan, String until) {
    return '$plan پلان $until تک فعال ہے۔';
  }

  @override
  String notifSubscriptionCancelled(String plan) {
    return '$plan سبسکرپشن منسوخ کر دی گئی۔';
  }

  @override
  String notifLowStock(String sku, String stock) {
    return 'کم اسٹاک: $sku کے صرف $stock باقی ہیں۔';
  }

  @override
  String notifPickupCodeIssued(String order, String shop, String code) {
    return 'آرڈر $order کے لیے $shop پر پک اپ کوڈ $code ہے۔';
  }

  @override
  String minutesAgo(int n) {
    return '$n منٹ پہلے';
  }

  @override
  String hoursAgo(int n) {
    return '$n گھنٹے پہلے';
  }

  @override
  String daysAgo(int n) {
    return '$n دن پہلے';
  }

  @override
  String offlineCacheBanner(String when) {
    return 'آف لائن — $when کا محفوظ کیٹلاگ دکھایا جا رہا ہے';
  }

  @override
  String get sourcePos => 'POS';

  @override
  String get sourceStorefront => 'آن لائن اسٹور';

  @override
  String get sourceMarketplace => 'مارکیٹ پلیس';

  @override
  String get resolutionRefund => 'رقم کی واپسی';

  @override
  String get resolutionReplace => 'متبادل';

  @override
  String get conflictStockInsufficient => 'اسٹاک ناکافی';

  @override
  String get conflictPinRequired => 'مینیجر پن درکار ہے';

  @override
  String get conflictProductUnavailable => 'پروڈکٹ دستیاب نہیں';

  @override
  String get conflictServerError => 'سرور کی خرابی';

  @override
  String get conflictUnknown => 'نامعلوم تنازع';

  @override
  String get conflictPriceChanged => 'قیمت تبدیل ہو گئی';

  @override
  String get priceChangedExplanation =>
      'سرور نے یہ فروخت وصول شدہ نقد سے مختلف کل رقم پر ریکارڈ کی ہے۔ موصولہ رقم کا جائزہ لیں اور اس قطار کے اندراج کو مصالحت یا منسوخ کریں۔';

  @override
  String get couldNotLoad => 'یہ اسکرین لوڈ نہیں ہو سکی۔ اپنا کنکشن چیک کریں۔';

  @override
  String get decreaseQuantity => 'مقدار کم کریں';

  @override
  String get increaseQuantity => 'مقدار بڑھائیں';

  @override
  String get removeItem => 'آئٹم ہٹائیں';

  @override
  String get clearSearch => 'تلاش صاف کریں';

  @override
  String get retrySync => 'سنک دوبارہ کوشش کریں';

  @override
  String get pendingSalesLogoutTitle => 'اس دکان کی غیر سنک شدہ سیلز';

  @override
  String pendingSalesLogoutBody(int count) {
    return 'اس دکان کی $count آف لائن سیلز ابھی سنک نہیں ہوئیں۔ کسی دوسری دکان میں سائن اِن ہونے پر یہ سنک نہیں ہوں گی۔';
  }

  @override
  String sessionExpiredPendingSales(int count) {
    return 'اس دکان کی $count غیر سنک شدہ سیلز منتظر ہیں۔ انہیں سنک کرنے کے لیے اسی دکان میں سائن اِن کریں۔';
  }

  @override
  String get signOutAnyway => 'پھر بھی سائن آؤٹ کریں';

  @override
  String get secureStorageWarning =>
      'اس ڈیوائس پر محفوظ اسٹوریج دستیاب نہیں — آپ کا سیشن محفوظ نہیں ہو رہا اور ری اسٹارٹ کے بعد دوبارہ سائن اِن کرنا پڑ سکتا ہے۔';

  @override
  String get cleartextBlocked =>
      'سادہ ایچ ٹی ٹی پی کنکشن مسدود ہے۔ https پتہ، یا localhost / نجی لین سرور کا پتہ استعمال کریں۔';

  @override
  String get invalidCustomerPhone =>
      'کسٹمر کا فون نمبر غلط ہے — 10 سے 15 ہندسوں کا نمبر استعمال کریں یا اسے خالی چھوڑ دیں۔';

  @override
  String productNotForSale(String name) {
    return '$name فروخت کے لیے دستیاب نہیں ہے (ڈرافٹ یا آرکائیو شدہ)۔';
  }

  @override
  String get cameraPermissionDenied =>
      'بارکوڈ اسکین کرنے کے لیے کیمرے کی اجازت درکار ہے۔ سیٹنگز میں کیمرے تک رسائی دیں۔';

  @override
  String get cameraUnavailable => 'اس ڈیوائس پر کیمرہ دستیاب نہیں ہے۔';

  @override
  String get openSettings => 'سیٹنگز کھولیں';

  @override
  String get loginFailed =>
      'لاگ ان ناکام — تفصیلات چیک کریں اور دوبارہ کوشش کریں۔';

  @override
  String get signInSubtitle => 'اپنی دکان کے ورک اسپیس میں سائن ان کریں';

  @override
  String get identifierLabel => 'فون یا ای میل';

  @override
  String get identifierHint => '03001234567 یا you@shop.pk';

  @override
  String get passwordLabel => 'پاس ورڈ';

  @override
  String get passwordHint => 'اپنے اکاؤنٹ کا پاس ورڈ';

  @override
  String get rememberMe => 'مجھے یاد رکھیں';

  @override
  String get forgotPassword => 'پاس ورڈ بھول گئے؟';

  @override
  String get forgotPasswordNotice =>
      'پاس ورڈ ری سیٹ آپ کی دکان کا منتظم کرتا ہے۔';

  @override
  String get loginButton => 'لاگ ان';

  @override
  String get createAccount => 'اکاؤنٹ بنائیں';

  @override
  String get createAccountNotice =>
      'دکان کی رجسٹریشن کلوتھ مارکیٹ کی ویب سائٹ پر ہوتی ہے۔';

  @override
  String get emailCodeTitle => 'اپنی ای میل سے کوڈ درج کریں';

  @override
  String emailCodeBody(Object email) {
    return 'ہم نے $email پر 6 ہندسوں کا سائن ان کوڈ بھیجا ہے۔';
  }

  @override
  String devCodeLabel(Object code) {
    return 'ڈیو کوڈ: $code';
  }

  @override
  String get verifyButton => 'تصدیق کریں اور سائن ان کریں';

  @override
  String get backToLogin => 'لاگ ان پر واپس جائیں';
}
