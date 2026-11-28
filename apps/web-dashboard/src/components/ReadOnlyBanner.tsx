import { useI18n } from '../lib/i18n';

// cs-06: shared read-only banner for scoped support sessions (role owner +
// scoped claim → isOwner && !canMutate). Used by Catalog, Customers, Shipping,
// Security and Settings screens.
export default function ReadOnlyBanner() {
  const { t } = useI18n();
  return (
    <div className="notice info" role="status" style={{ marginBottom: 12 }}>
      <span className="small">{t('common.readOnlyNote')}</span>
    </div>
  );
}
