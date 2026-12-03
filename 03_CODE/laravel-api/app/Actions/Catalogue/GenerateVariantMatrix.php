<?php

namespace App\Actions\Catalogue;

use App\Models\Product;
use App\Models\ProductAttributeDefinition;
use App\Models\ProductVariant;
use App\Support\Catalogue\VariantMatrixGenerator;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Carbon;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;

final class GenerateVariantMatrix
{
    public function __construct(private readonly VariantMatrixGenerator $generator) {}

    public function execute(Product $product, array $data, string $userId, string $idempotencyKey): array
    {
        $tenantId = (string) app(\App\Support\Tenancy\TenantContext::class)->id();
        $payloadHash = hash('sha256', json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));

        return DB::transaction(function () use ($product, $data, $userId, $idempotencyKey, $tenantId, $payloadHash): array {
            DB::table('idempotency_keys')->insertOrIgnore([
                'id' => (string) Str::uuid(), 'tenant_id' => $tenantId, 'user_id' => $userId,
                'idempotency_key' => $idempotencyKey, 'request_hash' => $payloadHash,
                'expires_at' => now()->addDay(), 'created_at' => now(), 'updated_at' => now(),
            ]);
            $idempotency = DB::table('idempotency_keys')->where('tenant_id', $tenantId)
                ->where('idempotency_key', $idempotencyKey)->lockForUpdate()->first();
            if ($idempotency === null) {
                throw new ConflictHttpException('Could not reserve the idempotency key. Retry the request.');
            }
            if ($idempotency->user_id !== $userId) {
                throw new ConflictHttpException('The idempotency key is already owned by another user.');
            }
            if ($idempotency->expires_at !== null && now()->greaterThan(Carbon::parse($idempotency->expires_at))) {
                DB::table('idempotency_keys')->where('id', $idempotency->id)->update([
                    'request_hash' => $payloadHash, 'response_status' => null, 'response_body' => null,
                    'expires_at' => now()->addDay(), 'updated_at' => now(),
                ]);
                $idempotency->request_hash = $payloadHash;
                $idempotency->response_body = null;
            }
            if (! hash_equals((string) $idempotency->request_hash, $payloadHash)) {
                throw new ConflictHttpException('The same idempotency key cannot be reused with a different payload.');
            }
            if ($idempotency->response_body !== null) {
                $body = is_string($idempotency->response_body)
                    ? json_decode($idempotency->response_body, true, 512, JSON_THROW_ON_ERROR)
                    : (array) $idempotency->response_body;
                return ['variants' => $body['variants'], 'idempotent_replay' => true];
            }

            $lockedProduct = Product::query()->lockForUpdate()->findOrFail($product->getKey());
            $dimensions = $data['dimensions'];
            $attributeCodes = array_values(array_unique(array_map(
                static fn (array $dimension): string => strtoupper((string) $dimension['attribute_code']),
                $dimensions
            )));
            $definitions = ProductAttributeDefinition::query()
                ->whereIn('attribute_code', $attributeCodes)
                ->where('applies_to', 'variant')->where('is_variant_dimension', true)
                ->where('status', 'active')->get()->keyBy('attribute_code');
            if ($definitions->count() !== count($attributeCodes)) {
                throw ValidationException::withMessages(['dimensions' => ['Every matrix dimension must reference an active variant-dimension definition.']]);
            }
            foreach ($dimensions as $dimension) {
                $attributeCode = strtoupper((string) $dimension['attribute_code']);
                $definition = $definitions->get($attributeCode);
                if ($definition->is_required && ! isset($dimension['values'])) {
                    throw ValidationException::withMessages(['dimensions' => ["Required dimension {$attributeCode} is missing values."]]);
                }
                $allowed = array_map(static fn ($value): string => strtoupper((string) (is_array($value) ? ($value['code'] ?? '') : $value)), $definition->allowed_values ?? []);
                foreach ($dimension['values'] as $value) {
                    $code = strtoupper((string) $value['code']);
                    $validType = match ($definition->value_type) {
                        'number' => preg_match('/^-?\d{1,12}(?:\.\d{1,6})?$/', $code) === 1,
                        'boolean' => in_array($code, ['TRUE', 'FALSE', '1', '0'], true),
                        'enum' => in_array($code, $allowed, true),
                        default => true,
                    };
                    if (! $validType) {
                        throw ValidationException::withMessages(['dimensions' => ["Value {$code} is invalid for {$attributeCode} ({$definition->value_type})."]]);
                    }
                }
            }
            try {
                $combinations = $this->generator->generate($lockedProduct->style_code, $dimensions, (int) ($data['maximum_variants'] ?? 500));
            } catch (\InvalidArgumentException $exception) {
                throw ValidationException::withMessages(['dimensions' => [$exception->getMessage()]]);
            }

            $skus = array_column($combinations, 'sku');
            $existing = ProductVariant::query()->whereIn('sku', $skus)->pluck('sku')->all();
            if ($existing !== []) {
                throw new ConflictHttpException('One or more generated SKUs already exist: '.implode(', ', $existing));
            }

            $created = [];
            foreach ($combinations as $combination) {
                $attributes = $combination['attributes'];
                $variant = ProductVariant::query()->create([
                    'product_id' => $lockedProduct->getKey(),
                    'sku' => $combination['sku'],
                    'size_code' => $attributes['SIZE']['code'] ?? null,
                    'color_code' => $attributes['COLOR']['code'] ?? null,
                    'attributes' => array_map(static fn (array $value): string => $value['code'], $attributes),
                    'variant_status' => 'active',
                ]);
                foreach ($attributes as $attributeCode => $value) {
                    $definition = $definitions->get($attributeCode) ?? ProductAttributeDefinition::query()->where('attribute_code', $attributeCode)->firstOrFail();
                    $variant->attributeValues()->create([
                        'attribute_definition_id' => $definition->getKey(),
                        'value_code' => $value['code'],
                        'value_label' => $value['label'],
                    ]);
                }
                $created[] = ['id' => $variant->getKey(), 'sku' => $variant->sku, 'attributes' => $variant->attributes];
            }

            $response = ['variants' => $created];
            DB::table('idempotency_keys')->where('id', $idempotency->id)->update([
                'response_status' => 201, 'response_body' => json_encode($response, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR),
                'updated_at' => now(),
            ]);
            return ['variants' => $created, 'idempotent_replay' => false];
        }, attempts: 3);
    }
}
