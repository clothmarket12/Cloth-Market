<?php

namespace App\Http\Requests\Api\V1\Tenants;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class ReviewTenantApplicationRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null;
    }

    public function rules(): array
    {
        return [
            'decision' => ['required', Rule::in(['approve', 'request_changes', 'reject'])],
            'notes' => ['nullable', 'string', 'max:4000'],
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($validator): void {
            if ($this->input('decision') !== 'approve' && trim((string) $this->input('notes')) === '') {
                $validator->errors()->add('notes', 'A reason is required when the application is not approved.');
            }
        });
    }
}
