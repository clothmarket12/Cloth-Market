<?php

use Illuminate\Support\Facades\Artisan;

Artisan::command('clothhub:about', function () {
    $this->info('ClothHub API scaffold. See the build handoff guide before implementation.');
})->purpose('Display ClothHub project information');
