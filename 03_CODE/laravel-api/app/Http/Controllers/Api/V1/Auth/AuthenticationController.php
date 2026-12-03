<?php

namespace App\Http\Controllers\Api\V1\Auth;

use App\Http\Controllers\Controller;
use App\Models\User;
use Illuminate\Auth\Events\PasswordReset;
use Illuminate\Auth\Events\Verified;
use Illuminate\Auth\Notifications\VerifyEmail;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Password;
use Illuminate\Support\Str;
use Illuminate\Validation\Rules\Password as PasswordRule;
use Illuminate\Validation\ValidationException;

final class AuthenticationController extends Controller
{
    public function register(Request $request): JsonResponse
    {
        $request->merge(['email' => Str::lower(trim((string) $request->input('email')))]);
        $data = $request->validate([
            'name' => ['required', 'string', 'max:120'],
            'email' => ['required', 'string', 'email:rfc', 'max:255', 'unique:users,email'],
            'password' => ['required', 'confirmed', PasswordRule::min(12)->letters()->mixedCase()->numbers()],
        ]);

        $user = User::query()->create([
            'name' => trim($data['name']),
            'email' => Str::lower(trim($data['email'])),
            'password' => $data['password'],
        ]);

        // Native clients do not receive an API token until the identity is verified.
        $user->sendEmailVerificationNotification();

        return response()->json([
            'status' => 'verification_required',
            'message' => 'Check your email for a verification link before signing in.',
        ], 202);
    }

    public function issueToken(Request $request): JsonResponse
    {
        $data = $request->validate([
            'email' => ['required', 'string', 'email:rfc', 'max:255'],
            'password' => ['required', 'string', 'max:1024'],
            'device_name' => ['required', 'string', 'min:2', 'max:120'],
        ]);

        $user = User::query()->where('email', Str::lower(trim($data['email'])))->first();
        if ($user === null || ! Hash::check($data['password'], $user->password)) {
            throw ValidationException::withMessages(['credentials' => ['The supplied credentials are invalid.']]);
        }
        if (! $user->hasVerifiedEmail()) {
            return response()->json([
                'error' => ['code' => 'email_not_verified', 'message' => 'Verify your email before signing in.'],
                'meta' => ['request_id' => $request->attributes->get('request_id')],
            ], 403);
        }

        $days = max(1, (int) config('clothhub.auth.api_token_expiration_days', 30));
        $refreshDays = max($days, (int) config('clothhub.auth.refresh_token_expiration_days', 90));
        $deviceName = trim($data['device_name']);
        $token = $user->createToken($deviceName, ['*'], now()->addDays($days));
        // Paired long-lived refresh token (SYS5-XSYS-001). Both tokens share the
        // device name so a logout/revoke can retire the whole device session.
        $refresh = $user->createToken($deviceName, ['refresh'], now()->addDays($refreshDays));

        return response()->json([
            'token_type' => 'Bearer',
            'access_token' => $token->plainTextToken,
            'refresh_token' => $refresh->plainTextToken,
            'expires_at' => $token->accessToken->expires_at?->toISOString(),
            'user' => $this->userPayload($user),
        ], 201);
    }

    /**
     * Mobile contract parity (SYS5-XSYS-001): re-issue a token pair for the
     * identity named by a single-use refresh token. The presented refresh
     * token is revoked before the new pair is created, so a leaked refresh
     * token can never be replayed after a successful rotation.
     */
    public function refresh(Request $request): JsonResponse
    {
        $data = $request->validate([
            'refresh_token' => ['required', 'string', 'max:4096'],
            'tenant_id' => ['nullable', 'uuid'],
        ]);

        $refreshToken = \Laravel\Sanctum\PersonalAccessToken::findToken((string) $data['refresh_token']);
        if ($refreshToken === null || ! $refreshToken->can('refresh') || $refreshToken->expires_at?->isPast()) {
            return response()->json([
                'error' => ['code' => 'invalid_refresh_token', 'message' => 'The refresh token is missing, revoked or expired.'],
                'meta' => ['request_id' => $request->attributes->get('request_id')],
            ], 401);
        }

        /** @var User|null $user */
        $user = $refreshToken->tokenable;
        if (! $user instanceof User) {
            return response()->json([
                'error' => ['code' => 'invalid_refresh_token', 'message' => 'The refresh token is missing, revoked or expired.'],
                'meta' => ['request_id' => $request->attributes->get('request_id')],
            ], 401);
        }
        if (! $user->hasVerifiedEmail()) {
            return response()->json([
                'error' => ['code' => 'email_not_verified', 'message' => 'Verify your email before signing in.'],
                'meta' => ['request_id' => $request->attributes->get('request_id')],
            ], 403);
        }

        $deviceName = $refreshToken->name;
        $days = max(1, (int) config('clothhub.auth.api_token_expiration_days', 30));
        $refreshDays = max($days, (int) config('clothhub.auth.refresh_token_expiration_days', 90));

        $pair = \Illuminate\Support\Facades\DB::transaction(function () use ($user, $deviceName, $refreshToken, $days, $refreshDays): array {
            $refreshToken->delete();
            $token = $user->createToken($deviceName, ['*'], now()->addDays($days));
            $refresh = $user->createToken($deviceName, ['refresh'], now()->addDays($refreshDays));

            return ['access' => $token, 'refresh' => $refresh];
        });

        return response()->json([
            'token_type' => 'Bearer',
            'access_token' => $pair['access']->plainTextToken,
            'refresh_token' => $pair['refresh']->plainTextToken,
            'expires_at' => $pair['access']->accessToken->expires_at?->toISOString(),
            'user' => $this->userPayload($user),
        ], 201);
    }

    public function revokeCurrentToken(Request $request): JsonResponse
    {
        $token = $request->user()?->currentAccessToken();
        if ($token !== null && method_exists($token, 'delete')) {
            // Revoke the whole device session: the access token and its paired
            // refresh token share the same token name (SYS5-XSYS-001).
            $request->user()->tokens()->where('name', $token->name)->delete();
        }

        return response()->json(['status' => 'revoked']);
    }

    /** Mobile contract parity (SYS5-XSYS-001): revoke the current access token; the paired refresh token shares its name. */
    public function logout(Request $request): JsonResponse
    {
        $this->revokeCurrentToken($request);

        return response()->json(['status' => 'revoked']);
    }

    /**
     * Identity payload for token responses. The Laravel identity model has no
     * phone column; role/tenant are only derivable when the user has exactly
     * one active tenant membership. Missing fields are null (documented delta
     * in openapi/clothhub_api_v1.json).
     */
    private function userPayload(User $user): array
    {
        $memberships = $user->tenantMemberships()
            ->where('status', 'active')
            ->orderBy('joined_at')
            ->limit(2)
            ->get();

        return [
            'id' => $user->getKey(),
            'name' => $user->name,
            'email' => $user->email,
            'phone' => null,
            'role' => $memberships->count() === 1 ? $memberships->first()->role_key : null,
            'tenant_id' => $memberships->count() === 1 ? $memberships->first()->tenant_id : null,
        ];
    }

    public function resendVerification(Request $request): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();
        if ($user->hasVerifiedEmail()) {
            return response()->json(['status' => 'already_verified']);
        }
        $user->sendEmailVerificationNotification();

        return response()->json(['status' => 'verification_sent'], 202);
    }

    public function sendPasswordResetLink(Request $request): JsonResponse
    {
        $data = $request->validate(['email' => ['required', 'email:rfc', 'max:255']]);
        // Return the same response for existing and unknown accounts to reduce enumeration.
        Password::sendResetLink(['email' => Str::lower(trim($data['email']))]);

        return response()->json(['status' => 'if_account_exists_reset_link_sent'], 202);
    }

    public function resetPassword(Request $request): JsonResponse
    {
        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:255'],
            'token' => ['required', 'string'],
            'password' => ['required', 'confirmed', PasswordRule::min(12)->letters()->mixedCase()->numbers()],
        ]);

        $status = Password::reset(
            ['email' => Str::lower(trim($data['email'])), 'token' => $data['token'], 'password' => $data['password'], 'password_confirmation' => $request->input('password_confirmation')],
            function (User $user, string $password): void {
                $user->forceFill(['password' => $password, 'remember_token' => Str::random(60)])->save();
                // A password reset revokes every previously issued native API token.
                $user->tokens()->delete();
                event(new PasswordReset($user));
            }
        );

        if ($status !== Password::PASSWORD_RESET) {
            throw ValidationException::withMessages(['email' => [__($status)]]);
        }

        return response()->json(['status' => 'password_reset']);
    }
}
