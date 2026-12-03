<?php
require __DIR__.'/../03_CODE/laravel-api/app/Support/Quantities/ExactQuantity.php';
require __DIR__.'/../03_CODE/laravel-api/app/Support/Quantities/UnitConversion.php';
use App\Support\Quantities\ExactQuantity;
use App\Support\Quantities\UnitConversion;
$cases = ['1'=>10000, '1.2345'=>12345, '0.0001'=>1, '99999999999999.9999'=>999999999999999999, '-2.5'=>-25000];
foreach ($cases as $input=>$expected) { if (ExactQuantity::fromDecimal($input)->scaled() !== $expected) throw new RuntimeException("Quantity conversion failed: {$input}"); }
$conv = new UnitConversion('meter','centimeter',100,1,new DateTimeImmutable('2026-01-01T00:00:00Z'));
if ($conv->convert(ExactQuantity::fromDecimal('1.25'), new DateTimeImmutable('2026-06-01T00:00:00Z'))->toDecimalString() !== '125') throw new RuntimeException('UOM conversion failed');
foreach (['1.00001','1e3','-01.2','999999999999999.0000'] as $bad) { try { ExactQuantity::fromDecimal($bad); throw new RuntimeException("Accepted invalid quantity {$bad}"); } catch (InvalidArgumentException) {} }
try { ExactQuantity::fromDecimal('0.0001')->convert(1,3); throw new RuntimeException('Accepted inexact UOM conversion'); } catch (InvalidArgumentException) {}
try { $conv->convert(ExactQuantity::fromDecimal('1'), new DateTimeImmutable('2025-12-31T23:59:59Z')); throw new RuntimeException('Accepted out-of-window UOM conversion'); } catch (InvalidArgumentException) {}
echo "PASS: PHP exact quantity parsing, signed values, rational UOM conversion, range/precision/date rejection\n";
