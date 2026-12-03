#!/usr/bin/env python3
"""Exact decimal-string to quantity_scaled converter and boundary tests."""
from decimal import Decimal
import re

SCALE = 10_000
MAX_SCALED = 999_999_999_999_999_999

def to_scaled(value: str) -> int:
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?", value):
        raise ValueError('quantity must be a normalized decimal string with at most four decimal places')
    whole, dot, fraction = value.partition('.')
    scaled = int(whole) * SCALE + int((fraction + '0000')[:4])
    if scaled > MAX_SCALED:
        raise ValueError('quantity exceeds NUMERIC(18,4) scaled int64 range')
    return scaled

assert to_scaled('1') == 10000
assert to_scaled('1.2345') == 12345
assert to_scaled('0.0001') == 1
assert to_scaled('99999999999999.9999') == MAX_SCALED
for invalid in ('1.00001', '1e3', '-1', '01.2', '1,25', '999999999999999.0000'):
    try:
        to_scaled(invalid)
        raise AssertionError(f'accepted invalid quantity {invalid}')
    except ValueError:
        pass
print('PASS: exact quantity scaling, NUMERIC(18,4) boundary, and invalid decimal rejection')
