import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/models.dart';
import 'package:clothmarket_mobile/offline_queue.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('ReturnRequest Model', () {
    test('ReturnRequest serializes and deserializes correctly', () {
      final json = {
        'id': 'ret-101',
        'order_id': 'ord-202',
        'order_item_id': 'item-303',
        'customer_phone': '+923001234567',
        'reason': 'Wrong size delivered',
        'requested_qty': 2,
        'status': 'pending',
        'resolution': null,
        'created_at': '2026-11-15T18:30:00Z',
        'order_number': 'ORD-2026-00042',
        'item_name': 'Embroidered Kurta',
        'sku': 'KUR-M',
      };

      final req = ReturnRequest.fromJson(json);
      expect(req.id, 'ret-101');
      expect(req.orderId, 'ord-202');
      expect(req.orderItemId, 'item-303');
      expect(req.customerPhone, '+923001234567');
      expect(req.reason, 'Wrong size delivered');
      expect(req.requestedQty, 2);
      expect(req.status, 'pending');
      expect(req.resolution, isNull);
      expect(req.orderNumber, 'ORD-2026-00042');
      expect(req.itemName, 'Embroidered Kurta');
      expect(req.sku, 'KUR-M');
      expect(req.items.length, 1);
      expect(req.items.first['name'], 'Embroidered Kurta');

      final roundTrip = req.toJson();
      expect(roundTrip['id'], 'ret-101');
      expect(roundTrip['customer_phone'], '+923001234567');
      expect(roundTrip['requested_qty'], 2);
    });

    test('ReturnRequest handles camelCase keys and custom items list', () {
      final json = {
        'id': 'ret-102',
        'orderId': 'ord-203',
        'orderItemId': 'item-304',
        'customerPhone': '+923009876543',
        'reason': 'Damaged fabric',
        'requestedQty': 1,
        'status': 'approved',
        'resolution': 'refund',
        'createdAt': '2026-11-15T19:00:00Z',
        'orderNumber': 'ORD-2026-00043',
        'itemName': 'Silk Dupatta',
        'sku': 'DUP-01',
        'items': [
          {'variantId': 'v-1', 'name': 'Silk Dupatta', 'qty': 1, 'unitPricePaisa': 120000}
        ],
      };

      final req = ReturnRequest.fromJson(json);
      expect(req.status, 'approved');
      expect(req.resolution, 'refund');
      expect(req.items.length, 1);
      expect(req.items.first['variantId'], 'v-1');
    });
  });

  group('Variant and Product Low Stock Calculations', () {
    test('Variant.isLowStock evaluates correctly', () {
      final normal = Variant(
        id: 'v1',
        sku: 'KUR-S',
        pricePaisa: 250000,
        stock: 10,
        lowStockThreshold: 5,
      );
      expect(normal.isLowStock, isFalse);

      final low = Variant(
        id: 'v2',
        sku: 'KUR-M',
        pricePaisa: 250000,
        stock: 4,
        lowStockThreshold: 5,
      );
      expect(low.isLowStock, isTrue);

      final zeroThreshold = Variant(
        id: 'v3',
        sku: 'KUR-L',
        pricePaisa: 250000,
        stock: 0,
        lowStockThreshold: 0,
      );
      expect(zeroThreshold.isLowStock, isFalse);

      final boundary = Variant(
        id: 'v4',
        sku: 'KUR-XL',
        pricePaisa: 250000,
        stock: 5,
        lowStockThreshold: 5,
      );
      expect(boundary.isLowStock, isTrue);
    });

    test('Product.hasLowStock and totalStock evaluate correctly', () {
      final product = Product(
        id: 'p1',
        name: 'Kurta Collection',
        brand: 'ClothMarket',
        variants: [
          Variant(id: 'v1', sku: 'K-S', pricePaisa: 200000, stock: 8, lowStockThreshold: 3),
          Variant(id: 'v2', sku: 'K-M', pricePaisa: 200000, stock: 2, lowStockThreshold: 5),
          Variant(id: 'v3', sku: 'K-L', pricePaisa: 200000, stock: 10, lowStockThreshold: 5),
        ],
      );

      expect(product.totalStock, 20);
      expect(product.hasLowStock, isTrue);
    });
  });

  group('Dead-Letter Conflict Diagnostics', () {
    test('ConflictType.fromError diagnoses error types accurately', () {
      expect(
        ConflictType.fromError('ApiException: 409: STOCK_INSUFFICIENT Not enough stock for KUR-M'),
        ConflictType.stockInsufficient,
      );
      expect(
        ConflictType.fromError('ApiException: 403: PIN_REQUIRED Staff PIN required'),
        ConflictType.pinRequired,
      );
      expect(
        ConflictType.fromError('ApiException: 404: PRODUCT_UNAVAILABLE Variant not found'),
        ConflictType.productUnavailable,
      );
      expect(
        ConflictType.fromError('500: Internal Server Error'),
        ConflictType.serverError,
      );
      expect(
        ConflictType.fromError(null),
        ConflictType.unknown,
      );
    });

    test('PendingSaleConflict extracts SKU and calculates amounts', () {
      final sale = PendingSale(
        id: 'sale-conflict-1',
        deviceId: 'pos-1',
        createdAt: '2026-11-15T20:00:00Z',
        status: 'failed',
        lastError: 'ApiException(409): Not enough stock for KUR-M has 0 in stock',
        items: [
          {'variantId': 'v1', 'sku': 'KUR-M', 'name': 'Kurta M', 'qty': 2, 'unitPricePaisa': 150000},
          {'variantId': 'v2', 'sku': 'DUP-1', 'name': 'Dupatta', 'qty': 1, 'unitPricePaisa': 50000},
        ],
        payments: [
          {'method': 'cash', 'amountPaisa': 350000},
        ],
      );

      expect(sale.conflictType, ConflictType.stockInsufficient);
      expect(sale.conflictingSku, 'KUR-M');
      expect(sale.totalAmountPaisa, 350000);
      expect(sale.paidAmountPaisa, 350000);
    });

    test('PendingSalesStore updateSaleItems and discardSaleWithAudit operate cleanly', () async {
      SharedPreferences.setMockInitialValues({});
      final store = PendingSalesStore();
      await store.enqueue(
        id: 'test-sale-audit-1',
        items: [
          {'variantId': 'v1', 'sku': 'S1', 'name': 'Item 1', 'qty': 2, 'unitPricePaisa': 100000}
        ],
        payments: [
          {'method': 'cash', 'amountPaisa': 200000}
        ],
      );

      expect(store.items.length, 1);

      // Modify items
      await store.updateSaleItems(
        'test-sale-audit-1',
        items: [
          {'variantId': 'v1', 'sku': 'S1', 'name': 'Item 1', 'qty': 1, 'unitPricePaisa': 100000}
        ],
        payments: [
          {'method': 'cash', 'amountPaisa': 100000}
        ],
      );

      final updated = store.items.firstWhere((s) => s.id == 'test-sale-audit-1');
      expect(updated.items.first['qty'], 1);
      expect(updated.paidAmountPaisa, 100000);
      expect(updated.status, 'pending');

      // Audited discard
      await store.discardSaleWithAudit(
        'test-sale-audit-1',
        reason: 'Customer cancelled transaction',
      );

      expect(store.items.isEmpty, isTrue);
    });
  });
}
