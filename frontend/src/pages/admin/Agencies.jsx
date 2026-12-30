import { useEffect, useState } from 'react';
import { Button, Table, Modal, Form, Input, Tag, Typography, message, Alert, Tooltip, Popconfirm, Space, Tabs, Badge, Descriptions, Switch, Select } from 'antd';
import { PlusOutlined, MailOutlined, CopyOutlined, EditOutlined, DeleteOutlined, CheckCircleOutlined, StopOutlined, ClockCircleOutlined, CloseCircleOutlined, LockOutlined, SearchOutlined } from '@ant-design/icons';
import api from '../../api/client';
import { matchesSearch } from '../../utils/search';

function Agencies() {
  const [agencies, setAgencies] = useState([]);
  const [pending, setPending] = useState([]);
  const [loading, setLoading] = useState(false);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [inviteUrl, setInviteUrl] = useState(null);
  const [editTarget, setEditTarget] = useState(null);
  const [detailTarget, setDetailTarget] = useState(null);
  const [pwTarget, setPwTarget] = useState(null);
  const [pwSaving, setPwSaving] = useState(false);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const [pwForm] = Form.useForm();
  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [idFilter, setIdFilter] = useState('all'); // all | yes | no — has an Emirates ID saved

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/agencies');
      setAgencies(data);
    } finally {
      setLoading(false);
    }
  };

  const loadPending = async () => {
    setPendingLoading(true);
    try {
      const { data } = await api.get('/admin/agencies/pending');
      setPending(data);
    } finally {
      setPendingLoading(false);
    }
  };

  useEffect(() => { load(); loadPending(); }, []);

  const openCreate = () => { form.resetFields(); setInviteUrl(null); setOpen(true); };

  const onSubmit = async () => {
    const values = await form.validateFields();
    try {
      const { data } = await api.post('/agencies', values);
      message.success('Agency invited');
      if (data.inviteUrl) setInviteUrl(data.inviteUrl);
      else setOpen(false);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to create agency');
    }
  };

  const onResend = async (id) => {
    try {
      const { data } = await api.post(`/agencies/${id}/resend-invite`);
      message.success('Invite resent');
      if (data.inviteUrl) {
        Modal.info({
          title: 'Invite Link (dev)',
          content: <Typography.Text copyable>{data.inviteUrl}</Typography.Text>,
        });
      }
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const openEdit = (row) => {
    setEditTarget(row);
    editForm.setFieldsValue({ name: row.name || '', email: row.email, agencyCommissionModel: row.agencyCommissionModel || 'wholesale' });
  };

  const onEdit = async () => {
    const values = await editForm.validateFields();
    try {
      await api.patch(`/agencies/${editTarget._id}`, values);
      message.success('Agency updated');
      setEditTarget(null);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to update');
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
      await api.patch(`/agencies/${pwTarget._id}/reset-password`, { password });
      message.success('Password updated');
      setPwTarget(null);
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to update password');
    } finally {
      setPwSaving(false);
    }
  };

  const onToggleActive = async (row) => {
    try {
      await api.patch(`/agencies/${row._id}/toggle-active`);
      message.success(row.isActive ? 'Agency deactivated' : 'Agency activated');
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const onTogglePayouts = async (row) => {
    try {
      await api.patch(`/agencies/${row._id}/toggle-payouts`);
      message.success(row.canViewPayouts ? 'Payouts access revoked' : 'Payouts access granted');
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const onToggleDefault = async (row) => {
    try {
      await api.patch(`/agencies/${row._id}/toggle-default`);
      message.success(row.isDefaultAgency ? 'Default agency removed' : `${row.name || row.email} set as default agency`);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const onDelete = async (id) => {
    try {
      await api.delete(`/agencies/${id}`);
      message.success('Agency deleted');
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to delete');
    }
  };

  const onApprove = async (id) => {
    try {
      await api.patch(`/admin/agencies/${id}/approve`);
      message.success('Agency approved — they can now login');
      loadPending();
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const onReject = async (id) => {
    try {
      await api.patch(`/admin/agencies/${id}/reject`);
      message.success('Agency registration rejected');
      loadPending();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const renderActions = (row) => (
    <Space size={4}>
      {!row.isActive && (
        <Tooltip title="Resend invite link">
          <Button size="small" icon={<MailOutlined />} onClick={() => onResend(row._id)}>Resend</Button>
        </Tooltip>
      )}
      <Tooltip title="Edit">
        <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(row)} />
      </Tooltip>
      <Tooltip title="Reset Password">
        <Button size="small" icon={<LockOutlined />} onClick={() => openResetPassword(row)} />
      </Tooltip>
      <Tooltip title={row.isActive ? 'Deactivate' : 'Activate'}>
        <Button
          size="small"
          icon={row.isActive ? <StopOutlined /> : <CheckCircleOutlined />}
          onClick={() => onToggleActive(row)}
        />
      </Tooltip>
      <Popconfirm
        title="Delete agency?"
        description="This cannot be undone."
        onConfirm={() => onDelete(row._id)}
        okText="Delete"
        okButtonProps={{ danger: true }}
      >
        <Tooltip title="Delete">
          <Button size="small" danger icon={<DeleteOutlined />} />
        </Tooltip>
      </Popconfirm>
    </Space>
  );

  const columns = [
    { title: 'Name', dataIndex: 'name', render: (v, row) => <span onClick={() => openEdit(row)} style={{ cursor: 'pointer' }}>{v || <Typography.Text type="secondary">—</Typography.Text>}</span> },
    { title: 'Email', dataIndex: 'email' },
    { title: 'Emirates ID', dataIndex: 'emiratesId', render: (v) => v || '—' },
    {
      title: 'Status',
      dataIndex: 'isActive',
      render: (v) => v ? <Tag color="green">Active</Tag> : <Tag color="orange">Pending invite</Tag>,
    },
    {
      title: 'Commission Model',
      dataIndex: 'agencyCommissionModel',
      render: (v) => v === 'referral' ? <Tag color="purple">Referral</Tag> : <Tag>Wholesale</Tag>,
    },
    {
      title: 'Payouts Access',
      dataIndex: 'canViewPayouts',
      width: 140,
      render: (v, row) => (
        <Tooltip title={v ? 'Click to revoke payouts access' : 'Click to grant payouts access'}>
          <Switch
            size="small"
            checked={!!v}
            onChange={() => onTogglePayouts(row)}
            checkedChildren="On"
            unCheckedChildren="Off"
          />
        </Tooltip>
      ),
    },
    {
      title: 'Default Agency',
      dataIndex: 'isDefaultAgency',
      width: 140,
      render: (v, row) => (
        <Tooltip title={v ? 'Remove as default (no-product leads)' : 'Set as default for leads without product'}>
          <Switch
            size="small"
            checked={!!v}
            onChange={() => onToggleDefault(row)}
            checkedChildren="Default"
            unCheckedChildren="Off"
            style={v ? { background: '#7C3AED' } : {}}
          />
        </Tooltip>
      ),
    },
    { title: 'Actions', render: (_, row) => renderActions(row) },
  ];

  const pendingColumns = [
    {
      title: 'Company',
      render: (_, row) => (
        <div>
          <div style={{ fontWeight: 600 }}>{row.companyName || row.name}</div>
          <div style={{ fontSize: 11, color: '#94a3b8' }}>{row.email}</div>
        </div>
      ),
    },
    { title: 'Trade License', dataIndex: 'tradeLicense', render: (v) => v || '—' },
    { title: 'Phone', dataIndex: 'phone', render: (v) => v || '—' },
    { title: 'Location', dataIndex: 'location', render: (v) => v || '—' },
    { title: 'Emirates ID', dataIndex: 'emiratesId', render: (v) => v || '—' },
    {
      title: 'Applied',
      dataIndex: 'createdAt',
      render: (d) => new Date(d).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }),
    },
    {
      title: 'Actions',
      render: (_, row) => (
        <Space>
          <Button size="small" icon={<CheckCircleOutlined />} onClick={() => onApprove(row._id)} style={{ color: '#16a34a', borderColor: '#16a34a' }}>
            Approve
          </Button>
          <Popconfirm title="Reject this agency?" onConfirm={() => onReject(row._id)} okText="Reject" okButtonProps={{ danger: true }}>
            <Button size="small" danger icon={<CloseCircleOutlined />}>Reject</Button>
          </Popconfirm>
          <Button size="small" onClick={() => setDetailTarget(row)}>Details</Button>
        </Space>
      ),
    },
  ];

  const idMatches = (a) => idFilter === 'all' || (idFilter === 'yes') === !!a.emiratesId;
  const filteredAgencies = agencies.filter((a) => idMatches(a) && matchesSearch(search, a.name, a.email, a.companyName, a.phone));
  const filteredPending = pending.filter((a) => idMatches(a) && matchesSearch(search, a.companyName, a.name, a.email, a.phone, a.tradeLicense, a.location, a.emiratesId));

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>Agencies</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>Invite Agency</Button>
        </div>
      </div>

      <div className="leads-filter-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <Input
          allowClear
          placeholder="Search name, email, phone..."
          prefix={<SearchOutlined />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: 280, maxWidth: '100%', flexShrink: 1, borderRadius: 6 }}
        />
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
      </div>

      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: 'all',
            label: <span>All Agencies ({agencies.length})</span>,
            children: (
              <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
                <Table size="small" rowKey="_id" loading={loading} dataSource={filteredAgencies} columns={columns} scroll={{ x: 860 }} />
              </div>
            ),
          },
          {
            key: 'pending',
            label: (
              <span>
                <ClockCircleOutlined style={{ color: '#f59e0b', marginRight: 5 }} />
                Pending Approval
                {pending.length > 0 && (
                  <Badge count={pending.length} style={{ marginLeft: 8, backgroundColor: '#f59e0b' }} />
                )}
              </span>
            ),
            children: (
              <>
                {pending.length === 0 && !pendingLoading && (
                  <Alert type="info" showIcon message="No pending agency registrations." style={{ marginBottom: 12 }} />
                )}
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
                  <Table
                    size="small"
                    rowKey="_id"
                    loading={pendingLoading}
                    dataSource={filteredPending}
                    columns={pendingColumns}
                    scroll={{ x: 860 }}
                    locale={{ emptyText: 'No pending registrations' }}
                  />
                </div>
              </>
            ),
          },
        ]}
      />

      {/* Invite Modal */}
      <Modal
        title="Invite Agency"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={inviteUrl ? () => setOpen(false) : onSubmit}
        okText={inviteUrl ? 'Done' : 'Send invite'}
        destroyOnClose
      >
        {inviteUrl ? (
          <Alert
            type="success" showIcon message="Invite created"
            description={
              <>
                <p style={{ marginTop: 0 }}>SMTP isn't configured, so share this link manually:</p>
                <Typography.Paragraph copyable={{ icon: <CopyOutlined /> }} style={{ wordBreak: 'break-all' }}>
                  {inviteUrl}
                </Typography.Paragraph>
              </>
            }
          />
        ) : (
          <Form form={form} layout="vertical">
            <Form.Item name="name" label="Agency name (optional)">
              <Input placeholder="They can also set this themselves on activation" />
            </Form.Item>
            <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email' }]}>
              <Input />
            </Form.Item>
          </Form>
        )}
      </Modal>

      {/* Edit Modal */}
      <Modal
        title="Edit Agency"
        open={!!editTarget}
        onCancel={() => setEditTarget(null)}
        onOk={onEdit}
        okText="Save"
        destroyOnClose
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="name" label="Agency name"><Input /></Form.Item>
          <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email' }]}><Input /></Form.Item>
          <Form.Item
            name="agencyCommissionModel"
            label="Commission model"
            tooltip="Wholesale: agency is invoiced for gross commission and pays its own agents from its bucket (today's default). Referral: MySilah pays the agency's tagged agents directly, plus a referral bonus to the agency — and pays the agency in full for leads it submits itself."
          >
            <Select
              options={[
                { value: 'wholesale', label: 'Wholesale — agency pays MySilah' },
                { value: 'referral', label: 'Referral — MySilah pays agency' },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        title={`Reset Password — ${pwTarget?.name || pwTarget?.email || ''}`}
        open={!!pwTarget}
        onCancel={() => setPwTarget(null)}
        onOk={onResetPassword}
        okText="Update"
        confirmLoading={pwSaving}
        destroyOnClose
      >
        <Form form={pwForm} layout="vertical">
          <Form.Item name="password" label="New Password" rules={[{ required: true }, { min: 6, message: 'Minimum 6 characters' }]}>
            <Input.Password placeholder="New password" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Detail Modal for pending agency */}
      <Modal
        title="Agency Registration Details"
        open={!!detailTarget}
        onCancel={() => setDetailTarget(null)}
        footer={[
          <Button key="close" onClick={() => setDetailTarget(null)}>Close</Button>,
          <Popconfirm key="reject" title="Reject this agency?" onConfirm={() => { onReject(detailTarget._id); setDetailTarget(null); }} okText="Reject" okButtonProps={{ danger: true }}>
            <Button danger icon={<CloseCircleOutlined />}>Reject</Button>
          </Popconfirm>,
          <Button key="approve" type="primary" icon={<CheckCircleOutlined />} style={{ background: '#16a34a', borderColor: '#16a34a' }} onClick={() => { onApprove(detailTarget._id); setDetailTarget(null); }}>
            Approve
          </Button>,
        ]}
        width={520}
      >
        {detailTarget && (
          <Descriptions column={1} bordered size="small" style={{ marginTop: 8 }}>
            <Descriptions.Item label="Company Name">{detailTarget.companyName || detailTarget.name || '—'}</Descriptions.Item>
            <Descriptions.Item label="Trade License">{detailTarget.tradeLicense || '—'}</Descriptions.Item>
            <Descriptions.Item label="Email">{detailTarget.email}</Descriptions.Item>
            <Descriptions.Item label="Phone">{detailTarget.phone || '—'}</Descriptions.Item>
            <Descriptions.Item label="Emirates ID">{detailTarget.emiratesId || '—'}</Descriptions.Item>
            <Descriptions.Item label="Location">{detailTarget.location || '—'}</Descriptions.Item>
            <Descriptions.Item label="Applied On">{new Date(detailTarget.createdAt).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</Descriptions.Item>
          </Descriptions>
        )}
      </Modal>
    </>
  );
}

export default Agencies;
