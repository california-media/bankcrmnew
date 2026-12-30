import { useEffect, useMemo, useState } from 'react';
import { Row, Col, Card, Typography, Input, Select, Tag, message, Skeleton, Empty, Modal, Tabs, Table, Grid, Button } from 'antd';
import 'quill/dist/quill.core.css';
import { CreditCardOutlined, FundOutlined, RiseOutlined, SearchOutlined, UserAddOutlined } from '@ant-design/icons';
import api from '../../api/client';
import { feeTypeLabel, feeTypeColors } from '../../utils/cardFee';
import { aed, aedSymbol } from '../../utils/dirham';
import { useSelector } from 'react-redux';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { agentLeadShare, ownLeadReward } from '../../utils/reward';
import { isSalaryBased, sortTiers, tierRangeText } from '../../utils/salaryTiers';
import { PRODUCT_TABS, loanGroupOf, accountGroupOf } from '../../utils/productTabs';
import productImageUrl from '../../utils/productImage';

// Product type dropdown: All Products + the same 8 types as New Lead.
const TYPE_OPTIONS = [
  { value: 'all', label: 'All Products' },
  ...PRODUCT_TABS.map((t) => ({
    value: t.value,
    label: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ color: t.activeColor }}>{t.icon}</span>{t.label}</span>,
  })),
];

const matchesType = (p, type) => {
  if (type === 'all') return true;
  if (type === 'credit_card') return p.productType === 'credit_card';
  if (type.startsWith('loan_')) return p.productType === 'loan' && loanGroupOf(p.loanCategory) === type.slice('loan_'.length);
  return p.productType === 'account' && accountGroupOf(p.accountCategory) === type.slice('account_'.length);
};

const UPLOADS_BASE = import.meta.env.VITE_UPLOADS_BASE || (import.meta.env.VITE_API_URL || 'http://localhost:8000/api').replace(/\/api$/, '/uploads');

function StatCard({ icon, iconColor, label, value, borderColor }) {
  return (
    <div
      style={{
        borderRadius: 14, border: '1px solid #edf0f7', borderTop: `3px solid ${borderColor}`,
        background: `linear-gradient(170deg, ${borderColor}12 0%, #ffffff 45%, #f8faff 100%)`,
        boxShadow: '0 4px 16px rgba(15,23,42,0.08)', padding: '18px 20px', height: '100%',
        transition: 'box-shadow 0.2s, transform 0.2s', cursor: 'default',
      }}
      onMouseEnter={e => { e.currentTarget.style.boxShadow = `0 8px 24px ${borderColor}28`; e.currentTarget.style.transform = 'translateY(-2px)'; }}
      onMouseLeave={e => { e.currentTarget.style.boxShadow = '0 4px 16px rgba(15,23,42,0.08)'; e.currentTarget.style.transform = 'translateY(0)'; }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8' }}>{label}</div>
        <div style={{ width: 36, height: 36, borderRadius: 10, background: `${borderColor}18`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: iconColor, fontSize: 16 }}>{icon}</div>
      </div>
      <div style={{ fontSize: 22, fontWeight: 700, color: '#1e293b', lineHeight: 1.2 }}>{value}</div>
    </div>
  );
}

function HtmlContent({ html }) {
  if (!html) return <Empty description="No information added yet" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
  return (
    <div
      className="ql-editor"
      style={{ fontSize: 13, color: '#374151', padding: 0 }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function ProductCard({ product, onClick, onTiersClick }) {
  const isSuperAgent = useSelector((s) => s.auth.user?.isSuperAgent);
  // Salary-based cards (2+ tiers) show the lowest tier's salary and the full reward range.
  const salaryBased = product.productType === 'credit_card' && isSalaryBased(product.commissionBrackets);
  const firstBracket = salaryBased ? sortTiers(product.commissionBrackets)[0] : (product.commissionBrackets || [])[0];
  const tierRewards = salaryBased ? product.commissionBrackets.map((b) => ownLeadReward(b, 'credit_card', isSuperAgent)) : [];
  const imageSrc = productImageUrl(product.productType, product);

  return (
    <Card
      size="small"
      onClick={onClick}
      className="lead-card"
      style={{
        borderRadius: 12,
        border: '1px solid #ede9fe',
        height: '100%',
        cursor: 'pointer',
        boxShadow: '0 2px 12px rgba(124,58,237,0.07), 0 1px 3px rgba(124,58,237,0.04)',
        transition: 'transform 0.15s, box-shadow 0.15s, border-color 0.15s',
      }}
      styles={{ body: { padding: '16px' } }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 6 }}>
        <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a', lineHeight: 1.3 }}>
          {product.name}
        </div>
        {product.productType !== 'credit_card' && product.bank?.logo && (
          <img
            src={`${UPLOADS_BASE}/bank-logos/${product.bank.logo}`}
            alt={product.bank?.name || ''}
            style={{ height: 32, width: 'auto', maxWidth: 72, objectFit: 'contain', flexShrink: 0, marginTop: 2 }}
            onError={(e) => { e.target.style.display = 'none'; }}
          />
        )}
      </div>

      {product.bank?.name && (
        <div style={{ fontSize: 11, color: '#64748b', marginBottom: 8 }}>{product.bank.name}</div>
      )}


      {firstBracket && (
        <div style={{ background: '#f8fafc', borderRadius: 8, padding: '12px 14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 10, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 2 }}>Min Salary</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#0f172a' }}>{aed(firstBracket.minimumSalary)}</div>
            </div>
            <div style={{ color: '#cbd5e1', fontSize: 18, fontWeight: 300 }}>→</div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 10, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 2 }}>Referral Reward</div>
              <div style={{ fontSize: 18, fontWeight: 800, color: '#16a34a' }}>
                {salaryBased
                  ? (Math.min(...tierRewards) === Math.max(...tierRewards)
                    ? aed(tierRewards[0])
                    : <span style={{ whiteSpace: 'nowrap' }}>{aedSymbol()}{Math.min(...tierRewards).toLocaleString()} – {Math.max(...tierRewards).toLocaleString()}</span>)
                  : product.productType === 'loan' ? `${ownLeadReward(firstBracket, 'loan', isSuperAgent)}%` : aed(ownLeadReward(firstBracket, product.productType, isSuperAgent))}
              </div>
              {salaryBased && (
                <a
                  onClick={(e) => { e.stopPropagation(); onTiersClick(); }}
                  style={{ fontSize: 11, fontWeight: 600, color: '#7C3AED' }}
                >
                  View salary tiers
                </a>
              )}
            </div>
          </div>
          {product.productType === 'credit_card' && firstBracket.feeType && (
            <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Tag color={feeTypeColors(firstBracket.feeType).tag} style={{ fontSize: 10, margin: 0 }}>
                {feeTypeLabel(firstBracket.feeType)}
              </Tag>
              {imageSrc && (
                <img
                  src={imageSrc}
                  alt=""
                  style={{ width: 80, height: 52, objectFit: 'contain', borderRadius: 6, border: '1px solid #e2e8f0' }}
                  onError={(e) => { e.target.style.display = 'none'; }}
                />
              )}
            </div>
          )}
          {(!firstBracket.feeType || product.productType !== 'credit_card') && imageSrc && (
            <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
              <img
                src={imageSrc}
                alt=""
                style={{ width: 80, height: 52, objectFit: 'contain', borderRadius: 6, border: '1px solid #e2e8f0' }}
                onError={(e) => { e.target.style.display = 'none'; }}
              />
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function Products() {
  const isSuperAgent = useSelector((s) => s.auth.user?.isSuperAgent);
  const isSmallAgency = useSelector((s) => s.auth.user?.isSmallAgency);
  const navigate = useNavigate();
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;
  const [cards, setCards] = useState([]);
  const [loans, setLoans] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [bankFilter, setBankFilter] = useState(null);
  const [pickedProduct, setSelectedProduct] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [tiersProduct, setTiersProduct] = useState(null);

  useEffect(() => {
    setLoading(true);
    Promise.all([api.get('/card-products'), api.get('/loan-products'), api.get('/account-products')])
      .then(([cardsRes, loansRes, accountsRes]) => {
        setCards(cardsRes.data.filter((c) => c.isActive && c.agentVisible !== false).map((c) => ({ ...c, productType: 'credit_card' })));
        setLoans(loansRes.data.filter((l) => l.isActive && l.agentVisible !== false).map((l) => ({ ...l, productType: 'loan' })));
        setAccounts(accountsRes.data.filter((a) => a.isActive && a.agentVisible !== false).map((a) => ({ ...a, productType: 'account' })));
      })
      .catch(() => message.error('Failed to load products'))
      .finally(() => setLoading(false));
  }, []);

  const allProducts = useMemo(() => [...cards, ...loans, ...accounts], [cards, loans, accounts]);

  // Global search opens a product here with ?product=<id>: its details show once the lists have loaded.
  const linkedId = searchParams.get('product');
  const selectedProduct = pickedProduct ?? (linkedId ? allProducts.find((p) => p._id === linkedId) ?? null : null);
  const closeProduct = () => {
    setSelectedProduct(null);
    if (linkedId) {
      setSearchParams((sp) => {
        const next = new URLSearchParams(sp);
        next.delete('product');
        return next;
      }, { replace: true });
    }
  };

  const stats = useMemo(() => {
    const cardPayables = cards.flatMap((p) => (p.commissionBrackets || []).map((b) => ownLeadReward(b, 'credit_card', isSuperAgent)));
    const topCardPayout = cardPayables.length ? Math.max(...cardPayables) : 0;
    return {
      total: allProducts.length,
      cardCount: cards.length,
      loanCount: loans.length,
      topCardPayout,
    };
  }, [allProducts, cards, loans, isSuperAgent]);

  const bankOptions = useMemo(() => {
    const seen = new Set();
    return allProducts
      .filter((p) => p.bank?._id && !seen.has(p.bank._id) && seen.add(p.bank._id))
      .map((p) => ({ value: p.bank._id, label: p.bank.name }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allProducts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allProducts.filter((p) => {
      if (!matchesType(p, typeFilter)) return false;
      if (bankFilter && p.bank?._id !== bankFilter) return false;
      if (q && !p.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allProducts, search, typeFilter, bankFilter]);

  return (
    <>
      <div style={{ marginBottom: 12 }}>
        <Typography.Title level={4} style={{ margin: 0, fontWeight: 500 }}>Products</Typography.Title>
        <Typography.Text type="secondary">Browse all authorized card, loan and account products with estimated payouts.</Typography.Text>
      </div>

      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={12} lg={6}>
          <StatCard icon={<FundOutlined />} iconColor="#7C3AED" label="Live Products" value={stats.total} borderColor="#7C3AED" bg="#f3e8ff" />
        </Col>
        <Col xs={12} lg={6}>
          <StatCard icon={<CreditCardOutlined />} iconColor="#0891b2" label="Card Products" value={stats.cardCount} borderColor="#06b6d4" bg="#ecfeff" />
        </Col>
        <Col xs={12} lg={6}>
          <StatCard icon={<FundOutlined />} iconColor="#7c3aed" label="Loan Products" value={stats.loanCount} borderColor="#7c3aed" bg="#f5f3ff" />
        </Col>
        <Col xs={12} lg={6}>
          <StatCard icon={<RiseOutlined />} iconColor="#16a34a" label="Top Card Payout" value={aed(stats.topCardPayout)} borderColor="#22c55e" bg="#f0fdf4" />
        </Col>
      </Row>

      <div className="leads-filter-bar" style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 20, flexWrap: 'wrap' }}>
        <Input
          allowClear
          placeholder="Search products..."
          prefix={<SearchOutlined />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: isMobile ? '100%' : 260, borderRadius: 6 }}
        />
        <Select
          value={typeFilter}
          onChange={setTypeFilter}
          options={TYPE_OPTIONS}
          listHeight={320}
          style={{ width: isMobile ? '100%' : 200, borderRadius: 6 }}
        />
        <Select
          showSearch optionFilterProp="label"
          allowClear
          placeholder="All Banks"
          value={bankFilter}
          onChange={setBankFilter}
          options={bankOptions}
          style={{ width: isMobile ? '100%' : 200, borderRadius: 6 }}
        />
      </div>

      {loading ? (
        <Row gutter={[16, 16]}>
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Col key={i} xs={24} sm={12} lg={8} xxl={6}>
              <Card style={{ borderRadius: 12 }}><Skeleton active /></Card>
            </Col>
          ))}
        </Row>
      ) : filtered.length === 0 ? (
        <Empty description="No products found" />
      ) : (
        <Row gutter={[16, 16]}>
          {filtered.map((p) => (
            <Col key={p._id} xs={24} sm={12} lg={8} xxl={6}>
              <ProductCard product={p} onClick={() => setSelectedProduct(p)} onTiersClick={() => setTiersProduct(p)} />
            </Col>
          ))}
        </Row>
      )}

      <Modal
        open={!!selectedProduct}
        onCancel={closeProduct}
        footer={null}
        width={selectedProduct?.productType === 'credit_card' ? 680 : 600}
        destroyOnClose
        title={null}
      >
        {selectedProduct && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16, paddingRight: 24 }}>
              {productImageUrl(selectedProduct.productType, selectedProduct) && (
                <img
                  src={productImageUrl(selectedProduct.productType, selectedProduct)}
                  alt=""
                  style={{ width: 100, height: 65, objectFit: 'contain', borderRadius: 8, border: '1px solid #e2e8f0', flexShrink: 0 }}
                  onError={(e) => { e.target.style.display = 'none'; }}
                />
              )}
              <Typography.Title level={4} style={{ margin: 0, fontWeight: 500 }}>{selectedProduct.name}</Typography.Title>
            </div>
            {/* Cards follow the admin Product Content tab order (modal widened so all four fit); loans keep their two tabs. */}
            <Tabs
              items={selectedProduct.productType === 'credit_card' ? [
                {
                  key: 'fees',
                  label: 'Fees & Eligibility',
                  children: <HtmlContent html={selectedProduct.feesEligibility} />,
                },
                {
                  key: 'keyFeatures',
                  label: 'Key Features',
                  children: <HtmlContent html={selectedProduct.keyFeatures} />,
                },
                {
                  key: 'benefits',
                  label: 'Product Reward Program',
                  children: <HtmlContent html={selectedProduct.benefits} />,
                },
                {
                  key: 'additionalBenefits',
                  label: 'Additional Benefits',
                  children: <HtmlContent html={selectedProduct.additionalBenefits} />,
                },
              ] : [
                {
                  key: 'benefits',
                  label: 'Product Benefits',
                  children: <HtmlContent html={selectedProduct.benefits} />,
                },
                {
                  key: 'fees',
                  label: 'Fees & Eligibility',
                  children: <HtmlContent html={selectedProduct.feesEligibility} />,
                },
              ]}
            />
            {/* Opens New Lead with this product already picked (button, bank, product). */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', borderTop: '1px solid #f1f5f9', paddingTop: 14, marginTop: 8 }}>
              <Button
                type="primary"
                icon={<UserAddOutlined />}
                onClick={() => navigate(`/agent/leads/new?productType=${selectedProduct.productType}&productId=${selectedProduct._id}`)}
                style={{ background: 'linear-gradient(90deg,#7C3AED,#0EA5E9)', border: 'none', fontWeight: 700, width: isMobile ? '100%' : 'auto' }}
              >
                Refer a client
              </Button>
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={!!tiersProduct}
        onCancel={() => setTiersProduct(null)}
        footer={null}
        width={isSuperAgent ? 620 : 520}
        destroyOnClose
        title={tiersProduct ? `${tiersProduct.name} — Salary Tiers` : null}
      >
        {tiersProduct && (
          <>
            <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 12 }}>
              The client's monthly salary decides the reward. Salary below the lowest tier can't be submitted for this card.
            </Typography.Text>
            <Table
              size="small"
              pagination={false}
              rowKey="minimumSalary"
              scroll={{ x: 'max-content' }}
              dataSource={sortTiers(tiersProduct.commissionBrackets)}
              columns={[
                {
                  title: 'Monthly Salary',
                  render: (_, b) => <span style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{aedSymbol()}{tierRangeText(tiersProduct.commissionBrackets, b.minimumSalary)}</span>,
                },
                {
                  title: 'Card Fee',
                  render: (_, b) => b.feeType ? <Tag color={feeTypeColors(b.feeType).tag} style={{ fontSize: 10, margin: 0 }}>{feeTypeLabel(b.feeType)}</Tag> : '—',
                },
                {
                  title: isSuperAgent ? 'Your Lead' : 'Your Reward',
                  align: 'right',
                  render: (_, b) => <span style={{ fontWeight: 700, color: '#16a34a' }}>{aed(ownLeadReward(b, 'credit_card', isSuperAgent))}</span>,
                },
                ...(isSuperAgent ? [{
                  title: isSmallAgency ? "Agent's Lead" : 'Sub-agent Lead',
                  align: 'right',
                  render: (_, b) => <span style={{ fontWeight: 700, color: '#7C3AED' }}>{aed(agentLeadShare(b))}</span>,
                }] : []),
              ]}
            />
            {isSuperAgent && (
              <Typography.Text type="secondary" style={{ display: 'block', fontSize: 11, marginTop: 8 }}>
                {isSmallAgency
                  ? "Your Lead = what you earn on your own lead. Agent's Lead = what you earn when one of your agents submits it."
                  : 'Your Lead = what you earn on your own lead. Sub-agent Lead = what you earn (SA Differ) when one of your sub-agents submits it.'}
              </Typography.Text>
            )}
          </>
        )}
      </Modal>
    </>
  );
}

export default Products;
