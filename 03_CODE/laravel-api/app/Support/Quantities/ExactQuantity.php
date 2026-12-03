<?php

namespace App\Support\Quantities;

use InvalidArgumentException;

/** Fixed-scale quantity (NUMERIC(18,4)) without binary floating-point arithmetic. */
final readonly class ExactQuantity
{
    public const SCALE = 10_000;
    public const MAX_ABS_SCALED = 999_999_999_999_999_999;

    private function __construct(private int $scaled) {}

    public static function fromDecimal(string $value): self
    {
        if (! preg_match('/\A(-?)(0|[1-9][0-9]*)(?:\.([0-9]{1,4}))?\z/D', $value, $m)) {
            throw new InvalidArgumentException('Quantity must be a normalized decimal string with at most four fractional digits.');
        }
        $wholeText = $m[2];
        if (strlen($wholeText) > 14) {
            throw new InvalidArgumentException('Quantity exceeds NUMERIC(18,4) range.');
        }
        $whole = (int) $wholeText;
        $fraction = (int) str_pad($m[3] ?? '', 4, '0');
        $scaled = ($whole * self::SCALE) + $fraction;
        if ($scaled > self::MAX_ABS_SCALED) {
            throw new InvalidArgumentException('Quantity exceeds NUMERIC(18,4) range.');
        }
        if (($m[1] ?? '') === '-') {
            $scaled *= -1;
        }
        return new self($scaled);
    }

    public static function fromScaled(int $scaled): self
    {
        if ($scaled > self::MAX_ABS_SCALED || $scaled < -self::MAX_ABS_SCALED) {
            throw new InvalidArgumentException('Scaled quantity exceeds NUMERIC(18,4) range.');
        }
        return new self($scaled);
    }

    public function scaled(): int { return $this->scaled; }

    public function toDecimalString(bool $trimFraction = true): string
    {
        $negative = $this->scaled < 0;
        $absolute = abs($this->scaled);
        $whole = intdiv($absolute, self::SCALE);
        $fraction = str_pad((string) ($absolute % self::SCALE), 4, '0', STR_PAD_LEFT);
        if ($trimFraction) {
            $fraction = rtrim($fraction, '0');
        }
        $value = (string) $whole.($fraction === '' ? '' : '.'.$fraction);
        return ($negative && $absolute !== 0 ? '-' : '').$value;
    }

    /** Apply an exact rational conversion factor. Results must fit four decimals exactly. */
    public function convert(int $numerator, int $denominator): self
    {
        if ($numerator <= 0 || $denominator <= 0) {
            throw new InvalidArgumentException('UOM conversion ratio must be positive.');
        }
        $a = $numerator; $b = $denominator;
        $gcd = self::gcd($a, $b);
        $a = intdiv($a, $gcd); $b = intdiv($b, $gcd);
        $absolute = abs($this->scaled);
        $gcdQuantity = self::gcd($absolute, $b);
        $quantityPart = intdiv($absolute, $gcdQuantity);
        $denominatorPart = intdiv($b, $gcdQuantity);
        if ($denominatorPart !== 1) {
            throw new InvalidArgumentException('UOM conversion would require rounding beyond four decimal places.');
        }
        if ($quantityPart !== 0 && $a > intdiv(self::MAX_ABS_SCALED, $quantityPart)) {
            throw new InvalidArgumentException('Converted quantity exceeds NUMERIC(18,4) range.');
        }
        $result = $quantityPart * $a;
        if ($this->scaled < 0) { $result *= -1; }
        return self::fromScaled($result);
    }

    private static function gcd(int $a, int $b): int
    {
        $a = abs($a); $b = abs($b);
        while ($b !== 0) { [$a, $b] = [$b, $a % $b]; }
        return max(1, $a);
    }
}
