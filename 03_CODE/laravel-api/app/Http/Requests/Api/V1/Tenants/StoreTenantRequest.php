<?php

namespace App\Http\Requests\Api\V1\Tenants;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;
use Illuminate\Validation\Validator;

class StoreTenantRequest extends FormRequest
{
    protected function prepareForValidation(): void
    {
        $this->merge(['idempotency_key' => $this->header('Idempotency-Key')]);
    }

    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->hasVerifiedEmail();
    }

    public function rules(): array
    {
        $activeCountry = strtoupper((string) config('clothhub.active_country', 'PK'));

        return [
            'idempotency_key' => ['required', 'string', 'min:8', 'max:120', 'regex:/^[A-Za-z0-9._:-]+$/'],
            'country_code' => ['required', 'string', 'size:2', Rule::in([$activeCountry])],
            'tenant_slug' => ['required', 'string', 'min:3', 'max:100', 'regex:/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])$/', Rule::unique('tenants', 'tenant_slug')->where(fn ($query) => $query->where('country_code', $activeCountry))],
            'display_name' => ['required', 'string', 'max:180'],
            'legal_name' => ['required', 'string', 'max:180'],
            'business_type' => ['required', Rule::in(['sole_proprietorship', 'partnership', 'private_company', 'public_company', 'other'])],
            'registration_number' => ['nullable', 'string', 'max:100'],
            'tax_identifier' => ['nullable', 'string', 'max:100'],
            'primary_currency' => ['required', 'string', 'size:3', Rule::in([(string) config('clothhub.country_currency.'.$activeCountry, 'PKR')])],
            'timezone' => ['required', 'string', Rule::in(timezone_identifiers_list())],
            'phone_e164' => ['required', 'string', 'regex:/^\\+[1-9][0-9]{7,14}$/'],
            'registered_address.line1' => ['required', 'string', 'max:180'],
            'registered_address.line2' => ['nullable', 'string', 'max:180'],
            'registered_address.city' => ['required', 'string', 'max:100'],
            'registered_address.province' => ['nullable', 'string', 'max:100'],
            'registered_address.postal_code' => ['nullable', 'string', 'max:24'],
            'registered_address.country_code' => ['required', 'string', 'size:2', Rule::in([$activeCountry])],
            'initial_branch.code' => ['required', 'string', 'max:50', 'regex:/^[A-Z0-9][A-Z0-9_-]*$/'],
            'initial_branch.name' => ['required', 'string', 'max:180'],
            'terms_accepted' => ['accepted'],
        ];
    }

    public function withValidator(Validator $validator): void
    {
        $validator->after(function (Validator $validator): void {
            if (! $this->user()?->hasVerifiedEmail()) {
                $validator->errors()->add('email', 'A verified email address is required to create a tenant.');
            }
        });
    }
}
