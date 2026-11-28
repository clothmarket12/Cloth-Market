import 'tax.dart';

class Variant {
  Variant({
    required this.id,
    required this.sku,
    required this.pricePaisa,
    required this.stock,
    this.size,
    this.color,
    this.barcode,
    this.lowStockThreshold = 0,
  });

  factory Variant.fromJson(Map<String, dynamic> json) => Variant(
        id: json['id'] as String,
        sku: json['sku'] as String,
        pricePaisa: (json['pricePaisa'] as num).toInt(),
        stock: (json['stock'] as num).toInt(),
        size: json['size'] as String?,
        color: json['color'] as String?,
        barcode: json['barcode'] as String?,
        lowStockThreshold: (json['lowStockThreshold'] as num?)?.toInt() ?? 0,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'sku': sku,
        'pricePaisa': pricePaisa,
        'stock': stock,
        'size': size,
        'color': color,
        'barcode': barcode,
        'lowStockThreshold': lowStockThreshold,
      };

  final String id;
  final String sku;
  final int pricePaisa;
  final int stock;
  final String? size;
  final String? color;
  final String? barcode;
  final int lowStockThreshold;

  String get label => [size, color].whereType<String>().join(' · ');
  bool get isLowStock => lowStockThreshold > 0 && stock <= lowStockThreshold;
}

class Product {
  Product({
    required this.id,
    required this.name,
    required this.variants,
    this.taxClass = 'std',
    this.brand,
    this.status = 'active',
  });

  factory Product.fromJson(Map<String, dynamic> json) => Product(
        id: json['id'] as String,
        name: json['name'] as String,
        taxClass: (json['taxClass'] as String?) ?? 'std',
        brand: json['brand'] as String?,
        status: (json['status'] as String?) ?? 'active',
        variants: (json['variants'] as List<dynamic>)
            .map((v) => Variant.fromJson(Map<String, dynamic>.from(v as Map)))
            .toList(),
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'taxClass': taxClass,
        'brand': brand,
        'status': status,
        'variants': variants.map((v) => v.toJson()).toList(),
      };

  final String id;
  final String name;
  final String taxClass;
  final String? brand;
  final String status;
  final List<Variant> variants;

  int get totalStock => variants.fold<int>(0, (sum, v) => sum + v.stock);
  bool get hasLowStock => variants.any((v) => v.isLowStock);
}

class ReturnRequest {
  ReturnRequest({
    required this.id,
    this.orderId,
    this.orderItemId,
    required this.customerPhone,
    required this.reason,
    this.requestedQty = 1,
    required this.status,
    this.resolution,
    required this.createdAt,
    this.orderNumber = '',
    this.itemName = '',
    this.sku = '',
    this.items = const [],
  });

  factory ReturnRequest.fromJson(Map<String, dynamic> json) {
    final orderId = (json['order_id'] ?? json['orderId']) as String?;
    final orderItemId = (json['order_item_id'] ?? json['orderItemId']) as String?;
    final customerPhone = (json['customer_phone'] ?? json['customerPhone'] ?? '') as String;
    final reason = (json['reason'] ?? '') as String;
    final requestedQty = ((json['requested_qty'] ?? json['requestedQty'] ?? 1) as num).toInt();
    final status = (json['status'] ?? 'pending') as String;
    final resolution = json['resolution'] as String?;
    final createdAt = (json['created_at'] ?? json['createdAt'] ?? '') as String;
    final orderNumber = (json['order_number'] ?? json['orderNumber'] ?? '') as String;
    final itemName = (json['item_name'] ?? json['itemName'] ?? '') as String;
    final sku = (json['sku'] ?? '') as String;
    final items = json['items'] != null
        ? (json['items'] as List<dynamic>)
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList()
        : <Map<String, dynamic>>[
            {
              'orderItemId': orderItemId,
              'name': itemName,
              'sku': sku,
              'qty': requestedQty,
            }
          ];

    return ReturnRequest(
      id: json['id'] as String,
      orderId: orderId,
      orderItemId: orderItemId,
      customerPhone: customerPhone,
      reason: reason,
      requestedQty: requestedQty,
      status: status,
      resolution: resolution,
      createdAt: createdAt,
      orderNumber: orderNumber,
      itemName: itemName,
      sku: sku,
      items: items,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'order_id': orderId,
        'order_item_id': orderItemId,
        'customer_phone': customerPhone,
        'reason': reason,
        'requested_qty': requestedQty,
        'status': status,
        'resolution': resolution,
        'created_at': createdAt,
        'order_number': orderNumber,
        'item_name': itemName,
        'sku': sku,
        'items': items,
      };

  final String id;
  final String? orderId;
  final String? orderItemId;
  final String customerPhone;
  final String reason;
  final int requestedQty;
  final String status; // 'pending' | 'approved' | 'rejected'
  final String? resolution; // 'refund' | 'replace'
  final String createdAt;
  final String orderNumber;
  final String itemName;
  final String sku;
  final List<Map<String, dynamic>> items;
}

class CartLine {
  CartLine({
    required this.productId,
    required this.variantId,
    required this.name,
    required this.sku,
    required this.qty,
    required this.unitPricePaisa,
    this.taxClass = 'std',
    this.maxStock,
  });

  final String productId;
  final String variantId;
  final String name;
  final String sku;
  int qty;
  final int unitPricePaisa;
  final String taxClass;
  final int? maxStock;

  int get totalPaisa => unitPricePaisa * qty;

  /// The no-discount gross tax at the shared default rate (kept as the legacy
  /// convenience — widget_test.dart F-03 relies on it; the discount-aware
  /// POS preview is [posNetTaxPaisa]).
  int get taxPaisa => taxClass == 'std' ? ((totalPaisa * 1700) / 10000).round() : 0;

  /// cs-01: tax at the tenant's configured rate (falls back to the shared
  /// defaults when [classes] is null/empty) — mirrors PosService.totals
  /// rounding (BigInt half-up).
  int taxPaisaWith(List<TaxClassConfig>? classes) =>
      lineTaxPaisa(totalPaisa, resolveTaxRateBps(taxClass, classes));
}

/// cs-02: POS cart tax on DISCOUNTED net line amounts, mirroring
/// packages/shared/src/tax.ts (Hamilton largest-remainder proration, half-up
/// per-line rounding via BigInt) at the tenant's configured rates
/// ([classes]; cs-01). [CartLine.taxPaisa] remains the no-discount gross
/// tax; this is its discount-aware counterpart.
int posNetTaxPaisa(List<CartLine> lines, int discountPaisa,
    [List<TaxClassConfig>? classes]) {
  final grosses = [for (final l in lines) l.totalPaisa];
  final sub = grosses.fold(0, (a, b) => a + b);
  if (sub <= 0) return 0;
  final lineDisc = <int>[];
  if (discountPaisa >= sub) {
    lineDisc.addAll(grosses);
  } else if (discountPaisa <= 0) {
    lineDisc.addAll(List<int>.filled(grosses.length, 0));
  } else {
    final subBi = BigInt.from(sub);
    final discBi = BigInt.from(discountPaisa);
    final rems = <int>[for (final g in grosses) ((BigInt.from(g) * discBi) % subBi).toInt()];
    var baseSum = 0;
    for (final g in grosses) {
      final b = ((BigInt.from(g) * discBi) ~/ subBi).toInt();
      lineDisc.add(b);
      baseSum += b;
    }
    final leftover = discountPaisa - baseSum;
    final order = List<int>.generate(grosses.length, (i) => i)
      ..sort((a, b) => rems[b] != rems[a] ? rems[b].compareTo(rems[a]) : a.compareTo(b));
    for (var k = 0; k < leftover && k < order.length; k += 1) {
      lineDisc[order[k]] += 1;
    }
  }
  var tax = 0;
  for (var i = 0; i < lines.length; i += 1) {
    final rate = resolveTaxRateBps(lines[i].taxClass, classes);
    if (rate <= 0) continue;
    tax += lineTaxPaisa(grosses[i] - lineDisc[i], rate);
  }
  return tax;
}

class Order {
  Order({
    required this.id,
    required this.number,
    required this.status,
    required this.totalPaisa,
    required this.paidPaisa,
    required this.source,
    this.codFlag = false,
  });

  factory Order.fromJson(Map<String, dynamic> json) => Order(
        id: json['id'] as String,
        number: json['number'] as String,
        status: json['status'] as String,
        totalPaisa: (json['totalPaisa'] as num).toInt(),
        paidPaisa: (json['paidPaisa'] as num).toInt(),
        source: json['source'] as String,
        codFlag: (json['codFlag'] as bool?) ?? false,
      );

  final String id;
  final String number;
  final String status;
  final int totalPaisa;
  final int paidPaisa;
  final String source;
  final bool codFlag;
}
