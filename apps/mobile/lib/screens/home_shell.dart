import 'dart:async';

import 'package:flutter/material.dart';

import '../offline_queue.dart';
import 'orders_screen.dart';
import 'pos_screen.dart';
import 'today_screen.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _index = 0;
  // Notifies tab screens when they become the active tab so they can re-fetch
  // (IndexedStack keeps them alive, otherwise lists go stale after a sale).
  final ValueNotifier<int> _tab = ValueNotifier<int>(0);
  Timer? _syncTimer;

  @override
  void initState() {
    super.initState();
    pendingSales.load();
    pendingSales.syncNow();
    _syncTimer = Timer.periodic(const Duration(seconds: 15), (_) => pendingSales.syncNow());
  }

  @override
  void dispose() {
    _syncTimer?.cancel();
    _tab.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: IndexedStack(
        index: _index,
        children: [
          const PosScreen(),
          OrdersScreen(refreshSignal: _tab, tabIndex: 1),
          TodayScreen(refreshSignal: _tab, tabIndex: 2),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _index,
        onDestinationSelected: (i) => setState(() {
          _index = i;
          _tab.value = i;
        }),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.point_of_sale), label: 'POS'),
          NavigationDestination(icon: Icon(Icons.receipt_long), label: 'Orders'),
          NavigationDestination(icon: Icon(Icons.insights), label: 'Today'),
        ],
      ),
    );
  }
}
