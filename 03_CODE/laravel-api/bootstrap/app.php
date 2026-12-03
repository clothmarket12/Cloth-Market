<?php

use App\Http\Middleware\ApiVersionHeaders;
use App\Http\Middleware\RequestCorrelation;
use App\Http\Middleware\ResolveTenantContext;
use App\Http\Middleware\RequireVerifiedIdentity;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        $middleware->statefulApi();
        $middleware->append(RequestCorrelation::class);
        $middleware->append(ApiVersionHeaders::class);
        $middleware->alias([
            'tenant.context' => ResolveTenantContext::class,
            'identity.verified' => RequireVerifiedIdentity::class,
        ]);
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        $exceptions->shouldRenderJsonWhen(
            fn (Request $request, Throwable $exception): bool => $request->is('api/*') || $request->expectsJson()
        );

        $exceptions->render(function (Throwable $exception, Request $request) {
            if (! $request->is('api/*')) {
                return null;
            }

            $status = 500;
            $code = 'internal_error';
            $message = 'An unexpected error occurred.';
            $details = null;

            if ($exception instanceof ValidationException) {
                $status = 422;
                $code = 'validation_failed';
                $message = 'The supplied data is invalid.';
                $details = $exception->errors();
            } elseif ($exception instanceof AuthenticationException) {
                $status = 401;
                $code = 'unauthenticated';
                $message = 'Authentication is required.';
            } elseif ($exception instanceof AuthorizationException) {
                $status = 403;
                $code = 'forbidden';
                $message = 'You are not allowed to perform this action.';
            } elseif ($exception instanceof ModelNotFoundException) {
                $status = 404;
                $code = 'not_found';
                $message = 'The requested resource was not found.';
            } elseif ($exception instanceof HttpExceptionInterface) {
                $status = $exception->getStatusCode();
                $code = match ($status) {
                    400 => 'bad_request',
                    401 => 'unauthenticated',
                    403 => 'forbidden',
                    404 => 'not_found',
                    409 => 'conflict',
                    422 => 'validation_failed',
                    429 => 'rate_limited',
                    default => 'request_failed',
                };
                $message = match ($status) {
                    400 => 'The request could not be understood.',
                    401 => 'Authentication is required.',
                    403 => 'You are not allowed to perform this action.',
                    404 => 'The requested resource was not found.',
                    409 => 'The request conflicts with the current resource state.',
                    422 => 'The supplied data is invalid.',
                    429 => 'Too many requests. Please retry later.',
                    default => 'The request could not be completed.',
                };
            }

            $error = ['code' => $code, 'message' => $message];
            if ($details !== null) {
                $error['details'] = $details;
            }

            return response()->json([
                'error' => $error,
                'meta' => ['request_id' => $request->attributes->get('request_id')],
            ], $status);
        });
    })
    ->create();
