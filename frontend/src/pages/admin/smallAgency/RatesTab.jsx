import { useEffect, useState } from 'react';
import { Alert, Button, Input, InputNumber, Pagination, Radio, Select, Switch, Table, Tag, Tooltip, message } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import api from '../../../api/client';
import { aed, aedSymbol } from '../../../utils/dirham';
import {
  PRODUCT_TYPES, banksOf, bracketsToSave, filterRates, rowState, withEdit, workOutLevel,
} from '../../../utils/smallAgencyRates';
import useUnsavedGuard, { askToLeave } from './useUnsavedGuard';

const PER_PAGE = 15;
const RED = '#dc2626';
const AMBER = '#b45309';

const Note = ({ color, children }) => <div style={{ fontSize: 11, lineHeight: 1.35, color, marginTop: 4, maxWidth: 170 }}>{children}</div>;
const amount = (n, type) => (type === 'loan' ? `${n}%` : aed(n));

function AmountInput({ type, label, ...props }) {
  const isLoan = type === 'loan';
  return (
    <InputNumber
      {...props}
      aria-label={label}
      min={0}
      max={isLoan ? 100 : undefined}
      prefix={isLoan ? null : aedSymbol({ color: '#94a3b8' })}
      suffix={isLoan ? '%' : null}
      style={{ width: 130 }}
    />
  );
}

// One table row per salary level; product and Save span the levels of their product.
const levelRows = (rows, edits) => rows.flatMap((row) => {
  const edit = edits[row.product._id] || {};
  const state = rowState(row, edit);
  return row.levels.map((level, i) => ({
    key: `${row.product._id}-${level.level}`,
    row,
    level,
    state,
    now: workOutLevel(level, edit[level.level], row.slabExtra),
    span: i === 0 ? row.levels.length : 0,
  }));
});

/** The agreed amounts of one small agency. `canEdit`: super admin; the finance admin only reads. */
export default function RatesTab({ agency, canEdit, onPermissionChange }) {
  const [type, setType] = useState('credit_card');
  const [loaded, setLoaded] = useState({ type: null, rows: [] });
  const [reloads, setReloads] = useState(0);
  const [edits, setEdits] = useState({});
  const [saving, setSaving] = useState(null);
  const [bank, setBank] = useState(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [switching, setSwitching] = useState(false);

  const unsaved = Object.keys(edits).length > 0;
  useUnsavedGuard(unsaved);

  useEffect(() => {
    let stale = false;
    api.get(`/small-agencies/${agency._id}/rates`, { params: { type } })
      .then((res) => { if (!stale) setLoaded({ type, rows: res.data }); })
      .catch((err) => { if (!stale) { setLoaded({ type, rows: [] }); message.error(err.response?.data?.message || 'Could not load the amounts'); } });
    return () => { stale = true; };
  }, [agency._id, type, reloads]);

  const changeType = (next) => {
    const change = () => { setEdits({}); setType(next); setBank(null); setPage(1); };
    if (unsaved) askToLeave(change); else change();
  };
  const dropEdit = (productId) => setEdits((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== productId)));

  const save = async (row) => {
    const { _id } = row.product;
    setSaving(_id);
    try {
      const { data } = await api.put(`/small-agencies/${agency._id}/rates`, { productType: type, product: _id, brackets: bracketsToSave(row, edits[_id]) });
      // The answer has no slab extra: that belongs to the agency's slabs, not to this product.
      setLoaded((prev) => ({ ...prev, rows: prev.rows.map((r) => (r.product._id === _id ? { ...r, ...data } : r)) }));
      dropEdit(_id);
      message.success('Amounts saved');
    } catch (err) {
      if (err.response?.status === 409) {
        dropEdit(_id);
        setReloads((n) => n + 1);
        message.warning('Someone else just changed these amounts. The new ones are loaded: check them and enter yours again.', 6);
      } else message.error(err.response?.data?.message || 'Could not save the amounts');
    } finally {
      setSaving(null);
    }
  };

  const setPermission = async (canSetAgentRates) => {
    setSwitching(true);
    try {
      const { data } = await api.patch(`/small-agencies/${agency._id}/permission`, { canSetAgentRates });
      onPermissionChange(data.canSetAgentRates);
      message.success(data.canSetAgentRates ? "The agency can now change its agents' amounts" : "Only MySilah can change its agents' amounts now");
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not change this');
    } finally {
      setSwitching(false);
    }
  };

  const loading = loaded.type !== type;
  const rows = loading ? [] : loaded.rows;
  const shown = filterRates(rows, { bank, search });
  const lastPage = Math.max(1, Math.ceil(shown.length / PER_PAGE));
  const current = Math.min(page, lastPage);
  const isLoan = type === 'loan';

  const field = (name, r, props) => {
    const own = name === 'total' ? r.now.ownTotal : r.now.ownAgentAmount;
    if (!canEdit) return own === null ? <span style={{ color: '#94a3b8' }}>Default ({amount(r.now[name], type)})</span> : <b>{amount(own, type)}</b>;
    return (
      <AmountInput
        type={type}
        value={own}
        onChange={(value) => setEdits((all) => withEdit(all, r.row, r.level.level, name, value === '' ? null : value))}
        {...props}
      />
    );
  };
  const wholeProduct = (r) => ({ rowSpan: r.span, style: { verticalAlign: 'top' } });
  const top = () => ({ style: { verticalAlign: 'top' } });

  const columns = [
    {
      title: 'Product',
      onCell: wholeProduct,
      render: (_, { row }) => (
        <div style={{ minWidth: 130, maxWidth: 210, whiteSpace: 'normal' }}>
          <div style={{ fontWeight: 600, color: '#0f172a' }}>{row.product.name}</div>
          <div style={{ fontSize: 12, color: '#94a3b8' }}>{row.product.bank?.name || 'No bank'}</div>
          {!row.product.isActive && <Tag style={{ marginTop: 4 }}>Switched off</Tag>}
        </div>
      ),
    },
    {
      title: 'Salary from',
      onCell: top,
      render: (_, { level, span }) => (
        // Under a spanning product cell this is the first cell of its row, which index.css pads 8px more.
        <div style={{ marginLeft: span ? 0 : -8 }}>
          {level.minimumSalary ? aed(level.minimumSalary) : 'Any'}
          {level.checkAmount && (
            <Tooltip title="The salary levels of this product were changed, and an agreed amount no longer has a level. See the old amount in History, enter it here if needed, and save.">
              <div><Tag color="orange" style={{ marginTop: 4 }}>Check amount</Tag></div>
            </Tooltip>
          )}
        </div>
      ),
    },
    { title: 'Bank pays us', onCell: top, render: (_, { level }) => amount(level.bankPays, type) },
    { title: 'Default', onCell: top, render: (_, { level }) => amount(level.defaultTotal, type) },
    {
      title: 'Agency gets',
      onCell: top,
      render: (_, r) => (
        <>
          {field('total', r, { label: `Agency gets, ${r.row.product.name}, ${r.level.minimumSalary}`, placeholder: `${r.level.defaultTotal}` })}
          {r.now.aboveBank && <Note color={RED}>More than the bank pays us</Note>}
          {!r.now.aboveBank && r.now.aboveBankWithBonus && <Note color={RED}>With the slab extra of {amount(r.row.slabExtra, type)} it is more than the bank pays us</Note>}
        </>
      ),
    },
    {
      title: 'Its agents get',
      onCell: top,
      render: (_, r) => (
        <>
          {field('agentAmount', r, {
            label: `Its agents get, ${r.row.product.name}, ${r.level.minimumSalary}`,
            placeholder: `${Math.min(r.level.normalAgent, r.now.total)}`,
            status: r.now.agentTooHigh ? 'error' : undefined,
          })}
          {r.now.agentTooHigh && <Note color={RED}>Cannot be more than the agency gets</Note>}
          {!r.now.agentTooHigh && r.now.agentCut && <Note color={AMBER}>Agents get no more than the agency amount</Note>}
        </>
      ),
    },
    ...(canEdit ? [{
      title: '',
      onCell: wholeProduct,
      render: (_, { row, state }) => (
        <Button size="small" type="primary" disabled={!state.canSave} loading={saving === row.product._id} onClick={() => save(row)}>Save</Button>
      ),
    }] : []),
  ];

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '12px 14px', marginBottom: 14, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10 }}>
        <Switch
          aria-label="Allow this agency to change its agents' amounts"
          checked={!!agency.canSetAgentRates}
          disabled={!canEdit}
          loading={switching}
          onChange={setPermission}
        />
        <div>
          <div style={{ fontWeight: 600, color: '#0f172a' }}>Allow this agency to change its agents&apos; amounts</div>
          <div style={{ fontSize: 12, color: '#64748b' }}>From 0 up to the amount the agency gets. When this is off, only MySilah can change them.</div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <Radio.Group optionType="button" buttonStyle="solid" options={PRODUCT_TYPES} value={type} onChange={(e) => changeType(e.target.value)} />
        <Select
          allowClear
          showSearch={{ optionFilterProp: 'label' }}
          placeholder="All banks"
          value={bank}
          onChange={(v) => { setBank(v || null); setPage(1); }}
          options={banksOf(rows)}
          style={{ width: 180 }}
        />
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Search product or bank"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          style={{ width: 220 }}
        />
      </div>
      <div style={{ fontSize: 12, color: '#64748b', marginBottom: 10 }}>
        {isLoan ? 'Amounts are % of the loan amount. ' : ''}Empty = the default amount (what a super agent earns). New amounts count for new leads only.
      </div>
      {unsaved && <Alert type="warning" showIcon style={{ marginBottom: 10 }} title="You have amounts that are not saved yet. Save each product you changed." />}

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <Table
          size="small"
          loading={loading}
          dataSource={levelRows(shown.slice((current - 1) * PER_PAGE, current * PER_PAGE), edits)}
          columns={columns}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: rows.length ? 'No product matches' : 'No products' }}
        />
      </div>
      {shown.length > PER_PAGE && (
        <Pagination size="small" align="end" current={current} pageSize={PER_PAGE} total={shown.length} showSizeChanger={false} onChange={setPage} style={{ marginTop: 12 }} />
      )}
    </>
  );
}
