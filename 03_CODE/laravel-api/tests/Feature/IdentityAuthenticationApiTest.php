<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Auth\Notifications\VerifyEmail;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Str;
use Tests\TestCase;

class IdentityAuthenticationApiTest extends TestCase
{
    use DatabaseTransactions;

    public function test_registration_requires_email_verification_before_token_issue_and_token_can_be_revoked(): void
    {
        Notification::fake();
        $email = 'Identity+'.Str::lower(Str::random(10)).'@Example.test';
        $password = 'VeryStrongPassword123';

        $this->postJson('/api/v1/auth/register', [
            'name' => 'Identity Test User',
            'email' => $email,
            'password' => $password,
            'password_confirmation' => $password,
        ])->assertAccepted()->assertJsonPath('status', 'verification_required');

        $user = User::query()->where('email', Str::lower($email))->firstOrFail();
        $this->assertFalse($user->hasVerifiedEmail());
        Notification::assertSentTo($user, VerifyEmail::class);

        $this->postJson('/api/v1/auth/token', [
            'email' => $email,
            'password' => $password,
            'device_name' => 'merchant-phone',
        ])->assertForbidden()->assertJsonPath('error.code', 'email_not_verified');

        $user->markEmailAsVerified();
        $issued = $this->postJson('/api/v1/auth/token', [
            'email' => $email,
            'password' => $password,
            'device_name' => 'merchant-phone',
        ])->assertCreated()->assertJsonPath('token_type', 'Bearer');

        $token = $issued->json('access_token');
        $this->withToken($token)->deleteJson('/api/v1/auth/token')->assertOk()->assertJsonPath('status', 'revoked');
        $this->assertDatabaseCount('personal_access_tokens', 0);
    }

    public function test_token_pair_rotation_is_single_use_and_logout_revokes_the_device_session(): void
    {
        // SYS5-XSYS-001: cross-surface auth contract. The mobile session layer
        // persists and reads these exact keys — refresh_token plus the
        // user.phone/role/tenant_id identity payload — and rotates the pair
        // through /auth/refresh before revoking the device session on logout.
        Notification::fake();
        $email = 'Rotate+'.Str::lower(Str::random(10)).'@Example.test';
        $password = 'VeryStrongPassword123';

        $this->postJson('/api/v1/auth/register', [
            'name' => 'Rotation Test User',
            'email' => $email,
            'password' => $password,
            'password_confirmation' => $password,
        ])->assertAccepted();

        $user = User::query()->where('email', Str::lower($email))->firstOrFail();
        $user->markEmailAsVerified();

        $issued = $this->postJson('/api/v1/auth/token', [
            'email' => $email,
            'password' => $password,
            'device_name' => 'pos-terminal',
        ])->assertCreated()
            ->assertJsonPath('token_type', 'Bearer')
            ->assertJsonStructure([
                'access_token',
                'refresh_token',
                'expires_at',
                'user' => ['id', 'phone', 'role', 'tenant_id'],
            ]);

        $access = $issued->json('access_token');
        $refresh = $issued->json('refresh_token');
        $this->assertNotNull($access);
        $this->assertNotNull($refresh);
        $this->assertNotSame($access, $refresh);

        // Rotation is single-use: the presented refresh token is revoked
        // before the new pair is created, so a leaked token cannot be
        // replayed after a successful rotation.
        $rotated = $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $refresh])
            ->assertCreated()
            ->assertJsonStructure(['access_token', 'refresh_token', 'expires_at', 'user']);

        $newAccess = $rotated->json('access_token');
        $newRefresh = $rotated->json('refresh_token');
        $this->assertNotNull($newAccess);
        $this->assertNotSame($refresh, $newRefresh);

        $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $refresh])
            ->assertUnauthorized()
            ->assertJsonPath('error.code', 'invalid_refresh_token');

        // Logout revokes the whole device session: the access token and its
        // paired refresh token share the device name.
        $this->withToken($newAccess)->postJson('/api/v1/auth/logout', ['refresh_token' => $newRefresh])
            ->assertOk()
            ->assertJsonPath('status', 'revoked');

        $this->postJson('/api/v1/auth/refresh', ['refresh_token' => $newRefresh])
            ->assertUnauthorized()
            ->assertJsonPath('error.code', 'invalid_refresh_token');

        $this->assertDatabaseCount('personal_access_tokens', 0);
    }

    public function test_password_reset_request_does_not_disclose_unknown_accounts(): void
    {
        Notification::fake();
        $this->postJson('/api/v1/auth/password/forgot', ['email' => 'unknown-'.Str::random(8).'@example.test'])
            ->assertAccepted()
            ->assertJsonPath('status', 'if_account_exists_reset_link_sent');
    }
}
