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

    public function test_password_reset_request_does_not_disclose_unknown_accounts(): void
    {
        Notification::fake();
        $this->postJson('/api/v1/auth/password/forgot', ['email' => 'unknown-'.Str::random(8).'@example.test'])
            ->assertAccepted()
            ->assertJsonPath('status', 'if_account_exists_reset_link_sent');
    }
}
