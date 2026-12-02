// SYS4-XSYS-003: display labels for raw API enums the admin console used to
// print verbatim (lowercase internal tokens). The shop dashboard localizes the
// same values via i18n (billing.status.* and status.* keys), so the admin
// console mirrors those labels here to keep the two operator surfaces
// consistent. Every helper falls back to the raw value so a new server enum
// never renders as a missing key.

const SHOP_STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  approved: 'Approved',
  suspended: 'Suspended',
  deleted: 'Deleted'
};

const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  trial: 'Trial',
  active: 'Active',
  dunning: 'Payment due',
  suspended: 'Suspended',
  cancelled: 'Cancelled',
  pending_payment: 'Payment pending'
};

/** Shop lifecycle status: pending / approved / suspended / deleted. */
export function shopStatusLabel(value: string | null | undefined): string {
  if (!value) return '—';
  return SHOP_STATUS_LABELS[value] ?? value;
}

/** Subscription status: trial / active / dunning / suspended / cancelled / pending_payment. */
export function subscriptionStatusLabel(value: string | null | undefined): string {
  if (!value) return '—';
  return SUBSCRIPTION_STATUS_LABELS[value] ?? value;
}
