<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

/** Generates or validates a UUID correlation id and echoes it on every response. */
final class RequestCorrelation
{
    public function handle(Request $request, Closure $next): Response
    {
        $provided = (string) $request->headers->get('X-Request-ID', '');
        $requestId = Str::isUuid($provided) ? strtolower($provided) : (string) Str::uuid();

        $request->attributes->set('request_id', $requestId);
        $response = $next($request);
        $response->headers->set('X-Request-ID', $requestId);

        return $response;
    }
}
