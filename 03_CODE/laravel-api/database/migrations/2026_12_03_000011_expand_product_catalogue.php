<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('product_categories', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('parent_id')->nullable();
            $table->string('category_code', 64);
            $table->string('name', 120);
            $table->string('slug', 160);
            $table->text('description')->nullable();
            $table->unsignedInteger('sort_order')->default(0);
            $table->string('status', 24)->default('active');
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            // PG validates FKs immediately: the self-referencing parent FK
            // needs the (tenant_id, id) unique to exist first, so the unique
            // must be declared before the FK (commands run in call order).
            $table->unique(['tenant_id', 'id']);
            $table->foreign(['tenant_id', 'parent_id'])->references(['tenant_id', 'id'])->on('product_categories')->restrictOnDelete();
            $table->unique(['tenant_id', 'category_code']);
            $table->unique(['tenant_id', 'slug']);
            $table->index(['tenant_id', 'parent_id', 'status', 'sort_order']);
            $table->check("parent_id IS NULL OR parent_id <> id");
            $table->check("status IN ('active','archived')");
        });

        Schema::create('product_brands', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->string('brand_code', 64);
            $table->string('name', 120);
            $table->string('slug', 160);
            $table->text('description')->nullable();
            $table->string('status', 24)->default('active');
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'brand_code']);
            $table->unique(['tenant_id', 'slug']);
            $table->check("status IN ('active','archived')");
        });

        Schema::create('product_collections', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->string('collection_code', 64);
            $table->string('name', 120);
            $table->string('slug', 160);
            $table->text('description')->nullable();
            $table->timestampTz('starts_at')->nullable();
            $table->timestampTz('ends_at')->nullable();
            $table->string('status', 24)->default('active');
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'collection_code']);
            $table->unique(['tenant_id', 'slug']);
            $table->check("status IN ('active','archived')");
            $table->check('ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at');
        });

        Schema::create('product_attribute_definitions', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->string('attribute_code', 64);
            $table->string('label', 120);
            $table->string('applies_to', 16)->default('variant');
            $table->string('value_type', 16)->default('text');
            $table->jsonb('allowed_values')->default('[]');
            $table->boolean('is_required')->default(false);
            $table->boolean('is_filterable')->default(true);
            $table->boolean('is_variant_dimension')->default(false);
            $table->string('status', 24)->default('active');
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'attribute_code']);
            $table->check("applies_to IN ('product','variant')");
            $table->check("value_type IN ('text','number','boolean','enum')");
            $table->check("status IN ('active','archived')");
        });

        Schema::create('product_variant_attribute_values', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('variant_id');
            $table->uuid('attribute_definition_id');
            $table->string('value_code', 100);
            $table->string('value_label', 180);
            $table->jsonb('value_data')->nullable();
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'variant_id'])->references(['tenant_id', 'id'])->on('product_variants')->restrictOnDelete();
            $table->foreign(['tenant_id', 'attribute_definition_id'])->references(['tenant_id', 'id'])->on('product_attribute_definitions')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'variant_id', 'attribute_definition_id'], 'uq_variant_attribute_value');
            $table->index(['tenant_id', 'attribute_definition_id', 'value_code']);
        });

        Schema::create('product_localizations', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('product_id');
            $table->string('locale', 12);
            $table->string('name', 180);
            $table->text('description')->nullable();
            $table->string('slug', 180);
            $table->string('seo_title', 180)->nullable();
            $table->string('seo_description', 320)->nullable();
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'product_id'])->references(['tenant_id', 'id'])->on('products')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'product_id', 'locale']);
            $table->unique(['tenant_id', 'locale', 'slug']);
        });

        Schema::create('product_size_charts', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->string('chart_code', 64);
            $table->string('name', 120);
            $table->string('unit_code', 16);
            $table->string('fit_type', 40)->nullable();
            $table->string('status', 24)->default('active');
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'chart_code']);
            $table->check("status IN ('active','archived')");
        });

        Schema::create('product_size_chart_rows', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('size_chart_id');
            $table->string('size_code', 40);
            $table->string('display_label', 80);
            $table->unsignedInteger('sort_order')->default(0);
            $table->jsonb('measurements')->default('{}');
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'size_chart_id'])->references(['tenant_id', 'id'])->on('product_size_charts')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'size_chart_id', 'size_code']);
            $table->index(['tenant_id', 'size_chart_id', 'sort_order']);
        });

        Schema::create('price_books', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('branch_id')->nullable();
            $table->string('book_code', 64);
            $table->string('name', 120);
            $table->string('price_type', 24);
            $table->char('currency_code', 3);
            $table->string('scope_type', 24)->default('tenant');
            $table->string('channel_code', 32)->nullable();
            $table->smallInteger('priority')->default(0);
            $table->string('status', 24)->default('active');
            $table->timestampTz('starts_at')->nullable();
            $table->timestampTz('ends_at')->nullable();
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->foreign(['tenant_id', 'branch_id'])->references(['tenant_id', 'id'])->on('branches')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'book_code']);
            $table->index(['tenant_id', 'price_type', 'status', 'currency_code']);
            $table->check("price_type IN ('retail','wholesale','mrp','list','sale','promotion')");
            $table->check("scope_type IN ('tenant','branch','channel','branch_channel')");
            $table->check("status IN ('draft','active','archived')");
            $table->check("(scope_type = 'tenant' AND branch_id IS NULL AND channel_code IS NULL) OR (scope_type = 'branch' AND branch_id IS NOT NULL AND channel_code IS NULL) OR (scope_type = 'channel' AND branch_id IS NULL AND channel_code IS NOT NULL) OR (scope_type = 'branch_channel' AND branch_id IS NOT NULL AND channel_code IS NOT NULL)");
            $table->check('ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at');
        });

        Schema::create('price_book_entries', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('price_book_id');
            $table->uuid('variant_id');
            $table->decimal('amount', 18, 4);
            $table->decimal('compare_at_amount', 18, 4)->nullable();
            $table->timestampTz('valid_from');
            $table->timestampTz('valid_until')->nullable();
            $table->uuid('created_by')->nullable();
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'price_book_id'])->references(['tenant_id', 'id'])->on('price_books')->restrictOnDelete();
            $table->foreign(['tenant_id', 'variant_id'])->references(['tenant_id', 'id'])->on('product_variants')->restrictOnDelete();
            $table->foreign('created_by')->references('id')->on('users')->nullOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->index(['tenant_id', 'price_book_id', 'variant_id', 'valid_from']);
            $table->check('amount >= 0 AND (compare_at_amount IS NULL OR compare_at_amount >= amount)');
            $table->check('valid_until IS NULL OR valid_until > valid_from');
        });

        Schema::create('product_barcodes', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('variant_id');
            $table->string('barcode_value', 128);
            $table->string('normalized_value', 128);
            $table->string('barcode_kind', 16)->default('external');
            $table->string('symbology', 24)->default('unknown');
            $table->boolean('is_primary')->default(false);
            $table->timestampTz('retired_at')->nullable();
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'variant_id'])->references(['tenant_id', 'id'])->on('product_variants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->index(['tenant_id', 'variant_id', 'retired_at']);
            $table->check("barcode_kind IN ('internal','external','alias')");
        });

        Schema::create('barcode_print_templates', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->string('template_code', 64);
            $table->string('name', 120);
            $table->string('symbology', 24);
            $table->decimal('label_width_mm', 7, 2);
            $table->decimal('label_height_mm', 7, 2);
            $table->jsonb('layout')->default('{}');
            $table->string('status', 24)->default('active');
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'template_code']);
            $table->check('label_width_mm > 0 AND label_height_mm > 0');
            $table->check("status IN ('active','archived')");
        });

        Schema::create('product_channel_listings', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('product_id');
            $table->string('channel_code', 32);
            $table->string('listing_status', 24)->default('requested');
            $table->text('review_note')->nullable();
            $table->uuid('reviewed_by')->nullable();
            $table->timestampTz('reviewed_at')->nullable();
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'product_id'])->references(['tenant_id', 'id'])->on('products')->restrictOnDelete();
            $table->foreign('reviewed_by')->references('id')->on('users')->nullOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'product_id', 'channel_code']);
            $table->check("channel_code IN ('tenant_storefront','marketplace')");
            $table->check("listing_status IN ('requested','approved','rejected','suspended','hidden')");
        });

        Schema::table('products', function (Blueprint $table): void {
            $table->uuid('category_id')->nullable();
            $table->uuid('brand_id')->nullable();
            $table->uuid('collection_id')->nullable();
            $table->uuid('size_chart_id')->nullable();
            $table->string('material_code', 80)->nullable();
            $table->text('care_instructions')->nullable();
            $table->string('default_locale', 12)->default('en');
            $table->string('default_slug', 180)->nullable();
            $table->string('seo_title', 180)->nullable();
            $table->string('seo_description', 320)->nullable();
            $table->foreign(['tenant_id', 'category_id'])->references(['tenant_id', 'id'])->on('product_categories')->restrictOnDelete();
            $table->foreign(['tenant_id', 'brand_id'])->references(['tenant_id', 'id'])->on('product_brands')->restrictOnDelete();
            $table->foreign(['tenant_id', 'collection_id'])->references(['tenant_id', 'id'])->on('product_collections')->restrictOnDelete();
            $table->foreign(['tenant_id', 'size_chart_id'])->references(['tenant_id', 'id'])->on('product_size_charts')->restrictOnDelete();
            $table->index(['tenant_id', 'category_id', 'product_status']);
            $table->index(['tenant_id', 'brand_id', 'product_status']);
            $table->index(['tenant_id', 'collection_id', 'product_status']);
        });

        Schema::table('product_media', function (Blueprint $table): void {
            $table->string('mime_type', 120)->nullable();
            $table->unsignedBigInteger('byte_size')->nullable();
            $table->char('checksum_sha256', 64)->nullable();
            $table->string('storage_provider', 40)->nullable();
            $table->string('youtube_url', 512)->nullable();
            $table->timestampTz('validated_at')->nullable();
            $table->string('error_code', 80)->nullable();
            $table->uuid('created_by')->nullable();
            $table->foreign('created_by')->references('id')->on('users')->nullOnDelete();
            $table->index(['tenant_id', 'product_id', 'media_type', 'processing_status']);
        });

        // A product has at most one designated primary image. Publication actions
        // additionally require that the primary image is ready and belongs to the product.
        DB::statement("CREATE UNIQUE INDEX uq_products_default_slug ON products (tenant_id, default_locale, default_slug) WHERE default_slug IS NOT NULL");
        DB::unprepared(<<<'SQL'
CREATE OR REPLACE FUNCTION clothhub_guard_product_category_cycle()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    cycle_found boolean;
BEGIN
    IF NEW.parent_id IS NULL THEN
        RETURN NEW;
    END IF;
    IF NEW.parent_id = NEW.id THEN
        RAISE EXCEPTION 'A category cannot be its own parent' USING ERRCODE = '23514';
    END IF;
    WITH RECURSIVE descendants(id) AS (
        SELECT id FROM product_categories WHERE tenant_id = NEW.tenant_id AND parent_id = NEW.id
        UNION ALL
        SELECT child.id FROM product_categories child
        JOIN descendants parent ON child.parent_id = parent.id
        WHERE child.tenant_id = NEW.tenant_id
    )
    SELECT EXISTS (SELECT 1 FROM descendants WHERE id = NEW.parent_id) INTO cycle_found;
    IF cycle_found THEN
        RAISE EXCEPTION 'Category hierarchy cannot contain a cycle' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER trg_product_category_no_cycle
BEFORE INSERT OR UPDATE OF parent_id ON product_categories
FOR EACH ROW EXECUTE FUNCTION clothhub_guard_product_category_cycle();
SQL);
        DB::statement("CREATE UNIQUE INDEX uq_product_media_one_primary_image ON product_media (tenant_id, product_id) WHERE is_primary = TRUE AND media_type = 'image'");
        DB::statement("ALTER TABLE product_media ADD CONSTRAINT ck_product_media_video_duration CHECK (media_type <> 'uploaded_video' OR (duration_seconds BETWEEN 15 AND 60))");
        DB::statement("ALTER TABLE product_media ADD CONSTRAINT ck_product_media_youtube_duration CHECK (media_type <> 'youtube' OR duration_seconds IS NULL OR (duration_seconds BETWEEN 15 AND 60))");
        DB::statement("ALTER TABLE product_media ADD CONSTRAINT ck_product_media_720p CHECK (media_type <> 'uploaded_video' OR (width IS NOT NULL AND height IS NOT NULL AND GREATEST(width,height) <= 1280 AND LEAST(width,height) <= 720))");
        DB::statement("ALTER TABLE product_media ADD CONSTRAINT ck_product_media_video_source CHECK ((media_type = 'uploaded_video' AND source_type = 'object_storage' AND object_key IS NOT NULL) OR (media_type = 'youtube' AND source_type = 'youtube_embed' AND youtube_video_id IS NOT NULL) OR (media_type = 'image' AND source_type = 'object_storage' AND object_key IS NOT NULL))");
        DB::statement("CREATE UNIQUE INDEX uq_product_barcodes_active_value ON product_barcodes (tenant_id, normalized_value) WHERE retired_at IS NULL");
        DB::statement("CREATE UNIQUE INDEX uq_product_barcodes_primary_variant ON product_barcodes (tenant_id, variant_id) WHERE is_primary = TRUE AND retired_at IS NULL");

        // Serialize effective-date overlap checks by locking the parent price book.
        DB::unprepared(<<<'SQL'
CREATE OR REPLACE FUNCTION clothhub_guard_price_entry_overlap()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM price_books
    WHERE tenant_id = NEW.tenant_id AND id = NEW.price_book_id
    FOR UPDATE;

    IF EXISTS (
        SELECT 1 FROM price_book_entries e
        WHERE e.tenant_id = NEW.tenant_id
          AND e.price_book_id = NEW.price_book_id
          AND e.variant_id = NEW.variant_id
          AND e.id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
          AND tstzrange(e.valid_from, COALESCE(e.valid_until, 'infinity'::timestamptz), '[)')
              && tstzrange(NEW.valid_from, COALESCE(NEW.valid_until, 'infinity'::timestamptz), '[)')
    ) THEN
        RAISE EXCEPTION 'Overlapping effective price periods are not allowed'
            USING ERRCODE = '23P01';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER trg_price_entry_no_overlap
BEFORE INSERT OR UPDATE OF price_book_id, variant_id, valid_from, valid_until
ON price_book_entries
FOR EACH ROW EXECUTE FUNCTION clothhub_guard_price_entry_overlap();
SQL);
    }

    public function down(): void
    {
        DB::statement('DROP TRIGGER IF EXISTS trg_price_entry_no_overlap ON price_book_entries');
        DB::statement('DROP FUNCTION IF EXISTS clothhub_guard_price_entry_overlap()');
        DB::statement('DROP INDEX IF EXISTS uq_product_barcodes_primary_variant');
        DB::statement('DROP INDEX IF EXISTS uq_product_barcodes_active_value');
        DB::statement('DROP INDEX IF EXISTS uq_product_media_one_primary_image');
        DB::statement('ALTER TABLE product_media DROP CONSTRAINT IF EXISTS ck_product_media_video_source');
        DB::statement('ALTER TABLE product_media DROP CONSTRAINT IF EXISTS ck_product_media_720p');
        DB::statement('ALTER TABLE product_media DROP CONSTRAINT IF EXISTS ck_product_media_youtube_duration');
        DB::statement('ALTER TABLE product_media DROP CONSTRAINT IF EXISTS ck_product_media_video_duration');

        Schema::table('product_media', function (Blueprint $table): void {
            $table->dropForeign(['created_by']);
            $table->dropIndex(['tenant_id', 'product_id', 'media_type', 'processing_status']);
            $table->dropColumn(['mime_type', 'byte_size', 'checksum_sha256', 'storage_provider', 'youtube_url', 'validated_at', 'error_code', 'created_by']);
        });
        Schema::table('products', function (Blueprint $table): void {
            $table->dropForeign(['tenant_id', 'category_id']);
            $table->dropForeign(['tenant_id', 'brand_id']);
            $table->dropForeign(['tenant_id', 'collection_id']);
            $table->dropForeign(['tenant_id', 'size_chart_id']);
            $table->dropIndex(['tenant_id', 'category_id', 'product_status']);
            $table->dropIndex(['tenant_id', 'brand_id', 'product_status']);
            $table->dropIndex(['tenant_id', 'collection_id', 'product_status']);
            $table->dropColumn(['category_id', 'brand_id', 'collection_id', 'size_chart_id', 'material_code', 'care_instructions', 'default_locale', 'default_slug', 'seo_title', 'seo_description']);
        });

        foreach ([
            'product_channel_listings', 'barcode_print_templates', 'product_barcodes', 'price_book_entries',
            'price_books', 'product_size_chart_rows', 'product_size_charts', 'product_localizations',
            'product_variant_attribute_values', 'product_attribute_definitions', 'product_collections',
            'product_brands', 'product_categories',
        ] as $table) {
            Schema::dropIfExists($table);
        }
    }
};
