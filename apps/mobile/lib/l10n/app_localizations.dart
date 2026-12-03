import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:intl/intl.dart' as intl;

import 'app_localizations_en.dart';
import 'app_localizations_ur.dart';

// ignore_for_file: type=lint

/// Callers can lookup localized strings with an instance of AppLocalizations
/// returned by `AppLocalizations.of(context)`.
///
/// Applications need to include `AppLocalizations.delegate()` in their app's
/// `localizationDelegates` list, and the locales they support in the app's
/// `supportedLocales` list. For example:
///
/// ```dart
/// import 'l10n/app_localizations.dart';
///
/// return MaterialApp(
///   localizationsDelegates: AppLocalizations.localizationsDelegates,
///   supportedLocales: AppLocalizations.supportedLocales,
///   home: MyApplicationHome(),
/// );
/// ```
///
/// ## Update pubspec.yaml
///
/// Please make sure to update your pubspec.yaml to include the following
/// packages:
///
/// ```yaml
/// dependencies:
///   # Internationalization support.
///   flutter_localizations:
///     sdk: flutter
///   intl: any # Use the pinned version from flutter_localizations
///
///   # Rest of dependencies
/// ```
///
/// ## iOS Applications
///
/// iOS applications define key application metadata, including supported
/// locales, in an Info.plist file that is built into the application bundle.
/// To configure the locales supported by your app, you’ll need to edit this
/// file.
///
/// First, open your project’s ios/Runner.xcworkspace Xcode workspace file.
/// Then, in the Project Navigator, open the Info.plist file under the Runner
/// project’s Runner folder.
///
/// Next, select the Information Property List item, select Add Item from the
/// Editor menu, then select Localizations from the pop-up menu.
///
/// Select and expand the newly-created Localizations item then, for each
/// locale your application supports, add a new item and select the locale
/// you wish to add from the pop-up menu in the Value field. This list should
/// be consistent with the languages listed in the AppLocalizations.supportedLocales
/// property.
abstract class AppLocalizations {
  AppLocalizations(String locale)
    : localeName = intl.Intl.canonicalizedLocale(locale.toString());

  final String localeName;

  static AppLocalizations? of(BuildContext context) {
    return Localizations.of<AppLocalizations>(context, AppLocalizations);
  }

  static const LocalizationsDelegate<AppLocalizations> delegate =
      _AppLocalizationsDelegate();

  /// A list of this localizations delegate along with the default localizations
  /// delegates.
  ///
  /// Returns a list of localizations delegates containing this delegate along with
  /// GlobalMaterialLocalizations.delegate, GlobalCupertinoLocalizations.delegate,
  /// and GlobalWidgetsLocalizations.delegate.
  ///
  /// Additional delegates can be added by appending to this list in
  /// MaterialApp. This list does not have to be used at all if a custom list
  /// of delegates is preferred or required.
  static const List<LocalizationsDelegate<dynamic>> localizationsDelegates =
      <LocalizationsDelegate<dynamic>>[
        delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
      ];

  /// A list of this localizations delegate's supported locales.
  static const List<Locale> supportedLocales = <Locale>[
    Locale('en'),
    Locale('ur'),
  ];

  /// No description provided for @appTitle.
  ///
  /// In en, this message translates to:
  /// **'ClothMarket POS'**
  String get appTitle;

  /// No description provided for @devLoginSubtitle.
  ///
  /// In en, this message translates to:
  /// **'Staff OTP Sign-In & Dev Connection'**
  String get devLoginSubtitle;

  /// No description provided for @apiBaseUrl.
  ///
  /// In en, this message translates to:
  /// **'API base URL'**
  String get apiBaseUrl;

  /// No description provided for @devBaseUrlHelp.
  ///
  /// In en, this message translates to:
  /// **'Emulator: 10.0.2.2 · iOS sim: localhost · Device: PC LAN IP'**
  String get devBaseUrlHelp;

  /// No description provided for @devBaseUrlHelpRelease.
  ///
  /// In en, this message translates to:
  /// **'Emulator: 10.0.2.2 · iOS sim: localhost · Self-hosted: use https'**
  String get devBaseUrlHelpRelease;

  /// No description provided for @chipEmulator.
  ///
  /// In en, this message translates to:
  /// **'Emulator'**
  String get chipEmulator;

  /// No description provided for @chipUsbAdbReverse.
  ///
  /// In en, this message translates to:
  /// **'USB (adb reverse)'**
  String get chipUsbAdbReverse;

  /// No description provided for @chipLan.
  ///
  /// In en, this message translates to:
  /// **'LAN {ip}'**
  String chipLan(String ip);

  /// No description provided for @phoneNumber.
  ///
  /// In en, this message translates to:
  /// **'Phone number'**
  String get phoneNumber;

  /// No description provided for @sendOtp.
  ///
  /// In en, this message translates to:
  /// **'Send OTP'**
  String get sendOtp;

  /// No description provided for @sixDigitOtp.
  ///
  /// In en, this message translates to:
  /// **'6-digit OTP'**
  String get sixDigitOtp;

  /// No description provided for @twoFaCode.
  ///
  /// In en, this message translates to:
  /// **'2FA code (if enabled)'**
  String get twoFaCode;

  /// No description provided for @verifyOtpSignIn.
  ///
  /// In en, this message translates to:
  /// **'Verify OTP & Sign In'**
  String get verifyOtpSignIn;

  /// No description provided for @tenantIdDev.
  ///
  /// In en, this message translates to:
  /// **'Tenant ID (dev)'**
  String get tenantIdDev;

  /// No description provided for @userIdDev.
  ///
  /// In en, this message translates to:
  /// **'User ID (dev)'**
  String get userIdDev;

  /// No description provided for @continueAction.
  ///
  /// In en, this message translates to:
  /// **'Continue'**
  String get continueAction;

  /// No description provided for @otpSent.
  ///
  /// In en, this message translates to:
  /// **'OTP sent'**
  String get otpSent;

  /// No description provided for @otpSentDevCode.
  ///
  /// In en, this message translates to:
  /// **'OTP sent (dev code: {code})'**
  String otpSentDevCode(String code);

  /// No description provided for @languageLabel.
  ///
  /// In en, this message translates to:
  /// **'Language'**
  String get languageLabel;

  /// No description provided for @languageEnglish.
  ///
  /// In en, this message translates to:
  /// **'EN'**
  String get languageEnglish;

  /// No description provided for @languageUrdu.
  ///
  /// In en, this message translates to:
  /// **'اردو'**
  String get languageUrdu;

  /// No description provided for @tabPos.
  ///
  /// In en, this message translates to:
  /// **'POS'**
  String get tabPos;

  /// No description provided for @tabInventory.
  ///
  /// In en, this message translates to:
  /// **'Inventory'**
  String get tabInventory;

  /// No description provided for @tabOrders.
  ///
  /// In en, this message translates to:
  /// **'Orders'**
  String get tabOrders;

  /// No description provided for @tabReturns.
  ///
  /// In en, this message translates to:
  /// **'Returns'**
  String get tabReturns;

  /// No description provided for @tabToday.
  ///
  /// In en, this message translates to:
  /// **'Today'**
  String get tabToday;

  /// No description provided for @scanAndSell.
  ///
  /// In en, this message translates to:
  /// **'Scan & Sell'**
  String get scanAndSell;

  /// No description provided for @scanBarcode.
  ///
  /// In en, this message translates to:
  /// **'Scan barcode'**
  String get scanBarcode;

  /// No description provided for @sessionExpiredNotice.
  ///
  /// In en, this message translates to:
  /// **'Your session has expired. Please sign in again.'**
  String get sessionExpiredNotice;

  /// No description provided for @signOutSwitchShop.
  ///
  /// In en, this message translates to:
  /// **'Sign out / Switch shop'**
  String get signOutSwitchShop;

  /// No description provided for @offlineSalesNeedAttention.
  ///
  /// In en, this message translates to:
  /// **'{failed} offline sale(s) need attention ({pending} pending) — Tap to review'**
  String offlineSalesNeedAttention(int failed, int pending);

  /// No description provided for @offlineSalesQueued.
  ///
  /// In en, this message translates to:
  /// **'{count} offline sale(s) queued — Tap to review or sync'**
  String offlineSalesQueued(int count);

  /// No description provided for @review.
  ///
  /// In en, this message translates to:
  /// **'Review'**
  String get review;

  /// No description provided for @searchNameOrSku.
  ///
  /// In en, this message translates to:
  /// **'Search name or SKU'**
  String get searchNameOrSku;

  /// No description provided for @searchHint.
  ///
  /// In en, this message translates to:
  /// **'e.g. kameez or SKU'**
  String get searchHint;

  /// No description provided for @search.
  ///
  /// In en, this message translates to:
  /// **'Search'**
  String get search;

  /// No description provided for @add.
  ///
  /// In en, this message translates to:
  /// **'Add'**
  String get add;

  /// No description provided for @variantOption.
  ///
  /// In en, this message translates to:
  /// **'{label} — {price} ({stock})'**
  String variantOption(String label, String price, int stock);

  /// No description provided for @cart.
  ///
  /// In en, this message translates to:
  /// **'Cart'**
  String get cart;

  /// No description provided for @cartLineTitle.
  ///
  /// In en, this message translates to:
  /// **'{name} · {sku}'**
  String cartLineTitle(String name, String sku);

  /// No description provided for @stockLimitMessage.
  ///
  /// In en, this message translates to:
  /// **'Only {stock} unit(s) of {sku} in stock.'**
  String stockLimitMessage(int stock, String sku);

  /// No description provided for @unknownBarcode.
  ///
  /// In en, this message translates to:
  /// **'Unknown barcode {code} — create a product first.'**
  String unknownBarcode(String code);

  /// No description provided for @subtotal.
  ///
  /// In en, this message translates to:
  /// **'Subtotal: {amount}'**
  String subtotal(String amount);

  /// No description provided for @taxGst.
  ///
  /// In en, this message translates to:
  /// **'Tax (GST): {amount}'**
  String taxGst(String amount);

  /// No description provided for @taxGstRate.
  ///
  /// In en, this message translates to:
  /// **'Tax ({rate}% GST): {amount}'**
  String taxGstRate(String rate, String amount);

  /// No description provided for @discount.
  ///
  /// In en, this message translates to:
  /// **'Discount'**
  String get discount;

  /// No description provided for @percent.
  ///
  /// In en, this message translates to:
  /// **'Percent'**
  String get percent;

  /// No description provided for @rupees.
  ///
  /// In en, this message translates to:
  /// **'Rupees'**
  String get rupees;

  /// No description provided for @value.
  ///
  /// In en, this message translates to:
  /// **'Value'**
  String get value;

  /// No description provided for @discountLine.
  ///
  /// In en, this message translates to:
  /// **'Discount: −{amount}'**
  String discountLine(String amount);

  /// No description provided for @customerPhoneOptional.
  ///
  /// In en, this message translates to:
  /// **'Customer phone (optional)'**
  String get customerPhoneOptional;

  /// No description provided for @cashReceived.
  ///
  /// In en, this message translates to:
  /// **'Cash received'**
  String get cashReceived;

  /// No description provided for @exact.
  ///
  /// In en, this message translates to:
  /// **'Exact'**
  String get exact;

  /// No description provided for @receivedRs.
  ///
  /// In en, this message translates to:
  /// **'Received (Rs)'**
  String get receivedRs;

  /// No description provided for @changeLabel.
  ///
  /// In en, this message translates to:
  /// **'Change {amount}'**
  String changeLabel(String amount);

  /// No description provided for @chargeTotal.
  ///
  /// In en, this message translates to:
  /// **'Charge {total}'**
  String chargeTotal(String total);

  /// No description provided for @saleComplete.
  ///
  /// In en, this message translates to:
  /// **'Sale complete'**
  String get saleComplete;

  /// No description provided for @saleCompleteBody.
  ///
  /// In en, this message translates to:
  /// **'Order {order}\nInvoice {invoice}\nTotal {total}\nChange {change}'**
  String saleCompleteBody(
    String order,
    String invoice,
    String total,
    String change,
  );

  /// No description provided for @saleTotalMismatch.
  ///
  /// In en, this message translates to:
  /// **'Warning: the server recorded this sale at {committed}, but the cash received totals {expected}. Check the change given and the shop tax/discount settings.'**
  String saleTotalMismatch(String committed, String expected);

  /// No description provided for @newSale.
  ///
  /// In en, this message translates to:
  /// **'New sale'**
  String get newSale;

  /// No description provided for @offlineSaleSaved.
  ///
  /// In en, this message translates to:
  /// **'No connection — sale saved offline. It will sync automatically.'**
  String get offlineSaleSaved;

  /// No description provided for @managerPinRequired.
  ///
  /// In en, this message translates to:
  /// **'Manager PIN required'**
  String get managerPinRequired;

  /// No description provided for @managerPinRequiredBody.
  ///
  /// In en, this message translates to:
  /// **'Discounts above 20% require a 4–6 digit Manager PIN (default dev PIN: 1234).'**
  String get managerPinRequiredBody;

  /// No description provided for @managerPinPromptLabel.
  ///
  /// In en, this message translates to:
  /// **'Manager PIN (4-6 digits)'**
  String get managerPinPromptLabel;

  /// No description provided for @managerPhone.
  ///
  /// In en, this message translates to:
  /// **'Manager phone'**
  String get managerPhone;

  /// No description provided for @cancel.
  ///
  /// In en, this message translates to:
  /// **'Cancel'**
  String get cancel;

  /// No description provided for @verify.
  ///
  /// In en, this message translates to:
  /// **'Verify'**
  String get verify;

  /// No description provided for @offlineCatalog.
  ///
  /// In en, this message translates to:
  /// **'Offline mode — showing cached catalog ({count} item(s))'**
  String offlineCatalog(int count);

  /// No description provided for @ordersSearchHint.
  ///
  /// In en, this message translates to:
  /// **'Search order # or phone'**
  String get ordersSearchHint;

  /// No description provided for @filterAll.
  ///
  /// In en, this message translates to:
  /// **'All'**
  String get filterAll;

  /// No description provided for @statusPending.
  ///
  /// In en, this message translates to:
  /// **'Pending'**
  String get statusPending;

  /// No description provided for @statusApproved.
  ///
  /// In en, this message translates to:
  /// **'Approved'**
  String get statusApproved;

  /// No description provided for @statusConfirmed.
  ///
  /// In en, this message translates to:
  /// **'Confirmed'**
  String get statusConfirmed;

  /// No description provided for @statusProcessing.
  ///
  /// In en, this message translates to:
  /// **'Processing'**
  String get statusProcessing;

  /// No description provided for @statusShipped.
  ///
  /// In en, this message translates to:
  /// **'Shipped'**
  String get statusShipped;

  /// No description provided for @statusDelivered.
  ///
  /// In en, this message translates to:
  /// **'Delivered'**
  String get statusDelivered;

  /// No description provided for @statusReturned.
  ///
  /// In en, this message translates to:
  /// **'Returned'**
  String get statusReturned;

  /// No description provided for @statusRefunded.
  ///
  /// In en, this message translates to:
  /// **'Refunded'**
  String get statusRefunded;

  /// No description provided for @statusCancelled.
  ///
  /// In en, this message translates to:
  /// **'Cancelled'**
  String get statusCancelled;

  /// No description provided for @statusRejected.
  ///
  /// In en, this message translates to:
  /// **'Rejected'**
  String get statusRejected;

  /// No description provided for @fulfillTitle.
  ///
  /// In en, this message translates to:
  /// **'Fulfill {number}'**
  String fulfillTitle(String number);

  /// No description provided for @courierLabel.
  ///
  /// In en, this message translates to:
  /// **'Courier (e.g. TCS, Leopards, Self)'**
  String get courierLabel;

  /// No description provided for @trackingNumber.
  ///
  /// In en, this message translates to:
  /// **'Tracking number'**
  String get trackingNumber;

  /// No description provided for @dispatch.
  ///
  /// In en, this message translates to:
  /// **'Dispatch'**
  String get dispatch;

  /// No description provided for @codDeliveryTitle.
  ///
  /// In en, this message translates to:
  /// **'COD Delivery · {number}'**
  String codDeliveryTitle(String number);

  /// No description provided for @cashCollectedLabel.
  ///
  /// In en, this message translates to:
  /// **'Cash collected (Rs, max {max})'**
  String cashCollectedLabel(String max);

  /// No description provided for @confirm.
  ///
  /// In en, this message translates to:
  /// **'Confirm'**
  String get confirm;

  /// No description provided for @pickupOtpTitle.
  ///
  /// In en, this message translates to:
  /// **'Pickup OTP · {number}'**
  String pickupOtpTitle(String number);

  /// No description provided for @pickupCodeMessage.
  ///
  /// In en, this message translates to:
  /// **'Customer / Courier Pickup Code: {code}'**
  String pickupCodeMessage(String code);

  /// No description provided for @verifyPickupTitle.
  ///
  /// In en, this message translates to:
  /// **'Verify Pickup · {number}'**
  String verifyPickupTitle(String number);

  /// No description provided for @enterPickupOtp.
  ///
  /// In en, this message translates to:
  /// **'Enter 4-digit Pickup OTP'**
  String get enterPickupOtp;

  /// No description provided for @close.
  ///
  /// In en, this message translates to:
  /// **'Close'**
  String get close;

  /// No description provided for @noOrders.
  ///
  /// In en, this message translates to:
  /// **'No orders yet'**
  String get noOrders;

  /// No description provided for @orderNumberStatus.
  ///
  /// In en, this message translates to:
  /// **'{number} · {status}'**
  String orderNumberStatus(String number, String status);

  /// No description provided for @orderSourcePrice.
  ///
  /// In en, this message translates to:
  /// **'{source} · {price}'**
  String orderSourcePrice(String source, String price);

  /// No description provided for @pickupOtp.
  ///
  /// In en, this message translates to:
  /// **'Pickup OTP'**
  String get pickupOtp;

  /// No description provided for @verifyPickup.
  ///
  /// In en, this message translates to:
  /// **'Verify Pickup'**
  String get verifyPickup;

  /// No description provided for @ship.
  ///
  /// In en, this message translates to:
  /// **'Ship'**
  String get ship;

  /// No description provided for @markDelivered.
  ///
  /// In en, this message translates to:
  /// **'Mark Delivered'**
  String get markDelivered;

  /// No description provided for @previous.
  ///
  /// In en, this message translates to:
  /// **'Previous'**
  String get previous;

  /// No description provided for @next.
  ///
  /// In en, this message translates to:
  /// **'Next'**
  String get next;

  /// No description provided for @pageInfo.
  ///
  /// In en, this message translates to:
  /// **'Page {page} ({total} orders)'**
  String pageInfo(int page, int total);

  /// No description provided for @stockPageInfo.
  ///
  /// In en, this message translates to:
  /// **'Page {page} ({total} products)'**
  String stockPageInfo(int page, int total);

  /// No description provided for @returnRequests.
  ///
  /// In en, this message translates to:
  /// **'Return Requests'**
  String get returnRequests;

  /// No description provided for @posReturnTooltip.
  ///
  /// In en, this message translates to:
  /// **'In-Store POS Return'**
  String get posReturnTooltip;

  /// No description provided for @refresh.
  ///
  /// In en, this message translates to:
  /// **'Refresh'**
  String get refresh;

  /// No description provided for @returnsSearchHint.
  ///
  /// In en, this message translates to:
  /// **'Search by Order #, SKU, Item, Phone...'**
  String get returnsSearchHint;

  /// No description provided for @retry.
  ///
  /// In en, this message translates to:
  /// **'Retry'**
  String get retry;

  /// No description provided for @noReturnRequests.
  ///
  /// In en, this message translates to:
  /// **'No return requests found.'**
  String get noReturnRequests;

  /// No description provided for @posReturn.
  ///
  /// In en, this message translates to:
  /// **'POS Return'**
  String get posReturn;

  /// No description provided for @returnRequestFallback.
  ///
  /// In en, this message translates to:
  /// **'Return Request'**
  String get returnRequestFallback;

  /// No description provided for @skuLine.
  ///
  /// In en, this message translates to:
  /// **'SKU: {sku}'**
  String skuLine(String sku);

  /// No description provided for @orderCustomerLine.
  ///
  /// In en, this message translates to:
  /// **'Order: {order} · Customer: {phone}'**
  String orderCustomerLine(String order, String phone);

  /// No description provided for @qtyLine.
  ///
  /// In en, this message translates to:
  /// **'Qty: {qty}'**
  String qtyLine(int qty);

  /// No description provided for @reasonLine.
  ///
  /// In en, this message translates to:
  /// **'Reason: {reason}'**
  String reasonLine(String reason);

  /// No description provided for @resolutionLine.
  ///
  /// In en, this message translates to:
  /// **'Resolution: {resolution}'**
  String resolutionLine(String resolution);

  /// No description provided for @createdLine.
  ///
  /// In en, this message translates to:
  /// **'Created: {date}'**
  String createdLine(String date);

  /// No description provided for @refund.
  ///
  /// In en, this message translates to:
  /// **'Refund'**
  String get refund;

  /// No description provided for @restockAndRefund.
  ///
  /// In en, this message translates to:
  /// **'Restock & Refund'**
  String get restockAndRefund;

  /// No description provided for @replace.
  ///
  /// In en, this message translates to:
  /// **'Replace'**
  String get replace;

  /// No description provided for @reject.
  ///
  /// In en, this message translates to:
  /// **'Reject'**
  String get reject;

  /// No description provided for @rejectReturnTitle.
  ///
  /// In en, this message translates to:
  /// **'Reject Return Request'**
  String get rejectReturnTitle;

  /// No description provided for @itemLine.
  ///
  /// In en, this message translates to:
  /// **'Item: {name} ({sku})'**
  String itemLine(String name, String sku);

  /// No description provided for @rejectionNote.
  ///
  /// In en, this message translates to:
  /// **'Rejection reason / note'**
  String get rejectionNote;

  /// No description provided for @rejectionHint.
  ///
  /// In en, this message translates to:
  /// **'e.g. Return window expired, item damaged by customer'**
  String get rejectionHint;

  /// No description provided for @posReturnDialogTitle.
  ///
  /// In en, this message translates to:
  /// **'In-Store POS Return'**
  String get posReturnDialogTitle;

  /// No description provided for @posReturnDescription.
  ///
  /// In en, this message translates to:
  /// **'Process an immediate customer return against an existing invoice.'**
  String get posReturnDescription;

  /// No description provided for @invoiceNumberOrId.
  ///
  /// In en, this message translates to:
  /// **'Invoice # or ID'**
  String get invoiceNumberOrId;

  /// No description provided for @invoiceHint.
  ///
  /// In en, this message translates to:
  /// **'e.g. INV-2026-000001'**
  String get invoiceHint;

  /// No description provided for @variantId.
  ///
  /// In en, this message translates to:
  /// **'Variant ID'**
  String get variantId;

  /// No description provided for @variantIdHint.
  ///
  /// In en, this message translates to:
  /// **'UUID of returned variant'**
  String get variantIdHint;

  /// No description provided for @quantity.
  ///
  /// In en, this message translates to:
  /// **'Quantity'**
  String get quantity;

  /// No description provided for @cash.
  ///
  /// In en, this message translates to:
  /// **'Cash'**
  String get cash;

  /// No description provided for @original.
  ///
  /// In en, this message translates to:
  /// **'Original'**
  String get original;

  /// No description provided for @reasonLabel.
  ///
  /// In en, this message translates to:
  /// **'Reason'**
  String get reasonLabel;

  /// No description provided for @processReturn.
  ///
  /// In en, this message translates to:
  /// **'Process Return'**
  String get processReturn;

  /// No description provided for @fillPosReturnFields.
  ///
  /// In en, this message translates to:
  /// **'Please fill invoice, variant ID, and valid qty.'**
  String get fillPosReturnFields;

  /// No description provided for @returnRejected.
  ///
  /// In en, this message translates to:
  /// **'Return request rejected.'**
  String get returnRejected;

  /// No description provided for @returnApproved.
  ///
  /// In en, this message translates to:
  /// **'Return request approved successfully.'**
  String get returnApproved;

  /// No description provided for @returnAlreadyResolved.
  ///
  /// In en, this message translates to:
  /// **'This return request was already resolved.'**
  String get returnAlreadyResolved;

  /// No description provided for @managerAuthorization.
  ///
  /// In en, this message translates to:
  /// **'Manager Authorization'**
  String get managerAuthorization;

  /// No description provided for @returnsElevationReason.
  ///
  /// In en, this message translates to:
  /// **'Resolving return requests requires Manager PIN elevation.'**
  String get returnsElevationReason;

  /// No description provided for @posReturnElevationReason.
  ///
  /// In en, this message translates to:
  /// **'POS Returns require Manager PIN elevation.'**
  String get posReturnElevationReason;

  /// No description provided for @codDeliveredElevationReason.
  ///
  /// In en, this message translates to:
  /// **'Recording COD cash collection requires Manager PIN elevation.'**
  String get codDeliveredElevationReason;

  /// No description provided for @paidCancelElevationReason.
  ///
  /// In en, this message translates to:
  /// **'Cancelling a paid order reverses the sale and refunds the payment. Manager authorization is required.'**
  String get paidCancelElevationReason;

  /// No description provided for @posReturnSuccess.
  ///
  /// In en, this message translates to:
  /// **'POS Return processed successfully.'**
  String get posReturnSuccess;

  /// No description provided for @posReturnKeyConflict.
  ///
  /// In en, this message translates to:
  /// **'A previous submission of this return has different details. Record it as a new return?'**
  String get posReturnKeyConflict;

  /// No description provided for @receipt.
  ///
  /// In en, this message translates to:
  /// **'Receipt'**
  String get receipt;

  /// No description provided for @receiptError.
  ///
  /// In en, this message translates to:
  /// **'Could not load receipt: {error}'**
  String receiptError(String error);

  /// No description provided for @receiptShareUnavailable.
  ///
  /// In en, this message translates to:
  /// **'No app is available to open the receipt.'**
  String get receiptShareUnavailable;

  /// No description provided for @voidInvoiceTooltip.
  ///
  /// In en, this message translates to:
  /// **'Void an invoice'**
  String get voidInvoiceTooltip;

  /// No description provided for @voidInvoiceDialogTitle.
  ///
  /// In en, this message translates to:
  /// **'Void invoice'**
  String get voidInvoiceDialogTitle;

  /// No description provided for @voidInvoiceAction.
  ///
  /// In en, this message translates to:
  /// **'Void invoice'**
  String get voidInvoiceAction;

  /// No description provided for @voidInvoiceDescription.
  ///
  /// In en, this message translates to:
  /// **'Voiding an invoice reverses the sale, restocks items and refunds the payment.'**
  String get voidInvoiceDescription;

  /// No description provided for @voidInvoiceNumberRequired.
  ///
  /// In en, this message translates to:
  /// **'Please enter the invoice number.'**
  String get voidInvoiceNumberRequired;

  /// No description provided for @voidInvoiceReasonDefault.
  ///
  /// In en, this message translates to:
  /// **'Counter void'**
  String get voidInvoiceReasonDefault;

  /// No description provided for @voidInvoiceElevationReason.
  ///
  /// In en, this message translates to:
  /// **'Voiding invoice {invoice} reverses the sale, restocks items and refunds the payment. Manager authorization is required.'**
  String voidInvoiceElevationReason(String invoice);

  /// No description provided for @invoiceVoided.
  ///
  /// In en, this message translates to:
  /// **'Invoice voided.'**
  String get invoiceVoided;

  /// No description provided for @inventoryAndStock.
  ///
  /// In en, this message translates to:
  /// **'Inventory & Stock'**
  String get inventoryAndStock;

  /// No description provided for @stockSearchHint.
  ///
  /// In en, this message translates to:
  /// **'Search product, SKU, or barcode...'**
  String get stockSearchHint;

  /// No description provided for @allItems.
  ///
  /// In en, this message translates to:
  /// **'All Items'**
  String get allItems;

  /// No description provided for @lowStockOnly.
  ///
  /// In en, this message translates to:
  /// **'Low Stock Only'**
  String get lowStockOnly;

  /// No description provided for @noLowStock.
  ///
  /// In en, this message translates to:
  /// **'No products are currently low on stock.'**
  String get noLowStock;

  /// No description provided for @allStatuses.
  ///
  /// In en, this message translates to:
  /// **'All'**
  String get allStatuses;

  /// No description provided for @statusActive.
  ///
  /// In en, this message translates to:
  /// **'Active'**
  String get statusActive;

  /// No description provided for @statusDraft.
  ///
  /// In en, this message translates to:
  /// **'Draft'**
  String get statusDraft;

  /// No description provided for @statusArchived.
  ///
  /// In en, this message translates to:
  /// **'Archived'**
  String get statusArchived;

  /// No description provided for @noProducts.
  ///
  /// In en, this message translates to:
  /// **'No products found.'**
  String get noProducts;

  /// No description provided for @inStock.
  ///
  /// In en, this message translates to:
  /// **'{count} in stock'**
  String inStock(int count);

  /// No description provided for @outOfStock.
  ///
  /// In en, this message translates to:
  /// **'Out of stock'**
  String get outOfStock;

  /// No description provided for @stockNegative.
  ///
  /// In en, this message translates to:
  /// **'{count} (Negative)'**
  String stockNegative(int count);

  /// No description provided for @stockLeftLow.
  ///
  /// In en, this message translates to:
  /// **'{count} left (Low)'**
  String stockLeftLow(int count);

  /// No description provided for @thresholdLine.
  ///
  /// In en, this message translates to:
  /// **'Threshold: {threshold}'**
  String thresholdLine(int threshold);

  /// No description provided for @adjust.
  ///
  /// In en, this message translates to:
  /// **'Adjust'**
  String get adjust;

  /// No description provided for @adjustStockTitle.
  ///
  /// In en, this message translates to:
  /// **'Adjust Stock: {sku}'**
  String adjustStockTitle(String sku);

  /// No description provided for @currentStockLine.
  ///
  /// In en, this message translates to:
  /// **'Current Stock: {count}'**
  String currentStockLine(int count);

  /// No description provided for @quickPresets.
  ///
  /// In en, this message translates to:
  /// **'Quick Presets:'**
  String get quickPresets;

  /// No description provided for @adjustmentDelta.
  ///
  /// In en, this message translates to:
  /// **'Adjustment Delta (+ / -)'**
  String get adjustmentDelta;

  /// No description provided for @deltaHint.
  ///
  /// In en, this message translates to:
  /// **'e.g. 5 or -2'**
  String get deltaHint;

  /// No description provided for @reasonCountAdjustment.
  ///
  /// In en, this message translates to:
  /// **'Inventory Count / Audit'**
  String get reasonCountAdjustment;

  /// No description provided for @reasonReceived.
  ///
  /// In en, this message translates to:
  /// **'Shipment Received'**
  String get reasonReceived;

  /// No description provided for @reasonDamaged.
  ///
  /// In en, this message translates to:
  /// **'Damaged / Written-off'**
  String get reasonDamaged;

  /// No description provided for @reasonSale.
  ///
  /// In en, this message translates to:
  /// **'Manual POS Sale Adjustment'**
  String get reasonSale;

  /// No description provided for @reasonReturn.
  ///
  /// In en, this message translates to:
  /// **'Customer Return Restock'**
  String get reasonReturn;

  /// No description provided for @noteOptional.
  ///
  /// In en, this message translates to:
  /// **'Note (optional)'**
  String get noteOptional;

  /// No description provided for @noteHint.
  ///
  /// In en, this message translates to:
  /// **'e.g. Box damaged in storage'**
  String get noteHint;

  /// No description provided for @projectedStock.
  ///
  /// In en, this message translates to:
  /// **'Projected Stock: {current} → {projected}'**
  String projectedStock(int current, int projected);

  /// No description provided for @negativeStockWarning.
  ///
  /// In en, this message translates to:
  /// **'⚠️ Negative stock adjustment requires Manager PIN elevation.'**
  String get negativeStockWarning;

  /// No description provided for @apply.
  ///
  /// In en, this message translates to:
  /// **'Apply'**
  String get apply;

  /// No description provided for @negativeStockElevationReason.
  ///
  /// In en, this message translates to:
  /// **'Allowing negative stock ({sku}: {projected}) requires Manager PIN.'**
  String negativeStockElevationReason(String sku, int projected);

  /// No description provided for @adjustNegativeReason.
  ///
  /// In en, this message translates to:
  /// **'Adjusting negative stock requires Manager PIN.'**
  String get adjustNegativeReason;

  /// No description provided for @stockAdjusted.
  ///
  /// In en, this message translates to:
  /// **'{sku}: Stock adjusted by {delta} (New stock: {newStock})'**
  String stockAdjusted(String sku, int delta, int newStock);

  /// No description provided for @salesToday.
  ///
  /// In en, this message translates to:
  /// **'Sales today'**
  String get salesToday;

  /// No description provided for @avgOrder.
  ///
  /// In en, this message translates to:
  /// **'Avg order'**
  String get avgOrder;

  /// No description provided for @lowStock.
  ///
  /// In en, this message translates to:
  /// **'Low stock'**
  String get lowStock;

  /// No description provided for @refunds.
  ///
  /// In en, this message translates to:
  /// **'Refunds'**
  String get refunds;

  /// No description provided for @paymentMix.
  ///
  /// In en, this message translates to:
  /// **'Payment mix'**
  String get paymentMix;

  /// No description provided for @noPayments.
  ///
  /// In en, this message translates to:
  /// **'No payments yet'**
  String get noPayments;

  /// No description provided for @lowStockAlerts.
  ///
  /// In en, this message translates to:
  /// **'Low-stock alerts'**
  String get lowStockAlerts;

  /// No description provided for @stockLeftMin.
  ///
  /// In en, this message translates to:
  /// **'{stock} left (min {threshold})'**
  String stockLeftMin(int stock, int threshold);

  /// No description provided for @managerPinLabel.
  ///
  /// In en, this message translates to:
  /// **'Manager PIN (4–6 digits)'**
  String get managerPinLabel;

  /// No description provided for @managerPhoneLabel.
  ///
  /// In en, this message translates to:
  /// **'Manager Phone'**
  String get managerPhoneLabel;

  /// No description provided for @authorize.
  ///
  /// In en, this message translates to:
  /// **'Authorize'**
  String get authorize;

  /// No description provided for @pleaseEnterManagerPhone.
  ///
  /// In en, this message translates to:
  /// **'Please enter manager phone number.'**
  String get pleaseEnterManagerPhone;

  /// No description provided for @pinLengthError.
  ///
  /// In en, this message translates to:
  /// **'Manager PIN must be 4 to 6 digits.'**
  String get pinLengthError;

  /// No description provided for @invalidPin.
  ///
  /// In en, this message translates to:
  /// **'Invalid PIN or unauthorized role.'**
  String get invalidPin;

  /// No description provided for @physicalInventoryReconciliation.
  ///
  /// In en, this message translates to:
  /// **'Physical Inventory Reconciliation'**
  String get physicalInventoryReconciliation;

  /// No description provided for @reconcileElevationReason.
  ///
  /// In en, this message translates to:
  /// **'Customer took items while offline. Enter Manager PIN to adjust inventory and sync sale {id}.'**
  String reconcileElevationReason(String id);

  /// No description provided for @reconciliationNote.
  ///
  /// In en, this message translates to:
  /// **'Reconciliation for offline sale {id}'**
  String reconciliationNote(String id);

  /// No description provided for @inventoryReconciled.
  ///
  /// In en, this message translates to:
  /// **'Inventory reconciled. Sale synced successfully.'**
  String get inventoryReconciled;

  /// No description provided for @reconciliationFailed.
  ///
  /// In en, this message translates to:
  /// **'Reconciliation failed: {error}'**
  String reconciliationFailed(String error);

  /// No description provided for @reconcileAdjustmentFailed.
  ///
  /// In en, this message translates to:
  /// **'Stock adjustment failed for: {skus}. Sale was not synced.'**
  String reconcileAdjustmentFailed(String skus);

  /// No description provided for @reconcileStillQueued.
  ///
  /// In en, this message translates to:
  /// **'Inventory reconciled, but the device is still offline. The sale will sync automatically when reconnected.'**
  String get reconcileStillQueued;

  /// No description provided for @reverifyPinAction.
  ///
  /// In en, this message translates to:
  /// **'Re-verify PIN'**
  String get reverifyPinAction;

  /// No description provided for @reverifyPinTitle.
  ///
  /// In en, this message translates to:
  /// **'Re-verify Manager PIN'**
  String get reverifyPinTitle;

  /// No description provided for @reverifyPinReason.
  ///
  /// In en, this message translates to:
  /// **'The previous PIN approval for sale {id} was single-use and cannot be replayed. Enter Manager PIN to authorize this sale again.'**
  String reverifyPinReason(String id);

  /// No description provided for @reverifyPinSynced.
  ///
  /// In en, this message translates to:
  /// **'PIN re-verified. Sale synced successfully.'**
  String get reverifyPinSynced;

  /// No description provided for @reverifyPinStillQueued.
  ///
  /// In en, this message translates to:
  /// **'PIN re-verified, but the sale is still queued. Review the updated conflict.'**
  String get reverifyPinStillQueued;

  /// No description provided for @modifyItemsTitle.
  ///
  /// In en, this message translates to:
  /// **'Modify Items for Sale'**
  String get modifyItemsTitle;

  /// No description provided for @modifyItemsDescription.
  ///
  /// In en, this message translates to:
  /// **'Remove or reduce quantity of conflicting items to resolve sync error.'**
  String get modifyItemsDescription;

  /// No description provided for @item.
  ///
  /// In en, this message translates to:
  /// **'Item'**
  String get item;

  /// No description provided for @originalPaid.
  ///
  /// In en, this message translates to:
  /// **'Original Paid:'**
  String get originalPaid;

  /// No description provided for @newTotal.
  ///
  /// In en, this message translates to:
  /// **'New Total:'**
  String get newTotal;

  /// No description provided for @refundCashToCustomer.
  ///
  /// In en, this message translates to:
  /// **'Refund {amount} cash to customer.'**
  String refundCashToCustomer(String amount);

  /// No description provided for @saveAndResync.
  ///
  /// In en, this message translates to:
  /// **'Save & Resync'**
  String get saveAndResync;

  /// No description provided for @itemsModified.
  ///
  /// In en, this message translates to:
  /// **'Sale items modified and re-queued for sync.'**
  String get itemsModified;

  /// No description provided for @saleAlreadySyncedError.
  ///
  /// In en, this message translates to:
  /// **'This sale has already synced — review it on the server before refunding.'**
  String get saleAlreadySyncedError;

  /// No description provided for @collectAdditionalCash.
  ///
  /// In en, this message translates to:
  /// **'The new total exceeds the cash collected. Collect the additional cash before saving.'**
  String get collectAdditionalCash;

  /// No description provided for @customerPaidDifference.
  ///
  /// In en, this message translates to:
  /// **'Customer paid the difference'**
  String get customerPaidDifference;

  /// No description provided for @offlineQueueCorrupt.
  ///
  /// In en, this message translates to:
  /// **'Some queued sales could not be read. {count} row(s) were set aside for review.'**
  String offlineQueueCorrupt(int count);

  /// No description provided for @discardReasonCancelled.
  ///
  /// In en, this message translates to:
  /// **'Customer cancelled / returned goods'**
  String get discardReasonCancelled;

  /// No description provided for @discardReasonDuplicate.
  ///
  /// In en, this message translates to:
  /// **'Duplicate offline entry'**
  String get discardReasonDuplicate;

  /// No description provided for @discardReasonTraining.
  ///
  /// In en, this message translates to:
  /// **'Training / test transaction'**
  String get discardReasonTraining;

  /// No description provided for @discardReasonManager.
  ///
  /// In en, this message translates to:
  /// **'Manager authorized write-off'**
  String get discardReasonManager;

  /// No description provided for @auditedDiscard.
  ///
  /// In en, this message translates to:
  /// **'Audited Discard'**
  String get auditedDiscard;

  /// No description provided for @cashRecorded.
  ///
  /// In en, this message translates to:
  /// **'⚠️ Cash Recorded: {amount}'**
  String cashRecorded(String amount);

  /// No description provided for @discardWarning.
  ///
  /// In en, this message translates to:
  /// **'Discarding will remove this offline sale from the register queue without recording an invoice in sales reports.'**
  String get discardWarning;

  /// No description provided for @auditReason.
  ///
  /// In en, this message translates to:
  /// **'Audit Reason'**
  String get auditReason;

  /// No description provided for @additionalNotes.
  ///
  /// In en, this message translates to:
  /// **'Additional Notes'**
  String get additionalNotes;

  /// No description provided for @confirmDiscard.
  ///
  /// In en, this message translates to:
  /// **'Confirm Discard'**
  String get confirmDiscard;

  /// No description provided for @saleDiscarded.
  ///
  /// In en, this message translates to:
  /// **'Offline sale discarded. Reason: {reason}'**
  String saleDiscarded(String reason);

  /// No description provided for @offlineSalesQueue.
  ///
  /// In en, this message translates to:
  /// **'Offline Sales Queue'**
  String get offlineSalesQueue;

  /// No description provided for @allSynced.
  ///
  /// In en, this message translates to:
  /// **'All offline transactions have synced successfully.'**
  String get allSynced;

  /// No description provided for @deadLetterConflict.
  ///
  /// In en, this message translates to:
  /// **'Dead-Letter Conflict ({count})'**
  String deadLetterConflict(int count);

  /// No description provided for @queuedOfflineSales.
  ///
  /// In en, this message translates to:
  /// **'Queued Offline Sales ({count})'**
  String queuedOfflineSales(int count);

  /// No description provided for @conflictLabel.
  ///
  /// In en, this message translates to:
  /// **'Conflict: {type}'**
  String conflictLabel(String type);

  /// No description provided for @checkoutRejectedFallback.
  ///
  /// In en, this message translates to:
  /// **'Checkout rejected by backend during offline replay.'**
  String get checkoutRejectedFallback;

  /// No description provided for @saleIdLine.
  ///
  /// In en, this message translates to:
  /// **'Sale ID: {id}'**
  String saleIdLine(String id);

  /// No description provided for @cashLine.
  ///
  /// In en, this message translates to:
  /// **'Cash: {amount}'**
  String cashLine(String amount);

  /// No description provided for @saleItems.
  ///
  /// In en, this message translates to:
  /// **'Sale Items:'**
  String get saleItems;

  /// No description provided for @qtyNameSku.
  ///
  /// In en, this message translates to:
  /// **'{qty}x {name} ({sku})'**
  String qtyNameSku(int qty, String name, String sku);

  /// No description provided for @resolutionActions.
  ///
  /// In en, this message translates to:
  /// **'Resolution Actions:'**
  String get resolutionActions;

  /// No description provided for @reconcileStockSync.
  ///
  /// In en, this message translates to:
  /// **'Reconcile Stock & Sync (Recommended)'**
  String get reconcileStockSync;

  /// No description provided for @modifyItems.
  ///
  /// In en, this message translates to:
  /// **'Modify Items'**
  String get modifyItems;

  /// No description provided for @discardSale.
  ///
  /// In en, this message translates to:
  /// **'Discard Sale'**
  String get discardSale;

  /// No description provided for @pendingSaleLine.
  ///
  /// In en, this message translates to:
  /// **'{items} item(s) · Total: {amount}'**
  String pendingSaleLine(int items, String amount);

  /// No description provided for @queuedAt.
  ///
  /// In en, this message translates to:
  /// **'Queued {createdAt}'**
  String queuedAt(String createdAt);

  /// No description provided for @syncAll.
  ///
  /// In en, this message translates to:
  /// **'Sync All'**
  String get syncAll;

  /// No description provided for @notifTitle.
  ///
  /// In en, this message translates to:
  /// **'Notifications'**
  String get notifTitle;

  /// No description provided for @notifEmpty.
  ///
  /// In en, this message translates to:
  /// **'No notifications yet.'**
  String get notifEmpty;

  /// No description provided for @notifMarkAllRead.
  ///
  /// In en, this message translates to:
  /// **'Mark all as read'**
  String get notifMarkAllRead;

  /// No description provided for @notifLoadError.
  ///
  /// In en, this message translates to:
  /// **'Couldn\'t load notifications. Check your connection.'**
  String get notifLoadError;

  /// No description provided for @notifTimeNow.
  ///
  /// In en, this message translates to:
  /// **'just now'**
  String get notifTimeNow;

  /// No description provided for @notifTimeMin.
  ///
  /// In en, this message translates to:
  /// **'{m}m'**
  String notifTimeMin(String m);

  /// No description provided for @notifTimeHour.
  ///
  /// In en, this message translates to:
  /// **'{h}h'**
  String notifTimeHour(String h);

  /// No description provided for @notifTimeDay.
  ///
  /// In en, this message translates to:
  /// **'{d}d'**
  String notifTimeDay(String d);

  /// No description provided for @notifBellTooltip.
  ///
  /// In en, this message translates to:
  /// **'Notifications'**
  String get notifBellTooltip;

  /// No description provided for @notifUnreadBadge.
  ///
  /// In en, this message translates to:
  /// **'{count} unread notifications'**
  String notifUnreadBadge(String count);

  /// No description provided for @notifSaleCompleted.
  ///
  /// In en, this message translates to:
  /// **'Sale {order} completed — {total}.'**
  String notifSaleCompleted(String order, String total);

  /// No description provided for @notifOrderPlaced.
  ///
  /// In en, this message translates to:
  /// **'Order {order} placed — total {total}.'**
  String notifOrderPlaced(String order, String total);

  /// No description provided for @notifOrderShipped.
  ///
  /// In en, this message translates to:
  /// **'Order {order} is on its way. Tracking: {tracking}'**
  String notifOrderShipped(String order, String tracking);

  /// No description provided for @notifOrderDelivered.
  ///
  /// In en, this message translates to:
  /// **'Order {order} delivered — thanks for shopping with {shop}!'**
  String notifOrderDelivered(String order, String shop);

  /// No description provided for @notifOrderCancelled.
  ///
  /// In en, this message translates to:
  /// **'Order {order} was cancelled.'**
  String notifOrderCancelled(String order);

  /// No description provided for @notifReturnApproved.
  ///
  /// In en, this message translates to:
  /// **'Return for order {order} approved — {resolution}.'**
  String notifReturnApproved(String order, String resolution);

  /// No description provided for @notifReturnRejected.
  ///
  /// In en, this message translates to:
  /// **'Return for order {order} declined. {reason}'**
  String notifReturnRejected(String order, String reason);

  /// No description provided for @notifSubscriptionActivated.
  ///
  /// In en, this message translates to:
  /// **'{plan} plan active until {until}.'**
  String notifSubscriptionActivated(String plan, String until);

  /// No description provided for @notifSubscriptionCancelled.
  ///
  /// In en, this message translates to:
  /// **'{plan} subscription was cancelled.'**
  String notifSubscriptionCancelled(String plan);

  /// No description provided for @notifLowStock.
  ///
  /// In en, this message translates to:
  /// **'Low stock: {sku} — only {stock} left.'**
  String notifLowStock(String sku, String stock);

  /// No description provided for @notifPickupCodeIssued.
  ///
  /// In en, this message translates to:
  /// **'Pickup code for order {order} at {shop}: {code}'**
  String notifPickupCodeIssued(String order, String shop, String code);

  /// No description provided for @minutesAgo.
  ///
  /// In en, this message translates to:
  /// **'{n} min ago'**
  String minutesAgo(int n);

  /// No description provided for @hoursAgo.
  ///
  /// In en, this message translates to:
  /// **'{n} hr ago'**
  String hoursAgo(int n);

  /// No description provided for @daysAgo.
  ///
  /// In en, this message translates to:
  /// **'{n} d ago'**
  String daysAgo(int n);

  /// No description provided for @offlineCacheBanner.
  ///
  /// In en, this message translates to:
  /// **'Offline — showing saved catalog from {when}'**
  String offlineCacheBanner(String when);

  /// No description provided for @sourcePos.
  ///
  /// In en, this message translates to:
  /// **'POS'**
  String get sourcePos;

  /// No description provided for @sourceStorefront.
  ///
  /// In en, this message translates to:
  /// **'Online store'**
  String get sourceStorefront;

  /// No description provided for @sourceMarketplace.
  ///
  /// In en, this message translates to:
  /// **'Marketplace'**
  String get sourceMarketplace;

  /// No description provided for @resolutionRefund.
  ///
  /// In en, this message translates to:
  /// **'Refund'**
  String get resolutionRefund;

  /// No description provided for @resolutionReplace.
  ///
  /// In en, this message translates to:
  /// **'Replacement'**
  String get resolutionReplace;

  /// No description provided for @conflictStockInsufficient.
  ///
  /// In en, this message translates to:
  /// **'Stock insufficient'**
  String get conflictStockInsufficient;

  /// No description provided for @conflictPinRequired.
  ///
  /// In en, this message translates to:
  /// **'Manager PIN required'**
  String get conflictPinRequired;

  /// No description provided for @conflictProductUnavailable.
  ///
  /// In en, this message translates to:
  /// **'Product unavailable'**
  String get conflictProductUnavailable;

  /// No description provided for @conflictServerError.
  ///
  /// In en, this message translates to:
  /// **'Server error'**
  String get conflictServerError;

  /// No description provided for @conflictUnknown.
  ///
  /// In en, this message translates to:
  /// **'Unknown conflict'**
  String get conflictUnknown;

  /// No description provided for @conflictPriceChanged.
  ///
  /// In en, this message translates to:
  /// **'Price changed'**
  String get conflictPriceChanged;

  /// No description provided for @priceChangedExplanation.
  ///
  /// In en, this message translates to:
  /// **'The server committed this sale at a total different from the cash collected. Review the received amount and reconcile or discard this queue entry.'**
  String get priceChangedExplanation;

  /// No description provided for @couldNotLoad.
  ///
  /// In en, this message translates to:
  /// **'Couldn\'t load this screen. Check your connection.'**
  String get couldNotLoad;

  /// No description provided for @decreaseQuantity.
  ///
  /// In en, this message translates to:
  /// **'Decrease quantity'**
  String get decreaseQuantity;

  /// No description provided for @increaseQuantity.
  ///
  /// In en, this message translates to:
  /// **'Increase quantity'**
  String get increaseQuantity;

  /// No description provided for @removeItem.
  ///
  /// In en, this message translates to:
  /// **'Remove item'**
  String get removeItem;

  /// No description provided for @clearSearch.
  ///
  /// In en, this message translates to:
  /// **'Clear search'**
  String get clearSearch;

  /// No description provided for @retrySync.
  ///
  /// In en, this message translates to:
  /// **'Retry sync'**
  String get retrySync;

  /// No description provided for @pendingSalesLogoutTitle.
  ///
  /// In en, this message translates to:
  /// **'Unsynced sales for this shop'**
  String get pendingSalesLogoutTitle;

  /// No description provided for @pendingSalesLogoutBody.
  ///
  /// In en, this message translates to:
  /// **'{count} offline sale(s) for this shop are not synced yet. They will NOT sync while signed in to another shop.'**
  String pendingSalesLogoutBody(int count);

  /// No description provided for @sessionExpiredPendingSales.
  ///
  /// In en, this message translates to:
  /// **'{count} unsynced sale(s) are waiting in this shop. Sign in to the SAME shop so they can sync.'**
  String sessionExpiredPendingSales(int count);

  /// No description provided for @signOutAnyway.
  ///
  /// In en, this message translates to:
  /// **'Sign out anyway'**
  String get signOutAnyway;

  /// No description provided for @secureStorageWarning.
  ///
  /// In en, this message translates to:
  /// **'Secure storage is unavailable on this device — your session is not saved and you may need to sign in again after a restart.'**
  String get secureStorageWarning;

  /// No description provided for @cleartextBlocked.
  ///
  /// In en, this message translates to:
  /// **'Plain-HTTP connection blocked. Use an https address, or a localhost / private LAN server address.'**
  String get cleartextBlocked;

  /// No description provided for @invalidCustomerPhone.
  ///
  /// In en, this message translates to:
  /// **'Customer phone is invalid — use a 10–15 digit number or leave it empty.'**
  String get invalidCustomerPhone;

  /// No description provided for @productNotForSale.
  ///
  /// In en, this message translates to:
  /// **'{name} is not available for sale (draft or archived).'**
  String productNotForSale(String name);

  /// No description provided for @cameraPermissionDenied.
  ///
  /// In en, this message translates to:
  /// **'Camera permission is required to scan barcodes. Grant camera access in Settings.'**
  String get cameraPermissionDenied;

  /// No description provided for @cameraUnavailable.
  ///
  /// In en, this message translates to:
  /// **'Camera is unavailable on this device.'**
  String get cameraUnavailable;

  /// No description provided for @openSettings.
  ///
  /// In en, this message translates to:
  /// **'Open Settings'**
  String get openSettings;

  /// No description provided for @loginFailed.
  ///
  /// In en, this message translates to:
  /// **'Login failed — check your details and try again.'**
  String get loginFailed;

  /// No description provided for @signInSubtitle.
  ///
  /// In en, this message translates to:
  /// **'Sign in to your shop workspace'**
  String get signInSubtitle;

  /// No description provided for @identifierLabel.
  ///
  /// In en, this message translates to:
  /// **'Phone or email'**
  String get identifierLabel;

  /// No description provided for @identifierHint.
  ///
  /// In en, this message translates to:
  /// **'03001234567 or you@shop.pk'**
  String get identifierHint;

  /// No description provided for @passwordLabel.
  ///
  /// In en, this message translates to:
  /// **'Password'**
  String get passwordLabel;

  /// No description provided for @passwordHint.
  ///
  /// In en, this message translates to:
  /// **'Your account password'**
  String get passwordHint;

  /// No description provided for @rememberMe.
  ///
  /// In en, this message translates to:
  /// **'Remember me'**
  String get rememberMe;

  /// No description provided for @forgotPassword.
  ///
  /// In en, this message translates to:
  /// **'Forgot password?'**
  String get forgotPassword;

  /// No description provided for @forgotPasswordNotice.
  ///
  /// In en, this message translates to:
  /// **'Password reset is managed by your shop administrator.'**
  String get forgotPasswordNotice;

  /// No description provided for @loginButton.
  ///
  /// In en, this message translates to:
  /// **'Login'**
  String get loginButton;

  /// No description provided for @createAccount.
  ///
  /// In en, this message translates to:
  /// **'Create account'**
  String get createAccount;

  /// No description provided for @createAccountNotice.
  ///
  /// In en, this message translates to:
  /// **'Shop onboarding happens on the ClothMarket website.'**
  String get createAccountNotice;

  /// No description provided for @emailCodeTitle.
  ///
  /// In en, this message translates to:
  /// **'Enter the code from your email'**
  String get emailCodeTitle;

  /// No description provided for @emailCodeBody.
  ///
  /// In en, this message translates to:
  /// **'We emailed a 6-digit sign-in code to {email}.'**
  String emailCodeBody(Object email);

  /// No description provided for @devCodeLabel.
  ///
  /// In en, this message translates to:
  /// **'Dev code: {code}'**
  String devCodeLabel(Object code);

  /// No description provided for @verifyButton.
  ///
  /// In en, this message translates to:
  /// **'Verify & Sign In'**
  String get verifyButton;

  /// No description provided for @backToLogin.
  ///
  /// In en, this message translates to:
  /// **'Back to login'**
  String get backToLogin;
}

class _AppLocalizationsDelegate
    extends LocalizationsDelegate<AppLocalizations> {
  const _AppLocalizationsDelegate();

  @override
  Future<AppLocalizations> load(Locale locale) {
    return SynchronousFuture<AppLocalizations>(lookupAppLocalizations(locale));
  }

  @override
  bool isSupported(Locale locale) =>
      <String>['en', 'ur'].contains(locale.languageCode);

  @override
  bool shouldReload(_AppLocalizationsDelegate old) => false;
}

AppLocalizations lookupAppLocalizations(Locale locale) {
  // Lookup logic when only language code is specified.
  switch (locale.languageCode) {
    case 'en':
      return AppLocalizationsEn();
    case 'ur':
      return AppLocalizationsUr();
  }

  throw FlutterError(
    'AppLocalizations.delegate failed to load unsupported locale "$locale". This is likely '
    'an issue with the localizations generation tool. Please file an issue '
    'on GitHub with a reproducible sample app and the gen-l10n configuration '
    'that was used.',
  );
}
