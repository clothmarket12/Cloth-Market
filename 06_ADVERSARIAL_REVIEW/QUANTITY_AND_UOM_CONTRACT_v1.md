# Quantity and unit-of-measure contract v1

## Canonical representation

- Cloud/PostgreSQL canonical quantities are `NUMERIC(18,4)`.
- All quantity-bearing API fields are decimal **strings**, never JSON floating-point numbers, with 0–4 fractional digits (for example `"1"`, `"1.2500"`).
- Local mobile SQLite and desktop PostgreSQL store `quantity_scaled` as signed 64-bit integer where `quantity_scaled = quantity × 10,000`.
- The maximum `NUMERIC(18,4)` quantity scales to at most `999999999999999999`, which fits in signed 64-bit integer.
- Convert by decimal-string parsing/integer arithmetic only. Do not use `float`, `double`, JavaScript `Number`, or locale-dependent parsing for inventory quantities.
- UOM code is mandatory on sale-line and inventory movements. `piece` is indivisible; length/weight/volume UOMs may use up to four decimal places. Each SKU has one base UOM; conversions require an explicit rational conversion record and effective dates.
- Quantity scale is not a currency scale. Money uses currency minor units locally and exact currency-specific decimal scale in the cloud.

## Validation rules

- Reject more than four decimal places; do not silently round.
- Reject values <= 0 for sale lines; inventory adjustments may be signed movements but must have a non-zero absolute quantity.
- Reject out-of-range values before multiplying by 10,000.
- Preserve original normalized decimal string in command payload and journal/sale snapshot for audit; local integer is the calculation/storage form.

`tools/validate_quantity_contract.py` provides deterministic static/sample conversion checks. Product-specific UOM conversion behavior remains a future inventory-domain test suite.


## v3.11 executable reference

`03_CODE/laravel-api/app/Support/Quantities/ExactQuantity.php` provides a PHP 8.4 fixed-scale integer value object, strict decimal parsing, checked int64 bounds and exact rational conversion without float arithmetic. `UnitConversion` adds an explicit effective-date window. Run `php tools/test_quantity_exact.php` for a standalone regression check; PHPUnit mirrors the cases in `tests/Unit/ExactQuantityTest.php`. Product/SKU base-UOM tables and approval workflows remain part of the full inventory module.
