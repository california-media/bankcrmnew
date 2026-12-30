import { useEffect, useMemo, useState } from 'react';
import { Alert, Table, Typography, DatePicker, Select, Button, Card, Row, Col, Statistic, Grid, Tag, Tabs, Input } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts';
import dayjs from 'dayjs';
import { useSelector } from 'react-redux';
import * as XLSX from 'xlsx';
import api from '../../api/client';
import { effectiveStatus } from '../../utils/leadViews';
import { aed } from '../../utils/dirham';
import { leadAgent, personName } from '../../utils/leadPartner';
import { isPaidLead, leadProfit, lessBonuses, paidDateOf, paidSlabBonuses, profitBy, profitTotals } from '../../utils/leadProfit';
import { canSeeSlabBonus } from './payouts/slabBonus';
import { PRODUCT_LABELS, PRODUCT_PIE_COLORS, countByProduct } from '../../utils/productTypes';

const { useBreakpoint } = Grid;

/** Whole days, both ends included; no range = everything. */
const inRange = (date, [from, to]) => {
  if (!from || !to) return true;
  const d = dayjs(date || null);
  return d.isValid() && !d.isBefore(from.startOf('day')) && !d.isAfter(to.endOf('day'));
};

const STATUS_LABELS = {
  submitted: 'Submitted', under_review: 'Under Review', assigned: 'Assigned',
  approved: 'Approved', rejected: 'Rejected', disbursed: 'Disbursed',
};
const STATUS_COLORS = {
  submitted: '#3b82f6', under_review: '#eab308', assigned: '#06b6d4',
  approved: '#22c55e', rejected: '#ef4444', disbursed: '#a855f7',
};
const STATUS_TAG = {
  submitted: 'blue', under_review: 'gold', assigned: 'cyan',
  approved: 'green', rejected: 'red', disbursed: 'purple',
};
const MARGIN_COLORS = { 'Paid to Agent': '#7C3AED', 'Partner Share': '#f59e0b', 'Slab Bonuses': '#ec4899', Profit: '#0EA5E9' };

function AdminReports({ initialTab = 'overview' }) {
  const screens = useBreakpoint();
  const isMobile = !screens.md;
  // Half-width pie cards are too narrow below xl for "Name NN%" side labels — show just the %, the legend names the slices.
  const compactPie = !screens.xl;

  const [activeTab, setActiveTab] = useState(initialTab);
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(false);
  const [labelStatuses, setLabelStatuses] = useState([]);
  const [dateRange, setDateRange] = useState([null, null]);
  const [filterStage, setFilterStage] = useState(null);
  const [filterProduct, setFilterProduct] = useState(null);
  const [filterBank, setFilterBank] = useState(null);
  const [filterAgency, setFilterAgency] = useState(null);
  const [filterAgent,  setFilterAgent]  = useState(null);
  const [marginSearch, setMarginSearch] = useState('');
  // Slab bonuses of small agencies, only for the admins who may see them (Margin Report).
  const showSlabBonus = canSeeSlabBonus(useSelector((st) => st.auth.user)) && initialTab === 'margin';
  const [slabBonus, setSlabBonus] = useState({ rows: [], failed: false });

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/leads');
      setLeads(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    api.get('/employee-statuses?statusType=lead_label')
      .then(r => setLabelStatuses(r.data.filter(s => s.isActive)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!showSlabBonus) return;
    api.get('/small-agencies/slab-bonuses')
      .then((res) => setSlabBonus({ rows: res.data.rows || [], failed: false }))
      .catch(() => setSlabBonus({ rows: [], failed: true }));
  }, [showSlabBonus]);

  const filtered = useMemo(() => {
    let r = leads;
    if (dateRange[0] && dateRange[1]) {
      r = r.filter(l => inRange(initialTab === 'margin' ? paidDateOf(l) : l.createdAt, dateRange));
    }
    if (filterStage) r = r.filter(l => String(l.employeeStatus?._id) === filterStage);
    if (filterProduct) r = r.filter(l => l.productType === filterProduct);
    if (filterBank) r = r.filter(l => String(l.bank?._id) === filterBank);
    if (filterAgency) r = r.filter(l => String(l.agency?._id) === filterAgency);
    if (filterAgent)  r = r.filter(l => String(l.agent?._id)  === filterAgent);
    return r;
  }, [leads, dateRange, filterStage, filterProduct, filterBank, filterAgency, filterAgent, initialTab]);

  const kpi = useMemo(() => {
    const total = filtered.length;
    // A clawed-back lead counts in Total only, never as approved / disbursed.
    const disbursed = filtered.filter(l => effectiveStatus(l) === 'disbursed').length;
    return {
      total,
      submitted: filtered.filter(l => l.status === 'submitted').length,
      wip: filtered.filter(l => ['submitted', 'under_review', 'assigned'].includes(l.status)).length,
      approved: filtered.filter(l => effectiveStatus(l) === 'approved').length,
      disbursed,
      rejected: filtered.filter(l => l.status === 'rejected').length,
      conversion: total ? ((disbursed / total) * 100).toFixed(1) : '0.0',
    };
  }, [filtered]);

  const byStage = useMemo(() =>
    labelStatuses.map(s => ({
      name: s.label,
      count: filtered.filter(l => String(l.employeeStatus?._id) === String(s._id)).length,
    })),
    [filtered, labelStatuses]
  );

  const byMonth = useMemo(() => {
    const map = {};
    for (let i = 11; i >= 0; i--) map[dayjs().subtract(i, 'month').format('MMM YY')] = 0;
    filtered.forEach(l => {
      const key = dayjs(l.createdAt).format('MMM YY');
      if (key in map) map[key]++;
    });
    return Object.entries(map).map(([name, count]) => ({ name, count }));
  }, [filtered]);

  const byProduct = useMemo(() => countByProduct(filtered), [filtered]);

  const topBanks = useMemo(() => {
    const map = {};
    filtered.forEach(l => { if (l.bank?.name) map[l.bank.name] = (map[l.bank.name] || 0) + 1; });
    return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count }));
  }, [filtered]);

  // Lead-count breakdown (not profit) — separate from marginByAgency/marginByAgent
  // on the Margin tab below, which count money not lead volume.
  const leadsByAgency = useMemo(() => {
    const map = {};
    filtered.forEach(l => { const name = l.agency?.name || l.agency?.email; if (name) map[name] = (map[name] || 0) + 1; });
    return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count }));
  }, [filtered]);

  const leadsByAgent = useMemo(() => {
    const map = {};
    filtered.forEach(l => { const name = l.agent?.name || l.agent?.email; if (name) map[name] = (map[name] || 0) + 1; });
    return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count }));
  }, [filtered]);

  const marginRows = useMemo(() => filtered.filter(isPaidLead).map(l => ({
    key: l._id,
    leadNumber: l.leadNumber,
    customerName: l.customerName,
    agentName: personName(leadAgent(l)),
    agencyName: l.agency?.name || l.agency?.email || '—',
    bankName: l.bank?.name,
    paidDate: paidDateOf(l),
    month: dayjs(paidDateOf(l) || l.createdAt).format('MMM YY'),
    ...leadProfit(l),
  })), [filtered]);

  const marginTableData = useMemo(() => {
    const q = marginSearch.trim().toLowerCase();
    if (!q) return marginRows;
    return marginRows.filter(r => (r.leadNumber || '').toLowerCase().includes(q) || (r.customerName || '').toLowerCase().includes(q));
  }, [marginRows, marginSearch]);

  // A slab bonus belongs to a month of an agency, not to a lead, so it cannot be
  // split over a bank, a product, an agency or an agent.
  const slabTotals = useMemo(() => paidSlabBonuses(slabBonus.rows, d => inRange(d, dateRange)), [slabBonus, dateRange]);
  const slabFiltered = !!(filterProduct || filterBank || filterAgency || filterAgent);
  const slabPaid = slabFiltered ? 0 : slabTotals.total;
  // The table can be searched by lead too; the overview cannot.
  const slabInTable = marginSearch.trim() ? 0 : slabPaid;
  const slabNote = showSlabBonus && (
    slabBonus.failed ? 'Slab bonuses could not be loaded, so the profit is shown without them.'
      : slabTotals.count > 0 && slabFiltered ? 'Slab bonuses paid are left out while you filter by product, bank, agency or agent: a slab bonus is for a whole month, not for one lead.'
      : slabTotals.count > 0 && activeTab === 'margin' && marginSearch.trim() ? 'Slab bonuses paid are left out while you search: a slab bonus is for a whole month, not for one lead.'
      : null
  );

  const marginKpi = useMemo(() => {
    const totals = profitTotals(marginRows);
    return { ...totals, margin: lessBonuses(totals.profit, slabPaid) };
  }, [marginRows, slabPaid]);

  const marginByAgency = useMemo(() => profitBy(marginRows, r => r.agencyName).slice(0, 8), [marginRows]);
  const marginByAgent = useMemo(() => profitBy(marginRows, r => r.agentName).slice(0, 8), [marginRows]);
  const topBanksByProfit = useMemo(() => profitBy(marginRows, r => r.bankName).slice(0, 8), [marginRows]);

  const marginByMonth = useMemo(() => {
    const bonuses = slabFiltered ? [] : slabTotals.items.map(i => ({ month: dayjs(i.date).format('MMM YY'), profit: -i.amount }));
    const map = new Map(profitBy([...marginRows, ...bonuses], r => r.month).map(m => [m.name, m.profit]));
    return Array.from({ length: 12 }, (_, i) => dayjs().subtract(11 - i, 'month').format('MMM YY'))
      .map(name => ({ name, profit: map.get(name) || 0 }));
  }, [marginRows, slabTotals, slabFiltered]);

  // A loss cannot be drawn as a slice.
  const marginSplit = useMemo(() => [
    { name: 'Paid to Agent', value: marginKpi.paid },
    { name: 'Partner Share', value: marginKpi.share },
    ...(slabPaid > 0 ? [{ name: 'Slab Bonuses', value: slabPaid }] : []),
    { name: 'Profit', value: Math.max(0, marginKpi.margin) },
  ], [marginKpi, slabPaid]);

  const bankOptions = useMemo(() =>
    [...new Map(leads.filter(l => l.bank?._id).map(l => [String(l.bank._id), l.bank])).values()]
      .map(b => ({ value: String(b._id), label: b.name })),
    [leads]
  );
  const agencyOptions = useMemo(() =>
    [...new Map(leads.filter(l => l.agency?._id).map(l => [String(l.agency._id), l.agency])).values()]
      .map(a => ({ value: String(a._id), label: a.name || a.email })),
    [leads]
  );
  const agentOptions = useMemo(() =>
    [...new Map(leads.filter(l => l.agent?._id).map(l => [String(l.agent._id), l.agent])).values()]
      .map(a => ({ value: String(a._id), label: a.name || a.email }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [leads]
  );

  const perfData = useMemo(() => {
    const map = new Map();
    filtered.forEach(l => {
      const key = `${l.agency?._id}|${l.bank?._id}|${l.productType}|${l.agent?._id}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          agency: l.agency?.name || l.agency?.email || '—',
          bank: l.bank?.name || '—',
          product: PRODUCT_LABELS[l.productType] || l.productType || '—',
          agent: l.agent?.name || l.agent?.email || '—',
          newLead: 0, approved: 0, rejected: 0, disbursed: 0,
        });
      }
      const row = map.get(key);
      const s = effectiveStatus(l); // 'clawed_back' falls in no column
      if (['submitted', 'under_review', 'assigned'].includes(s)) row.newLead++;
      else if (s === 'approved') row.approved++;
      else if (s === 'rejected') row.rejected++;
      else if (s === 'disbursed') row.disbursed++;
    });
    return [...map.values()].sort((a, b) => a.agency.localeCompare(b.agency) || a.bank.localeCompare(b.bank));
  }, [filtered]);

  const exportPerfExcel = () => {
    const from = dateRange[0] ? dateRange[0].format('DD-MM-YYYY') : 'all time';
    const to   = dateRange[1] ? dateRange[1].format('DD-MM-YYYY') : 'all time';
    const cols = ['Agency', 'Bank', 'Product', 'WIP', 'Approved', 'Rejected', 'Disbursed', 'Agent'];
    const tot = perfData.reduce((a, r) => ({ wip: a.wip + r.newLead, approved: a.approved + r.approved, rejected: a.rejected + r.rejected, disbursed: a.disbursed + r.disbursed }), { wip: 0, approved: 0, rejected: 0, disbursed: 0 });
    const aoa = [
      [`Performance Report from ${from} to ${to}`],
      [],
      cols,
      ...perfData.map(r => [r.agency, r.bank, r.product, r.newLead, r.approved, r.rejected, r.disbursed, r.agent]),
      ['TOTAL', '', '', tot.wip, tot.approved, tot.rejected, tot.disbursed, ''],
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: cols.length - 1 } }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Performance');
    XLSX.writeFile(wb, `performance-report-${from}-to-${to}.xlsx`);
  };

  const exportMarginExcel = () => {
    const hasRange = dateRange[0] && dateRange[1];
    const from = dateRange[0] ? dateRange[0].format('DD-MM-YYYY') : '';
    const to   = dateRange[1] ? dateRange[1].format('DD-MM-YYYY') : '';
    const cols = ['Lead ID', 'Customer', 'Agent', 'Agency', 'Paid Date', 'Paid', 'Partner Share', 'Received', 'Profit'];
    const tot = profitTotals(marginTableData);
    const aoa = [
      [hasRange ? `Margin Report: ${from} to ${to}` : 'Margin Report — All Time'],
      [],
      cols,
      ...marginTableData.map(r => [
        r.leadNumber || '', r.customerName || '', r.agentName, r.agencyName,
        r.paidDate ? dayjs(r.paidDate).format('DD MMM YYYY') : '',
        r.paid, r.share, r.received, r.profit,
      ]),
      ['TOTAL', '', '', '', '', tot.paid, tot.share, tot.received, tot.profit],
      ...(slabInTable > 0 ? [
        ['Slab bonuses paid', '', '', '', '', '', '', '', -slabInTable],
        ['PROFIT AFTER SLAB BONUSES', '', '', '', '', '', '', '', lessBonuses(tot.profit, slabInTable)],
      ] : []),
      ...(slabNote ? [[], [slabNote]] : []),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: cols.length - 1 } }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Margin');
    XLSX.writeFile(wb, hasRange ? `margin-report-${from}-to-${to}.xlsx` : `margin-report-${dayjs().format('YYYY-MM-DD')}.xlsx`);
  };

  const exportExcel = () => {
    const rows = filtered.map(l => ({
      'Ref #': l.leadNumber || '',
      'Customer': l.customerName || '',
      'Phone': l.phone || '',
      'Product': PRODUCT_LABELS[l.productType] || l.productType || '',
      'Bank': l.bank?.name || '',
      'Stage': l.employeeStatus?.label || '',
      'Status': STATUS_LABELS[l.status] || l.status || '',
      'Agency': l.agency?.name || l.agency?.email || '',
      'Agent': l.agent?.name || l.agent?.email || '',
      'Spent Activation': l.spendDone ? 'Yes' : 'No',
      'Created': l.createdAt ? dayjs(l.createdAt).format('DD MMM YYYY') : '',
      'Updated': l.updatedAt ? dayjs(l.updatedAt).format('DD MMM YYYY') : '',
    }));
    rows.push({
      'Ref #': 'TOTAL', 'Customer': String(filtered.length), 'Phone': '', 'Product': '',
      'Bank': '', 'Stage': '', 'Status': '', 'Agency': '', 'Agent': '',
      'Spent Activation': '', 'Created': '', 'Updated': '',
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Leads Report');
    XLSX.writeFile(wb, `leads-report-${dayjs().format('YYYY-MM-DD')}.xlsx`);
  };

  const resetFilters = () => {
    setDateRange([null, null]);
    setFilterStage(null);
    setFilterProduct(null);
    setFilterBank(null);
    setFilterAgency(null);
    setFilterAgent(null);
    setMarginSearch('');
  };

  const columns = [
    {
      title: 'Ref #',
      dataIndex: 'leadNumber',
      render: v => <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v || '—'}</span>,
    },
    {
      title: 'Customer',
      dataIndex: 'customerName',
      render: (v, row) => (
        <div>
          <div style={{ fontWeight: 600, fontSize: 13 }}>{v}</div>
          <div style={{ fontSize: 11, color: '#94a3b8' }}>{row.phone}</div>
        </div>
      ),
    },
    { title: 'Product', dataIndex: 'productType', render: v => PRODUCT_LABELS[v] || v },
    { title: 'Bank', render: (_, r) => r.bank?.name || '—' },
    { title: 'Agency', render: (_, r) => r.agency?.name || r.agency?.email || '—' },
    { title: 'Agent', render: (_, r) => r.agent?.name || r.agent?.email || '—' },
    { title: 'Stage', render: (_, r) => r.employeeStatus?.label || '—' },
    {
      title: 'Status',
      dataIndex: 'status',
      render: v => <Tag color={STATUS_TAG[v]}>{STATUS_LABELS[v] || v}</Tag>,
    },
    {
      title: 'Created',
      dataIndex: 'createdAt',
      render: v => v ? dayjs(v).format('DD MMM YYYY') : '—',
      sorter: (a, b) => new Date(a.createdAt) - new Date(b.createdAt),
    },
  ];

  // On phones the filter selects share each row two-up instead of keeping their fixed widths.
  const filterStyle = (desktop) => (isMobile ? { flex: '1 1 140px', minWidth: 0 } : desktop);

  const kpiConfig = [
    ...(initialTab === 'margin' ? [
      { title: 'Paid to Agents', value: marginKpi.paid,     color: '#f97316', money: true },
      { title: 'Partner Share',  value: marginKpi.share,    color: '#f59e0b', money: true },
      ...(slabPaid > 0 ? [{ title: 'Slab Bonuses Paid', value: slabPaid, color: '#ec4899', money: true }] : []),
      { title: 'Total Received', value: marginKpi.received, color: '#0ea5e9', money: true },
      { title: 'Total Margin',   value: marginKpi.margin,   color: '#22c55e', money: true },
    ] : [
      { title: 'Total Leads',              value: kpi.total,       color: '#7C3AED' },
      { title: 'WIP (Work in Process)',    value: kpi.wip,         color: '#f97316' },
      { title: 'Approved',                 value: kpi.approved,    color: '#22c55e' },
      { title: 'Disbursed',                value: kpi.disbursed,   color: '#a855f7' },
      { title: 'Rejected',                 value: kpi.rejected,    color: '#ef4444' },
    ]),
    initialTab === 'margin'
      ? { title: 'Profit %', value: `${marginKpi.received ? ((marginKpi.margin * 100) / marginKpi.received).toFixed(1) : '0.0'}%`, color: '#0ea5e9' }
      : { title: 'Conversion %', value: `${kpi.conversion}%`, color: '#0ea5e9' },
  ];

  return (
    <>
      <div style={{
        display: 'flex', flexDirection: isMobile ? 'column' : 'row',
        justifyContent: 'space-between', alignItems: isMobile ? 'flex-start' : 'center',
        marginBottom: 20, gap: 12,
      }}>
        <div>
          <Typography.Title level={4} style={{ margin: '0 0 4px', fontWeight: 500 }}>Reports</Typography.Title>
          <Typography.Text type="secondary">{filtered.length} lead{filtered.length !== 1 ? 's' : ''} in selected range</Typography.Text>
        </div>
        {activeTab === 'performance' && (
          <Button type="primary" icon={<DownloadOutlined />} onClick={exportPerfExcel} disabled={!perfData.length}>Export Excel</Button>
        )}
        {activeTab === 'margin' && (
          <Button type="primary" icon={<DownloadOutlined />} onClick={exportMarginExcel} disabled={!marginTableData.length}>Export Excel</Button>
        )}
      </div>

      <Card size="small" style={{ marginBottom: 20, borderRadius: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          {initialTab === 'margin' && (
            <Input
              allowClear
              placeholder="Search Lead ID / Customer"
              value={marginSearch}
              onChange={e => setMarginSearch(e.target.value)}
              style={isMobile ? { flex: '1 1 100%' } : { width: 220 }}
            />
          )}
          <DatePicker.RangePicker
            value={dateRange}
            onChange={v => setDateRange(v || [null, null])}
            style={{ flex: isMobile ? '1 1 100%' : undefined }}
          />
          {initialTab !== 'margin' && (
            <Select
              showSearch optionFilterProp="label"
              allowClear
              placeholder="All Stages"
              options={labelStatuses.map(s => ({ value: String(s._id), label: s.label }))}
              value={filterStage}
              onChange={setFilterStage}
              style={filterStyle({ minWidth: 160 })}
            />
          )}
          <Select
            placeholder="All Products"
            options={Object.entries(PRODUCT_LABELS).map(([v, l]) => ({ value: v, label: l }))}
            value={filterProduct}
            onChange={setFilterProduct}
            allowClear
            style={filterStyle({ width: 150 })}
          />
          <Select
            showSearch
            placeholder="All Banks"
            options={bankOptions}
            value={filterBank}
            onChange={setFilterBank}
            allowClear
            style={filterStyle({ width: 160 })}
            filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
          />
          <Select
            showSearch
            placeholder="All Agencies"
            options={agencyOptions}
            value={filterAgency}
            onChange={setFilterAgency}
            allowClear
            style={filterStyle({ width: 160 })}
            filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
          />
          <Select
            showSearch
            placeholder="All Agents"
            options={agentOptions}
            value={filterAgent}
            onChange={setFilterAgent}
            allowClear
            style={filterStyle({ width: 160 })}
            filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
          />
          <Button icon={<ReloadOutlined />} onClick={resetFilters}>Reset</Button>
        </div>
      </Card>

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        style={{ marginBottom: 0 }}
        items={initialTab === 'margin' ? [
          { key: 'overview', label: 'Overview' },
          { key: 'margin', label: 'Margin Report' },
        ] : [
          { key: 'overview', label: 'Overview' },
          { key: 'performance', label: 'Performance Report' },
        ]}
      />

      {slabNote && (
        <Alert type={slabBonus.failed ? 'warning' : 'info'} showIcon style={{ marginTop: 16, borderRadius: 8 }} title={slabNote} />
      )}

      {activeTab === 'overview' && <>
      <Row gutter={[12, 12]} style={{ marginBottom: 20, marginTop: 16 }}>
        {kpiConfig.map(({ title, value, color, money }) => (
          <Col key={title} xs={12} md={kpiConfig.length > 4 ? 8 : 6} xl={kpiConfig.length > 4 ? 4 : 6}>
            <Card size="small" style={{ borderRadius: 12, borderTop: `3px solid ${color}`, height: '100%' }}>
              <Statistic
                title={<span style={{ fontSize: 11, color: '#64748b' }}>{title}</span>}
                value={value}
                formatter={money ? (v) => aed(v) : undefined}
                valueStyle={{ fontSize: 20, fontWeight: 700, color }}
              />
            </Card>
          </Col>
        ))}
      </Row>

      {initialTab === 'margin' ? (
      <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
        <Col xs={24} lg={12}>
          <Card title="Profit by Agency" size="small" style={{ borderRadius: 12 }}>
            {marginByAgency.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={marginByAgency} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip formatter={v => aed(v)} />
                  <Bar dataKey="profit" radius={[4, 4, 0, 0]} fill="#22c55e" name="Profit" />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div style={{ height: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
                No data
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card title="Profit by Agent" size="small" style={{ borderRadius: 12 }}>
            {marginByAgent.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={marginByAgent} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip formatter={v => aed(v)} />
                  <Bar dataKey="profit" radius={[4, 4, 0, 0]} fill="#7C3AED" name="Profit" />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div style={{ height: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
                No data
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card title="Profit Over Time (12 months)" size="small" style={{ borderRadius: 12 }}>
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={marginByMonth} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip formatter={v => aed(v)} />
                <Line type="monotone" dataKey="profit" stroke="#7C3AED" strokeWidth={2} dot={{ r: 3 }} name="Profit" />
              </LineChart>
            </ResponsiveContainer>
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title="Paid vs Profit Split" size="small" style={{ borderRadius: 12 }}>
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie
                  data={marginSplit}
                  cx="50%" cy="50%"
                  innerRadius={50} outerRadius={78}
                  dataKey="value"
                  label={({ name, percent }) => percent > 0 ? (compactPie ? `${(percent * 100).toFixed(0)}%` : `${name} ${(percent * 100).toFixed(0)}%`) : ''}
                  labelLine={false}
                >
                  {marginSplit.map((m) => <Cell key={m.name} fill={MARGIN_COLORS[m.name]} />)}
                </Pie>
                <Tooltip formatter={v => aed(v)} />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title="Top Banks by Profit" size="small" style={{ borderRadius: 12 }}>
            {topBanksByProfit.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={topBanksByProfit} layout="vertical" margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis type="number" tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={90} />
                  <Tooltip formatter={v => aed(v)} />
                  <Bar dataKey="profit" fill="#7C3AED" radius={[0, 4, 4, 0]} name="Profit" />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div style={{ height: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
                No data
              </div>
            )}
          </Card>
        </Col>
      </Row>
      ) : (
      <Row gutter={[16, 16]} style={{ marginBottom: 20 }}>
        <Col xs={24} lg={12}>
          <Card title="Leads by Stage" size="small" style={{ borderRadius: 12 }}>
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={byStage} margin={{ top: 5, right: 10, left: -20, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                  {byStage.map((_, i) => (
                    <Cell key={i} fill={['#7C3AED', '#0EA5E9', '#22c55e', '#f97316', '#ef4444', '#eab308'][i % 6]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card title="Leads Over Time (12 months)" size="small" style={{ borderRadius: 12 }}>
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={byMonth} margin={{ top: 5, right: 10, left: -20, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Line type="monotone" dataKey="count" stroke="#7C3AED" strokeWidth={2} dot={{ r: 3 }} name="Leads" />
              </LineChart>
            </ResponsiveContainer>
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title="Product Type Split" size="small" style={{ borderRadius: 12 }}>
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie
                  data={byProduct}
                  cx="50%" cy="50%"
                  innerRadius={50} outerRadius={78}
                  dataKey="value"
                  label={({ name, percent }) => percent > 0 ? (compactPie ? `${(percent * 100).toFixed(0)}%` : `${name} ${(percent * 100).toFixed(0)}%`) : ''}
                  labelLine={false}
                >
                  {byProduct.map((_, i) => <Cell key={i} fill={PRODUCT_PIE_COLORS[i]} />)}
                </Pie>
                <Tooltip />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title="Top Banks" size="small" style={{ borderRadius: 12 }}>
            {topBanks.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={topBanks} layout="vertical" margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis type="number" tick={{ fontSize: 11 }} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={90} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#7C3AED" radius={[0, 4, 4, 0]} name="Leads" />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div style={{ height: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
                No data
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title="Leads by Agency" size="small" style={{ borderRadius: 12 }}>
            {leadsByAgency.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={leadsByAgency} layout="vertical" margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis type="number" tick={{ fontSize: 11 }} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={90} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#0EA5E9" radius={[0, 4, 4, 0]} name="Leads" />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div style={{ height: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
                No data
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title="Leads by Agent" size="small" style={{ borderRadius: 12 }}>
            {leadsByAgent.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={leadsByAgent} layout="vertical" margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis type="number" tick={{ fontSize: 11 }} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={90} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#22c55e" radius={[0, 4, 4, 0]} name="Leads" />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div style={{ height: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
                No data
              </div>
            )}
          </Card>
        </Col>
      </Row>
      )}

      </>}

      {activeTab === 'performance' && <>
        <div style={{ margin: '16px 0 16px', color: '#64748b', fontSize: 13 }}>
          {dateRange[0] && dateRange[1]
            ? `Performance Report: ${dateRange[0].format('DD-MM-YYYY')} to ${dateRange[1].format('DD-MM-YYYY')}`
            : 'Performance Report — all time (select date range to filter)'}
        </div>
        <Card size="small" style={{ borderRadius: 12 }}>
          <Table
            rowKey="key"
            size="small"
            loading={loading}
            dataSource={perfData}
            scroll={{ x: 'max-content' }}
            pagination={{ pageSize: 50, showSizeChanger: true, showTotal: t => `${t} rows` }}
            summary={rows => {
              const tot = (k) => rows.reduce((s, r) => s + r[k], 0);
              return (
                <Table.Summary.Row style={{ fontWeight: 700, background: '#f8fafc' }}>
                  <Table.Summary.Cell index={0} colSpan={3}>Total</Table.Summary.Cell>
                  <Table.Summary.Cell index={3}>{tot('newLead')}</Table.Summary.Cell>
                  <Table.Summary.Cell index={4}>{tot('approved')}</Table.Summary.Cell>
                  <Table.Summary.Cell index={5}>{tot('rejected')}</Table.Summary.Cell>
                  <Table.Summary.Cell index={6}>{tot('disbursed')}</Table.Summary.Cell>
                  <Table.Summary.Cell index={7} />
                </Table.Summary.Row>
              );
            }}
            columns={[
              { title: 'Agency', dataIndex: 'agency', sorter: (a, b) => a.agency.localeCompare(b.agency) },
              { title: 'Bank',   dataIndex: 'bank',   sorter: (a, b) => a.bank.localeCompare(b.bank) },
              { title: 'Product', dataIndex: 'product' },
              { title: 'WIP',  dataIndex: 'newLead',  align: 'center', sorter: (a, b) => a.newLead - b.newLead,
                render: v => <span style={{ fontWeight: 600, color: '#f97316' }}>{v}</span> },
              { title: 'Approved',  dataIndex: 'approved',  align: 'center', sorter: (a, b) => a.approved - b.approved,
                render: v => <span style={{ fontWeight: 600, color: '#22c55e' }}>{v}</span> },
              { title: 'Rejected',  dataIndex: 'rejected',  align: 'center', sorter: (a, b) => a.rejected - b.rejected,
                render: v => <span style={{ fontWeight: 600, color: '#ef4444' }}>{v}</span> },
              { title: 'Disbursed', dataIndex: 'disbursed', align: 'center', sorter: (a, b) => a.disbursed - b.disbursed,
                render: v => <span style={{ fontWeight: 600, color: '#a855f7' }}>{v}</span> },
              { title: 'Agent', dataIndex: 'agent' },
            ]}
          />
        </Card>
      </>}

      {activeTab === 'margin' && <>
      <div style={{ margin: '16px 0 16px', color: '#64748b', fontSize: 13 }}>
        {dateRange[0] && dateRange[1]
          ? `Margin Report: ${dateRange[0].format('DD-MM-YYYY')} to ${dateRange[1].format('DD-MM-YYYY')}`
          : 'Margin Report — all time (select date range to filter)'}
      </div>
      <Card size="small" style={{ borderRadius: 12 }}>
        <Table
          rowKey="key"
          size="small"
          loading={loading}
          dataSource={marginTableData}
          scroll={{ x: 'max-content' }}
          pagination={{ defaultPageSize: 50, pageSizeOptions: [10, 20, 50, 100], showSizeChanger: true, showTotal: t => `${t} rows` }}
          summary={() => {
            // Of all rows, not only of the page shown: the slab bonuses are for the whole period.
            const tot = profitTotals(marginTableData);
            return (
              <>
                <Table.Summary.Row style={{ fontWeight: 700, background: '#f8fafc' }}>
                  <Table.Summary.Cell index={0} colSpan={5}>Total</Table.Summary.Cell>
                  <Table.Summary.Cell index={5} align="right">{aed(tot.paid)}</Table.Summary.Cell>
                  <Table.Summary.Cell index={6} align="right">{aed(tot.share)}</Table.Summary.Cell>
                  <Table.Summary.Cell index={7} align="right">{aed(tot.received)}</Table.Summary.Cell>
                  <Table.Summary.Cell index={8} align="right">{aed(tot.profit)}</Table.Summary.Cell>
                </Table.Summary.Row>
                {slabInTable > 0 && (
                  <>
                    <Table.Summary.Row style={{ background: '#f8fafc' }}>
                      <Table.Summary.Cell index={0} colSpan={8}>Slab bonuses paid ({slabTotals.count})</Table.Summary.Cell>
                      <Table.Summary.Cell index={8} align="right">- {aed(slabInTable)}</Table.Summary.Cell>
                    </Table.Summary.Row>
                    <Table.Summary.Row style={{ fontWeight: 700, background: '#f8fafc' }}>
                      <Table.Summary.Cell index={0} colSpan={8}>Profit after slab bonuses</Table.Summary.Cell>
                      <Table.Summary.Cell index={8} align="right">{aed(lessBonuses(tot.profit, slabInTable))}</Table.Summary.Cell>
                    </Table.Summary.Row>
                  </>
                )}
              </>
            );
          }}
          columns={[
            { title: 'Lead ID', dataIndex: 'leadNumber', render: v => <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v || '—'}</span> },
            { title: 'Customer', dataIndex: 'customerName' },
            { title: 'Agent', dataIndex: 'agentName', sorter: (a, b) => a.agentName.localeCompare(b.agentName) },
            { title: 'Agency', dataIndex: 'agencyName', sorter: (a, b) => a.agencyName.localeCompare(b.agencyName) },
            {
              title: 'Paid Date', dataIndex: 'paidDate',
              render: v => v ? dayjs(v).format('DD MMM YYYY') : '—',
              sorter: (a, b) => new Date(a.paidDate) - new Date(b.paidDate),
            },
            { title: 'Paid', dataIndex: 'paid', align: 'right', sorter: (a, b) => a.paid - b.paid, render: v => aed(v) },
            { title: 'Partner Share', dataIndex: 'share', align: 'right', sorter: (a, b) => a.share - b.share, render: v => aed(v) },
            { title: 'Received', dataIndex: 'received', align: 'right', sorter: (a, b) => a.received - b.received, render: v => aed(v) },
            {
              title: 'Profit', dataIndex: 'profit', align: 'right', sorter: (a, b) => a.profit - b.profit,
              render: v => <span style={{ fontWeight: 600, color: v < 0 ? '#ef4444' : '#22c55e' }}>{aed(v)}</span>,
            },
          ]}
        />
      </Card>
      </>}
    </>
  );
}

export default AdminReports;
