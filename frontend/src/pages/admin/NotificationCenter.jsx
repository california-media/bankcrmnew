// frontend/src/pages/admin/NotificationCenter.jsx
// Super admin: send a manual notification (bell + app Updates + push) to everyone,
// all agents, all agencies or hand-picked people, with optional filters.
// API: /api/admin/broadcasts (GET /options, GET /people?q=, POST /preview, POST /, GET /).
import { useEffect, useRef, useState } from 'react';
import {
  Card, Form, Input, Radio, Select, Checkbox, InputNumber, DatePicker, Row, Col,
  Alert, Button, Popconfirm, Table, Tooltip, Typography, message,
} from 'antd';
import { SendOutlined, LoadingOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import api from '../../api/client';

const { Title, Text } = Typography;
const { RangePicker } = DatePicker;

const errMsg = (err, fallback) => err.response?.data?.message || fallback;
const listOf = (data, key) => (Array.isArray(data) ? data : data?.[key] || data?.items || []);
const plural = (n, one, many) => `${Number(n || 0).toLocaleString()} ${n === 1 ? one : many}`;
const fmtDay = (d) => (d ? dayjs(d).format('DD MMM YYYY') : '');
const shortList = (arr) => (arr.length > 2 ? `${arr.slice(0, 2).join(', ')} +${arr.length - 2}` : arr.join(', '));

const DEFAULT_AGENT = {
  agencyIds: [],
  superAgent: 'any', superAgentId: null,
  activity: 'any', inactiveDays: 30,
  joinedFrom: null, joinedTo: null,
  bankDetails: 'any',
  uaepass: 'any',
  nationalities: [],
  owesClawback: false,
};
const DEFAULT_AGENCY = { commissionModel: 'any', locations: [], walletInMinus: false };
const INITIAL = {
  target: 'everyone',
  selected: [], // [{ value, label }] so picked names stay visible
  agent: DEFAULT_AGENT,
  agency: DEFAULT_AGENCY,
  staffTypes: [],
  hasApp: 'any',
};

const TARGET_OPTIONS = [
  { value: 'everyone', label: 'Everyone (agents + agencies)' },
  { value: 'agents',   label: 'All agents' },
  { value: 'agencies', label: 'All agencies' },
  { value: 'selected', label: 'Selected people' },
];
const SUPER_AGENT_OPTIONS = [
  { value: 'any',          label: 'Any' },
  { value: 'only',         label: 'Super agents only' },
  { value: 'small_agency', label: 'Small agencies only' },
  { value: 'under',        label: 'Agents under a super agent or small agency' },
];
const ACTIVITY_OPTIONS = [
  { value: 'any',           label: 'Any' },
  { value: 'no_leads',      label: 'No leads yet' },
  { value: 'inactive_days', label: 'No lead in the last N days' },
];
const BANK_OPTIONS = [
  { value: 'any',       label: 'Any' },
  { value: 'not_added', label: 'Not added' },
  { value: 'pending',   label: 'Pending' },
  { value: 'rejected',  label: 'Rejected' },
  { value: 'approved',  label: 'Approved' },
];
const UAEPASS_OPTIONS = [
  { value: 'any', label: 'Any' },
  { value: 'yes', label: 'Verified' },
  { value: 'no',  label: 'Not verified' },
];
const COMMISSION_OPTIONS = [
  { value: 'any',       label: 'Any' },
  { value: 'wholesale', label: 'Wholesale' },
  { value: 'referral',  label: 'Referral' },
];
const STAFF_OPTIONS = [
  { value: 'coordinator', label: 'Coordinator' },
  { value: 'cpv',         label: 'CPV' },
  { value: 'sales',       label: 'Sales' },
  { value: 'account',     label: 'Account Access' },
];
const HAS_APP_OPTIONS = [
  { value: 'any', label: 'Anyone' },
  { value: 'yes', label: 'Only people with the app' },
  { value: 'no',  label: 'Only people without the app' },
];
const ROLE_LABEL = { agent: 'Agent', agency: 'Agency' };
const labelOf = (opts, v) => opts.find((o) => o.value === v)?.label || v;

const withAgents   = (target) => target === 'everyone' || target === 'agents';
const withAgencies = (target) => target === 'everyone' || target === 'agencies';

// The full audience object the backend expects (every key, defaults for panels that do not apply).
function buildAudience(d) {
  const agent = withAgents(d.target)
    ? {
      ...d.agent,
      superAgentId: d.agent.superAgent === 'under' ? d.agent.superAgentId || null : null,
      inactiveDays: d.agent.inactiveDays ?? DEFAULT_AGENT.inactiveDays,
    }
    : { ...DEFAULT_AGENT };
  return {
    target: d.target,
    selectedIds: d.target === 'selected' ? d.selected.map((p) => p.value) : [],
    agent,
    agency: withAgencies(d.target) ? { ...d.agency } : { ...DEFAULT_AGENCY },
    // Staff come from recipient agencies: "All agents" has none, so it sends no staff.
    staffTypes: d.target === 'agents' ? [] : [...d.staffTypes],
    hasApp: d.hasApp,
  };
}

// Why the audience cannot be counted yet (null when it is complete).
function missingReason(d) {
  if (d.target === 'selected' && !d.selected.length) return 'Pick at least one person.';
  if (withAgents(d.target)) {
    if (d.agent.superAgent === 'under' && !d.agent.superAgentId) return 'Pick the super agent or small agency.';
    if (d.agent.activity === 'inactive_days' && !d.agent.inactiveDays) return 'Enter the number of days.';
  }
  return null;
}

// Short human summary of a stored audience for the history table.
function summarize(a, names) {
  if (!a || typeof a !== 'object') return '—';
  const n = a.selectedIds?.length || 0;
  const parts = [a.target === 'selected' ? `${plural(n, 'selected person', 'selected people')}` : labelOf(TARGET_OPTIONS, a.target).replace(' (agents + agencies)', '')];
  const ag = a.agent || {};
  if (withAgents(a.target)) {
    if (ag.agencyIds?.length) parts.push(`Agency: ${shortList(ag.agencyIds.map((id) => names.agencies[id] || 'unknown'))}`);
    if (ag.superAgent === 'only') parts.push('Super agents only');
    if (ag.superAgent === 'small_agency') parts.push('Small agencies only');
    if (ag.superAgent === 'under') parts.push(`Under ${names.superAgents[ag.superAgentId] || 'a super agent or small agency'}`);
    if (ag.activity === 'no_leads') parts.push('No leads yet');
    if (ag.activity === 'inactive_days') parts.push(`No lead in ${ag.inactiveDays} days`);
    if (ag.joinedFrom && ag.joinedTo) parts.push(`Joined ${fmtDay(ag.joinedFrom)} – ${fmtDay(ag.joinedTo)}`);
    else if (ag.joinedFrom) parts.push(`Joined from ${fmtDay(ag.joinedFrom)}`);
    else if (ag.joinedTo) parts.push(`Joined until ${fmtDay(ag.joinedTo)}`);
    if (ag.bankDetails && ag.bankDetails !== 'any') parts.push(`Bank details: ${String(labelOf(BANK_OPTIONS, ag.bankDetails)).toLowerCase()}`);
    if (ag.uaepass === 'yes') parts.push('UAE PASS verified');
    if (ag.uaepass === 'no') parts.push('UAE PASS not verified');
    if (ag.nationalities?.length) parts.push(`Nationality: ${shortList(ag.nationalities)}`);
    if (ag.owesClawback) parts.push('Owes clawback');
  }
  const cy = a.agency || {};
  if (withAgencies(a.target)) {
    if (cy.commissionModel && cy.commissionModel !== 'any') parts.push(`${labelOf(COMMISSION_OPTIONS, cy.commissionModel)} agencies`);
    if (cy.locations?.length) parts.push(`Location: ${shortList(cy.locations)}`);
    if (cy.walletInMinus) parts.push('Wallet in minus');
  }
  if (a.staffTypes?.length) parts.push(`+ staff: ${a.staffTypes.map((s) => labelOf(STAFF_OPTIONS, s)).join(', ')}`);
  if (a.hasApp === 'yes') parts.push('Has the app');
  if (a.hasApp === 'no') parts.push('No app');
  return parts.join(' · ');
}

const loadHistory = () => api.get('/admin/broadcasts').then(({ data }) => listOf(data, 'broadcasts'));
const panelStyle = { background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px 0', marginBottom: 16 };
const itemStyle = { marginBottom: 12 };

function PanelHead({ title, hint }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ fontWeight: 600, color: '#0f172a' }}>{title}</div>
      <Text type="secondary" style={{ fontSize: 12 }}>{hint}</Text>
    </div>
  );
}

export default function NotificationCenter() {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState(INITIAL);
  const [options, setOptions] = useState({ agencies: [], superAgents: [], nationalities: [], locations: [] });

  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState('');
  const previewSeq = useRef(0);
  const previewTimer = useRef(null);
  const lastKey = useRef('');

  const [peopleOpts, setPeopleOpts] = useState([]);
  const [peopleQuery, setPeopleQuery] = useState('');
  const [peopleLoading, setPeopleLoading] = useState(false);
  const peopleSeq = useRef(0);
  const peopleTimer = useRef(null);

  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [sending, setSending] = useState(false);

  const runPreview = async (audience, mine) => {
    try {
      const { data } = await api.post('/admin/broadcasts/preview', { audience });
      if (mine !== previewSeq.current) return;
      setPreview(data);
      setPreviewError('');
    } catch (err) {
      if (mine !== previewSeq.current) return;
      setPreview(null);
      setPreviewError(errMsg(err, 'Could not count the recipients'));
    } finally {
      if (mine === previewSeq.current) setPreviewLoading(false);
    }
  };

  useEffect(() => {
    let alive = true;
    const audience = buildAudience(INITIAL);
    lastKey.current = JSON.stringify(audience);
    runPreview(audience, ++previewSeq.current);
    api.get('/admin/broadcasts/options')
      .then(({ data }) => {
        if (!alive) return;
        setOptions({
          agencies: data?.agencies || [],
          superAgents: data?.superAgents || [],
          nationalities: data?.nationalities || [],
          locations: data?.locations || [],
        });
      })
      .catch((err) => { if (alive) message.error(errMsg(err, 'Failed to load the filter lists')); });
    loadHistory()
      .then((rows) => { if (alive) setHistory(rows); })
      .catch(() => { if (alive) message.error('Failed to load sent notifications'); })
      .finally(() => { if (alive) setHistoryLoading(false); });
    const timers = { preview: previewTimer, people: peopleTimer };
    return () => {
      alive = false;
      clearTimeout(timers.preview.current);
      clearTimeout(timers.people.current);
    };
  }, []);

  const refreshHistory = () => {
    setHistoryLoading(true);
    loadHistory()
      .then(setHistory)
      .catch(() => message.error('Failed to load sent notifications'))
      .finally(() => setHistoryLoading(false));
  };

  // Debounced live count; stale responses are dropped by the sequence counter.
  const schedulePreview = (next) => {
    const reason = missingReason(next);
    const key = reason ? '' : JSON.stringify(buildAudience(next));
    if (key && key === lastKey.current) return;
    lastKey.current = key;
    clearTimeout(previewTimer.current);
    const mine = ++previewSeq.current;
    if (reason) {
      setPreview(null);
      setPreviewError('');
      setPreviewLoading(false);
      return;
    }
    setPreviewLoading(true);
    previewTimer.current = setTimeout(() => runPreview(JSON.parse(key), mine), 400);
  };

  const change = (patch) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    schedulePreview(next);
  };
  const changeAgent = (patch) => change({ agent: { ...draft.agent, ...patch } });
  const changeAgency = (patch) => change({ agency: { ...draft.agency, ...patch } });

  const searchPeople = (text) => {
    clearTimeout(peopleTimer.current);
    const q = (text || '').trim();
    const mine = ++peopleSeq.current;
    setPeopleQuery(q);
    if (q.length < 2) {
      setPeopleOpts([]);
      setPeopleLoading(false);
      return;
    }
    setPeopleLoading(true);
    peopleTimer.current = setTimeout(async () => {
      try {
        const { data } = await api.get('/admin/broadcasts/people', { params: { q } });
        if (mine !== peopleSeq.current) return;
        setPeopleOpts(listOf(data, 'people').map((p) => ({
          value: String(p._id),
          label: [p.name || '(no name)', p.email, ROLE_LABEL[p.role] || p.role].filter(Boolean).join(' · '),
        })));
      } catch {
        if (mine === peopleSeq.current) setPeopleOpts([]);
      } finally {
        if (mine === peopleSeq.current) setPeopleLoading(false);
      }
    }, 300);
  };

  const reason = missingReason(draft);
  const count = preview?.count ?? 0;
  const canSend = !!title.trim() && !!body.trim() && !reason && !previewLoading && !previewError && count > 0 && !sending;

  const send = async () => {
    setSending(true);
    try {
      const { data } = await api.post('/admin/broadcasts', {
        title: title.trim(),
        body: body.trim(),
        audience: buildAudience(draft),
      });
      message.success(`Sent to ${plural(data?.broadcast?.recipientCount ?? count, 'person', 'people')}`);
      setTitle('');
      setBody('');
      refreshHistory();
    } catch (err) {
      message.error(errMsg(err, 'Send failed'));
    } finally {
      setSending(false);
    }
  };

  const agencyOpts = options.agencies.map((a) => ({ value: String(a._id), label: a.name || '(no name)' }));
  const superAgentOpts = options.superAgents.map((a) => ({ value: String(a._id), label: `${a.name || '(no name)'}${a.isSmallAgency ? ' (Small Agency)' : ''}` }));
  const nationalityOpts = options.nationalities.map((n) => ({ value: n, label: n }));
  const locationOpts = options.locations.map((n) => ({ value: n, label: n }));
  const names = {
    agencies: Object.fromEntries(agencyOpts.map((o) => [o.value, o.label])),
    superAgents: Object.fromEntries(superAgentOpts.map((o) => [o.value, o.label])),
  };
  const multi = { mode: 'multiple', allowClear: true, maxTagCount: 'responsive', showSearch: { optionFilterProp: 'label' }, style: { width: '100%' } };

  let countBox;
  if (reason) countBox = <Alert type="warning" showIcon title={reason} />;
  else if (previewLoading) countBox = <Alert type="info" showIcon icon={<LoadingOutlined />} title="Counting recipients…" />;
  else if (previewError) countBox = <Alert type="error" showIcon title={previewError} />;
  else if (preview) {
    countBox = (
      <Alert
        type={count > 0 ? 'info' : 'warning'}
        showIcon
        title={count > 0
          ? `Goes to ${plural(count, 'person', 'people')}: ${plural(preview.agents, 'agent', 'agents')}, ${plural(preview.agencies, 'agency', 'agencies')}, ${plural(preview.staff, 'staff', 'staff')} · ${Number(preview.withApp || 0).toLocaleString()} ${preview.withApp === 1 ? 'has' : 'have'} the app`
          : 'Goes to 0 people. Change the filters to reach someone.'}
      />
    );
  }

  let peopleEmpty = 'Type at least 2 letters';
  if (peopleLoading) peopleEmpty = <span><LoadingOutlined style={{ marginRight: 8 }} />Searching…</span>;
  else if (peopleQuery.length >= 2) peopleEmpty = 'No one found';

  const columns = [
    {
      title: 'Sent', dataIndex: 'createdAt', key: 'createdAt', width: 150,
      render: (v) => (v ? dayjs(v).format('DD MMM YYYY, HH:mm') : '—'),
    },
    { title: 'Title', dataIndex: 'title', key: 'title', width: 180 },
    {
      title: 'Message', dataIndex: 'body', key: 'body', width: 280, ellipsis: { showTitle: false },
      render: (v) => <Tooltip placement="topLeft" title={v}>{v}</Tooltip>,
    },
    {
      title: 'Audience', dataIndex: 'audience', key: 'audience', width: 280, ellipsis: { showTitle: false },
      render: (a) => {
        const s = summarize(a, names);
        return <Tooltip placement="topLeft" title={s}>{s}</Tooltip>;
      },
    },
    {
      title: 'Recipients', dataIndex: 'recipientCount', key: 'recipientCount', width: 100, align: 'right',
      render: (v) => Number(v || 0).toLocaleString(),
    },
    {
      title: 'Sent by', dataIndex: 'sentBy', key: 'sentBy', width: 160,
      render: (u) => u?.name || u?.email || '—',
    },
  ];

  return (
    <div>
      <Title level={4} style={{ margin: '0 0 20px' }}>Notification Center</Title>

      <Card size="small" title="New notification" style={{ borderRadius: 12, marginBottom: 20, maxWidth: 900 }}>
        <Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 12 }}>
          Shows in the website bell, the app's Updates list, and as a push on phones with the app.
        </Text>
        <Form layout="vertical" component="div">
          <Form.Item label="Title" style={itemStyle} required>
            <Input maxLength={80} showCount value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. New card offer this week" />
          </Form.Item>
          <Form.Item label="Message" style={itemStyle} required>
            <Input.TextArea maxLength={500} showCount rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What should people know?" />
          </Form.Item>

          <Form.Item label="Send to" style={{ marginBottom: 16 }}>
            <Radio.Group value={draft.target} options={TARGET_OPTIONS} onChange={(e) => change({ target: e.target.value })} />
          </Form.Item>

          {draft.target === 'selected' && (
            <Form.Item label="People" style={{ marginBottom: 16 }} extra="Search agents and agencies by name, email or phone.">
              <Select
                mode="multiple"
                labelInValue
                allowClear
                value={draft.selected}
                options={peopleOpts}
                showSearch={{ filterOption: false, onSearch: searchPeople }}
                notFoundContent={peopleEmpty}
                onChange={(vals) => change({ selected: (vals || []).map((v) => ({ value: v.value, label: v.label })) })}
                placeholder="Type a name, email or phone"
                style={{ width: '100%' }}
              />
            </Form.Item>
          )}

          {withAgents(draft.target) && (
            <div style={panelStyle}>
              <PanelHead title="Agent filters" hint="All optional. Leave them as they are to include every agent." />
              <Row gutter={12}>
                <Col xs={24} md={12}>
                  <Form.Item label="Agency" style={itemStyle}>
                    <Select {...multi} value={draft.agent.agencyIds} options={agencyOpts} placeholder="Any agency"
                      onChange={(v) => changeAgent({ agencyIds: v || [] })} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Super agents and small agencies" style={itemStyle}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <Select value={draft.agent.superAgent} options={SUPER_AGENT_OPTIONS}
                        onChange={(v) => changeAgent({ superAgent: v })} />
                      {draft.agent.superAgent === 'under' && (
                        <Select value={draft.agent.superAgentId || undefined} options={superAgentOpts} placeholder="Pick a super agent or small agency"
                          showSearch={{ optionFilterProp: 'label' }} onChange={(v) => changeAgent({ superAgentId: v || null })} />
                      )}
                    </div>
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Activity" style={itemStyle}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <Select value={draft.agent.activity} options={ACTIVITY_OPTIONS}
                        onChange={(v) => changeAgent({ activity: v })} />
                      {draft.agent.activity === 'inactive_days' && (
                        <InputNumber min={1} max={3650} precision={0} suffix="days" value={draft.agent.inactiveDays}
                          onChange={(v) => changeAgent({ inactiveDays: v })} style={{ width: '100%' }} />
                      )}
                    </div>
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Joined between" style={itemStyle}>
                    <RangePicker
                      style={{ width: '100%' }}
                      format="DD MMM YYYY"
                      value={draft.agent.joinedFrom && draft.agent.joinedTo ? [dayjs(draft.agent.joinedFrom), dayjs(draft.agent.joinedTo)] : null}
                      onChange={(vals) => changeAgent({
                        joinedFrom: vals?.[0] ? vals[0].format('YYYY-MM-DD') : null,
                        joinedTo: vals?.[1] ? vals[1].format('YYYY-MM-DD') : null,
                      })}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Bank details" style={itemStyle}>
                    <Select value={draft.agent.bankDetails} options={BANK_OPTIONS} onChange={(v) => changeAgent({ bankDetails: v })} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="UAE PASS" style={itemStyle}>
                    <Select value={draft.agent.uaepass} options={UAEPASS_OPTIONS} onChange={(v) => changeAgent({ uaepass: v })} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Nationality" style={itemStyle}>
                    <Select {...multi} value={draft.agent.nationalities} options={nationalityOpts} placeholder="Any nationality"
                      onChange={(v) => changeAgent({ nationalities: v || [] })} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Clawback" style={itemStyle}>
                    <Checkbox checked={draft.agent.owesClawback} onChange={(e) => changeAgent({ owesClawback: e.target.checked })}>
                      Owes a clawback
                    </Checkbox>
                  </Form.Item>
                </Col>
              </Row>
            </div>
          )}

          {withAgencies(draft.target) && (
            <div style={panelStyle}>
              <PanelHead title="Agency filters" hint="All optional. Leave them as they are to include every agency." />
              <Row gutter={12}>
                <Col xs={24} md={12}>
                  <Form.Item label="Commission model" style={itemStyle}>
                    <Select value={draft.agency.commissionModel} options={COMMISSION_OPTIONS}
                      onChange={(v) => changeAgency({ commissionModel: v })} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Location" style={itemStyle}>
                    <Select {...multi} value={draft.agency.locations} options={locationOpts} placeholder="Any location"
                      onChange={(v) => changeAgency({ locations: v || [] })} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Wallet" style={itemStyle}>
                    <Checkbox checked={draft.agency.walletInMinus} onChange={(e) => changeAgency({ walletInMinus: e.target.checked })}>
                      Wallet in minus
                    </Checkbox>
                  </Form.Item>
                </Col>
              </Row>
            </div>
          )}

          <Row gutter={12}>
            {draft.target !== 'agents' && (
            <Col xs={24} md={12}>
              <Form.Item label="Also send to agency staff" style={itemStyle} extra="Staff of every agency that gets this message.">
                <Checkbox.Group value={draft.staffTypes} options={STAFF_OPTIONS} onChange={(v) => change({ staffTypes: v })} />
              </Form.Item>
            </Col>
            )}
            <Col xs={24} md={12}>
              <Form.Item label="Has the app" style={itemStyle}>
                <Select value={draft.hasApp} options={HAS_APP_OPTIONS} onChange={(v) => change({ hasApp: v })} />
              </Form.Item>
            </Col>
          </Row>
        </Form>

        <div style={{ marginBottom: 12 }}>{countBox}</div>

        <Popconfirm
          title={`Send to ${plural(count, 'person', 'people')}?`}
          description="This cannot be undone."
          okText="Send"
          cancelText="Cancel"
          disabled={!canSend}
          onConfirm={send}
        >
          <Button type="primary" icon={<SendOutlined />} disabled={!canSend} loading={sending}>Send</Button>
        </Popconfirm>
      </Card>

      <Card size="small" title="Sent notifications" style={{ borderRadius: 12 }}>
        <Table
          size="small"
          rowKey="_id"
          loading={historyLoading}
          dataSource={history}
          columns={columns}
          pagination={{ pageSize: 10 }}
          locale={{ emptyText: 'Nothing sent yet' }}
          scroll={{ x: 'max-content' }}
        />
      </Card>
    </div>
  );
}
