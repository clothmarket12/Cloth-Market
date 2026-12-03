<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Tenant extends Model
{
    use HasUuids;

    protected $fillable = ['country_code', 'tenant_slug', 'display_name', 'status', 'owner_user_id', 'terms_accepted_at', 'terms_version', 'submitted_at', 'verified_at', 'verified_by', 'restriction_reason'];

    protected function casts(): array { return ['terms_accepted_at' => 'datetime', 'submitted_at' => 'datetime', 'verified_at' => 'datetime']; }

    public function memberships(): HasMany { return $this->hasMany(TenantMembership::class); }
    public function products(): HasMany { return $this->hasMany(Product::class); }
    public function legalEntities(): HasMany { return $this->hasMany(LegalEntity::class); }
    public function branches(): HasMany { return $this->hasMany(Branch::class); }
    public function onboardingSubmissions(): HasMany { return $this->hasMany(TenantOnboardingSubmission::class); }
}
