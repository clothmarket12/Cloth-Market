#!/usr/bin/env python3
"""Validate the safe, non-secret Laravel environment template used by CI."""
from pathlib import Path

root = Path(__file__).resolve().parents[1]
api = root / '03_CODE/laravel-api'
env_example = api / '.env.example'
assert env_example.is_file(), 'Missing .env.example; clean CI bootstrap cannot run'
text = env_example.read_text(encoding='utf-8')
values = {}
for line in text.splitlines():
    line = line.strip()
    if not line or line.startswith('#') or '=' not in line:
        continue
    key, value = line.split('=', 1)
    values[key.strip()] = value.strip().strip('"\'')
required = {
    'APP_NAME', 'APP_ENV', 'APP_KEY', 'APP_DEBUG', 'APP_URL',
    'DB_CONNECTION', 'DB_HOST', 'DB_PORT', 'DB_DATABASE', 'DB_USERNAME', 'DB_PASSWORD',
    'DB_MIGRATION_HOST', 'DB_MIGRATION_PORT', 'DB_MIGRATION_DATABASE',
    'DB_MIGRATION_USERNAME', 'DB_MIGRATION_PASSWORD', 'DB_MIGRATION_SSLMODE',
    'CACHE_STORE', 'SESSION_DRIVER', 'QUEUE_CONNECTION', 'MAIL_MAILER',
}
missing = sorted(required - values.keys())
assert not missing, f'.env.example missing required keys: {missing}'
assert values['DB_CONNECTION'] == 'pgsql'
assert values['DB_USERNAME'] == 'clothhub_app'
assert values['DB_MIGRATION_USERNAME'] == 'clothhub_migrator'
assert values['DB_USERNAME'] != values['DB_MIGRATION_USERNAME']
assert values['APP_KEY'] == '', 'APP_KEY must be generated locally, not committed'
for key, value in values.items():
    if any(term in key for term in ('PASSWORD', 'SECRET', 'TOKEN', 'PRIVATE_KEY')):
        assert value == '', f'{key} must be blank in the sample template'
ignore = (api / '.gitignore').read_text(encoding='utf-8')
assert '/.env' in ignore, 'Real .env must remain ignored by Git'
assert 'CONTROL_DB_CONNECTION' not in text
assert 'pgsql_control' not in (api / 'config/database.php').read_text(encoding='utf-8')
print(f'PASS: .env.example bootstrap template has {len(values)} keys, role split and no secrets')
