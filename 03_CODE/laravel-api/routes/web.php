<?php

use Illuminate\Support\Facades\Route;

Route::get('/', fn () => response()->json([
    'service' => 'ClothHub API',
    'docs' => 'See the OpenAPI specification and build handoff documents.',
]));
