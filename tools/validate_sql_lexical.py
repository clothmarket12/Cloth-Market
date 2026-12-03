#!/usr/bin/env python3
"""Lightweight SQL lexical checks (quotes, dollar-quoted blocks, comments, parentheses).
This is not a PostgreSQL parser or substitute for executing migrations/overlays on PG16.
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
API = ROOT / '03_CODE/laravel-api'


def check_sql(label: str, source: str) -> None:
    i = 0
    n = len(source)
    parens = []
    state = 'code'
    block_depth = 0
    dollar_end = None
    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ''
        if state == 'line_comment':
            if ch == '\n':
                state = 'code'
            i += 1
            continue
        if state == 'block_comment':
            if ch == '/' and nxt == '*':
                block_depth += 1
                i += 2
                continue
            if ch == '*' and nxt == '/':
                block_depth -= 1
                i += 2
                if block_depth == 0:
                    state = 'code'
                continue
            i += 1
            continue
        if state == 'single_quote':
            if ch == "'":
                if nxt == "'":
                    i += 2
                    continue
                state = 'code'
            elif ch == '\\' and nxt:
                # PostgreSQL standard strings do not treat backslash as escape, but
                # E'...' strings do. Skipping the escaped byte is conservative here.
                i += 2
                continue
            i += 1
            continue
        if state == 'double_quote':
            if ch == '"':
                if nxt == '"':
                    i += 2
                    continue
                state = 'code'
            i += 1
            continue
        if state == 'dollar_quote':
            if source.startswith(dollar_end, i):
                i += len(dollar_end)
                state = 'code'
                dollar_end = None
            else:
                i += 1
            continue

        # code state
        if ch == '-' and nxt == '-':
            state = 'line_comment'
            i += 2
            continue
        if ch == '/' and nxt == '*':
            state = 'block_comment'
            block_depth = 1
            i += 2
            continue
        if ch == "'":
            state = 'single_quote'
            i += 1
            continue
        if ch == '"':
            state = 'double_quote'
            i += 1
            continue
        if ch == '$':
            match = re.match(r'\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$', source[i:])
            if match:
                dollar_end = match.group(0)
                state = 'dollar_quote'
                i += len(dollar_end)
                continue
        if ch == '(':
            parens.append(i)
        elif ch == ')':
            if not parens:
                raise AssertionError(f'{label}: unmatched closing parenthesis at byte {i}')
            parens.pop()
        i += 1

    if state in {'single_quote', 'double_quote', 'dollar_quote', 'block_comment'}:
        raise AssertionError(f'{label}: unterminated lexical construct ({state})')
    if parens:
        raise AssertionError(f'{label}: {len(parens)} unmatched opening parenthesis(es)')


sql_paths = [
    API / 'database/reference/rls_app_role_policies.sql',
    API / 'database/reference/rls_m2_identity_tenant_policies.sql',
    API / 'database/reference/grant_runtime_role.sql',
    API / 'database/reference/bootstrap_platform_membership.sql',
    API / 'database/tests/ci_create_rls_test_role.sql',
    API / 'database/tests/verify_runtime_role_grants.sql',
    API / 'database/tests/tenant_onboarding_negative.sql',
    API / 'database/tests/semantic_constraints_negative.sql',
    API / 'database/tests/accounting_posting_guards_negative.sql',
    API / 'database/tests/ci_grant_reference_finance_test_role.sql',
    API / 'database/tests/catalogue_constraints_negative.sql',
]
for path in sql_paths:
    assert path.is_file(), f'Missing SQL artifact: {path.relative_to(ROOT)}'
    check_sql(str(path.relative_to(ROOT)), path.read_text())

# Include PostgreSQL heredoc blocks embedded in Laravel migrations.
for path in sorted((API / 'database/migrations').glob('*.php')):
    text = path.read_text()
    blocks = re.findall(r"<<<'SQL'\s*\n(.*?)\n\s*SQL\)", text, flags=re.S)
    for number, block in enumerate(blocks, start=1):
        check_sql(f'{path.relative_to(ROOT)} heredoc #{number}', block)

print(f'PASS: SQL lexical balance for {len(sql_paths)} .sql files and PostgreSQL heredoc blocks in Laravel migrations')
print('NOTE: lexical balance only; PostgreSQL 16 execution remains mandatory.')
