<?php

namespace App\Providers;

use App\Models\Product;
use Illuminate\Auth\Notifications\VerifyEmail;
use Illuminate\Auth\Notifications\ResetPassword;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Database\Schema\Grammars\PostgresGrammar;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Fluent;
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

        // M1-PG: the locked framework (Laravel v13.45) has no native
        // Blueprint::check() support, but the migrations use the fluent
        // $table->check('expr') API on 24 sites. Provide it as macros:
        // Blueprint::toSql() resolves 'compileCheck' via the grammar's
        // inherited Macroable trait, so each call compiles to
        // ALTER TABLE ... ADD [CONSTRAINT ...] CHECK (...). PostgreSQL
        // auto-names unnamed constraints, and down() drops whole tables,
        // so no explicit names are required. NOTE: the command parameters
        // must never contain a 'name' key — createCommand() array_merges
        // them over the command name, so passing name => null would
        // silently rename the command and it would never compile.
        Blueprint::macro('check', function (string $expression, ?string $name = null) {
            $parameters = ['expression' => $expression];

            if ($name !== null) {
                $parameters['constraint_name'] = $name;
            }

            return $this->addCommand('check', $parameters);
        });

        PostgresGrammar::macro('compileCheck', function (Blueprint $blueprint, Fluent $command) {
            $table = $this->wrapTable($blueprint);

            if ($name = $command['constraint_name'] ?? null) {
                return sprintf('alter table %s add constraint %s check (%s)', $table, $this->wrap($name), $command['expression']);
            }

            return sprintf('alter table %s add check (%s)', $table, $command['expression']);
        });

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
