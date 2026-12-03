<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

final class PriceBookEntry extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['price_book_id', 'variant_id', 'amount', 'compare_at_amount', 'valid_from', 'valid_until', 'created_by'];
    protected function casts(): array { return ['amount' => 'decimal:4', 'compare_at_amount' => 'decimal:4', 'valid_from' => 'datetime', 'valid_until' => 'datetime']; }
    public function priceBook(): BelongsTo { return $this->belongsTo(PriceBook::class); }
    public function variant(): BelongsTo { return $this->belongsTo(ProductVariant::class); }
}
