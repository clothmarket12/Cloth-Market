<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

return new class extends Migration {
    public function up(): void {
        Schema::create('tenants', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->char('country_code', 2);
            $table->string('tenant_slug', 100);
            $table->string('display_name', 180);
            $table->string('status', 24)->default('pending');
            $table->timestampsTz();
            $table->unique(['country_code', 'tenant_slug']);
            $table->unique(['id', 'country_code']);
        });
        Schema::create('tenant_memberships', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('user_id');
            $table->string('status', 24)->default('active');
            $table->string('role_key', 60)->default('member'); // bootstrap role only; replace with permission catalog
            $table->timestampTz('joined_at')->nullable();
            $table->timestampTz('left_at')->nullable();
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->foreign('user_id')->references('id')->on('users')->restrictOnDelete();
            $table->unique(['tenant_id', 'user_id']);
            $table->unique(['tenant_id', 'id']);
            $table->index(['user_id', 'status']);
        });
        Schema::create('branches', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->string('branch_code', 50);
            $table->string('name', 180);
            $table->string('timezone', 80);
            $table->string('status', 24)->default('active');
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'branch_code']);
        });
        Schema::create('devices', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('branch_id');
            $table->string('platform', 40);
            $table->string('device_label', 120)->nullable();
            $table->text('device_public_key');
            $table->string('app_version', 40);
            $table->string('status', 24)->default('active');
            $table->timestampTz('last_seen_at')->nullable();
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'branch_id'])->references(['tenant_id', 'id'])->on('branches')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'device_public_key']);
            $table->index(['tenant_id', 'status']);
        });
    }
    public function down(): void {
        Schema::dropIfExists('devices'); Schema::dropIfExists('branches'); Schema::dropIfExists('tenant_memberships'); Schema::dropIfExists('tenants');
    }
};
