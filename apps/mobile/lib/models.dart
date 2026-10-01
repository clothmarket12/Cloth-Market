class Variant {
  Variant({
    required this.id,
    required this.sku,
    required this.pricePaisa,
    required this.stock,
    this.size,
    this.color,
  });

  factory Variant.fromJson(Map<String, dynamic> json) => Variant(
        id: json['id'] as String,
        sku: json['sku'] as String,
        pricePaisa: (json['pricePaisa'] as num).toInt(),
        stock: (json['stock'] as num).toInt(),
        size: json['size'] as String?,
        color: json['color'] as String?,
      );

  final String id;
  final String sku;
  final int pricePaisa;
  final int stock;
  final String? size;
  final String? color;

  String get label => [size, color].whereType<String>().join(' · ');
}

class Product {
  Product({required this.id, required this.name, required this.variants});

  factory Product.fromJson(Map<String, dynamic> json) => Product(
        id: json['id'] as String,
        name: json['name'] as String,
        variants: (json['variants'] as List<dynamic>)
            .map((v) => Variant.fromJson(v as Map<String, dynamic>))
            .toList(),
      );

  final String id;
  final String name;
  final List<Variant> variants;
}

class CartLine {
  CartLine({
    required this.variantId,
    required this.name,
    required this.sku,
    required this.qty,
    required this.unitPricePaisa,
  });

  final String variantId;
  final String name;
  final String sku;
  int qty;
  final int unitPricePaisa;

  int get totalPaisa => unitPricePaisa * qty;
}

class Order {
  Order({
    required this.id,
    required this.number,
    required this.status,
    required this.totalPaisa,
    required this.paidPaisa,
    required this.source,
  });

  factory Order.fromJson(Map<String, dynamic> json) => Order(
        id: json['id'] as String,
        number: json['number'] as String,
        status: json['status'] as String,
        totalPaisa: (json['totalPaisa'] as num).toInt(),
        paidPaisa: (json['paidPaisa'] as num).toInt(),
        source: json['source'] as String,
      );

  final String id;
  final String number;
  final String status;
  final int totalPaisa;
  final int paidPaisa;
  final String source;
}
