<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/** Makes the API contract version explicit, including versioned API error responses. */
final class ApiVersionHeaders
{
    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);

        if ($request->is('api/v1') || $request->is('api/v1/*')) {
            $response->headers->set('X-ClothHub-API-Version', 'v1');
            $response->headers->set('Cache-Control', 'no-store');
        }

        return $response;
    }
}
