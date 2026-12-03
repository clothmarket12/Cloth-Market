<?php

/**
 * Bootstrap RBAC catalogue for the first product/catalogue vertical slice.
 * Role definitions are server-owned; tenant custom role authoring is a separate governed module.
 */
return [
    'permissions' => [
        'catalogue.products.read' => ['scope' => 'tenant'],
        'catalogue.products.create' => ['scope' => 'tenant'],
        'catalogue.products.update' => ['scope' => 'tenant'],
        'catalogue.products.publish' => ['scope' => 'tenant'],
        'catalogue.products.manage_media' => ['scope' => 'tenant'],
        'catalogue.variants.read' => ['scope' => 'tenant'],
        'catalogue.variants.manage' => ['scope' => 'tenant'],
        'catalogue.taxonomy.read' => ['scope' => 'tenant'],
        'catalogue.taxonomy.manage' => ['scope' => 'tenant'],
        'catalogue.attributes.manage' => ['scope' => 'tenant'],
        'catalogue.prices.read' => ['scope' => 'tenant'],
        'catalogue.prices.manage' => ['scope' => 'tenant'],
        'catalogue.barcodes.read' => ['scope' => 'tenant'],
        'catalogue.barcodes.manage' => ['scope' => 'tenant'],
        'inventory.read' => ['scope' => 'branch', 'access' => 'read'],
        'inventory.adjust' => ['scope' => 'branch', 'access' => 'write'],
        'pos.sales.create' => ['scope' => 'branch', 'access' => 'write'],
        'pos.tenders.accept' => ['scope' => 'branch', 'access' => 'write'],
        'reports.sales.read' => ['scope' => 'branch', 'access' => 'read'],
        // SYS5-LAR-005: reserved for the future wired journal engine. The
        // PostJournal/ReverseJournal actions are intentionally NOT WIRED (no
        // journals table exists in the starter schema and no route reaches
        // them). Keep these grants defined but unused until the accounting
        // schema is migrated into the services API.
        'finance.journals.post' => ['scope' => 'tenant'],
        'finance.journals.reverse' => ['scope' => 'tenant'],
    ],
    'roles' => [
        'owner' => ['scope' => 'tenant', 'permissions' => ['*']],
        'tenant_admin' => ['scope' => 'tenant', 'permissions' => ['*']],
        'store_manager' => ['scope' => 'assigned_branches', 'permissions' => [
            'catalogue.products.read', 'catalogue.products.create', 'catalogue.products.update',
            'catalogue.products.publish', 'catalogue.products.manage_media', 'catalogue.variants.read',
            'catalogue.variants.manage', 'catalogue.taxonomy.read', 'catalogue.taxonomy.manage',
            'catalogue.attributes.manage', 'catalogue.prices.read', 'catalogue.prices.manage',
            'catalogue.barcodes.read', 'catalogue.barcodes.manage', 'inventory.read', 'inventory.adjust',
            'pos.sales.create', 'pos.tenders.accept', 'reports.sales.read',
        ]],
        'catalogue_manager' => ['scope' => 'tenant', 'permissions' => [
            'catalogue.products.read', 'catalogue.products.create', 'catalogue.products.update',
            'catalogue.products.publish', 'catalogue.products.manage_media', 'catalogue.variants.read',
            'catalogue.variants.manage', 'catalogue.taxonomy.read', 'catalogue.taxonomy.manage',
            'catalogue.attributes.manage', 'catalogue.prices.read', 'catalogue.prices.manage',
            'catalogue.barcodes.read', 'catalogue.barcodes.manage',
        ]],
        'inventory_manager' => ['scope' => 'assigned_branches', 'permissions' => [
            'catalogue.products.read', 'catalogue.variants.read', 'catalogue.taxonomy.read',
            'catalogue.prices.read', 'catalogue.barcodes.read', 'inventory.read', 'inventory.adjust', 'reports.sales.read',
        ]],
        'inventory_clerk' => ['scope' => 'assigned_branches', 'permissions' => [
            'catalogue.products.read', 'catalogue.variants.read', 'catalogue.taxonomy.read',
            'catalogue.prices.read', 'catalogue.barcodes.read', 'inventory.read',
        ]],
        'pos_cashier' => ['scope' => 'assigned_branches', 'permissions' => [
            'catalogue.products.read', 'catalogue.variants.read', 'catalogue.prices.read',
            'catalogue.barcodes.read', 'pos.sales.create', 'pos.tenders.accept',
        ]],
        'finance_manager' => ['scope' => 'tenant', 'permissions' => ['finance.journals.post', 'finance.journals.reverse']],
        'supplier' => ['scope' => 'assigned_branches', 'permissions' => []],
        'customer' => ['scope' => 'tenant', 'permissions' => []],
        'member' => ['scope' => 'assigned_branches', 'permissions' => []],
    ],
];
