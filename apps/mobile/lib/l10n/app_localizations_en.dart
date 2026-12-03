// ignore: unused_import
import 'package:intl/intl.dart' as intl;

import 'app_localizations.dart';

// ignore_for_file: type=lint

/// The translations for English (`en`).
class AppLocalizationsEn extends AppLocalizations {
  AppLocalizationsEn([String locale = 'en']) : super(locale);

  @override
  String get appTitle => 'ClothMarket POS';

  @override
  String get devLoginSubtitle => 'Staff OTP Sign-In & Dev Connection';

  @override
  String get apiBaseUrl => 'API base URL';

  @override
  String get devBaseUrlHelp =>
      'Emulator: 10.0.2.2 · iOS sim: localhost · Device: PC LAN IP';

  @override
  String get devBaseUrlHelpRelease =>
      'Emulator: 10.0.2.2 · iOS sim: localhost · Self-hosted: use https';

  @override
  String get chipEmulator => 'Emulator';

  @override
  String get chipUsbAdbReverse => 'USB (adb reverse)';

  @override
  String chipLan(String ip) {
    return 'LAN $ip';
  }

  @override
  String get phoneNumber => 'Phone number';

  @override
  String get sendOtp => 'Send OTP';

  @override
  String get sixDigitOtp => '6-digit OTP';

  @override
  String get twoFaCode => '2FA code (if enabled)';

  @override
  String get verifyOtpSignIn => 'Verify OTP & Sign In';

  @override
  String get tenantIdDev => 'Tenant ID (dev)';

  @override
  String get userIdDev => 'User ID (dev)';

  @override
  String get continueAction => 'Continue';

  @override
  String get otpSent => 'OTP sent';

  @override
  String otpSentDevCode(String code) {
    return 'OTP sent (dev code: $code)';
  }

  @override
  String get languageLabel => 'Language';

  @override
  String get languageEnglish => 'EN';

  @override
  String get languageUrdu => 'اردو';

  @override
  String get tabPos => 'POS';

  @override
  String get tabInventory => 'Inventory';

  @override
  String get tabOrders => 'Orders';

  @override
  String get tabReturns => 'Returns';

  @override
  String get tabToday => 'Today';

  @override
  String get scanAndSell => 'Scan & Sell';

  @override
  String get scanBarcode => 'Scan barcode';

  @override
  String get sessionExpiredNotice =>
      'Your session has expired. Please sign in again.';

  @override
  String get signOutSwitchShop => 'Sign out / Switch shop';

  @override
  String offlineSalesNeedAttention(int failed, int pending) {
    return '$failed offline sale(s) need attention ($pending pending) — Tap to review';
  }

  @override
  String offlineSalesQueued(int count) {
    return '$count offline sale(s) queued — Tap to review or sync';
  }

  @override
  String get review => 'Review';

  @override
  String get searchNameOrSku => 'Search name or SKU';

  @override
  String get searchHint => 'e.g. kameez or SKU';

  @override
  String get search => 'Search';

  @override
  String get add => 'Add';

  @override
  String variantOption(String label, String price, int stock) {
    return '$label — $price ($stock)';
  }

  @override
  String get cart => 'Cart';

  @override
  String cartLineTitle(String name, String sku) {
    return '$name · $sku';
  }

  @override
  String stockLimitMessage(int stock, String sku) {
    return 'Only $stock unit(s) of $sku in stock.';
  }

  @override
  String unknownBarcode(String code) {
    return 'Unknown barcode $code — create a product first.';
  }

  @override
  String subtotal(String amount) {
    return 'Subtotal: $amount';
  }

  @override
  String taxGst(String amount) {
    return 'Tax (GST): $amount';
  }

  @override
  String taxGstRate(String rate, String amount) {
    return 'Tax ($rate% GST): $amount';
  }

  @override
  String get discount => 'Discount';

  @override
  String get percent => 'Percent';

  @override
  String get rupees => 'Rupees';

  @override
  String get value => 'Value';

  @override
  String discountLine(String amount) {
    return 'Discount: −$amount';
  }

  @override
  String get customerPhoneOptional => 'Customer phone (optional)';

  @override
  String get cashReceived => 'Cash received';

  @override
  String get exact => 'Exact';

  @override
  String get receivedRs => 'Received (Rs)';

  @override
  String changeLabel(String amount) {
    return 'Change $amount';
  }

  @override
  String chargeTotal(String total) {
    return 'Charge $total';
  }

  @override
  String get saleComplete => 'Sale complete';

  @override
  String saleCompleteBody(
    String order,
    String invoice,
    String total,
    String change,
  ) {
    return 'Order $order\nInvoice $invoice\nTotal $total\nChange $change';
  }

  @override
  String saleTotalMismatch(String committed, String expected) {
    return 'Warning: the server recorded this sale at $committed, but the cash received totals $expected. Check the change given and the shop tax/discount settings.';
  }

  @override
  String get newSale => 'New sale';

  @override
  String get offlineSaleSaved =>
      'No connection — sale saved offline. It will sync automatically.';

  @override
  String get managerPinRequired => 'Manager PIN required';

  @override
  String get managerPinRequiredBody =>
      'Discounts above 20% require a 4–6 digit Manager PIN (default dev PIN: 1234).';

  @override
  String get managerPinPromptLabel => 'Manager PIN (4-6 digits)';

  @override
  String get managerPhone => 'Manager phone';

  @override
  String get cancel => 'Cancel';

  @override
  String get verify => 'Verify';

  @override
  String offlineCatalog(int count) {
    return 'Offline mode — showing cached catalog ($count item(s))';
  }

  @override
  String get ordersSearchHint => 'Search order # or phone';

  @override
  String get filterAll => 'All';

  @override
  String get statusPending => 'Pending';

  @override
  String get statusApproved => 'Approved';

  @override
  String get statusConfirmed => 'Confirmed';

  @override
  String get statusProcessing => 'Processing';

  @override
  String get statusShipped => 'Shipped';

  @override
  String get statusDelivered => 'Delivered';

  @override
  String get statusReturned => 'Returned';

  @override
  String get statusRefunded => 'Refunded';

  @override
  String get statusCancelled => 'Cancelled';

  @override
  String get statusRejected => 'Rejected';

  @override
  String fulfillTitle(String number) {
    return 'Fulfill $number';
  }

  @override
  String get courierLabel => 'Courier (e.g. TCS, Leopards, Self)';

  @override
  String get trackingNumber => 'Tracking number';

  @override
  String get dispatch => 'Dispatch';

  @override
  String codDeliveryTitle(String number) {
    return 'COD Delivery · $number';
  }

  @override
  String cashCollectedLabel(String max) {
    return 'Cash collected (Rs, max $max)';
  }

  @override
  String get confirm => 'Confirm';

  @override
  String pickupOtpTitle(String number) {
    return 'Pickup OTP · $number';
  }

  @override
  String pickupCodeMessage(String code) {
    return 'Customer / Courier Pickup Code: $code';
  }

  @override
  String verifyPickupTitle(String number) {
    return 'Verify Pickup · $number';
  }

  @override
  String get enterPickupOtp => 'Enter 4-digit Pickup OTP';

  @override
  String get close => 'Close';

  @override
  String get noOrders => 'No orders yet';

  @override
  String orderNumberStatus(String number, String status) {
    return '$number · $status';
  }

  @override
  String orderSourcePrice(String source, String price) {
    return '$source · $price';
  }

  @override
  String get pickupOtp => 'Pickup OTP';

  @override
  String get verifyPickup => 'Verify Pickup';

  @override
  String get ship => 'Ship';

  @override
  String get markDelivered => 'Mark Delivered';

  @override
  String get previous => 'Previous';

  @override
  String get next => 'Next';

  @override
  String pageInfo(int page, int total) {
    return 'Page $page ($total orders)';
  }

  @override
  String stockPageInfo(int page, int total) {
    return 'Page $page ($total products)';
  }

  @override
  String get returnRequests => 'Return Requests';

  @override
  String get posReturnTooltip => 'In-Store POS Return';

  @override
  String get refresh => 'Refresh';

  @override
  String get returnsSearchHint => 'Search by Order #, SKU, Item, Phone...';

  @override
  String get retry => 'Retry';

  @override
  String get noReturnRequests => 'No return requests found.';

  @override
  String get posReturn => 'POS Return';

  @override
  String get returnRequestFallback => 'Return Request';

  @override
  String skuLine(String sku) {
    return 'SKU: $sku';
  }

  @override
  String orderCustomerLine(String order, String phone) {
    return 'Order: $order · Customer: $phone';
  }

  @override
  String qtyLine(int qty) {
    return 'Qty: $qty';
  }

  @override
  String reasonLine(String reason) {
    return 'Reason: $reason';
  }

  @override
  String resolutionLine(String resolution) {
    return 'Resolution: $resolution';
  }

  @override
  String createdLine(String date) {
    return 'Created: $date';
  }

  @override
  String get refund => 'Refund';

  @override
  String get restockAndRefund => 'Restock & Refund';

  @override
  String get replace => 'Replace';

  @override
  String get reject => 'Reject';

  @override
  String get rejectReturnTitle => 'Reject Return Request';

  @override
  String itemLine(String name, String sku) {
    return 'Item: $name ($sku)';
  }

  @override
  String get rejectionNote => 'Rejection reason / note';

  @override
  String get rejectionHint =>
      'e.g. Return window expired, item damaged by customer';

  @override
  String get posReturnDialogTitle => 'In-Store POS Return';

  @override
  String get posReturnDescription =>
      'Process an immediate customer return against an existing invoice.';

  @override
  String get invoiceNumberOrId => 'Invoice # or ID';

  @override
  String get invoiceHint => 'e.g. INV-2026-000001';

  @override
  String get variantId => 'Variant ID';

  @override
  String get variantIdHint => 'UUID of returned variant';

  @override
  String get quantity => 'Quantity';

  @override
  String get cash => 'Cash';

  @override
  String get original => 'Original';

  @override
  String get reasonLabel => 'Reason';

  @override
  String get processReturn => 'Process Return';

  @override
  String get fillPosReturnFields =>
      'Please fill invoice, variant ID, and valid qty.';

  @override
  String get returnRejected => 'Return request rejected.';

  @override
  String get returnApproved => 'Return request approved successfully.';

  @override
  String get returnAlreadyResolved =>
      'This return request was already resolved.';

  @override
  String get managerAuthorization => 'Manager Authorization';

  @override
  String get returnsElevationReason =>
      'Resolving return requests requires Manager PIN elevation.';

  @override
  String get posReturnElevationReason =>
      'POS Returns require Manager PIN elevation.';

  @override
  String get codDeliveredElevationReason =>
      'Recording COD cash collection requires Manager PIN elevation.';

  @override
  String get paidCancelElevationReason =>
      'Cancelling a paid order reverses the sale and refunds the payment. Manager authorization is required.';

  @override
  String get posReturnSuccess => 'POS Return processed successfully.';

  @override
  String get posReturnKeyConflict =>
      'A previous submission of this return has different details. Record it as a new return?';

  @override
  String get receipt => 'Receipt';

  @override
  String receiptError(String error) {
    return 'Could not load receipt: $error';
  }

  @override
  String get receiptShareUnavailable =>
      'No app is available to open the receipt.';

  @override
  String get voidInvoiceTooltip => 'Void an invoice';

  @override
  String get voidInvoiceDialogTitle => 'Void invoice';

  @override
  String get voidInvoiceAction => 'Void invoice';

  @override
  String get voidInvoiceDescription =>
      'Voiding an invoice reverses the sale, restocks items and refunds the payment.';

  @override
  String get voidInvoiceNumberRequired => 'Please enter the invoice number.';

  @override
  String get voidInvoiceReasonDefault => 'Counter void';

  @override
  String voidInvoiceElevationReason(String invoice) {
    return 'Voiding invoice $invoice reverses the sale, restocks items and refunds the payment. Manager authorization is required.';
  }

  @override
  String get invoiceVoided => 'Invoice voided.';

  @override
  String get inventoryAndStock => 'Inventory & Stock';

  @override
  String get stockSearchHint => 'Search product, SKU, or barcode...';

  @override
  String get allItems => 'All Items';

  @override
  String get lowStockOnly => 'Low Stock Only';

  @override
  String get noLowStock => 'No products are currently low on stock.';

  @override
  String get allStatuses => 'All';

  @override
  String get statusActive => 'Active';

  @override
  String get statusDraft => 'Draft';

  @override
  String get statusArchived => 'Archived';

  @override
  String get noProducts => 'No products found.';

  @override
  String inStock(int count) {
    return '$count in stock';
  }

  @override
  String get outOfStock => 'Out of stock';

  @override
  String stockNegative(int count) {
    return '$count (Negative)';
  }

  @override
  String stockLeftLow(int count) {
    return '$count left (Low)';
  }

  @override
  String thresholdLine(int threshold) {
    return 'Threshold: $threshold';
  }

  @override
  String get adjust => 'Adjust';

  @override
  String adjustStockTitle(String sku) {
    return 'Adjust Stock: $sku';
  }

  @override
  String currentStockLine(int count) {
    return 'Current Stock: $count';
  }

  @override
  String get quickPresets => 'Quick Presets:';

  @override
  String get adjustmentDelta => 'Adjustment Delta (+ / -)';

  @override
  String get deltaHint => 'e.g. 5 or -2';

  @override
  String get reasonCountAdjustment => 'Inventory Count / Audit';

  @override
  String get reasonReceived => 'Shipment Received';

  @override
  String get reasonDamaged => 'Damaged / Written-off';

  @override
  String get reasonSale => 'Manual POS Sale Adjustment';

  @override
  String get reasonReturn => 'Customer Return Restock';

  @override
  String get noteOptional => 'Note (optional)';

  @override
  String get noteHint => 'e.g. Box damaged in storage';

  @override
  String projectedStock(int current, int projected) {
    return 'Projected Stock: $current → $projected';
  }

  @override
  String get negativeStockWarning =>
      '⚠️ Negative stock adjustment requires Manager PIN elevation.';

  @override
  String get apply => 'Apply';

  @override
  String negativeStockElevationReason(String sku, int projected) {
    return 'Allowing negative stock ($sku: $projected) requires Manager PIN.';
  }

  @override
  String get adjustNegativeReason =>
      'Adjusting negative stock requires Manager PIN.';

  @override
  String stockAdjusted(String sku, int delta, int newStock) {
    return '$sku: Stock adjusted by $delta (New stock: $newStock)';
  }

  @override
  String get salesToday => 'Sales today';

  @override
  String get avgOrder => 'Avg order';

  @override
  String get lowStock => 'Low stock';

  @override
  String get refunds => 'Refunds';

  @override
  String get paymentMix => 'Payment mix';

  @override
  String get noPayments => 'No payments yet';

  @override
  String get lowStockAlerts => 'Low-stock alerts';

  @override
  String stockLeftMin(int stock, int threshold) {
    return '$stock left (min $threshold)';
  }

  @override
  String get managerPinLabel => 'Manager PIN (4–6 digits)';

  @override
  String get managerPhoneLabel => 'Manager Phone';

  @override
  String get authorize => 'Authorize';

  @override
  String get pleaseEnterManagerPhone => 'Please enter manager phone number.';

  @override
  String get pinLengthError => 'Manager PIN must be 4 to 6 digits.';

  @override
  String get invalidPin => 'Invalid PIN or unauthorized role.';

  @override
  String get physicalInventoryReconciliation =>
      'Physical Inventory Reconciliation';

  @override
  String reconcileElevationReason(String id) {
    return 'Customer took items while offline. Enter Manager PIN to adjust inventory and sync sale $id.';
  }

  @override
  String reconciliationNote(String id) {
    return 'Reconciliation for offline sale $id';
  }

  @override
  String get inventoryReconciled =>
      'Inventory reconciled. Sale synced successfully.';

  @override
  String reconciliationFailed(String error) {
    return 'Reconciliation failed: $error';
  }

  @override
  String reconcileAdjustmentFailed(String skus) {
    return 'Stock adjustment failed for: $skus. Sale was not synced.';
  }

  @override
  String get reconcileStillQueued =>
      'Inventory reconciled, but the device is still offline. The sale will sync automatically when reconnected.';

  @override
  String get reverifyPinAction => 'Re-verify PIN';

  @override
  String get reverifyPinTitle => 'Re-verify Manager PIN';

  @override
  String reverifyPinReason(String id) {
    return 'The previous PIN approval for sale $id was single-use and cannot be replayed. Enter Manager PIN to authorize this sale again.';
  }

  @override
  String get reverifyPinSynced => 'PIN re-verified. Sale synced successfully.';

  @override
  String get reverifyPinStillQueued =>
      'PIN re-verified, but the sale is still queued. Review the updated conflict.';

  @override
  String get modifyItemsTitle => 'Modify Items for Sale';

  @override
  String get modifyItemsDescription =>
      'Remove or reduce quantity of conflicting items to resolve sync error.';

  @override
  String get item => 'Item';

  @override
  String get originalPaid => 'Original Paid:';

  @override
  String get newTotal => 'New Total:';

  @override
  String refundCashToCustomer(String amount) {
    return 'Refund $amount cash to customer.';
  }

  @override
  String get saveAndResync => 'Save & Resync';

  @override
  String get itemsModified => 'Sale items modified and re-queued for sync.';

  @override
  String get saleAlreadySyncedError =>
      'This sale has already synced — review it on the server before refunding.';

  @override
  String get collectAdditionalCash =>
      'The new total exceeds the cash collected. Collect the additional cash before saving.';

  @override
  String get customerPaidDifference => 'Customer paid the difference';

  @override
  String offlineQueueCorrupt(int count) {
    return 'Some queued sales could not be read. $count row(s) were set aside for review.';
  }

  @override
  String get discardReasonCancelled => 'Customer cancelled / returned goods';

  @override
  String get discardReasonDuplicate => 'Duplicate offline entry';

  @override
  String get discardReasonTraining => 'Training / test transaction';

  @override
  String get discardReasonManager => 'Manager authorized write-off';

  @override
  String get auditedDiscard => 'Audited Discard';

  @override
  String cashRecorded(String amount) {
    return '⚠️ Cash Recorded: $amount';
  }

  @override
  String get discardWarning =>
      'Discarding will remove this offline sale from the register queue without recording an invoice in sales reports.';

  @override
  String get auditReason => 'Audit Reason';

  @override
  String get additionalNotes => 'Additional Notes';

  @override
  String get confirmDiscard => 'Confirm Discard';

  @override
  String saleDiscarded(String reason) {
    return 'Offline sale discarded. Reason: $reason';
  }

  @override
  String get offlineSalesQueue => 'Offline Sales Queue';

  @override
  String get allSynced => 'All offline transactions have synced successfully.';

  @override
  String deadLetterConflict(int count) {
    return 'Dead-Letter Conflict ($count)';
  }

  @override
  String queuedOfflineSales(int count) {
    return 'Queued Offline Sales ($count)';
  }

  @override
  String conflictLabel(String type) {
    return 'Conflict: $type';
  }

  @override
  String get checkoutRejectedFallback =>
      'Checkout rejected by backend during offline replay.';

  @override
  String saleIdLine(String id) {
    return 'Sale ID: $id';
  }

  @override
  String cashLine(String amount) {
    return 'Cash: $amount';
  }

  @override
  String get saleItems => 'Sale Items:';

  @override
  String qtyNameSku(int qty, String name, String sku) {
    return '${qty}x $name ($sku)';
  }

  @override
  String get resolutionActions => 'Resolution Actions:';

  @override
  String get reconcileStockSync => 'Reconcile Stock & Sync (Recommended)';

  @override
  String get modifyItems => 'Modify Items';

  @override
  String get discardSale => 'Discard Sale';

  @override
  String pendingSaleLine(int items, String amount) {
    return '$items item(s) · Total: $amount';
  }

  @override
  String queuedAt(String createdAt) {
    return 'Queued $createdAt';
  }

  @override
  String get syncAll => 'Sync All';

  @override
  String get notifTitle => 'Notifications';

  @override
  String get notifEmpty => 'No notifications yet.';

  @override
  String get notifMarkAllRead => 'Mark all as read';

  @override
  String get notifLoadError =>
      'Couldn\'t load notifications. Check your connection.';

  @override
  String get notifTimeNow => 'just now';

  @override
  String notifTimeMin(String m) {
    return '${m}m';
  }

  @override
  String notifTimeHour(String h) {
    return '${h}h';
  }

  @override
  String notifTimeDay(String d) {
    return '${d}d';
  }

  @override
  String get notifBellTooltip => 'Notifications';

  @override
  String notifUnreadBadge(String count) {
    return '$count unread notifications';
  }

  @override
  String notifSaleCompleted(String order, String total) {
    return 'Sale $order completed — $total.';
  }

  @override
  String notifOrderPlaced(String order, String total) {
    return 'Order $order placed — total $total.';
  }

  @override
  String notifOrderShipped(String order, String tracking) {
    return 'Order $order is on its way. Tracking: $tracking';
  }

  @override
  String notifOrderDelivered(String order, String shop) {
    return 'Order $order delivered — thanks for shopping with $shop!';
  }

  @override
  String notifOrderCancelled(String order) {
    return 'Order $order was cancelled.';
  }

  @override
  String notifReturnApproved(String order, String resolution) {
    return 'Return for order $order approved — $resolution.';
  }

  @override
  String notifReturnRejected(String order, String reason) {
    return 'Return for order $order declined. $reason';
  }

  @override
  String notifSubscriptionActivated(String plan, String until) {
    return '$plan plan active until $until.';
  }

  @override
  String notifSubscriptionCancelled(String plan) {
    return '$plan subscription was cancelled.';
  }

  @override
  String notifLowStock(String sku, String stock) {
    return 'Low stock: $sku — only $stock left.';
  }

  @override
  String notifPickupCodeIssued(String order, String shop, String code) {
    return 'Pickup code for order $order at $shop: $code';
  }

  @override
  String minutesAgo(int n) {
    return '$n min ago';
  }

  @override
  String hoursAgo(int n) {
    return '$n hr ago';
  }

  @override
  String daysAgo(int n) {
    return '$n d ago';
  }

  @override
  String offlineCacheBanner(String when) {
    return 'Offline — showing saved catalog from $when';
  }

  @override
  String get sourcePos => 'POS';

  @override
  String get sourceStorefront => 'Online store';

  @override
  String get sourceMarketplace => 'Marketplace';

  @override
  String get resolutionRefund => 'Refund';

  @override
  String get resolutionReplace => 'Replacement';

  @override
  String get conflictStockInsufficient => 'Stock insufficient';

  @override
  String get conflictPinRequired => 'Manager PIN required';

  @override
  String get conflictProductUnavailable => 'Product unavailable';

  @override
  String get conflictServerError => 'Server error';

  @override
  String get conflictUnknown => 'Unknown conflict';

  @override
  String get conflictPriceChanged => 'Price changed';

  @override
  String get priceChangedExplanation =>
      'The server committed this sale at a total different from the cash collected. Review the received amount and reconcile or discard this queue entry.';

  @override
  String get couldNotLoad =>
      'Couldn\'t load this screen. Check your connection.';

  @override
  String get decreaseQuantity => 'Decrease quantity';

  @override
  String get increaseQuantity => 'Increase quantity';

  @override
  String get removeItem => 'Remove item';

  @override
  String get clearSearch => 'Clear search';

  @override
  String get retrySync => 'Retry sync';

  @override
  String get pendingSalesLogoutTitle => 'Unsynced sales for this shop';

  @override
  String pendingSalesLogoutBody(int count) {
    return '$count offline sale(s) for this shop are not synced yet. They will NOT sync while signed in to another shop.';
  }

  @override
  String sessionExpiredPendingSales(int count) {
    return '$count unsynced sale(s) are waiting in this shop. Sign in to the SAME shop so they can sync.';
  }

  @override
  String get signOutAnyway => 'Sign out anyway';

  @override
  String get secureStorageWarning =>
      'Secure storage is unavailable on this device — your session is not saved and you may need to sign in again after a restart.';

  @override
  String get cleartextBlocked =>
      'Plain-HTTP connection blocked. Use an https address, or a localhost / private LAN server address.';

  @override
  String get invalidCustomerPhone =>
      'Customer phone is invalid — use a 10–15 digit number or leave it empty.';

  @override
  String productNotForSale(String name) {
    return '$name is not available for sale (draft or archived).';
  }

  @override
  String get cameraPermissionDenied =>
      'Camera permission is required to scan barcodes. Grant camera access in Settings.';

  @override
  String get cameraUnavailable => 'Camera is unavailable on this device.';

  @override
  String get openSettings => 'Open Settings';

  @override
  String get loginFailed => 'Login failed — check your details and try again.';

  @override
  String get signInSubtitle => 'Sign in to your shop workspace';

  @override
  String get identifierLabel => 'Phone or email';

  @override
  String get identifierHint => '03001234567 or you@shop.pk';

  @override
  String get passwordLabel => 'Password';

  @override
  String get passwordHint => 'Your account password';

  @override
  String get rememberMe => 'Remember me';

  @override
  String get forgotPassword => 'Forgot password?';

  @override
  String get forgotPasswordNotice =>
      'Password reset is managed by your shop administrator.';

  @override
  String get loginButton => 'Login';

  @override
  String get createAccount => 'Create account';

  @override
  String get createAccountNotice =>
      'Shop onboarding happens on the ClothMarket website.';

  @override
  String get emailCodeTitle => 'Enter the code from your email';

  @override
  String emailCodeBody(Object email) {
    return 'We emailed a 6-digit sign-in code to $email.';
  }

  @override
  String devCodeLabel(Object code) {
    return 'Dev code: $code';
  }

  @override
  String get verifyButton => 'Verify & Sign In';

  @override
  String get backToLogin => 'Back to login';
}
