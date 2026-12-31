import { useEffect, useState } from 'react';
import { Table, Typography, Button, Modal, Form, Input, InputNumber, Select, message, Space, Popconfirm, Row, Col, Card, Tag, Tooltip, Tabs, Badge, DatePicker } from 'antd';
import { PlusOutlined, EditOutlined, DeleteOutlined, StopOutlined, CheckCircleOutlined, TableOutlined, AppstoreOutlined, LockOutlined, EyeOutlined, ClockCircleOutlined, SearchOutlined, GiftOutlined } from '@ant-design/icons';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import dayjs from 'dayjs';
import api from '../../api/client';
import { matchesSearch } from '../../utils/search';
import PendingSuperAgents from './PendingSuperAgents';
import { aed } from '../../utils/dirham';
import { ACCOUNT_STATUS_LABELS, accountStatus } from '../../utils/accountStatus';
import { canChangeRates, canSeeRates, partnerName } from '../../utils/smallAgencyRates';
import CommonSlabsDrawer from './smallAgency/CommonSlabsDrawer';


const ColHead = ({ children }) => (
  <span style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', letterSpacing: 0.8, textTransform: 'uppercase' }}>{children}</span>
);

const StatusBadge = ({ user }) => {
  const active = user.isActive;
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 999,
      background: active ? '#f0fdf4' : '#f8fafc',
      border: `1px solid ${active ? '#bbf7d0' : '#e2e8f0'}`,
      fontSize: 11, fontWeight: 700,
      color: active ? '#15803d' : '#94a3b8',
    }}>
      <span style={{
        width: 5, height: 5, borderRadius: '50%',
        background: active ? '#22c55e' : '#94a3b8',
        boxShadow: active ? '0 0 0 2px #bbf7d0' : 'none',
      }} />
      {ACCOUNT_STATUS_LABELS[accountStatus(user)]}
    </span>
  );
};

const AVATAR_GRADIENTS = [
  'linear-gradient(135deg, #7C3AED, #8b5cf6)',
  'linear-gradient(135deg, #3b82f6, #06b6d4)',
  'linear-gradient(135deg, #f59e0b, #ef4444)',
  'linear-gradient(135deg, #10b981, #3b82f6)',
  'linear-gradient(135deg, #ec4899, #8b5cf6)',
  'linear-gradient(135deg, #14b8a6, #7C3AED)',
  'linear-gradient(135deg, #f97316, #eab308)',
];

const getGradient = (name = '') =>
  AVATAR_GRADIENTS[(name.charCodeAt(0) || 0) % AVATAR_GRADIENTS.length];

const AgentAvatar = ({ name }) => {
  const initials = (name || '?').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return (
    <div style={{
      width: 52, height: 52, borderRadius: '50%',
      background: '#7C3AED',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: 17, fontWeight: 700, color: '#fff',
      letterSpacing: 0.5, flexShrink: 0,
    }}>
      {initials}
    </div>
  );
};

// Three pages in one: agents, super agents (superOnly) and small agencies (smallAgencies).
function AdminAgents({ superOnly = false, smallAgencies = false }) {
  const { user } = useSelector((s) => s.auth);
  const isPartnerList = superOnly || smallAgencies;
  // The finance admin reads the small agencies; the other admins manage them.
  const viewOnly = smallAgencies && user.adminScope === 'finance';
  const [slabsOpen, setSlabsOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [viewMode, setViewMode] = useState('table');
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const [pwTarget, setPwTarget] = useState(null);
  const [pwSaving, setPwSaving] = useState(false);
  const [pwForm] = Form.useForm();
  const [agencies, setAgencies] = useState([]);
  // Tab kept in the URL (?tab=) so Back from an agent lands on the same tab.
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTabState] = useState(searchParams.get('tab') || 'all');
  const setTab = (t) => {
    setTabState(t);
    const next = new URLSearchParams(searchParams);
    next.set('tab', t);
    setSearchParams(next, { replace: true });
  };
  const [pending, setPending] = useState([]);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [dateRange, setDateRange] = useState(null);
  const [idFilter, setIdFilter] = useState('all'); // all | yes | no — has an Emirates ID saved

  const loadPending = () => {
    setPendingLoading(true);
    api.get('/admin/agencies/pending', { params: { type: smallAgencies ? 'small' : 'super' } }).then((res) => setPending(res.data)).finally(() => setPendingLoading(false));
  };

  const load = () => {
    setLoading(true);
    api.get(smallAgencies ? '/admin/small-agencies' : superOnly ? '/admin/super-agents' : '/admin/agents').then((res) => setAgents(res.data)).finally(() => setLoading(false));
  };
  const loadAgencies = () => api.get('/agencies').then((res) => setAgencies(res.data)).catch(() => {});

  useEffect(() => { load(); loadAgencies(); if (isPartnerList) loadPending(); }, []);

  const onSubmit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      await api.post('/admin/agents', values);
      message.success('Agent created');
      setOpen(false);
      form.resetFields();
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to create agent');
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (row) => {
    setEditTarget(row);
    editForm.setFieldsValue({
      name: row.name,
      email: row.email,
      phone: row.phone || '',
      holdPct: row.holdPct || 0,
      agency: row.agency?._id || row.agency || null,
      superAgentCode: row.superAgent?.superAgentCode || '',
    });
  };

  const onEdit = async () => {
    const { superAgentCode, ...values } = await editForm.validateFields();
    // Only when it was changed here: the agent may have been added to a small agency or removed since the list was loaded.
    if ((superAgentCode || '') !== (editTarget.superAgent?.superAgentCode || '')) values.superAgentCode = superAgentCode;
    setSaving(true);
    try {
      await api.patch(`/admin/agents/${editTarget._id}`, values);
      message.success(smallAgencies ? 'Small agency updated' : 'Agent updated');
      setEditTarget(null);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to update');
    } finally {
      setSaving(false);
    }
  };

  const viewAgent = (row) => navigate(`/admin/agents/${row._id}`, { state: { from: location.pathname + location.search } });

  const confirmToggle = (row) => {
    if (accountStatus(row) === 'rejected') {
      Modal.confirm({
        title: `Approve ${partnerName(row)}?`,
        content: 'This sign-up was rejected. Switching it on approves it, and it can sign in.',
        okText: 'Approve and switch on',
        onOk: () => onToggleActive(row),
      });
    } else if (row.isSmallAgency) {
      Modal.confirm({
        title: row.isActive ? `Switch off ${partnerName(row)}?` : `Switch on ${partnerName(row)}?`,
        content: row.isActive
          ? 'It cannot sign in any more. Its agents will work with MySilah directly and come back when you switch it on again. Leads already sent keep their amounts.'
          : 'It can sign in again. Its agents come back to it, except those who joined someone else meanwhile. Leads they sent in the meantime stay with MySilah.',
        okText: row.isActive ? 'Switch off' : 'Switch on',
        okButtonProps: { danger: row.isActive },
        onOk: () => onToggleActive(row),
      });
    } else if (row.isSuperAgent && row.isActive) {
      Modal.confirm({
        title: 'Deactivate this super agent?',
        content: 'Leads already submitted keep their commission, but all sub-agents will be detached and go to MySilah directly. New leads from them will no longer earn this super agent anything.',
        okText: 'Deactivate',
        okButtonProps: { danger: true },
        onOk: () => onToggleActive(row),
      });
    } else {
      onToggleActive(row);
    }
  };

  const onToggleActive = async (row) => {
    try {
      await api.patch(`/admin/agents/${row._id}/toggle-active`);
      if (row.isSmallAgency) message.success(row.isActive ? 'Small agency switched off' : 'Small agency switched on');
      else message.success(row.isActive ? 'Agent deactivated' : 'Agent activated');
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const openResetPassword = (row) => {
    setPwTarget(row);
    pwForm.resetFields();
  };

  const onResetPassword = async () => {
    const { password } = await pwForm.validateFields();
    setPwSaving(true);
    try {
      await api.patch(`/admin/agents/${pwTarget._id}/reset-password`, { password });
      message.success('Password updated');
      setPwTarget(null);
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to update password');
    } finally {
      setPwSaving(false);
    }
  };

  const onDelete = async (id) => {
    try {
      await api.delete(`/admin/agents/${id}`);
      message.success(smallAgencies ? 'Small agency deleted' : 'Agent deleted');
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to delete');
    }
  };

  const viewButton = (row) => (
    <Tooltip title="View">
      <Button size="small" type="text" icon={<EyeOutlined />} onClick={() => viewAgent(row)} style={{ color: '#64748b' }} />
    </Tooltip>
  );
  const [offLabel, onLabel] = smallAgencies ? ['Switch off', 'Switch on'] : ['Deactivate', 'Activate'];
  const manageButtons = (row) => (
    <>
      <Tooltip title="Edit">
        <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(row)} style={{ color: '#64748b' }} />
      </Tooltip>
      <Tooltip title="Reset Password">
        <Button size="small" type="text" icon={<LockOutlined />} onClick={() => openResetPassword(row)} style={{ color: '#64748b' }} />
      </Tooltip>
      {accountStatus(row) !== 'deleted' && (
        <Tooltip title={row.isActive ? offLabel : onLabel}>
          <Button size="small" type="text" icon={row.isActive ? <StopOutlined /> : <CheckCircleOutlined />} onClick={() => confirmToggle(row)} style={{ color: row.isActive ? '#f59e0b' : '#16a34a' }} />
        </Tooltip>
      )}
      <Popconfirm title={smallAgencies ? 'Delete small agency?' : 'Delete agent?'} description="This cannot be undone." onConfirm={() => onDelete(row._id)} okText="Delete" okButtonProps={{ danger: true }}>
        <Tooltip title="Delete">
          <Button size="small" type="text" danger icon={<DeleteOutlined />} />
        </Tooltip>
      </Popconfirm>
    </>
  );

  const agentColumns = [
    {
      title: <ColHead>Agent</ColHead>,
      render: (_, row) => (
        <div style={{ lineHeight: 1.5 }}>
          <div style={{ fontWeight: 500, fontSize: 14, color: '#0f172a' }}>
            <span onClick={() => openEdit(row)} style={{ cursor: 'pointer' }}>{row.name || '—'}</span>
            {row.isSuperAgent && <Tag color="purple" style={{ marginLeft: 8, fontSize: 10 }}>SUPER AGENT</Tag>}
          </div>
          <div style={{ fontSize: 12, color: '#94a3b8' }}>{row.email}</div>
          {row.phone && <div style={{ fontSize: 11, color: '#64748b' }}>{row.phone}</div>}
        </div>
      ),
    },
    {
      title: <ColHead>Agent Code</ColHead>,
      dataIndex: 'referralCode',
      width: 130,
      render: (v) => <span style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 600, color: '#1d4ed8' }}>{v || '—'}</span>,
    },
    {
      title: <ColHead>Emirates ID</ColHead>,
      dataIndex: 'emiratesId',
      render: (v) => v ? <span style={{ fontSize: 13, whiteSpace: 'nowrap' }}>{v}</span> : <span style={{ color: '#cbd5e1' }}>—</span>,
    },
    {
      title: <ColHead>Super Agent</ColHead>,
      width: 150,
      render: (_, row) => row.isSuperAgent ? (
        <div style={{ lineHeight: 1.4 }}>
          <span style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 700, color: '#7c3aed' }}>{row.superAgentCode}</span>
          <div style={{ fontSize: 11, color: '#64748b' }}>{row.subAgentCount || 0} sub-agent{row.subAgentCount === 1 ? '' : 's'}</div>
        </div>
      ) : row.superAgent ? (
        <div style={{ lineHeight: 1.4 }}>
          <span style={{ fontSize: 12, color: '#334155' }}>{partnerName(row.superAgent)}</span>
          {row.superAgent.isSmallAgency && <div style={{ fontSize: 11, color: '#64748b' }}>Small Agency</div>}
        </div>
      ) : <span style={{ color: '#cbd5e1' }}>—</span>,
    },
    {
      title: <ColHead>Referred By</ColHead>,
      width: 120,
      render: (_, row) => row.referredBy ? (
        <span style={{ fontSize: 12, color: '#334155' }}>{row.referredBy.name || row.referredBy.email}</span>
      ) : <span style={{ color: '#cbd5e1' }}>—</span>,
    },
    {
      key: 'leads',
      title: <ColHead>Leads</ColHead>,
      width: 65,
      align: 'center',
      render: (_, row) => <span style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>{row.stats?.total || 0}</span>,
    },
    {
      key: 'approved',
      title: <ColHead>Approved</ColHead>,
      width: 80,
      align: 'center',
      render: (_, row) => <span style={{ fontWeight: 700, fontSize: 14, color: '#16a34a' }}>{row.stats?.approved || 0}</span>,
    },
    {
      key: 'paid',
      title: <ColHead>Paid</ColHead>,
      width: 110,
      align: 'right',
      render: (_, row) => <span style={{ fontWeight: 700, fontSize: 13, color: '#7C3AED' }}>{aed(row.stats?.paidCommission)}</span>,
    },
    {
      title: <ColHead>Hold %</ColHead>,
      width: 80,
      align: 'center',
      render: (_, row) => row.holdPct > 0
        ? <Tag color="orange" icon={<LockOutlined />} style={{ fontSize: 11 }}>{row.holdPct}%</Tag>
        : <span style={{ color: '#cbd5e1' }}>—</span>,
    },
    {
      key: 'status',
      title: <ColHead>Status</ColHead>,
      width: 90,
      render: (_, row) => <StatusBadge user={row} />,
    },
    {
      key: 'joined',
      title: <ColHead>Joined</ColHead>,
      dataIndex: 'createdAt',
      width: 95,
      render: (d) => <span style={{ fontSize: 12, color: '#64748b' }}>{new Date(d).toLocaleDateString()}</span>,
    },
    {
      key: 'actions',
      title: <ColHead>Actions</ColHead>,
      width: 120,
      render: (_, row) => (
        <Space size={4} style={{ flexWrap: 'nowrap' }}>
          {viewButton(row)}
          {!viewOnly && manageButtons(row)}
        </Space>
      ),
    },
  ];

  const smallAgencyColumns = [
    {
      title: <ColHead>Company</ColHead>,
      render: (_, row) => (
        <div style={{ lineHeight: 1.5 }}>
          <span onClick={() => viewAgent(row)} style={{ fontWeight: 500, fontSize: 14, color: '#0f172a', cursor: 'pointer' }}>{partnerName(row)}</span>
          <div style={{ fontSize: 12, color: '#64748b' }}>{row.name}</div>
          <div style={{ fontSize: 12, color: '#94a3b8' }}>{row.email}</div>
          {row.phone && <div style={{ fontSize: 11, color: '#64748b' }}>{row.phone}</div>}
        </div>
      ),
    },
    {
      title: <ColHead>Trade Licence</ColHead>,
      dataIndex: 'tradeLicense',
      render: (v) => v ? <span style={{ fontSize: 13 }}>{v}</span> : <span style={{ color: '#cbd5e1' }}>—</span>,
    },
    {
      title: <ColHead>Join Code</ColHead>,
      render: (_, row) => (
        <div style={{ lineHeight: 1.4 }}>
          <span style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 700, color: '#7c3aed' }}>{row.superAgentCode}</span>
          <div style={{ fontSize: 11, color: '#64748b' }}>{row.subAgentCount || 0} agent{row.subAgentCount === 1 ? '' : 's'}</div>
        </div>
      ),
    },
    ...agentColumns.filter((c) => ['leads', 'approved', 'paid', 'status', 'joined', 'actions'].includes(c.key)),
  ];
  const columns = smallAgencies ? smallAgencyColumns : agentColumns;

  const [dateFrom, dateTo] = dateRange || [];
  const inDateRange = (d) => {
    if (dateFrom && dayjs(d).isBefore(dateFrom.startOf('day'))) return false;
    if (dateTo && dayjs(d).isAfter(dateTo.endOf('day'))) return false;
    return true;
  };
  const idMatches = (a) => idFilter === 'all' || (idFilter === 'yes') === !!a.emiratesId;
  const filteredAgents = agents.filter((a) => inDateRange(a.createdAt) && idMatches(a) && matchesSearch(
    search, a.name, a.email, a.phone, a.referralCode, a.superAgentCode, a.companyName, a.tradeLicense,
    a.agency?.name, a.superAgent?.name, a.superAgent?.email, a.superAgent?.companyName, a.referredBy?.name, a.referredBy?.email,
  ));
  const filteredPending = pending.filter((a) => inDateRange(a.createdAt) && matchesSearch(search, a.name, a.email, a.phone, a.location, a.emiratesId, a.companyName, a.tradeLicense));

  const pageTitle = smallAgencies ? 'Small Agencies' : superOnly ? 'Super Agents' : 'Agents';

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', rowGap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>{pageTitle}</h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button icon={<TableOutlined />} type={viewMode === 'table' ? 'primary' : 'default'} onClick={() => setViewMode('table')}>Table</Button>
          <Button icon={<AppstoreOutlined />} type={viewMode === 'card' ? 'primary' : 'default'} onClick={() => setViewMode('card')}>Cards</Button>
          {smallAgencies && canSeeRates(user) && (
            <Button icon={<GiftOutlined />} onClick={() => setSlabsOpen(true)}>Common slabs</Button>
          )}
          {!isPartnerList && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => { form.resetFields(); setOpen(true); }}>
              Add Agent
            </Button>
          )}
        </div>
      </div>

      <div className="leads-filter-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: isPartnerList ? 8 : 16, flexWrap: 'wrap' }}>
        <Input
          allowClear
          placeholder={smallAgencies ? 'Search company, name, licence, code...' : 'Search name, email, phone, code...'}
          prefix={<SearchOutlined />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: 280, maxWidth: '100%', flexShrink: 1, borderRadius: 6 }}
        />
        <DatePicker.RangePicker
          value={dateRange}
          onChange={setDateRange}
          allowClear
          format="DD MMM YYYY"
          placeholder={['Joined from', 'Joined to']}
          style={{ width: 260, maxWidth: '100%', borderRadius: 6 }}
        />
        {!smallAgencies && (
          <Select
            value={idFilter}
            onChange={setIdFilter}
            style={{ width: 190, maxWidth: '100%' }}
            options={[
              { value: 'all', label: 'All' },
              { value: 'yes', label: 'Has Emirates ID' },
              { value: 'no', label: 'No Emirates ID' },
            ]}
          />
        )}
      </div>

      {isPartnerList && (
        <Tabs
          activeKey={tab}
          onChange={setTab}
          items={[
            { key: 'all', label: <span>{smallAgencies ? 'All' : 'All Super Agents'} ({agents.length})</span> },
            {
              key: 'pending',
              label: (
                <span>
                  <ClockCircleOutlined style={{ color: '#f59e0b', marginRight: 5 }} />
                  Pending Approval
                  {pending.length > 0 && <Badge count={pending.length} style={{ marginLeft: 8, backgroundColor: '#f59e0b' }} />}
                </span>
              ),
            },
          ]}
        />
      )}

      {isPartnerList && tab === 'pending' ? (
        <PendingSuperAgents smallAgencies={smallAgencies} pending={filteredPending} searching={!!search.trim() || !!dateRange} loading={pendingLoading} onChanged={() => { loadPending(); load(); }} />
      ) : viewMode === 'table' ? (
        <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
          <Table size="small" rowKey="_id" loading={loading} dataSource={filteredAgents} columns={columns} scroll={{ x: 'max-content' }} />
        </div>
      ) : (
        <Row gutter={[14, 14]}>
          {filteredAgents.map((row) => (
            <Col key={row._id} xs={24} sm={12} lg={8}>
              <div style={{
                borderRadius: 16,
                border: '1px solid #ede9fe',
                background: '#fff',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                boxShadow: '0 2px 12px rgba(124,58,237,0.08), 0 1px 3px rgba(124,58,237,0.05)',
                transition: 'box-shadow 0.2s, transform 0.2s',
                cursor: 'pointer',
              }}
                onClick={() => viewAgent(row)}
                onMouseEnter={e => { e.currentTarget.style.boxShadow = '0 8px 28px rgba(124,58,237,0.18)'; e.currentTarget.style.transform = 'translateY(-1.5px)'; e.currentTarget.style.borderColor = '#c4b5fd'; }}
                onMouseLeave={e => { e.currentTarget.style.boxShadow = '0 2px 12px rgba(124,58,237,0.08), 0 1px 3px rgba(124,58,237,0.05)'; e.currentTarget.style.transform = 'translateY(0)'; e.currentTarget.style.borderColor = '#ede9fe'; }}
              >
                <div style={{ padding: '20px 20px 16px', display: 'flex', flexDirection: 'column', gap: 14, flex: 1 }}>
                  {/* Header */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <AgentAvatar name={partnerName(row)} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 16, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {partnerName(row) || '—'}
                      </div>
                      {smallAgencies && <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{row.name}</div>}
                      <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <span>✉</span>
                        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.email}</span>
                      </div>
                    </div>
                  </div>

                  {/* Agency tag */}
                  {row.agency?.name && (
                    <div style={{ display: 'inline-flex' }}>
                      <span style={{ fontSize: 12, color: '#7C3AED', background: '#f3e8ff', border: '1px solid #e0e0ff', borderRadius: 20, padding: '2px 12px', fontWeight: 500 }}>
                        {row.agency.name}
                      </span>
                    </div>
                  )}

                  {/* Stats */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                    {(smallAgencies ? [
                      { label: 'Agents', value: row.subAgentCount || 0 },
                      { label: 'Leads', value: row.stats?.total || 0 },
                      { label: 'Approved', value: row.stats?.approved || 0 },
                    ] : [
                      { label: 'Leads', value: row.stats?.total || 0 },
                      { label: 'Pending', value: row.stats?.pending || 0 },
                      { label: 'Approved', value: row.stats?.approved || 0 },
                    ]).map(({ label, value }) => (
                      <div key={label} style={{ background: '#fafbff', border: '1px solid #ebebf8', borderRadius: 12, padding: '12px 8px', textAlign: 'center' }}>
                        <div style={{ fontWeight: 700, fontSize: 22, color: '#0f172a', lineHeight: 1, marginBottom: 6 }}>{value}</div>
                        <div style={{ fontSize: 10, textTransform: 'uppercase', color: '#94a3b8', letterSpacing: 0.8, fontWeight: 600 }}>{label}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Footer */}
                <div style={{ borderTop: '1px solid #f1f5f9', padding: '14px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <span style={{ fontSize: 13, color: '#94a3b8' }}>Earnings</span>
                    <span style={{ fontSize: 15, fontWeight: 700, color: '#7C3AED', marginLeft: 8 }}>{aed(row.stats?.paidCommission)}</span>
                  </div>
                  <Space size={4} onClick={e => e.stopPropagation()}>
                    {viewOnly ? viewButton(row) : manageButtons(row)}
                  </Space>
                </div>
              </div>
            </Col>
          ))}
        </Row>
      )}

      {/* Create modal */}
      <Modal title="Add Agent" open={open} onCancel={() => setOpen(false)} onOk={onSubmit} okText="Create" confirmLoading={saving} destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="Name" rules={[{ required: true, message: 'Name is required' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="email" label="Email" rules={[{ required: true }, { type: 'email' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Password is required' }]}>
            <Input.Password />
          </Form.Item>
          <Form.Item name="phone" label="Phone">
            <Input />
          </Form.Item>
          <Form.Item name="superAgentCode" label="Super Agent / Small Agency code (optional)">
            <Input placeholder="e.g. SA1A2B3C" style={{ textTransform: 'uppercase' }} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Edit modal */}
      <Modal title={smallAgencies ? `Edit ${partnerName(editTarget)}` : 'Edit Agent'} open={!!editTarget} onCancel={() => setEditTarget(null)} onOk={onEdit} okText="Save" confirmLoading={saving} destroyOnClose>
        <Form form={editForm} layout="vertical">
          <Form.Item name="name" label="Name" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="email" label="Email" rules={[{ required: true }, { type: 'email' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="phone" label="Phone">
            <Input />
          </Form.Item>
          <Form.Item
            name="holdPct"
            label="Hold Percentage (credit card commissions only)"
            tooltip="% of commission held back until clawback period expires. Set 0 to disable."
          >
            <InputNumber min={0} max={100} formatter={(v) => `${v}%`} parser={(v) => v.replace('%', '')} style={{ width: '100%' }} />
          </Form.Item>
          {!editTarget?.isSuperAgent && (
            <Form.Item
              name="superAgentCode"
              label="Super Agent / Small Agency code"
              tooltip="Puts this agent under a super agent or a small agency, which then earns a share of this agent's new leads. Leave blank for none."
            >
              <Input placeholder="e.g. SA1A2B3C" style={{ textTransform: 'uppercase' }} />
            </Form.Item>
          )}
          {!editTarget?.isSmallAgency && (
            <Form.Item
              name="agency"
              label="Tagged Agency"
              tooltip="This agent's leads credit this agency's commission model (e.g. referral overrides). Leave blank for no agency."
            >
              <Select
                allowClear
                placeholder="No agency"
                showSearch
                optionFilterProp="label"
                options={agencies.map((a) => ({ value: a._id, label: a.name || a.email }))}
              />
            </Form.Item>
          )}
        </Form>
      </Modal>

      {smallAgencies && <CommonSlabsDrawer open={slabsOpen} onClose={() => setSlabsOpen(false)} canEdit={canChangeRates(user)} />}

      {/* Reset password modal */}
      <Modal title={`Reset Password — ${partnerName(pwTarget)}`} open={!!pwTarget} onCancel={() => setPwTarget(null)} onOk={onResetPassword} okText="Update" confirmLoading={pwSaving} destroyOnClose>
        <Form form={pwForm} layout="vertical">
          <Form.Item name="password" label="New Password" rules={[{ required: true }, { min: 6, message: 'Minimum 6 characters' }]}>
            <Input.Password placeholder="New password" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

export default AdminAgents;
