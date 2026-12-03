<?php

namespace App\Support\Catalogue;

use InvalidArgumentException;

final class YouTubeVideoUrl
{
    public function normalize(string $url): array
    {
        $parts = parse_url(trim($url));
        if (! is_array($parts) || strtolower((string) ($parts['scheme'] ?? '')) !== 'https') {
            throw new InvalidArgumentException('YouTube video URL must use HTTPS.');
        }
        $host = strtolower((string) ($parts['host'] ?? ''));
        $path = trim((string) ($parts['path'] ?? ''), '/');
        $videoId = null;
        if (in_array($host, ['youtube.com', 'www.youtube.com', 'm.youtube.com'], true)) {
            if ($path === 'watch') {
                parse_str((string) ($parts['query'] ?? ''), $query);
                $videoId = $query['v'] ?? null;
            } elseif (preg_match('#^(?:embed|shorts)/([A-Za-z0-9_-]{11})$#', $path, $matches)) {
                $videoId = $matches[1];
            }
        } elseif (in_array($host, ['youtu.be', 'www.youtu.be'], true)) {
            $videoId = explode('/', $path)[0] ?? null;
        } elseif (in_array($host, ['youtube-nocookie.com', 'www.youtube-nocookie.com'], true)) {
            if (preg_match('#^embed/([A-Za-z0-9_-]{11})$#', $path, $matches)) $videoId = $matches[1];
        }
        if (! is_string($videoId) || ! preg_match('/^[A-Za-z0-9_-]{11}$/', $videoId)) {
            throw new InvalidArgumentException('Only supported YouTube watch, youtu.be, shorts or embed URLs are accepted.');
        }
        return ['video_id' => $videoId, 'canonical_url' => 'https://www.youtube.com/watch?v='.$videoId];
    }
}
