import { useState } from 'react';
import { Button, Popconfirm, Table, Tag, Typography, message } from 'antd';
import api from '../../../api/client';
import { clawbackDeductions } from '../../../utils/clawback';
import { aed, aedText, withDirham } from '../../../utils/dirham';
import { partnerKind, personName } from '../../../utils/leadPartner';
import { matchesSearch } from '../../../utils/search';

const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const small = (children, color = '#94a3b8') => <div style={{ fontSize: 11, color }}>{children}</div>;

/** Payouts > Corrections: money taken back from a person that was due after all, when the debt was already repaid. */
export default function CorrectionsTab({ rows, loading, search, onOpenLead, onReload, onPaid }) {
  const [payingId, setPayingId] = useState(null);

  const shown = rows
    .filter((r) => matchesSearch(search, r.user?.companyName, r.user?.name, r.user?.email, r.lead?.leadNumber, r.lead?.customerName, r.reason))
    .sort((a, b) => (b.status === 'pending') - (a.status === 'pending')); // to pay first, then as sent: newest first

  const pay = async (row) => {
    setPayingId(row._id);
    try {
      const { data } = await api.post(`/payout-corrections/${row._id}/pay`);
      message.success(data.amountSent > 0
        ? `Correction paid: ${aedText(data.amountSent)} sent to ${personName(row.user)}`
        : `Correction paid. All of it repaid the clawback debt of ${personName(row.user)}.`);
      onPaid();
    } catch (err) {
      message.error(err.response?.data?.message || 'The correction could not be paid');
      onReload(); // somebody else may have paid it
    } finally {
      setPayingId(null);
    }
  };

  const columns = [
    { title: 'Date', dataIndex: 'createdAt', render: (d) => <span style={{ whiteSpace: 'nowrap' }}>{day(d)}</span> },
    {
      title: 'Person',
      render: (_, r) => {
        const kind = partnerKind(r.user);
        return (
          <div>
            <div style={{ fontWeight: 600 }}>{personName(r.user)}</div>
            {kind ? <Tag color={kind.color} style={{ margin: '2px 0 0', fontSize: 10 }}>{kind.label}</Tag> : small('Agent')}
          </div>
        );
      },
    },
    {
      title: 'Lead',
      render: (_, r) => (r.lead
        ? (
          <div>
            <Typography.Link onClick={() => onOpenLead(r.lead._id)} style={{ fontFamily: 'monospace' }}>{r.lead.leadNumber || 'Open'}</Typography.Link>
            {small(r.lead.customerName)}
          </div>
        )
        : '—'),
    },
    { title: 'Amount', align: 'right', render: (_, r) => <span style={{ fontWeight: 700, fontSize: 14 }}>{aed(r.amount)}</span> },
    { title: 'Reason', dataIndex: 'reason', render: (v) => <div style={{ maxWidth: 260, whiteSpace: 'normal' }}>{withDirham(v) || '—'}</div> },
    {
      title: 'Status',
      render: (_, r) => (r.status === 'paid'
        ? (
          <div>
            <Tag color="green" style={{ margin: 0 }}>Paid</Tag>
            {small(<>{day(r.paidAt)}{r.paidBy?.name ? ` by ${r.paidBy.name}` : ''}</>)}
            {r.clawbackDeducted > 0 && small(<>{aed(r.amountSent)} sent, {aed(r.clawbackDeducted)} clawback deducted</>)}
          </div>
        )
        : <Tag color="gold" style={{ margin: 0 }}>To pay</Tag>),
    },
    {
      title: '',
      fixed: 'right',
      render: (_, r) => {
        if (r.status !== 'pending') return null;
        const { deducted, sent } = clawbackDeductions([{ agentId: r.user?._id, net: r.amount, due: r.user?.clawbackDue }]);
        return (
          <Popconfirm
            title="Pay this correction?"
            description={(
              <>
                <div>{aed(r.amount)} to {personName(r.user)}</div>
                {deducted > 0 && <div>Receives {aed(sent)} ({aed(deducted)} clawback deducted)</div>}
              </>
            )}
            onConfirm={() => pay(r)}
            okText="Pay"
          >
            <Button size="small" type="primary" loading={payingId === r._id}>Pay</Button>
          </Popconfirm>
        );
      },
    },
  ];

  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
      <Table
        size="small"
        rowKey="_id"
        loading={loading}
        dataSource={shown}
        columns={columns}
        locale={{ emptyText: 'No corrections' }}
        scroll={{ x: 'max-content' }}
      />
    </div>
  );
}
