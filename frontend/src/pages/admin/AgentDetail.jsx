import { useEffect, useState } from 'react';
import { useParams, Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Card, Row, Col, Tag, Table, Typography, Button, Skeleton, Divider, Modal, Form, Input, Popconfirm, Tabs, Tooltip, message } from 'antd';
import {
  ArrowLeftOutlined, BankOutlined, UserOutlined, LockOutlined,
  CheckCircleOutlined, DollarOutlined, AuditOutlined, ClockCircleOutlined, EditOutlined,
  FilePdfOutlined, FileImageOutlined, CloseCircleOutlined, ApartmentOutlined, UserAddOutlined,
} from '@ant-design/icons';
import api from '../../api/client';
import { aed } from '../../utils/dirham';
import { PrivateFileLink } from '../../components/PrivateFile';
import { ACCOUNT_STATUS_LABELS, accountStatus } from '../../utils/accountStatus';
import { canChangeRates, canSeeRates, partnerName } from '../../utils/smallAgencyRates';
import MakeSuperAgentModal from './MakeSuperAgentModal';
import AddAgencyAgentModal from './AddAgencyAgentModal';
import RatesTab from './smallAgency/RatesTab';
import SlabEditor from './smallAgency/SlabEditor';
import HistoryTab from './smallAgency/HistoryTab';

const VERIFY_TAG = {
  none:     <Tag>No documents</Tag>,
  pending:  <Tag color="gold">Pending verification</Tag>,
  approved: <Tag color="green">Approved</Tag>,
  rejected: <Tag color="red">Rejected</Tag>,
};

const DocLink = ({ label, file }) => (
  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px' }}>
    <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8', marginBottom: 4 }}>{label}</div>
    {file ? (
      <PrivateFileLink folder="bank-docs" name={file} style={{ fontSize: 13, fontWeight: 600 }}>
        {/\.pdf$/i.test(file) ? <FilePdfOutlined /> : <FileImageOutlined />} View document
      </PrivateFileLink>
    ) : <span style={{ fontSize: 13, color: '#94a3b8' }}>Not uploaded</span>}
  </div>
);


const InfoRow = ({ label, value }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '9px 0', borderBottom: '1px solid #f1f5f9' }}>
    <span style={{ fontSize: 12, color: '#64748b', flexShrink: 0 }}>{label}</span>
    <span style={{ fontSize: 13, fontWeight: 600, color: '#0f172a', minWidth: 0, textAlign: 'right', overflowWrap: 'anywhere' }}>{value || '—'}</span>
  </div>
);

const BankField = ({ label, value }) => (
  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px' }}>
    <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8', marginBottom: 4 }}>{label}</div>
    <div style={{ fontSize: 14, fontWeight: 600, color: value ? '#0f172a' : '#94a3b8', overflowWrap: 'anywhere' }}>{value || 'Not provided'}</div>
  </div>
);

// Extra tabs of a small agency, for the super admin and the finance admin.
const SMALL_AGENCY_TABS = [
  { key: 'profile', label: 'Profile' },
  { key: 'rates', label: 'Rates' },
  { key: 'slabs', label: 'Slabs' },
  { key: 'history', label: 'History' },
];

const STATUS_COLORS = { draft: 'default', submitted: 'blue', under_review: 'gold', assigned: 'cyan', approved: 'green', rejected: 'red', disbursed: 'purple' };
const PRODUCT_TYPES = { credit_card: 'Credit Card', loan: 'Loan', account: 'Account' };
const STATUS_LABELS = { draft: 'Draft', submitted: 'New Lead', under_review: 'Under Review', assigned: 'Assigned', approved: 'Approved', rejected: 'Rejected', disbursed: 'Disbursed' };

export default function AgentDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useSelector((s) => s.auth);
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editModal, setEditModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [superOpen, setSuperOpen] = useState(false);
  const [addAgentOpen, setAddAgentOpen] = useState(false);
  const [form] = Form.useForm();

  const load = () => api.get(`/admin/agents/${id}`).then((res) => { setData(res.data); return res.data; });

  useEffect(() => {
    load()
      .catch(() => navigate('/admin/agents'))
      .finally(() => setLoading(false));
  }, [id]);

  if (loading) {
    return (
      <div style={{ maxWidth: 960, margin: '0 auto' }}>
        <Skeleton active paragraph={{ rows: 10 }} />
      </div>
    );
  }

  const { agent, stats, leads, subAgents = [] } = data;
  const bd = agent.bankDetails || {};
  const hasBankDetails = !!(bd.iban || bd.accountNumber);
  const isSmallAgency = !!agent.isSmallAgency;
  const isSuperAdmin = user?.role === 'admin' && !user.adminScope;
  const canMoveAgents = isSmallAgency && isSuperAdmin;
  const hasTabs = isSmallAgency && canSeeRates(user);
  const wantedTab = searchParams.get('tab');
  const tab = hasTabs && SMALL_AGENCY_TABS.some((t) => t.key === wantedTab) ? wantedTab : 'profile';
  // In the URL, so Back from a lead or an agent lands on the same tab. `state` keeps this page's own Back.
  const setTab = (key) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', key);
    setSearchParams(next, { replace: true, state: location.state });
  };

  const openEdit = () => {
    form.setFieldsValue({
      accountHolderName: bd.accountHolderName || '',
      bankName:          bd.bankName          || '',
      accountNumber:     bd.accountNumber     || '',
      iban:              bd.iban              || '',
      swiftCode:         bd.swiftCode         || '',
    });
    setEditModal(true);
  };

  const saveBankDetails = async () => {
    try {
      const values = await form.validateFields();
      setSaving(true);
      const res = await api.patch(`/admin/agents/${id}`, { bankDetails: values });
      // Only the bank details: the answer leaves out other fields shown here.
      setData((prev) => ({ ...prev, agent: { ...prev.agent, bankDetails: res.data.user.bankDetails } }));
      setEditModal(false);
      message.success('Bank details updated');
    } catch (err) {
      if (err?.response) message.error(err.response.data?.message || 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const removeAgent = async (row) => {
    try {
      await api.delete(`/small-agencies/${id}/agents/${row._id}`);
      message.success(`${row.name || row.email} works directly with MySilah now`);
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not remove the agent');
    }
    await load().catch(() => message.error('Please reload the page'));
  };

  const verify = async (action, reason) => {
    setVerifying(true);
    try {
      const res = await api.patch(`/admin/agents/${id}/bank-docs/verify`, { action, reason });
      setData((prev) => ({ ...prev, agent: { ...prev.agent, bankDetails: res.data.bankDetails } }));
      setRejectOpen(false);
      setRejectReason('');
      message.success(action === 'approve' ? 'Documents approved' : 'Documents rejected');
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    } finally {
      setVerifying(false);
    }
  };

  const statCards = [
    { label: 'Approved', value: stats.approved, color: '#16a34a', bg: '#f0fdf4', icon: <CheckCircleOutlined /> },
    { label: 'Pending', value: stats.pending, color: '#f59e0b', bg: '#fffbeb', icon: <ClockCircleOutlined /> },
    { label: 'Commission Paid', value: aed(stats.paidCommission), color: '#7c3aed', bg: '#faf5ff', icon: <DollarOutlined /> },
  ];

  const columns = [
    { title: 'Lead ID', dataIndex: 'leadNumber', render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 11 }}>{v || '—'}</Typography.Text> },
    { title: 'Client', dataIndex: 'customerName', render: (v) => <span style={{ fontWeight: 600 }}>{v}</span> },
    { title: 'Bank', render: (_, r) => r.bank?.name || '—' },
    { title: 'Type', dataIndex: 'productType', render: (v) => PRODUCT_TYPES[v] || '—' },
    { title: 'Status', dataIndex: 'status', render: (s) => <Tag color={STATUS_COLORS[s]}>{STATUS_LABELS[s] || s}</Tag> },
    { title: 'Commission', align: 'right', render: (_, r) => <span style={{ fontWeight: 600, color: '#7C3AED' }}>{aed(r.commission)}</span> },
    { title: 'Date', dataIndex: 'createdAt', render: (d) => new Date(d).toLocaleDateString() },
  ];

  const header = (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 20 }}>
        <Link to={location.state?.from || (isSmallAgency ? '/admin/small-agencies' : '/admin/agents')}><Button icon={<ArrowLeftOutlined />} size="small">Back</Button></Link>
        <div style={{ minWidth: 0, flex: '1 1 180px' }}>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#0f172a', overflowWrap: 'anywhere' }}>
            {partnerName(agent)}
            {isSmallAgency && <Tag color="purple" style={{ marginLeft: 10, verticalAlign: 'middle', fontWeight: 500 }}>Small Agency</Tag>}
          </div>
          <div style={{ fontSize: 12, color: '#94a3b8' }}>{isSmallAgency ? agent.name || agent.email : 'Agent profile & bank details'}</div>
        </div>
        {isSuperAdmin && !agent.isSuperAgent && (
          <Button icon={<ApartmentOutlined />} onClick={() => setSuperOpen(true)}>Make Super Agent</Button>
        )}
      </div>

      {hasTabs && <Tabs activeKey={tab} onChange={setTab} items={SMALL_AGENCY_TABS} />}
    </>
  );

  if (tab !== 'profile') {
    return (
      <div style={{ maxWidth: 960, margin: '0 auto' }}>
        {header}
        {tab === 'rates' && (
          <RatesTab
            key={id}
            agency={agent}
            canEdit={canChangeRates(user)}
            onPermissionChange={(canSetAgentRates) => setData((prev) => ({ ...prev, agent: { ...prev.agent, canSetAgentRates } }))}
          />
        )}
        {tab === 'slabs' && <SlabEditor key={id} agencyId={agent._id} canEdit={canChangeRates(user)} />}
        {tab === 'history' && <HistoryTab key={id} agencyId={agent._id} />}
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 960, margin: '0 auto' }}>
      {header}

      {/* Stat Cards */}
      <Row gutter={[12, 12]} style={{ marginBottom: 20 }}>
        {statCards.map((s, i) => (
          <Col xs={i === statCards.length - 1 ? 24 : 12} sm={8} key={s.label}>
            <Card style={{ borderRadius: 14, border: 'none', background: s.bg, boxShadow: '0 1px 4px rgba(0,0,0,0.06)' }} styles={{ body: { padding: '16px 18px' } }}>
              <div style={{ fontSize: 20, color: s.color, marginBottom: 6 }}>{s.icon}</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: s.color, lineHeight: 1 }}>{s.value}</div>
              <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>{s.label}</div>
            </Card>
          </Col>
        ))}
      </Row>

      <Row gutter={[16, 16]}>
        {/* Left — Profile */}
        <Col xs={24} md={10}>
          <Card
            style={{ borderRadius: 16, border: '1px solid #e2e8f0', marginBottom: 16 }}
            styles={{ header: { borderBottom: '1px solid #f1f5f9' } }}
            title={
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <UserOutlined style={{ color: '#7C3AED' }} />
                <span style={{ fontWeight: 700 }}>Profile</span>
              </div>
            }
            extra={
              <Tag color={agent.isActive ? 'green' : 'default'}>{ACCOUNT_STATUS_LABELS[accountStatus(agent)]}</Tag>
            }
          >
            {isSmallAgency && <InfoRow label="Company" value={agent.companyName} />}
            {isSmallAgency && <InfoRow label="Trade Licence" value={agent.tradeLicense} />}
            <InfoRow label="Full Name" value={agent.name} />
            <InfoRow label="Email" value={agent.email} />
            <InfoRow label="Phone" value={agent.phone} />
            <InfoRow label="Emirates ID" value={agent.emiratesId} />
            <InfoRow label="Referral Code" value={
              agent.referralCode
                ? <span style={{ fontFamily: 'monospace', fontWeight: 800, color: '#1d4ed8', letterSpacing: 1 }}>{agent.referralCode}</span>
                : '—'
            } />
            {agent.holdPct > 0 && <InfoRow label="Hold %" value={<Tag color="orange" icon={<LockOutlined />}>{agent.holdPct}%</Tag>} />}
            <InfoRow label="Joined" value={new Date(agent.createdAt).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })} />
            {agent.referredBy && (
              <InfoRow label="Referred By" value={agent.referredBy.name || agent.referredBy.email} />
            )}
            {agent.isSuperAgent && (
              <InfoRow label={isSmallAgency ? 'Join code' : 'Super Agent Code'} value={<span style={{ fontFamily: 'monospace', fontWeight: 800, color: '#7c3aed', letterSpacing: 1 }}>{agent.superAgentCode}</span>} />
            )}
            {agent.superAgentSince && (
              <InfoRow
                label="Super Agent since"
                value={`${new Date(agent.superAgentSince).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })}${agent.superAgentMadeBy ? `, by ${agent.superAgentMadeBy.name || agent.superAgentMadeBy.email}` : ''}`}
              />
            )}
            {agent.superAgent && (
              <InfoRow label={agent.superAgent.isSmallAgency ? 'Small Agency' : 'Super Agent'} value={`${partnerName(agent.superAgent)} (${agent.superAgent.superAgentCode})`} />
            )}
          </Card>
        </Col>

        {/* Right — Bank Details */}
        <Col xs={24} md={14}>
          <Card
            style={{ borderRadius: 16, border: '1px solid #e2e8f0' }}
            styles={{ header: { borderBottom: '1px solid #f1f5f9' } }}
            title={
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <BankOutlined style={{ color: '#3b82f6' }} />
                <span style={{ fontWeight: 700 }}>Bank Details</span>
                {hasBankDetails
                  ? <Tag color="green" style={{ marginLeft: 4 }}>Provided</Tag>
                  : <Tag color="orange" style={{ marginLeft: 4 }}>Not provided</Tag>
                }
              </div>
            }
            extra={<Button size="small" icon={<EditOutlined />} onClick={openEdit}>Edit</Button>}
          >
            {!hasBankDetails ? (
              <div style={{ textAlign: 'center', color: '#94a3b8', padding: '32px 0', fontSize: 13 }}>
                Agent has not submitted bank details yet.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <Row gutter={[10, 10]}>
                  <Col xs={24} sm={12}><BankField label="Account Holder Name" value={bd.accountHolderName} /></Col>
                  <Col xs={24} sm={12}><BankField label="Bank Name" value={bd.bankName} /></Col>
                </Row>
                <Row gutter={[10, 10]}>
                  <Col xs={24} sm={12}><BankField label="Account Number" value={bd.accountNumber} /></Col>
                  <Col xs={24} sm={12}><BankField label="IBAN" value={bd.iban} /></Col>
                </Row>
                <BankField label="SWIFT / BIC Code" value={bd.swiftCode} />
              </div>
            )}

            <Divider style={{ margin: '16px 0 12px' }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 700, fontSize: 13 }}>Document Verification</span>
              {VERIFY_TAG[bd.verificationStatus || 'none']}
              {bd.confirmedCorrect && <Tag color="blue">Agent confirmed details are correct</Tag>}
            </div>
            <Row gutter={[10, 10]}>
              <Col xs={24} sm={12}><DocLink label="Cheque Copy" file={bd.chequeCopy} /></Col>
              <Col xs={24} sm={12}><DocLink label="Bank Letter" file={bd.bankLetter} /></Col>
            </Row>
            {bd.verificationStatus === 'approved' && (
              <div style={{ marginTop: 10, fontSize: 12, color: '#15803d' }}>
                <CheckCircleOutlined /> Approved by <b>{bd.verifiedBy?.name || bd.verifiedBy?.email || 'admin'}</b>
                {bd.verifiedAt && ` on ${new Date(bd.verifiedAt).toLocaleString()}`}
              </div>
            )}
            {bd.verificationStatus === 'rejected' && (
              <div style={{ marginTop: 10, fontSize: 12, color: '#b91c1c' }}>
                <CloseCircleOutlined /> Rejected by <b>{bd.verifiedBy?.name || bd.verifiedBy?.email || 'admin'}</b>
                {bd.verifiedAt && ` on ${new Date(bd.verifiedAt).toLocaleString()}`}
                {bd.rejectReason && <div>Reason: {bd.rejectReason}</div>}
              </div>
            )}
            {(bd.chequeCopy || bd.bankLetter) && bd.verificationStatus !== 'approved' && (
              <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Popconfirm title="Approve these documents?" onConfirm={() => verify('approve')} okText="Approve">
                  <Button type="primary" icon={<CheckCircleOutlined />} loading={verifying}>Approve</Button>
                </Popconfirm>
                {bd.verificationStatus !== 'rejected' && (
                  <Button danger icon={<CloseCircleOutlined />} onClick={() => setRejectOpen(true)}>Reject</Button>
                )}
              </div>
            )}
          </Card>
        </Col>
      </Row>

      {superOpen && (
        <MakeSuperAgentModal
          agent={agent}
          blocked={data.superAgentBlock}
          invitedCount={data.invitedCount}
          onClose={() => setSuperOpen(false)}
          onReload={load}
        />
      )}

      <Modal
        title="Reject bank documents"
        open={rejectOpen}
        onCancel={() => setRejectOpen(false)}
        onOk={() => verify('reject', rejectReason)}
        okText="Reject"
        okButtonProps={{ danger: true, disabled: !rejectReason.trim() }}
        confirmLoading={verifying}
      >
        <Input.TextArea rows={3} placeholder="Reason (shown to the agent)" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
      </Modal>

      <Modal
        title="Edit Bank Details"
        open={editModal}
        onCancel={() => setEditModal(false)}
        onOk={saveBankDetails}
        okText="Save"
        confirmLoading={saving}
        width={480}
      >
        <Form form={form} layout="vertical" style={{ marginTop: 8 }}>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="accountHolderName" label="Account Holder Name">
                <Input placeholder="Full name" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="bankName" label="Bank Name">
                <Input placeholder="Bank name" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="accountNumber" label="Account Number">
                <Input placeholder="Account number" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="iban" label="IBAN">
                <Input placeholder="IBAN" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="swiftCode" label="SWIFT / BIC Code">
            <Input placeholder="SWIFT code" />
          </Form.Item>
        </Form>
      </Modal>

      {agent.isSuperAgent && (
        <Card
          style={{ borderRadius: 16, border: '1px solid #e2e8f0', marginTop: 16 }}
          styles={{ header: { borderBottom: '1px solid #f1f5f9' } }}
          title={<span style={{ fontWeight: 700 }}>{isSmallAgency ? 'Agents' : 'Sub-Agents'} ({subAgents.length})</span>}
          extra={canMoveAgents && (
            <Tooltip title={agent.isActive ? '' : 'This small agency is not active'}>
              <Button size="small" icon={<UserAddOutlined />} disabled={!agent.isActive} onClick={() => setAddAgentOpen(true)}>Add agent</Button>
            </Tooltip>
          )}
        >
          <Table
            size="small" rowKey="_id" dataSource={subAgents} pagination={false}
            locale={{ emptyText: isSmallAgency ? 'No agents yet' : 'No sub-agents' }}
            scroll={{ x: 'max-content' }}
            onRow={(row) => ({ onClick: () => navigate(`/admin/agents/${row._id}`, { state: { from: location.pathname + location.search } }), style: { cursor: 'pointer' } })}
            columns={[
              { title: 'Name', dataIndex: 'name' },
              { title: 'Email', dataIndex: 'email' },
              { title: 'Status', dataIndex: 'isActive', render: (v) => <Tag color={v ? 'green' : 'default'}>{v ? 'Active' : 'Inactive'}</Tag> },
              { title: 'Joined', dataIndex: 'createdAt', render: (d) => new Date(d).toLocaleDateString() },
              ...(canMoveAgents ? [{
                title: '',
                key: 'remove',
                align: 'right',
                // The row opens the agent: not with a click in this cell.
                onCell: () => ({ onClick: (e) => e.stopPropagation(), style: { cursor: 'default' } }),
                render: (_, row) => (
                  <Popconfirm
                    title={`Remove ${row.name || row.email} from ${partnerName(agent)}?`}
                    description="New leads go to MySilah directly and can earn a different amount. Leads already sent do not change."
                    okText="Remove"
                    okButtonProps={{ danger: true }}
                    styles={{ root: { maxWidth: 320 } }}
                    onConfirm={() => removeAgent(row)}
                  >
                    <Button size="small" type="link" danger>Remove</Button>
                  </Popconfirm>
                ),
              }] : []),
            ]}
          />
        </Card>
      )}
      {addAgentOpen && <AddAgencyAgentModal agency={agent} onClose={() => setAddAgentOpen(false)} onReload={load} />}

      {/* Recent Leads */}
      <Card
        style={{ borderRadius: 16, border: '1px solid #e2e8f0', marginTop: 16 }}
        styles={{ header: { borderBottom: '1px solid #f1f5f9' } }}
        title={<span style={{ fontWeight: 700 }}>Recent Leads</span>}
        extra={<Link to={`/admin/leads?agent=${id}`} style={{ fontSize: 13, color: '#7C3AED' }}>View all →</Link>}
      >
        <Table
          size="small"
          rowKey="_id"
          dataSource={leads}
          columns={columns}
          pagination={{ pageSize: 10, size: 'small' }}
          onRow={(row) => ({ onClick: () => navigate(`/admin/leads/${row._id}`, { state: { from: location.pathname + location.search } }), style: { cursor: 'pointer' } })}
          locale={{ emptyText: 'No leads yet' }}
          scroll={{ x: 'max-content' }}
        />
      </Card>
    </div>
  );
}
