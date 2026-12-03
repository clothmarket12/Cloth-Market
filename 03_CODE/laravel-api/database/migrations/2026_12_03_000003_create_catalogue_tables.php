<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void {
        Schema::create('products', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->string('style_code', 80);
            $table->string('name', 180);
            $table->text('description')->nullable();
            $table->string('product_status', 24)->default('draft');
            $table->string('visibility', 16)->default('private');
            $table->uuid('created_by')->nullable();
            $table->timestampTz('public_since')->nullable();
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->foreign('created_by')->references('id')->on('users')->nullOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'style_code']);
            $table->index(['tenant_id', 'product_status', 'visibility']);
        });
        Schema::create('product_variants', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('product_id');
            $table->string('sku', 100);
            $table->string('size_code', 40)->nullable();
            $table->string('color_code', 40)->nullable();
            $table->jsonb('attributes')->default('{}');
            $table->string('variant_status', 24)->default('active');
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'product_id'])->references(['tenant_id', 'id'])->on('products')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'product_id', 'id'], 'uq_variants_tenant_product_id');
            $table->unique(['tenant_id', 'sku']);
            $table->index(['tenant_id', 'product_id']);
        });
        Schema::create('product_media', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('product_id');
            $table->uuid('variant_id')->nullable();
            $table->string('media_type', 24); // image | uploaded_video | youtube
            $table->string('source_type', 24); // object_storage | youtube_embed
            $table->string('object_key')->nullable();
            $table->string('youtube_video_id', 64)->nullable();
            $table->unsignedSmallInteger('duration_seconds')->nullable();
            $table->unsignedInteger('width')->nullable();
            $table->unsignedInteger('height')->nullable();
            $table->unsignedInteger('sort_order')->default(0);
            $table->boolean('is_primary')->default(false);
            $table->string('processing_status', 24)->default('pending');
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'product_id'])->references(['tenant_id', 'id'])->on('products')->restrictOnDelete();
            $table->foreign(['tenant_id', 'product_id', 'variant_id'])
                ->references(['tenant_id', 'product_id', 'id'])->on('product_variants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->index(['tenant_id', 'product_id', 'sort_order']);
        });
        Schema::create('product_reviews', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('product_id');
            $table->uuid('variant_id')->nullable();
            $table->uuid('customer_identity_id');
            $table->uuid('order_line_id')->nullable();
            $table->unsignedTinyInteger('stars');
            $table->text('comment')->nullable();
            $table->string('review_status', 24)->default('pending');
            $table->boolean('verified_purchase')->default(false);
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'product_id'])->references(['tenant_id', 'id'])->on('products')->restrictOnDelete();
            $table->foreign(['tenant_id', 'product_id', 'variant_id'])
                ->references(['tenant_id', 'product_id', 'id'])->on('product_variants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->index(['tenant_id', 'product_id', 'review_status', 'created_at']);
        });
    }
    public function down(): void {
        Schema::dropIfExists('product_reviews'); Schema::dropIfExists('product_media'); Schema::dropIfExists('product_variants'); Schema::dropIfExists('products');
    }
};
