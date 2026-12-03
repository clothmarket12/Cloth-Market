<?php
require __DIR__.'/../03_CODE/laravel-api/app/Support/OfflineSync/CanonicalJson.php';
require __DIR__.'/../03_CODE/laravel-api/app/Support/OfflineSync/DeviceSignatureVerifier.php';
use App\Support\OfflineSync\CanonicalJson;
use App\Support\OfflineSync\DeviceSignatureVerifier;
$pair = sodium_crypto_sign_seed_keypair(str_repeat("C", SODIUM_CRYPTO_SIGN_SEEDBYTES));
$public = sodium_crypto_sign_publickey($pair); $secret = sodium_crypto_sign_secretkey($pair);
$payload = (object)['quantity'=>'1.2500','variant_id'=>'variant-1'];
$command = (object)['command_id'=>'cmd-1','sequence_no'=>1,'command_type'=>'pos.cash_sale','payload_version'=>1,'idempotency_key'=>'0123456789abcdef','payload'=>$payload,'payload_hash'=>hash('sha256',CanonicalJson::encode($payload))];
$batch = (object)['protocol_version'=>'1.0','batch_id'=>'batch-1','tenant_id'=>'tenant-1','device_id'=>'device-1','first_sequence'=>1,'last_sequence'=>1,'created_at'=>'2026-12-03T00:00:00Z','commands'=>[$command]];
$batch->signature=(object)['key_id'=>hash('sha256',$public),'algorithm'=>'Ed25519','value'=>''];
$unsigned=clone $batch; unset($unsigned->signature);
$batch->signature->value=base64_encode(sodium_crypto_sign_detached(CanonicalJson::encode($unsigned),$secret));
$verifier=new DeviceSignatureVerifier(); $verifier->verify($batch,'tenant-1','device-1',base64_encode($public));
$batch->commands[0]->payload->quantity='9.9999';
try { $verifier->verify($batch,'tenant-1','device-1',base64_encode($public)); throw new RuntimeException('Tampered payload accepted'); } catch (InvalidArgumentException) {}
$batch->commands[0]->payload->quantity='1.2500';
$batch->commands[0]->sequence_no=2;
try { $verifier->verify($batch,'tenant-1','device-1',base64_encode($public)); throw new RuntimeException('Sequence mismatch accepted'); } catch (InvalidArgumentException) {}
echo "PASS: Ed25519 signed batch, payload hash, tenant/device binding, tamper and sequence rejection\n";
