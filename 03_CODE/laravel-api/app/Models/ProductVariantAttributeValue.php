<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

final class ProductVariantAttributeValue extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['variant_id', 'attribute_definition_id', 'value_code', 'value_label', 'value_data'];
    protected function casts(): array { return ['value_data' => 'array']; }
    public function variant(): BelongsTo { return $this->belongsTo(ProductVariant::class); }
    public function definition(): BelongsTo { return $this->belongsTo(ProductAttributeDefinition::class, 'attribute_definition_id'); }
}
