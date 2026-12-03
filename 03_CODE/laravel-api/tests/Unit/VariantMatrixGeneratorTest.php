<?php

namespace Tests\Unit;

use App\Support\Catalogue\VariantMatrixGenerator;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;

final class VariantMatrixGeneratorTest extends TestCase
{
    public function test_generates_deterministic_size_colour_skus(): void
    {
        $generator = new VariantMatrixGenerator();
        $variants = $generator->generate('CLH-TEE', [
            ['attribute_code' => 'SIZE', 'values' => [
                ['code' => 'S', 'label' => 'Small'], ['code' => 'M', 'label' => 'Medium'],
            ]],
            ['attribute_code' => 'COLOR', 'values' => [
                ['code' => 'BLK', 'label' => 'Black'], ['code' => 'WHT', 'label' => 'White'],
            ]],
        ], 10);

        self::assertSame([
            'CLH-TEE-S-BLK', 'CLH-TEE-S-WHT', 'CLH-TEE-M-BLK', 'CLH-TEE-M-WHT',
        ], array_column($variants, 'sku'));
        self::assertSame(['SIZE', 'COLOR'], array_keys($variants[0]['attributes']));
    }

    public function test_rejects_duplicate_dimension_codes(): void
    {
        $this->expectException(InvalidArgumentException::class);
        (new VariantMatrixGenerator())->generate('CLH', [
            ['attribute_code' => 'SIZE', 'values' => [['code' => 'S', 'label' => 'Small']]],
            ['attribute_code' => 'SIZE', 'values' => [['code' => 'M', 'label' => 'Medium']]],
        ]);
    }

    public function test_rejects_matrix_that_exceeds_limit(): void
    {
        $this->expectException(InvalidArgumentException::class);
        (new VariantMatrixGenerator())->generate('CLH', [
            ['attribute_code' => 'SIZE', 'values' => [['code' => 'S', 'label' => 'Small'], ['code' => 'M', 'label' => 'Medium']]],
            ['attribute_code' => 'COLOR', 'values' => [['code' => 'BLK', 'label' => 'Black']]],
        ], 1);
    }
}
