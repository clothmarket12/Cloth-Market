<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** Platform roles are separate from tenant roles and must be provisioned out-of-band. */
class PlatformMembership extends Model
{
    use HasUuids;

    protected $fillable = ['user_id', 'role_key', 'status', 'effective_from', 'effective_to'];

    protected function casts(): array
    {
        return ['effective_from' => 'datetime', 'effective_to' => 'datetime'];
    }
}
