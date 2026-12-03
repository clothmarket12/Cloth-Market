<?php
require __DIR__.'/../03_CODE/laravel-api/app/Support/Catalogue/VariantMatrixGenerator.php';

use App\Support\Catalogue\VariantMatrixGenerator;

$generator = new VariantMatrixGenerator();
$rows = $generator->generate('CLH-TEE', [
    ['attribute_code' => 'SIZE', 'values' => [
        ['code' => 'S', 'label' => 'Small'], ['code' => 'M', 'label' => 'Medium'],
    ]],
    ['attribute_code' => 'COLOR', 'values' => [
        ['code' => 'BLK', 'label' => 'Black'], ['code' => 'WHT', 'label' => 'White'],
    ]],
], 10);

$expected = ['CLH-TEE-S-BLK', 'CLH-TEE-S-WHT', 'CLH-TEE-M-BLK', 'CLH-TEE-M-WHT'];
$actual = array_column($rows, 'sku');
if ($actual !== $expected) {
    fwrite(STDERR, "Unexpected SKU matrix: ".json_encode($actual)."\n");
    exit(1);
}

$invalidCases = [
    fn () => $generator->generate('CLH', [
        ['attribute_code' => 'SIZE', 'values' => [['code' => 'S', 'label' => 'Small']]],
        ['attribute_code' => 'SIZE', 'values' => [['code' => 'M', 'label' => 'Medium']]],
    ]),
    fn () => $generator->generate('CLH', [
        ['attribute_code' => 'SIZE', 'values' => [['code' => 'S', 'label' => 'Small'], ['code' => 'S', 'label' => 'Small']]],
    ]),
    fn () => $generator->generate('CLH', [
        ['attribute_code' => 'SIZE', 'values' => [['code' => 'S', 'label' => 'Small'], ['code' => 'M', 'label' => 'Medium']]],
        ['attribute_code' => 'COLOR', 'values' => [['code' => 'BLK', 'label' => 'Black']]],
    ], 1),
];
foreach ($invalidCases as $index => $case) {
    try { $case(); } catch (InvalidArgumentException) { continue; }
    fwrite(STDERR, "Invalid test case {$index} was accepted.\n");
    exit(1);
}

echo "Variant matrix generator checks passed (4 deterministic SKUs; 3 invalid cases rejected).\n";
