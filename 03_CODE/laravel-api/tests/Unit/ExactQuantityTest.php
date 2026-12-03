<?php
namespace Tests\Unit;
use App\Support\Quantities\ExactQuantity;
use App\Support\Quantities\UnitConversion;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;
class ExactQuantityTest extends TestCase
{
    public function test_exact_decimal_and_rational_conversion(): void
    {
        $this->assertSame(12345, ExactQuantity::fromDecimal('1.2345')->scaled());
        $this->assertSame('125', (new UnitConversion('m','cm',100,1,new \DateTimeImmutable('2026-01-01Z')))
            ->convert(ExactQuantity::fromDecimal('1.25'), new \DateTimeImmutable('2026-02-01Z'))->toDecimalString());
    }
    public function test_invalid_precision_range_and_inexact_conversion_are_rejected(): void
    {
        foreach (['1.00001','1e3','01.2','999999999999999.0000'] as $value) {
            try { ExactQuantity::fromDecimal($value); $this->fail('Invalid quantity accepted: '.$value); }
            catch (InvalidArgumentException) { $this->assertTrue(true); }
        }
        $this->expectException(InvalidArgumentException::class);
        ExactQuantity::fromDecimal('0.0001')->convert(1,3);
    }
}
