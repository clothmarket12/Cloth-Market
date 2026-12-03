<?php

namespace App\Models;

use App\Support\Tenancy\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class TenantOnboardingSubmission extends Model
{
    use HasUuids, BelongsToTenant;

    protected $fillable = ['submission_no', 'submitted_by', 'profile_snapshot', 'status', 'submitted_at'];

    protected function casts(): array
    {
        return ['profile_snapshot' => 'array', 'submitted_at' => 'datetime'];
    }
}
