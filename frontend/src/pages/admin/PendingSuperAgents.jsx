import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Button, Table, Alert, Popconfirm, Space, Descriptions, Modal, message } from 'antd';
import { CheckCircleOutlined, CloseCircleOutlined, SwapOutlined } from '@ant-design/icons';
import api from '../../api/client';
import { PRODUCT_TYPES, canSeeRates, hasOwnAmounts, partnerName } from '../../utils/smallAgencyRates';
import PartnerTypeModal from './smallAgency/PartnerTypeModal';

const loadHasOwnAmounts = async (id) => {
  const answers = await Promise.all(PRODUCT_TYPES.map(({ value }) => api.get(`/small-agencies/${id}/rates`, { params: { type: value } })));
  return answers.some((res) => hasOwnAmounts(res.data));
};

// Pending sign-ups of super agents, or of small agencies (`smallAgencies`), awaiting
// admin approval. The finance admin only reads the small agencies.
function PendingSuperAgents({ pending, loading, onChanged, searching = false, smallAgencies = false }) {
  const { user } = useSelector((s) => s.auth);
  const navigate = useNavigate();
  const viewOnly = smallAgencies && user.adminScope === 'finance';
  const kind = smallAgencies ? 'small agency' : 'super agent';
  const [detailTarget, setDetailTarget] = useState(null);
  const [typeTarget, setTypeTarget] = useState(null);
  const [checking, setChecking] = useState(null);

  // A small agency earns by its own amounts, so say it when none are set yet.
  const askApprove = async (row) => {
    if (!smallAgencies) { onApprove(row._id); return; }
    let noAmounts = false;
    if (canSeeRates(user)) {
      setChecking(row._id);
      try {
        noAmounts = !(await loadHasOwnAmounts(row._id));
      } catch {
        message.error('Could not check its amounts. Please try again.');
        return;
      } finally {
        setChecking(null);
      }
    }
    const openRates = () => {
      Modal.destroyAll();
      navigate(`/admin/agents/${row._id}?tab=rates`, { state: { from: '/admin/small-agencies?tab=pending' } });
    };
    Modal.confirm({
      title: `Approve ${partnerName(row)}?`,
      content: (
        <>
          {noAmounts && (
            <p style={{ marginTop: 0 }}>
              No amounts set: this agency will earn the super agent amounts.{' '}
              <Button type="link" size="small" style={{ padding: 0 }} onClick={openRates}>Set its amounts</Button>
            </p>
          )}
          It can sign in right after this.
        </>
      ),
      okText: 'Approve',
      onOk: () => onApprove(row._id),
    });
  };

  const onApprove = async (id) => {
    try {
      await api.patch(`/admin/agencies/${id}/approve`);
      message.success(smallAgencies ? 'Small agency approved. It can sign in now.' : 'Super agent approved — they can now login');
      onChanged();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const onReject = async (id) => {
    try {
      await api.patch(`/admin/agencies/${id}/reject`);
      message.success(`${smallAgencies ? 'Small agency' : 'Super agent'} registration rejected`);
      onChanged();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    }
  };

  const changeLabel = smallAgencies ? 'Change to Super Agent' : 'Change to Small Agency';

  const columns = [
    {
      title: smallAgencies ? 'Company' : 'Name',
      render: (_, row) => (
        <div>
          <div style={{ fontWeight: 600 }}>{partnerName(row)}</div>
          {smallAgencies && <div style={{ fontSize: 12, color: '#64748b' }}>{row.name}</div>}
          <div style={{ fontSize: 11, color: '#94a3b8' }}>{row.email}</div>
        </div>
      ),
    },
    ...(smallAgencies ? [{ title: 'Trade Licence', dataIndex: 'tradeLicense', render: (v) => v || '—' }] : []),
    { title: 'Phone', dataIndex: 'phone', render: (v) => v || '—' },
    { title: 'Location', dataIndex: 'location', render: (v) => v || '—' },
    ...(smallAgencies ? [] : [{ title: 'Emirates ID', dataIndex: 'emiratesId', render: (v) => v || '—' }]),
    {
      title: 'Applied',
      dataIndex: 'createdAt',
      render: (d) => new Date(d).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }),
    },
    {
      title: 'Actions',
      render: (_, row) => viewOnly ? (
        <Button size="small" onClick={() => setDetailTarget(row)}>View</Button>
      ) : (
        <>
          <Space>
            <Button size="small" icon={<CheckCircleOutlined />} loading={checking === row._id} onClick={() => askApprove(row)} style={{ color: '#16a34a', borderColor: '#16a34a' }}>
              Approve
            </Button>
            <Popconfirm title={`Reject this ${kind}?`} onConfirm={() => onReject(row._id)} okText="Reject" okButtonProps={{ danger: true }}>
              <Button size="small" danger icon={<CloseCircleOutlined />}>Reject</Button>
            </Popconfirm>
            <Button size="small" onClick={() => setDetailTarget(row)}>Details</Button>
          </Space>
          <div><Button size="small" type="link" icon={<SwapOutlined />} style={{ padding: 0, marginTop: 6 }} onClick={() => setTypeTarget(row)}>{changeLabel}</Button></div>
        </>
      ),
    },
  ];

  return (
    <>
      {pending.length === 0 && !loading && !searching && (
        <Alert type="info" showIcon message={`No pending ${kind} registrations.`} style={{ marginBottom: 12 }} />
      )}
      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <Table
          size="small"
          rowKey="_id"
          loading={loading}
          dataSource={pending}
          columns={columns}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: 'No pending registrations' }}
        />
      </div>

      <Modal
        title={`${smallAgencies ? 'Small Agency' : 'Super Agent'} Registration Details`}
        open={!!detailTarget}
        onCancel={() => setDetailTarget(null)}
        footer={viewOnly ? <Button onClick={() => setDetailTarget(null)}>Close</Button> : [
          <Button key="close" onClick={() => setDetailTarget(null)}>Close</Button>,
          <Popconfirm key="reject" title={`Reject this ${kind}?`} onConfirm={() => { onReject(detailTarget._id); setDetailTarget(null); }} okText="Reject" okButtonProps={{ danger: true }}>
            <Button danger icon={<CloseCircleOutlined />}>Reject</Button>
          </Popconfirm>,
          <Button key="approve" type="primary" icon={<CheckCircleOutlined />} style={{ background: '#16a34a', borderColor: '#16a34a' }} onClick={() => { askApprove(detailTarget); setDetailTarget(null); }}>
            Approve
          </Button>,
        ]}
        width={520}
      >
        {detailTarget && (
          <Descriptions column={1} bordered size="small" style={{ marginTop: 8 }}>
            {smallAgencies && <Descriptions.Item label="Company">{detailTarget.companyName || '—'}</Descriptions.Item>}
            {smallAgencies && <Descriptions.Item label="Trade Licence">{detailTarget.tradeLicense || '—'}</Descriptions.Item>}
            <Descriptions.Item label="Name">{detailTarget.name || '—'}</Descriptions.Item>
            <Descriptions.Item label="Email">{detailTarget.email}</Descriptions.Item>
            <Descriptions.Item label="Phone">{detailTarget.phone || '—'}</Descriptions.Item>
            <Descriptions.Item label="Emirates ID">{detailTarget.emiratesId || '—'}</Descriptions.Item>
            <Descriptions.Item label="Location">{detailTarget.location || '—'}</Descriptions.Item>
            <Descriptions.Item label="Applied On">{new Date(detailTarget.createdAt).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</Descriptions.Item>
          </Descriptions>
        )}
      </Modal>

      <PartnerTypeModal
        key={typeTarget?._id}
        partner={typeTarget}
        toSmallAgency={!smallAgencies}
        onClose={() => setTypeTarget(null)}
        onChanged={onChanged}
      />
    </>
  );
}

export default PendingSuperAgents;
