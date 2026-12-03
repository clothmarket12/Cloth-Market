<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class TenantOnboardingIdempotency extends Model
{
    use HasUuids, BelongsToTenant;

    protected $table = 'tenant_onboarding_idempotency';

    protected $fillable = ['user_id', 'idempotency_key', 'request_hash', 'submission_id'];
}
