<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class LegalEntity extends Model
{
    use HasUuids, BelongsToTenant;

    protected $fillable = [
        'entity_code', 'legal_name', 'business_type', 'country_code', 'base_currency',
        'registration_number', 'tax_identifier', 'registered_address', 'is_primary', 'status',
    ];

    protected function casts(): array
    {
        return ['registered_address' => 'array', 'is_primary' => 'boolean'];
    }

    public function branches(): HasMany
    {
        return $this->hasMany(Branch::class);
    }
}
