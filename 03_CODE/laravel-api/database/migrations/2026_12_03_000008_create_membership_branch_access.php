<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('membership_branch_access', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('membership_id');
            $table->uuid('branch_id');
            $table->string('access_level', 24)->default('read_only');
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'membership_id'])
                ->references(['tenant_id', 'id'])->on('tenant_memberships')->restrictOnDelete();
            $table->foreign(['tenant_id', 'branch_id'])
                ->references(['tenant_id', 'id'])->on('branches')->restrictOnDelete();
            $table->unique(['tenant_id', 'membership_id', 'branch_id'], 'uq_membership_branch_access');
            $table->index(['tenant_id', 'branch_id']);
        });

        DB::statement("ALTER TABLE membership_branch_access ADD CONSTRAINT chk_membership_branch_access_level CHECK (access_level IN ('read_only','operational','manager'))");
    }

    public function down(): void
    {
        Schema::dropIfExists('membership_branch_access');
    }
};
