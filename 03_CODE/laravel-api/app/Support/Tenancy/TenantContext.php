<?php

namespace App\Support\Tenancy;

use App\Models\Tenant;

final class TenantContext
{
    private ?Tenant $tenant = null;

    public function set(Tenant $tenant): void
    {
        $this->tenant = $tenant;
    }

    public function tenant(): ?Tenant
    {
        return $this->tenant;
    }

    public function id(): ?string
    {
        return $this->tenant?->getKey();
    }

    public function countryCode(): ?string
    {
        return $this->tenant?->country_code;
    }

    public function clear(): void
    {
        $this->tenant = null;
    }
}
