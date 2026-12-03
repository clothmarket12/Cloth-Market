<?php

namespace App\Support\OfflineSync;

use InvalidArgumentException;
use JsonException;
use stdClass;

/**
 * Deterministic JSON serialization for ClothHub signed batches.
 * Protocol subset: ASCII property names, JSON integers within IEEE-754 safe range,
 * strings/booleans/null/arrays/objects. Business decimals must be strings.
 */
final class CanonicalJson
{
    private const MAX_SAFE_INTEGER = 9007199254740991;
    private const JSON_FLAGS = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_LINE_TERMINATORS | JSON_THROW_ON_ERROR;

    public static function encode(mixed $value): string
    {
        if ($value instanceof stdClass) {
            $properties = get_object_vars($value);
            foreach (array_keys($properties) as $key) {
                if (! preg_match('/\A[A-Za-z0-9_:-]+\z/D', (string) $key)) {
                    throw new InvalidArgumentException('Signed protocol object keys must use the ASCII ClothHub field-name alphabet.');
                }
            }
            ksort($properties, SORT_STRING);
            $pairs = [];
            foreach ($properties as $key => $item) {
                $pairs[] = self::encode((string) $key).':'.self::encode($item);
            }
            return '{'.implode(',', $pairs).'}';
        }
        if (is_array($value)) {
            if (! array_is_list($value)) {
                throw new InvalidArgumentException('Associative PHP arrays are not accepted; decode JSON objects as stdClass.');
            }
            return '['.implode(',', array_map(self::encode(...), $value)).']';
        }
        if (is_string($value)) {
            try { return json_encode($value, self::JSON_FLAGS); }
            catch (JsonException $e) { throw new InvalidArgumentException('Signed JSON contains an invalid string.', 0, $e); }
        }
        if (is_int($value)) {
            if ($value > self::MAX_SAFE_INTEGER || $value < -self::MAX_SAFE_INTEGER) {
                throw new InvalidArgumentException('Signed JSON integers must remain within the interoperable safe-integer range.');
            }
            return (string) $value;
        }
        if (is_float($value)) {
            throw new InvalidArgumentException('Floating-point JSON numbers are forbidden in signed batches; encode decimal business values as strings.');
        }
        if (is_bool($value)) { return $value ? 'true' : 'false'; }
        if ($value === null) { return 'null'; }
        throw new InvalidArgumentException('Unsupported value in signed protocol JSON.');
    }
}
