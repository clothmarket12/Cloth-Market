<?php

namespace Database\Factories;

use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Str;

/**
 * Factory for the User model (SYS5-LAR-006).
 *
 * The model fillable set is ['name', 'email', 'password']; the 'password'
 * attribute is covered by the 'hashed' cast on the model, so a plain-text
 * factory value is stored as a Bcrypt hash. remember_token is set unguarded
 * by Laravel's factory pipeline (it is not fillable but is a standard
 * Auth model column).
 *
 * @extends Factory<User>
 */
class UserFactory extends Factory
{
    /** @var class-string<User> */
    protected $model = User::class;

    public function definition(): array
    {
        return [
            'name' => fake()->name(),
            'email' => fake()->unique()->safeEmail(),
            'password' => 'factory-password',
            'remember_token' => Str::random(10),
        ];
    }

    /** Identity whose email has never been verified. */
    public function unverified(): static
    {
        return $this->state(fn (array $attributes) => ['email_verified_at' => null]);
    }

    /** Identity whose email is verified (sign-in/token-issue ready). */
    public function verified(): static
    {
        return $this->state(fn (array $attributes) => ['email_verified_at' => now()]);
    }
}
