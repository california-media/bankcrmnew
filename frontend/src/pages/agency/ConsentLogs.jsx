import { useEffect, useMemo, useRef, useState } from 'react';
import { Typography, Spin, Input, Grid, Pagination } from 'antd';

const { useBreakpoint } = Grid;
import {
  SearchOutlined, ClockCircleOutlined, SendOutlined,
  CheckCircleOutlined, CloseCircleOutlined, MessageOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import api from '../../api/client';
import { productNameOf } from '../../utils/productTypes';

const API_BY_ROLE = { admin: '/leads', agency: '/leads/agency', agent: '/leads/mine', employee: '/leads/assigned' };
const PATH_BY_ROLE = { admin: '/admin/leads', agency: '/agency/leads', agent: '/agent/leads', employee: '/employee/leads' };

const relTime = (date) => {
  const diff = Date.now() - new Date(date);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
};

const avatarBg = (name) => {
  const palette = ['#A78BFA', '#a78bfa', '#60a5fa', '#34d399', '#f472b6', '#fb923c'];
  let h = 0;
  for (const c of (name || '')) h = h * 31 + c.charCodeAt(0);
  return palette[Math.abs(h) % palette.length];
};

const initials = (name) =>
  (name || '?').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();

// Which summary card a consent status label belongs to.
const consentGroup = (label) => {
  if (/confirm/i.test(label || '')) return 'confirmed';
  if (/declin|reject/i.test(label || '')) return 'declined';
  return 'pending';
};

const STATUS_COLOR = {
  blue: '#3b82f6', green: '#22c55e', gold: '#f59e0b', orange: '#f97316',
  red: '#ef4444', cyan: '#06b6d4', purple: '#a855f7', default: '#94a3b8',
};

// Mirrors the approved WhatsApp template "consent_message" (stored on Voycell).
// Display only — the real message is sent by waba.service.js.
const TEMPLATE = `Hello {{first_name}},

Thank you for your interest in [Credit Card / Loan] through MySilah.
To assist you further, we may share your details with the relevant bank and/or its authorised partner to contact you regarding your enquiry.
By replying "YES", you consent to sharing your details and receiving a call regarding your enquiry.`;

const TEMPLATE_FOOTER = 'You can withdraw your consent at any time by replying "STOP"';

function TemplatePreview() {
  const parts = TEMPLATE.split(/(\{\{[^}]+\}\}|\[[^\]]+\])/g);
  return (
    <div>
      <div style={{ fontSize: 13, color: '#1e293b', lineHeight: 1.7, whiteSpace: 'pre-line' }}>
        {parts.map((p, i) =>
          p.startsWith('{{') || p.startsWith('[') ? (
            <span key={i} style={{ color: '#7C3AED', fontWeight: 600 }}>{p}</span>
          ) : (
            <span key={i}>{p}</span>
          )
        )}
      </div>
      <div style={{ fontSize: 11, color: '#64748b', marginTop: 6 }}>{TEMPLATE_FOOTER}</div>
      <div style={{
        marginTop: 10, padding: '6px 0', textAlign: 'center', fontSize: 13, fontWeight: 600,
        color: '#0f172a', border: '1px solid #e2e8f0', borderRadius: 8, background: '#fff',
      }}>
        <MessageOutlined style={{ marginRight: 6 }} />YES
      </div>
    </div>
  );
}

export default function ConsentLogs() {
  const navigate = useNavigate();
  const screens = useBreakpoint();
  const isMobile = !screens.md;
  const { user } = useSelector((s) => s.auth);
  const role = user?.role;
  // Agency Coordinator/Account Access are role 'employee' but need the
  // agency-wide endpoint, not the assigned-only one plain CPV/Sales use.
  const isAgencyScopedEmployee = role === 'employee' && ['coordinator', 'account'].includes(user?.employeeType);
  const apiUrl  = isAgencyScopedEmployee ? '/leads/agency'  : API_BY_ROLE[role]  || '/leads/agency';
  const leadPath = isAgencyScopedEmployee ? '/agency/leads' : PATH_BY_ROLE[role] || '/agency/leads';
  const [leads, setLeads]   = useState([]);
  const [allStatuses, setAllStatuses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [cardFilter, setCardFilter] = useState(null); // null | 'sent' | 'pending' | 'confirmed' | 'declined'
  const listRef = useRef(null);

  useEffect(() => {
    Promise.all([
      api.get(apiUrl),
      api.get('/employee-statuses?statusType=whatsapp_consent'),
    ])
      .then(([leadsRes, statusRes]) => {
        setLeads([...leadsRes.data].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)));
        setAllStatuses(statusRes.data.filter((s) => s.isActive));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [apiUrl]);

  // Summary cards, by each lead's current consent status:
  //   Sent      = every lead that got the consent message (any consent status)
  //   Pending   = no reply yet (still "Sent", manually "Pending", or any other non-final status)
  //   Confirmed = replied YES;  Declined = replied NO / STOP
  const consentCounts = useMemo(() => {
    let sent = 0, pending = 0, confirmed = 0, declined = 0;
    for (const lead of leads) {
      if (!lead.consentStatus) continue;
      sent++;
      const g = consentGroup(lead.consentStatus.label);
      if (g === 'confirmed') confirmed++;
      else if (g === 'declined') declined++;
      else pending++;
    }
    // Reuse the admin-defined label/colour for the final statuses so cards match the badges.
    const confirmedStatus = allStatuses.find((s) => consentGroup(s.label) === 'confirmed');
    const declinedStatus = allStatuses.find((s) => consentGroup(s.label) === 'declined');
    return [
      { _id: 'sent',      label: 'Sent',      color: 'blue',   count: sent,      sub: 'Total consent messages sent' },
      { _id: 'pending',   label: 'Pending',   color: 'orange', count: pending,   sub: 'No reply yet' },
      { _id: 'confirmed', label: confirmedStatus?.label || 'Confirmed', color: confirmedStatus?.color || 'green', count: confirmed, sub: 'Replied YES' },
      { _id: 'declined',  label: declinedStatus?.label || 'Declined',   color: declinedStatus?.color || 'red',   count: declined,  sub: 'Replied NO / STOP' },
    ];
  }, [leads, allStatuses]);

  // Flatten all consentStatusHistory entries across all leads into a single feed.
  // With a card filter on, show one row per lead (its latest entry) whose current
  // status is in that card, so the row count matches the card number.
  const feed = useMemo(() => {
    const q = search.trim().toLowerCase();
    const perLead = leads.map((lead) => {
      const history = (lead.consentStatusHistory || []).map((h) => ({ ...h, lead }));
      // Older leads got their status set automatically (lead created / customer replied on
      // WhatsApp) without a log entry. Show the current status so they still appear here.
      const last = history.reduce((a, b) => (new Date(b.changedAt) >= new Date(a.changedAt) ? b : a), history[0]);
      const cs = lead.consentStatus;
      if (cs && (!last || String(last.consentStatus?._id || last.consentStatus) !== String(cs._id))) {
        // "Sent" is set when the lead is created; other statuses come later.
        const at = /sent/i.test(cs.label || '') ? lead.createdAt : lead.updatedAt;
        history.push({ consentStatus: cs, changedAt: at, lead });
      }
      return history;
    });
    const entries = cardFilter
      ? perLead
          .filter((h) => {
            const cs = h[0]?.lead.consentStatus;
            return cs && (cardFilter === 'sent' || consentGroup(cs.label) === cardFilter);
          })
          .map((h) => h.reduce((a, b) => (new Date(b.changedAt) >= new Date(a.changedAt) ? b : a)))
      : perLead.flat();
    entries.sort((a, b) => new Date(b.changedAt) - new Date(a.changedAt));
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.lead.customerName?.toLowerCase().includes(q) ||
        (e.lead.phone || '').includes(q) ||
        e.lead.bank?.name?.toLowerCase().includes(q)
    );
  }, [leads, search, cardFilter]);

  const iconForLabel = (label = '') => {
    const l = label.toLowerCase();
    if (l.includes('approv')) return <CheckCircleOutlined />;
    if (l.includes('declin') || l.includes('reject')) return <CloseCircleOutlined />;
    if (l.includes('sent') && !l.includes('pending')) return <SendOutlined />;
    if (l.includes('pending') || l.includes('send') || l === 'no status') return <ClockCircleOutlined />;
    return <MessageOutlined />;
  };

  return (
    <div>

    {/* Consent status counts */}
    {!loading && (
      <div style={{ display: 'flex', gap: 14, marginBottom: 20, flexWrap: 'wrap' }}>
        {consentCounts.map((cs) => {
          const hex = STATUS_COLOR[cs.color] || STATUS_COLOR.default;
          const active = cardFilter === cs._id;
          const restShadow = active ? `0 0 0 2px ${hex}, 0 4px 16px ${hex}30` : '0 4px 16px rgba(15,23,42,0.08)';
          const toggle = () => { setCardFilter(active ? null : cs._id); setPage(1); listRef.current?.scrollTo({ top: 0 }); };
          return (
            <div
              key={cs._id}
              role="button"
              tabIndex={0}
              aria-pressed={active}
              title={active ? 'Click to show all' : `Show ${cs.label.toLowerCase()} only`}
              onClick={toggle}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
              style={{
                flex: '1 1 150px', minWidth: 140, maxWidth: isMobile ? undefined : 320,
                borderRadius: 14, border: '1px solid #edf0f7', borderTop: `3px solid ${hex}`,
                background: active
                  ? `linear-gradient(170deg, ${hex}26 0%, #ffffff 55%, #f8faff 100%)`
                  : `linear-gradient(170deg, ${hex}12 0%, #ffffff 45%, #f8faff 100%)`,
                boxShadow: restShadow, padding: '16px 18px',
                transition: 'box-shadow 0.2s, transform 0.2s', cursor: 'pointer', outline: 'none',
              }}
              onMouseEnter={e => { e.currentTarget.style.boxShadow = active ? restShadow : `0 8px 24px ${hex}28`; e.currentTarget.style.transform = 'translateY(-2px)'; }}
              onMouseLeave={e => { e.currentTarget.style.boxShadow = restShadow; e.currentTarget.style.transform = 'translateY(0)'; }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8' }}>{cs.label}</div>
                <div style={{ width: 32, height: 32, borderRadius: 8, background: `${hex}18`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: hex, fontSize: 15 }}>
                  {iconForLabel(cs.label)}
                </div>
              </div>
              <div style={{ fontSize: 26, fontWeight: 700, color: '#1e293b', lineHeight: 1 }}>{cs.count}</div>
              <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 6 }}>{cs.sub}</div>
            </div>
          );
        })}
      </div>
    )}

    <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 16, height: isMobile ? 'auto' : 'calc(100vh - 220px)', minHeight: 400 }}>

      {/* LEFT — activity feed */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <div style={{ marginBottom: 10 }}>
          <Typography.Title level={4} style={{ margin: 0, fontWeight: 600 }}>
            WhatsApp Consent Log
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {cardFilter ? (
              <>
                Showing <strong>{consentCounts.find((c) => c._id === cardFilter)?.label}</strong> leads only ·{' '}
                <a onClick={() => { setCardFilter(null); setPage(1); }} style={{ color: '#7C3AED' }}>Show all</a>
              </>
            ) : 'Live thread of WhatsApp authorizations across all leads'}
          </Typography.Text>
        </div>

        <Input
          allowClear
          prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
          placeholder="Search name, phone, bank…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          style={{ marginBottom: 10 }}
        />

        <div ref={listRef} style={{
          flex: 1, overflowY: 'auto', borderRadius: 12,
          border: '1px solid #e2e8f0', background: '#fff',
          maxHeight: isMobile ? '60vh' : undefined,
        }}>
          {loading ? (
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 200 }}>
              <Spin />
            </div>
          ) : feed.length === 0 ? (
            <div style={{ textAlign: 'center', color: '#94a3b8', padding: '40px 0', fontSize: 13 }}>
              No consent logs found
            </div>
          ) : (
            feed.slice((page - 1) * pageSize, page * pageSize).map((entry, i) => {
              const idx = (page - 1) * pageSize + i;
              const lead = entry.lead;
              const cs = entry.consentStatus;
              const productLabel = productNameOf(lead);
              const bankName = lead.bank?.name || '';
              const csColor = cs ? (STATUS_COLOR[cs.color] || '#94a3b8') : '#94a3b8';
              const csLabel = cs ? cs.label.toUpperCase() : 'CLEARED';

              return (
                <div
                  key={`${lead._id}-${idx}`}
                  onClick={() => navigate(`${leadPath}/${lead._id}`)}
                  style={{
                    padding: '12px 16px',
                    borderBottom: '1px solid #f1f5f9',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    cursor: 'pointer',
                    transition: 'background 0.12s',
                  }}
                  onMouseEnter={(e) => e.currentTarget.style.background = '#f8fafc'}
                  onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                >
                  {/* Avatar */}
                  <div style={{
                    width: 36, height: 36, borderRadius: '50%', flexShrink: 0,
                    background: avatarBg(lead.customerName),
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: '#fff', fontSize: 12, fontWeight: 700,
                  }}>
                    {initials(lead.customerName)}
                  </div>

                  {/* Info */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, color: '#0f172a' }}>
                      {lead.customerName}
                    </div>
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {lead.phone}
                      {productLabel && <span> · {productLabel}</span>}
                      {bankName && <span> · {bankName}</span>}
                    </div>
                    {entry.changedBy && role !== 'agent' && role !== 'employee' && (
                      <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 1 }}>
                        by {entry.changedBy.name || entry.changedBy.email}
                      </div>
                    )}
                  </div>

                  {/* Consent status badge */}
                  <span style={{
                    fontSize: 10, fontWeight: 700, padding: '3px 10px',
                    borderRadius: 999,
                    border: `1.5px solid ${csColor}`,
                    color: csColor,
                    background: cs ? `${csColor}14` : '#f1f5f9',
                    whiteSpace: 'nowrap', flexShrink: 0,
                  }}>
                    {csLabel}
                  </span>

                  {/* Time */}
                  <span style={{ fontSize: 11, color: '#94a3b8', flexShrink: 0, minWidth: 52, textAlign: 'right' }}>
                    {relTime(entry.changedAt)}
                  </span>
                </div>
              );
            })
          )}
        </div>

        {!loading && feed.length > 0 && (
          <Pagination
            style={{ marginTop: 10, flexShrink: 0, alignSelf: 'flex-end' }}
            size="small"
            current={page}
            pageSize={pageSize}
            total={feed.length}
            showSizeChanger
            pageSizeOptions={[10, 20, 50, 100]}
            showTotal={(total, [from, to]) => `${from}-${to} of ${total}`}
            onChange={(p, size) => {
              if (size !== pageSize) { setPageSize(size); setPage(1); } else setPage(p);
              listRef.current?.scrollTo({ top: 0 });
            }}
          />
        )}
      </div>

      {/* RIGHT — template panel */}
      <div style={{ width: isMobile ? '100%' : 300, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>

        <div style={{
          borderRadius: 12, border: '1px solid #e2e8f0', background: '#fff',
          padding: '16px 18px',
        }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 2 }}>
            WhatsApp · Template
          </div>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a', marginBottom: 10 }}>
            Default consent template
          </div>
          <div style={{ background: '#f8fafc', borderRadius: 8, padding: '12px 14px', border: '1px solid #e2e8f0', marginBottom: 14 }}>
            <TemplatePreview />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[
              { label: 'Compliance',        value: 'UAE CBUAE 2024-12' },
            ].map(({ label, value }) => (
              <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                <span style={{ color: '#64748b' }}>{label}</span>
                <span style={{ fontWeight: 600, color: '#0f172a' }}>{value}</span>
              </div>
            ))}
          </div>
        </div>

        <div style={{
          borderRadius: 12, border: '1px solid #e2e8f0', background: '#fff',
          padding: '14px 16px',
        }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a', marginBottom: 10 }}>
            Consent Status Legend
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 11, color: '#64748b' }}>
              Status labels are defined under <strong>Lead Status</strong> settings (whatsapp_consent type).
              Use the Consent column in Lead Queue to set each lead's status after sending the WhatsApp link.
            </div>
          </div>
        </div>
      </div>
    </div>
    </div>
  );
}
