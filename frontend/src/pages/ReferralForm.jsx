import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Form, Input, InputNumber, Select, Button, Alert, Result, Row, Col, Spin } from 'antd';
import { SendOutlined, ReloadOutlined } from '@ant-design/icons';
import { PRODUCT_TABS, loanGroupOf, accountGroupOf, productTypeOfTab, loanCategoryLabel } from '../utils/productTabs';
import axios from 'axios';
import { feeTypeLabel, feeTypeColors } from '../utils/cardFee';
import { validateUAELocalPhone, toFullUAEPhone } from '../utils/validatePhone';
import { isSalaryBased, sortTiers, lowestTierSalary, tierForSalary } from '../utils/salaryTiers';
import CompanyCombobox from '../components/CompanyCombobox';
import productImageUrl from '../utils/productImage';
import { useCardTypeLabels, cardTypeLabel } from '../utils/cardTypes';
import { linkFormValues } from '../utils/customerLink';

const UPLOADS_BASE = import.meta.env.VITE_UPLOADS_BASE || 'https://mysilah.s3.us-east-1.amazonaws.com';
const API_BASE     = import.meta.env.VITE_API_URL || 'http://localhost:8000/api';

const NATIONALITIES = [
  'UAE', 'Saudi Arabia', 'Kuwait', 'Qatar', 'Bahrain', 'Oman',
  'Egypt', 'Jordan', 'Lebanon', 'Syria', 'Iraq', 'Yemen',
  'India', 'Pakistan', 'Bangladesh', 'Philippines', 'Sri Lanka',
  'United Kingdom', 'United States', 'Canada', 'Australia',
  'Germany', 'France', 'Italy', 'Spain', 'Netherlands',
  'China', 'Japan', 'South Korea', 'Indonesia', 'Malaysia',
  'Nigeria', 'Kenya', 'South Africa', 'Other',
];

const VISA_TYPES = [
  'UAE Resident', 'Employment Visa', 'Investor Visa', 'Free Zone Visa',
  'Family Visa', 'Golden Visa', 'Tourist Visa', 'Other',
];

const CITIES = [
  'Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Ras Al Khaimah',
  'Fujairah', 'Umm Al Quwain', 'Al Ain', 'Other',
];

const LOAN_TYPE_OPTIONS = [
  { value: 'new_stl_loan',  label: 'New STL Loan' },
  { value: 'buyout',        label: 'Buyout' },
  { value: 'pdc',           label: 'PDC' },
  { value: 'business_loan', label: 'Business Loan' },
];

const aed = (n) => `AED ${Number(n || 0).toLocaleString()}`;

function buildBracketOptions(brackets) {
  if (!brackets?.length) return [];
  return [...brackets]
    .sort((a, b) => a.minimumSalary - b.minimumSalary)
    .map((b) => ({
      value: b.minimumSalary,
      label: (
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>Min. Salary {aed(b.minimumSalary)}</span>
          {b.feeType && (
            <span style={{
              fontSize: 11, fontWeight: 700, padding: '1px 7px', borderRadius: 10,
              background: feeTypeColors(b.feeType).bg,
              color:      feeTypeColors(b.feeType).text,
              border:     `1px solid ${feeTypeColors(b.feeType).border}`,
            }}>
              {feeTypeLabel(b.feeType)}
            </span>
          )}
        </span>
      ),
      feeType: b.feeType,
    }));
}

// True when a product button has at least one product in these lists.
const tabHasProducts = (tab, cards, loans, accounts) => {
  const type = productTypeOfTab(tab);
  if (type === 'credit_card') return cards.length > 0;
  if (type === 'loan') return loans.some((l) => loanGroupOf(l.loanCategory) === tab.slice('loan_'.length));
  return accounts.some((a) => accountGroupOf(a.accountCategory) === tab.slice('account_'.length));
};

const MB = { marginBottom: 8 };
const panelStyle = {
  background: '#fff',
  borderRadius: 14,
  border: '1px solid #e8ecf4',
  borderTop: '3px solid #7C3AED',
  boxShadow: '0 4px 18px rgba(124,58,237,0.07)',
  padding: '16px 18px',
};
const sectionTitle = {
  display: 'flex', alignItems: 'center', gap: 8,
  marginBottom: 12, paddingBottom: 8, borderBottom: '1px solid #f1f5f9',
};

export default function ReferralForm() {
  const cardTypeLabels = useCardTypeLabels();
  // /ref/<code>: an agent's open form. /apply/<token>: the form an agent filled in for one customer, with the
  // product already chosen (it cannot be changed).
  const { code, token } = useParams();
  const [linkValues, setLinkValues] = useState(null);
  // Why this link cannot be used: { reason, message, redirectUrl }.
  const [refused, setRefused] = useState(null);
  // ?bank=<code> (or the bank id in older links): the agent sent a link for one bank, so only that bank is shown.
  const [searchParams] = useSearchParams();
  const bankParam = searchParams.get('bank');
  const [lockedBank, setLockedBank] = useState(null);
  const [form] = Form.useForm();
  const [loading,         setLoading]         = useState(true);
  const [submitting,      setSubmitting]      = useState(false);
  const [submitted,       setSubmitted]       = useState(false);
  const [error,           setError]           = useState(null);
  const [invalid,         setInvalid]         = useState(false);
  // One of the 8 PRODUCT_TABS values; productType (sent to the API) follows from it.
  const [productTab,      setProductTab]      = useState('credit_card');
  const productType = productTypeOfTab(productTab);
  const loanGroup    = productType === 'loan'    ? productTab.slice('loan_'.length)    : null;
  const accountGroup = productType === 'account' ? productTab.slice('account_'.length) : null;
  const [selectedBank,    setSelectedBank]    = useState(null);
  const [cardProducts,    setCardProducts]    = useState([]);
  const [loanProducts,    setLoanProducts]    = useState([]);
  const [accountProducts, setAccountProducts] = useState([]);
  const accountProductId = Form.useWatch('accountProduct', form);
  const selectedAccountProduct = accountProducts.find((a) => a._id === accountProductId);
  const [selectedCard,    setSelectedCard]    = useState(null);
  const [selectedLoan,    setSelectedLoan]    = useState(null);
  const [selectedAccountType, setSelectedAccountType] = useState(null);
  const [selectedBracket, setSelectedBracket] = useState(null);
  const [productsLoading, setProductsLoading] = useState(true);
  const draftLeadIdRef = useRef(null);
  const draftTimerRef  = useRef(null);
  const [draftStatus,  setDraftStatus]  = useState(null); // 'saving' | 'saved'
  const salary = Form.useWatch('salary', form);
  // Salary-based cards (2+ tiers): the Salary Bracket follows the salary field.
  const cardSalaryBased = productType === 'credit_card' && isSalaryBased(selectedCard?.commissionBrackets);
  const salaryEntered = salary != null && salary !== '';
  const salaryBelowCardMin = cardSalaryBased && salaryEntered && !tierForSalary(selectedCard.commissionBrackets, salary);

  useEffect(() => {
    if (!token) return;
    axios.get(`${API_BASE}/public/customer-links/${token}`)
      .then(({ data }) => {
        const { product } = data;
        const card = data.productType === 'credit_card';
        const values = linkFormValues(data);
        const tier = card && isSalaryBased(product.commissionBrackets) && values.salary != null
          ? tierForSalary(product.commissionBrackets, values.salary)
          : sortTiers(product.commissionBrackets)[0];
        setLockedBank(product.bank._id);
        setSelectedBank(product.bank._id);
        setProductTab(card ? 'credit_card' : `loan_${loanGroupOf(product.loanCategory)}`);
        (card ? setCardProducts : setLoanProducts)([product]);
        (card ? setSelectedCard : setSelectedLoan)(product);
        setSelectedBracket(tier || null);
        setLinkValues({ ...values, salaryBracket: tier?.minimumSalary });
      })
      .catch((err) => setRefused(err.response?.data?.reason ? err.response.data : { reason: 'error', message: 'Please check your internet and open the link again.' }))
      .finally(() => { setProductsLoading(false); setLoading(false); });
  }, [token]);

  useEffect(() => {
    if (token) return;
    axios.get(`${API_BASE}/public/ref/${code}`)
      .catch(() => setInvalid(true))
      .finally(() => setLoading(false));
  }, [code, token]);

  useEffect(() => {
    if (token) return;
    Promise.all([
      axios.get(`${API_BASE}/public/card-products?referralOnly=1`),
      axios.get(`${API_BASE}/public/loan-products?referralOnly=1`),
      axios.get(`${API_BASE}/public/account-products?referralOnly=1`),
    ])
      .then(([cardsRes, loansRes, accountsRes]) => {
        let cards = cardsRes.data, loans = loansRes.data, accounts = accountsRes.data;
        // Bank link: keep only that bank's products. ?bank= is the bank's short code
        // (case ignored), or its long id in links sent before codes. An unknown or
        // inactive bank falls back to the normal form with every bank.
        const wanted = (bankParam || '').toLowerCase();
        const linked = bankParam && [...cards, ...loans, ...accounts].find((p) => p.bank?._id && p.bank.isActive !== false
          && (p.bank._id === bankParam || (p.bank.code || '').toLowerCase() === wanted));
        if (linked) {
          const bankId = linked.bank._id;
          const ofBank = (p) => p.bank?._id === bankId;
          cards = cards.filter(ofBank); loans = loans.filter(ofBank); accounts = accounts.filter(ofBank);
          const firstTab = PRODUCT_TABS.find((t) => tabHasProducts(t.value, cards, loans, accounts)).value;
          setLockedBank(bankId);
          setSelectedBank(bankId);
          setProductTab(firstTab);
          setSelectedAccountType(firstTab === 'account_business' ? 'business_account' : null);
        }
        setCardProducts(cards);
        setLoanProducts(loans);
        setAccountProducts(accounts);
      })
      .catch(() => {})
      .finally(() => setProductsLoading(false));
  }, [bankParam, token]);

  const autoSelectMinBracket = (brackets) => {
    if (!brackets?.length) { setSelectedBracket(null); form.resetFields(['salaryBracket']); return; }
    const min = [...brackets].sort((a, b) => a.minimumSalary - b.minimumSalary)[0];
    setSelectedBracket(min);
    form.setFieldValue('salaryBracket', min.minimumSalary);
  };

  const onCardSelect = (id) => {
    const card = cardProducts.find((c) => c._id === id) || null;
    setSelectedCard(card);
    if (isSalaryBased(card?.commissionBrackets)) syncTierToSalary(card, form.getFieldValue('salary'));
    else autoSelectMinBracket(card?.commissionBrackets);
  };

  // Salary-based cards: the Salary Bracket follows the typed salary (lowest
  // tier until one is entered; none when the salary is below every tier).
  const syncTierToSalary = (card, value) => {
    if (!isSalaryBased(card?.commissionBrackets)) return;
    const tier = value != null && value !== ''
      ? tierForSalary(card.commissionBrackets, value)
      : sortTiers(card.commissionBrackets)[0];
    setSelectedBracket(tier);
    form.setFieldValue('salaryBracket', tier?.minimumSalary);
  };

  const onLoanSelect = (id) => {
    const loan = loanProducts.find((l) => l._id === id) || null;
    setSelectedLoan(loan);
    autoSelectMinBracket(loan?.commissionBrackets);
  };

  const onBracketSelect = (minSalary) => {
    const product  = productType === 'credit_card' ? selectedCard : selectedLoan;
    const brackets = product?.commissionBrackets || [];
    setSelectedBracket(brackets.find((b) => b.minimumSalary === minSalary) || null);
  };

  const onProductTabChange = (tab) => {
    setProductTab(tab);
    setSelectedBank(lockedBank);
    setSelectedCard(null);
    setSelectedLoan(null);
    setSelectedBracket(null);
    setSelectedAccountType(tab === 'account_business' ? 'business_account' : null);
    form.resetFields(['bank', 'cardProduct', 'loanProduct', 'loanType', 'loanAmount', 'salaryBracket', 'accountType', 'accountProduct']);
  };

  const onBankSelect = (bankId) => {
    setSelectedBank(bankId);
    setSelectedCard(null);
    setSelectedLoan(null);
    setSelectedBracket(null);
    form.resetFields(['cardProduct', 'loanProduct', 'salaryBracket']);
  };

  const activeBrackets = productType === 'credit_card'
    ? buildBracketOptions(selectedCard?.commissionBrackets)
    : buildBracketOptions(selectedLoan?.commissionBrackets);

  // Products for the selected button; banks are taken from these so a bank
  // only shows when it has something to pick under that button.
  const groupLoanProducts    = loanProducts.filter(l => loanGroupOf(l.loanCategory) === loanGroup);
  const groupAccountProducts = accountProducts.filter(a => accountGroupOf(a.accountCategory) === accountGroup);
  const bankOptions = (() => {
    const source = productType === 'credit_card' ? cardProducts : productType === 'loan' ? groupLoanProducts : [];
    const seen = new Map();
    source.forEach(p => { if (p.bank?._id && p.bank.isActive !== false && !seen.has(p.bank._id)) seen.set(p.bank._id, p.bank.name); });
    return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  })();
  const filteredCardProducts = selectedBank ? cardProducts.filter(c => c.bank?._id === selectedBank) : [];
  const filteredLoanProducts = selectedBank ? groupLoanProducts.filter(l => l.bank?._id === selectedBank) : [];
  const accountOptions = groupAccountProducts
    .filter(a => `${a.accountCategory}_account` === selectedAccountType)
    .map(a => ({ value: a._id, label: a.bank?.name ? `${a.name} — ${a.bank.name}` : a.name }));
  // Bank link: hide product buttons that bank has nothing under.
  const visibleTabs = lockedBank
    ? PRODUCT_TABS.filter((t) => tabHasProducts(t.value, cardProducts, loanProducts, accountProducts))
    : PRODUCT_TABS;
  // Bank link: offer only the account types that bank has (a bank with only current accounts
  // would otherwise leave "Saving Account" with an empty product list).
  const accountTypeOptions = [
    { value: 'current_account', label: 'Current Account' },
    { value: 'savings_account', label: 'Saving Account' },
  ].filter((o) => !lockedBank || groupAccountProducts.some((a) => `${a.accountCategory}_account` === o.value));
  const noProductsForTab = !productsLoading && (
    productType === 'account' ? groupAccountProducts.length === 0 : bankOptions.length === 0
  );

  const onValuesChange = (_, all) => {
    if (token) return; // the agent already saved these details; nothing is a lead until Submit
    const { customerName, phone, email, salary } = all;
    if (!customerName?.trim() || !phone?.trim() || !email?.includes('@') || !salary || salary < 5000) return;
    clearTimeout(draftTimerRef.current);
    setDraftStatus('saving');
    draftTimerRef.current = setTimeout(async () => {
      try {
        const payload = {
          customerName: customerName.trim(), phone: toFullUAEPhone(phone),
          email: email.trim(), salary,
          nationality: all.nationality, city: all.city,
          companyName: all.companyName, jobTitle: all.jobTitle,
          yearsOfExperience: all.yearsOfExperience,
        };
        if (draftLeadIdRef.current) payload.leadId = draftLeadIdRef.current;
        const res = await axios.post(`${API_BASE}/public/ref/${code}/draft`, payload);
        draftLeadIdRef.current = res.data.leadId;
        setDraftStatus('saved');
      } catch {
        setDraftStatus(null);
      }
    }, 1500);
  };

  const onFinish = async (values) => {
    clearTimeout(draftTimerRef.current);
    setSubmitting(true);
    setError(null);
    try {
      const payload = { ...values, productType, phone: toFullUAEPhone(values.phone) };
      if (draftLeadIdRef.current) payload.leadId = draftLeadIdRef.current;
      const res = await axios.post(`${API_BASE}/public/${token ? `customer-links/${token}` : `ref/${code}`}/submit`, payload);
      if (res.data.redirectUrl) {
        window.location.href = res.data.redirectUrl;
      } else {
        setSubmitted(true);
      }
    } catch (err) {
      if (token && err.response?.data?.reason) setRefused(err.response.data);
      else setError(err.response?.data?.message || 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const centeredPage = (children) => (
    <div style={{ minHeight: '100vh', boxSizing: 'border-box', display: 'flex', justifyContent: 'center', alignItems: 'center', background: 'linear-gradient(135deg,#f5f3ff 0%,#ede9fe 100%)', padding: '24px 16px' }}>
      {children}
    </div>
  );

  if (loading || (bankParam && productsLoading)) return centeredPage(<Spin size="large" />);

  if (refused) return centeredPage(
    <div style={{ background: '#fff', borderRadius: 16, padding: '40px clamp(16px, 6vw, 40px)', textAlign: 'center', maxWidth: 440 }}>
      <Result
        status={refused.reason === 'used' ? 'success' : 'warning'}
        title={{ used: 'Already submitted', expired: 'Link expired', product: 'Not available', error: 'Could not open the form' }[refused.reason] || 'Invalid Link'}
        subTitle={refused.message}
        extra={refused.redirectUrl ? <Button type="primary" href={refused.redirectUrl}>Continue to the bank</Button> : null}
        style={{ paddingInline: 0 }}
      />
    </div>
  );

  if (invalid)  return centeredPage(
    <div style={{ background: '#fff', borderRadius: 16, padding: '40px clamp(16px, 6vw, 40px)', textAlign: 'center', maxWidth: 400 }}>
      <Result status="404" title="Invalid Link" subTitle="This referral link is not valid or has expired." style={{ paddingInline: 0 }} />
    </div>
  );

  if (submitted) return centeredPage(
    <div style={{ background: '#fff', borderRadius: 16, padding: 40, textAlign: 'center', maxWidth: 440 }}>
      <Result
        status="success"
        title="Application Submitted!"
        subTitle="Thank you! Your details have been received. Our team will be in touch shortly."
        extra={token ? null : (
          <Button icon={<ReloadOutlined />} onClick={() => { setSubmitted(false); form.resetFields(); setSelectedBank(lockedBank); setSelectedCard(null); setSelectedLoan(null); setSelectedBracket(null); setSelectedAccountType(visibleTabs[0].value === 'account_business' ? 'business_account' : null); setProductTab(visibleTabs[0].value); draftLeadIdRef.current = null; setDraftStatus(null); }}>
            Submit Another
          </Button>
        )}
      />
    </div>
  );

  const activeTabDef = PRODUCT_TABS.find(t => t.value === productTab) || PRODUCT_TABS[0];
  const accentColor = activeTabDef.activeBorder;

  return (
    <div style={{ minHeight: '100vh', boxSizing: 'border-box', background: 'linear-gradient(135deg,#f5f3ff 0%,#ede9fe 100%)', padding: '20px 16px', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center' }}>
      <style>{`
        .ref-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; align-items: start; }
        @media (max-width: 899px) {
          .ref-form-grid { grid-template-columns: minmax(0, 1fr); }
        }
        @media (max-width: 680px) {
          .ref-form-outer { border-radius: 14px !important; box-shadow: 0 4px 24px rgba(124,58,237,0.12) !important; }
          .ref-form-body { padding: 12px !important; }
        }
      `}</style>
      <div className="ref-form-outer" style={{ width: '100%', maxWidth: 1040, borderRadius: 20, overflow: 'hidden', boxShadow: '0 8px 48px rgba(124,58,237,0.15)' }}>

        {/* Client-facing header: this public page is the CLIENT's application (opened from the agent's link / QR). */}
        <div style={{ background: 'linear-gradient(120deg,#2F6BFF 0%,#6C4CF6 55%,#B04CF4 100%)', padding: '18px 20px', color: '#fff' }}>
          <img src="/mysilah.svg" alt="MySilah" style={{ height: 28, width: 'auto', objectFit: 'contain', background: '#fff', borderRadius: 8, padding: '4px 8px' }} />
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 12, lineHeight: 1.25 }}>{token ? 'Check your details and submit' : 'Apply for a credit card, loan or account'}</div>
        </div>

        {/* Two-column body */}
        <div className="ref-form-body" style={{ background: '#f8f9fc', padding: '16px' }}>
          {error && <Alert type="error" message={error} style={{ marginBottom: 12 }} showIcon />}

          <Form form={form} initialValues={linkValues || undefined} layout="vertical" onFinish={onFinish} onValuesChange={onValuesChange} size="middle">
            <div className="ref-form-grid">

              {/* LEFT — Client Info */}
              <div style={panelStyle}>
                <div style={sectionTitle}>
                  <div style={{ width: 26, height: 26, borderRadius: 7, background: '#f3e8ff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#7C3AED" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                  </div>
                  <span style={{ fontWeight: 700, fontSize: 13, color: '#1e1b4b' }}>Your details</span>
                </div>

                <Row gutter={10}>
                  <Col xs={24} sm={12}>
                    <Form.Item name="customerName" label="Full Name (as per Emirates ID)" rules={[{ required: true, message: 'Required' }]} style={MB}>
                      <Input placeholder="Mohammed Ahmed" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="phone" label="Mobile Number" rules={[{ required: true, message: 'Required' }, { validator: validateUAELocalPhone }]} style={MB}>
                      <Input
                        addonBefore={<span style={{ userSelect: 'none', pointerEvents: 'none', cursor: 'default' }}>🇦🇪 +971</span>}
                        placeholder="501234567"
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="email" label="Email" rules={[{ required: true, message: 'Required' }, { type: 'email', message: 'Invalid' }]} style={MB}>
                      <Input placeholder="you@email.com" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="salary" label="Salary (AED)" dependencies={['cardProduct']} rules={[{ required: true, message: 'Required' }, { type: 'number', min: 5000, message: 'Minimum salary is AED 5,000' }, ({ getFieldValue }) => ({
                      validator: async (_, v) => {
                        const card = cardProducts.find((c) => c._id === getFieldValue('cardProduct'));
                        const min = isSalaryBased(card?.commissionBrackets) ? lowestTierSalary(card.commissionBrackets) : null;
                        if (min != null && v != null && v < min) throw new Error(`Below this card's minimum salary of ${aed(min)}`);
                      },
                    })]} style={MB}>
                      <InputNumber onChange={(v) => syncTierToSalary(selectedCard, v)} min={0} step={500} placeholder="8000" style={{ width: '100%' }} formatter={v => v ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : ''} parser={v => `${v}`.replace(/,/g, '')} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="nationality" label="Nationality" style={MB}>
                      <Select placeholder="Select" showSearch optionFilterProp="label" options={NATIONALITIES.map(n => ({ value: n, label: n }))} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="city" label="City" style={MB}>
                      <Select showSearch optionFilterProp="label" placeholder="Select" options={CITIES.map(c => ({ value: c, label: c }))} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="companyName" label="Company" style={MB}>
                      <CompanyCombobox namesOnly />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="jobTitle" label="Job Title" style={MB}>
                      <Input placeholder="Sales Manager" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="yearsOfExperience" label="Length of Service (years)" style={MB}>
                      <InputNumber min={0} max={50} step={1} placeholder="3" style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                </Row>
              </div>

              {/* RIGHT — Product + Notes + Submit */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>

                {/* Product panel */}
                <div style={{ ...panelStyle, borderTopColor: accentColor }}>
                  <div style={sectionTitle}>
                    <div style={{ width: 26, height: 26, borderRadius: 7, background: activeTabDef.activeBg, color: activeTabDef.activeColor, fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background .2s' }}>
                      {activeTabDef.icon}
                    </div>
                    <span style={{ fontWeight: 700, fontSize: 13, color: '#1e1b4b' }}>Product</span>
                  </div>

                  {/* Type toggle — same 8 buttons as the agent New Lead page */}
                  <div style={{ display: token ? 'none' : 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginBottom: 12 }}>
                    {visibleTabs.map((opt) => {
                      const active = productTab === opt.value;
                      return (
                        <button key={opt.value} type="button" onClick={() => onProductTabChange(opt.value)}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                            padding: '7px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap',
                            fontWeight: active ? 700 : 500,
                            border: `2px solid ${active ? opt.activeBorder : '#e2e8f0'}`,
                            background: active ? opt.activeBg : '#f8fafc',
                            color: active ? opt.activeColor : '#94a3b8',
                            transition: 'all 0.15s',
                            boxShadow: active ? `0 2px 8px ${opt.activeBorder}30` : 'none',
                          }}
                        >
                          {opt.icon} {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  {noProductsForTab && (
                    <div style={{ background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: 8, padding: '14px 12px', textAlign: 'center', fontSize: 13, color: '#64748b', fontWeight: 600 }}>
                      No products available yet
                    </div>
                  )}

                  {/* Credit card fields */}
                  {!noProductsForTab && productType === 'credit_card' && (
                    <>
                      <Form.Item name="bank" label="Bank" initialValue={lockedBank ?? undefined} rules={[{ required: true, message: 'Select a bank' }]} style={MB}>
                        <Select
                          disabled={!!lockedBank}
                          loading={productsLoading} showSearch placeholder="Select bank"
                          filterOption={(input, opt) => opt.label?.toLowerCase().includes(input.toLowerCase())}
                          options={bankOptions}
                          onChange={onBankSelect}
                        />
                      </Form.Item>
                      <Form.Item name="cardProduct" label="Card Product" rules={[{ required: true, message: 'Select a card product' }]} style={MB}>
                        <Select
                          loading={productsLoading} showSearch placeholder={selectedBank ? 'Select card product' : 'Select a bank first'}
                          disabled={!selectedBank || !!token}
                          filterOption={(input, opt) => opt.label?.toLowerCase().includes(input.toLowerCase())}
                          options={filteredCardProducts.map(c => ({ value: c._id, label: c.name }))}
                          onChange={onCardSelect}
                        />
                      </Form.Item>
                      {selectedCard && activeBrackets.length > 0 && (
                        <Form.Item name="salaryBracket" label="Salary Bracket" rules={[{ required: true, message: 'Select salary bracket' }]} style={MB}>
                          <Select placeholder="Select minimum salary tier" options={activeBrackets} onChange={onBracketSelect} disabled={!!token || (cardSalaryBased && salaryEntered)} />
                        </Form.Item>
                      )}
                      {selectedCard && (
                        <div style={{ background: '#f8faff', border: '1px solid #ede9fe', borderRadius: 8, padding: '8px 10px', marginBottom: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            {selectedCard.cardImage && (
                              <img src={`${UPLOADS_BASE}/card-images/${selectedCard.cardImage}`} alt={selectedCard.name} style={{ width: 68, height: 44, objectFit: 'contain', borderRadius: 5, border: '1px solid #dde3f5', flexShrink: 0 }} />
                            )}
                            <div style={{ flex: 1 }}>
                              <div style={{ fontWeight: 700, fontSize: 12, color: '#1e1b4b' }}>{selectedCard.bank?.name}</div>
                              <div style={{ fontSize: 11, color: '#64748b' }}>{cardTypeLabel(cardTypeLabels, selectedCard.cardType)}</div>
                              {selectedBracket?.feeType && (
                                <span style={{ display: 'inline-block', marginTop: 2, fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: feeTypeColors(selectedBracket.feeType).bg, color: feeTypeColors(selectedBracket.feeType).text, border: `1px solid ${feeTypeColors(selectedBracket.feeType).border}` }}>
                                  {feeTypeLabel(selectedBracket.feeType)}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                      {salaryBelowCardMin && (
                        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '8px 10px', marginBottom: 8, fontSize: 12, color: '#b91c1c', fontWeight: 600 }}>
                          Your salary is below this card's minimum of {aed(lowestTierSalary(selectedCard.commissionBrackets))}. {token ? 'Please ask your agent for another card.' : 'Please choose another card.'}
                        </div>
                      )}
                    </>
                  )}

                  {/* Loan fields */}
                  {!noProductsForTab && productType === 'loan' && (
                    <>
                      <Form.Item name="bank" label="Bank" initialValue={lockedBank ?? undefined} rules={[{ required: true, message: 'Select a bank' }]} style={MB}>
                        <Select
                          disabled={!!lockedBank}
                          loading={productsLoading} showSearch placeholder="Select bank"
                          filterOption={(input, opt) => opt.label?.toLowerCase().includes(input.toLowerCase())}
                          options={bankOptions}
                          onChange={onBankSelect}
                        />
                      </Form.Item>
                      <Form.Item name="loanProduct" label="Loan Product" rules={[{ required: true, message: 'Select a loan product' }]} style={MB}>
                        <Select
                          loading={productsLoading} showSearch placeholder={selectedBank ? 'Select loan product' : 'Select a bank first'}
                          disabled={!selectedBank || !!token}
                          filterOption={(input, opt) => opt.label?.toLowerCase().includes(input.toLowerCase())}
                          options={filteredLoanProducts.map(l => ({ value: l._id, label: l.name }))}
                          onChange={onLoanSelect}
                        />
                      </Form.Item>
                      {selectedLoan && (
                        <div style={{ background: '#f0fdf4', borderRadius: 8, border: '1px solid #bbf7d0', padding: '8px 12px', marginBottom: 8, display: 'flex', gap: 16, alignItems: 'center' }}>
                          {productImageUrl('loan', selectedLoan) && (
                            <img src={productImageUrl('loan', selectedLoan)} alt={selectedLoan.name} style={{ width: 68, height: 44, objectFit: 'contain', borderRadius: 5, border: '1px solid #bbf7d0', flexShrink: 0 }} />
                          )}
                          <div><div style={{ fontSize: 10, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 1 }}>Bank</div><div style={{ fontWeight: 700, fontSize: 12, color: '#1e1b4b' }}>{selectedLoan.bank?.name}</div></div>
                          <div><div style={{ fontSize: 10, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 1 }}>Category</div><div style={{ fontWeight: 700, fontSize: 12, color: '#1e1b4b' }}>{loanCategoryLabel(selectedLoan.loanCategory)}</div></div>
                        </div>
                      )}
                      {/* Mortgage leads need New vs Buyout so they follow the right steps. */}
                      {loanGroup === 'mortgage' && (
                        <Form.Item name="loanType" label="Mortgage Type" rules={[{ required: true, message: 'Select mortgage type' }]} style={MB}>
                          <Select
                            disabled={!!token}
                            placeholder="Select mortgage type"
                            options={[
                              { value: 'mortgage_new',    label: 'New Mortgage' },
                              { value: 'mortgage_buyout', label: 'Mortgage Buyout' },
                            ]}
                          />
                        </Form.Item>
                      )}
                      <Form.Item name="loanAmount" label="Amount (AED)" rules={[{ required: true, message: 'Required' }]} style={MB}>
                        <InputNumber disabled={!!token} min={1} step={1000} style={{ width: '100%' }} placeholder="100000" />
                      </Form.Item>
                    </>
                  )}

                  {/* Account fields */}
                  {!noProductsForTab && productType === 'account' && (
                    <>
                      {accountGroup === 'personal' && (
                        <Form.Item name="accountType" label="Account Type" rules={[{ required: true, message: 'Select account type' }]} style={MB}>
                          <Select
                            placeholder="Select account type"
                            options={accountTypeOptions}
                            onChange={(v) => { setSelectedAccountType(v); form.resetFields(['accountProduct']); }}
                          />
                        </Form.Item>
                      )}
                      <Form.Item name="accountProduct" label="Account Product" rules={[{ required: true, message: 'Select an account product' }]} style={MB}>
                        <Select
                          loading={productsLoading} showSearch
                          placeholder={selectedAccountType ? 'Select account product' : 'Select account type first'}
                          disabled={!selectedAccountType}
                          filterOption={(input, opt) => opt.label?.toLowerCase().includes(input.toLowerCase())}
                          options={accountOptions}
                        />
                      </Form.Item>
                      {productImageUrl('account', selectedAccountProduct) && (
                        <div style={{ background: '#f8faff', border: '1px solid #ede9fe', borderRadius: 8, padding: '8px 10px', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 10 }}>
                          <img src={productImageUrl('account', selectedAccountProduct)} alt={selectedAccountProduct.name} style={{ width: 68, height: 44, objectFit: 'contain', borderRadius: 5, border: '1px solid #dde3f5', flexShrink: 0 }} />
                          <div style={{ fontWeight: 700, fontSize: 12, color: '#1e1b4b' }}>{selectedAccountProduct.bank?.name}</div>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Submit */}
                <div style={{ ...panelStyle, borderTopColor: '#e2e8f0' }}>
                  {draftStatus === 'saving' && (
                    <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 8, textAlign: 'center' }}>Saving details…</div>
                  )}
                  {draftStatus === 'saved' && (
                    <div style={{ fontSize: 11, color: '#16a34a', marginBottom: 8, textAlign: 'center' }}>✓ Details saved</div>
                  )}
                  <p style={{ fontSize: 12, color: '#64748b', textAlign: 'center', margin: '0 0 12px', lineHeight: 1.65 }}>
                    By Clicking, I declare that I am a resident of UAE and holding a valid Visa and agree to the website{' '}
                    <a href="https://mysilah.ae/privacy-policy.html" target="_blank" rel="noreferrer" style={{ color: '#2563eb', textDecoration: 'none' }}>Privacy Policy</a>
                    {' '}and{' '}
                    <a href="https://mysilah.ae/terms.html" target="_blank" rel="noreferrer" style={{ color: '#2563eb', textDecoration: 'none' }}>Terms of Use</a>.
                  </p>
                  <Button
                    type="primary" htmlType="submit" loading={submitting} icon={<SendOutlined />} size="large"
                    style={{ width: '100%', background: 'linear-gradient(90deg,#7C3AED,#0EA5E9)', border: 'none', fontWeight: 700, boxShadow: '0 4px 14px rgba(124,58,237,0.35)' }}
                  >
                    Submit
                  </Button>
                </div>

              </div>
            </div>
          </Form>
        </div>
      </div>
    </div>
  );
}
