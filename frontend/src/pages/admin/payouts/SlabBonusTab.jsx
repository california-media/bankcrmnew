import { useState } from 'react';
import { Alert, Button, DatePicker, Modal, Select, Space, Table, Tag, Typography, message } from 'antd';
import { DollarOutlined } from '@ant-design/icons';
import api from '../../../api/client';
import { aed, aedText, withDirham } from '../../../utils/dirham';
import { personName } from '../../../utils/leadPartner';
import {
  BONUS_STATUS, PRODUCT_TYPES, bonusPayment, countRuleText, filterBonuses, leadsText, monthText,
  nextSlabText, slabLines, slabReachedText, volumeText,
} from './slabBonus';

const dash = <span style={{ color: '#94a3b8' }}>—</span>;
const small = (children, color = '#94a3b8') => <div style={{ fontSize: 11, color }}>{children}</div>;
const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

const Line = ({ label, children, strong }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
    <Typography.Text type="secondary">{label}</Typography.Text>
    <Typography.Text strong={strong} style={{ textAlign: 'right' }}>{children}</Typography.Text>
  </div>
);

const SlabsUsed = ({ row }) => (
  <>
    <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 4 }}>Slabs used</div>
    {slabLines(row).map((text) => <div key={text}>{withDirham(text)}</div>)}
    <div style={{ color: '#64748b', marginTop: 4 }}>{countRuleText(row)}</div>
  </>
);

/** Payouts > Slab Bonus: the monthly bonus of every small agency, paid after the month has ended. */
export default function SlabBonusTab({ rows, loading, error, search, onReload, onPaid }) {
  const [status, setStatus] = useState('pending');
  const [month, setMonth] = useState(null); // dayjs
  const [paying, setPaying] = useState(null); // the row in the pay window
  const [saving, setSaving] = useState(false);

  const shown = filterBonuses(rows, { status: status === 'all' ? null : status, search, month: month?.format('YYYY-MM') });
  const count = (s) => rows.filter((r) => r.status === s).length;

  const pay = async () => {
    setSaving(true);
    const { agency, month: m, productType, total } = paying;
    try {
      const { data } = await api.post('/small-agencies/slab-bonuses/pay', { agency: agency._id, month: m, productType, total });
      const sent = data?.paid?.amountSent ?? bonusPayment(paying).sent;
      const who = personName({ ...agency, isSmallAgency: true });
      message.success(sent > 0 ? `Slab bonus paid: ${aedText(sent)} to ${who}` : `Slab bonus paid. All of it repaid the clawback debt of ${who}.`);
      setPaying(null);
      onPaid();
    } catch (err) {
      const text = err.response?.data?.message || 'The slab bonus could not be paid';
      if (err.response?.status === 409) {
        // Paid by somebody else, or its leads changed: show the numbers of now.
        message.warning(text, 6);
        setPaying(null);
        onReload();
      } else {
        message.error(text);
      }
    } finally {
      setSaving(false);
    }
  };

  const columns = [
    { title: 'Month', render: (_, r) => <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{monthText(r.month)}</span> },
    {
      title: 'Small Agency',
      render: (_, r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{personName({ ...r.agency, isSmallAgency: true })}{r.agency?.isActive === false && <Tag style={{ marginLeft: 6, fontSize: 10 }}>Switched off</Tag>}</div>
          {small(r.agency?.companyName ? r.agency.name : r.agency?.email)}
        </div>
      ),
    },
    { title: 'Type', render: (_, r) => PRODUCT_TYPES[r.productType] || r.productType },
    {
      title: <span>Leads /<br />Loan Total</span>,
      align: 'right',
      render: (_, r) => <div><div style={{ fontWeight: 600 }}>{withDirham(volumeText(r))}</div>{r.productType === 'loan' && small(leadsText(r.count))}</div>,
    },
    {
      title: 'Slab Reached',
      render: (_, r) => (
        <div>
          <div style={{ whiteSpace: 'nowrap' }}>{slabReachedText(r) ? withDirham(slabReachedText(r)) : dash}</div>
          {r.status === 'running' && nextSlabText(r) && small(withDirham(nextSlabText(r)))}
        </div>
      ),
    },
    {
      title: 'Bonus',
      align: 'right',
      render: (_, r) => (
        <div>
          <div style={{ fontWeight: 700, fontSize: 14 }}>{aed(r.total)}</div>
          {r.status === 'running' && small('so far')}
          {r.takenBack > 0 && small(<>{aed(r.takenBack)} taken back</>, '#dc2626')}
        </div>
      ),
    },
    {
      title: <span>Waiting for<br />Bank Money</span>,
      render: (_, r) => (r.waitingForBank > 0 ? <span style={{ color: '#b45309', fontWeight: 600 }}>{leadsText(r.waitingForBank)}</span> : <span style={{ color: '#94a3b8' }}>None</span>),
    },
    {
      title: 'Status',
      render: (_, r) => (
        <div>
          <Tag color={BONUS_STATUS[r.status]?.color} style={{ margin: 0 }}>{BONUS_STATUS[r.status]?.label || r.status}</Tag>
          {r.paid && small(day(r.paid.paidAt))}
        </div>
      ),
    },
    {
      title: '',
      fixed: 'right',
      render: (_, r) => (r.status === 'pending' ? <Button size="small" type="primary" onClick={() => setPaying(r)}>Pay</Button> : null),
    },
  ];

  const details = (r) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 48px', fontSize: 13, padding: '4px 0', maxWidth: 'min(900px, calc(100vw - 110px))' }}>
      <div><SlabsUsed row={r} /></div>
      {r.paid && (
        <div style={{ minWidth: 220 }}>
          <Line label="Bonus">{aed(r.total)}</Line>
          <Line label="Clawback debt deducted">{aed(r.paid.clawbackDeducted)}</Line>
          <Line label="Amount sent" strong>{aed(r.paid.amountSent)}</Line>
          {r.takenBack > 0 && <Line label="Taken back later">{aed(r.takenBack)}</Line>}
          <Line label="Paid">{day(r.paid.paidAt)}{r.paid.paidByName ? ` by ${r.paid.paidByName}` : ''}</Line>
        </div>
      )}
    </div>
  );

  const payment = paying && bonusPayment(paying);

  return (
    <>
      <Space wrap style={{ marginBottom: 14 }}>
        <Select
          aria-label="Status"
          value={status}
          onChange={setStatus}
          style={{ width: 190 }}
          options={[
            ...Object.entries(BONUS_STATUS).map(([value, { label }]) => ({ value, label: `${label} (${count(value)})` })),
            { value: 'all', label: `All (${rows.length})` },
          ]}
        />
        <DatePicker picker="month" format="MMM YYYY" placeholder="All months" value={month} onChange={setMonth} allowClear style={{ width: 150 }} />
        <Typography.Text type="secondary">{shown.length} records</Typography.Text>
      </Space>

      {error && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 14, borderRadius: 8 }}
          title={error}
          action={<Button size="small" onClick={onReload}>Try again</Button>}
        />
      )}

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <Table
          size="small"
          rowKey="key"
          loading={loading}
          dataSource={shown}
          columns={columns}
          expandable={{ expandedRowRender: details }}
          locale={{ emptyText: error ? 'Not loaded' : status === 'pending' ? 'Nothing to pay. Choose another status to see running and paid months.' : 'No slab bonuses' }}
          scroll={{ x: 'max-content' }}
        />
      </div>

      <Modal
        title="Pay Slab Bonus"
        open={!!paying}
        onCancel={() => !saving && setPaying(null)}
        onOk={pay}
        okText={payment ? (payment.sent > 0 ? `Pay ${aedText(payment.sent)}` : 'Confirm') : 'Pay'}
        okButtonProps={{ icon: <DollarOutlined /> }}
        confirmLoading={saving}
        destroyOnHidden
        width={480}
      >
        {paying && (
          <>
            <Line label="Small agency" strong>{personName({ ...paying.agency, isSmallAgency: true })}</Line>
            <Line label="Month">{monthText(paying.month)}</Line>
            <Line label="Type">{PRODUCT_TYPES[paying.productType]}</Line>
            <Line label={paying.productType === 'loan' ? 'Loan total' : 'Approved leads'}>
              {withDirham(volumeText(paying))}{paying.productType === 'loan' && ` (${leadsText(paying.count)})`}
            </Line>
            <Line label="Slab reached">{slabReachedText(paying) ? withDirham(slabReachedText(paying)) : '—'}</Line>
            <Line label="Bonus" strong>{aed(paying.total)}</Line>
            {payment.deducted > 0 && <Line label="Clawback debt deducted">{aed(payment.deducted)}</Line>}
            <Line label="Amount sent" strong>{aed(payment.sent)}</Line>

            {paying.waitingForBank > 0 && (
              <Alert
                type="warning"
                showIcon
                style={{ margin: '12px 0', borderRadius: 8 }}
                title={`For ${leadsText(paying.waitingForBank)} the bank money has not come yet. You can wait and pay later.`}
              />
            )}
            {payment.deducted > 0 && (
              <Alert
                type="info"
                showIcon
                style={{ margin: '12px 0', borderRadius: 8 }}
                title={payment.sent > 0
                  ? <>The agency owes {aed(paying.agency.clawbackDue)}. It is taken off this bonus.</>
                  : <>The agency owes {aed(paying.agency.clawbackDue)}. The whole bonus goes to that debt, nothing is sent.</>}
              />
            )}
            <div style={{ fontSize: 12, marginTop: 12, padding: '10px 14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8 }}>
              <SlabsUsed row={paying} />
            </div>
          </>
        )}
      </Modal>
    </>
  );
}
