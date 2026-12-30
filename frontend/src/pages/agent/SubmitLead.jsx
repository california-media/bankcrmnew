import { useEffect, useRef, useState } from 'react';
import {
  Card, Form, Input, Select, Button, Typography, Row, Col, message,
  Space, InputNumber, Segmented, Descriptions, Modal, Alert, Grid,
} from 'antd';
import { ArrowLeftOutlined, CreditCardOutlined, BankOutlined, SendOutlined, LinkOutlined } from '@ant-design/icons';
import { PRODUCT_TABS, loanGroupOf, accountGroupOf, loanCategoryLabel } from '../../utils/productTabs';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { loanRewardAmount, ownLeadReward } from '../../utils/reward';
import api from '../../api/client';
import { feeTypeLabel, feeTypeColors } from '../../utils/cardFee';
import { validateUAELocalPhone, toFullUAEPhone } from '../../utils/validatePhone';
import { NATIONALITIES, CITIES } from '../../utils/customerOptions';
import { aed, aedSymbol, aedText } from '../../utils/dirham';
import { isSalaryBased, sortTiers, lowestTierSalary, tierForSalary, tierRangeText } from '../../utils/salaryTiers';
import CompanyCombobox from '../../components/CompanyCombobox';
import ClawbackPolicyModal from '../../components/ClawbackPolicyModal';
import CustomerLinkActions from '../../components/CustomerLinkActions';
import { needsCustomerLink, customerLinkUrl } from '../../utils/customerLink';
import productImageUrl from '../../utils/productImage';
import { useCardTypeLabels, cardTypeLabel } from '../../utils/cardTypes';


const API_BASE = import.meta.env.VITE_API_URL?.replace(/\/api$/, '') || 'http://localhost:5000';
const UPLOADS_BASE = import.meta.env.VITE_UPLOADS_BASE || `${API_BASE}/uploads`;


// Some loanCategory values map to exactly one Loan Type (the process-flow
// field) — no real choice for the agent, so it's set automatically instead of
// shown as a dropdown. 'mortgage' maps to two, since the same mortgage
// product can serve either a fresh purchase or a buyout/refinance — that's a
// genuine choice, so it stays a visible dropdown. Categories not listed here
// (personal/business/investor/buyout/fresh/pdc/stl) fall back to the
// original group-based lists below.
const LOAN_TYPE_OPTIONS_BY_CATEGORY = {
  auto_loan: [{ value: 'auto_loan', label: 'Auto Loan' }],
  pos_loan: [{ value: 'pos_loan', label: 'POS Loan' }],
  mortgage: [
    { value: 'mortgage_new', label: 'Mortgage Loan (New)' },
    { value: 'mortgage_buyout', label: 'Mortgage Loan (Buyout)' },
  ],
};

const TERMS = `TERMS AND CONDITIONS FOR LEAD SUBMISSION

1. Accuracy of Information
   You confirm that all client information provided (name, phone number, salary, and product selection) is accurate and obtained with the client's knowledge and consent.

2. Client Consent
   You confirm that the client has agreed to be contacted by the agency regarding the selected financial product.

3. Data Privacy
   Client data will be used solely for processing this lead and will be handled in accordance with applicable data protection regulations.

4. No Duplicate Submissions
   You confirm this lead has not been previously submitted through this or any other channel.

5. Agent Responsibility
   You acknowledge responsibility for the quality and authenticity of the lead. Submitting false or duplicate leads may result in account suspension.

6. Commission Terms
   Commission eligibility is subject to the agency's approval and the successful disbursement of the financial product. Rates are subject to change.

6a. Card Fee — Free*(T&C)
   Where a card product is marked "Free*(T&C)", the annual fee is waived for the first year only. From the second year onwards, charges will be applied in accordance with the issuing bank's policy. The client must be informed of this before submission.

7. Compliance
   This submission must comply with all applicable UAE Central Bank regulations and the agency's internal compliance policies.

By accepting these terms, you confirm all above conditions are met and authorize submission of this lead to the agency.`;

function buildBracketOptions(brackets) {
  if (!brackets || brackets.length === 0) return [];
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
              color: feeTypeColors(b.feeType).text,
              border: `1px solid ${feeTypeColors(b.feeType).border}`,
            }}>
              {feeTypeLabel(b.feeType)}
            </span>
          )}
        </span>
      ),
      payable: b.payable,
      agencyOverride: b.agencyOverride,
      agencyOverridePct: b.agencyOverridePct,
      feeType: b.feeType,
    }));
}

const { useBreakpoint } = Grid;

function SubmitLead() {
  const cardTypeLabels = useCardTypeLabels();
  const screens = useBreakpoint();
  // Client and Product panels sit side by side from lg up; below that they stack.
  const stacked = !screens.lg;
  const [submitting, setSubmitting]     = useState(false);
  const [productType, setProductType]   = useState('credit_card');
  const [cardProducts, setCardProducts] = useState([]);
  const [loanProducts, setLoanProducts] = useState([]);
  const [selectedCard, setSelectedCard] = useState(null);
  const [selectedLoan, setSelectedLoan] = useState(null);
  const [selectedBracket, setSelectedBracket] = useState(null);
  const [selectedBankId, setSelectedBankId] = useState(null);
  const [selectedLoanGroup, setSelectedLoanGroup] = useState(null);
  const [accountProducts, setAccountProducts] = useState([]);
  const [selectedAccount, setSelectedAccount] = useState(null);
  const [selectedAccountType, setSelectedAccountType] = useState(null);
  const [selectedAccountGroup, setSelectedAccountGroup] = useState(null);
  const [loading, setLoading]           = useState(false);
  const [termsOpen, setTermsOpen]       = useState(false);
  const [pendingValues, setPendingValues] = useState(null);
  // Clawback Policy: agents, super agents and agencies accept it once (again
  // only if the super admin changes the text) before the Terms step.
  const [clawback, setClawback]         = useState(null);
  const [clawbackOpen, setClawbackOpen] = useState(false);
  const [customerLink, setCustomerLink] = useState(null);
  const navigate = useNavigate();
  const user = useSelector((state) => state.auth.user);
  const [form] = Form.useForm();
  const salary = Form.useWatch('salary', form);
  const loanAmount = Form.useWatch('loanAmount', form);
  const loanRewardAed = productType === 'loan' ? loanRewardAmount(selectedBracket, loanAmount, user?.isSuperAgent) : null;
  // Salary-based cards (2+ tiers): the salary field picks the tier live,
  // no manual Salary Bracket pick.
  const cardSalaryBased = productType === 'credit_card' && isSalaryBased(selectedCard?.commissionBrackets);
  const salaryEntered = salary != null && salary !== '';
  const cardMinSalary = cardSalaryBased ? lowestTierSalary(selectedCard.commissionBrackets) : null;
  const salaryBelowCardMin = cardSalaryBased && salaryEntered && !tierForSalary(selectedCard.commissionBrackets, salary);

  // A product on the referral form is submitted by the customer: the agent gets a link to send instead.
  const chosenProduct = productType === 'credit_card' ? selectedCard : productType === 'loan' ? selectedLoan : null;
  const sendsLink = needsCustomerLink(user?.role, chosenProduct);

  const resetProduct = () => {
    setSelectedCard(null);
    setSelectedLoan(null);
    setSelectedAccount(null);
    setSelectedAccountType(null);
    setSelectedBracket(null);
    setSelectedBankId(null);
    setSelectedLoanGroup(null);
    setSelectedAccountGroup(null);
    form.resetFields(['bank', 'cardProduct', 'loanProduct', 'loanAmount', 'loanType', 'loanGroup', 'salaryBracket', 'accountProduct', 'accountType']);
  };

  // One button grid covers all 8 product types. 'loan_<group>' tabs set
  // productType 'loan' plus the loan group; 'account_<group>' tabs set
  // productType 'account' plus the account group. The lead payload shape is
  // unchanged (productType / loanType / accountType as before).
  const selectProductTab = (tab) => {
    resetProduct();
    if (tab === 'credit_card') {
      setProductType('credit_card');
      return;
    }
    if (tab.startsWith('account_')) {
      const group = tab.slice('account_'.length);
      setProductType('account');
      setSelectedAccountGroup(group);
      if (group === 'business') setSelectedAccountType('business_account');
      return;
    }
    setProductType('loan');
    setSelectedLoanGroup(tab.slice('loan_'.length));
  };

  const activeTab = productType === 'credit_card'
    ? 'credit_card'
    : productType === 'account'
    ? (selectedAccountGroup ? `account_${selectedAccountGroup}` : null)
    : (selectedLoanGroup ? `loan_${selectedLoanGroup}` : null);

  const groupAccountProducts = accountProducts.filter((a) => accountGroupOf(a.accountCategory) === selectedAccountGroup);

  // Unique banks from loaded products for the current product type
  const bankOptions = (() => {
    const source = productType === 'credit_card'
      ? cardProducts
      : loanProducts.filter((l) => loanGroupOf(l.loanCategory) === selectedLoanGroup);
    const seen = new Set();
    return source
      .filter((p) => p.bank?._id)
      .reduce((acc, p) => {
        if (!seen.has(p.bank._id)) {
          seen.add(p.bank._id);
          acc.push({ value: p.bank._id, label: p.bank.name });
        }
        return acc;
      }, [])
      .sort((a, b) => a.label.localeCompare(b.label));
  })();

  // Selected button has nothing the agent can pick (no visible products,
  // or none with a bank) — show a message instead of empty dropdowns.
  const noProductsForTab = !loading && activeTab !== null && (
    productType === 'account' ? groupAccountProducts.length === 0 : bankOptions.length === 0
  );

  const onBankChange = (bankId) => {
    setSelectedBankId(bankId);
    setSelectedCard(null);
    setSelectedLoan(null);
    setSelectedBracket(null);
    form.resetFields(['cardProduct', 'loanProduct', 'loanAmount', 'loanType', 'salaryBracket']);
  };

  const autoSelectMinBracket = (brackets) => {
    if (!brackets || brackets.length === 0) { setSelectedBracket(null); form.resetFields(['salaryBracket']); return; }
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
    // Auto-loan/POS-loan products have exactly one valid Loan Type — set it
    // directly instead of asking the agent to pick from a 1-item dropdown.
    // Everything else (including mortgage's genuine New/Buyout choice)
    // resets so the agent picks explicitly via the rendered dropdown.
    const fixed = loan ? LOAN_TYPE_OPTIONS_BY_CATEGORY[loan.loanCategory] : null;
    if (fixed && fixed.length === 1) {
      form.setFieldValue('loanType', fixed[0].value);
    } else {
      form.resetFields(['loanType']);
    }
  };

  const onAccountSelect = (id) => {
    const account = accountProducts.find((a) => a._id === id) || null;
    setSelectedAccount(account);
    autoSelectMinBracket(account?.commissionBrackets);
  };

  // "Refer a client" on the Products page opens this page with
  // ?productType=&productId= — once the product lists load, pick the
  // matching button, bank and product. The agent can still change them.
  const [searchParams, setSearchParams] = useSearchParams();
  const preselectDone = useRef(false);
  const applyPreselect = (cards, loans, accounts) => {
    const type = searchParams.get('productType');
    const id = searchParams.get('productId');
    if (preselectDone.current || !type || !id) return;
    preselectDone.current = true;
    // Drop the params so a later reset/reload starts clean.
    setSearchParams({}, { replace: true });
    const unavailable = () => message.info('That product is no longer available. Please pick one below.');

    if (type === 'credit_card') {
      const card = cards.find((c) => c._id === id);
      if (!card?.bank?._id) return unavailable();
      selectProductTab('credit_card');
      setSelectedBankId(card.bank._id);
      form.setFieldsValue({ bank: card.bank._id, cardProduct: card._id });
      setSelectedCard(card);
      if (isSalaryBased(card.commissionBrackets)) syncTierToSalary(card, form.getFieldValue('salary'));
      else autoSelectMinBracket(card.commissionBrackets);
    } else if (type === 'loan') {
      const loan = loans.find((l) => l._id === id);
      if (!loan?.bank?._id) return unavailable();
      selectProductTab(`loan_${loanGroupOf(loan.loanCategory)}`);
      setSelectedBankId(loan.bank._id);
      form.setFieldsValue({ bank: loan.bank._id, loanProduct: loan._id });
      setSelectedLoan(loan);
      autoSelectMinBracket(loan.commissionBrackets);
      const fixed = LOAN_TYPE_OPTIONS_BY_CATEGORY[loan.loanCategory];
      if (fixed && fixed.length === 1) form.setFieldValue('loanType', fixed[0].value);
    } else if (type === 'account') {
      const account = accounts.find((a) => a._id === id);
      if (!account) return unavailable();
      const accountType = `${account.accountCategory}_account`;
      selectProductTab(`account_${accountGroupOf(account.accountCategory)}`);
      setSelectedAccountType(accountType);
      form.setFieldsValue({ accountType, accountProduct: account._id });
      setSelectedAccount(account);
      autoSelectMinBracket(account.commissionBrackets);
    }
  };

  // Load products once (below the handlers so applyPreselect is defined).
  useEffect(() => {
    setLoading(true);
    Promise.all([api.get('/card-products'), api.get('/loan-products'), api.get('/account-products')])
      .then(([cardsRes, loansRes, accountsRes]) => {
        const cards    = cardsRes.data.filter((c) => c.isActive && c.agentVisible !== false && c.bank?.isActive !== false);
        const loans    = loansRes.data.filter((l) => l.isActive && l.agentVisible !== false && l.bank?.isActive !== false);
        const accounts = accountsRes.data.filter((a) => a.isActive && a.agentVisible !== false && a.bank?.isActive !== false);
        setCardProducts(cards);
        setLoanProducts(loans);
        setAccountProducts(accounts);
        applyPreselect(cards, loans, accounts);
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount
  }, []);

  const onBracketSelect = (minSalary) => {
    const product  = productType === 'credit_card' ? selectedCard : selectedLoan;
    const brackets = product?.commissionBrackets || [];
    setSelectedBracket(brackets.find((b) => b.minimumSalary === minSalary) || null);
  };

  const activeBrackets = productType === 'credit_card'
    ? buildBracketOptions(selectedCard?.commissionBrackets)
    : buildBracketOptions(selectedLoan?.commissionBrackets);

  const fetchClawbackStatus = () => api.get('/legal/clawback/status')
    .then(({ data }) => { setClawback(data); return data; })
    // If the status can't be loaded, don't block the agent from submitting.
    .catch(() => null);

  const submitsLeads = user?.role === 'agent' || user?.role === 'agency';

  useEffect(() => {
    if (submitsLeads) fetchClawbackStatus();
  }, [submitsLeads]);

  const onFormSubmit = async () => {
    let values;
    try {
      values = await form.validateFields();
    } catch { return; /* validation errors shown inline */ }
    setPendingValues(values);
    const status = clawback || (submitsLeads ? await fetchClawbackStatus() : null);
    if (status?.required && !status.accepted) setClawbackOpen(true);
    else setTermsOpen(true);
  };

  const onClawbackAccepted = (result) => {
    setClawback((c) => ({ ...c, accepted: true, acceptedAt: result.acceptedAt, version: result.version }));
    setClawbackOpen(false);
    setTermsOpen(true);
  };

  const onTermsConfirm = async () => {
    setTermsOpen(false);
    setSubmitting(true);
    try {
      const values  = pendingValues;
      const payload = {
        customerName: values.customerName,
        phone:        toFullUAEPhone(values.phone),
        productType,
        notes:        values.notes,
      };
      payload.email         = values.email;
      payload.customerSalary = values.salary;
      if (values.salaryBracket != null) payload.salaryBracket = values.salaryBracket;
      if (values.nationality)         payload.nationality        = values.nationality;
      if (values.city)                payload.city               = values.city;
      if (values.visaType)            payload.visaType           = values.visaType;
      if (values.companyName)         payload.companyName        = values.companyName;
      if (values.jobTitle)            payload.jobTitle           = values.jobTitle;
      if (values.yearsOfExperience != null) payload.yearsOfExperience = values.yearsOfExperience;
      if (productType === 'credit_card') payload.cardProduct = values.cardProduct;
      if (productType === 'loan') {
        payload.loanProduct = values.loanProduct;
        payload.loanAmount  = values.loanAmount;
        if (values.loanType) payload.loanType = values.loanType;
      }
      if (productType === 'account') {
        payload.accountProduct = values.accountProduct;
        // Business Account sets its type automatically (no dropdown shown).
        const accountType = values.accountType || selectedAccountType;
        if (accountType) payload.accountType = accountType;
      }

      if (sendsLink) {
        const { data } = await api.post('/leads/customer-links', payload);
        setCustomerLink(data);
        return;
      }

      const { data: lead } = await api.post('/leads', payload);
      await api.post(`/leads/${lead._id}/send-to-agency`);

      message.success('Lead submitted to agency successfully.');
      navigate(user?.role === 'agency' ? '/agency/leads' : '/agent/leads');
    } catch (err) {
      message.error(err.response?.data?.message || (sendsLink ? 'Could not make the link' : 'Submission failed'));
    } finally {
      setSubmitting(false);
    }
  };

  const cardOptions = cardProducts
    .filter((c) => !selectedBankId || c.bank?._id === selectedBankId)
    .map((c) => ({
      value: c._id,
      label: c.name,
      searchText: `${c.name} ${c.bank?.name || ''} ${c.cardType}`.toLowerCase(),
    }));

  const loanOptions = loanProducts
    .filter((l) => loanGroupOf(l.loanCategory) === selectedLoanGroup)
    .filter((l) => !selectedBankId || l.bank?._id === selectedBankId)
    .map((l) => ({
      value: l._id,
      label: l.name,
      searchText: `${l.name} ${l.bank?.name || ''} ${l.loanCategory}`.toLowerCase(),
    }));

  return (
    <>

      <Form form={form} layout="vertical">
        <Row gutter={12} align="stretch">
          {/* LEFT — Client */}
          <Col xs={24} lg={13} xl={14}>
            <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e8ecf4', borderTop: '3px solid #7C3AED', boxShadow: '0 4px 18px rgba(124,58,237,0.08)', padding: '14px 18px', height: '100%' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid #f1f5f9' }}>
                <div style={{ width: 28, height: 28, borderRadius: 8, background: '#f3e8ff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#7C3AED" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                </div>
                <div style={{ fontWeight: 700, fontSize: 14, color: '#1e1b4b' }}>Client Information</div>
              </div>

              <Row gutter={[10, 0]}>
                <Col xs={24} sm={12}>
                  <Form.Item name="customerName" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Full Name (as per Emirates ID) <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Name required' }]} style={{ marginBottom: 10 }}>
                    <Input size="middle" placeholder="Mohammed Ahmed" style={{ borderRadius: 8 }} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12}>
                  <Form.Item name="phone" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Mobile Number <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Phone required' }, { validator: validateUAELocalPhone }]} style={{ marginBottom: 10 }}>
                    <Input
                      size="middle"
                      addonBefore={<span style={{ userSelect: 'none', pointerEvents: 'none', cursor: 'default' }}>🇦🇪 +971</span>}
                      placeholder="501234567"
                      style={{ borderRadius: 8 }}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} sm={12}>
                  <Form.Item name="email" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Email <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Email required' }, { type: 'email', message: 'Invalid email' }]} style={{ marginBottom: 10 }}>
                    <Input size="middle" placeholder="client@email.com" style={{ borderRadius: 8 }} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12}>
                  <Form.Item name="salary" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Monthly Salary (min {aed(5000)}) <span style={{ color: '#ef4444' }}>*</span></span>} dependencies={['cardProduct']} rules={[{ required: true, message: 'Salary required' }, { type: 'number', min: 5000, message: <>Minimum salary is {aed(5000)}</> }, ({ getFieldValue }) => ({
                    validator: async (_, v) => {
                      const card = cardProducts.find((c) => c._id === getFieldValue('cardProduct'));
                      const min = isSalaryBased(card?.commissionBrackets) ? lowestTierSalary(card.commissionBrackets) : null;
                      if (min != null && v != null && v < min) throw new Error(`Below this card's minimum salary of ${aedText(min)}`);
                    },
                  })]} style={{ marginBottom: 10 }}>
                    <InputNumber size="middle" min={0} step={500} style={{ width: '100%', borderRadius: 8 }} placeholder="e.g. 8000" onChange={(v) => syncTierToSalary(selectedCard, v)} formatter={v => v ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : ''} parser={v => v.replace(/,/g, '')} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12}>
                  <Form.Item name="nationality" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Nationality</span>} style={{ marginBottom: 10 }}>
                    <Select size="middle" showSearch allowClear placeholder="Select nationality" options={NATIONALITIES} filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12}>
                  <Form.Item name="city" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>City</span>} style={{ marginBottom: 10 }}>
                    <Select showSearch optionFilterProp="label" size="middle" allowClear placeholder="Select city" options={CITIES} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12}>
                  <Form.Item name="companyName" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Company</span>} style={{ marginBottom: 10 }}>
                    <CompanyCombobox size="middle" style={{ borderRadius: 8 }} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12}>
                  <Form.Item name="jobTitle" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Job Title</span>} style={{ marginBottom: 10 }}>
                    <Input size="middle" placeholder="Sales Manager" style={{ borderRadius: 8 }} />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12}>
                  <Form.Item name="yearsOfExperience" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Length of Service (yrs)</span>} style={{ marginBottom: 10 }}>
                    <InputNumber size="middle" min={0} max={60} style={{ width: '100%', borderRadius: 8 }} placeholder="0" />
                  </Form.Item>
                </Col>
                <Col xs={24}>
                  <Form.Item name="notes" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Notes</span>} style={{ marginBottom: 4 }}>
                    <Input.TextArea rows={2} placeholder="Anything the agency should know about this client." style={{ borderRadius: 8, resize: 'none' }} />
                  </Form.Item>
                </Col>
              </Row>
            </div>
          </Col>

          {/* RIGHT — Product */}
          <Col xs={24} lg={11} xl={10}>
            <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e8ecf4', borderTop: '3px solid #7C3AED', boxShadow: '0 4px 18px rgba(124,58,237,0.08)', padding: '14px 18px', height: stacked ? 'auto' : '100%', marginTop: stacked ? 16 : 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, paddingBottom: 8, borderBottom: '1px solid #f1f5f9' }}>
                <div style={{ width: 28, height: 28, borderRadius: 8, background: productType === 'credit_card' ? '#f3e8ff' : '#f0fdf4', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background 0.2s' }}>
                  {productType === 'credit_card'
                    ? <CreditCardOutlined style={{ color: '#7C3AED', fontSize: 14 }} />
                    : <BankOutlined style={{ color: '#16a34a', fontSize: 14 }} />
                  }
                </div>
                <div style={{ fontWeight: 700, fontSize: 14, color: '#1e1b4b' }}>Product</div>
              </div>

              <div style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: '#64748b', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.6 }}>Type</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                  {PRODUCT_TABS.map((opt) => {
                    const active = activeTab === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => selectProductTab(opt.value)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                          padding: '7px 10px', borderRadius: 8, whiteSpace: 'nowrap',
                          border: active ? `2px solid ${opt.activeBorder}` : '2px solid #e2e8f0',
                          background: active ? opt.activeBg : '#f8fafc',
                          color: active ? opt.activeColor : '#94a3b8',
                          fontWeight: active ? 700 : 500, fontSize: 13, cursor: 'pointer',
                          transition: 'all 0.15s',
                          boxShadow: active ? `0 2px 10px ${opt.activeBorder}35` : 'none',
                        }}
                      >
                        <span style={{ fontSize: 14 }}>{opt.icon}</span>
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {noProductsForTab && (
                <div style={{ background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: 8, padding: '14px 12px', textAlign: 'center', fontSize: 13, color: '#64748b', fontWeight: 600 }}>
                  No products available yet
                </div>
              )}

              {!noProductsForTab && productType === 'credit_card' && (
                <>
                  <Form.Item name="bank" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Bank <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select a bank' }]} style={{ marginBottom: 10 }}>
                    <Select size="middle" showSearch allowClear filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())} placeholder="Select bank" options={bankOptions} onChange={onBankChange} loading={loading} />
                  </Form.Item>
                  <Form.Item name="cardProduct" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Card Product <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select a card' }]} style={{ marginBottom: 10 }}>
                    <Select size="middle" loading={loading} showSearch disabled={!selectedBankId} filterOption={(input, opt) => opt.searchText?.includes(input.toLowerCase())} placeholder={selectedBankId ? 'Select card product' : 'Select a bank first'} options={cardOptions} onChange={onCardSelect} />
                  </Form.Item>
                  {selectedCard && (
                    <div style={{ background: '#f8faff', borderRadius: 8, border: '1px solid #ede9fe', padding: '8px 10px', marginBottom: 10 }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        {selectedCard.cardImage && (
                          <img src={`${UPLOADS_BASE}/card-images/${selectedCard.cardImage}`} alt={selectedCard.name} style={{ width: 72, height: 46, objectFit: 'contain', borderRadius: 5, border: '1px solid #dde3f5', flexShrink: 0 }} />
                        )}
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 700, fontSize: 12, color: '#1e1b4b' }}>{selectedCard.bank?.name}</div>
                          <div style={{ fontSize: 11, color: '#64748b' }}>{cardTypeLabel(cardTypeLabels, selectedCard.cardType)}</div>
                          {selectedBracket?.feeType && (
                            <span style={{ display: 'inline-block', marginTop: 3, fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: feeTypeColors(selectedBracket.feeType).bg, color: feeTypeColors(selectedBracket.feeType).text, border: `1px solid ${feeTypeColors(selectedBracket.feeType).border}` }}>
                              {feeTypeLabel(selectedBracket.feeType)}
                            </span>
                          )}
                        </div>
                      </div>
                      {/* Cashback category pills — hidden on agent side per request, keep code for later restore
                      {selectedCard.cashbackCategories?.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                          {selectedCard.cashbackCategories.map((c, idx) => {
                            const label = c.category?.name || (typeof c.category === 'string' ? c.category : `Cat ${idx + 1}`);
                            return (
                              <span key={c.category?._id || c.category || idx} style={{ fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: '#eef2ff', color: '#4338ca', border: '1px solid #c7d2fe' }}>
                                {label}{c.rate != null ? ` ${c.rate}%` : ''}
                              </span>
                            );
                          })}
                        </div>
                      )}
                      */}
                    </div>
                  )}
                  {selectedCard && activeBrackets.length > 0 && (
                    <Form.Item name="salaryBracket" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Salary Bracket <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select salary bracket' }]} style={{ marginBottom: 10 }}>
                      <Select size="middle" placeholder="Select minimum salary tier" options={activeBrackets} onChange={onBracketSelect} disabled={cardSalaryBased && salaryEntered} />
                    </Form.Item>
                  )}
                  {salaryBelowCardMin ? (
                    <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: '#b91c1c', fontWeight: 600 }}>
                      Client salary is below this card's minimum of {aed(cardMinSalary)}. Choose another card.
                    </div>
                  ) : selectedBracket && (
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '8px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 12, color: '#15803d', fontWeight: 600 }}>Estimated Reward</span>
                        <span style={{ fontSize: 16, fontWeight: 800, color: '#15803d' }}>{aed(ownLeadReward(selectedBracket, 'credit_card', user?.isSuperAgent))}</span>
                      </div>
                      {cardSalaryBased && (
                        <div style={{ fontSize: 11, color: '#15803d', marginTop: 2 }}>
                          Salary tier <span style={{ whiteSpace: 'nowrap' }}>{aedSymbol()}{tierRangeText(selectedCard.commissionBrackets, selectedBracket.minimumSalary)}</span>
                          {!salaryEntered && ' — enter Monthly Salary for the exact reward'}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {!noProductsForTab && productType === 'loan' && (
                <>
                  <Form.Item name="bank" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Bank <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select a bank' }]} style={{ marginBottom: 10 }}>
                    <Select size="middle" showSearch allowClear disabled={!selectedLoanGroup} filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())} placeholder={selectedLoanGroup ? 'Select bank' : 'Select loan category first'} options={bankOptions} onChange={onBankChange} loading={loading} />
                  </Form.Item>
                  <Form.Item name="loanProduct" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Loan Product <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select a loan' }]} style={{ marginBottom: 10 }}>
                    <Select size="middle" loading={loading} showSearch disabled={!selectedBankId} filterOption={(input, opt) => opt.searchText?.includes(input.toLowerCase())} placeholder={selectedBankId ? 'Select loan product' : 'Select a bank first'} options={loanOptions} onChange={onLoanSelect} />
                  </Form.Item>
                  {selectedLoan && (
                    <div style={{ background: '#f0fdf4', borderRadius: 8, border: '1px solid #bbf7d0', padding: '8px 12px', marginBottom: 10, display: 'flex', gap: 16, alignItems: 'center' }}>
                      {productImageUrl('loan', selectedLoan) && (
                        <img src={productImageUrl('loan', selectedLoan)} alt={selectedLoan.name} style={{ width: 72, height: 46, objectFit: 'contain', borderRadius: 5, border: '1px solid #bbf7d0', flexShrink: 0 }} />
                      )}
                      <div><div style={{ fontSize: 10, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 1 }}>Bank</div><div style={{ fontWeight: 700, fontSize: 12, color: '#1e1b4b' }}>{selectedLoan.bank?.name}</div></div>
                      <div><div style={{ fontSize: 10, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 1 }}>Category</div><div style={{ fontWeight: 700, fontSize: 12, color: '#1e1b4b' }}>{loanCategoryLabel(selectedLoan.loanCategory)}</div></div>
                    </div>
                  )}
                  {selectedLoan && activeBrackets.length > 0 && (
                    <Form.Item name="salaryBracket" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Salary Bracket <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select salary bracket' }]} style={{ marginBottom: 10 }}>
                      <Select size="middle" placeholder="Select minimum salary tier" options={activeBrackets} onChange={onBracketSelect} />
                    </Form.Item>
                  )}
                  {selectedBracket && (
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                      <span style={{ fontSize: 12, color: '#15803d', fontWeight: 600 }}>Estimated Reward</span>
                      <span style={{ fontSize: 16, fontWeight: 800, color: '#15803d', textAlign: 'right' }}>
                        {loanRewardAed != null && <>{aed(loanRewardAed)} </>}
                        <span style={loanRewardAed != null ? { fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' } : undefined}>
                          {loanRewardAed != null ? '(' : ''}{ownLeadReward(selectedBracket, 'loan', user?.isSuperAgent)}% of loan{loanRewardAed != null ? ')' : ''}
                        </span>
                      </span>
                    </div>
                  )}
                  {selectedLoan && (() => {
                    // Only categories with a genuine choice (currently just
                    // 'mortgage', New vs Buyout) render a dropdown here —
                    // single-option categories (auto_loan/pos_loan) were
                    // already set automatically in onLoanSelect, and every
                    // other category falls back to its original group list.
                    const fixed = LOAN_TYPE_OPTIONS_BY_CATEGORY[selectedLoan.loanCategory];
                    if (fixed && fixed.length === 1) return null;
                    const options = fixed || (
                      selectedLoanGroup === 'business'
                        ? [
                            { value: 'sme_new_loan',      label: 'SME New Loan' },
                            { value: 'sme_buyout_loan',   label: 'SME Buyout Loan' },
                            { value: 'pos_loan_non_bank', label: 'POS Loan / Non Bank' },
                          ]
                        : [
                            { value: 'new_stl_loan', label: 'New STL Loan' },
                            { value: 'buyout',       label: 'Buyout' },
                            { value: 'pdc',          label: 'PDC' },
                          ]
                    );
                    return (
                      <Form.Item name="loanType" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Loan Type <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select loan type' }]} style={{ marginBottom: 10 }}>
                        <Select size="middle" placeholder="Select loan type" options={options} />
                      </Form.Item>
                    );
                  })()}
                  <Form.Item name="loanAmount" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Loan Amount (AED) <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Loan amount required' }]} style={{ marginBottom: 4 }}>
                    <InputNumber size="middle" min={1} step={1000} style={{ width: '100%', borderRadius: 8 }} placeholder="e.g. 100000" />
                  </Form.Item>
                </>
              )}

              {!noProductsForTab && productType === 'account' && (
                <>
                  {selectedAccountGroup === 'personal' && (
                    <Form.Item name="accountType" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Account Type <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select account type' }]} style={{ marginBottom: 10 }}>
                      <Select
                        size="middle"
                        placeholder="Select account type"
                        options={[
                          { value: 'current_account', label: 'Current Account' },
                          { value: 'savings_account', label: 'Saving Account' },
                        ]}
                        onChange={(v) => { setSelectedAccountType(v); setSelectedAccount(null); setSelectedBracket(null); form.resetFields(['accountProduct', 'salaryBracket']); }}
                      />
                    </Form.Item>
                  )}
                  {selectedAccountType && (
                    <Form.Item name="accountProduct" label={<span style={{ fontWeight: 600, fontSize: 12, color: '#374151' }}>Account Product <span style={{ color: '#ef4444' }}>*</span></span>} rules={[{ required: true, message: 'Select an account product' }]} style={{ marginBottom: 10 }}>
                      <Select
                        size="middle"
                        placeholder="Select account product"
                        showSearch
                        filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
                        options={accountProducts
                          .filter((a) => `${selectedAccountType}` === `${a.accountCategory}_account`)
                          .map((a) => ({ value: a._id, label: `${a.name} — ${a.bank?.name || ''}` }))}
                        onChange={onAccountSelect}
                      />
                    </Form.Item>
                  )}
                  {selectedAccount && productImageUrl('account', selectedAccount) && (
                    <div style={{ background: '#f8faff', borderRadius: 8, border: '1px solid #ede9fe', padding: '8px 10px', marginBottom: 10, display: 'flex', gap: 10, alignItems: 'center' }}>
                      <img src={productImageUrl('account', selectedAccount)} alt={selectedAccount.name} style={{ width: 72, height: 46, objectFit: 'contain', borderRadius: 5, border: '1px solid #dde3f5', flexShrink: 0 }} />
                      <div style={{ fontWeight: 700, fontSize: 12, color: '#1e1b4b' }}>{selectedAccount.bank?.name}</div>
                    </div>
                  )}
                  {selectedBracket && (
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                      <span style={{ fontSize: 12, color: '#15803d', fontWeight: 600 }}>Estimated Reward</span>
                      <span style={{ fontSize: 16, fontWeight: 800, color: '#15803d' }}>{aed(ownLeadReward(selectedBracket, 'account', user?.isSuperAgent))}</span>
                    </div>
                  )}
                </>
              )}
            </div>
          </Col>
        </Row>

        {/* Submit bar */}
        <div style={{ marginTop: 10, background: '#fff', borderRadius: 12, border: '1px solid #e8ecf4', padding: '12px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, boxShadow: '0 2px 10px rgba(15,23,42,0.06)' }}>
          <div style={{ fontSize: 12, color: sendsLink ? '#7C3AED' : '#94a3b8', flex: '1 1 220px' }}>
            {sendsLink ? 'Your customer submits this product. You get a link with these details to send to them.' : 'Review details before submitting.'}
          </div>
          <Space style={{ marginLeft: 'auto' }}>
            <Button size="middle" onClick={() => { form.resetFields(); resetProduct(); }} style={{ borderRadius: 8 }}>Reset</Button>
            <Button
              type="primary" size="middle" icon={sendsLink ? <LinkOutlined /> : <SendOutlined />} loading={submitting} onClick={onFormSubmit}
              style={{ borderRadius: 8, background: 'linear-gradient(90deg, #7C3AED, #0EA5E9)', border: 'none', fontWeight: 700, paddingLeft: 20, paddingRight: 20, height: 38, boxShadow: '0 4px 14px rgba(124,58,237,0.40)' }}
            >
              {sendsLink ? 'Generate Link' : 'Submit Lead'}
            </Button>
          </Space>
        </div>
      </Form>

      <ClawbackPolicyModal
        open={clawbackOpen}
        policy={clawback}
        onAccepted={onClawbackAccepted}
        onCancel={() => setClawbackOpen(false)}
      />

      <Modal
        title="Terms & Conditions"
        open={termsOpen}
        onCancel={() => setTermsOpen(false)}
        onOk={onTermsConfirm}
        okText={sendsLink ? 'Accept & Generate Link' : 'Accept & Submit'}
        cancelText="Cancel"
        okButtonProps={{ type: 'primary' }}
        width={600}
      >
        <div style={{ background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: 6, padding: 16, maxHeight: 320, overflowY: 'auto' }}>
          <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, margin: 0, color: '#374151' }}>
            {TERMS}
          </pre>
        </div>
      </Modal>

      <Modal
        title="Link ready"
        open={!!customerLink}
        onCancel={() => { setCustomerLink(null); form.resetFields(); resetProduct(); }}
        maskClosable={false}
        footer={<Button type="primary" onClick={() => navigate('/agent/leads?tab=waiting')}>Go to My Leads</Button>}
      >
        {customerLink && (
          <>
            <p style={{ margin: '0 0 12px', color: '#334155' }}>
              Send this link to <b>{customerLink.customerName}</b>. The form is already filled in. The lead is created when they submit it. The link works for 7 days.
            </p>
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 12px', fontSize: 13, color: '#1e1b4b', wordBreak: 'break-all', marginBottom: 12 }}>
              {customerLinkUrl(customerLink.token)}
            </div>
            <CustomerLinkActions link={customerLink} />
          </>
        )}
      </Modal>
    </>
  );
}

export default SubmitLead;
