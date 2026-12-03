<?php

namespace App\Support\Quantities;

use DateTimeImmutable;
use InvalidArgumentException;

/** Versioned rational UOM conversion with an explicit inclusive effective-date window. */
final readonly class UnitConversion
{
    public function __construct(
        public string $fromUom,
        public string $toUom,
        public int $numerator,
        public int $denominator,
        public DateTimeImmutable $effectiveFrom,
        public ?DateTimeImmutable $effectiveUntil = null,
    ) {
        if ($fromUom === '' || $toUom === '' || $fromUom === $toUom || $numerator <= 0 || $denominator <= 0) {
            throw new InvalidArgumentException('Invalid UOM conversion definition.');
        }
        if ($effectiveUntil !== null && $effectiveUntil < $effectiveFrom) {
            throw new InvalidArgumentException('UOM conversion effectiveUntil precedes effectiveFrom.');
        }
    }

    public function convert(ExactQuantity $quantity, DateTimeImmutable $at): ExactQuantity
    {
        if ($at < $this->effectiveFrom || ($this->effectiveUntil !== null && $at > $this->effectiveUntil)) {
            throw new InvalidArgumentException('UOM conversion is not effective at the requested timestamp.');
        }
        return $quantity->convert($this->numerator, $this->denominator);
    }
}
