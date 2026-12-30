import { useEffect, useState, useMemo } from 'react';
import {
  Table, Tag, Typography, Button, Input, InputNumber, Form, Modal, Segmented,
  Space, message, Tabs, Card, Row, Col, Descriptions, Divider, Alert, Upload, Statistic, DatePicker,
} from 'antd';
import {
  WalletOutlined, CheckOutlined, HistoryOutlined, UploadOutlined, PaperClipOutlined,
  ClockCircleOutlined, CheckCircleOutlined, TransactionOutlined, PlusOutlined, SearchOutlined, RollbackOutlined,
} from '@ant-design/icons';

import dayjs from 'dayjs';
import { useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import api from '../../api/client';
import { aed } from '../../utils/dirham';
import { matchesSearch } from '../../utils/search';
import { filterClawbacks } from '../../utils/clawbackViews';
import { ClawbackRepaidNote } from '../../utils/clawedBackTag';
import { PrivateFileLink } from '../../components/PrivateFile';


function AgencyPayouts() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  // The tab lives in the URL (?tab=), so Back from a lead returns to it.
  const tab = searchParams.get('tab') || 'pending';

  const [pendingLeads, setPendingLeads] = useState([]);
  const [history, setHistory] = useState([]);
  const [bucketBalance, setBucketBalance] = useState(0);
  const [loading, setLoading] = useState(false);

  const [selectedRowKeys, setSelectedRowKeys] = useState([]);
  const [payoutOpen, setPayoutOpen] = useState(false);
  const [payoutForm] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const [receiptFileList, setReceiptFileList] = useState([]);

  const [walletOpen, setWalletOpen] = useState(false);
  const [walletForm] = Form.useForm();
  const [walletFileList, setWalletFileList] = useState([]);
  const [walletSubmitting, setWalletSubmitting] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('bank'); // 'bank' | 'bucket'
  const [bucketRequests, setBucketRequests] = useState([]);
  const [search, setSearch] = useState('');
  // Clawbacks on this agency's leads. Coordinators get 403, so the tab stays hidden unless this loads.
  const [clawbacks, setClawbacks] = useState([]);
  const [clawbacksAllowed, setClawbacksAllowed] = useState(true);
  const [clawbackRange, setClawbackRange] = useState(null);
  // What this agency itself owes from clawbacks (taken from its wallet as money comes in). Missing = 0.
  const [clawbackOwed, setClawbackOwed] = useState(0);

  const load = async () => {
    setLoading(true);
    try {
      const [pendRes, histRes, bucketRes, reqRes, clawRes] = await Promise.allSettled([
        api.get('/agency-payouts/pending'),
        api.get('/agency-payouts/history'),
        api.get('/agency-payouts/bucket'),
        api.get('/agency-payouts/bucket-requests'),
        api.get('/clawbacks'),
      ]);
      if (pendRes.status === 'fulfilled')   setPendingLeads(pendRes.value.data);
      if (histRes.status === 'fulfilled')   setHistory(histRes.value.data);
      if (bucketRes.status === 'fulfilled') setBucketBalance(bucketRes.value.data.bucketBalance || 0);
      if (reqRes.status === 'fulfilled')    setBucketRequests(reqRes.value.data);
      if (clawRes.status === 'fulfilled') {
        setClawbacks(clawRes.value.data?.clawbacks || []);
        setClawbackOwed(Number(clawRes.value.data?.owed) || 0);
      } else if (clawRes.reason?.response?.status === 403) {
        setClawbacksAllowed(false);
      } else {
        message.error('Failed to load clawbacks');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const pendingTotal = useMemo(
    () => pendingLeads.reduce((s, l) => s + (l.grossCommission || 0), 0),
    [pendingLeads]
  );
  const paidTotal = useMemo(
    () => history.reduce((s, h) => s + (h.amountPaid || 0) + (h.bucketUsed || 0), 0),
    [history]
  );

  const selectedLeads = useMemo(
    () => pendingLeads.filter((l) => selectedRowKeys.includes(l._id)),
    [pendingLeads, selectedRowKeys]
  );
  const selectedTotal = useMemo(
    () => Math.round(selectedLeads.reduce((sum, l) => sum + (l.grossCommission || 0), 0) * 100) / 100,
    [selectedLeads]
  );

  const handleWalletSubmit = async () => {
    let values;
    try { values = await walletForm.validateFields(); } catch { return; }
    setWalletSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('amount', values.amount);
      if (values.note) formData.append('note', values.note);
      if (walletFileList[0]?.originFileObj) formData.append('receiptFile', walletFileList[0].originFileObj);
      await api.post('/agency-payouts/add-wallet', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      message.success('Top-up request submitted — pending admin approval');
      setWalletOpen(false);
      walletForm.resetFields();
      setWalletFileList([]);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    } finally {
      setWalletSubmitting(false);
    }
  };

  const openPayoutModal = () => {
    payoutForm.resetFields();
    setReceiptFileList([]);
    setPaymentMethod('bank');
    setPayoutOpen(true);
  };

  const handleSubmit = async () => {
    let values;
    try { values = await payoutForm.validateFields(); } catch { return; }
    setSubmitting(true);
    try {
      const { amountPaid, receiptNote } = values;
      const bucketDeduct = paymentMethod === 'bucket' ? Math.min(selectedTotal, bucketBalance) : 0;
      const bankAmount   = paymentMethod === 'bank'   ? (amountPaid || 0) : 0;
      const formData = new FormData();
      formData.append('leadIds', JSON.stringify(selectedRowKeys));
      formData.append('amountPaid', bankAmount);
      formData.append('bucketUsedAmount', bucketDeduct);
      if (receiptNote) formData.append('receiptNote', receiptNote);
      if (receiptFileList[0]?.originFileObj) formData.append('receiptFile', receiptFileList[0].originFileObj);

      const res = await api.post('/agency-payouts', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      message.success('Payout submitted successfully');
      setBucketBalance(res.data.bucketBalance);
      setSelectedRowKeys([]);
      setReceiptFileList([]);
      setPayoutOpen(false);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Submission failed');
    } finally {
      setSubmitting(false);
    }
  };

  const newLeads = useMemo(() => pendingLeads.filter((l) => l.agencyPaymentStatus === 'pending'), [pendingLeads]);
  const submittedLeads = useMemo(() => pendingLeads.filter((l) => l.agencyPaymentStatus === 'agency_paid'), [pendingLeads]);

  // Search only narrows the tables; stat cards and tab counts stay on full totals.
  const leadMatches = (l) => matchesSearch(search, l.customerName, l.leadNumber, l.phone, l.bank?.name, l.cardProduct?.name, l.loanProduct?.name);
  const shownNewLeads = newLeads.filter(leadMatches);
  const shownSubmittedLeads = submittedLeads.filter(leadMatches);
  const shownHistory = history.filter((h) => (h.leads || []).some(leadMatches) || matchesSearch(search, h.receiptNote));
  const shownBucketRequests = bucketRequests.filter((r) => matchesSearch(search, r.note, r.status, r.rejectionReason));
  const shownClawbacks = useMemo(
    () => filterClawbacks(clawbacks, { search, range: clawbackRange }),
    [clawbacks, search, clawbackRange],
  );
  // Only this agency's own clawbacks refund it; referral rows (its reward on another agency's lead) never do.
  const shownClawbackRefund = shownClawbacks.reduce((s, c) => s + (c.kind === 'referral' ? 0 : Number(c.grossRefunded) || 0), 0);

  const changeTab = (k) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', k);
    setSearchParams(next, { replace: true });
  };

  const pendingColumns = [
    {
      title: 'Lead ID',
      dataIndex: 'leadNumber',
      width: 130,
      render: (v) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text>
      ),
    },
    {
      title: 'Client',
      dataIndex: 'customerName',
      render: (v, row) => (
        <div style={{ lineHeight: 1.3 }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>{v}</div>
          <div style={{ fontSize: 11, color: '#94a3b8' }}>{row.phone}</div>
        </div>
      ),
    },
    { title: 'Bank', dataIndex: ['bank', 'name'] },
    {
      title: 'Product',
      render: (_, row) => {
        if (row.productType === 'credit_card' && row.cardProduct)
          return <span style={{ fontSize: 12 }}>{row.cardProduct.name}</span>;
        if (row.productType === 'loan' && row.loanProduct)
          return <span style={{ fontSize: 12 }}>{row.loanProduct.name}</span>;
        return row.productType;
      },
    },
    {
      title: 'Gross Commission',
      dataIndex: 'grossCommission',
      align: 'right',
      render: (v) => <Typography.Text strong>{aed(v)}</Typography.Text>,
    },
    {
      title: 'Disbursed',
      dataIndex: 'updatedAt',
      render: (v) => dayjs(v).format('DD MMM YYYY'),
    },
  ];

  const historyColumns = [
    {
      title: 'Date',
      dataIndex: 'createdAt',
      render: (v) => dayjs(v).format('DD MMM YYYY, HH:mm'),
    },
    {
      title: 'Leads',
      dataIndex: 'leads',
      render: (leads) => (
        <Space direction="vertical" size={2}>
          <Tag>{leads.length} lead{leads.length !== 1 ? 's' : ''}</Tag>
          {leads.map((l) => (
            <Typography.Text key={l._id} style={{ fontSize: 11, color: '#475569', display: 'block' }}>
              {l.customerName || l.leadNumber || l._id}
            </Typography.Text>
          ))}
        </Space>
      ),
    },
    {
      title: 'Total Due',
      dataIndex: 'totalSelected',
      align: 'right',
      render: (v) => aed(v),
    },
    {
      title: 'Bank Transfer',
      dataIndex: 'amountPaid',
      align: 'right',
      render: (v) => <Typography.Text strong>{aed(v)}</Typography.Text>,
    },
    {
      title: 'Bucket Used',
      dataIndex: 'bucketUsed',
      align: 'right',
      render: (v) => v > 0 ? <Tag color="blue">{aed(v)}</Tag> : '—',
    },
    {
      title: 'Bucket Added',
      dataIndex: 'bucketAdded',
      align: 'right',
      // Part of the overage may have repaid clawback debt instead (clawbackRepaid).
      render: (v, row) => (
        <div>
          {v > 0 ? <Tag color="green">+{aed(v)}</Tag> : '—'}
          <ClawbackRepaidNote record={row} />
        </div>
      ),
    },
    {
      title: 'Receipt',
      render: (_, row) => {
        if (row.receiptFile) {
          return (
            <PrivateFileLink
              folder="receipts"
              name={row.receiptFile}
              style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}
            >
              <PaperClipOutlined /> View file
            </PrivateFileLink>
          );
        }
        return row.receiptNote
          ? <Typography.Text style={{ fontSize: 12 }}>{row.receiptNote}</Typography.Text>
          : <Typography.Text type="secondary">—</Typography.Text>;
      },
    },
  ];

  const greyLine = (children) => <div style={{ fontSize: 11, color: '#94a3b8' }}>{children}</div>;
  const clawbackColumns = [
    { title: 'Date', dataIndex: 'createdAt', render: (d) => (d ? new Date(d).toLocaleDateString() : '—') },
    {
      title: 'Lead',
      // Referral rows: another agency's lead, which this agency can't open (no lead _id).
      render: (_, r) => {
        if (r.kind === 'referral') {
          return (
            <div>
              <span style={{ fontFamily: 'monospace' }}>{r.lead?.leadNumber || '—'}</span>
              <div><Tag color="purple" style={{ marginTop: 2, marginInlineEnd: 0, fontSize: 11 }}>Referral</Tag></div>
            </div>
          );
        }
        return r.lead?._id
          ? <Typography.Link onClick={() => navigate(`/agency/leads/${r.lead._id}`, { state: { from: location.pathname + location.search } })} style={{ fontFamily: 'monospace' }}>{r.lead.leadNumber || 'Open'}</Typography.Link>
          : '—';
      },
    },
    { title: 'Customer', render: (_, r) => <span style={{ fontWeight: 600 }}>{r.lead?.customerName || '—'}</span> },
    { title: 'Agent', render: (_, r) => (r.kind === 'referral' ? '—' : r.agent?.name || '—') },
    { title: 'Reason', dataIndex: 'reason', render: (v) => <div style={{ maxWidth: 260, whiteSpace: 'normal' }}>{v}</div> },
    {
      title: 'Refund to You',
      align: 'right',
      // agencyNetted: part of the refund kept to cover a reward you received for this lead.
      // agencyPaid: you had paid MySilah for it; if not, it just comes off your bill.
      // agencyTakenFromWallet: taken from your wallet at clawback to cover that reward.
      // agencyRefundToDebt: part of the refund that repaid your earlier clawback debt.
      // Referral rows: the referral reward you got on another agency's lead, clawed back
      // (referralLost: not paid yet, cancelled; referralOwed: paid, owed back;
      // referralTakenFromWallet: part of referralOwed taken from your wallet).
      render: (_, r) => {
        if (r.kind === 'referral') {
          const lost = Number(r.referralLost) || 0;
          const owed = Number(r.referralOwed) || 0;
          const taken = Number(r.referralTakenFromWallet) || 0;
          return (
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>Referral reward clawed back</Typography.Text>
              {(lost > 0 || owed > 0) && (
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  {lost > 0 && <>Lost {aed(lost)}</>}
                  {lost > 0 && owed > 0 && ' · '}
                  {owed > 0 && <>Owed <span style={{ fontWeight: 700, color: '#dc2626' }}>{aed(owed)}</span></>}
                </div>
              )}
              {taken > 0 && greyLine(<>{aed(taken)} taken from your wallet</>)}
            </div>
          );
        }
        const netted = Number(r.agencyNetted) || 0;
        const fromWallet = Number(r.agencyTakenFromWallet) || 0;
        const toDebt = Number(r.agencyRefundToDebt) || 0;
        const walletLine = fromWallet > 0 && greyLine(<>{aed(fromWallet)} taken from your wallet</>);
        if (r.grossRefunded > 0) {
          return (
            <div>
              <span style={{ fontWeight: 700, color: '#0f172a' }}>{aed(r.grossRefunded)}</span>
              {toDebt > 0 && greyLine(<>{aed(toDebt)} used for clawback debt</>)}
              {netted > 0 && greyLine(<>{aed(netted)} kept for your reward</>)}
              {walletLine}
            </div>
          );
        }
        let main = null;
        if (!r.agencyPaid) main = <Typography.Text type="secondary" style={{ fontSize: 12 }}>Taken off your bill</Typography.Text>;
        else if (netted > 0) main = <Typography.Text type="secondary" style={{ fontSize: 12 }}>Kept for your reward ({aed(netted)})</Typography.Text>;
        if (!main && !walletLine) return <span style={{ color: '#94a3b8' }}>—</span>;
        return <div>{main}{walletLine}</div>;
      },
    },
  ];

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>Payouts to Admin</h2>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => { walletForm.resetFields(); setWalletFileList([]); setWalletOpen(true); }}
          style={{ background: '#7C3AED', borderColor: '#7C3AED' }}
        >
          Add to Wallet
        </Button>
      </div>

      <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
        {[
          { color: '#f59e0b', icon: <ClockCircleOutlined />, label: 'PENDING AMOUNT', value: aed(pendingTotal), sub: `${newLeads.length} unpaid · ${submittedLeads.length} submitted` },
          { color: '#22c55e', icon: <CheckCircleOutlined />, label: 'TOTAL PAID TO ADMIN', value: aed(paidTotal), sub: `${history.length} payout${history.length !== 1 ? 's' : ''} submitted` },
          { color: '#7C3AED', icon: <WalletOutlined />, label: 'BUCKET BALANCE', value: aed(bucketBalance), sub: 'Available as credit' },
          { color: '#06b6d4', icon: <TransactionOutlined />, label: 'NET OUTSTANDING', value: aed(Math.max(0, pendingTotal - bucketBalance)), sub: 'Pending minus bucket' },
        ].map((s) => (
          <Col xs={24} sm={12} xl={6} key={s.label}>
            <div
              style={{
                height: '100%',
                borderRadius: 14, border: '1px solid #edf0f7', borderTop: `3px solid ${s.color}`,
                background: `linear-gradient(170deg, ${s.color}12 0%, #ffffff 45%, #f8faff 100%)`,
                boxShadow: '0 4px 16px rgba(15,23,42,0.08)', padding: '18px 20px',
                transition: 'box-shadow 0.2s, transform 0.2s', cursor: 'default',
              }}
              onMouseEnter={e => { e.currentTarget.style.boxShadow = `0 8px 24px ${s.color}28`; e.currentTarget.style.transform = 'translateY(-2px)'; }}
              onMouseLeave={e => { e.currentTarget.style.boxShadow = '0 4px 16px rgba(15,23,42,0.08)'; e.currentTarget.style.transform = 'translateY(0)'; }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8' }}>{s.label}</div>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: `${s.color}18`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: s.color, fontSize: 16 }}>{s.icon}</div>
              </div>
              <div style={{ fontSize: 22, fontWeight: 700, color: '#1e293b', lineHeight: 1.2 }}>{s.value}</div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 6 }}>{s.sub}</div>
            </div>
          </Col>
        ))}
      </Row>

      <div className="leads-filter-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <Input
          allowClear
          placeholder="Search client, lead ID, phone, bank..."
          prefix={<SearchOutlined />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: 280, maxWidth: '100%', flexShrink: 1, borderRadius: 6 }}
        />
      </div>

      <Tabs
        activeKey={tab}
        onChange={changeTab}
        items={[
          {
            key: 'pending',
            label: <span><ClockCircleOutlined style={{ color: '#d97706' }} /> Pending Payouts ({newLeads.length})</span>,
            children: (
              <>
                {selectedRowKeys.length > 0 && (
                  <Alert
                    style={{ marginBottom: 12, borderRadius: 8 }}
                    type="warning"
                    message={
                      <Space size={24} wrap>
                        <span>{selectedRowKeys.length} lead(s) selected</span>
                        <span style={{ fontWeight: 700 }}>Total due: {aed(selectedTotal)}</span>
                        <Button type="primary" size="small" onClick={openPayoutModal}>
                          Submit Payout
                        </Button>
                      </Space>
                    }
                  />
                )}
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
                  <Table
                    size="small"
                    rowKey="_id"
                    loading={loading}
                    dataSource={shownNewLeads}
                    columns={pendingColumns}
                    scroll={{ x: 860 }}
                    rowSelection={{ selectedRowKeys, onChange: setSelectedRowKeys, preserveSelectedRowKeys: true }}
                    pagination={{ pageSize: 15, showSizeChanger: false }}
                    summary={(data) => {
                      const total = data.reduce((s, r) => s + (r.grossCommission || 0), 0);
                      return (
                        <Table.Summary.Row>
                          <Table.Summary.Cell index={0} colSpan={4} />
                          <Table.Summary.Cell index={4} align="right">
                            <Typography.Text strong>Total: {aed(total)}</Typography.Text>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={5} />
                          <Table.Summary.Cell index={6} />
                        </Table.Summary.Row>
                      );
                    }}
                  />
                </div>
              </>
            ),
          },
          {
            key: 'awaiting',
            label: <span><CheckCircleOutlined style={{ color: '#2563eb' }} /> Awaiting Admin ({submittedLeads.length})</span>,
            children: (
              <>
                <Alert
                  style={{ marginBottom: 12, borderRadius: 8 }}
                  type="info"
                  showIcon
                  message="These leads have been submitted to admin. Once admin confirms receipt, they will move to agent payout queue."
                />
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
                  <Table
                    size="small"
                    rowKey="_id"
                    loading={loading}
                    dataSource={shownSubmittedLeads}
                    columns={pendingColumns}
                    scroll={{ x: 860 }}
                    pagination={{ pageSize: 15, showSizeChanger: false }}
                    summary={(data) => {
                      const total = data.reduce((s, r) => s + (r.grossCommission || 0), 0);
                      return (
                        <Table.Summary.Row>
                          <Table.Summary.Cell index={0} colSpan={4} />
                          <Table.Summary.Cell index={4} align="right">
                            <Typography.Text strong>Total: {aed(total)}</Typography.Text>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={5} />
                          <Table.Summary.Cell index={6} />
                        </Table.Summary.Row>
                      );
                    }}
                  />
                </div>
              </>
            ),
          },
          {
            key: 'history',
            label: <span><HistoryOutlined /> Paid History ({history.length})</span>,
            children: (
              <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
                <Table
                  size="small"
                  rowKey="_id"
                  loading={loading}
                  dataSource={shownHistory}
                  columns={historyColumns}
                  scroll={{ x: 860 }}
                  pagination={{ pageSize: 15, showSizeChanger: false }}
                />
              </div>
            ),
          },
          {
            key: 'bucket-requests',
            label: (
              <span>
                <WalletOutlined /> Wallet Requests ({bucketRequests.length})
                {bucketRequests.some((r) => r.status === 'pending') && (
                  <span style={{ marginLeft: 5, background: '#f59e0b', color: '#fff', borderRadius: 999, fontSize: 10, fontWeight: 700, padding: '0 5px' }}>
                    {bucketRequests.filter((r) => r.status === 'pending').length}
                  </span>
                )}
              </span>
            ),
            children: (
              <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
              <Table
                size="small"
                rowKey="_id"
                loading={loading}
                dataSource={shownBucketRequests}
                scroll={{ x: 700 }}
                pagination={{ pageSize: 15, showSizeChanger: false }}
                columns={[
                  {
                    title: 'Date',
                    dataIndex: 'createdAt',
                    render: (v) => dayjs(v).format('DD MMM YYYY, HH:mm'),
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
                    title: 'Note',
                    dataIndex: 'note',
                    render: (v) => v || <Typography.Text type="secondary">—</Typography.Text>,
                  },
                  {
                    title: 'Status',
                    dataIndex: 'status',
                    render: (v) => ({
                      pending:  <Tag color="gold">Pending Approval</Tag>,
                      approved: <Tag color="green">Approved</Tag>,
                      rejected: <Tag color="red">Rejected</Tag>,
                    }[v] || <Tag>{v}</Tag>),
                  },
                  {
                    title: 'Note / Reason',
                    render: (_, row) => {
                      if (row.status === 'rejected' && row.rejectionReason)
                        return <span style={{ fontSize: 12, color: '#dc2626' }}>{row.rejectionReason}</span>;
                      if (row.status === 'approved' && row.reviewedAt)
                        return <span style={{ fontSize: 12, color: '#16a34a' }}>Credited on {dayjs(row.reviewedAt).format('DD MMM, HH:mm')}</span>;
                      return <Typography.Text type="secondary" style={{ fontSize: 12 }}>Awaiting admin review</Typography.Text>;
                    },
                  },
                ]}
              />
              </div>
            ),
          },
          ...(clawbacksAllowed ? [{
            key: 'clawbacks',
            label: <span><RollbackOutlined style={{ color: '#dc2626' }} /> Clawbacks ({clawbacks.length})</span>,
            children: (
              <>
                {clawbackOwed > 0 && (
                  <Alert
                    type="error"
                    showIcon
                    style={{ marginBottom: 12, borderRadius: 10 }}
                    title={<>You owe {aed(clawbackOwed)} from clawbacks. It will be taken from your wallet as money comes in.</>}
                  />
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
                  <DatePicker.RangePicker value={clawbackRange} onChange={setClawbackRange} allowClear />
                  <div style={{ borderRadius: 10, border: '1px solid #edf0f7', borderTop: '3px solid #0891b2', padding: '8px 14px' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8' }}>Total refunded to you</div>
                    <div style={{ fontSize: 18, fontWeight: 700, color: '#1e293b', marginTop: 2 }}>{aed(shownClawbackRefund)}</div>
                    <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>{shownClawbacks.length} clawback{shownClawbacks.length === 1 ? '' : 's'} in this list</div>
                  </div>
                </div>
                <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
                  <Table
                    size="small"
                    rowKey="_id"
                    loading={loading}
                    dataSource={shownClawbacks}
                    columns={clawbackColumns}
                    locale={{ emptyText: 'No clawbacks' }}
                    scroll={{ x: 'max-content' }}
                  />
                </div>
              </>
            ),
          }] : []),
        ]}
      />

      <Modal
        title="Submit Payout"
        open={payoutOpen}
        onCancel={() => { setPayoutOpen(false); setReceiptFileList([]); }}
        onOk={handleSubmit}
        okText="Submit"
        confirmLoading={submitting}
        destroyOnClose
        width={480}
      >
        <Descriptions size="small" column={1} style={{ marginBottom: 16 }} bordered>
          <Descriptions.Item label="Leads selected">{selectedRowKeys.length}</Descriptions.Item>
          <Descriptions.Item label="Total due">
            <Typography.Text strong style={{ fontSize: 15 }}>{aed(selectedTotal)}</Typography.Text>
          </Descriptions.Item>
          <Descriptions.Item label="Bucket balance">
            <Typography.Text style={{ color: '#7C3AED', fontWeight: 600 }}>{aed(bucketBalance)}</Typography.Text>
          </Descriptions.Item>
        </Descriptions>

        <Form form={payoutForm} layout="vertical">
          <Form.Item label="Payment Method" style={{ marginBottom: 14 }}>
            <Segmented
              block
              value={paymentMethod}
              onChange={(v) => { setPaymentMethod(v); payoutForm.resetFields(['amountPaid']); }}
              options={[
                { value: 'bank', label: 'Bank Transfer' },
                { value: 'bucket', label: <>Bucket ({aed(bucketBalance)} available)</>, disabled: bucketBalance <= 0 },
              ]}
            />
          </Form.Item>

          {paymentMethod === 'bank' && (
            <>
              <Form.Item
                name="amountPaid"
                label="Transfer Amount (AED)"
                rules={[{ required: true, message: 'Enter transfer amount' }]}
              >
                <InputNumber min={0} step={100} style={{ width: '100%' }} placeholder={String(selectedTotal)} />
              </Form.Item>
              <Form.Item name="receiptNote" label="Receipt / Reference Note">
                <Input.TextArea rows={2} placeholder="Transfer ref, receipt number..." />
              </Form.Item>
              <Form.Item label="Upload Receipt (JPG, PNG, PDF — max 10 MB)">
                <Upload
                  fileList={receiptFileList}
                  beforeUpload={() => false}
                  onChange={({ fileList }) => setReceiptFileList(fileList.slice(-1))}
                  accept=".jpg,.jpeg,.png,.pdf"
                  maxCount={1}
                >
                  <Button icon={<UploadOutlined />}>Select File</Button>
                </Upload>
              </Form.Item>
            </>
          )}

          {paymentMethod === 'bucket' && (
            <>
              <div style={{ background: '#f3e8ff', borderRadius: 8, padding: '12px 14px', marginBottom: 14, fontSize: 13 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: '#7C3AED' }}>Bucket balance</span>
                  <span style={{ fontWeight: 700, color: '#4338ca' }}>{aed(bucketBalance)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: '#64748b' }}>Total due</span>
                  <span style={{ fontWeight: 700 }}>{aed(selectedTotal)}</span>
                </div>
                <Divider style={{ margin: '6px 0' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 700, color: bucketBalance >= selectedTotal ? '#15803d' : '#dc2626' }}>
                    {bucketBalance >= selectedTotal ? 'Remaining after deduction' : 'Shortfall (bucket insufficient)'}
                  </span>
                  <span style={{ fontWeight: 800, color: bucketBalance >= selectedTotal ? '#15803d' : '#dc2626' }}>
                    {bucketBalance >= selectedTotal
                      ? <>+{aed(bucketBalance - selectedTotal)}</>
                      : <>-{aed(selectedTotal - bucketBalance)}</>}
                  </span>
                </div>
              </div>
              <Form.Item name="receiptNote" label="Note (optional)">
                <Input.TextArea rows={2} placeholder="Reference note..." />
              </Form.Item>
            </>
          )}
        </Form>
      </Modal>
      <Modal
        title={<span><WalletOutlined style={{ marginRight: 8, color: '#7C3AED' }} />Add to Wallet</span>}
        open={walletOpen}
        onCancel={() => { setWalletOpen(false); walletForm.resetFields(); setWalletFileList([]); }}
        onOk={handleWalletSubmit}
        okText="Submit Request"
        confirmLoading={walletSubmitting}
        destroyOnClose
        width={440}
      >
        <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 16, fontSize: 13 }}>
          Submit a top-up request with your payment receipt. Admin will review and credit the amount to your wallet.
        </Typography.Text>
        <div style={{ background: '#f3e8ff', borderRadius: 8, padding: '10px 14px', marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#7C3AED', fontWeight: 600 }}><WalletOutlined style={{ marginRight: 5 }} />Current Balance</span>
          <span style={{ fontSize: 16, fontWeight: 800, color: '#4338ca' }}>{aed(bucketBalance)}</span>
        </div>
        <Form form={walletForm} layout="vertical">
          <Form.Item
            name="amount"
            label="Amount to Add (AED)"
            rules={[{ required: true, message: 'Enter amount' }]}
          >
            <InputNumber min={1} step={100} style={{ width: '100%' }} placeholder="e.g. 500" />
          </Form.Item>
          <Form.Item name="note" label="Note (optional)">
            <Input.TextArea rows={2} placeholder="Bank transfer ref, deposit details..." />
          </Form.Item>
          <Form.Item label="Upload Receipt (optional)">
            <Upload
              fileList={walletFileList}
              beforeUpload={() => false}
              onChange={({ fileList }) => setWalletFileList(fileList.slice(-1))}
              accept=".jpg,.jpeg,.png,.pdf"
              maxCount={1}
            >
              <Button icon={<UploadOutlined />}>Select File</Button>
            </Upload>
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

export default AgencyPayouts;
