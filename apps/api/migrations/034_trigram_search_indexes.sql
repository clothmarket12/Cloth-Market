-- 034_trigram_search_indexes.sql
-- Audit cycle 4: SKU and barcode substring search (ILIKE '%…%') scans
-- variants/barcodes per tenant. Trigram GIN indexes (pg_trgm is already in
-- use for products.name) make those filters index-assisted.
CREATE INDEX IF NOT EXISTS variants_sku_trgm_idx ON variants USING gin (sku gin_trgm_ops);
CREATE INDEX IF NOT EXISTS barcodes_code_trgm_idx ON barcodes USING gin (code gin_trgm_ops);
