import 'dart:async';

import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../offline_queue.dart';
import 'notifications_screen.dart';
import 'orders_screen.dart';
import 'pos_screen.dart';
import 'returns_screen.dart';
import 'stock_screen.dart';
import 'today_screen.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  int _index = 0;
  // Notifies tab screens when they become the active tab so they can re-fetch
  // (IndexedStack keeps them alive, otherwise lists go stale after a sale).
  final ValueNotifier<int> _tab = ValueNotifier<int>(0);
  Timer? _syncTimer;
  int _unread = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    pendingSales.load();
    pendingSales.syncNow();
    _loadUnread();
    _syncTimer = Timer.periodic(const Duration(seconds: 15), (_) => pendingSales.syncNow());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      pendingSales.syncNow();
      _loadUnread();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _syncTimer?.cancel();
    _tab.dispose();
    super.dispose();
  }

  void _setTab(int i) {
    setState(() {
      _index = i;
      _tab.value = i;
    });
    _loadUnread();
  }

  /// Best-effort unread badge count; keeps the previous value on failure.
  Future<void> _loadUnread() async {
    try {
      final body = await api.get('/notifications/unread-count');
      final count =
          body is Map && body['count'] is num ? (body['count'] as num).toInt() : 0;
      if (!mounted || count == _unread) return;
      setState(() => _unread = count);
    } catch (_) {
      // Network loss: badge simply stays as-is.
    }
  }

  Future<void> _openInbox() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(builder: (_) => const NotificationsScreen()),
    );
    _loadUnread();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.appTitle),
        actions: [
          IconButton(
            tooltip: l10n.notifBellTooltip,
            onPressed: _openInbox,
            icon: Badge.count(
              count: _unread,
              isLabelVisible: _unread > 0,
              child: Semantics(
                label: _unread > 0
                    ? l10n.notifUnreadBadge('$_unread')
                    : l10n.notifBellTooltip,
                child: const Icon(Icons.notifications_outlined),
              ),
            ),
          ),
        ],
      ),
      body: IndexedStack(
        index: _index,
        children: [
          const PosScreen(),
          StockScreen(refreshSignal: _tab, tabIndex: 1),
          OrdersScreen(refreshSignal: _tab, tabIndex: 2),
          ReturnsScreen(refreshSignal: _tab, tabIndex: 3),
          TodayScreen(refreshSignal: _tab, tabIndex: 4, onNavigateTab: _setTab),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _index,
        onDestinationSelected: _setTab,
        destinations: [
          NavigationDestination(
            icon: const Icon(Icons.point_of_sale_outlined),
            selectedIcon: const Icon(Icons.point_of_sale),
            label: l10n.tabPos,
          ),
          NavigationDestination(
            icon: const Icon(Icons.inventory_2_outlined),
            selectedIcon: const Icon(Icons.inventory_2),
            label: l10n.tabInventory,
          ),
          NavigationDestination(
            icon: const Icon(Icons.receipt_long_outlined),
            selectedIcon: const Icon(Icons.receipt_long),
            label: l10n.tabOrders,
          ),
          NavigationDestination(
            icon: const Icon(Icons.assignment_return_outlined),
            selectedIcon: const Icon(Icons.assignment_return),
            label: l10n.tabReturns,
          ),
          NavigationDestination(
            icon: const Icon(Icons.insights_outlined),
            selectedIcon: const Icon(Icons.insights),
            label: l10n.tabToday,
          ),
        ],
      ),
    );
  }
}
