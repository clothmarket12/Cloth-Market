import 'dart:async';

import 'package:flutter/material.dart';

import '../offline_queue.dart';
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

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    pendingSales.load();
    pendingSales.syncNow();
    _syncTimer = Timer.periodic(const Duration(seconds: 15), (_) => pendingSales.syncNow());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      pendingSales.syncNow();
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
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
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
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.point_of_sale_outlined),
            selectedIcon: Icon(Icons.point_of_sale),
            label: 'POS',
          ),
          NavigationDestination(
            icon: Icon(Icons.inventory_2_outlined),
            selectedIcon: Icon(Icons.inventory_2),
            label: 'Inventory',
          ),
          NavigationDestination(
            icon: Icon(Icons.receipt_long_outlined),
            selectedIcon: Icon(Icons.receipt_long),
            label: 'Orders',
          ),
          NavigationDestination(
            icon: Icon(Icons.assignment_return_outlined),
            selectedIcon: Icon(Icons.assignment_return),
            label: 'Returns',
          ),
          NavigationDestination(
            icon: Icon(Icons.insights_outlined),
            selectedIcon: Icon(Icons.insights),
            label: 'Today',
          ),
        ],
      ),
    );
  }
}
