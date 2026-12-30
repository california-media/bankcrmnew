import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Grid, Input, Modal, Spin, Tag } from 'antd';
import {
  AppstoreOutlined, ApartmentOutlined, AuditOutlined, BarChartOutlined, BellOutlined, CustomerServiceOutlined,
  DashboardOutlined, DollarOutlined, FileAddOutlined, FileProtectOutlined, FolderOutlined, RightOutlined,
  SearchOutlined, SettingOutlined, UnorderedListOutlined, UserOutlined, CreditCardOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import api from '../api/client';
import { PRODUCT_TABS, accountGroupOf, loanGroupOf } from '../utils/productTabs';
import { isClawedBack } from '../utils/leadClawback';
import ClawedBackTag from '../utils/clawedBackTag';
import {
  MAX_QUERY, QUICK_LINK_COUNT, agentSearchPages, highlightRanges, indexLeads, indexPages, indexProducts,
  searchIndex, searchWords,
} from '../utils/globalSearch';

// Agent global search (same as the mobile app's): one box for the agent's own leads, the products and the
// portal's pages. Leads (GET /leads/mine) load each time the box opens, the three product lists once per
// session; typing calls no API. Opens from the header, with Ctrl/⌘ K, or with "/" outside a text field.

/** Rows per group before "Show all". */
const LIMITS = { leads: 5, products: 6, pages: 6 };
/** Examples under "Try": real product types and pages, never invented client names or lead numbers. */
const TRY = ['Credit card', 'Car loan', 'Mortgage', 'Approved', 'Payouts', 'Support'];

const TONES = {
  leads:    { bg: '#eff6ff', fg: '#2563eb' },
  products: { bg: '#f3e8ff', fg: '#7C3AED' },
  pages:    { bg: '#ecfeff', fg: '#0e7490' },
};

const PAGE_ICONS = {
  new: <FileAddOutlined />, leads: <UnorderedListOutlined />, products: <AppstoreOutlined />, payouts: <DollarOutlined />,
  reports: <BarChartOutlined />, support: <CustomerServiceOutlined />, dashboard: <DashboardOutlined />,
  subAgents: <ApartmentOutlined />, subAgentLeads: <AuditOutlined />, agentAmounts: <DollarOutlined />, notifications: <BellOutlined />,
  profile: <SettingOutlined />, resources: <FolderOutlined />, terms: <FileProtectOutlined />,
};

// Same labels and colours as My Leads.
const STATUS = {
  draft: { label: 'Draft', color: 'default' },
  submitted: { label: 'Submitted', color: 'blue' },
  under_review: { label: 'Under Review', color: 'gold' },
  assigned: { label: 'Assigned', color: 'cyan' },
  approved: { label: 'Approved', color: 'green' },
  rejected: { label: 'Rejected', color: 'red' },
  disbursed: { label: 'Disbursed', color: 'purple' },
};

const TYPE_LABEL = { credit_card: 'Credit Card', loan: 'Loan', account: 'Account' };
const leadProductLabel = (l) => {
  if (l.productType === 'credit_card' && l.cardProduct) return l.cardProduct.name || 'Credit Card';
  if (l.productType === 'loan' && l.loanProduct) return l.loanProduct.name || 'Loan';
  if (l.productType === 'account' && l.accountProduct) return l.accountProduct.name || 'Account';
  return TYPE_LABEL[l.productType] || '';
};
// Also matched (never shown): typing "clawed back" finds the clawed-back leads.
const leadSearchLabel = (l) => (isClawedBack(l) ? `${leadProductLabel(l)} clawed back` : leadProductLabel(l));

/** The product's New Lead / Products type button label, e.g. "Car Loan", "Personal Account". */
const productTypeLabel = (p) => {
  const tab = p.productType === 'credit_card' ? 'credit_card'
    : p.productType === 'loan' ? `loan_${loanGroupOf(p.loanCategory)}`
      : `account_${accountGroupOf(p.accountCategory)}`;
  return PRODUCT_TABS.find((t) => t.value === tab)?.label || '';
};

const visible = (list) => list.filter((x) => x.isActive && x.agentVisible !== false);
const loadAllProducts = () =>
  Promise.all([api.get('/card-products'), api.get('/loan-products'), api.get('/account-products')]).then(([c, l, a]) => [
    ...visible(c.data).map((x) => ({ ...x, productType: 'credit_card' })),
    ...visible(l.data).map((x) => ({ ...x, productType: 'loan' })),
    ...visible(a.data).map((x) => ({ ...x, productType: 'account' })),
  ]);

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
const isTyping = (el) => el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

const MARK = { background: '#fde68a', color: 'inherit', padding: 0, borderRadius: 2 };

function Highlight({ text, words }) {
  const ranges = highlightRanges(text, words);
  if (!ranges.length) return text;
  const out = [];
  let at = 0;
  ranges.forEach(([start, end], i) => {
    if (start > at) out.push(text.slice(at, start));
    out.push(<mark key={i} style={MARK}>{text.slice(start, end)}</mark>);
    at = end;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function Row({ row, words, active, onHover, rowRef }) {
  const tone = TONES[row.group];
  return (
    <div
      ref={rowRef}
      role="option"
      aria-selected={active}
      onMouseMove={onHover}
      onClick={row.onSelect}
      style={{
        display: 'flex', alignItems: 'center', gap: 12, padding: '9px 12px', borderRadius: 10, cursor: 'pointer',
        background: active ? '#f5f3ff' : 'transparent',
        boxShadow: active ? 'inset 2px 0 0 #7C3AED' : 'none',
      }}
    >
      <div style={{
        width: 34, height: 34, borderRadius: 9, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: tone.bg, color: tone.fg, fontSize: 15,
      }}>
        {row.icon}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 500, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <Highlight text={row.title} words={words} />
        </div>
        {row.sub && (
          <div style={{ fontSize: 12, color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <Highlight text={row.sub} words={words} />
          </div>
        )}
      </div>
      {row.right}
      {active && <RightOutlined style={{ fontSize: 11, color: '#a78bfa', flexShrink: 0 }} />}
    </div>
  );
}

function GroupTitle({ title, count }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 12px 6px' }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: '#475569' }}>{title}</span>
      {count != null && <Tag style={{ margin: 0, fontSize: 11, lineHeight: '18px', borderRadius: 9 }}>{count}</Tag>}
    </div>
  );
}

function GlobalSearch() {
  const navigate = useNavigate();
  const user = useSelector((s) => s.auth.user);
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // Groups opened with "Show all", for this query only.
  const [opened, setOpened] = useState({ query: '', groups: [] });

  const [leads, setLeads] = useState(null);
  const [leadsError, setLeadsError] = useState(false);
  const [products, setProducts] = useState(null);
  const [productsError, setProductsError] = useState(false);
  const [productsLoading, setProductsLoading] = useState(false);

  const inputRef = useRef(null);
  const rowRefs = useRef([]);

  const loadLeads = useCallback(() => {
    setLeadsError(false);
    api.get('/leads/mine').then((r) => setLeads(r.data)).catch(() => setLeadsError(true));
  }, []);
  const loadProducts = useCallback(() => {
    setProductsLoading(true);
    setProductsError(false);
    loadAllProducts()
      .then(setProducts)
      .catch(() => setProductsError(true))
      .finally(() => setProductsLoading(false));
  }, []);

  // Leads every time (they change), products once per session.
  const openSearch = useCallback(() => {
    setOpen(true);
    loadLeads();
    if (products === null && !productsLoading) loadProducts();
  }, [loadLeads, loadProducts, products, productsLoading]);

  const close = () => {
    setOpen(false);
    setQuery('');
    setActive(0);
    setOpened({ query: '', groups: [] });
  };

  // Ctrl/⌘ K anywhere; "/" when not typing in a field.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch();
      } else if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);

  const pages = useMemo(() => agentSearchPages(user || {}), [user]);
  const leadIndex = useMemo(() => indexLeads(leads || [], leadSearchLabel), [leads]);
  const productIndex = useMemo(() => indexProducts(products || [], productTypeLabel), [products]);
  const pageIndex = useMemo(() => indexPages(pages), [pages]);

  const words = useMemo(() => searchWords(query), [query]);
  const results = useMemo(() => (words.length === 0 ? null : {
    leads: searchIndex(leadIndex, words, Infinity),
    products: searchIndex(productIndex, words, Infinity),
    pages: searchIndex(pageIndex, words, Infinity),
  }), [words, leadIndex, productIndex, pageIndex]);

  const go = (to) => { close(); navigate(to); };

  const leadRow = (l) => ({
    key: `l-${l._id}`, group: 'leads', icon: <UserOutlined />,
    title: l.customerName || 'Lead',
    // The phone and email are matched but never shown.
    sub: [l.leadNumber, leadProductLabel(l), l.bank?.name].filter(Boolean).join(' · '),
    // Clawed back wins over Approved / Disbursed, like My Leads.
    right: isClawedBack(l)
      ? <ClawedBackTag lead={l} style={{ fontSize: 11 }} />
      : STATUS[l.status] && <Tag color={STATUS[l.status].color} style={{ margin: 0, fontSize: 11 }}>{STATUS[l.status].label}</Tag>,
    onSelect: () => go(`/agent/leads/${l._id}`),
  });
  const productRow = (p) => ({
    key: `p-${p._id}`, group: 'products', icon: <CreditCardOutlined />,
    title: p.name, sub: [p.bank?.name, productTypeLabel(p)].filter(Boolean).join(' · '),
    onSelect: () => go(`/agent/products?product=${p._id}`),
  });
  const pageRow = (pg) => ({
    key: `g-${pg.key}`, group: 'pages', icon: PAGE_ICONS[pg.icon], title: pg.title, sub: pg.sub,
    onSelect: () => go(pg.path),
  });

  const isOpen = (group) => opened.query === query && opened.groups.includes(group);
  const shown = (group, items) => (isOpen(group) ? items : items.slice(0, LIMITS[group]));
  const toggle = (group) => setOpened((o) => {
    const base = o.query === query ? o.groups : [];
    return { query, groups: base.includes(group) ? base.filter((g) => g !== group) : [...base, group] };
  });

  let sections;
  if (!results) {
    sections = [{ key: 'quick', title: 'Quick links', rows: pages.slice(0, QUICK_LINK_COUNT).map(pageRow) }];
  } else {
    sections = [
      { key: 'leads', title: 'Leads', total: results.leads.total, rows: shown('leads', results.leads.items).map(leadRow),
        pending: leads === null && !leadsError, error: leadsError && 'Your leads could not be loaded.', retry: loadLeads },
      { key: 'products', title: 'Products', total: results.products.total, rows: shown('products', results.products.items).map(productRow),
        pending: products === null && !productsError, error: productsError && 'Products could not be loaded.', retry: loadProducts },
      { key: 'pages', title: 'Pages', total: results.pages.total, rows: shown('pages', results.pages.items).map(pageRow) },
    ].filter((s) => s.total > 0 || s.pending || s.error);
  }
  const flat = sections.flatMap((s) => s.rows);
  const activeIdx = Math.min(active, flat.length - 1);
  const settled = leads !== null && products !== null;
  const nothing = results && settled && flat.length === 0;

  const move = (delta) => {
    if (!flat.length) return;
    const next = (activeIdx + delta + flat.length) % flat.length;
    setActive(next);
    rowRefs.current[next]?.scrollIntoView({ block: 'nearest' });
  };
  const onInputKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter' && flat[activeIdx]) { e.preventDefault(); flat[activeIdx].onSelect(); }
  };

  let rowIndex = -1;
  const renderRows = (rows) => rows.map((row) => {
    rowIndex += 1;
    const i = rowIndex;
    return (
      <Row
        key={row.key} row={row} words={words} active={i === activeIdx}
        onHover={() => { if (i !== activeIdx) setActive(i); }}
        rowRef={(el) => { rowRefs.current[i] = el; }}
      />
    );
  });

  return (
    <>
      {isMobile ? (
        <Button type="text" aria-label="Search" icon={<SearchOutlined style={{ fontSize: 18, color: '#475569' }} />} onClick={openSearch} />
      ) : (
        <button
          type="button"
          onClick={openSearch}
          style={{
            display: 'flex', alignItems: 'center', gap: 8, width: 340, height: 36, padding: '0 10px 0 12px',
            border: '1px solid #e2e8f0', borderRadius: 10, background: '#f8fafc', color: '#94a3b8',
            fontSize: 13, cursor: 'pointer', textAlign: 'left',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.borderColor = '#c4b5fd'; }}
          onMouseLeave={(e) => { e.currentTarget.style.borderColor = '#e2e8f0'; }}
        >
          <SearchOutlined style={{ color: '#64748b' }} />
          <span style={{ flex: 1 }}>Search leads, products, pages</span>
          <kbd style={{ fontSize: 11, color: '#64748b', border: '1px solid #e2e8f0', borderRadius: 6, padding: '1px 6px', background: '#fff', fontFamily: 'inherit' }}>
            {isMac ? '⌘ K' : 'Ctrl K'}
          </kbd>
        </button>
      )}

      <Modal
        open={open}
        onCancel={close}
        footer={null}
        closable={false}
        width={isMobile ? '100%' : 640}
        style={isMobile ? { top: 0, maxWidth: '100vw', margin: 0, paddingBottom: 0 } : { top: 72 }}
        styles={{ container: { padding: 0, overflow: 'hidden', borderRadius: isMobile ? 0 : 14 }, body: { padding: 0 } }}
        afterOpenChange={(o) => { if (o) inputRef.current?.focus(); }}
        destroyOnHidden
        aria-label="Search"
      >
        <div style={{ padding: '10px 12px', borderBottom: '1px solid #eef2f7', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Input
            ref={inputRef}
            size="large"
            variant="borderless"
            allowClear
            autoFocus
            maxLength={MAX_QUERY}
            prefix={<SearchOutlined style={{ color: '#7C3AED', marginRight: 4 }} />}
            placeholder="Search leads, products or pages"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActive(0); }}
            onKeyDown={onInputKey}
            role="combobox"
            aria-expanded
            aria-controls="global-search-results"
          />
          {isMobile && <Button type="link" onClick={close} style={{ paddingInline: 4 }}>Cancel</Button>}
        </div>

        <div id="global-search-results" role="listbox" style={{ maxHeight: isMobile ? 'calc(100vh - 64px)' : '60vh', overflowY: 'auto', padding: '4px 8px 10px' }}>
          {!results && (
            <>
              <GroupTitle title="Try" />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '0 12px 4px' }}>
                {TRY.map((chip) => (
                  <Tag.CheckableTag
                    key={chip}
                    checked={false}
                    onChange={() => { setQuery(chip); setActive(0); inputRef.current?.focus(); }}
                    style={{ border: '1px solid #e2e8f0', borderRadius: 16, padding: '3px 12px', fontSize: 12.5, margin: 0, background: '#fff' }}
                  >
                    {chip}
                  </Tag.CheckableTag>
                ))}
              </div>
            </>
          )}

          {sections.map((s) => {
            const limit = LIMITS[s.key];
            const more = s.total > limit;
            return (
              <div key={s.key}>
                <GroupTitle title={s.title} count={results ? s.total : undefined} />
                {renderRows(s.rows)}
                {s.pending && s.rows.length === 0 && (
                  <div style={{ padding: '8px 12px', color: '#94a3b8', fontSize: 12.5 }}><Spin size="small" style={{ marginRight: 8 }} />Loading…</div>
                )}
                {s.error && (
                  <div style={{ padding: '6px 12px', color: '#b91c1c', fontSize: 12.5 }}>
                    {s.error} <Button type="link" size="small" onClick={s.retry} style={{ padding: 0 }}>Retry</Button>
                  </div>
                )}
                {more && (
                  <Button type="link" size="small" onClick={() => toggle(s.key)} style={{ marginLeft: 4, fontSize: 12.5 }}>
                    {isOpen(s.key) ? 'Show less' : `Show all ${s.total}`}
                  </Button>
                )}
              </div>
            );
          })}

          {nothing && (
            <div style={{ textAlign: 'center', padding: '36px 16px 28px' }}>
              <SearchOutlined style={{ fontSize: 26, color: '#cbd5e1' }} />
              <div style={{ marginTop: 10, fontWeight: 500, color: '#0f172a' }}>No results for “{query.trim()}”</div>
              <div style={{ marginTop: 4, fontSize: 12.5, color: '#64748b' }}>Try a client name, a lead number, a phone number, a product or a bank.</div>
            </div>
          )}
        </div>

        {!isMobile && (
          <div style={{ display: 'flex', gap: 16, padding: '8px 16px', borderTop: '1px solid #eef2f7', background: '#fafbfc', fontSize: 11.5, color: '#94a3b8' }}>
            <span>↑ ↓ to move</span>
            <span>Enter to open</span>
            <span>Esc to close</span>
          </div>
        )}
      </Modal>
    </>
  );
}

export default GlobalSearch;
