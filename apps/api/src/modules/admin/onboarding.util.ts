// E3 onboarding: pure step evaluation for the shop setup checklist.
// Kept free of data access so the exact contract rules are unit-testable
// without a database. Step order is part of the contract and must stay
// stable: profile, tax, zones, catalog.

export interface OnboardingStep {
  key: 'profile' | 'tax' | 'zones' | 'catalog';
  done: boolean;
}

export interface OnboardingSummary {
  complete: boolean;
  steps: OnboardingStep[];
}

export const ONBOARDING_STEP_KEYS = ['profile', 'tax', 'zones', 'catalog'] as const;

export interface OnboardingInput {
  city?: unknown;
  phone?: unknown;
  taxClasses?: unknown;
  activeZoneCount: number;
  productCount: number;
}

export function buildOnboardingSummary(input: OnboardingInput): OnboardingSummary {
  // profile: settings.city AND settings.phone must each be non-empty
  // strings after trimming. Non-string values never satisfy the step.
  const city = typeof input.city === 'string' ? input.city.trim() : '';
  const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
  const profileDone = city.length > 0 && phone.length > 0;

  // tax: tenant tax_classes jsonb array must contain at least one entry.
  const taxDone = Array.isArray(input.taxClasses) && input.taxClasses.length > 0;

  // zones: at least one active shipping zone.
  const zonesDone = input.activeZoneCount >= 1;

  // catalog: at least one product of any status.
  const catalogDone = input.productCount >= 1;

  const steps: OnboardingStep[] = [
    { key: 'profile', done: profileDone },
    { key: 'tax', done: taxDone },
    { key: 'zones', done: zonesDone },
    { key: 'catalog', done: catalogDone }
  ];
  return { complete: steps.every((s) => s.done), steps };
}
