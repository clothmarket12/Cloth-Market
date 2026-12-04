<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Auth\AuthenticationException;
use Symfony\Component\HttpFoundation\Response;

final class RequireVerifiedIdentity
{
    public function handle(Request $request, Closure $next): Response
    {
        // Route-level middleware runs BEFORE group middleware (RouteGroup
        // merges route attributes ahead of the auth:sanctum group), so an
        // anonymous caller would otherwise surface a 403 instead of the
        // correct 401 unauthenticated response.
        if (! $request->user()) {
            throw new AuthenticationException('Authentication is required.', ['sanctum']);
        }

        abort_unless($request->user()->hasVerifiedEmail(), 403, 'Email verification is required for this operation.');

        return $next($request);
    }
}
