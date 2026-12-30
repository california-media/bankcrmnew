import { useEffect, useMemo, useState } from 'react';
import {
  Table, Tag, Typography, Button, Modal, Input, Form, Space, message, Tabs, Select,
} from 'antd';
import {
  CheckOutlined, CloseOutlined, WalletOutlined, PaperClipOutlined, DownloadOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import * as XLSX from 'xlsx';
import api from '../../api/client';
import { aed } from '../../utils/dirham';
import { ClawbackRepaidNote } from '../../utils/clawedBackTag';
import { PrivateFileLink } from '../../components/PrivateFile';


const STATUS_TAG = {
  pending:  <Tag color="gold">Pending</Tag>,
  approved: <Tag color="green">Approved</Tag>,
  rejected: <Tag color="red">Rejected</Tag>,
};

export default function BucketRequests() {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('pending');
  const [filterAgency, setFilterAgency] = useState(null);

  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectForm] = Form.useForm();
  const [actioning, setActioning] = useState(null);

  const load = async (status = tab) => {
    setLoading(true);
    try {
      const { data } = await api.get(`/agency-payouts/admin/bucket-requests?status=${status}`);
      setRequests(data);
    } catch {
      message.error('Failed to load requests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { setFilterAgency(null); load(tab); }, [tab]);

  const agencyOptions = useMemo(() =>
    [...new Map(requests.filter(r => r.agency?._id).map(r => [String(r.agency._id), r.agency])).values()]
      .map(a => ({ value: String(a._id), label: a.name || a.email }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [requests]
  );

  const displayed = useMemo(() =>
    filterAgency ? requests.filter(r => String(r.agency?._id) === filterAgency) : requests,
    [requests, filterAgency]
  );

  const exportExcel = () => {
    const cols = ['Date', 'Agency', 'Email', 'Amount', 'Note', 'Reviewed At'];
    const tot = displayed.reduce((s, r) => s + (r.amount || 0), 0);
    const aoa = [
      ['Approved Bucket Requests'],
      [],
      cols,
      ...displayed.map(r => [
        r.createdAt ? dayjs(r.createdAt).format('DD MMM YYYY, HH:mm') : '',
        r.agency?.name || '',
        r.agency?.email || '',
        r.amount || 0,
        r.note || '',
        r.reviewedAt ? dayjs(r.reviewedAt).format('DD MMM YYYY, HH:mm') : '',
      ]),
      ['TOTAL', '', '', tot, '', ''],
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: cols.length - 1 } }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Approved Requests');
    XLSX.writeFile(wb, `approved-bucket-requests-${dayjs().format('YYYY-MM-DD')}.xlsx`);
  };

  const approve = async (id) => {
    setActioning(id);
    try {
      await api.patch(`/agency-payouts/admin/bucket-requests/${id}/approve`);
      message.success('Approved — wallet credited');
      load(tab);
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    } finally {
      setActioning(null);
    }
  };

  const openReject = (record) => {
    rejectForm.resetFields();
    setRejectTarget(record);
    setRejectOpen(true);
  };

  const confirmReject = async () => {
    const { reason } = rejectForm.getFieldsValue();
    setActioning(rejectTarget._id);
    try {
      await api.patch(`/agency-payouts/admin/bucket-requests/${rejectTarget._id}/reject`, { reason });
      message.success('Request rejected');
      setRejectOpen(false);
      setRejectTarget(null);
      load(tab);
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    } finally {
      setActioning(null);
    }
  };

  const columns = [
    {
      title: 'Date',
      dataIndex: 'createdAt',
      width: 160,
      render: (v) => dayjs(v).format('DD MMM YYYY, HH:mm'),
    },
    {
      title: 'Agency',
      dataIndex: 'agency',
      render: (a) => (
        <div>
          <div style={{ fontWeight: 600, fontSize: 13 }}>{a?.name || a?.email || '—'}</div>
          {a?.name && <div style={{ fontSize: 11, color: '#94a3b8' }}>{a.email}</div>}
        </div>
      ),
    },
    {
      title: 'Amount',
      dataIndex: 'amount',
      align: 'right',
      render: (v, row) => (
        <div>
          <Typography.Text strong style={{ color: '#7C3AED' }}>{aed(v)}</Typography.Text>
          <ClawbackRepaidNote record={row} creditedAmount={row.status === 'approved' ? v : undefined} />
        </div>
      ),
    },
    {
      title: 'Note / Receipt',
      render: (_, row) => (
        <Space direction="vertical" size={2}>
          {row.note && <span style={{ fontSize: 12, color: '#475569' }}>{row.note}</span>}
          {row.receiptFile && (
            <PrivateFileLink
              folder="receipts"
              name={row.receiptFile}
              style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}
            >
              <PaperClipOutlined /> View receipt
            </PrivateFileLink>
          )}
          {!row.note && !row.receiptFile && <span style={{ color: '#94a3b8', fontSize: 12 }}>—</span>}
        </Space>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      width: 110,
      render: (v) => STATUS_TAG[v] || <Tag>{v}</Tag>,
    },
    ...(tab === 'rejected' ? [{
      title: 'Reason',
      dataIndex: 'rejectionReason',
      render: (v) => v ? <span style={{ fontSize: 12, color: '#dc2626' }}>{v}</span> : <span style={{ color: '#94a3b8' }}>—</span>,
    }] : []),
    ...(tab === 'approved' || tab === 'rejected' ? [{
      title: 'Reviewed By',
      render: (_, row) => (
        <div style={{ fontSize: 12 }}>
          <div>{row.reviewedBy?.name || row.reviewedBy?.email || '—'}</div>
          {row.reviewedAt && <div style={{ color: '#94a3b8', fontSize: 11 }}>{dayjs(row.reviewedAt).format('DD MMM, HH:mm')}</div>}
        </div>
      ),
    }] : []),
    ...(tab === 'pending' ? [{
      title: 'Actions',
      width: 160,
      render: (_, row) => (
        <Space>
          <Button
            size="small"
            type="primary"
            icon={<CheckOutlined />}
            loading={actioning === row._id}
            onClick={() => approve(row._id)}
            style={{ background: '#16a34a', borderColor: '#16a34a' }}
          >
            Approve
          </Button>
          <Button
            size="small"
            danger
            icon={<CloseOutlined />}
            loading={actioning === row._id}
            onClick={() => openReject(row)}
          >
            Reject
          </Button>
        </Space>
      ),
    }] : []),
  ];

  const counts = { pending: 0, approved: 0, rejected: 0 };
  requests.forEach((r) => { if (counts[r.status] !== undefined) counts[r.status]++; });

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>Bucket Requests</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          {tab === 'approved' && (
            <Button icon={<DownloadOutlined />} onClick={exportExcel} disabled={!displayed.length}>Export Excel</Button>
          )}
        </div>
      </div>
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: 'pending',  label: `Pending (${tab === 'pending' ? requests.length : '?'})` },
          { key: 'approved', label: 'Approved' },
          { key: 'rejected', label: 'Rejected' },
        ]}
      />

      {tab === 'approved' && (
        <div style={{ marginBottom: 12 }}>
          <Select
            showSearch
            allowClear
            placeholder="All Agencies"
            options={agencyOptions}
            value={filterAgency}
            onChange={setFilterAgency}
            style={{ width: 220 }}
            filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
          />
        </div>
      )}

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <Table
          size="small"
          rowKey="_id"
          loading={loading}
          dataSource={displayed}
          columns={columns}
          scroll={{ x: 800 }}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          style={{ marginTop: 12 }}
        />
      </div>

      <Modal
        title="Reject Request"
        open={rejectOpen}
        onCancel={() => { setRejectOpen(false); setRejectTarget(null); }}
        onOk={confirmReject}
        okText="Reject"
        okButtonProps={{ danger: true }}
        confirmLoading={!!actioning}
        destroyOnClose
        width={420}
      >
        {rejectTarget && (
          <div style={{ marginBottom: 14, padding: '10px 14px', background: '#fff7ed', borderRadius: 8, border: '1px solid #fed7aa' }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{rejectTarget.agency?.name || rejectTarget.agency?.email}</div>
            <div style={{ fontSize: 13, color: '#ea580c', fontWeight: 700 }}>{aed(rejectTarget.amount)}</div>
          </div>
        )}
        <Form form={rejectForm} layout="vertical">
          <Form.Item name="reason" label="Reason (optional)">
            <Input.TextArea rows={3} placeholder="Reason for rejection shown to agency..." />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
