import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/material.dart';

import '../api.dart';
import '../l10n/app_localizations.dart';
import '../offline_queue.dart';
import '../widgets/notif_bell.dart';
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
  StreamSubscription<List<ConnectivityResult>>? _connSub;
  bool _paused = false;
  int _consecutiveOffline = 0;

  // mob-24: search seeds for the deep-linked tabs. The Stock screen's field
  // is uncontrolled, so the seed also drives a TextEditingController.
  final ValueNotifier<String?> _stockSearchSeed = ValueNotifier<String?>(null);
  final ValueNotifier<String?> _ordersSearchSeed = ValueNotifier<String?>(null);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    pendingSales.addListener(_onPendingChanged);
    pendingSales.load();
    unreadBadge.load();
    pendingNavTarget.addListener(_onNavTarget);
    // PERF-014: sync only when a connection exists — the stream below fires
    // the catch-up attempt the moment the device comes back online.
    _connSub = Connectivity().onConnectivityChanged.listen((results) {
      if (results.every((r) => r == ConnectivityResult.none)) return;
      _consecutiveOffline = 0;
      _armSync(immediately: true);
    });
    _armSync(immediately: true);
    // mob-24 + AUD-C1-034: external deep links are captured at app-root level
    // (startDeepLinkCapture in main) into the module-level pendingNavTarget
    // buffer — including cold starts that booted to the login screen first.
    // Drain anything buffered before this shell mounted, then the listener
    // keeps handling running-app links.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _onNavTarget();
      // SYS-SEC-003: secure storage failed on this device, so tokens are kept
      // in memory only (never written to plaintext prefs on mobile release).
      // Tell the staff the session will not survive a restart.
      if (secureStorageUnavailable && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(AppLocalizations.of(context)!.secureStorageWarning)),
        );
      }
    });
  }

  /// A sale was queued (or the last one cleared): re-arm the one-shot timer
  /// so a non-empty queue is retried without waiting for a fixed tick.
  void _onPendingChanged() => _armSync();

  /// Schedules the next sync attempt. No timer runs while the app is
  /// backgrounded or the queue has nothing pending, so an idle foreground
  /// app no longer wakes up 4x/minute.
  void _armSync({bool immediately = false}) {
    _syncTimer?.cancel();
    _syncTimer = null;
    // AUD-C4-021: never retry the queue while a dead-letter resolution dialog
    // is open — a background sync could commit the sale being corrected and
    // turn the cashier's save/discard into a silent no-op. endResolutionDialog
    // notifies this shell, which re-arms the timer on close.
    if (_paused || pendingSales.resolutionDialogOpen || pendingSales.pendingCount == 0) {
      return;
    }
    if (immediately) {
      _runSync();
      return;
    }
    _syncTimer = Timer(syncBackoff(_consecutiveOffline), _runSync);
  }

  Future<void> _runSync() async {
    _syncTimer?.cancel();
    _syncTimer = null;
    if (_paused || pendingSales.resolutionDialogOpen || pendingSales.pendingCount == 0) {
      return;
    }
    var online = true;
    try {
      final results = await Connectivity().checkConnectivity();
      online = results.any((r) => r != ConnectivityResult.none);
    } catch (_) {
      // Plugin unavailable (tests / desktop): assume online, like before.
    }
    if (!online) return; // no timer while offline; the stream re-arms on reconnect
    await pendingSales.syncNow();
    _consecutiveOffline =
        pendingSales.lastAttemptReachedServer ? 0 : _consecutiveOffline + 1;
    _armSync();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _paused = false;
      _consecutiveOffline = 0;
      _armSync(immediately: true);
      unreadBadge.load(force: true);
    } else {
      _paused = true;
      _syncTimer?.cancel();
      _syncTimer = null;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    pendingSales.removeListener(_onPendingChanged);
    pendingNavTarget.removeListener(_onNavTarget);
    _connSub?.cancel();
    _syncTimer?.cancel();
    _tab.dispose();
    _stockSearchSeed.dispose();
    _ordersSearchSeed.dispose();
    super.dispose();
  }

  void _setTab(int i) {
    setState(() {
      _index = i;
      _tab.value = i;
    });
    unreadBadge.load();
  }

  /// mob-24: a notification tap (or external deep link) switches to the
  /// target tab and pre-fills its search. Defensive clamp keeps an
  /// IndexedStack RangeError impossible if a producer ever changes.
  void _onNavTarget() {
    final t = pendingNavTarget.value;
    if (t == null) return;
    pendingNavTarget.value = null;
    if (t.tab == 1) _stockSearchSeed.value = t.search;
    if (t.tab == 2) _ordersSearchSeed.value = t.search;
    final clamped = t.tab.clamp(0, 4);
    if (clamped != _index) _setTab(clamped);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      body: IndexedStack(
        index: _index,
        children: [
          PosScreen(refreshSignal: _tab, tabIndex: 0),
          StockScreen(refreshSignal: _tab, tabIndex: 1, searchSeed: _stockSearchSeed),
          OrdersScreen(refreshSignal: _tab, tabIndex: 2, searchSeed: _ordersSearchSeed),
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
