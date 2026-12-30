import { useEffect, useState } from 'react';
import { Card, Col, Row, Typography, Tag, Space, Table, Button, Skeleton, Grid } from 'antd';

const { useBreakpoint } = Grid;
import {
  DollarOutlined,
  ClockCircleOutlined,
  FolderOpenOutlined,
  CheckCircleOutlined,
  PlusOutlined,
  CopyOutlined,
  RiseOutlined,
} from '@ant-design/icons';
import { useSelector } from 'react-redux';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import api from '../../api/client';
import NoticeBanner from '../../components/NoticeBanner';
import { aed } from '../../utils/dirham';
import { isClawedBack } from '../../utils/leadClawback';
import ClawedBackTag from '../../utils/clawedBackTag';
import { PRODUCT_LABELS } from '../../utils/productTypes';

const statusTag = {
  draft: { color: 'default', label: 'Draft' },
  submitted: { color: 'blue', label: 'New Lead' },
  under_review: { color: 'gold', label: 'Under Review' },
  assigned: { color: 'cyan', label: 'Assigned' },
  approved: { color: 'green', label: 'Approved' },
  rejected: { color: 'red', label: 'Rejected' },
  disbursed: { color: 'purple', label: 'Disbursed' },
};


// Payout tag under the amount; a clawed-back reward is red "Clawed back", not "Pending".
const payoutTag = (row) => {
  if (isClawedBack(row) || row.commissionStatus === 'clawed_back') return { color: 'red', label: 'Clawed back' };
  if (row.commissionStatus === 'none') return null;
  if (row.commissionStatus === 'paid') return { color: 'green', label: 'Received' };
  if (row.commissionStatus === 'payable') return { color: 'cyan', label: 'Payout Ready' };
  return { color: 'gold', label: 'Pending' };
};
const amountStyle = (row) => (isClawedBack(row) ? { color: '#94a3b8', textDecoration: 'line-through' } : {});

const PIPELINE_STAGES = [
  { key: 'submitted',    view: 'submitted',     label: 'NEW',       bg: '#e0f7fa', border: '#a5f3fc', dot: '#06b6d4', text: '#0e7490' },
  { key: 'approved',     view: 'approved_only', label: 'APPROVED',  bg: '#f3e8ff', border: '#d8b4fe', dot: '#a855f7', text: '#7e22ce' },
  { key: 'cpvDone',      view: 'cpv_done',      label: 'CPV DONE',  bg: '#fef9c3', border: '#fde047', dot: '#eab308', text: '#a16207' },
  { key: 'activateDone', view: 'activated',     label: 'ACTIVATED', bg: '#e0f2fe', border: '#7dd3fc', dot: '#0ea5e9', text: '#0369a1' },
  { key: 'disbursed',    view: 'disbursed',     label: 'PAID',      bg: '#dcfce7', border: '#86efac', dot: '#22c55e', text: '#15803d' },
];

const LeadPipeline = ({ stats }) => {
  const max = Math.max(1, ...PIPELINE_STAGES.map((s) => stats?.[s.key] ?? 0));
  return (
    <Card
      title={
        <div>
          <div style={{ fontWeight: 700, fontSize: 15 }}>Lead Pipeline</div>
          <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 400, marginTop: 2 }}>
            New → Approved → CPV Done → Activated → Paid
          </div>
        </div>
      }
      extra={<Link to="/agent/leads" style={{ fontSize: 13, color: '#0f172a', fontWeight: 600 }}>View all →</Link>}
      style={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' }}
      styles={{ header: { borderBottom: '1px solid #f1f5f9', paddingTop: 16, paddingBottom: 12 }, body: { padding: '16px 24px' } }}
    >
      {PIPELINE_STAGES.map((stage) => {
        const count = stats?.[stage.key] ?? 0;
        const pct = Math.max(count === 0 ? 2 : (count / max) * 100, 2);
        return (
          <Link key={stage.key} to={`/agent/leads?view=${stage.view}`} style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10, textDecoration: 'none' }}>
            {/* Label pill */}
            <div style={{ width: 100, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 999, background: stage.bg, border: `1.5px solid ${stage.border}`, fontSize: 10, fontWeight: 700, color: stage.text, whiteSpace: 'nowrap' }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: stage.dot, flexShrink: 0 }} />
              {stage.label}
            </div>
            {/* Bar track */}
            <div style={{ flex: 1, height: 22, background: '#f1f5f9', borderRadius: 999, overflow: 'hidden', position: 'relative' }}>
              <div style={{
                height: '100%',
                width: `${pct}%`,
                borderRadius: 999,
                background: 'linear-gradient(90deg, #7C3AED 0%, #0EA5E9 45%, #3b82f6 100%)',
                transition: 'width 0.4s ease',
                display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
                paddingRight: count > 0 ? 12 : 0,
              }}>
                {count > 0 && pct > 16 && (
                  <span style={{ color: '#fff', fontWeight: 700, fontSize: 13 }}>{count}</span>
                )}
              </div>
            </div>
            {/* Count outside bar when bar too small */}
            <div style={{ width: 24, textAlign: 'right', fontSize: 13, fontWeight: 700, color: '#334155', flexShrink: 0 }}>
              {(count === 0 || pct <= 16) ? count : ''}
            </div>
          </Link>
        );
      })}
    </Card>
  );
};

const StatCard = ({ title, value, sub, icon, gradient, shadowColor, loading, link }) =>
  loading ? (
    <Card styles={{ body: { padding: '22px 24px' } }} style={{ borderRadius: 16, border: '1px solid #e2e8f0', height: '100%' }}>
      <Skeleton active paragraph={{ rows: 2 }} />
    </Card>
  ) : (
    <Link to={link} style={{ display: 'block', height: '100%', textDecoration: 'none' }}>
    <div
      style={{ borderRadius: 16, background: gradient, boxShadow: `0 8px 28px ${shadowColor}55, 0 2px 8px ${shadowColor}30`, height: '100%', overflow: 'hidden', padding: '24px', position: 'relative', transition: 'box-shadow 0.25s, transform 0.25s', cursor: 'pointer' }}
      onMouseEnter={e => { e.currentTarget.style.boxShadow = `0 20px 52px ${shadowColor}70, 0 6px 18px ${shadowColor}45`; e.currentTarget.style.transform = 'translateY(-3px)'; }}
      onMouseLeave={e => { e.currentTarget.style.boxShadow = `0 8px 28px ${shadowColor}55, 0 2px 8px ${shadowColor}30`; e.currentTarget.style.transform = 'translateY(0)'; }}
    >
      <div style={{ position: 'absolute', right: -12, top: -12, fontSize: 88, color: 'rgba(255,255,255,0.13)', lineHeight: 1, pointerEvents: 'none' }}>
        {icon}
      </div>
      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1.2, color: 'rgba(255,255,255,0.72)', marginBottom: 12 }}>
        {title}
      </div>
      <div style={{ fontSize: 30, fontWeight: 800, color: '#fff', lineHeight: 1, marginBottom: sub ? 8 : 0 }}>
        {value}
      </div>
      {sub && <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.68)' }}>{sub}</div>}
    </div>
    </Link>
  );

function AgentDashboard() {
  const { user } = useSelector((s) => s.auth);
  const navigate = useNavigate();
  const location = useLocation();
  const [stats, setStats] = useState(null);
  const [recent, setRecent] = useState([]);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const screens = useBreakpoint();
  const isMobile = !screens.md;

  useEffect(() => {
    api.get('/leads/stats').then((res) => setStats(res.data));
    api.get('/leads/mine').then((res) => setRecent(res.data.slice(0, 6))).finally(() => setLoadingRecent(false));
  }, []);

  // Leads sent in and not approved yet: their reward is in "Expected Earnings", never in "Pending Payout".
  const openCount = (stats?.submitted || 0) + (stats?.underReview || 0) + (stats?.assigned || 0);

  const cards = [
    { key: 'paid', title: 'Payout Earned', value: aed(stats?.paidEarnings), sub: 'Lifetime payout', icon: <DollarOutlined />, gradient: 'linear-gradient(135deg, #15803d 0%, #22c55e 100%)', shadowColor: '#15803d', link: '/agent/commissions?tab=paid' },
    { key: 'expected', title: 'Expected Earnings', value: aed(stats?.expectedEarnings), sub: `${openCount} lead${openCount !== 1 ? 's' : ''} not approved yet`, icon: <RiseOutlined />, gradient: 'linear-gradient(135deg, #0e7490 0%, #22d3ee 100%)', shadowColor: '#0e7490', link: '/agent/leads?view=pending' },
    { key: 'pending', title: 'Pending Payout', value: aed(stats?.pendingEarnings), sub: 'Approved, not paid yet', icon: <ClockCircleOutlined />, gradient: 'linear-gradient(135deg, #1d4ed8 0%, #60a5fa 100%)', shadowColor: '#1d4ed8', link: '/agent/commissions?tab=pending_payout' },
    { key: 'active', title: 'Active Cases', value: stats?.active ?? 0, sub: 'In pipeline', icon: <FolderOpenOutlined />, gradient: 'linear-gradient(135deg, #b45309 0%, #fbbf24 100%)', shadowColor: '#b45309', link: '/agent/leads?view=pending' },
    { key: 'closed', title: 'Closed Deals', value: stats?.disbursed ?? 0, sub: 'Successfully disbursed', icon: <CheckCircleOutlined />, gradient: 'linear-gradient(135deg, #6d28d9 0%, #a78bfa 100%)', shadowColor: '#6d28d9', link: '/agent/leads?tab=archive' },
  ];

  const columns = [
    {
      title: 'Lead ID',
      dataIndex: 'leadNumber',
      render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text>,
    },
    {
      title: 'Client',
      dataIndex: 'customerName',
      render: (v, row) => (
        <div>
          <div style={{ fontWeight: 600 }}>{v}</div>
          <div style={{ fontSize: 12, color: '#888' }}>{row.bank?.name}</div>
        </div>
      ),
    },
    { title: 'Product', dataIndex: 'productType', render: (v) => PRODUCT_LABELS[v] || v },
    {
      title: 'Status',
      dataIndex: 'status',
      render: (s, row) => (isClawedBack(row) ? <ClawedBackTag lead={row} /> : <Tag color={statusTag[s]?.color}>{statusTag[s]?.label || s}</Tag>),
    },
    {
      title: 'Expected Earning',
      align: 'right',
      render: (_, row) => {
        const pay = payoutTag(row);
        return (
          <Space direction="vertical" size={0} style={{ alignItems: 'flex-end' }}>
            <span style={{ fontWeight: 600, ...amountStyle(row) }}>{aed(row.commission)}</span>
            {pay && <Tag color={pay.color} style={{ marginInlineEnd: 0, marginTop: 2 }}>{pay.label}</Tag>}
          </Space>
        );
      },
    },
  ];

  return (
    <>
      <NoticeBanner />
      {/* Hero Banner */}
      <div style={{
        background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 55%, #1d4ed8 100%)',
        borderRadius: 16,
        padding: isMobile ? '20px 18px' : '28px 32px',
        marginBottom: 24,
        display: 'flex',
        flexDirection: isMobile ? 'column' : 'row',
        justifyContent: 'space-between',
        alignItems: isMobile ? 'flex-start' : 'center',
        flexWrap: 'wrap',
        gap: 16,
        boxShadow: '0 8px 32px rgba(29,78,216,0.22)',
        position: 'relative',
        overflow: 'hidden',
      }}>
        <div style={{ position: 'absolute', right: -50, top: -50, width: 220, height: 220, borderRadius: '50%', background: 'rgba(255,255,255,0.05)' }} />
        <div style={{ position: 'absolute', right: 100, bottom: -70, width: 160, height: 160, borderRadius: '50%', background: 'rgba(255,255,255,0.04)' }} />
        <div>
          <div style={{ fontSize: isMobile ? 18 : 22, fontWeight: 800, color: '#fff', marginBottom: 4 }}>
            Welcome back, {(user.isSmallAgency && user.companyName) || (user.name || user.email).split(' ')[0]} 👋
          </div>
          <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.68)' }}>
            Here's what's happening with your portfolio today.
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, position: 'relative', zIndex: 1, width: isMobile ? '100%' : 'auto', justifyContent: isMobile ? 'space-between' : 'flex-end' }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1.5, color: 'rgba(255,255,255,0.55)', marginBottom: 6 }}>
              Your Referral Code
            </div>
            <Typography.Text
              copyable={{ icon: <CopyOutlined style={{ color: 'rgba(255,255,255,0.7)' }} />, text: user.referralCode }}
              style={{ fontFamily: 'monospace', fontSize: isMobile ? 20 : 26, fontWeight: 900, color: '#fff', letterSpacing: 3 }}
            >
              {user.referralCode}
            </Typography.Text>
            <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', marginTop: 4 }}>Share to earn referral bonuses</div>
          </div>
          <Link to="/agent/leads/new">
            <Button
              icon={<PlusOutlined />}
              size="middle"
              style={{ background: 'rgba(255,255,255,0.18)', border: '1px solid rgba(255,255,255,0.28)', color: '#fff', borderRadius: 8, fontWeight: 600 }}
            >
              Submit New Lead
            </Button>
          </Link>
        </div>
      </div>

      {/* Stat Cards */}
      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        {cards.map((c) => (
          <Col xs={24} sm={{ flex: '1 1 40%' }} lg={{ flex: '1 1 30%' }} xxl={{ flex: '1 1 0' }} key={c.key}>
            <StatCard {...c} loading={!stats} />
          </Col>
        ))}
      </Row>

      {/* Recent Leads + Right Column */}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={16}>
          <Card
            title={<span style={{ fontWeight: 700, fontSize: 15 }}>Recent Leads</span>}
            extra={<Link to="/agent/leads" style={{ fontSize: 13, color: '#3b82f6' }}>View all →</Link>}
            style={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' }}
            styles={{ header: { borderBottom: '2px solid #f1f5f9' }, body: isMobile ? { padding: '8px 0' } : {} }}
          >
            {isMobile ? (
              loadingRecent ? <Skeleton active paragraph={{ rows: 4 }} style={{ padding: '12px 16px' }} /> : (
                recent.map((row) => (
                  <div key={row._id} onClick={() => navigate(`/agent/leads/${row._id}`, { state: { from: location.pathname + location.search } })} style={{ cursor: 'pointer', padding: '12px 16px', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 14, color: '#0f172a', marginBottom: 2 }}>{row.customerName}</div>
                      <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 4 }}>{row.bank?.name} · {PRODUCT_LABELS[row.productType] || row.productType}</div>
                      <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 11 }}>{row.leadNumber}</Typography.Text>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
                      {isClawedBack(row)
                        ? <ClawedBackTag lead={row} />
                        : <Tag color={statusTag[row.status]?.color} style={{ marginInlineEnd: 0 }}>{statusTag[row.status]?.label || row.status}</Tag>}
                      <span style={{ fontSize: 13, fontWeight: 600, color: '#0f172a', ...amountStyle(row) }}>{aed(row.commission)}</span>
                      {payoutTag(row) && (
                        <Tag color={payoutTag(row).color} style={{ marginInlineEnd: 0, fontSize: 11 }}>{payoutTag(row).label}</Tag>
                      )}
                    </div>
                  </div>
                ))
              )
            ) : (
              <Table
                size="small"
                rowKey="_id"
                loading={loadingRecent}
                dataSource={recent}
                columns={columns}
                pagination={false}
                onRow={(row) => ({ onClick: () => navigate(`/agent/leads/${row._id}`, { state: { from: location.pathname + location.search } }), style: { cursor: 'pointer' } })}
              />
            )}
          </Card>
        </Col>
        <Col xs={24} lg={8}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, height: '100%' }}>
            {/* Performance This Month */}
            <Card
              style={{ borderRadius: 16, border: '1px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.06)', background: '#f3e8ff' }}
              styles={{ body: { padding: '20px 24px' } }}
            >
              <div style={{ fontWeight: 700, fontSize: 14, color: '#1e1b4b', marginBottom: 16 }}>Performance This Month</div>
              {[
                { label: 'Submitted', value: stats?.thisMonth?.submitted ?? 0, color: '#7C3AED', link: '/agent/leads?view=month_submitted' },
                { label: 'Approved', value: stats?.thisMonth?.approved ?? 0, color: '#16a34a', link: '/agent/leads?view=month_approved' },
                { label: 'Paid', value: stats?.thisMonth?.paid ?? 0, color: '#7c3aed', link: '/agent/commissions?tab=paid' },
              ].map((row) => (
                <Link key={row.label} to={row.link} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, textDecoration: 'none' }}>
                  <span style={{ fontSize: 13, color: '#475569', fontWeight: 500 }}>{row.label}</span>
                  <span style={{ fontSize: 20, fontWeight: 800, color: row.color, lineHeight: 1 }}>{row.value}</span>
                </Link>
              ))}
              <div style={{ height: 1, background: '#e9d5ff', margin: '12px 0' }} />
              <Link to="/agent/commissions?tab=paid" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', textDecoration: 'none' }}>
                <span style={{ fontSize: 12, color: '#7C3AED', fontWeight: 600 }}>Earned</span>
                <span style={{ fontSize: 16, fontWeight: 800, color: '#7C3AED' }}>{aed(stats?.thisMonth?.earned)}</span>
              </Link>
            </Card>
            <LeadPipeline stats={stats} />
          </div>
        </Col>
      </Row>
    </>
  );
}

export default AgentDashboard;
