import { useEffect, useMemo, useState } from 'react';
import {
  Table, Tag, Typography, Button, Input, Tabs, Space, message, Popconfirm,
  Row, Col, Card, Modal, Form, InputNumber, Divider, Alert, DatePicker,
} from 'antd';
import {
  SearchOutlined, DollarOutlined, CheckCircleOutlined, LockOutlined, InfoCircleOutlined, WalletOutlined, RollbackOutlined, TrophyOutlined, EditOutlined,
} from '@ant-design/icons';
import { useSelector } from 'react-redux';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import api from '../../api/client';
import { aed } from '../../utils/dirham';
import { clawbackDeductions, isShareDue, overrideStatusTag, shareTakenBack, canSettleFromWallet, payoutSums } from '../../utils/clawback';
import { leadAgent, partnerKind, personName, sharePartnerKind } from '../../utils/leadPartner';
import { matchesSearch } from '../../utils/search';
import { filterClawbacks, clawbackTotals, clawbackWalletSplit } from '../../utils/clawbackViews';
import SlabBonusTab from './payouts/SlabBonusTab';
import CorrectionsTab from './payouts/CorrectionsTab';
import { canSeeSlabBonus } from './payouts/slabBonus';

const leadMatches = (q, l) => matchesSearch(
  q, l.customerName, l.leadNumber, l.phone,
  l.agent?.name, l.agent?.email, l.agency?.name, l.bank?.name,
  l.agencyOverrideAgency?.name, l.agencyOverrideAgency?.email, l.agencyOverrideAgency?.companyName, leadAgent(l)?.companyName,
);

const KindTag = ({ kind }) => (kind ? <Tag color={kind.color} style={{ margin: '2px 0 0', fontSize: 10 }}>{kind.label}</Tag> : null);

// The lead's agent. On a small agency's own lead that is the agency itself.
const AgentCell = ({ lead }) => {
  const agent = leadAgent(lead);
  return (
    <div>
      <div style={{ fontWeight: 500 }}>{personName(agent)}</div>
      {agent?.name && <div style={{ fontSize: 12, color: '#94a3b8' }}>{agent.email}</div>}
      <KindTag kind={partnerKind(agent)} />
    </div>
  );
};

const COMM_COLORS = { payable: 'cyan', pending: 'gold', paid: 'green', clawed_back: 'red', none: 'default' };
const COMM_LABELS = { payable: 'Payout Ready for Agent', pending: 'Awaiting Receipt', paid: 'Paid', clawed_back: 'Clawed back', none: '—' };

export default function Payouts() {
  const navigate = useNavigate();
  const location = useLocation();
  const [leads, setLeads] = useState([]);
  const [holds, setHolds] = useState([]);
  const [loading, setLoading] = useState(false);
  const [holdsLoading, setHoldsLoading] = useState(false);
  const [paying, setPaying] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [search, setSearch] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  const user = useSelector((st) => st.auth.user);
  const showSlabBonus = canSeeSlabBonus(user);
  // The tab lives in the URL (?tab=), so Back from a lead returns to it.
  const urlTab = searchParams.get('tab') || 'payable';
  const tab = urlTab === 'slabBonus' && !showSlabBonus ? 'payable' : urlTab;
  const setTab = (k) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', k);
    setSearchParams(next, { replace: true });
  };
  // Every clawback (GET /clawbacks) for the Clawbacks tab.
  const [clawbackData, setClawbackData] = useState({ clawbacks: [], stillOwed: { total: 0, people: 0 } });
  const [clawbacksLoading, setClawbacksLoading] = useState(false);
  const [clawbackRange, setClawbackRange] = useState(null);
  const [selectedRowKeys, setSelectedRowKeys] = useState([]);
  const [selectedHoldKeys, setSelectedHoldKeys] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [payingOverrideId, setPayingOverrideId] = useState(null);
  const [slabBonus, setSlabBonus] = useState({ rows: [], loading: false, error: null });
  const [corrections, setCorrections] = useState([]);
  const [correctionsLoading, setCorrectionsLoading] = useState(false);

  // Pay modal state
  const [payModal, setPayModal] = useState({ open: false, ids: null, mode: 'cash' }); // ids=null means all payable; mode: 'cash' | 'bucket'
  const [holdPct, setHoldPct] = useState(10);

  const load = async () => {
    setLoading(true);
    // Payouts repay clawback debt, so every reload refreshes the Clawbacks tab too.
    loadClawbacks();
    try {
      const { data } = await api.get('/leads');
      setLeads(data.filter((l) => l.commissionStatus !== 'none' || (l.agencyOverrideAmount || 0) > 0));
    } finally {
      setLoading(false);
    }
  };

  const loadAgencies = () => api.get('/agencies').then((res) => setAgencies(res.data)).catch(() => {});

  const loadHolds = async () => {
    setHoldsLoading(true);
    try {
      const { data } = await api.get('/leads/holds');
      setHolds(data);
    } catch {
      message.error('Failed to load holds');
    } finally {
      setHoldsLoading(false);
    }
  };

  const loadClawbacks = async () => {
    setClawbacksLoading(true);
    try {
      const { data } = await api.get('/clawbacks');
      setClawbackData(data);
    } catch {
      message.error('Failed to load clawbacks');
    } finally {
      setClawbacksLoading(false);
    }
  };

  const loadSlabBonus = async () => {
    if (!showSlabBonus) return;
    setSlabBonus((b) => ({ ...b, loading: true }));
    try {
      const { data } = await api.get('/small-agencies/slab-bonuses');
      setSlabBonus({ rows: data.rows || [], loading: false, error: null });
    } catch (err) {
      setSlabBonus({ rows: [], loading: false, error: err.response?.data?.message || 'Failed to load slab bonuses' });
    }
  };

  const loadCorrections = async () => {
    setCorrectionsLoading(true);
    try {
      const { data } = await api.get('/payout-corrections');
      setCorrections(data);
    } catch {
      message.error('Failed to load corrections');
    } finally {
      setCorrectionsLoading(false);
    }
  };

  // Every payout repays the person's clawback debt first, so the debt shown on the other tabs changes too.
  const reloadAll = () => { load(); loadHolds(); loadSlabBonus(); loadCorrections(); };

  useEffect(() => { reloadAll(); loadAgencies(); }, []);

  const openPayModal = (ids, mode = 'cash') => {
    setHoldPct(10);
    setPayModal({ open: true, ids, mode });
  };

  const confirmPay = async () => {
    setPaying(true);
    try {
      const endpoint = payModal.mode === 'bucket-full' ? '/leads/pay-from-bucket-full'
        : payModal.mode === 'bucket' ? '/leads/pay-from-bucket-agent'
        : '/leads/bulk-mark-paid';
      const body = payModal.ids ? { leadIds: payModal.ids, holdPct } : { holdPct };
      const { data } = await api.post(endpoint, body);
      message.success(modalSums.total > 0 ? `${data.count} payout(s) sent` : `${data.count} lead(s) settled`);
      setSelectedRowKeys([]);
      setPayModal({ open: false, ids: null, mode: 'cash' });
      reloadAll();
      if (payModal.mode === 'bucket' || payModal.mode === 'bucket-full') loadAgencies();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    } finally {
      setPaying(false);
    }
  };

  // Hold release pays the held amount; clawback debt is repaid out of it first.
  const holdReleaseClawback = (list) => clawbackDeductions(list.map((h) => ({
    agentId: h.agent?._id, net: h.holdAmount || 0, due: h.agent?.clawbackDue || 0,
  })));
  const clawbackLine = ({ deducted, sent }) => deducted > 0
    ? <div>Agent receives {aed(sent)} ({aed(deducted)} clawback deducted)</div>
    : null;

  const releaseHold = async (leadId) => {
    try {
      await api.post(`/leads/${leadId}/release-hold`);
      message.success('Hold released');
      reloadAll();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to release hold');
    }
  };

  const bulkRelease = async (ids) => {
    setReleasing(true);
    try {
      const body = ids ? { leadIds: ids } : {};
      const { data } = await api.post('/leads/bulk-release-holds', body);
      message.success(`${data.count} hold(s) released`);
      setSelectedHoldKeys([]);
      reloadAll();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to release holds');
    } finally {
      setReleasing(false);
    }
  };

  const payableLeads = useMemo(() => leads.filter((l) => l.commissionStatus === 'payable'), [leads]);

  // Disbursed leads the agency hasn't paid admin for yet, but still eligible
  // for a bucket-funded "full settlement" payout to the agent.
  const eligiblePendingLeads = useMemo(() => leads.filter(canSettleFromWallet), [leads]);

  const filtered = useMemo(() => {
    const base = tab === 'payable' ? [...payableLeads, ...eligiblePendingLeads] : leads;
    return base.filter((l) => {
      if (tab === 'paid' && l.commissionStatus !== 'paid') return false;
      if (!leadMatches(search, l)) return false;
      return true;
    });
  }, [leads, payableLeads, eligiblePendingLeads, search, tab]);

  const stats = useMemo(() => ({
    payable: payableLeads.length,
    paid:    leads.filter((l) => l.commissionStatus === 'paid').length,
    totalPayable: payableLeads.reduce((s, l) => s + (l.commission || 0), 0),
    totalPaid: leads.filter((l) => l.commissionStatus === 'paid').reduce((s, l) => {
      const held = l.holdAmount > 0 && !l.holdReleased ? (l.holdAmount || 0) : 0;
      return s + (l.commission || 0) - held;
    }, 0),
    totalHeld: holds.reduce((s, l) => s + (l.holdAmount || 0), 0),
  }), [leads, payableLeads, holds]);

  const selectedPayable = useMemo(
    () => selectedRowKeys.filter((id) => payableLeads.some((l) => l._id === id)),
    [selectedRowKeys, payableLeads],
  );

  const selectedPayableLeads = useMemo(
    () => payableLeads.filter((l) => selectedRowKeys.includes(l._id)),
    [selectedRowKeys, payableLeads],
  );
  const selectedPayableAgencyIds = useMemo(
    () => [...new Set(selectedPayableLeads.map((l) => String(l.agency?._id)))],
    [selectedPayableLeads],
  );

  const selectedPendingEligibleLeads = useMemo(
    () => eligiblePendingLeads.filter((l) => selectedRowKeys.includes(l._id)),
    [selectedRowKeys, eligiblePendingLeads],
  );
  const selectedPendingEligibleAgencyIds = useMemo(
    () => [...new Set(selectedPendingEligibleLeads.map((l) => String(l.agency?._id)))],
    [selectedPendingEligibleLeads],
  );

  // For the pay modal preview
  const modalLeads = useMemo(() => {
    if (!payModal.open) return [];
    const pool = payModal.mode === 'bucket-full' ? eligiblePendingLeads : payableLeads;
    return payModal.ids ? pool.filter((l) => payModal.ids.includes(l._id)) : pool;
  }, [payModal, payableLeads, eligiblePendingLeads]);

  const modalCardLeads = modalLeads.filter((l) => l.productType === 'credit_card' && l.commission > 0);
  const modalSums = payoutSums(modalLeads, { mode: payModal.mode, holdPct });
  const modalAgency = (payModal.mode === 'bucket' || payModal.mode === 'bucket-full') && modalLeads.length
    ? agencies.find((a) => String(a._id) === String(modalLeads[0].agency?._id))
    : null;
  const insufficientBucket = (payModal.mode === 'bucket' || payModal.mode === 'bucket-full')
    && modalAgency && (modalAgency.bucketBalance || 0) < modalSums.fromWallet;

  const paidRows = useMemo(() => {
    const src = leads.filter((l) => {
      if (l.commissionStatus !== 'paid') return false;
      if (!leadMatches(search, l)) return false;
      return true;
    });
    const rows = [];
    src.forEach((l) => {
      const holdAmt = l.holdAmount || 0;
      const stillHeld = holdAmt > 0 && !l.holdReleased;
      rows.push({ ...l, _rowKey: `${l._id}_pay`, _type: 'payout', _amount: (l.commission || 0) - holdAmt, _date: l.commissionPaidAt });
      if (holdAmt > 0 && l.holdReleased) {
        rows.push({ ...l, _rowKey: `${l._id}_hold`, _type: 'hold_release', _amount: holdAmt, _date: l.holdReleasedAt });
      }
    });
    return rows.sort((a, b) => new Date(b._date || 0) - new Date(a._date || 0));
  }, [leads, search]);

  const adminPaidColumns = [
    {
      title: 'Lead ID',
      dataIndex: 'leadNumber',
      render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>{v || '—'}</Typography.Text>,
    },
    {
      title: 'Client',
      dataIndex: 'customerName',
      render: (v, row) => (
        <div>
          <div style={{ fontWeight: 600 }}>{v}</div>
          <div style={{ fontSize: 12, color: '#94a3b8' }}>{row.phone}</div>
        </div>
      ),
    },
    {
      title: 'Agent',
      render: (_, row) => <AgentCell lead={row} />,
    },
    { title: 'Agency', render: (_, row) => row.agency?.name || row.agency?.email || '—' },
    { title: 'Bank', render: (_, row) => row.bank?.name || '—' },
    {
      title: 'Type',
      render: (_, row) => row._type === 'hold_release'
        ? <Tag color="purple" style={{ fontSize: 11 }}>Hold Released</Tag>
        : row.commission > 0
          ? <Tag color="green" style={{ fontSize: 11 }}>Payout</Tag>
          : <Tag style={{ fontSize: 11 }}>Settled, nothing due to agent</Tag>,
    },
    {
      title: 'Amount',
      align: 'right',
      render: (_, row) => (
        <span style={{ color: row._type === 'hold_release' ? '#7c3aed' : '#16a34a', fontWeight: 700, fontSize: 14 }}>
          {aed(row._amount)}
        </span>
      ),
    },
    {
      title: 'Date',
      render: (_, row) => row._date
        ? new Date(row._date).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })
        : '—',
    },
  ];

  const columns = [
    {
      title: 'Lead ID',
      dataIndex: 'leadNumber',
      render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>{v || '—'}</Typography.Text>,
    },
    {
      title: 'Client',
      dataIndex: 'customerName',
      render: (v, row) => (
        <div>
          <div style={{ fontWeight: 600 }}>{v}</div>
          <div style={{ fontSize: 12, color: '#94a3b8' }}>{row.phone}</div>
        </div>
      ),
    },
    {
      title: 'Agent',
      render: (_, row) => <AgentCell lead={row} />,
    },
    { title: 'Agency', render: (_, row) => row.agency?.name || row.agency?.email || '—' },
    { title: 'Bank', render: (_, row) => row.bank?.name || '—' },
    {
      title: 'Commission',
      align: 'right',
      render: (_, row) => {
        const held = row.holdAmount > 0 && !row.holdReleased ? (row.holdAmount || 0) : 0;
        const actual = (row.commission || 0) - held;
        return (
          <div>
            <div style={{ fontWeight: 700, fontSize: 14 }}>{aed(row.commissionStatus === 'paid' ? actual : row.commission)}</div>
            {row.commissionStatus === 'paid' && held > 0 && (
              <div style={{ fontSize: 11, color: '#f59e0b' }}>+{aed(held)} on hold</div>
            )}
            {row.grossCommission > 0 && (
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Gross: {aed(row.grossCommission)}</div>
            )}
          </div>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'commissionStatus',
      render: (s) => <Tag color={COMM_COLORS[s]}>{COMM_LABELS[s]}</Tag>,
    },
    {
      title: 'Paid On',
      dataIndex: 'commissionPaidAt',
      render: (d) => d ? new Date(d).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) : '—',
    },
  ];

  const holdColumns = [
    {
      title: 'Lead ID',
      dataIndex: 'leadNumber',
      render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace' }}>{v || '—'}</Typography.Text>,
    },
    { title: 'Client', dataIndex: 'customerName', render: (v) => <span style={{ fontWeight: 600 }}>{v}</span> },
    {
      title: 'Agent',
      render: (_, row) => <AgentCell lead={row} />,
    },
    { title: 'Bank', render: (_, row) => row.bank?.name || '—' },
    {
      title: 'Clawback Until',
      render: (_, row) => {
        if (!row.clawbackUntil) return <span style={{ color: '#94a3b8' }}>—</span>;
        const until = new Date(row.clawbackUntil);
        const daysLeft = Math.ceil((until - Date.now()) / 86400000);
        return (
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: '#b45309' }}>
              {until.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })}
            </div>
            {daysLeft > 0
              ? <div style={{ fontSize: 11, color: '#f59e0b', marginTop: 1 }}>{daysLeft} day{daysLeft !== 1 ? 's' : ''} left</div>
              : <div style={{ fontSize: 11, color: '#16a34a', marginTop: 1 }}>Clawback expired</div>
            }
          </div>
        );
      },
    },
    { title: 'Commission', align: 'right', render: (_, row) => <span style={{ fontWeight: 700 }}>{aed(row.commission)}</span> },
    {
      title: 'On Hold',
      align: 'right',
      render: (_, row) => <span style={{ fontWeight: 700, color: '#f59e0b', fontSize: 14 }}>{aed(row.holdAmount)}</span>,
    },
    { title: 'Paid On', dataIndex: 'commissionPaidAt', render: (d) => d ? new Date(d).toLocaleDateString() : '—' },
    {
      title: 'Action',
      render: (_, row) => (
        <Popconfirm
          title="Release hold?"
          description={<><div>Release {aed(row.holdAmount)} to agent?</div>{clawbackLine(holdReleaseClawback([row]))}</>}
          onConfirm={() => releaseHold(row._id)}
          okText="Release"
        >
          <Button size="small" type="primary" ghost>Release</Button>
        </Popconfirm>
      ),
    },
  ];

  const agencyOverrideLeads = useMemo(() => leads.filter(isShareDue), [leads]);
  const filteredOverrideLeads = useMemo(() => agencyOverrideLeads.filter((l) => leadMatches(search, l)), [agencyOverrideLeads, search]);
  const filteredHolds = useMemo(() => holds.filter((h) => leadMatches(search, h)), [holds, search]);
  const overrideStats = useMemo(() => ({
    pending: agencyOverrideLeads.filter((l) => l.agencyOverrideStatus === 'pending').length,
  }), [agencyOverrideLeads]);

  const payOverride = async (leadId) => {
    setPayingOverrideId(leadId);
    try {
      await api.post(`/leads/${leadId}/mark-agency-override-paid`);
      message.success('Share paid');
      reloadAll();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    } finally {
      setPayingOverrideId(null);
    }
  };

  const overrideColumns = [
    {
      title: 'Lead ID',
      dataIndex: 'leadNumber',
      render: (v) => <Typography.Text type="secondary" style={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>{v || '—'}</Typography.Text>,
    },
    { title: 'Client', dataIndex: 'customerName' },
    { title: 'Agent', render: (_, row) => row.agent?.name || row.agent?.email || '—' },
    {
      title: 'Agent Commission',
      align: 'right',
      render: (_, row) => (
        <div style={{ lineHeight: 1.3 }}>
          <span style={{ fontWeight: 700 }}>{aed(row.commission)}</span>
          {row.commission > 0 && <div>
            <Tag color={row.commissionStatus === 'paid' ? 'green' : row.commissionStatus === 'payable' ? 'cyan' : row.commissionStatus === 'pending' ? 'gold' : row.commissionStatus === 'clawed_back' ? 'red' : 'default'} style={{ margin: 0, fontSize: 10 }}>
              {row.commissionStatus === 'none' ? 'Not started' : row.commissionStatus === 'clawed_back' ? 'Clawed back' : row.commissionStatus}
            </Tag>
          </div>}
        </div>
      ),
    },
    {
      title: 'Super Agent / Agency',
      render: (_, row) => (
        <div>
          <div style={{ fontWeight: 500 }}>{personName(row.agencyOverrideAgency)}</div>
          <KindTag kind={sharePartnerKind(row)} />
        </div>
      ),
    },
    {
      title: 'Share (SA Differ)',
      align: 'right',
      render: (_, row) => (
        <div>
          <div style={{ fontWeight: 700 }}>{aed(row.agencyOverrideAmount)}</div>
          {shareTakenBack(row) > 0 && <div style={{ fontSize: 11, color: '#dc2626' }}>{aed(shareTakenBack(row))} taken back</div>}
        </div>
      ),
    },
    {
      title: 'Share Status',
      render: (_, row) => {
        const tag = overrideStatusTag(row.agencyOverrideStatus);
        return <Tag color={tag.color}>{tag.label}</Tag>;
      },
    },
    {
      title: '',
      fixed: 'right',
      render: (_, row) => {
        if (row.agencyOverrideStatus !== 'pending') return null;
        const btn = (onClick) => (
          <Button size="small" type="primary" loading={payingOverrideId === row._id} onClick={onClick}>
            Mark Paid
          </Button>
        );
        const cb = clawbackDeductions([{
          agentId: row.agencyOverrideAgency?._id,
          net: row.agencyOverrideAmount || 0,
          due: row.agencyOverrideAgency?.clawbackDue || 0,
        }]);
        if (cb.deducted <= 0) return btn(() => payOverride(row._id));
        return (
          <Popconfirm
            title="Mark this share paid?"
            description={<div>{personName(row.agencyOverrideAgency)} receives {aed(cb.sent)} ({aed(cb.deducted)} clawback deducted)</div>}
            onConfirm={() => payOverride(row._id)}
            okText="Mark Paid"
          >
            {btn()}
          </Popconfirm>
        );
      },
    },
  ];

  const filteredClawbacks = useMemo(
    () => filterClawbacks(clawbackData.clawbacks, { search, range: clawbackRange }),
    [clawbackData, search, clawbackRange],
  );
  const clawbackSum = clawbackTotals(filteredClawbacks);
  const money = (v, color) => (v > 0 ? <span style={{ fontWeight: 700, color }}>{aed(v)}</span> : <span style={{ color: '#94a3b8' }}>—</span>);
  const greyLine = (children) => <div style={{ fontSize: 11, color: '#94a3b8' }}>{children}</div>;
  const clawbackColumns = [
    { title: 'Date', dataIndex: 'createdAt', render: (d) => (d ? new Date(d).toLocaleDateString() : '—') },
    {
      title: 'Lead',
      render: (_, r) => (r.lead
        ? <Typography.Link onClick={() => navigate(`/admin/leads/${r.lead._id}`, { state: { from: location.pathname + location.search } })} style={{ fontFamily: 'monospace' }}>{r.lead.leadNumber || 'Open'}</Typography.Link>
        : '—'),
    },
    { title: 'Customer', render: (_, r) => <span style={{ fontWeight: 600 }}>{r.lead?.customerName || '—'}</span> },
    { title: 'Agency', render: (_, r) => r.agency?.name || '—' },
    { title: 'Agent', render: (_, r) => personName(r.agent) },
    { title: 'Reason', dataIndex: 'reason', render: (v) => <div style={{ maxWidth: 260, whiteSpace: 'normal' }}>{v}</div> },
    {
      title: 'Refund to Agency',
      align: 'right',
      // agencyNetted: part of the refund kept to cover a reward the agency itself received for this lead.
      // agencyPaid: the agency had paid MySilah for it; if not, the lead just comes off its bill.
      // agencyRefundToDebt: part of the refund that repaid the agency's earlier clawback debt.
      // agencyTakenFromWallet: taken from the agency's wallet at clawback to cover that reward;
      // shown under Agent Owes / Super Agent next to the debt it covered, only a part
      // matched to neither column (agencyRest) is shown here.
      render: (_, r) => {
        const netted = Number(r.agencyNetted) || 0;
        const toDebt = Number(r.agencyRefundToDebt) || 0;
        const fromWallet = clawbackWalletSplit(r).agencyRest;
        const walletLine = fromWallet > 0 && greyLine(<>{aed(fromWallet)} taken from agency's wallet</>);
        if (r.grossRefunded > 0) {
          return (
            <div>
              {money(r.grossRefunded, '#0f172a')}
              {toDebt > 0 && greyLine(<>{aed(toDebt)} used for agency's clawback debt</>)}
              {netted > 0 && greyLine(<>{aed(netted)} kept against agency's reward</>)}
              {walletLine}
            </div>
          );
        }
        let main = null;
        if (!r.agencyPaid) main = <Typography.Text type="secondary" style={{ fontSize: 12 }}>Taken off agency's bill</Typography.Text>;
        else if (netted > 0) main = <Typography.Text type="secondary" style={{ fontSize: 12 }}>Kept against agency's reward ({aed(netted)})</Typography.Text>;
        if (!main && !walletLine) return <span style={{ color: '#94a3b8' }}>—</span>;
        return <div>{main}{walletLine}</div>;
      },
    },
    { title: 'Agent Lost', align: 'right', render: (_, r) => money((r.agentLost || 0) + (r.agentHoldCancelled || 0), '#b45309') },
    {
      title: 'Agent Owes',
      align: 'right',
      // agentDebt includes what the agency's wallet covered on its own lead (agentTaken);
      // the amount shown is what is still owed after that.
      render: (_, r) => {
        const { agentTaken, agentOwes } = clawbackWalletSplit(r);
        if (!agentTaken) return money(agentOwes, '#dc2626');
        return <div>{money(agentOwes, '#dc2626')}{greyLine(<>{aed(agentTaken)} taken from agency's wallet</>)}</div>;
      },
    },
    {
      title: 'Super Agent / Agency',
      // overrideDebt includes what the recipient's wallet covered (overrideTaken);
      // Owes is what is still owed after that.
      render: (_, r) => {
        if (!r.overrideRecipient) return <span style={{ color: '#94a3b8' }}>—</span>;
        const { overrideTaken, overrideOwes } = clawbackWalletSplit(r);
        return (
          <div>
            <div>{personName(r.overrideRecipient)}</div>
            <KindTag kind={partnerKind(r.overrideRecipient)} />
            <div style={{ fontSize: 11, color: '#64748b' }}>
              Lost {aed(r.overrideLost || 0)} · Owes <span style={{ color: overrideOwes > 0 ? '#dc2626' : undefined }}>{aed(overrideOwes)}</span>
            </div>
            {overrideTaken > 0 && greyLine(<>{aed(overrideTaken)} taken from wallet</>)}
          </div>
        );
      },
    },
  ];

  const tabItems = [
    {
      key: 'payable',
      label: <span><DollarOutlined style={{ color: '#0891b2', marginRight: 5 }} />Payout Ready for Agent ({stats.payable})</span>,
    },
    {
      key: 'paid',
      label: <span><CheckCircleOutlined style={{ color: '#16a34a', marginRight: 5 }} />Paid ({stats.paid})</span>,
    },
    {
      key: 'holds',
      label: <span><LockOutlined style={{ color: '#f59e0b', marginRight: 5 }} />On Hold ({holds.length})</span>,
    },
    {
      key: 'agencyOverrides',
      label: <span><DollarOutlined style={{ color: '#7c3aed', marginRight: 5 }} />Super Agent / Agency ({overrideStats.pending})</span>,
    },
    ...(showSlabBonus ? [{
      key: 'slabBonus',
      label: <span><TrophyOutlined style={{ color: '#7c3aed', marginRight: 5 }} />Slab Bonus{slabBonus.error ? '' : ` (${slabBonus.rows.filter((r) => r.status === 'pending').length})`}</span>,
    }] : []),
    {
      key: 'corrections',
      label: <span><EditOutlined style={{ color: '#0891b2', marginRight: 5 }} />Corrections ({corrections.filter((c) => c.status === 'pending').length})</span>,
    },
    {
      key: 'clawbacks',
      label: <span><RollbackOutlined style={{ color: '#dc2626', marginRight: 5 }} />Clawbacks ({clawbackData.clawbacks.length})</span>,
    },
  ];

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>Payouts</h2>
      </div>

      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        {[
          { color: '#0891b2', icon: <DollarOutlined />, label: 'PAYOUT READY FOR AGENT', value: aed(stats.totalPayable), sub: `${stats.payable} lead${stats.payable !== 1 ? 's' : ''} ready to pay` },
          { color: '#16a34a', icon: <CheckCircleOutlined />, label: 'TOTAL PAID OUT TO AGENT', value: aed(stats.totalPaid), sub: `${stats.paid} payout${stats.paid !== 1 ? 's' : ''} completed` },
          { color: '#f59e0b', icon: <LockOutlined />, label: 'TOTAL ON HOLD', value: aed(stats.totalHeld), sub: `${holds.length} hold${holds.length !== 1 ? 's' : ''} pending release` },
        ].map((s) => (
          <Col xs={24} sm={8} key={s.label}>
            <div
              style={{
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
              <div style={{ fontSize: 26, fontWeight: 700, color: '#1e293b', lineHeight: 1.2 }}>{s.value}</div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 6 }}>{s.sub}</div>
            </div>
          </Col>
        ))}
      </Row>

      <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0', padding: '0 24px 24px' }}>
        <Tabs
          activeKey={tab}
          onChange={(k) => {
            setTab(k); setSelectedRowKeys([]); setSelectedHoldKeys([]);
            // Opening it also lets the server compare the paid bonuses with their leads.
            if (k === 'slabBonus') loadSlabBonus();
          }}
          items={tabItems}
          style={{ marginBottom: 0 }}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}>
          <Space wrap>
            <Input
              allowClear
              placeholder={tab === 'slabBonus' ? 'Search small agency...' : 'Search client, lead ID, agent, agency...'}
              prefix={<SearchOutlined />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ width: 300, maxWidth: '100%' }}
            />
            {tab === 'clawbacks' && (
              <DatePicker.RangePicker value={clawbackRange} onChange={setClawbackRange} allowClear />
            )}
            {!['slabBonus', 'corrections'].includes(tab) && <Typography.Text type="secondary">
              {tab === 'paid' ? paidRows.length
                : tab === 'holds' ? filteredHolds.length
                : tab === 'agencyOverrides' ? filteredOverrideLeads.length
                : tab === 'clawbacks' ? filteredClawbacks.length
                : filtered.length} records
            </Typography.Text>}
          </Space>
          {tab === 'payable' && stats.payable > 0 && (
            <Button icon={<DollarOutlined />} onClick={() => openPayModal(null)}>
              Pay All Ready ({stats.payable})
            </Button>
          )}
        </div>

        {tab === 'payable' && selectedPayableLeads.length > 0 && selectedPendingEligibleLeads.length === 0 && (
          <Alert
            style={{ marginBottom: 16, borderRadius: 8 }}
            type="warning"
            message={
              <Space size={24} wrap>
                <span>{selectedPayableLeads.length} lead(s) selected</span>
                <span style={{ fontWeight: 700 }}>
                  Total: {aed(selectedPayableLeads.reduce((s, l) => s + (l.commission || 0), 0))}
                </span>
                <Button type="primary" size="small" icon={<DollarOutlined />} onClick={() => openPayModal(selectedPayable, 'cash')}>
                  Pay Selected
                </Button>
                {selectedPayableAgencyIds.length === 1 && (
                  <Button size="small" icon={<WalletOutlined />} onClick={() => openPayModal(selectedPayable, 'bucket')}>
                    Pay from Bucket
                  </Button>
                )}
                {selectedPayableAgencyIds.length > 1 && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>Select leads from one agency to pay from bucket</Typography.Text>
                )}
              </Space>
            }
          />
        )}
        {tab === 'payable' && selectedPendingEligibleLeads.length > 0 && selectedPayableLeads.length === 0 && (
          <Alert
            style={{ marginBottom: 16, borderRadius: 8 }}
            type="warning"
            message={
              <Space size={24} wrap>
                <span>{selectedPendingEligibleLeads.length} lead(s) selected</span>
                {selectedPendingEligibleAgencyIds.length === 1 ? (
                  <Button
                    type="primary"
                    size="small"
                    icon={<WalletOutlined />}
                    onClick={() => openPayModal(selectedPendingEligibleLeads.map((l) => l._id), 'bucket-full')}
                  >
                    Pay from Bucket — Full Settlement
                  </Button>
                ) : (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>Select leads from one agency for a full-settlement bucket payout</Typography.Text>
                )}
              </Space>
            }
          />
        )}
        {tab === 'payable' && selectedPayableLeads.length > 0 && selectedPendingEligibleLeads.length > 0 && (
          <Alert
            style={{ marginBottom: 16, borderRadius: 8 }}
            type="warning"
            message='Select only "Payout Ready" or only "Awaiting Receipt" leads at a time'
          />
        )}
        {tab === 'holds' ? (
          <>
            {holds.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 14, alignItems: 'center' }}>
                {selectedHoldKeys.length > 0 && (
                  <Popconfirm
                    title={`Release ${selectedHoldKeys.length} hold(s)?`}
                    description={<><div>This will release {aed(holds.filter(h => selectedHoldKeys.includes(h._id)).reduce((s, h) => s + (h.holdAmount || 0), 0))} to agents.</div>{clawbackLine(holdReleaseClawback(holds.filter(h => selectedHoldKeys.includes(h._id))))}</>}
                    onConfirm={() => bulkRelease(selectedHoldKeys)}
                    okText="Release"
                    okButtonProps={{ danger: false }}
                  >
                    <Button
                      type="primary"
                      icon={<LockOutlined />}
                      loading={releasing}
                      style={{ background: '#f59e0b', borderColor: '#f59e0b' }}
                    >
                      Release Selected ({selectedHoldKeys.length})
                    </Button>
                  </Popconfirm>
                )}
                <Popconfirm
                  title={`Release all ${holds.length} holds?`}
                  description={<><div>This will release {aed(stats.totalHeld)} total to agents.</div>{clawbackLine(holdReleaseClawback(holds))}</>}
                  onConfirm={() => bulkRelease(null)}
                  okText="Release All"
                  okButtonProps={{ danger: false }}
                >
                  <Button icon={<LockOutlined />} loading={releasing}>
                    Release All ({holds.length})
                  </Button>
                </Popconfirm>
                {selectedHoldKeys.length > 0 && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {selectedHoldKeys.length} selected · {aed(holds.filter(h => selectedHoldKeys.includes(h._id)).reduce((s, h) => s + (h.holdAmount || 0), 0))} held
                  </Typography.Text>
                )}
              </div>
            )}
            <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
              <Table
                size="small"
                rowKey="_id"
                loading={holdsLoading}
                dataSource={filteredHolds}
                columns={holdColumns}
                rowSelection={{ selectedRowKeys: selectedHoldKeys, onChange: setSelectedHoldKeys }}
                locale={{ emptyText: 'No active holds' }}
                scroll={{ x: 'max-content' }}
              />
            </div>
          </>
        ) : tab === 'clawbacks' ? (
          <>
            <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
              {[
                { label: 'Clawbacks', value: clawbackSum.count, sub: 'In this list', color: '#dc2626' },
                { label: 'Refunded to Agencies', value: aed(clawbackSum.refunded), sub: 'In this list', color: '#0891b2' },
                { label: 'Still Owed Today', value: aed(clawbackData.stillOwed.total), sub: `By ${clawbackData.stillOwed.people} ${clawbackData.stillOwed.people === 1 ? 'person' : 'people'}. Agents repay from next payouts, agencies from their wallet`, color: '#b45309' },
              ].map((c) => (
                <Col xs={24} sm={8} key={c.label}>
                  <div style={{ borderRadius: 10, border: '1px solid #edf0f7', borderTop: `3px solid ${c.color}`, padding: '12px 16px', height: '100%' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8' }}>{c.label}</div>
                    <div style={{ fontSize: 20, fontWeight: 700, color: '#1e293b', marginTop: 4 }}>{c.value}</div>
                    <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>{c.sub}</div>
                  </div>
                </Col>
              ))}
            </Row>
            <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
              <Table
                size="small"
                rowKey="_id"
                loading={clawbacksLoading}
                dataSource={filteredClawbacks}
                columns={clawbackColumns}
                locale={{ emptyText: 'No clawbacks' }}
                scroll={{ x: 'max-content' }}
              />
            </div>
          </>
        ) : tab === 'slabBonus' ? (
          <SlabBonusTab {...slabBonus} search={search} onReload={loadSlabBonus} onPaid={reloadAll} />
        ) : tab === 'corrections' ? (
          <CorrectionsTab
            rows={corrections}
            loading={correctionsLoading}
            search={search}
            onOpenLead={(leadId) => navigate(`/admin/leads/${leadId}`, { state: { from: location.pathname + location.search } })}
            onReload={loadCorrections}
            onPaid={reloadAll}
          />
        ) : tab === 'agencyOverrides' ? (
          <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
            <Table
              size="small"
              rowKey="_id"
              loading={loading}
              dataSource={filteredOverrideLeads}
              columns={overrideColumns}
              locale={{ emptyText: 'No shares of super agents or agencies' }}
              scroll={{ x: 'max-content' }}
            />
          </div>
        ) : (
          <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
            <Table
              size="small"
              rowKey={tab === 'paid' ? '_rowKey' : '_id'}
              loading={loading}
              dataSource={tab === 'paid' ? paidRows : filtered}
              columns={tab === 'paid' ? adminPaidColumns : columns}
              rowSelection={
                tab === 'payable'
                  ? { selectedRowKeys, onChange: setSelectedRowKeys, getCheckboxProps: (row) => ({ disabled: !['payable', 'pending', 'none'].includes(row.commissionStatus) }) }
                  : undefined
              }
              scroll={{ x: 'max-content' }}
            />
          </div>
        )}
      </div>

      {/* Pay Modal */}
      <Modal
        title={
          payModal.mode === 'bucket-full' ? 'Confirm Full Settlement from Bucket'
          : payModal.mode === 'bucket' ? 'Confirm Payout from Bucket'
          : 'Confirm Payout'
        }
        open={payModal.open}
        onCancel={() => setPayModal({ open: false, ids: null, mode: 'cash' })}
        onOk={confirmPay}
        okText="Confirm & Pay"
        confirmLoading={paying}
        okButtonProps={{ type: 'primary' }}
        destroyOnClose
        width={480}
      >
        <div style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
            <Typography.Text type="secondary">Leads to pay</Typography.Text>
            <Typography.Text strong>{modalLeads.length}</Typography.Text>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
            <Typography.Text type="secondary">Total commission</Typography.Text>
            <Typography.Text strong>{aed(modalSums.total)}</Typography.Text>
          </div>
          {payModal.mode === 'bucket-full' && (
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <Typography.Text type="secondary">Gross commission (deducted from bucket)</Typography.Text>
              <Typography.Text strong>{aed(modalSums.gross)}</Typography.Text>
            </div>
          )}
          {modalSums.byMySilah > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <Typography.Text type="secondary">Deducted from bucket (bank commission at most)</Typography.Text>
              <Typography.Text strong>{aed(modalSums.fromWallet)}</Typography.Text>
            </div>
          )}
          {modalCardLeads.length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <Typography.Text type="secondary">Credit card leads</Typography.Text>
              <Typography.Text>{modalCardLeads.length}</Typography.Text>
            </div>
          )}
          {(payModal.mode === 'bucket' || payModal.mode === 'bucket-full') && modalAgency && (
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <Typography.Text type="secondary">{modalAgency.name || modalAgency.email}'s bucket balance</Typography.Text>
              <Typography.Text strong style={{ color: insufficientBucket ? '#ef4444' : '#16a34a' }}>
                {aed(modalAgency.bucketBalance)}
              </Typography.Text>
            </div>
          )}
        </div>

        {insufficientBucket && (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '10px 14px', marginBottom: 16, fontSize: 12, color: '#b91c1c' }}>
            Balance exceeded — available {aed(modalAgency.bucketBalance)}, required {aed(modalSums.fromWallet)}. Confirming will take this agency's bucket balance negative.
          </div>
        )}

        {modalCardLeads.length > 0 && (
          <>
            <Divider style={{ margin: '12px 0' }} />
            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '12px 14px', marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#92400e', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <LockOutlined /> Hold Amount (Credit Cards Only)
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                <InputNumber
                  min={0}
                  max={100}
                  value={holdPct}
                  onChange={(v) => setHoldPct(v || 0)}
                  formatter={(v) => `${v}%`}
                  parser={(v) => v.replace('%', '')}
                  style={{ width: 110 }}
                  placeholder="0%"
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  of credit card commissions (set 0 to skip)
                </Typography.Text>
              </div>
              {holdPct > 0 && (
                <div style={{ fontSize: 12, color: '#b45309' }}>
                  <div>Hold: <strong>{aed(modalSums.hold)}</strong></div>
                  <div>Net paid: <strong>{aed(modalSums.net)}</strong></div>
                </div>
              )}
            </div>
          </>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#64748b' }}>
          <InfoCircleOutlined />
          <div>
            {modalSums.total <= 0
              ? 'Nothing is due to the agent on this selection.'
              : modalSums.hold > 0
                ? <>Agent receives {aed(modalSums.sent)}{modalSums.deducted > 0 && <> ({aed(modalSums.deducted)} clawback deducted)</>}. {aed(modalSums.hold)} held until clawback period expires.</>
                : modalSums.deducted > 0
                  ? <>Agent receives {aed(modalSums.sent)} ({aed(modalSums.deducted)} clawback deducted).</>
                  : 'Full commission will be paid to agents.'}
            {modalSums.total > 0 && modalSums.unpaid > 0 && <> On {modalSums.unpaid} of these leads nothing is due to the agent.</>}
            {payModal.mode === 'bucket' && (modalSums.byMySilah > 0
              ? <> The bucket pays at most the bank commission of a small agency&apos;s lead. MySilah pays the other {aed(modalSums.byMySilah)}.</>
              : ' Funded from the agency\'s bucket balance.')}
            {payModal.mode === 'bucket-full' && (modalSums.total > 0
              ? ' The agency never paid for these leads — the full gross commission is deducted from their bucket balance to settle both the agency\'s debt and this agent payout.'
              : ' The agency never paid for these leads. The full gross commission is deducted from their bucket balance to settle the agency\'s debt.')}
            {payModal.mode === 'bucket-full' && modalSums.unpaid > 0 && ' The partner\'s share is paid in the tab Super Agent / Agency.'}
          </div>
        </div>
      </Modal>
    </>
  );
}
