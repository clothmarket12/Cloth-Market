<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

final class PriceBook extends Model
{
    use HasUuids, BelongsToTenant;
    protected $fillable = ['branch_id', 'book_code', 'name', 'price_type', 'currency_code', 'scope_type', 'channel_code', 'priority', 'status', 'starts_at', 'ends_at'];
    protected function casts(): array { return ['starts_at' => 'datetime', 'ends_at' => 'datetime']; }
    public function entries(): HasMany { return $this->hasMany(PriceBookEntry::class); }
}
