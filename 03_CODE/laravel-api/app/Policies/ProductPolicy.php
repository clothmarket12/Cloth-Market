<?php

namespace App\Policies;

use App\Models\Product;
use App\Models\User;
use App\Support\Authorization\MembershipAuthorization;
use App\Support\Tenancy\TenantContext;

class ProductPolicy
{
    public function __construct(
        private readonly TenantContext $tenantContext,
        private readonly MembershipAuthorization $authorization,
    ) {}

    public function viewAny(User $user): bool { return $this->authorization->allows($user, 'catalogue.products.read'); }
    public function create(User $user): bool { return $this->authorization->allows($user, 'catalogue.products.create'); }
    public function update(User $user, Product $product): bool
    {
        return $this->belongsToActiveTenant($product) && $this->authorization->allows($user, 'catalogue.products.update');
    }
    public function view(User $user, Product $product): bool
    {
        return $this->belongsToActiveTenant($product) && $this->authorization->allows($user, 'catalogue.products.read');
    }
    public function manageVariants(User $user, Product $product): bool
    {
        return $this->belongsToActiveTenant($product) && $this->authorization->allows($user, 'catalogue.variants.manage');
    }
    public function manageMedia(User $user, Product $product): bool
    {
        return $this->belongsToActiveTenant($product) && $this->authorization->allows($user, 'catalogue.products.manage_media');
    }
    public function publish(User $user, Product $product): bool
    {
        return $this->belongsToActiveTenant($product) && $this->authorization->allows($user, 'catalogue.products.publish');
    }
    public function manageTaxonomy(User $user): bool { return $this->authorization->allows($user, 'catalogue.taxonomy.manage'); }
    public function readTaxonomy(User $user): bool { return $this->authorization->allows($user, 'catalogue.taxonomy.read') || $this->authorization->allows($user, 'catalogue.products.read'); }
    public function manageAttributes(User $user): bool { return $this->authorization->allows($user, 'catalogue.attributes.manage'); }
    public function managePrices(User $user): bool { return $this->authorization->allows($user, 'catalogue.prices.manage'); }
    public function readPrices(User $user): bool { return $this->authorization->allows($user, 'catalogue.prices.read'); }
    public function manageBarcodes(User $user): bool { return $this->authorization->allows($user, 'catalogue.barcodes.manage'); }
    public function readBarcodes(User $user): bool { return $this->authorization->allows($user, 'catalogue.barcodes.read'); }

    private function belongsToActiveTenant(Product $product): bool
    {
        return $this->tenantContext->id() !== null && $this->tenantContext->id() === $product->tenant_id;
    }
}
