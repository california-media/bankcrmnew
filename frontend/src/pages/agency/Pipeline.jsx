import { useEffect, useState, useMemo } from 'react';
import { Spin, message, Segmented, Select, Input } from 'antd';
import { CreditCardOutlined, BankOutlined, SearchOutlined, WalletOutlined } from '@ant-design/icons';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import api from '../../api/client';
import { aed } from '../../utils/dirham';
import { matchesSearch } from '../../utils/search';
import { isClawedBack } from '../../utils/leadClawback';
import ClawedBackTag from '../../utils/clawedBackTag';

const relTime = (date) => {
  const diff = Date.now() - new Date(date);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return '1d ago';
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
};

const COLOR_MAP = {
  blue:    { dot: '#3b82f6', bg: '#eff6ff', text: '#1d4ed8' },
  green:   { dot: '#22c55e', bg: '#f0fdf4', text: '#15803d' },
  gold:    { dot: '#f59e0b', bg: '#fffbeb', text: '#b45309' },
  orange:  { dot: '#f97316', bg: '#fff7ed', text: '#c2410c' },
  red:     { dot: '#ef4444', bg: '#fef2f2', text: '#b91c1c' },
  cyan:    { dot: '#06b6d4', bg: '#ecfeff', text: '#0e7490' },
  purple:  { dot: '#a855f7', bg: '#faf5ff', text: '#7e22ce' },
  volcano: { dot: '#f97316', bg: '#fff7ed', text: '#c2410c' },
  default: { dot: '#94a3b8', bg: '#f1f5f9', text: '#64748b' },
};

const LEADS_URL = { admin: '/leads', agency: '/leads/agency', employee: '/leads/assigned' };
const LEAD_PATH = { admin: '/admin/leads', agency: '/agency/leads', employee: '/employee/leads' };

const PRODUCT_TYPE_LABELS = {
  credit_card: 'Credit Card',
  loan: 'Loan',
  personal_loan: 'Personal Loan',
  mortgage: 'Mortgage',
  auto_loan: 'Auto Loan',
  sme_account: 'SME Account',
  business_loan: 'Business Loan',
};

function uniq(arr, key) {
  const seen = new Set();
  return arr.filter((x) => {
    const v = key(x);
    if (!v || seen.has(v)) return false;
    seen.add(v);
    return true;
  });
}

function LeadCard({ lead, onClick }) {
  const isLoan = lead.productType === 'loan';
  const productName = lead.productType === 'account' ? (lead.accountProduct?.name || 'Account') : isLoan
    ? (lead.loanProduct?.loanCategory
        ? (PRODUCT_TYPE_LABELS[lead.loanProduct.loanCategory] || lead.loanProduct.loanCategory.toUpperCase())
        : 'LOAN')
    : 'CREDIT CARD';
  const bankName = lead.bank?.name || '—';
  const amount = isLoan && lead.loanAmount ? aed(lead.loanAmount) : null;
  const commission = lead.grossCommission > 0 ? aed(lead.grossCommission) : null;
  const leadNum = lead.leadNumber || `LD-${String(lead._id).slice(-6)}`;
  // A clawed-back lead stays in its stage column; the card says so and its reward is struck out.
  const clawed = isClawedBack(lead);

  return (
    <div
      onClick={onClick}
      style={{
        background: '#ffffff',
        borderRadius: 12,
        border: '1px solid #e8edf3',
        padding: '14px 14px 12px',
        cursor: 'pointer',
        boxShadow: '0 1px 4px rgba(15,23,42,0.06)',
        transition: 'box-shadow 0.18s, transform 0.12s, border-color 0.18s',
        userSelect: 'none',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.boxShadow = '0 6px 20px rgba(124,58,237,0.18), 0 2px 6px rgba(124,58,237,0.10)';
        e.currentTarget.style.borderColor = '#c4b5fd';
        e.currentTarget.style.transform = 'translateY(-2px)';
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.boxShadow = '0 1px 4px rgba(15,23,42,0.06)';
        e.currentTarget.style.borderColor = '#e8edf3';
        e.currentTarget.style.transform = 'translateY(0)';
      }}
    >
      <div style={{ fontWeight: 700, fontSize: 14, color: '#0f172a', marginBottom: 3 }}>
        {lead.customerName}
      </div>
      <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 10, letterSpacing: 0.1 }}>
        {leadNum} · {bankName}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 }}>
        <span style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.8 }}>
          {productName}
        </span>
        {amount && (
          <span style={{ fontSize: 14, fontWeight: 700, color: '#0f172a' }}>{amount}</span>
        )}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid #f1f5f9', paddingTop: 8 }}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>{relTime(lead.updatedAt)}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {clawed && <ClawedBackTag lead={lead} style={{ fontSize: 10 }} />}
          {commission && (
            <span style={{ fontSize: 12, fontWeight: 700, ...(clawed ? { color: '#94a3b8', textDecoration: 'line-through' } : { color: '#7C3AED' }) }}>{commission}</span>
          )}
        </span>
      </div>
    </div>
  );
}

export default function Pipeline() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useSelector((s) => s.auth);
  const role = user?.role;
  // Agency Coordinator/Account Access are role 'employee' but need the
  // agency-wide endpoint, not the assigned-only one plain CPV/Sales use.
  const isAgencyScopedEmployee = role === 'employee' && ['coordinator', 'account'].includes(user?.employeeType);
  const leadsUrl = isAgencyScopedEmployee ? '/leads/agency'  : LEADS_URL[role] || '/leads/agency';
  const leadPath = isAgencyScopedEmployee ? '/agency/leads' : LEAD_PATH[role] || '/agency/leads';

  const [leads, setLeads] = useState([]);
  const [columns, setColumns] = useState([]);
  const [loading, setLoading] = useState(true);

  // Product type kept in the URL (?type=) so Back from a lead lands on the same type.
  const [searchParams, setSearchParams] = useSearchParams();
  const [productType, setProductTypeState] = useState(searchParams.get('type') || 'credit_card');
  const setProductType = (t) => {
    setProductTypeState(t);
    const next = new URLSearchParams(searchParams);
    next.set('type', t);
    setSearchParams(next, { replace: true });
  };
  const [bankFilter, setBankFilter]     = useState(null);
  const [agentFilter, setAgentFilter]   = useState(null);
  const [agencyFilter, setAgencyFilter] = useState(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    const init = async () => {
      setLoading(true);
      try {
        const [leadsRes, colsRes] = await Promise.all([
          api.get(leadsUrl),
          api.get('/employee-statuses?statusType=lead_label'),
        ]);
        setLeads(leadsRes.data);
        setColumns(colsRes.data.filter((c) => c.isActive));
      } catch {
        message.error('Failed to load pipeline');
      } finally {
        setLoading(false);
      }
    };
    init();
  }, [leadsUrl]);

  const bankOptions = useMemo(() =>
    uniq(leads.filter((l) => l.bank), (l) => l.bank._id)
      .map((l) => ({ value: l.bank._id, label: l.bank.name }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [leads]
  );

  const agentOptions = useMemo(() =>
    uniq(leads.filter((l) => l.agent), (l) => l.agent._id || l.agent)
      .map((l) => ({ value: l.agent._id || l.agent, label: l.agent.name || l.agent.email || 'Agent' }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [leads]
  );

  const agencyOptions = useMemo(() =>
    uniq(leads.filter((l) => l.agency), (l) => l.agency._id || l.agency)
      .map((l) => ({ value: l.agency._id || l.agency, label: l.agency.name || l.agency.email || 'Agency' }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [leads]
  );

  const filtered = useMemo(() => {
    return leads.filter((l) => {
      if (l.productType !== productType) return false;
      if (bankFilter   && l.bank?._id !== bankFilter) return false;
      if (agentFilter  && (l.agent?._id  || l.agent)  !== agentFilter)  return false;
      if (agencyFilter && (l.agency?._id || l.agency) !== agencyFilter) return false;
      if (!matchesSearch(search, l.customerName, l.leadNumber, l.phone, l.bank?.name, l.agent?.name, l.agency?.name)) return false;
      return true;
    });
  }, [leads, productType, bankFilter, agentFilter, agencyFilter, search]);

  const getColId = (lead) => lead.employeeStatus?._id || '__none__';
  const leadsForCol = (colId) => filtered.filter((l) => getColId(l) === colId);
  // Leads with no stage are counted in the Credit Card / Loan / Account totals but sit in no stage column,
  // so show them in a grey "No stage" column at the end; the columns then add up to the totals.
  const boardColumns = filtered.some((l) => getColId(l) === '__none__')
    ? [...columns, { _id: '__none__', label: 'No stage', color: 'default' }]
    : columns;

  const creditCardCount = leads.filter((l) => l.productType === 'credit_card').length;
  const loanCount       = leads.filter((l) => l.productType === 'loan').length;
  const accountCount    = leads.filter((l) => l.productType === 'account').length;

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 300 }}>
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 88px)', overflow: 'hidden' }}>
      {/* Filter bar */}
      <div className="leads-filter-bar" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, flexShrink: 0, flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Input
            allowClear
            placeholder="Search client, lead ID, phone..."
            prefix={<SearchOutlined />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 240, maxWidth: '100%', borderRadius: 6 }}
          />
          <Select
            showSearch optionFilterProp="label"
            allowClear
            placeholder="All Banks"
            value={bankFilter}
            onChange={setBankFilter}
            options={bankOptions}
            style={{ minWidth: 160, borderRadius: 6 }}
          />
          {role !== 'employee' && (
            <Select
              showSearch optionFilterProp="label"
              allowClear
              placeholder="All Agents"
              value={agentFilter}
              onChange={setAgentFilter}
              options={agentOptions}
              style={{ minWidth: 160 }}
            />
          )}
          {role === 'admin' && (
            <Select
              showSearch optionFilterProp="label"
              allowClear
              placeholder="All Agencies"
              value={agencyFilter}
              onChange={setAgencyFilter}
              options={agencyOptions}
              style={{ minWidth: 160 }}
            />
          )}
          {(bankFilter || agentFilter || agencyFilter || search) && (
            <button
              onClick={() => { setBankFilter(null); setAgentFilter(null); setAgencyFilter(null); setSearch(''); }}
              style={{ fontSize: 12, color: '#7C3AED', background: 'none', border: 'none', cursor: 'pointer', padding: '0 4px', fontWeight: 500 }}
            >
              Clear
            </button>
          )}
        </div>

        <Segmented
          value={productType}
          onChange={(v) => { setProductType(v); setBankFilter(null); setAgentFilter(null); setAgencyFilter(null); }}
          options={[
            {
              value: 'credit_card',
              label: (
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <CreditCardOutlined />
                  Credit Card
                  <span style={{ fontSize: 10, fontWeight: 700, background: '#ede9fe', color: '#7C3AED', borderRadius: 999, padding: '0 6px', marginLeft: 2 }}>
                    {creditCardCount}
                  </span>
                </span>
              ),
            },
            {
              value: 'loan',
              label: (
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <BankOutlined />
                  Loan
                  <span style={{ fontSize: 10, fontWeight: 700, background: '#dcfce7', color: '#16a34a', borderRadius: 999, padding: '0 6px', marginLeft: 2 }}>
                    {loanCount}
                  </span>
                </span>
              ),
            },
            {
              value: 'account',
              label: (
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <WalletOutlined />
                  Account
                  <span style={{ fontSize: 10, fontWeight: 700, background: '#fef3c7', color: '#b45309', borderRadius: 999, padding: '0 6px', marginLeft: 2 }}>
                    {accountCount}
                  </span>
                </span>
              ),
            },
          ]}
        />
      </div>

      {/* Kanban board */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          gap: 14,
          overflowX: 'auto',
          overflowY: 'hidden',
        }}
      >
        {boardColumns.map((col) => {
          const colId = String(col._id);
          const colLeads = leadsForCol(colId);
          const colors = COLOR_MAP[col.color] || COLOR_MAP.default;

          return (
            <div
              key={colId}
              style={{
                // Fixed 270px columns scroll sideways on small screens; on wide
                // screens they grow (up to 360px) to use the free space.
                flex: '1 0 270px',
                minWidth: 270,
                maxWidth: 360,
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                background: '#ffffff',
                borderRadius: 16,
                border: '1px solid #e8edf3',
                borderTop: '3px solid #7C3AED',
              }}
            >
              {/* Column header */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 14px 10px',
              }}>
                <div style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: colors.bg,
                  border: `1.5px solid ${colors.dot}33`,
                  borderRadius: 999,
                  padding: '5px 12px 5px 9px',
                }}>
                  <span style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: colors.dot,
                    flexShrink: 0,
                    boxShadow: `0 0 0 2px ${colors.dot}33`,
                  }} />
                  <span style={{
                    fontWeight: 800,
                    fontSize: 11,
                    color: colors.text,
                    textTransform: 'uppercase',
                    letterSpacing: 0.8,
                    whiteSpace: 'nowrap',
                  }}>
                    {col.label}
                  </span>
                </div>
                <span style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: '#64748b',
                  background: '#f1f5f9',
                  borderRadius: 999,
                  padding: '2px 9px',
                  minWidth: 24,
                  textAlign: 'center',
                }}>
                  {colLeads.length}
                </span>
              </div>

              {/* Cards scroll area */}
              <div style={{
                flex: 1,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '4px 10px 10px',
              }}>
                {colLeads.map((lead) => (
                  <LeadCard
                    key={lead._id}
                    lead={lead}
                    onClick={() => navigate(`${leadPath}/${lead._id}`, { state: { from: location.pathname + location.search } })}
                  />
                ))}
                {colLeads.length === 0 && (
                  <div style={{
                    textAlign: 'center',
                    color: '#cbd5e1',
                    fontSize: 12,
                    padding: '32px 0',
                    fontStyle: 'italic',
                  }}>
                    No leads
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {boardColumns.length === 0 && (
          <div style={{ color: '#94a3b8', fontSize: 13, padding: 24 }}>
            No pipeline stages configured. Add lead labels in Admin → Lead Status.
          </div>
        )}
      </div>
    </div>
  );
}
