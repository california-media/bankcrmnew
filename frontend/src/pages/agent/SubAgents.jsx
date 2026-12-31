import { useEffect, useState } from 'react';
import { Table, Tag, Row, Col, Typography, Button, message, Alert, Popconfirm } from 'antd';
import { CopyOutlined, UserAddOutlined } from '@ant-design/icons';
import { useSelector } from 'react-redux';
import dayjs from 'dayjs';
import api from '../../api/client';
import { aed } from '../../utils/dirham';
import CreateAgentModal from './CreateAgentModal';

// Read-only for a super agent: agents join by entering the Super Agent Code when they
// register. A small agency has the same page with its own words ("agents", "join code")
// and also creates new agents and removes them.
export default function SubAgents() {
  const isSmallAgency = useSelector((s) => s.auth.user?.isSmallAgency);
  const [data, setData] = useState({ superAgentCode: '', subAgents: [] });
  const [earn, setEarn] = useState({ pending: 0, paid: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);

  const load = () => Promise.all([api.get('/super-agent/sub-agents'), api.get('/super-agent/earnings')])
    .then(([a, b]) => { setData(a.data); setEarn(b.data); })
    .catch(() => message.error('Failed to load'))
    .finally(() => setLoading(false));

  useEffect(() => { load(); }, []);

  const removeAgent = async (row) => {
    try {
      await api.delete(`/small-agencies/mine/agents/${row._id}`);
      message.success(`${row.name || row.email} is no longer your agent`);
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not remove the agent');
    }
    await load();
  };

  const copy = () => {
    navigator.clipboard?.writeText(data.superAgentCode).then(() => message.success('Code copied'));
  };

  const stat = (label, value, color) => (
    <div style={{ borderRadius: 12, border: '1px solid #edf0f7', borderTop: `3px solid ${color}`, padding: '14px 18px', background: '#fff' }}>
      <div style={{ fontSize: 11, color: '#64748b', fontWeight: 600, letterSpacing: 0.4 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: '#0f172a', marginTop: 4 }}>{value}</div>
    </div>
  );

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>{isSmallAgency ? 'My Agents' : 'My Sub-Agents'}</h2>
        {isSmallAgency && <Button type="primary" icon={<UserAddOutlined />} onClick={() => setCreateOpen(true)}>Create agent</Button>}
      </div>

      <Alert
        type="info" showIcon style={{ marginBottom: 16 }}
        message={
          <span>
            {isSmallAgency ? 'Your Join Code' : 'Your Super Agent Code'}: <b style={{ fontFamily: 'monospace', fontSize: 15 }}>{data.superAgentCode || '—'}</b>{' '}
            <Button size="small" type="link" icon={<CopyOutlined />} onClick={copy}>Copy</Button>
          </span>
        }
        description={isSmallAgency
          ? 'You can create new agents here. Agents who already have an account join you with this code: they enter it when they register, or later in their profile. You earn a commission on their approved leads.'
          : 'Share this code. Agents who enter it while registering are attached to you, and you earn a commission on their approved leads.'}
      />

      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={24} sm={8}>{stat('PENDING COMMISSION', aed(earn.pending), '#f59e0b')}</Col>
        <Col xs={24} sm={8}>{stat('PAID COMMISSION', aed(earn.paid), '#16a34a')}</Col>
        <Col xs={24} sm={8}>{stat(isSmallAgency ? 'AGENTS' : 'SUB-AGENTS', data.subAgents.length, '#7c3aed')}</Col>
      </Row>

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <Table
          size="small" rowKey="_id" loading={loading} dataSource={data.subAgents}
          locale={{ emptyText: isSmallAgency ? 'No agents yet' : 'No sub-agents yet' }}
          columns={[
            { title: 'Name', dataIndex: 'name' },
            { title: 'Email', dataIndex: 'email', render: (v) => v || '—' },
            { title: 'Phone', dataIndex: 'phone', render: (v) => v || '—' },
            { title: 'Status', dataIndex: 'isActive', render: (v) => <Tag color={v ? 'green' : 'default'}>{v ? 'Active' : 'Inactive'}</Tag> },
            { title: 'Leads', dataIndex: 'totalLeads', align: 'right' },
            { title: 'Approved', dataIndex: 'approvedLeads', align: 'right' },
            { title: 'Joined', dataIndex: 'createdAt', render: (v) => dayjs(v).format('D MMM YYYY') },
            ...(isSmallAgency ? [{
              title: '',
              key: 'remove',
              align: 'right',
              render: (_, row) => (
                <Popconfirm
                  title={`Remove ${row.name || row.email} from your agents?`}
                  description="You do not earn on their new leads any more. Leads already sent stay with you. They can join you again with your code."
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
          scroll={{ x: 'max-content' }}
        />
      </div>
      <Typography.Paragraph type="secondary" style={{ marginTop: 10, fontSize: 12 }}>
        {isSmallAgency
          ? 'You do not see the phone and email of your agents\' customers.'
          : 'Sub-agents are managed by MySilah admin. Customer contact details and sub-agent commissions are not visible to you.'}
      </Typography.Paragraph>
      {createOpen && <CreateAgentModal onClose={() => setCreateOpen(false)} onReload={load} />}
    </div>
  );
}
