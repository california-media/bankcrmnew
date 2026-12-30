import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Empty, Grid, Input, InputNumber, message, Pagination, Segmented, Skeleton, Table, Typography } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { useSelector } from 'react-redux';
import { Navigate } from 'react-router-dom';
import api from '../../api/client';
import { aed, aedSymbol } from '../../utils/dirham';
import { agentAmountState } from '../../utils/reward';
import { matchesSearch } from '../../utils/search';

const TYPES = [
  { value: 'credit_card', label: 'Cards' },
  { value: 'loan', label: 'Loans' },
  { value: 'account', label: 'Accounts' },
];
const PAGE_SIZE = 20; // products
const amountText = (amount, productType) => (productType === 'loan' ? `${amount}%` : aed(amount));

function AmountInput({ level, productType, value, onChange }) {
  const { tooHigh } = agentAmountState(level, value);
  const isLoan = productType === 'loan';
  return (
    <div>
      <InputNumber
        min={0}
        controls={false}
        value={value}
        onChange={onChange}
        status={tooHigh ? 'error' : undefined}
        placeholder={level.ownAgentAmount === null ? String(level.agentAmount) : 'Normal'}
        prefix={isLoan ? undefined : aedSymbol({ color: '#94a3b8' })}
        suffix={isLoan ? '%' : undefined}
        aria-label={`Your agents get, salary from ${level.minimumSalary}`}
        style={{ width: '100%', maxWidth: 130 }}
      />
      {tooHigh && (
        <div style={{ fontSize: 11, color: '#dc2626', marginTop: 2 }}>
          {value === level.ownAgentAmount
            ? <>Above your amount: your agents get {amountText(level.agentAmount, productType)}</>
            : <>Not more than {amountText(level.total, productType)}</>}
        </div>
      )}
    </div>
  );
}

function Keeps({ level, productType, value }) {
  const { keeps } = agentAmountState(level, value);
  if (keeps === null) return <span style={{ color: '#94a3b8', fontSize: 12 }}>After saving</span>;
  return <span style={{ fontWeight: 700, color: '#16a34a' }}>{amountText(keeps, productType)}</span>;
}

/**
 * A small agency's own page for what its agents get (only with MySilah's permission): one amount
 * per product and salary level, the same for all its agents. What is not saved yet is in `typed`:
 * { [product id]: { [level]: amount, null = the normal agent amount } }.
 */
export default function AgentAmounts() {
  const user = useSelector((s) => s.auth.user);
  const isMobile = !Grid.useBreakpoint().md;
  const [productType, setProductType] = useState('credit_card');
  const [rows, setRows] = useState({}); // by product type
  const [typed, setTyped] = useState({});
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [saving, setSaving] = useState(null);
  const [problem, setProblem] = useState(null); // null | 'denied' | 'failed'
  const allowed = !!user?.canSetAgentRates && problem !== 'denied';

  const load = useCallback((type) => {
    api.get('/small-agencies/mine/rates', { params: { type } })
      .then((r) => { setRows((all) => ({ ...all, [type]: r.data })); setProblem(null); })
      .catch((err) => setProblem(err.response?.status === 403 ? 'denied' : 'failed'));
  }, []);
  useEffect(() => { if (allowed) load(productType); }, [allowed, load, productType]);

  const list = rows[productType];
  const found = useMemo(() => (list || []).filter((r) => matchesSearch(search, r.product.name, r.product.bank?.name)), [list, search]);
  const shown = found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const valueOf = (row, level) => {
    const own = typed[row.product._id]?.[level.level];
    return own === undefined ? level.ownAgentAmount : own;
  };
  const setValue = (row, level, amount) => setTyped((t) => ({
    ...t, [row.product._id]: { ...t[row.product._id], [level.level]: amount },
  }));
  const changedLevels = (row) => row.levels.filter((l) => valueOf(row, l) !== l.ownAgentAmount);

  const save = async (row) => {
    const id = row.product._id;
    setSaving(id);
    try {
      const { data } = await api.put('/small-agencies/mine/rates', {
        productType: row.productType,
        product: id,
        brackets: changedLevels(row).map((l) => ({ level: l.level, agentAmount: valueOf(row, l) })),
      });
      setRows((all) => ({ ...all, [row.productType]: all[row.productType].map((r) => (r.product._id === id ? data : r)) }));
      setTyped((t) => ({ ...t, [id]: undefined }));
      message.success(`${row.product.name}: saved for new leads`);
    } catch (err) {
      message.error(err.response?.data?.message || 'The amounts could not be saved');
      // The product or its amounts changed meanwhile, or the permission is gone.
      if (err.response) load(row.productType);
    } finally {
      setSaving(null);
    }
  };

  const saveButton = (row) => {
    const changed = changedLevels(row);
    return (
      <Button
        type="primary" size="small" loading={saving === row.product._id} onClick={() => save(row)}
        disabled={!changed.length || changed.some((l) => agentAmountState(l, valueOf(row, l)).tooHigh)}
      >
        Save
      </Button>
    );
  };
  const productName = (row) => (
    <div>
      <div style={{ fontWeight: 600, color: '#0f172a' }}>{row.product.name}</div>
      <div style={{ fontSize: 12, color: '#94a3b8' }}>{row.product.bank?.name}</div>
    </div>
  );
  const input = (row, level) => (
    <AmountInput level={level} productType={productType} value={valueOf(row, level)} onChange={(v) => setValue(row, level, v)} />
  );

  if (!user?.isSmallAgency) return <Navigate to="/agent" replace />;

  const header = (
    <div style={{ marginBottom: 16 }}>
      <Typography.Title level={4} style={{ margin: 0, fontWeight: 500 }}>Agent Amounts</Typography.Title>
      {allowed && (
        <Typography.Text type="secondary">
          What your agents get for a lead. It is the same for all your agents and applies to new leads only. Leave it empty for the normal agent amount.
        </Typography.Text>
      )}
    </div>
  );
  if (!allowed) {
    return <>{header}<Alert type="info" showIcon style={{ borderRadius: 10 }} message="MySilah sets the amounts of your agents." /></>;
  }

  const oneProduct = (r) => ({ rowSpan: r.first ? r.row.levels.length : 0 });
  // Under a spanning product cell these are the first and last cell of their row, which index.css pads 8px more.
  const inner = (side, r, content) => <div style={{ [side]: r.first ? 0 : -8 }}>{content}</div>;
  const columns = [
    { title: 'Product', render: (_, r) => productName(r.row), onCell: oneProduct },
    { title: 'Salary from', render: (_, r) => inner('marginLeft', r, aed(r.level.minimumSalary)) },
    { title: 'You get', align: 'right', render: (_, r) => <span style={{ fontWeight: 600 }}>{amountText(r.level.total, productType)}</span> },
    { title: 'Your agents get', width: 170, render: (_, r) => input(r.row, r.level) },
    { title: 'You keep', align: 'right', render: (_, r) => inner('marginRight', r, <Keeps level={r.level} productType={productType} value={valueOf(r.row, r.level)} />) },
    { title: '', align: 'right', render: (_, r) => saveButton(r.row), onCell: oneProduct },
  ];
  const smallLabel = { fontSize: 11, color: '#94a3b8', marginBottom: 2 };

  return (
    <>
      {header}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        <Segmented options={TYPES} value={productType} onChange={(v) => { setProductType(v); setPage(1); }} />
        <Input
          allowClear prefix={<SearchOutlined />} placeholder="Search product or bank" value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          style={{ width: isMobile ? '100%' : 260, borderRadius: 6 }}
        />
      </div>

      {problem === 'failed' ? (
        <Alert
          type="error" showIcon style={{ borderRadius: 10 }} message="The amounts could not be loaded."
          action={<Button size="small" onClick={() => load(productType)}>Retry</Button>}
        />
      ) : !list ? <Skeleton active /> : !found.length ? <Empty description="No products found" /> : isMobile ? (
        shown.map((row) => (
          <div key={row.product._id} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: '12px 14px', marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>{productName(row)}{saveButton(row)}</div>
            {row.levels.map((level) => (
              <div key={level.level} style={{ borderTop: '1px solid #f1f5f9', marginTop: 10, paddingTop: 10 }}>
                <div style={{ fontSize: 12, color: '#475569', marginBottom: 6 }}>Salary from {aed(level.minimumSalary)}</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.5fr 1fr', gap: 8 }}>
                  <div><div style={smallLabel}>You get</div><span style={{ fontWeight: 600 }}>{amountText(level.total, productType)}</span></div>
                  <div><div style={smallLabel}>Your agents get</div>{input(row, level)}</div>
                  <div style={{ textAlign: 'right' }}><div style={smallLabel}>You keep</div><Keeps level={level} productType={productType} value={valueOf(row, level)} /></div>
                </div>
              </div>
            ))}
          </div>
        ))
      ) : (
        <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
          <Table
            size="small" pagination={false} scroll={{ x: 'max-content' }} columns={columns}
            dataSource={shown.flatMap((row) => row.levels.map((level, i) => ({ key: `${row.product._id}-${level.level}`, row, level, first: i === 0 })))}
          />
        </div>
      )}
      {problem !== 'failed' && (
        <Pagination
          size="small" align="end" hideOnSinglePage current={page} pageSize={PAGE_SIZE} total={found.length}
          onChange={setPage} showSizeChanger={false} style={{ marginTop: 12 }}
        />
      )}
    </>
  );
}
