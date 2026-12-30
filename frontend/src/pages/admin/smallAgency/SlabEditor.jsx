import { useEffect, useState } from 'react';
import { Alert, Skeleton, message } from 'antd';
import api from '../../../api/client';
import { PRODUCT_TYPES } from '../../../utils/smallAgencyRates';
import { slabDraft, slabDraftChanged } from '../../../utils/smallAgencySlabs';
import SlabTypeCard from './SlabTypeCard';
import useUnsavedGuard from './useUnsavedGuard';

/**
 * The monthly slab bonus: the common set (no `agencyId`) or the slabs of one small
 * agency. `canEdit`: super admin. `onUnsaved(boolean)` tells a drawer around it
 * whether closing would lose something.
 */
export default function SlabEditor({ agencyId = null, canEdit, onUnsaved }) {
  const url = agencyId ? `/small-agencies/${agencyId}/slabs` : '/small-agencies/slabs';
  const isAgency = !!agencyId;
  const [data, setData] = useState(null); // { currentMonth, types }
  const [failed, setFailed] = useState('');
  const [drafts, setDrafts] = useState({}); // only the product types somebody touched
  const [saving, setSaving] = useState(null);

  useEffect(() => {
    let stale = false;
    api.get(url)
      .then((res) => { if (!stale) setData(res.data); })
      .catch((err) => { if (!stale) setFailed(err.response?.data?.message || 'Could not load the slabs'); });
    return () => { stale = true; };
  }, [url]);

  const isChanged = (type) => !!drafts[type] && slabDraftChanged(drafts[type], data.types[type], isAgency);
  const unsaved = !!data && PRODUCT_TYPES.some(({ value }) => isChanged(value));
  useUnsavedGuard(unsaved);
  useEffect(() => { onUnsaved?.(unsaved); }, [unsaved, onUnsaved]);

  if (failed) return <Alert type="error" showIcon title={failed} />;
  if (!data) return <Skeleton active paragraph={{ rows: 8 }} />;

  const draftOf = (type) => drafts[type] || slabDraft(data.types[type], data.currentMonth, isAgency);

  const save = async (type) => {
    const { fromMonth, useCommon, countFrom, slabs } = draftOf(type);
    setSaving(type);
    try {
      const body = { productType: type, fromMonth, countFrom, slabs: useCommon ? [] : slabs, ...(isAgency ? { useCommon } : {}) };
      const res = await api.put(url, body);
      setData((prev) => ({ ...prev, types: { ...prev.types, [type]: { ...prev.types[type], ...res.data } } }));
      setDrafts((prev) => ({ ...prev, [type]: undefined }));
      message.success('Slabs saved');
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not save the slabs');
    } finally {
      setSaving(null);
    }
  };

  return (
    <>
      <div style={{ fontSize: 13, color: '#64748b', marginBottom: 14 }}>
        An extra for the small agency on top of its normal amounts. It depends on its approved leads of the month, its agents&apos; leads included. The count starts again every month.
      </div>
      {PRODUCT_TYPES.map(({ value: type, label }) => (
        <SlabTypeCard
          key={type}
          type={type}
          label={label}
          data={data.types[type]}
          draft={draftOf(type)}
          changed={isChanged(type)}
          currentMonth={data.currentMonth}
          isAgency={isAgency}
          canEdit={canEdit}
          saving={saving === type}
          onChange={(patch) => setDrafts((prev) => ({ ...prev, [type]: { ...draftOf(type), ...patch } }))}
          onSave={() => save(type)}
        />
      ))}
    </>
  );
}
