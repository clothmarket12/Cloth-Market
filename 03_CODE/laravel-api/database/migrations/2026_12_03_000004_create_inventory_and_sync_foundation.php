<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('devices', function (Blueprint $table) {
            $table->unique(['tenant_id', 'branch_id', 'id'], 'uq_devices_tenant_branch_id');
        });

        Schema::create('stock_locations', function (Blueprint $table) {
            $table->uuid('id')->primary(); $table->uuid('tenant_id'); $table->uuid('branch_id');
            $table->string('location_code', 60); $table->string('location_type', 24);
            $table->boolean('is_sellable')->default(false); $table->string('status', 24)->default('active'); $table->timestampsTz();
            $table->foreign(['tenant_id', 'branch_id'])->references(['tenant_id', 'id'])->on('branches')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'branch_id', 'id'], 'uq_stock_locations_tenant_branch_id');
            $table->unique(['tenant_id', 'branch_id', 'location_code']);
        });

        Schema::create('inventory_balances', function (Blueprint $table) {
            $table->uuid('id')->primary(); $table->uuid('tenant_id'); $table->uuid('branch_id');
            $table->uuid('stock_location_id'); $table->uuid('variant_id');
            $table->decimal('on_hand_qty', 18, 4)->default(0);
            $table->decimal('reserved_qty', 18, 4)->default(0);
            $table->decimal('available_qty', 18, 4)->default(0);
            $table->bigInteger('version')->default(1); $table->timestampsTz();
            $table->foreign(['tenant_id', 'branch_id', 'stock_location_id'])
                ->references(['tenant_id', 'branch_id', 'id'])->on('stock_locations')->restrictOnDelete();
            $table->foreign(['tenant_id', 'variant_id'])->references(['tenant_id', 'id'])->on('product_variants')->restrictOnDelete();
            $table->unique(['tenant_id', 'stock_location_id', 'variant_id']);
            $table->check('on_hand_qty >= 0 AND reserved_qty >= 0 AND available_qty >= 0 AND reserved_qty <= on_hand_qty AND available_qty = on_hand_qty - reserved_qty');
        });

        Schema::create('offline_stock_quota_leases', function (Blueprint $table) {
            $table->uuid('id')->primary(); $table->uuid('tenant_id'); $table->uuid('device_id');
            $table->uuid('branch_id'); $table->unsignedBigInteger('lease_version');
            $table->timestampTz('issued_at'); $table->timestampTz('expires_at'); $table->timestampTz('revoked_at')->nullable();
            $table->string('signature', 512); $table->timestampsTz();
            $table->foreign(['tenant_id', 'branch_id', 'device_id'])
                ->references(['tenant_id', 'branch_id', 'id'])->on('devices')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'branch_id', 'id'], 'uq_quota_leases_tenant_branch_id');
            $table->unique(['tenant_id', 'device_id', 'lease_version']);
            $table->index(['tenant_id', 'device_id', 'expires_at']);
            $table->check('expires_at > issued_at');
        });

        Schema::create('offline_stock_quota_lease_lines', function (Blueprint $table) {
            $table->uuid('id')->primary(); $table->uuid('tenant_id'); $table->uuid('lease_id');
            $table->uuid('branch_id'); $table->uuid('variant_id'); $table->uuid('stock_location_id');
            $table->decimal('allocated_qty', 18, 4); $table->decimal('consumed_qty', 18, 4)->default(0);
            $table->decimal('released_qty', 18, 4)->default(0); $table->timestampsTz();
            $table->foreign(['tenant_id', 'lease_id'])->references(['tenant_id', 'id'])->on('offline_stock_quota_leases')->restrictOnDelete();
            $table->foreign(['tenant_id', 'branch_id', 'lease_id'])
                ->references(['tenant_id', 'branch_id', 'id'])->on('offline_stock_quota_leases')->restrictOnDelete();
            $table->foreign(['tenant_id', 'branch_id', 'stock_location_id'])
                ->references(['tenant_id', 'branch_id', 'id'])->on('stock_locations')->restrictOnDelete();
            $table->foreign(['tenant_id', 'variant_id'])->references(['tenant_id', 'id'])->on('product_variants')->restrictOnDelete();
            $table->unique(['tenant_id', 'lease_id', 'variant_id', 'stock_location_id']);
            $table->check('allocated_qty >= 0 AND consumed_qty >= 0 AND released_qty >= 0 AND consumed_qty + released_qty <= allocated_qty');
        });

        Schema::create('sync_commands', function (Blueprint $table) {
            $table->uuid('id')->primary(); $table->uuid('tenant_id'); $table->uuid('device_id');
            $table->unsignedBigInteger('sequence_no'); $table->string('command_type', 80);
            $table->unsignedSmallInteger('payload_version'); $table->jsonb('payload');
            $table->string('payload_hash', 64); $table->string('idempotency_key', 120);
            $table->string('status', 24)->default('pending'); $table->jsonb('result')->nullable();
            $table->text('failure_code')->nullable(); $table->timestampsTz();
            $table->foreign(['tenant_id', 'device_id'])->references(['tenant_id', 'id'])->on('devices')->restrictOnDelete();
            $table->unique(['tenant_id', 'device_id', 'idempotency_key']);
            $table->unique(['tenant_id', 'device_id', 'sequence_no']);
            $table->index(['tenant_id', 'device_id', 'status']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('sync_commands');
        Schema::dropIfExists('offline_stock_quota_lease_lines');
        Schema::dropIfExists('offline_stock_quota_leases');
        Schema::dropIfExists('inventory_balances');
        Schema::dropIfExists('stock_locations');
        Schema::table('devices', function (Blueprint $table) { $table->dropUnique('uq_devices_tenant_branch_id'); });
    }
};
