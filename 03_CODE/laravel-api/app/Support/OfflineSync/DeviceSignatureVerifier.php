<?php

namespace App\Support\OfflineSync;

use InvalidArgumentException;
use stdClass;

/** Verifies signed batch envelopes using the public key loaded from the trusted device row. */
final class DeviceSignatureVerifier
{
    public function verify(stdClass $batch, string $expectedTenantId, string $expectedDeviceId, string $storedPublicKeyBase64): void
    {
        foreach (['protocol_version','batch_id','tenant_id','device_id','first_sequence','last_sequence','created_at','commands','signature'] as $field) {
            if (! property_exists($batch, $field)) { throw new InvalidArgumentException("Missing batch field: {$field}"); }
        }
        if ($batch->protocol_version !== '1.0' || $batch->tenant_id !== $expectedTenantId || $batch->device_id !== $expectedDeviceId) {
            throw new InvalidArgumentException('Batch protocol, tenant or device identity does not match trusted context.');
        }
        if (! is_array($batch->commands) || count($batch->commands) < 1 || count($batch->commands) > 500) {
            throw new InvalidArgumentException('Batch must contain between 1 and 500 commands.');
        }
        $first = $batch->commands[0]->sequence_no ?? null;
        $last = $batch->commands[count($batch->commands)-1]->sequence_no ?? null;
        if (! is_int($batch->first_sequence) || ! is_int($batch->last_sequence) ||
            ! is_int($first) || ! is_int($last) || $first < 1 || $last < $first ||
            $first !== $batch->first_sequence || $last !== $batch->last_sequence) {
            throw new InvalidArgumentException('Batch sequence bounds do not match command envelope.');
        }
        $seenIds = []; $seenKeys = []; $expectedSequence = $first;
        foreach ($batch->commands as $command) {
            if (! $command instanceof stdClass || ! is_int($command->sequence_no ?? null) ||
                ($command->sequence_no ?? null) !== $expectedSequence) {
                throw new InvalidArgumentException('Commands must be contiguous and ordered by sequence_no.');
            }
            $expectedSequence++;
            $commandId = (string) ($command->command_id ?? '');
            $idempotencyKey = (string) ($command->idempotency_key ?? '');
            if ($commandId === '' || $idempotencyKey === '' || isset($seenIds[$commandId]) || isset($seenKeys[$idempotencyKey])) {
                throw new InvalidArgumentException('Duplicate or missing command identity/idempotency key.');
            }
            $seenIds[$commandId] = true; $seenKeys[$idempotencyKey] = true;
            if (! isset($command->payload) || ! $command->payload instanceof stdClass) {
                throw new InvalidArgumentException('Command payload must be a JSON object.');
            }
            $expectedHash = hash('sha256', CanonicalJson::encode($command->payload));
            if (! is_string($command->payload_hash ?? null) || ! hash_equals($expectedHash, $command->payload_hash)) {
                throw new InvalidArgumentException('Command payload_hash does not match canonical payload bytes.');
            }
        }
        if ($last !== $expectedSequence - 1) { throw new InvalidArgumentException('Batch last_sequence is inconsistent.'); }

        if (! $batch->signature instanceof stdClass || ($batch->signature->algorithm ?? null) !== 'Ed25519') {
            throw new InvalidArgumentException('Batch must use an Ed25519 signature object.');
        }
        $publicKey = base64_decode($storedPublicKeyBase64, true);
        $signature = base64_decode((string) ($batch->signature->value ?? ''), true);
        if ($publicKey === false || strlen($publicKey) !== SODIUM_CRYPTO_SIGN_PUBLICKEYBYTES ||
            $signature === false || strlen($signature) !== SODIUM_CRYPTO_SIGN_BYTES) {
            throw new InvalidArgumentException('Device public key or signature has an invalid encoding/length.');
        }
        $keyId = hash('sha256', $publicKey);
        if (! is_string($batch->signature->key_id ?? null) || ! hash_equals($keyId, $batch->signature->key_id)) {
            throw new InvalidArgumentException('Device signature key_id does not match enrolled public key.');
        }
        $signedEnvelope = clone $batch;
        unset($signedEnvelope->signature);
        $message = CanonicalJson::encode($signedEnvelope);
        if (! sodium_crypto_sign_verify_detached($signature, $message, $publicKey)) {
            throw new InvalidArgumentException('Device batch signature verification failed.');
        }
    }
}
