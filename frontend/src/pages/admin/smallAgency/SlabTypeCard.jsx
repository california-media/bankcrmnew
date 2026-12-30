import { Alert, Button, Card, Checkbox, DatePicker, InputNumber, Radio, Tag } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { aedSymbol, withDirham } from '../../../utils/dirham';
import {
  MAX_SLABS, addSlab, exampleText, slabEndText, slabMonthNote, slabSetInWords, slabsError, slabsInWords,
} from '../../../utils/smallAgencySlabs';

const withCommas = (v) => `${v ?? ''}`.replace(/^\d+/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ','));
const muted = { fontSize: 12, color: '#64748b' };
const pair = { display: 'flex', alignItems: 'center', gap: 8 }; // stays together when the row wraps on a phone

function SlabRow({ slabs, index, type, disabled, onChange, onRemove }) {
  const isLoan = type === 'loan';
  const { from, extra } = slabs[index];
  const symbol = aedSymbol({ color: '#94a3b8' });
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8 }}>
      <div style={pair}>
        <span style={muted}>From</span>
        <InputNumber
          aria-label={`Slab ${index + 1} from`}
          value={from}
          min={0}
          disabled={disabled || index === 0}
          prefix={isLoan ? symbol : null}
          precision={isLoan ? undefined : 0}
          formatter={withCommas}
          parser={(v) => v.replace(/,/g, '')}
          onChange={(v) => onChange({ from: v })}
          style={{ width: isLoan ? 130 : 90, flexShrink: 0 }}
        />
        <span style={{ ...muted, width: isLoan ? 130 : 70 }}>{withDirham(slabEndText(slabs, index, type))}</span>
      </div>
      <div style={pair}>
        <span style={muted}>extra</span>
        <InputNumber
          aria-label={`Slab ${index + 1} extra`}
          value={extra}
          min={0}
          disabled={disabled}
          prefix={isLoan ? null : symbol}
          suffix={isLoan ? '%' : null}
          onChange={(v) => onChange({ extra: v })}
          style={{ width: 110 }}
        />
        {!disabled && (index > 0 || slabs.length === 1) && (
          <Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label={`Remove slab ${index + 1}`} onClick={onRemove} />
        )}
      </div>
    </div>
  );
}

/**
 * The slabs of one product type. `data` = what is saved (one type from the API),
 * `draft` = what is on screen. `isAgency` = false for the common set, which has no other set to fall back to.
 */
export default function SlabTypeCard({ type, label, data, draft, changed, currentMonth, isAgency, canEdit, saving, onChange, onSave }) {
  const { slabs, countFrom, useCommon, fromMonth } = draft;
  const error = useCommon ? null : slabsError(slabs, type);
  const example = exampleText({ slabs, countFrom }, type);
  const isLoan = type === 'loan';
  const setSlabs = (next) => onChange({ slabs: next });
  // Own slabs start as a copy of the common ones, or with a first row to fill in.
  const pick = (common) => onChange(common || slabs.length ? { useCommon: common } : { useCommon: common, slabs: addSlab(slabs, type) });

  return (
    <Card
      size="small"
      style={{ borderRadius: 12, border: '1px solid #e2e8f0', marginBottom: 16 }}
      title={<span style={{ fontWeight: 700 }}>{label}</span>}
      extra={isAgency && data.now && <Tag color={data.now.source === 'own' ? 'purple' : 'default'}>{data.now.source === 'own' ? 'Own slabs now' : 'Common slabs now'}</Tag>}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {isAgency && (
          <Radio.Group
            value={useCommon ? 'common' : 'own'}
            disabled={!canEdit}
            onChange={(e) => pick(e.target.value === 'common')}
            options={[{ value: 'common', label: 'Common slabs' }, { value: 'own', label: 'Own slabs' }]}
          />
        )}

        {useCommon ? (
          <div style={{ fontSize: 13, color: '#334155' }}>
            {data.common?.slabs?.length ? withDirham(slabsInWords(data.common, type)) : 'No common slabs are set, so there is no bonus.'}
          </div>
        ) : (
          <>
            {slabs.map((_, i) => (
              <SlabRow
                key={i}
                slabs={slabs}
                index={i}
                type={type}
                disabled={!canEdit}
                onChange={(patch) => setSlabs(slabs.map((s, j) => (j === i ? { ...s, ...patch } : s)))}
                onRemove={() => setSlabs(slabs.filter((_s, j) => j !== i))}
              />
            ))}
            {canEdit && slabs.length < MAX_SLABS && (
              <div><Button size="small" icon={<PlusOutlined />} onClick={() => setSlabs(addSlab(slabs, type))}>Add slab</Button></div>
            )}
            {slabs.length > 0 && (
              <Checkbox checked={countFrom === 'first'} disabled={!canEdit} onChange={(e) => onChange({ countFrom: e.target.checked ? 'first' : 'slab' })}>
                {isLoan
                  ? withDirham("Count the extra from AED 0 (off = only from the slab's first amount)")
                  : "Count the extra from number 1 (off = only from the slab's first number)"}
              </Checkbox>
            )}
            {example && <div style={{ fontSize: 13, color: '#334155', background: '#faf5ff', border: '1px solid #ede9fe', borderRadius: 8, padding: '8px 10px' }}>{withDirham(example)}</div>}
            {canEdit && error && changed && <div style={{ fontSize: 12, color: '#dc2626' }}>{error}</div>}
          </>
        )}

        {canEdit && (
          <>
            {changed && <Alert type="info" showIcon title={slabMonthNote(data.sets, fromMonth, currentMonth)} />}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={muted}>Starts from</span>
              <DatePicker
                picker="month"
                allowClear={false}
                inputReadOnly
                format="MMM YYYY"
                aria-label={`${label} starts from`}
                value={dayjs(`${fromMonth}-01`)}
                onChange={(d) => onChange({ fromMonth: d.format('YYYY-MM') })}
                style={{ width: 130 }}
              />
              <Button type="primary" disabled={!changed || !!error} loading={saving} onClick={onSave}>Save</Button>
            </div>
          </>
        )}

        {data.sets.length > 0 && (
          <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: 10 }}>
            <div style={{ ...muted, fontWeight: 600, marginBottom: 4 }}>Saved so far</div>
            {data.sets.map((set) => <div key={set.fromMonth} style={{ ...muted, padding: '2px 0' }}>{withDirham(slabSetInWords(set, type))}</div>)}
          </div>
        )}
      </div>
    </Card>
  );
}
