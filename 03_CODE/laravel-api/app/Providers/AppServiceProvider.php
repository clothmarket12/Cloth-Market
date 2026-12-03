<?php

namespace App\Providers;

use App\Models\Product;
use Illuminate\Auth\Notifications\VerifyEmail;
use Illuminate\Auth\Notifications\ResetPassword;
use Illuminate\Support\Facades\URL;
use App\Policies\ProductPolicy;
use App\Support\Tenancy\TenantContext;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->scoped(TenantContext::class, fn () => new TenantContext());
    }

    public function boot(): void
    {
        // SYS5-LAR-007: never boot a production environment with debug output
        // enabled — stack traces and verbose error pages leak internals.
        if (config('app.debug') && $this->app->environment('production')) {
            abort(503, 'APP_DEBUG=true is not allowed when APP_ENV=production. Set APP_DEBUG=false, run "php artisan config:clear" and redeploy.');
        }

        Gate::policy(Product::class, ProductPolicy::class);

        VerifyEmail::createUrlUsing(static fn ($notifiable): string => URL::temporarySignedRoute(
            'api.v1.auth.verify-email',
            now()->addMinutes((int) config('clothhub.auth.verification_link_expiration_minutes', 60)),
            ['id' => $notifiable->getKey(), 'hash' => sha1($notifiable->getEmailForVerification())]
        ));

        ResetPassword::createUrlUsing(static fn ($notifiable, string $token): string => rtrim((string) config('app.frontend_url'), '/')
            .'/reset-password?token='.urlencode($token).'&email='.urlencode($notifiable->getEmailForPasswordReset()));

        RateLimiter::for('auth', function (Request $request): Limit {
            return Limit::perMinute((int) config('clothhub.auth.rate_limit_per_minute', 10))
                ->by('auth:'.($request->input('email') ? strtolower((string) $request->input('email')) : $request->ip()).'|'.$request->ip());
        });
        RateLimiter::for('auth-verification', function (Request $request): Limit {
            return Limit::perMinute(6)->by('verify:'.$request->ip());
        });

        RateLimiter::for('api', function (Request $request): Limit {
            $authenticated = $request->user() !== null;
            $perMinute = $authenticated
                ? (int) config('clothhub.api.authenticated_rate_limit_per_minute', 240)
                : (int) config('clothhub.api.default_rate_limit_per_minute', 120);
            $identity = $authenticated
                ? 'user:'.$request->user()->getAuthIdentifier()
                : 'ip:'.$request->ip();

            return Limit::perMinute(max(1, $perMinute))->by($identity);
        });
    }
}
