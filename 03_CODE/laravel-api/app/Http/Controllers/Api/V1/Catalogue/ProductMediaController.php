<?php

namespace App\Http\Controllers\Api\V1\Catalogue;

use App\Http\Controllers\Controller;
use App\Models\Product;
use App\Models\ProductMedia;
use App\Support\Catalogue\YouTubeVideoUrl;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

final class ProductMediaController extends Controller
{
    public function registerYouTube(Request $request, string $product, YouTubeVideoUrl $normalizer): JsonResponse
    {
        $record = Product::query()->findOrFail($product);
        $this->authorize('manageMedia', $record);
        $data = $request->validate([
            'url' => ['required', 'url', 'max:512'],
            'sort_order' => ['sometimes', 'integer', 'min:0', 'max:100000'],
            'variant_id' => ['nullable', 'uuid'],
        ]);
        if (! empty($data['variant_id'])) {
            abort_unless($record->variants()->whereKey($data['variant_id'])->exists(), 422, 'The media variant must belong to the product.');
        }
        try {
            $youtube = $normalizer->normalize($data['url']);
        } catch (\InvalidArgumentException $exception) {
            throw ValidationException::withMessages(['url' => [$exception->getMessage()]]);
        }
        $media = ProductMedia::query()->create([
            'product_id' => $record->getKey(), 'variant_id' => $data['variant_id'] ?? null,
            'media_type' => 'youtube', 'source_type' => 'youtube_embed',
            'youtube_video_id' => $youtube['video_id'], 'youtube_url' => $youtube['canonical_url'],
            'duration_seconds' => null, 'sort_order' => $data['sort_order'] ?? 0,
            'is_primary' => false, 'processing_status' => 'pending_validation',
            'created_by' => (string) $request->user()->getAuthIdentifier(),
        ]);
        return response()->json([
            'data' => $media,
            'meta' => ['validation_status' => 'pending', 'publish_blocked_until_validated' => true],
        ], 202);
    }
}
