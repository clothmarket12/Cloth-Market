<?php

namespace App\Actions\Catalogue;

use App\Models\Product;
use App\Models\ProductAttributeDefinition;
use App\Models\ProductVariant;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

final class CreateProductVariant
{
    public function execute(Product $product, array $data): ProductVariant
    {
        return DB::transaction(function () use ($product, $data): ProductVariant {
            Product::query()->lockForUpdate()->findOrFail($product->getKey());
            $attributes = $this->normalizeAttributes((array) ($data['attributes'] ?? []));
            $variant = ProductVariant::query()->create([
                'product_id' => $product->getKey(),
                'sku' => strtoupper(trim($data['sku'])),
                'size_code' => $attributes['SIZE']['code'] ?? ($data['size_code'] ?? null),
                'color_code' => $attributes['COLOR']['code'] ?? ($data['color_code'] ?? null),
                'attributes' => array_map(static fn (array $value): string => $value['code'], $attributes),
                'variant_status' => 'active',
            ]);
            foreach ($attributes as $attributeCode => $value) {
                $definition = ProductAttributeDefinition::query()
                    ->where('attribute_code', $attributeCode)
                    ->where('applies_to', 'variant')
                    ->where('status', 'active')
                    ->first();
                if ($definition === null) {
                    throw ValidationException::withMessages(["attributes.{$attributeCode}" => ['Unknown or inactive variant attribute.']]);
                }
                $this->assertAllowedValue($definition, $value['code']);
                $variant->attributeValues()->create([
                    'attribute_definition_id' => $definition->getKey(),
                    'value_code' => $value['code'],
                    'value_label' => $value['label'],
                ]);
            }
            return $variant->load('attributeValues.definition');
        }, attempts: 3);
    }

    private function normalizeAttributes(array $attributes): array
    {
        $normalized = [];
        foreach ($attributes as $code => $value) {
            $attributeCode = strtoupper((string) $code);
            if (! is_array($value) || ! isset($value['code'], $value['label'])) {
                throw ValidationException::withMessages(["attributes.{$attributeCode}" => ['Each attribute requires code and label.']]);
            }
            $normalized[$attributeCode] = ['code' => strtoupper(trim((string) $value['code'])), 'label' => trim((string) $value['label'])];
        }
        return $normalized;
    }

    private function assertAllowedValue(ProductAttributeDefinition $definition, string $valueCode): void
    {
        if ($definition->value_type !== 'enum') {
            return;
        }
        $allowed = array_map(static fn ($value): string => strtoupper((string) (is_array($value) ? ($value['code'] ?? '') : $value)), $definition->allowed_values ?? []);
        if (! in_array(strtoupper($valueCode), $allowed, true)) {
            throw ValidationException::withMessages(['attributes.'.$definition->attribute_code => ['The value is not in the configured attribute vocabulary.']]);
        }
    }
}
