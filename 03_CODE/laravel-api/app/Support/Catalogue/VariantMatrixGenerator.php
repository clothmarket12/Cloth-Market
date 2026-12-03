<?php

namespace App\Support\Catalogue;

use InvalidArgumentException;

/**
 * Pure deterministic apparel SKU matrix generator. It performs no database writes.
 * SKU identities are derived from immutable style code + normalized dimension codes.
 */
final class VariantMatrixGenerator
{
    public function generate(string $styleCode, array $dimensions, int $maximumVariants = 500): array
    {
        $style = $this->token($styleCode, 'style code');
        if ($dimensions === [] || count($dimensions) > 6) {
            throw new InvalidArgumentException('A variant matrix requires between 1 and 6 dimensions.');
        }

        $seenAttributes = [];
        $normalizedDimensions = [];
        foreach ($dimensions as $dimension) {
            $attribute = $this->token((string) ($dimension['attribute_code'] ?? ''), 'attribute code');
            if (isset($seenAttributes[$attribute])) {
                throw new InvalidArgumentException("Duplicate matrix dimension: {$attribute}.");
            }
            $seenAttributes[$attribute] = true;

            $values = $dimension['values'] ?? null;
            if (! is_array($values) || $values === [] || count($values) > 100) {
                throw new InvalidArgumentException("Dimension {$attribute} must contain between 1 and 100 values.");
            }
            $seenValues = [];
            $normalizedValues = [];
            foreach ($values as $value) {
                $code = $this->token((string) ($value['code'] ?? ''), 'dimension value code');
                $label = trim((string) ($value['label'] ?? ''));
                $labelLength = function_exists('mb_strlen') ? mb_strlen($label, 'UTF-8') : strlen($label);
                if ($label === '' || $labelLength > 180) {
                    throw new InvalidArgumentException('Dimension value labels must be 1 to 180 characters.');
                }
                if (isset($seenValues[$code])) {
                    throw new InvalidArgumentException("Duplicate value {$code} in dimension {$attribute}.");
                }
                $seenValues[$code] = true;
                $normalizedValues[] = ['code' => $code, 'label' => $label];
            }
            $normalizedDimensions[] = ['attribute_code' => $attribute, 'values' => $normalizedValues];
        }

        $count = 1;
        foreach ($normalizedDimensions as $dimension) {
            $count *= count($dimension['values']);
            if ($count > $maximumVariants) {
                throw new InvalidArgumentException("Variant matrix exceeds the maximum of {$maximumVariants} combinations.");
            }
        }

        $combinations = [[]];
        foreach ($normalizedDimensions as $dimension) {
            $expanded = [];
            foreach ($combinations as $combination) {
                foreach ($dimension['values'] as $value) {
                    $copy = $combination;
                    $copy[$dimension['attribute_code']] = $value;
                    $expanded[] = $copy;
                }
            }
            $combinations = $expanded;
        }

        $seenSkus = [];
        $variants = [];
        foreach ($combinations as $combination) {
            $tokens = array_map(static fn (array $value): string => $value['code'], array_values($combination));
            $sku = $style.'-'.implode('-', $tokens);
            if (strlen($sku) > 100) {
                throw new InvalidArgumentException('Generated SKU exceeds the 100-character limit. Shorten style or dimension codes.');
            }
            if (isset($seenSkus[$sku])) {
                throw new InvalidArgumentException("The matrix generates a duplicate SKU: {$sku}.");
            }
            $seenSkus[$sku] = true;
            $variants[] = ['sku' => $sku, 'attributes' => $combination];
        }

        return $variants;
    }

    private function token(string $value, string $label): string
    {
        $normalized = strtoupper(trim($value));
        if ($normalized === '' || ! preg_match('/^[A-Z0-9][A-Z0-9._-]{0,39}$/', $normalized)) {
            throw new InvalidArgumentException("Invalid {$label}; use 1-40 letters, numbers, dot, underscore or hyphen.");
        }
        return $normalized;
    }
}
