import { useEffect, useState, useMemo } from 'react';
import { Card, Row, Col, Typography, Table, Tag, Empty, Skeleton, Space, Tabs, Statistic, Grid, Input, Alert } from 'antd';
import { CheckCircleOutlined, ClockCircleOutlined, RiseOutlined, DollarOutlined, LockOutlined, SearchOutlined, RollbackOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import api from '../../api/client';
import { aed } from '../../utils/dirham';
import { matchesSearch } from '../../utils/search';
import { agentPaidRows } from '../../utils/clawbackViews';
import { overrideStatusTag } from '../../utils/clawback';
import SlabBonus from '../../components/SlabBonus';

const productLabels = { credit_card: 'Credit Card', loan: 'Loan', account: 'Account' };

const Deducted = ({ amount }) => (amount > 0 ? <div style={{ fontSize: 11, color: '#dc2626' }}>{aed(amount)} clawback deducted</div> : null);
const TakenBack = ({ amount }) => (amount > 0 ? <div style={{ fontSize: 11, color: '#dc2626' }}>{aed(amount)} taken back</div> : null);

// Super agent or small agency: what it earns from its agents' leads (SA Differ, or
// the agency's share). Shows only its own amount, never the agent's commission.
function SuperAgentEarnings({ isSmallAgency }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    api.get('/super-agent/earnings').then((r) => setData(r.data)).catch(() => setData({ pending: 0, paid: 0, total: 0, leads: [] }));
  }, []);

  const cards = [
    { label: 'Pending Commission', value: data?.pending, color: '#f59e0b', icon: <ClockCircleOutlined />, sub: 'Waiting for MySilah to pay' },
    { label: 'Paid Commission', value: data?.paid, color: '#16a34a', icon: <CheckCircleOutlined />, sub: 'Already paid to you' },
    { label: 'Total Earned', value: data?.total, color: '#7c3aed', icon: <DollarOutlined />, sub: `From ${data?.leads?.length || 0} ${isSmallAgency ? 'agent' : 'sub-agent'} lead${data?.leads?.length === 1 ? '' : 's'}` },
  ];

  return (
    <div style={{ marginBottom: 28 }}>
      <div style={{ marginBottom: 12 }}>
        <Typography.Title level={5} style={{ margin: 0, fontWeight: 600 }}>{isSmallAgency ? 'Commission from Your Agents' : 'Sub-Agent Commission'}</Typography.Title>
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>What you earn when your {isSmallAgency ? 'agents' : 'sub-agents'}' leads are approved.</Typography.Text>
      </div>

      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        {cards.map((c) => (
          <Col xs={24} sm={8} key={c.label}>
            <div style={{
              borderRadius: 14, border: '1px solid #edf0f7', borderTop: `3px solid ${c.color}`,
              background: `linear-gradient(170deg, ${c.color}12 0%, #ffffff 45%, #f8faff 100%)`,
              boxShadow: '0 4px 16px rgba(15,23,42,0.08)', padding: '18px 20px', height: '100%',
            }}>
              {!data ? <Skeleton active paragraph={{ rows: 1 }} /> : (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8' }}>{c.label}</div>
                    <div style={{ width: 36, height: 36, borderRadius: 10, background: `${c.color}18`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.color, fontSize: 16 }}>{c.icon}</div>
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 700, color: '#1e293b', lineHeight: 1.2 }}>{aed(c.value)}</div>
                  <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 6 }}>{c.sub}</div>
                </>
              )}
            </div>
          </Col>
        ))}
      </Row>

      <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        <Table
          size="small" rowKey="_id" loading={!data} dataSource={data?.leads || []} pagination={{ pageSize: 5, size: 'small', hideOnSinglePage: true }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`No commission from ${isSmallAgency ? 'your agents' : 'sub-agents'} yet`} /> }}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: 'Reference', dataIndex: 'leadNumber', render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text> },
            { title: 'Client', dataIndex: 'customerName', render: (v) => <span style={{ fontWeight: 600 }}>{v}</span> },
            { title: isSmallAgency ? 'Agent' : 'Sub-Agent', render: (_, r) => r.agent?.name || '—' },
            { title: 'Product', render: (_, r) => r.product?.name || productLabels[r.productType] || '—' },
            { title: 'Bank', render: (_, r) => r.bank?.name || '—' },
            { title: 'Lead Status', dataIndex: 'status', render: (v) => <Tag style={{ textTransform: 'capitalize' }}>{(v || '').replace(/_/g, ' ')}</Tag> },
            { title: 'Your Commission', align: 'right', render: (_, r) => <div><span style={{ fontWeight: 700, color: r.amount > 0 ? '#7C3AED' : '#94a3b8' }}>{aed(r.amount)}</span><Deducted amount={r.clawbackDeducted} /><TakenBack amount={r.takenBack} /></div> },
            {
              title: 'Payout',
              render: (_, r) => {
                if (r.paymentStatus === 'none') return <Tag>No commission</Tag>;
                const { color, label } = overrideStatusTag(r.paymentStatus);
                return <Tag color={color}>{label}</Tag>;
              },
            },
          ]}
        />
      </div>
    </div>
  );
}

function Commissions() {
  const { user } = useSelector((s) => s.auth);
  const isSmallAgency = !!user?.isSmallAgency;
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;
  const [searchParams] = useSearchParams();
  const [ledger, setLedger] = useState(null);
  const [bonuses, setBonuses] = useState([]);
  const [search, setSearch] = useState('');

  useEffect(() => {
    api.get('/leads/ledger').then((res) => setLedger(res.data));
    // A small agency has its own slab bonus instead.
    if (!isSmallAgency) api.get('/volume-bonuses').then((res) => setBonuses(res.data));
  }, [isSmallAgency]);

  const paidLeads = (ledger?.leads || []).filter((l) => l.commissionStatus === 'paid');
  const payableLeads = (ledger?.leads || []).filter((l) => l.commissionStatus === 'payable');
  const pendingLeads = (ledger?.leads || []).filter((l) => l.commissionStatus === 'pending');
  const heldLeads = (ledger?.leads || []).filter((l) => l.holdAmount > 0 && !l.holdReleased && l.productType === 'credit_card');

  const paidRows = useMemo(() => agentPaidRows(paidLeads), [paidLeads]);
  const clawbacks = ledger?.clawbacks || [];

  // Search only narrows the tables; stat cards and tab counts stay on full totals.
  const leadMatches = (l) => matchesSearch(search, l.customerName, l.leadNumber, l.bank?.name, productLabels[l.productType]);
  const shownPaidRows = paidRows.filter(leadMatches);
  const shownPayableLeads = payableLeads.filter(leadMatches);
  const shownPendingLeads = pendingLeads.filter(leadMatches);
  const shownHeldLeads = heldLeads.filter(leadMatches);
  const shownClawbacks = clawbacks.filter((c) => matchesSearch(search, c.customerName, c.leadNumber, c.reason));

  const paidColumns = [
    {
      title: 'Reference',
      dataIndex: 'leadNumber',
      render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text>,
    },
    { title: 'Client', dataIndex: 'customerName', render: (v) => <span style={{ fontWeight: 600 }}>{v}</span> },
    { title: 'Product', dataIndex: 'productType', render: (v) => productLabels[v] },
    { title: 'Bank', dataIndex: ['bank', 'name'] },
    {
      title: 'Type',
      render: (_, row) => row._type === 'hold_release'
        ? <Tag color="purple" style={{ fontSize: 11 }}>Hold Released</Tag>
        : <Tag color="green" style={{ fontSize: 11 }}>Payout</Tag>,
    },
    {
      title: 'Amount',
      align: 'right',
      render: (_, row) => (
        <div>
          <span style={{ color: row._type === 'hold_release' ? '#7c3aed' : '#16a34a', fontWeight: 700 }}>
            {aed(row._amount)}
          </span>
          <Deducted amount={row._clawbackDeducted} />
          {row._type === 'payout' && <TakenBack amount={row.commissionTakenBack} />}
        </div>
      ),
    },
    {
      title: 'Date',
      render: (_, row) => row._date ? new Date(row._date).toLocaleDateString() : '—',
    },
  ];

  const pendingPayoutColumns = [
    {
      title: 'Reference',
      dataIndex: 'leadNumber',
      render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text>,
    },
    { title: 'Client', dataIndex: 'customerName', render: (v) => <span style={{ fontWeight: 600 }}>{v}</span> },
    { title: 'Product', dataIndex: 'productType', render: (v) => productLabels[v] },
    { title: 'Bank', dataIndex: ['bank', 'name'] },
    {
      title: 'Payout',
      dataIndex: 'commission',
      align: 'right',
      render: (v) => <span style={{ fontWeight: 700, color: '#0891b2' }}>{aed(v)}</span>,
    },
    {
      title: 'Status',
      render: () => <Tag color="cyan">Payout Ready</Tag>,
    },
  ];

  const expectedPayoutColumns = [
    {
      title: 'Reference',
      dataIndex: 'leadNumber',
      render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text>,
    },
    { title: 'Client', dataIndex: 'customerName', render: (v) => <span style={{ fontWeight: 600 }}>{v}</span> },
    { title: 'Product', dataIndex: 'productType', render: (v) => productLabels[v] },
    { title: 'Bank', dataIndex: ['bank', 'name'] },
    {
      title: 'Expected Payout',
      dataIndex: 'commission',
      align: 'right',
      render: (v) => <span style={{ fontWeight: 700, color: '#b45309' }}>{aed(v)}</span>,
    },
    {
      title: 'Status',
      render: () => <Tag color="gold">Pending</Tag>,
    },
  ];

  const StatCard = ({ loading, icon, iconColor, label, value, sub, borderColor }) => (
    <div
      style={{
        borderRadius: 14, border: '1px solid #edf0f7', borderTop: `3px solid ${borderColor}`,
        background: `linear-gradient(170deg, ${borderColor}12 0%, #ffffff 45%, #f8faff 100%)`,
        boxShadow: '0 4px 16px rgba(15,23,42,0.08)', padding: '18px 20px', height: '100%',
        transition: 'box-shadow 0.2s, transform 0.2s', cursor: 'default',
      }}
      onMouseEnter={e => { e.currentTarget.style.boxShadow = `0 8px 24px ${borderColor}28`; e.currentTarget.style.transform = 'translateY(-2px)'; }}
      onMouseLeave={e => { e.currentTarget.style.boxShadow = '0 4px 16px rgba(15,23,42,0.08)'; e.currentTarget.style.transform = 'translateY(0)'; }}
    >
      {loading ? <Skeleton active paragraph={{ rows: 1 }} /> : (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8' }}>{label}</div>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: `${borderColor}18`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: iconColor, fontSize: 16 }}>{icon}</div>
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#1e293b', lineHeight: 1.2 }}>{value}</div>
          <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 6 }}>{sub}</div>
        </>
      )}
    </div>
  );

  return (
    <>
      <div style={{ marginBottom: 12 }}>
        <Typography.Title level={4} style={{ margin: 0, fontWeight: 500 }}>Payouts &amp; Earnings</Typography.Title>
        <Typography.Text type="secondary">Track your payouts, pending settlements, and expected earnings.</Typography.Text>
      </div>

      {user?.isSuperAgent && <SuperAgentEarnings isSmallAgency={isSmallAgency} />}

      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={24} sm={12} lg={6}>
          <StatCard
            loading={!ledger}
            icon={<CheckCircleOutlined />}
            iconColor="#16a34a"
            label="Paid Out"
            value={aed(ledger?.paid)}
            sub={`${paidLeads.length} closed deal${paidLeads.length !== 1 ? 's' : ''}`}
            borderColor="#22c55e"
            bg="#f0fdf4"
            valueColor="#15803d"
          />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <StatCard
            loading={!ledger}
            icon={<ClockCircleOutlined />}
            iconColor="#0891b2"
            label="Payout Ready"
            value={aed(ledger?.payable)}
            sub="Approved, ready to be paid"
            borderColor="#06b6d4"
            bg="#ecfeff"
            valueColor="#0e7490"
          />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <StatCard
            loading={!ledger}
            icon={<RiseOutlined />}
            iconColor="#b45309"
            label="Expected Earnings"
            value={aed(ledger?.pending)}
            sub="If active cases close"
            borderColor="#f59e0b"
            bg="#fffbeb"
            valueColor="#92400e"
          />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <StatCard
            loading={!ledger}
            icon={<LockOutlined />}
            iconColor="#7c3aed"
            label="On Hold"
            value={aed(ledger?.held)}
            sub={`${heldLeads.length} hold${heldLeads.length !== 1 ? 's' : ''} — pending release`}
            borderColor="#a855f7"
            bg="#faf5ff"
            valueColor="#6b21a8"
          />
        </Col>
      </Row>

      {isSmallAgency && <SlabBonus />}

      {!isSmallAgency && ledger?.monthlyBonus?.amount > 0 && (
        <div
          style={{
            marginBottom: 20,
            background: '#f0fdf4',
            border: '1px solid #86efac',
            borderLeft: '4px solid #22c55e',
            borderRadius: 10,
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <RiseOutlined style={{ color: '#16a34a', fontSize: 18 }} />
          <span style={{ color: '#15803d' }}>
            <strong>Volume bonus unlocked this month: {aed(ledger.monthlyBonus.amount)}</strong>
            {' '}— you've hit {ledger.monthlyBonus.approvedCount} approved leads (threshold {ledger.monthlyBonus.threshold}).
          </span>
        </div>
      )}

      {ledger?.clawbackDue > 0 && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12, borderRadius: 10 }}
          message={<>You owe {aed(ledger.clawbackDue)}. It is taken from your next payouts. The Clawbacks tab shows why.</>}
        />
      )}

      <div className="leads-filter-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <Input
          allowClear
          placeholder="Search client, reference, bank..."
          prefix={<SearchOutlined />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: 280, maxWidth: '100%', flexShrink: 1, borderRadius: 6 }}
        />
      </div>

      <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0', padding: isMobile ? '0 12px 12px' : '0 24px 24px' }}>
        <Tabs
          defaultActiveKey={searchParams.get('tab') || 'paid'}
          style={{ marginTop: 0 }}
          items={[
            {
              key: 'paid',
              label: (
                <span>
                  <CheckCircleOutlined style={{ color: '#16a34a', marginRight: 6 }} />
                  Paid ({paidLeads.length})
                </span>
              ),
              children: (
                <Table
                  size="small"
                  rowKey="_rowKey"
                  dataSource={shownPaidRows}
                  columns={paidColumns}
                  scroll={{ x: 'max-content' }}
                  pagination={{ pageSize: 10 }}
                  locale={{ emptyText: <Empty description="No payouts yet" /> }}
                />
              ),
            },
            {
              key: 'pending_payout',
              label: (
                <span>
                  <ClockCircleOutlined style={{ color: '#0891b2', marginRight: 6 }} />
                  Payout Ready ({payableLeads.length})
                </span>
              ),
              children: (
                <Table
                  size="small"
                  rowKey="_id"
                  dataSource={shownPayableLeads}
                  columns={pendingPayoutColumns}
                  scroll={{ x: 'max-content' }}
                  pagination={{ pageSize: 10 }}
                  locale={{ emptyText: <Empty description="No pending payouts" /> }}
                />
              ),
            },
            {
              key: 'expected_payout',
              label: (
                <span>
                  <RiseOutlined style={{ color: '#b45309', marginRight: 6 }} />
                  Expected Payout ({pendingLeads.length})
                </span>
              ),
              children: (
                <Table
                  size="small"
                  rowKey="_id"
                  dataSource={shownPendingLeads}
                  columns={expectedPayoutColumns}
                  scroll={{ x: 'max-content' }}
                  pagination={{ pageSize: 10 }}
                  locale={{ emptyText: <Empty description="No expected payouts" /> }}
                />
              ),
            },
            ...(heldLeads.length > 0 ? [{
              key: 'held',
              label: (
                <span>
                  <LockOutlined style={{ color: '#7c3aed', marginRight: 6 }} />
                  On Hold ({heldLeads.length})
                </span>
              ),
              children: (
                <Table
                  size="small"
                  rowKey="_id"
                  dataSource={shownHeldLeads}
                  columns={[
                    { title: 'Reference', dataIndex: 'leadNumber', render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text> },
                    { title: 'Client', dataIndex: 'customerName', render: (v) => <span style={{ fontWeight: 600 }}>{v}</span> },
                    { title: 'Bank', dataIndex: ['bank', 'name'] },
                    { title: 'Commission', dataIndex: 'commission', align: 'right', render: (v) => <span style={{ fontWeight: 700 }}>{aed(v)}</span> },
                    {
                      title: 'On Hold',
                      dataIndex: 'holdAmount',
                      align: 'right',
                      render: (v, row) => (
                        <div>
                          <span style={{ fontWeight: 700, color: '#7c3aed' }}>{aed(v)}</span>
                          {row.clawbackUntil && (
                            <div style={{ fontSize: 10, color: '#94a3b8' }}>Until {new Date(row.clawbackUntil).toLocaleDateString()}</div>
                          )}
                        </div>
                      ),
                    },
                    { title: 'Paid On', dataIndex: 'commissionPaidAt', render: (d) => d ? new Date(d).toLocaleDateString() : '—' },
                  ]}
                  scroll={{ x: 'max-content' }}
                  pagination={{ pageSize: 10 }}
                  locale={{ emptyText: <Empty description="No holds" /> }}
                />
              ),
            }] : []),
            ...(clawbacks.length > 0 ? [{
              key: 'clawbacks',
              label: (
                <span>
                  <RollbackOutlined style={{ color: '#dc2626', marginRight: 6 }} />
                  Clawbacks ({clawbacks.length})
                </span>
              ),
              children: (
                <Table
                  size="small"
                  rowKey="_id"
                  dataSource={shownClawbacks}
                  columns={[
                    { title: 'Reference', dataIndex: 'leadNumber', render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text> },
                    { title: 'Client', dataIndex: 'customerName', render: (v) => <span style={{ fontWeight: 600 }}>{v}</span> },
                    { title: 'Reason', dataIndex: 'reason', render: (v) => <div style={{ maxWidth: 260, whiteSpace: 'normal', wordBreak: 'break-word' }}>{v || '—'}</div> },
                    { title: 'Amount', dataIndex: 'amount', align: 'right', render: (v) => <span style={{ fontWeight: 700, color: '#dc2626' }}>−{aed(v)}</span> },
                    { title: 'Date', dataIndex: 'createdAt', render: (d) => d ? new Date(d).toLocaleDateString() : '—' },
                  ]}
                  scroll={{ x: 'max-content' }}
                  pagination={{ pageSize: 10 }}
                  locale={{ emptyText: <Empty description="No clawbacks" /> }}
                />
              ),
            }] : []),
          ]}
        />
      </div>

      {!isSmallAgency && bonuses.filter((b) => b.active).length > 0 && (
        <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0', padding: isMobile ? '12px' : '16px 24px', marginTop: 16 }}>
          <Typography.Text strong style={{ fontSize: 13, display: 'block', marginBottom: 12 }}>
            <DollarOutlined style={{ marginRight: 6, color: '#7C3AED' }} />Volume Bonuses
          </Typography.Text>
          <Row gutter={[12, 12]}>
            {bonuses.filter((b) => b.active).sort((a, c) => a.threshold - c.threshold).map((b) => (
              <Col key={b._id}>
                <Card
                  size="small"
                  style={{ borderRadius: 8, borderLeft: '3px solid #7C3AED', background: '#f3e8ff', minWidth: 180 }}
                  styles={{ body: { padding: '10px 14px' } }}
                >
                  <Statistic
                    title={<span style={{ fontSize: 11, color: '#7C3AED' }}>{b.threshold}+ approvals/month</span>}
                    value={b.amount}
                    formatter={(v) => aed(v)}
                    valueStyle={{ fontSize: 16, fontWeight: 700, color: '#4338ca' }}
                  />
                </Card>
              </Col>
            ))}
          </Row>
        </div>
      )}
    </>
  );
}

export default Commissions;
