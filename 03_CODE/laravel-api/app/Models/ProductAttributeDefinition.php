<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

final class ProductAttributeDefinition extends Model
{
    use HasUuids, BelongsToTenant;
    protected $table = 'product_attribute_definitions';
    protected $fillable = ['attribute_code', 'label', 'applies_to', 'value_type', 'allowed_values', 'is_required', 'is_filterable', 'is_variant_dimension', 'status'];
    protected function casts(): array { return ['allowed_values' => 'array', 'is_required' => 'boolean', 'is_filterable' => 'boolean', 'is_variant_dimension' => 'boolean']; }
    public function values(): HasMany { return $this->hasMany(ProductVariantAttributeValue::class, 'attribute_definition_id'); }
}
