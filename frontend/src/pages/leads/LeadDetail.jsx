import { useEffect, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useSelector } from 'react-redux';
import {
  Card, Col, Row, Typography, Tag, Space, Button, Skeleton,
  Timeline, Divider, message, Modal, Form, InputNumber, Input, Select, Image, Tabs, Alert, Segmented, Upload, Grid,
} from 'antd';
import {
  ArrowLeftOutlined, CheckOutlined, CloseOutlined, DeleteOutlined, EditOutlined, FileOutlined, DollarOutlined, ThunderboltOutlined,
  PaperClipOutlined, UploadOutlined, SendOutlined, SwapOutlined, RollbackOutlined,
} from '@ant-design/icons';
import api from '../../api/client';
import consentOptions from '../../utils/consentOptions';
import productImageUrl from '../../utils/productImage';
import { useCardTypeLabels, cardTypeLabel } from '../../utils/cardTypes';
import { feeTypeLabel, feeTypeColors } from '../../utils/cardFee';
import { ACTION_LABELS, LOAN_MILESTONES, getLoanActions, stepLabel } from '../../utils/loanActions';
import { getCardActions } from '../../utils/cardActions';
import { loanKindLabel } from '../../utils/productTypes';
import { NATIONALITIES, CITIES, VISA_OPTIONS } from '../../utils/customerOptions';
import { aed, aedSymbol, aedText } from '../../utils/dirham';
import { isSalaryBased, lowestTierSalary, tierForSalary, tierRangeText } from '../../utils/salaryTiers';
import { overrideStatusTag } from '../../utils/clawback';
import { canApplyCurrentAmounts, canRejectPaid, hasPaidPart, isOwnLead, keepNames, personName } from '../../utils/leadPartner';
import { isClawedBack, clawbackNote, clawbackConfirmText, clawbackBlockedReason } from '../../utils/leadClawback';
import { ClawbackBlockedNote } from '../../utils/clawedBackTag';
import CompanyCombobox from '../../components/CompanyCombobox';
import CompanyInfoIcon from '../../components/CompanyInfoIcon';
import { PrivateFileLink, PrivateImage } from '../../components/PrivateFile';
import FinalLoanAmount from './FinalLoanAmount';
import SmallAgencyShare from './SmallAgencyShare';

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

7. Compliance
   This submission must comply with all applicable UAE Central Bank regulations and the agency's internal compliance policies.

By accepting these terms, you confirm all above conditions are met and authorize submission of this lead to the agency.`;

const STATUSES = {
  draft:           { color: 'default',  label: 'Draft' },
  submitted:       { color: 'blue',     label: 'Submitted' },
  under_review:    { color: 'gold',     label: 'Under Review' },
  assigned:        { color: 'cyan',     label: 'Assigned' },
  approved:        { color: 'green',    label: 'Approved' },
  rejected:        { color: 'red',      label: 'Rejected' },
  disbursed:       { color: 'purple',   label: 'Disbursed' },
  cpv_done:        { color: 'teal',     label: 'CPV Done' },
  activate_done:   { color: 'lime',     label: 'Activate Done' },
  employee_status: { color: 'orange',   label: 'Employee Status' },
  loan_status:     { color: 'blue',     label: 'Loan Status' },
  reward_updated:  { color: 'geekblue', label: 'Amounts updated' },
};

const AGENCY_STATUSES = {
  ...STATUSES,
  submitted: { color: 'blue', label: 'New Lead' },
};

const COMM_COLORS = { paid: 'green', payable: 'cyan', pending: 'gold', none: 'default', clawed_back: 'red' };
const COMM_LABELS = { paid: 'Paid', payable: 'Payout Ready', pending: 'Pending', none: '—', clawed_back: 'Clawed back' };
// Agency "Payable to Admin" after a clawback (agencyPaymentStatus): refunded = paid,
// then credited back to the bucket; cancelled = never paid, taken off the bill.
const AGENCY_PAY_TAGS = { refunded: { color: 'blue', label: 'Refunded' }, cancelled: { color: 'default', label: 'Cancelled' } };

const fmtDate = (d) => new Date(d).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });

const pct = (n) => `${Number(n || 0)}%`;

const REJECTABLE_FROM      = ['submitted', 'under_review', 'assigned'];
const LOAN_EDITABLE_FROM   = ['submitted', 'under_review', 'assigned', 'approved'];
const CHANGE_PRODUCT_FROM  = ['submitted', 'under_review', 'assigned'];

// Some LoanProduct.loanCategory values map to exactly one Loan Type (the
// process-flow field getLoanActions() switches on) — set it automatically
// instead of asking for a pick. 'mortgage' maps to two (New vs Buyout), a
// genuine choice. Mirrors frontend/src/pages/agent/SubmitLead.jsx.
const LOAN_TYPE_OPTIONS_BY_CATEGORY = {
  auto_loan: [{ value: 'auto_loan', label: 'Auto Loan' }],
  pos_loan: [{ value: 'pos_loan', label: 'POS Loan' }],
  mortgage: [
    { value: 'mortgage_new', label: 'Mortgage Loan (New)' },
    { value: 'mortgage_buyout', label: 'Mortgage Loan (Buyout)' },
  ],
};
const OTHER_LOAN_TYPE_OPTIONS = [
  { value: 'new_stl_loan',      label: 'New STL Loan' },
  { value: 'buyout',            label: 'Buyout' },
  { value: 'pdc',               label: 'PDC' },
  { value: 'business_loan',     label: 'Business Loan' },
  { value: 'sme_new_loan',      label: 'SME New Loan' },
  { value: 'sme_buyout_loan',   label: 'SME Buyout Loan' },
  { value: 'pos_loan_non_bank', label: 'POS Loan / Non Bank' },
];
const LOAN_TYPE_LABELS = Object.fromEntries(
  [...OTHER_LOAN_TYPE_OPTIONS, ...Object.values(LOAN_TYPE_OPTIONS_BY_CATEGORY).flat()].map((o) => [o.value, o.label]),
);


const VISA_LABELS = { employment: 'Employment', residence: 'Residence', investor: 'Investor', golden: 'Golden', freelance: 'Freelance', tourist: 'Tourist', other: 'Other' };

// Fields in the "Edit Customer Details" form (and their labels in Customer
// Details History). Phone and monthly salary are intentionally not editable.
const CUSTOMER_FIELD_LABELS = {
  customerName: 'Name', email: 'Email', referenceNo: 'Reference No.', nationality: 'Nationality', city: 'City',
  visaType: 'Visa Type', companyName: 'Company', jobTitle: 'Job Title', yearsOfExperience: 'Experience',
};
const customerFieldText = (field, value) => {
  if (value == null || value === '') return '—';
  if (field === 'visaType') return VISA_LABELS[value] || value;
  if (field === 'yearsOfExperience') return `${value} yr${Number(value) !== 1 ? 's' : ''}`;
  return value;
};

const InfoItem = ({ label, value, sub }) => {
  if (value == null || value === '' || value === false) return null;
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 13, color: '#334155', fontWeight: 500, wordBreak: 'break-word' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 1, wordBreak: 'break-word' }}>{sub}</div>}
    </div>
  );
};

const ModalSummary = ({ items }) => (
  <div style={{ display: 'flex', gap: 20, marginBottom: 18, padding: '10px 14px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
    {items.map(({ label, value }) => (
      <div key={label} style={{ flex: 1, minWidth: 120 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 3 }}>{label}</div>
        <div style={{ fontSize: 13, fontWeight: 600, color: '#0f172a', wordBreak: 'break-word' }}>{value || '—'}</div>
      </div>
    ))}
  </div>
);

export default function LeadDetail() {
  const cardTypeLabels = useCardTypeLabels();
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useSelector((s) => s.auth);
  const role = user.role;
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;

  const [lead, setLead] = useState(null);
  const [loading, setLoading] = useState(true);

  const [docFileList, setDocFileList] = useState([]);
  const [docLabel, setDocLabel] = useState('');
  const [docUploading, setDocUploading] = useState(false);

  const [editingRef, setEditingRef] = useState(false);
  const [refValue, setRefValue] = useState('');
  const [refSaving, setRefSaving] = useState(false);

  const [editingRemarks, setEditingRemarks] = useState(false);
  const [remarksValue, setRemarksValue] = useState('');
  const [remarksSaving, setRemarksSaving] = useState(false);

  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [customerSaving, setCustomerSaving] = useState(false);
  const [customerForm] = Form.useForm();

  const uploadDocuments = async () => {
    if (!docFileList.length) return;
    setDocUploading(true);
    try {
      const formData = new FormData();
      docFileList.forEach((f) => { if (f.originFileObj) formData.append('documents', f.originFileObj); });
      if (docLabel.trim()) formData.append('label', docLabel.trim());
      const { data } = await api.post(`/leads/${lead._id}/documents`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setLead((prev) => ({ ...prev, documents: data.documents }));
      setDocFileList([]);
      setDocLabel('');
      message.success('Document(s) added');
    } catch (err) {
      message.error(err.response?.data?.message || 'Upload failed');
    } finally {
      setDocUploading(false);
    }
  };

  const saveReferenceNo = async () => {
    setRefSaving(true);
    try {
      const { data } = await api.patch(`/leads/${lead._id}/reference-no`, { referenceNo: refValue });
      setLead((prev) => ({ ...prev, referenceNo: data.referenceNo, customerDetailsHistory: data.customerDetailsHistory }));
      setEditingRef(false);
      message.success('Reference number updated');
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    } finally {
      setRefSaving(false);
    }
  };

  const openCustomerModal = () => {
    customerForm.setFieldsValue(Object.fromEntries(
      Object.keys(CUSTOMER_FIELD_LABELS).map((key) => [key, lead[key] ?? undefined]),
    ));
    setCustomerModalOpen(true);
  };

  const saveCustomerDetails = async () => {
    const values = await customerForm.validateFields();
    setCustomerSaving(true);
    try {
      const payload = Object.fromEntries(
        Object.keys(CUSTOMER_FIELD_LABELS).map((key) => [key, values[key] ?? null]),
      );
      const before = lead.customerDetailsHistory?.length || 0;
      const { data } = await api.patch(`/leads/${lead._id}/customer-details`, payload);
      setLead((prev) => ({ ...prev, ...data }));
      setCustomerModalOpen(false);
      if ((data.customerDetailsHistory?.length || 0) > before) message.success('Customer details updated');
      else message.info('No changes to save');
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    } finally {
      setCustomerSaving(false);
    }
  };

  const saveRemarks = async () => {
    setRemarksSaving(true);
    try {
      const { data } = await api.patch(`/leads/${lead._id}/remarks`, { remarks: remarksValue });
      setLead((prev) => ({ ...prev, remarks: data.remarks }));
      setEditingRemarks(false);
      message.success('Remarks updated');
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    } finally {
      setRemarksSaving(false);
    }
  };

  const [loanOpen, setLoanOpen]       = useState(false);
  const [statusModal, setStatusModal] = useState({ open: false, status: null, label: '' });
  // Agency owner's Clawback (POST /leads/:id/clawback), same as the app's agency Lead Detail.
  const [clawback, setClawback] = useState({ open: false, reason: '', saving: false });
  const [loanForm]                    = Form.useForm();
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [productForm]                 = Form.useForm();
  const [productSaving, setProductSaving] = useState(false);
  const [productCatalogue, setProductCatalogue] = useState([]);
  const [productCatalogueLoading, setProductCatalogueLoading] = useState(false);
  const [selectedProductBankId, setSelectedProductBankId] = useState(null);
  const [statusNoteForm]              = Form.useForm();
  const [statusSaving, setStatusSaving] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteSubmitting, setNoteSubmitting] = useState(false);
  const [deletingNoteId, setDeletingNoteId] = useState(null);

  const [employees, setEmployees] = useState([]);
  const [assigningEmployee, setAssigningEmployee] = useState(null);

  const [actionModal, setActionModal] = useState({ open: false, type: null });
  const [actionForm] = Form.useForm();
  const [actionSaving, setActionSaving] = useState(false);

  const [labelStatuses, setLabelStatuses] = useState([]);
  const [consentStatuses, setConsentStatuses] = useState([]);
  const [loanStatuses, setLoanStatuses] = useState([]);
  const [empStatusSaving, setEmpStatusSaving] = useState(false);
  const [consentStatusSaving, setConsentStatusSaving] = useState(false);
  const [loanStatusSaving, setLoanStatusSaving] = useState(false);
  const [benefitsOpen, setBenefitsOpen] = useState(false);

  const [completeOpen, setCompleteOpen]   = useState(false);
  const [completeForm]                    = Form.useForm();
  const [completeProdType, setCompleteProdType] = useState('credit_card');
  const [cardProducts, setCardProducts]   = useState([]);
  const [loanProducts, setLoanProducts]   = useState([]);
  const [selectedCard, setSelectedCard]   = useState(null);
  const [selectedCompleteLoan, setSelectedCompleteLoan] = useState(null);
  const [selectedBracket, setSelectedBracket] = useState(null);
  const [completing, setCompleting]       = useState(false);
  const [termsOpen, setTermsOpen]         = useState(false);
  const [pendingCompleteValues, setPendingCompleteValues] = useState(null);

  const [loadError, setLoadError] = useState(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const { data } = await api.get(`/leads/${id}`);
      setLead(data);
    } catch (err) {
      setLoadError(err.response?.data?.message || 'Lead not found or access denied');
    } finally {
      setLoading(false);
    }
  };

  // Answers of an action name the small agency by its id only.
  const showLead = (data) => setLead((prev) => keepNames(prev, data));

  const applyCurrentAmounts = () => {
    Modal.confirm({
      title: 'Apply current amounts?',
      content: `This lead gets the amounts ${personName({ ...lead.smallAgency, isSmallAgency: true })} has in Rates today, instead of the ones saved when it was sent. The agent sees "Amounts updated" in the history.`,
      okText: 'Apply current amounts',
      onOk: async () => {
        try {
          await api.patch(`/leads/${id}/apply-agency-rate`);
          message.success('Current amounts applied');
          load();
        } catch (err) {
          message.error(err.response?.data?.message || 'Failed to apply the current amounts');
          throw err;
        }
      },
    });
  };

  const undoApproval = () => {
    Modal.confirm({
      title: 'Undo approval?',
      content: 'The lead goes back to its previous stage and the locked commission figures are cleared.',
      okText: 'Undo approval',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await api.patch(`/leads/${id}/undo-approval`);
          message.success('Approval undone');
          load();
        } catch (err) {
          message.error(err.response?.data?.message || 'Failed to undo approval');
          throw err;
        }
      },
    });
  };

  const undoRejection = () => {
    Modal.confirm({
      title: 'Undo rejection?',
      content: (
        <>
          The lead goes back to the stage it was in before it was rejected.
          {role === 'admin' && lead.agencyOverrideStatus === 'clawed_back' && lead.agencyOverrideTakenBack > 0 && (
            <div style={{ marginTop: 6 }}>The {aed(lead.agencyOverrideTakenBack)} taken back from {personName(lead.agencyOverrideAgency)} is given back.</div>
          )}
        </>
      ),
      okText: 'Undo rejection',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await api.patch(`/leads/${id}/undo-rejection`);
          message.success('Rejection undone');
          load();
        } catch (err) {
          message.error(err.response?.data?.message || 'Failed to undo rejection');
          throw err;
        }
      },
    });
  };

  // Clawback: the server sends `lead.clawback` ({ allowed, until, refund, paidByAgency, owe, netted, fromWallet, reason }) to the
  // agency owner only. When `allowed` is false, `reason` says why (shown in place of the button). Only the agency's own
  // refund is shown, never the agent's amount.
  const confirmClawback = async () => {
    const reason = clawback.reason.trim();
    if (!reason || clawback.saving) return;
    setClawback((c) => ({ ...c, saving: true }));
    try {
      await api.post(`/leads/${id}/clawback`, { reason });
      message.success('Lead clawed back');
      setClawback({ open: false, reason: '', saving: false });
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not claw back this lead. Please try again.');
      setClawback((c) => ({ ...c, saving: false }));
    }
  };

  useEffect(() => { load(); }, [id]);

  useEffect(() => {
    if (role === 'agent') {
      Promise.all([api.get('/card-products'), api.get('/loan-products')])
        .then(([cardsRes, loansRes]) => {
          setCardProducts(cardsRes.data.filter((c) => c.isActive && c.agentVisible !== false && c.bank?.isActive !== false));
          setLoanProducts(loansRes.data.filter((l) => l.isActive && l.agentVisible !== false && l.bank?.isActive !== false));
        })
        .catch(() => {});
    }
    if (role === 'agency' || (role === 'employee' && user.employeeType === 'coordinator')) {
      api.get('/employees').then((res) => setEmployees(res.data)).catch(() => {});
    }
    if (role === 'employee' || role === 'agency' || role === 'admin') {
      api.get('/employee-statuses?statusType=lead_label').then((res) => setLabelStatuses(res.data.filter((s) => s.isActive))).catch(() => {});
      api.get('/employee-statuses?statusType=whatsapp_consent').then((res) => setConsentStatuses(res.data.filter((s) => s.isActive))).catch(() => {});
      api.get('/employee-statuses?statusType=loan_status').then((res) => setLoanStatuses(res.data.filter((s) => s.isActive))).catch(() => {});
    }
  }, [role]);

  const openStatusModal = (status, label) => {
    statusNoteForm.resetFields();
    setStatusModal({ open: true, status, label });
  };

  const confirmStatusUpdate = async () => {
    setStatusSaving(true);
    try {
      const { note } = statusNoteForm.getFieldsValue();
      await api.patch(`/leads/${id}/status`, { status: statusModal.status, note: note || undefined });
      message.success(`Marked as ${statusModal.label}`);
      setStatusModal({ open: false, status: null, label: '' });
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    } finally {
      setStatusSaving(false);
    }
  };

  const saveLoanAmount = async () => {
    const { loanAmount } = await loanForm.validateFields();
    try {
      await api.patch(`/leads/${id}/loan-amount`, { loanAmount });
      message.success('Loan amount updated');
      setLoanOpen(false);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const openProductModal = () => {
    productForm.resetFields();
    setSelectedProductBankId(null);
    setProductModalOpen(true);
    setProductCatalogueLoading(true);
    const endpoint = lead.productType === 'credit_card' ? '/card-products'
      : lead.productType === 'loan' ? '/loan-products'
      : '/account-products';
    api.get(endpoint)
      .then((res) => setProductCatalogue(res.data.filter((p) => p.isActive)))
      .catch(() => setProductCatalogue([]))
      .finally(() => setProductCatalogueLoading(false));
  };

  const onProductBankChange = (bankId) => {
    setSelectedProductBankId(bankId);
    productForm.resetFields(['productId']);
  };

  const saveProductChange = async () => {
    const { bank, productId } = await productForm.validateFields();
    setProductSaving(true);
    try {
      await api.patch(`/leads/${id}/product`, { bank, productId });
      message.success('Product updated');
      setProductModalOpen(false);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    } finally {
      setProductSaving(false);
    }
  };

  const assignEmployee = async (employeeId, type) => {
    setAssigningEmployee(type);
    try {
      const { data } = await api.patch(`/leads/${id}/assign-employee`, { employeeId: employeeId || null, type });
      showLead(data);
      message.success(employeeId ? `${type === 'cpv' ? 'CPV' : 'Sales'} employee assigned` : 'Assignment cleared');
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to assign');
    } finally {
      setAssigningEmployee(null);
    }
  };

  const confirmAction = async () => {
    setActionSaving(true);
    try {
      const { note } = actionForm.getFieldsValue();
      const { data } = await api.patch(`/leads/${id}/${actionModal.type}`, { note: note || undefined });
      showLead(data);
      message.success(`${ACTION_LABELS[actionModal.type] || 'Action'} marked done`);
      setActionModal({ open: false, type: null });
    } catch (err) {
      message.error(err.response?.data?.message || 'Action failed');
    } finally {
      setActionSaving(false);
    }
  };

  const updateEmpStatus = async (employeeStatusId) => {
    setEmpStatusSaving(true);
    try {
      const { data } = await api.patch(`/leads/${id}/employee-status`, { employeeStatusId: employeeStatusId || null });
      showLead(data);
      message.success('Status updated');
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to update status');
    } finally {
      setEmpStatusSaving(false);
    }
  };

  const updateConsentStatus = async (consentStatusId) => {
    setConsentStatusSaving(true);
    try {
      const { data } = await api.patch(`/leads/${id}/consent-status`, { consentStatusId: consentStatusId || null });
      showLead(data);
      message.success('Consent status updated');
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to update consent status');
    } finally {
      setConsentStatusSaving(false);
    }
  };

  const updateLoanStatus = async (loanStatusId) => {
    setLoanStatusSaving(true);
    try {
      const { data } = await api.patch(`/leads/${id}/loan-status`, { loanStatusId: loanStatusId || null });
      showLead(data);
      message.success('Loan status updated');
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to update loan status');
    } finally {
      setLoanStatusSaving(false);
    }
  };

  const addNote = async () => {
    if (!noteText.trim()) return;
    setNoteSubmitting(true);
    try {
      const { data } = await api.post(`/leads/${id}/notes`, { text: noteText.trim() });
      showLead(data);
      setNoteText('');
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to add note');
    } finally {
      setNoteSubmitting(false);
    }
  };

  const deleteNote = async (noteId) => {
    setDeletingNoteId(noteId);
    try {
      const { data } = await api.delete(`/leads/${id}/notes/${noteId}`);
      showLead(data);
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to delete note');
    } finally {
      setDeletingNoteId(null);
    }
  };

  const openCompleteModal = () => {
    completeForm.resetFields();
    setCompleteProdType('credit_card');
    setSelectedCard(null);
    setSelectedCompleteLoan(null);
    setSelectedBracket(null);
    setCompleteOpen(true);
  };

  const onCompleteLoanSelect = (id) => {
    const loan = loanProducts.find((l) => l._id === id) || null;
    setSelectedCompleteLoan(loan);
    // Auto-loan/POS-loan products have exactly one valid Loan Type — set it
    // directly instead of asking the operator to pick from a 1-item dropdown.
    const fixed = loan ? LOAN_TYPE_OPTIONS_BY_CATEGORY[loan.loanCategory] : null;
    if (fixed && fixed.length === 1) {
      completeForm.setFieldValue('loanType', fixed[0].value);
    } else {
      completeForm.resetFields(['loanType']);
    }
  };

  const onCompleteCardSelect = (id) => {
    const card = cardProducts.find((c) => c._id === id) || null;
    setSelectedCard(card);
    if (isSalaryBased(card?.commissionBrackets) && lead.customerSalary > 0) {
      // Salary-based card: the client's saved salary picks the tier (null = below the lowest tier).
      setSelectedBracket(tierForSalary(card.commissionBrackets, lead.customerSalary));
      completeForm.resetFields(['salaryBracket']);
    } else if (card?.commissionBrackets?.length) {
      const min = [...card.commissionBrackets].sort((a, b) => a.minimumSalary - b.minimumSalary)[0];
      setSelectedBracket(min);
      completeForm.setFieldValue('salaryBracket', min.minimumSalary);
    } else {
      setSelectedBracket(null);
      completeForm.resetFields(['salaryBracket']);
    }
  };

  const onCompleteBracketSelect = (minSalary) => {
    const brackets = selectedCard?.commissionBrackets || [];
    setSelectedBracket(brackets.find((b) => b.minimumSalary === minSalary) || null);
  };

  const submitCompleteReferral = async () => {
    try {
      const values = await completeForm.validateFields();
      if (completeProdType === 'credit_card' && isSalaryBased(selectedCard?.commissionBrackets) && lead.customerSalary > 0 && !selectedBracket) {
        message.error(`Client salary is below this card's minimum of ${aedText(lowestTierSalary(selectedCard.commissionBrackets))}`);
        return;
      }
      setPendingCompleteValues(values);
      setTermsOpen(true);
    } catch { /* validation errors shown inline */ }
  };

  const confirmCompleteReferral = async () => {
    setTermsOpen(false);
    setCompleting(true);
    try {
      const values = pendingCompleteValues;
      const payload = { productType: completeProdType };
      if (completeProdType === 'credit_card') {
        payload.cardProduct = values.cardProduct;
        if (values.salaryBracket != null) payload.customerSalary = values.salaryBracket;
      } else {
        payload.loanProduct = values.loanProduct;
        if (values.loanAmount) payload.loanAmount = values.loanAmount;
        if (values.loanType) payload.loanType = values.loanType;
      }
      const { data } = await api.patch(`/leads/${id}/complete-referral`, payload);
      showLead(data);
      message.success('Lead completed and sent to agency');
      setCompleteOpen(false);
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to complete lead');
    } finally {
      setCompleting(false);
    }
  };

  // A super agent viewing a sub-agent's lead gets a redacted copy (no contact info, no sub-agent commission)
  const isSubLead = lead?.myCommission !== undefined;
  const isCoordinator = role === 'employee' && user.employeeType === 'coordinator';
  // Back returns to the exact list URL (incl. ?tab=) the lead was opened from.
  const backPath = location.state?.from || (role === 'admin' ? '/admin/leads' : (role === 'agency' || isCoordinator) ? '/agency/leads' : role === 'employee' ? '/employee/leads' : '/agent/leads');

  if (loading) {
    return (
      <Card>
        <Skeleton active paragraph={{ rows: 8 }} />
      </Card>
    );
  }

  if (loadError) {
    return (
      <Card style={{ borderRadius: 12, borderTop: '3px solid #ef4444' }}>
        <div style={{ textAlign: 'center', padding: '40px 0' }}>
          <div style={{ fontSize: 32, marginBottom: 12 }}>⚠️</div>
          <div style={{ fontSize: 16, fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>Lead Not Found</div>
          <div style={{ fontSize: 13, color: '#64748b', marginBottom: 20 }}>{loadError}</div>
          <Button type="primary" onClick={() => navigate(backPath)}>← Back to Leads</Button>
        </div>
      </Card>
    );
  }

  if (!lead) return null;

  // Clawed back: the backend refuses every change ("This lead was clawed back"),
  // so the action buttons are hidden for every role. Viewing stays as it is.
  const locked = isClawedBack(lead);
  const clawedNote = clawbackNote(lead, fmtDate);
  // Agency owner: why the Clawback button isn't shown (e.g. waiting for admin to confirm its payment).
  const clawbackBlocked = clawbackBlockedReason(lead);
  const lockedNote = locked && (
    <Typography.Text type="secondary" style={{ fontSize: 12 }}>This lead was clawed back. Its stage and product can&apos;t be changed.</Typography.Text>
  );

  const statusMap = role === 'agency' ? AGENCY_STATUSES : STATUSES;
  const statusMeta = statusMap[lead.status] || { color: 'default', label: lead.status };
  const isLoan = lead.productType === 'loan';
  const product = { credit_card: lead.cardProduct, loan: lead.loanProduct, account: lead.accountProduct }[lead.productType];
  const productImgSrc = productImageUrl(lead.productType, product);
  // Benefits & Fees modal tabs (empty ones hidden). Card leads follow the admin
  // Product Content tab order; loan/account leads keep the original two tabs.
  const productInfoTabs = (lead.productType === 'credit_card'
    ? [
      { key: 'fees', label: 'Fees & Eligibility', html: product?.feesEligibility },
      { key: 'keyFeatures', label: 'Key Features', html: product?.keyFeatures },
      { key: 'benefits', label: 'Product Reward Program', html: product?.benefits },
      { key: 'additionalBenefits', label: 'Additional Benefits', html: product?.additionalBenefits },
    ]
    : [
      { key: 'benefits', label: 'Product Benefits', html: product?.benefits },
      { key: 'fees', label: 'Fees & Eligibility', html: product?.feesEligibility },
    ]
  ).filter((t) => t.html);

  const canChangeProduct = (() => {
    if (!CHANGE_PRODUCT_FROM.includes(lead.status) || hasPaidPart(lead)) return false;
    if (role === 'admin') return [null, 'coordinator', 'leads'].includes(user.adminScope);
    if (role === 'agency') return true;
    if (role === 'employee' && user.employeeType === 'coordinator') return true;
    if (role === 'employee' && user.employeeType === 'sales') {
      return String(lead.assignedSalesEmployee?._id || lead.assignedSalesEmployee || '') === String(user.id);
    }
    return false;
  })();

  const productBankOptions = (() => {
    const seen = new Set();
    return productCatalogue
      .filter((p) => p.bank?._id)
      .reduce((acc, p) => {
        if (!seen.has(p.bank._id)) { seen.add(p.bank._id); acc.push({ value: p.bank._id, label: p.bank.name }); }
        return acc;
      }, [])
      .sort((a, b) => a.label.localeCompare(b.label));
  })();

  const productOptions = productCatalogue
    .filter((p) => !selectedProductBankId || p.bank?._id === selectedProductBankId)
    .map((p) => ({ value: p._id, label: p.name }));
  // Account leads (business_account/current_account/savings_account) run the
  // same getLoanActions()-driven milestone chain as loans, so this flag
  // gates milestone buttons/pills for both product types; isLoan itself is
  // left alone for the loan-only display fields below (loanProduct, loanAmount, etc).
  const hasMilestones = isLoan || lead.productType === 'account';
  const cardActions = getCardActions(lead);
  const loanActions = hasMilestones ? getLoanActions(lead) : { buttons: [], canDisburse: false };
  const loanMilestones = LOAN_MILESTONES[lead.accountType || lead.loanType] || [];
  const loanDoneTypes = loanMilestones.filter((m) => lead[m.field]).map((m) => m.type);

  const completeSalaryBased = isSalaryBased(selectedCard?.commissionBrackets) && lead.customerSalary > 0;

  // Find the bracket that matches the customer's salary (mirrors backend findBracket logic)
  const matchedCardBracket = (() => {
    const brackets = lead.cardProduct?.commissionBrackets;
    if (!brackets?.length) return null;
    const sorted = [...brackets].sort((a, b) => a.minimumSalary - b.minimumSalary);
    if (!lead.customerSalary) return sorted[0];
    const eligible = sorted.filter(b => b.minimumSalary <= lead.customerSalary);
    return eligible.length ? eligible[eligible.length - 1] : sorted[0];
  })();

  // A loan or account without a minimum of its own starts at its lowest salary level.
  const minSalary = lead.productType === 'credit_card'
    ? matchedCardBracket?.minimumSalary
    : product?.minSalary || lowestTierSalary(product?.commissionBrackets || []);

  // Super Admin (no adminScope), Agency Coordinator, and the CPV/Sales
  // employee assigned to this lead — the backend enforces the same rule.
  const canEditCustomer = (role === 'admin' && !user.adminScope)
    || (role === 'employee' && ['coordinator', 'cpv', 'sales'].includes(user.employeeType));

  const cardStyle = { borderRadius: 12, marginBottom: 12, borderTop: '3px solid #7C3AED' };
  const cardBodyStyle = { padding: '14px 16px' };
  const sectionLabel = (text) => (
    <span style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.7 }}>{text}</span>
  );

  return (
    <>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
        <Space size={8} wrap>
          <Button size="small" icon={<ArrowLeftOutlined />} onClick={() => navigate(backPath)}>Back</Button>
          <span style={{ fontWeight: 700, fontSize: 15, color: '#0f172a', fontFamily: 'monospace' }}>
            {lead.leadNumber || `LD-${String(lead._id).slice(-6)}`}
          </span>
          <Tag color={statusMeta.color} style={{ margin: 0 }}>{statusMeta.label}</Tag>
          {lead.cpvDone && <Tag color="green" style={{ margin: 0 }}>CPV ✓</Tag>}
          {lead.activateDone && <Tag color="green" style={{ margin: 0 }}>Activated ✓</Tag>}
          {lead.spendDone && <Tag color="green" style={{ margin: 0 }}>Spend ✓</Tag>}
          {role !== 'employee' && !isSubLead && lead.commissionStatus !== 'none' && (
            <Tag color={COMM_COLORS[lead.commissionStatus]} style={{ margin: 0 }}>{COMM_LABELS[lead.commissionStatus]}</Tag>
          )}
        </Space>
        <Typography.Text type="secondary" style={{ fontSize: 11 }}>
          Created {new Date(lead.createdAt).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })}
          {' · '}Updated {new Date(lead.updatedAt).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })}
        </Typography.Text>
      </div>

      {/* Clawed back: date and reason, for every role (same wording as the app) */}
      {clawedNote && (
        <Alert type="error" showIcon icon={<RollbackOutlined />} style={{ marginBottom: 12, borderRadius: 10 }} title={clawedNote} />
      )}

      {role === 'agent' && lead.isReferral && !lead.productType && (() => {
        const completeLeadBtn = (
          <Button size="small" type="primary" icon={<ThunderboltOutlined />} onClick={openCompleteModal} style={{ background: '#d97706', borderColor: '#d97706' }}>
            Complete Lead
          </Button>
        );
        // On phones the button goes under the text so the description isn't squeezed into a narrow column.
        return (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12, borderRadius: 10 }}
            message="Referral Lead — Action Required"
            description={
              <>
                This lead was submitted by a customer via your referral link. Select a product to complete the lead and send it to the agency.
                {isMobile && <div style={{ marginTop: 10 }}>{completeLeadBtn}</div>}
              </>
            }
            action={isMobile ? undefined : completeLeadBtn}
          />
        );
      })()}

      <Row gutter={[12, 12]}>
        {/* LEFT COLUMN */}
        <Col xs={24} md={14} lg={16}>

          {/* Customer */}
          <Card size="small" style={cardStyle} styles={{ body: cardBodyStyle }}>
            <div style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                {sectionLabel('Customer')}
                {canEditCustomer && (
                  <Button size="small" type="text" icon={<EditOutlined />} style={{ color: '#7c3aed', padding: '0 4px' }} onClick={openCustomerModal}>
                    Edit
                  </Button>
                )}
              </div>
              <div style={{ fontWeight: 700, fontSize: 16, color: '#0f172a', marginTop: 4 }}>{lead.customerName}</div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px 16px' }}>
              {lead.phone && <InfoItem label="Phone" value={lead.phone} />}
              {lead.email && <InfoItem label="Email" value={lead.email} />}
              {(role === 'agency' || role === 'employee' || (role === 'agent' && String(lead.agent?._id || lead.agent) === String(user.id || user._id))) ? (
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 4 }}>Reference No.</div>
                  {editingRef ? (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <Input
                        size="small"
                        value={refValue}
                        onChange={(e) => setRefValue(e.target.value)}
                        style={{ borderRadius: 6, fontSize: 13, width: 140 }}
                        autoFocus
                        onPressEnter={saveReferenceNo}
                      />
                      <Button size="small" type="primary" loading={refSaving} onClick={saveReferenceNo} icon={<CheckOutlined />} />
                      <Button size="small" onClick={() => setEditingRef(false)} icon={<CloseOutlined />} />
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 13, color: '#334155', fontWeight: 500 }}>{lead.referenceNo || <span style={{ color: '#94a3b8' }}>—</span>}</span>
                      <Button
                        size="small" type="text" icon={<EditOutlined />}
                        style={{ color: '#7c3aed', padding: '0 4px', height: 'auto' }}
                        onClick={() => { setRefValue(lead.referenceNo || ''); setEditingRef(true); }}
                      />
                    </div>
                  )}
                </div>
              ) : (
                lead.referenceNo && <InfoItem label="Reference No." value={lead.referenceNo} />
              )}
              {lead.customerSalary > 0 && <InfoItem label="Monthly Salary" value={aed(lead.customerSalary)} />}
              {lead.nationality && <InfoItem label="Nationality" value={lead.nationality} />}
              {lead.city && <InfoItem label="City" value={lead.city} />}
              {lead.visaType && <InfoItem label="Visa Type" value={VISA_LABELS[lead.visaType] || lead.visaType} />}
              {lead.companyName && (
                <InfoItem
                  label="Company"
                  value={<>{lead.companyName}{['admin', 'agency', 'employee'].includes(role) && <CompanyInfoIcon key={lead.companyName} name={lead.companyName} />}</>}
                />
              )}
              {lead.jobTitle && <InfoItem label="Job Title" value={lead.jobTitle} />}
              {lead.yearsOfExperience != null && lead.yearsOfExperience >= 0 && (
                <InfoItem label="Experience" value={`${lead.yearsOfExperience} yr${lead.yearsOfExperience !== 1 ? 's' : ''}`} />
              )}
            </div>
          </Card>

          {/* People (admin / agency / employee) */}
          {role !== 'agent' && (
            <Card size="small" style={cardStyle} styles={{ body: cardBodyStyle }}>
              <div style={{ marginBottom: 10 }}>{sectionLabel('People')}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '10px 16px' }}>
                {lead.agent && (
                  <InfoItem label="Agent" value={lead.agent?.name || '—'} />
                )}
                {role === 'admin' && lead.agency && (
                  <InfoItem label="Agency" value={lead.agency?.name || lead.agency?.email || '—'} sub={lead.agency?.name && lead.agency?.email ? lead.agency.email : undefined} />
                )}
                {role === 'admin' && lead.smallAgency && (
                  <InfoItem label="Small Agency" value={personName({ ...lead.smallAgency, isSmallAgency: true })} sub={isOwnLead(lead) ? 'Its own lead' : undefined} />
                )}
                {lead.assignedCpvEmployee && (
                  <InfoItem label="CPV Employee" value={lead.assignedCpvEmployee.name || lead.assignedCpvEmployee.email} sub={lead.assignedCpvEmployee.name && lead.assignedCpvEmployee.email ? lead.assignedCpvEmployee.email : undefined} />
                )}
                {lead.assignedSalesEmployee && (
                  <InfoItem label="Sales Employee" value={lead.assignedSalesEmployee.name || lead.assignedSalesEmployee.email} sub={lead.assignedSalesEmployee.name && lead.assignedSalesEmployee.email ? lead.assignedSalesEmployee.email : undefined} />
                )}
              </div>
            </Card>
          )}

          {/* Disbursement Receipt */}
          {role !== 'agent' && (lead.status === 'disbursed' || lead.disbursementReceipt || lead.disbursementReceiptFile) && (
            <Card size="small" title={sectionLabel('Disbursement Receipt')} style={cardStyle} styles={{ body: cardBodyStyle }}>
              {lead.disbursementReceipt || lead.disbursementReceiptFile ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: '10px 16px' }}>
                  {lead.disbursementReceipt && (
                    <InfoItem label="Reference No." value={<span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{lead.disbursementReceipt}</span>} />
                  )}
                  {lead.disbursementReceiptFile && (
                    <InfoItem label="File" value={<PrivateFileLink folder="receipts" name={lead.disbursementReceiptFile}><FileOutlined /> View / Download</PrivateFileLink>} />
                  )}
                  {lead.disbursementReceiptAt && (
                    <InfoItem label="Submitted" value={new Date(lead.disbursementReceiptAt).toLocaleString()} />
                  )}
                </div>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>No receipt submitted yet.</Typography.Text>
              )}
            </Card>
          )}

          {/* Status History */}
          {lead.statusHistory?.length > 0 && (
            <Card size="small" title={sectionLabel('Status History')} style={cardStyle} styles={{ body: { padding: '8px 16px' } }}>
              <div style={{ maxHeight: 240, overflowY: 'auto', paddingRight: 4 }}>
                <Timeline
                  style={{ marginTop: 8 }}
                  items={[...lead.statusHistory].reverse().map((h) => {
                    const meta = statusMap[h.status] || { color: 'default', label: stepLabel(h.status) };
                    return {
                      color: meta.color === 'default' ? 'gray' : meta.color,
                      children: (
                        <div style={{ paddingBottom: 2 }}>
                          <Tag color={meta.color} style={{ margin: 0, marginBottom: 2, fontSize: 11 }}>{meta.label}</Tag>
                          {h.note && <div style={{ fontSize: 12, color: '#444', marginTop: 2 }}>{h.note}</div>}
                          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 1 }}>
                            {new Date(h.changedAt).toLocaleString()}
                            {role !== 'agent' && h.changedBy && ` · ${h.changedBy.name || h.changedBy.email}`}
                          </div>
                        </div>
                      ),
                    };
                  })}
                />
              </div>
            </Card>
          )}

          {/* Product History */}
          {lead.productHistory?.length > 0 && (
            <Card size="small" title={sectionLabel('Product History')} style={cardStyle} styles={{ body: { padding: '8px 16px' } }}>
              <div style={{ maxHeight: 240, overflowY: 'auto', paddingRight: 4 }}>
                <Timeline
                  style={{ marginTop: 8 }}
                  items={[...lead.productHistory].reverse().map((h) => ({
                    color: 'purple',
                    children: (
                      <div style={{ paddingBottom: 2 }}>
                        <div style={{ fontSize: 12, color: '#0f172a' }}>
                          {h.fromBankName} — {h.fromProductName} → {h.toBankName} — {h.toProductName}
                        </div>
                        <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 1 }}>
                          {new Date(h.changedAt).toLocaleString()}
                          {role !== 'agent' && h.changedBy && ` · ${h.changedBy.name || h.changedBy.email}`}
                        </div>
                      </div>
                    ),
                  }))}
                />
              </div>
            </Card>
          )}

          {/* Customer Details History */}
          {lead.customerDetailsHistory?.length > 0 && (
            <Card size="small" title={sectionLabel('Customer Details History')} style={cardStyle} styles={{ body: { padding: '8px 16px' } }}>
              <div style={{ maxHeight: 240, overflowY: 'auto', paddingRight: 4 }}>
                <Timeline
                  style={{ marginTop: 8 }}
                  items={[...lead.customerDetailsHistory].reverse().map((h) => ({
                    color: 'purple',
                    children: (
                      <div style={{ paddingBottom: 2 }}>
                        <div style={{ fontSize: 12, color: '#0f172a', wordBreak: 'break-word' }}>
                          <strong>{CUSTOMER_FIELD_LABELS[h.field] || h.field}:</strong>{' '}
                          {customerFieldText(h.field, h.from)} → {customerFieldText(h.field, h.to)}
                        </div>
                        <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 1 }}>
                          {new Date(h.changedAt).toLocaleString()}
                          {role !== 'agent' && (h.changedBy?.name || h.changedByName) && ` · ${h.changedBy?.name || h.changedByName}`}
                        </div>
                      </div>
                    ),
                  }))}
                />
              </div>
            </Card>
          )}

          {/* Remarks — everyone on the lead can read them (bulk import fills them in);
              only admin, agency and sales employee can edit */}
          <Card size="small" title={sectionLabel('Remarks')} style={cardStyle} styles={{ body: cardBodyStyle }}>
            {editingRemarks ? (
              <div>
                <Input.TextArea
                  rows={3}
                  value={remarksValue}
                  onChange={(e) => setRemarksValue(e.target.value)}
                  style={{ marginBottom: 6, fontSize: 12 }}
                  autoFocus
                />
                <Space size={6}>
                  <Button size="small" type="primary" loading={remarksSaving} onClick={saveRemarks} icon={<CheckOutlined />}>Save</Button>
                  <Button size="small" onClick={() => setEditingRemarks(false)} icon={<CloseOutlined />}>Cancel</Button>
                </Space>
              </div>
            ) : (
              <div>
                {lead.remarks ? (
                  <div style={{ fontSize: 12, color: '#333', whiteSpace: 'pre-wrap', lineHeight: 1.6, marginBottom: 6, wordBreak: 'break-word' }}>{lead.remarks}</div>
                ) : (
                  <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>No remarks yet.</Typography.Text>
                )}
                {(role === 'admin' || role === 'agency' || (role === 'employee' && user.employeeType === 'sales')) && (
                  <Button size="small" type="text" icon={<EditOutlined />} style={{ color: '#7c3aed', padding: '0 4px' }} onClick={() => { setRemarksValue(lead.remarks || ''); setEditingRemarks(true); }}>
                    {lead.remarks ? 'Edit' : 'Add Remarks'}
                  </Button>
                )}
              </div>
            )}
          </Card>

          {/* Notes */}
          <Card size="small" title={sectionLabel('Notes')} style={cardStyle} styles={{ body: cardBodyStyle }}>
            {lead.notes && (
              <div style={{ padding: '8px 12px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', marginBottom: 10 }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: '#92400e', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 2 }}>Submission Note</div>
                <div style={{ fontSize: 12, color: '#333', whiteSpace: 'pre-wrap', lineHeight: 1.6, wordBreak: 'break-word' }}>{lead.notes}</div>
              </div>
            )}
            {(lead.leadNotes ?? []).length > 0 ? (
              <div style={{ maxHeight: 280, overflowY: 'auto', marginBottom: 10, paddingRight: 2 }}>
                {lead.leadNotes.map((n) => {
                  const hiddenFromViewer = (n.authorRole === 'admin' && role !== 'admin') || (n.authorRole === 'agency' && role === 'agent');
                  const employeeAnonymised = n.authorRole === 'employee' && role === 'agent';
                  const authorDisplay = hiddenFromViewer ? 'Staff' : employeeAnonymised ? (n.author?.employeeId || 'Staff') : (n.author?.name || n.author?.email || 'Unknown');
                  return (
                    <div key={n._id} style={{ padding: '10px 12px', paddingRight: role === 'admin' ? 36 : 12, borderRadius: 8, background: '#f8fafc', border: '1px solid #f1f5f9', marginBottom: 6, position: 'relative' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, fontSize: 12 }}>{authorDisplay}</span>
                        {!hiddenFromViewer && <Tag style={{ fontSize: 10, lineHeight: '16px', padding: '0 5px', margin: 0 }}>{n.authorRole}</Tag>}
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>{new Date(n.createdAt).toLocaleString()}</span>
                      </div>
                      <div style={{ fontSize: 12, color: '#333', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{n.text}</div>
                      {role === 'admin' && (
                        <Button type="text" danger size="small" icon={<DeleteOutlined />} loading={deletingNoteId === n._id} style={{ position: 'absolute', top: 6, right: 6 }} onClick={() => deleteNote(n._id)} />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>No notes yet.</Typography.Text>
            )}
            {!isSubLead && (
              <>
                <Input.TextArea rows={2} placeholder="Add a note..." value={noteText} onChange={(e) => setNoteText(e.target.value)} style={{ marginBottom: 6, fontSize: 12 }} />
                <Button size="small" type="primary" loading={noteSubmitting} disabled={!noteText.trim()} onClick={addNote}>Add Note</Button>
              </>
            )}
          </Card>

          {/* Payout History */}
          {lead.payoutHistory?.length > 0 && (
            <Card size="small" title={sectionLabel('Payout History')} style={cardStyle} styles={{ body: { padding: '8px 16px' } }}>
              <Timeline
                style={{ marginTop: 8 }}
                items={[...lead.payoutHistory].reverse().map((p) => ({
                  color: locked ? 'gray' : 'green',
                  children: (
                    <div>
                      <strong style={{ fontSize: 13 }}>{aed(p.amount)}</strong>
                      {locked && <span style={{ fontSize: 11, color: '#dc2626', marginLeft: 6 }}>Clawed back later</span>}
                      <div style={{ fontSize: 11, color: '#888' }}>
                        {new Date(p.sentAt).toLocaleString()}
                        {p.month && ` · ${p.month}`}
                        {p.sentBy && ` · by ${p.sentBy.name || p.sentBy.email}`}
                      </div>
                    </div>
                  ),
                }))}
              />
            </Card>
          )}

          <Card size="small" style={cardStyle} styles={{ body: cardBodyStyle }}>
            <div style={{ marginBottom: 10 }}>{sectionLabel('Documents')}</div>
            {lead.documents?.length ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 10 }}>
                {lead.documents.map((d, i) => {
                  const isImage = /\.(jpe?g|png)$/i.test(d.filename || '');
                  return (
                    <PrivateFileLink
                      key={d.filename + i}
                      folder="lead-documents"
                      name={d.filename}
                      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: 84, fontSize: 11, color: '#2563eb', textAlign: 'center' }}
                    >
                      {isImage ? (
                        <PrivateImage folder="lead-documents" name={d.filename} alt={d.originalName || d.filename} style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8, border: '1px solid #e2e8f0' }} />
                      ) : (
                        <span style={{ width: 64, height: 64, borderRadius: 8, border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8fafc', fontSize: 22, color: '#94a3b8' }}>
                          <PaperClipOutlined />
                        </span>
                      )}
                      <span style={{ wordBreak: 'break-word' }}>{d.label || d.originalName || d.filename}</span>
                    </PrivateFileLink>
                  );
                })}
              </div>
            ) : (
              <Typography.Text type="secondary" style={{ fontSize: 13 }}>No documents attached</Typography.Text>
            )}
            {(role === 'admin' ||
              (role === 'agency' && String(lead.agency?._id || lead.agency) === String(user.id || user._id)) ||
              (role === 'agent' && String(lead.agent?._id || lead.agent) === String(user.id || user._id))) && (
              <div style={{ marginTop: 12 }}>
                <Input
                  size="small"
                  placeholder="Document name / label (e.g. Card Activation)"
                  value={docLabel}
                  onChange={(e) => setDocLabel(e.target.value)}
                  style={{ borderRadius: 7, fontSize: 13, marginBottom: 8 }}
                />
                <Upload
                  multiple
                  listType="picture"
                  fileList={docFileList}
                  beforeUpload={() => false}
                  onChange={({ fileList }) => setDocFileList(fileList.slice(-5))}
                  onPreview={(file) => {
                    const url = file.url || (file.originFileObj ? URL.createObjectURL(file.originFileObj) : null);
                    if (url) window.open(url, '_blank');
                  }}
                  accept=".jpg,.jpeg,.png,.pdf"
                  maxCount={5}
                >
                  <Button size="small" icon={<UploadOutlined />}>Select Files</Button>
                </Upload>
                {docFileList.length > 0 && (
                  <Button size="small" type="primary" loading={docUploading} onClick={uploadDocuments} style={{ marginTop: 8 }}>
                    Upload {docFileList.length} file{docFileList.length !== 1 ? 's' : ''}
                  </Button>
                )}
              </div>
            )}
          </Card>
        </Col>

        {/* RIGHT COLUMN */}
        <Col xs={24} md={10} lg={8}>

          {/* Benefits & Fees Modal */}
          <Modal
            title={isLoan ? lead.loanProduct?.name : lead.cardProduct?.name}
            open={benefitsOpen}
            onCancel={() => setBenefitsOpen(false)}
            footer={null}
            width={640}
            destroyOnHidden
          >
            <Tabs
              defaultActiveKey={productInfoTabs[0]?.key}
              items={productInfoTabs.map((t) => ({
                key: t.key,
                label: t.label,
                children: (
                  <div style={{ fontSize: 13, color: '#334155', lineHeight: 1.8, maxHeight: 480, overflowY: 'auto', paddingRight: 4 }} dangerouslySetInnerHTML={{ __html: t.html }} />
                ),
              }))}
            />
          </Modal>

          {/* Agency Actions */}
          {role === 'agency' && (
            <Card size="small" title={sectionLabel('Actions')} style={cardStyle} styles={{ body: cardBodyStyle }}>
              {(lead.assignedCpvEmployee || lead.assignedSalesEmployee) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', marginBottom: 10, padding: '8px 10px', background: '#f0f7ff', borderRadius: 8, wordBreak: 'break-word' }}>
                  {lead.assignedCpvEmployee && (
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5 }}>CPV</div>
                      <div style={{ fontWeight: 600, fontSize: 12 }}>{lead.assignedCpvEmployee.name || lead.assignedCpvEmployee.email}</div>
                    </div>
                  )}
                  {lead.assignedSalesEmployee && (
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5 }}>Sales</div>
                      <div style={{ fontWeight: 600, fontSize: 12 }}>{lead.assignedSalesEmployee.name || lead.assignedSalesEmployee.email}</div>
                    </div>
                  )}
                </div>
              )}
              {!hasMilestones && (lead.cpvDone || lead.activateDone || lead.spendDone) && (
                <Space style={{ marginBottom: 10, flexWrap: 'wrap' }}>
                  {lead.cpvDone && <Tag color="green" style={{ margin: 0 }}>CPV ✓</Tag>}
                  {lead.activateDone && <Tag color="green" style={{ margin: 0 }}>Activated ✓</Tag>}
                  {lead.spendDone && <Tag color="green" style={{ margin: 0 }}>Spend ✓</Tag>}
                </Space>
              )}
              {hasMilestones && loanDoneTypes.length > 0 && (
                <Space style={{ marginBottom: 10, flexWrap: 'wrap' }}>
                  {loanDoneTypes.map((t) => <Tag key={t} color="green" style={{ margin: 0 }}>{ACTION_LABELS[t]} ✓</Tag>)}
                </Space>
              )}
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                {/* Clawed back: the date and reason are in the banner at the top; no action buttons. */}
                {locked ? lockedNote : (
                  <>
                    {['submitted', 'under_review', 'assigned'].includes(lead.status) && (
                      <Button block size="small" type="primary" icon={<CheckOutlined />} onClick={() => openStatusModal('approved', 'Approved')}>Approve</Button>
                    )}
                    {!hasMilestones && cardActions.cpv && (
                      <Button block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: 'cpv' }); }}>CPV</Button>
                    )}
                    {!hasMilestones && cardActions.activate && (
                      <Button block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: 'activate' }); }}>Activated</Button>
                    )}
                    {!hasMilestones && cardActions.spend && (
                      <Button block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: 'spend' }); }}>Spend</Button>
                    )}
                    {!hasMilestones && cardActions.canDisburse && (
                      <Button block size="small" onClick={() => openStatusModal('disbursed', 'Disbursed')}>Mark Disbursed</Button>
                    )}
                    {hasMilestones && loanActions.buttons.map((b) => (
                      <Button key={b.type} block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: b.type }); }}>{b.label}</Button>
                    ))}
                    {hasMilestones && loanActions.canDisburse && (
                      <Button block size="small" onClick={() => openStatusModal('disbursed', 'Disbursed')}>Mark Disbursed</Button>
                    )}
                    {isLoan && LOAN_EDITABLE_FROM.includes(lead.status) && (
                      <Button block size="small" icon={<EditOutlined />} onClick={() => { loanForm.setFieldsValue({ loanAmount: lead.loanAmount }); setLoanOpen(true); }}>Edit Loan Amount</Button>
                    )}
                    {canChangeProduct && (
                      <Button block size="small" icon={<SwapOutlined />} onClick={openProductModal}>Change Product</Button>
                    )}
                    {REJECTABLE_FROM.includes(lead.status) && (
                      <Button block size="small" danger icon={<CloseOutlined />} onClick={() => openStatusModal('rejected', 'Rejected')}>Reject</Button>
                    )}
                    {lead.status === 'approved' && ['agency', 'admin'].includes(role) && !hasPaidPart(lead) && (
                      <Button block size="small" onClick={undoApproval}>Undo Approval</Button>
                    )}
                    {lead.status === 'rejected' && ['agency', 'admin'].includes(role) && (
                      <Button block size="small" onClick={undoRejection}>Undo Rejection</Button>
                    )}
                    {lead.clawback?.allowed && (
                      <Button block size="small" danger icon={<RollbackOutlined />} onClick={() => setClawback({ open: true, reason: '', saving: false })}>Clawback</Button>
                    )}
                    {clawbackBlocked && <ClawbackBlockedNote reason={clawbackBlocked} style={{ fontSize: 12 }} />}
                  </>
                )}
                {!['disbursed', 'rejected'].includes(lead.status) && (
                  <div style={{ marginTop: 4 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Assign Employees</div>
                    <Select showSearch optionFilterProp="label" allowClear placeholder="CPV employee" loading={assigningEmployee === 'cpv'} value={lead.assignedCpvEmployee?._id || undefined} onChange={(val) => assignEmployee(val || null, 'cpv')} size="small" style={{ width: '100%', marginBottom: 4 }} options={employees.filter((e) => e.isActive && e.employeeType === 'cpv').map((e) => ({ value: e._id, label: e.name || e.email }))} />
                    <Select showSearch optionFilterProp="label" allowClear placeholder="Sales employee" loading={assigningEmployee === 'sales'} value={lead.assignedSalesEmployee?._id || undefined} onChange={(val) => assignEmployee(val || null, 'sales')} size="small" style={{ width: '100%' }} options={employees.filter((e) => e.isActive && e.employeeType === 'sales').map((e) => ({ value: e._id, label: e.name || e.email }))} />
                  </div>
                )}
              </Space>
            </Card>
          )}

          {/* Admin Actions */}
          {role === 'admin' && (
            <Card size="small" title={sectionLabel('Actions')} style={cardStyle} styles={{ body: cardBodyStyle }}>
              {hasMilestones && loanDoneTypes.length > 0 && (
                <Space style={{ marginBottom: 10, flexWrap: 'wrap' }}>
                  {loanDoneTypes.map((t) => <Tag key={t} color="green" style={{ margin: 0 }}>{ACTION_LABELS[t]} ✓</Tag>)}
                </Space>
              )}
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                {locked ? lockedNote : (
                  <>
                    {['submitted', 'under_review', 'assigned'].includes(lead.status) && (
                      <Button block size="small" type="primary" icon={<CheckOutlined />} onClick={() => openStatusModal('approved', 'Approved')}>Approve</Button>
                    )}
                    {hasMilestones && loanActions.buttons.map((b) => (
                      <Button key={b.type} block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: b.type }); }}>{b.label}</Button>
                    ))}
                    {isLoan && LOAN_EDITABLE_FROM.includes(lead.status) && (
                      <Button block size="small" icon={<EditOutlined />} onClick={() => { loanForm.setFieldsValue({ loanAmount: lead.loanAmount }); setLoanOpen(true); }}>Edit Loan Amount</Button>
                    )}
                    {canChangeProduct && (
                      <Button block size="small" icon={<SwapOutlined />} onClick={openProductModal}>Change Product</Button>
                    )}
                    {lead.status === 'approved' && (
                      <Button block size="small" onClick={() => openStatusModal('disbursed', 'Disbursed')}>Mark Disbursed</Button>
                    )}
                    {canApplyCurrentAmounts(lead, user) && (
                      <Button block size="small" icon={<DollarOutlined />} onClick={applyCurrentAmounts}>Apply Current Amounts</Button>
                    )}
                    {(REJECTABLE_FROM.includes(lead.status) || canRejectPaid(lead)) && (
                      <Button block size="small" danger icon={<CloseOutlined />} onClick={() => openStatusModal('rejected', 'Rejected')}>Reject</Button>
                    )}
                    {lead.status === 'approved' && ['agency', 'admin'].includes(role) && !hasPaidPart(lead) && (
                      <Button block size="small" onClick={undoApproval}>Undo Approval</Button>
                    )}
                    {lead.status === 'rejected' && ['agency', 'admin'].includes(role) && (
                      <Button block size="small" onClick={undoRejection}>Undo Rejection</Button>
                    )}
                  </>
                )}
              </Space>
            </Card>
          )}

          {/* Employee Actions */}
          {role === 'employee' && (() => {
            const et = user.employeeType;
            // Agency Coordinator ("all access except payment") gets the same
            // lead actions as a sales employee — the one thing withheld from
            // Coordinator is payment/payout visibility, handled elsewhere
            // (not in this action set at all).
            const hasFullAccess = et === 'sales' || et === 'coordinator';
            return (
              <Card size="small" title={sectionLabel('Actions')} style={cardStyle} styles={{ body: cardBodyStyle }}>
                <Space direction="vertical" size={6} style={{ width: '100%' }}>
                  {!hasMilestones && (lead.cpvDone || lead.activateDone || lead.spendDone) && (
                    <Space style={{ flexWrap: 'wrap' }}>
                      {lead.cpvDone && <Tag color="green" style={{ margin: 0 }}>CPV ✓</Tag>}
                      {lead.activateDone && <Tag color="green" style={{ margin: 0 }}>Activated ✓</Tag>}
                      {lead.spendDone && <Tag color="green" style={{ margin: 0 }}>Spend ✓</Tag>}
                    </Space>
                  )}
                  {hasMilestones && loanDoneTypes.length > 0 && (
                    <Space style={{ flexWrap: 'wrap' }}>
                      {loanDoneTypes.map((t) => <Tag key={t} color="green" style={{ margin: 0 }}>{ACTION_LABELS[t]} ✓</Tag>)}
                    </Space>
                  )}
                  {locked ? lockedNote : (
                    <>
                      {et === 'cpv' && !hasMilestones && cardActions.cpv && (
                        <Button block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: 'cpv' }); }}>Mark CPV Done</Button>
                      )}
                      {hasFullAccess && ['submitted', 'under_review', 'assigned'].includes(lead.status) && (
                        <Button block size="small" type="primary" icon={<CheckOutlined />} onClick={() => openStatusModal('approved', 'Approved')}>Approve</Button>
                      )}
                      {hasFullAccess && !hasMilestones && cardActions.activate && (
                        <Button block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: 'activate' }); }}>Mark Activated</Button>
                      )}
                      {hasFullAccess && !hasMilestones && cardActions.spend && (
                        <Button block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: 'spend' }); }}>Mark Spend Done</Button>
                      )}
                      {hasFullAccess && !hasMilestones && cardActions.canDisburse && (
                        <Button block size="small" style={{ background: '#7c3aed', color: '#fff', borderColor: '#7c3aed' }} icon={<DollarOutlined />} onClick={() => openStatusModal('disbursed', 'Disbursed')}>Mark Disbursed</Button>
                      )}
                      {hasFullAccess && hasMilestones && loanActions.buttons.map((b) => (
                        <Button key={b.type} block size="small" onClick={() => { actionForm.resetFields(); setActionModal({ open: true, type: b.type }); }}>{b.label}</Button>
                      ))}
                      {hasFullAccess && hasMilestones && loanActions.canDisburse && (
                        <Button block size="small" style={{ background: '#7c3aed', color: '#fff', borderColor: '#7c3aed' }} icon={<DollarOutlined />} onClick={() => openStatusModal('disbursed', 'Disbursed')}>Mark Disbursed</Button>
                      )}
                      {hasFullAccess && isLoan && LOAN_EDITABLE_FROM.includes(lead.status) && (
                        <Button block size="small" icon={<EditOutlined />} onClick={() => { loanForm.setFieldsValue({ loanAmount: lead.loanAmount }); setLoanOpen(true); }}>Edit Loan Amount</Button>
                      )}
                      {canChangeProduct && (
                        <Button block size="small" icon={<SwapOutlined />} onClick={openProductModal}>Change Product</Button>
                      )}
                      {hasFullAccess && REJECTABLE_FROM.includes(lead.status) && (
                        <Button block size="small" danger icon={<CloseOutlined />} onClick={() => openStatusModal('rejected', 'Rejected')}>Reject</Button>
                      )}
                    </>
                  )}
                  {et === 'coordinator' && !['disbursed', 'rejected'].includes(lead.status) && (
                    <div style={{ marginTop: 4 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Assign Employees</div>
                      <Select showSearch optionFilterProp="label" allowClear placeholder="CPV employee" loading={assigningEmployee === 'cpv'} value={lead.assignedCpvEmployee?._id || undefined} onChange={(val) => assignEmployee(val || null, 'cpv')} size="small" style={{ width: '100%', marginBottom: 4 }} options={employees.filter((e) => e.isActive && e.employeeType === 'cpv').map((e) => ({ value: e._id, label: e.name || e.email }))} />
                      <Select showSearch optionFilterProp="label" allowClear placeholder="Sales employee" loading={assigningEmployee === 'sales'} value={lead.assignedSalesEmployee?._id || undefined} onChange={(val) => assignEmployee(val || null, 'sales')} size="small" style={{ width: '100%' }} options={employees.filter((e) => e.isActive && e.employeeType === 'sales').map((e) => ({ value: e._id, label: e.name || e.email }))} />
                    </div>
                  )}
                  {/* Status (lead label) for Coordinator + Sales — same options and stage rule as the agency Status card */}
                  {hasFullAccess && ['submitted', 'under_review', 'assigned'].includes(lead.status) && (
                    <div style={{ marginTop: 4 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Status</div>
                      <Select showSearch optionFilterProp="searchText" placeholder="Set stage..." value={lead.employeeStatus?._id || lead.employeeStatus || undefined} loading={empStatusSaving} onChange={(val) => updateEmpStatus(val || null)} size="small" style={{ width: '100%' }} options={labelStatuses.map((s) => ({ value: s._id, searchText: s.label, label: <Tag color={s.color}>{s.label}</Tag> }))} />
                    </div>
                  )}
                  {/* Status Label — hidden per request, keep code for later restore
                  <div style={{ marginTop: 4 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Status Label</div>
                    <Select placeholder="Set status..." value={lead.employeeStatus?._id || lead.employeeStatus || undefined} loading={empStatusSaving} onChange={(val) => updateEmpStatus(val || null)} size="small" style={{ width: '100%' }} options={labelStatuses.map((s) => ({ value: s._id, label: <Tag color={s.color}>{s.label}</Tag> }))} />
                  </div>
                  */}
                  <div style={{ marginTop: 4 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Consent</div>
                    <Select showSearch optionFilterProp="searchText" placeholder="Set consent..." value={lead.consentStatus?._id || lead.consentStatus || undefined} loading={consentStatusSaving} onChange={(val) => updateConsentStatus(val || null)} size="small" style={{ width: '100%' }} options={consentOptions(consentStatuses, lead.consentStatus)} />
                  </div>
                  {/* Loan Status — hidden per request, keep code for later restore
                  {isLoan && loanStatuses.length > 0 && (
                    <div style={{ marginTop: 4 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Loan Status</div>
                      <Select allowClear placeholder="Set loan stage..." value={lead.loanStatus?._id || lead.loanStatus || undefined} loading={loanStatusSaving} onChange={(val) => updateLoanStatus(val || null)} size="small" style={{ width: '100%' }} options={loanStatuses.map((s) => ({ value: s._id, label: <Tag color={s.color}>{s.label}</Tag> }))} />
                    </div>
                  )}
                  */}
                </Space>
              </Card>
            );
          })()}

          {/* Agency status/consent */}
          {role === 'agency' && (
            <>
              {['submitted', 'under_review', 'assigned'].includes(lead.status) && (
                <Card size="small" title={sectionLabel('Status')} style={cardStyle} styles={{ body: cardBodyStyle }}>
                  <Select showSearch optionFilterProp="searchText" placeholder="Set stage..." value={lead.employeeStatus?._id || lead.employeeStatus || undefined} loading={empStatusSaving} onChange={(val) => updateEmpStatus(val || null)} size="small" style={{ width: '100%' }} options={labelStatuses.map((s) => ({ value: s._id, searchText: s.label, label: <Tag color={s.color}>{s.label}</Tag> }))} />
                </Card>
              )}
              <Card size="small" title={sectionLabel('Consent')} style={cardStyle} styles={{ body: cardBodyStyle }}>
                <Select showSearch optionFilterProp="searchText" placeholder="Set consent status..." value={lead.consentStatus?._id || lead.consentStatus || undefined} loading={consentStatusSaving} onChange={(val) => updateConsentStatus(val || null)} size="small" style={{ width: '100%' }} options={consentOptions(consentStatuses, lead.consentStatus)} />
              </Card>
              {isLoan && loanStatuses.length > 0 && (
                <Card size="small" title={sectionLabel('Loan Status')} style={cardStyle} styles={{ body: cardBodyStyle }}>
                  <Select showSearch optionFilterProp="searchText" allowClear placeholder="Set loan stage..." value={lead.loanStatus?._id || lead.loanStatus || undefined} loading={loanStatusSaving} onChange={(val) => updateLoanStatus(val || null)} size="small" style={{ width: '100%' }} options={loanStatuses.map((s) => ({ value: s._id, searchText: s.label, label: <Tag color={s.color}>{s.label}</Tag> }))} />
                </Card>
              )}
            </>
          )}

          {/* Read-only stage + consent (admin/agent) */}
          {role !== 'employee' && role !== 'agency' && (
            <>
              {lead.employeeStatus && (
                <Card size="small" title={sectionLabel('Stage Status')} style={cardStyle} styles={{ body: cardBodyStyle }}>
                  <Tag color={lead.employeeStatus.color} style={{ fontSize: 12 }}>{lead.employeeStatus.label}</Tag>
                </Card>
              )}
              {lead.consentStatus && (
                <Card size="small" title={sectionLabel('Consent')} style={cardStyle} styles={{ body: cardBodyStyle }}>
                  {(() => {
                    const COLOR_MAP = { blue: '#3b82f6', green: '#22c55e', gold: '#f59e0b', orange: '#f97316', red: '#ef4444', cyan: '#06b6d4', purple: '#a855f7', default: '#94a3b8' };
                    const c = COLOR_MAP[lead.consentStatus.color] || '#94a3b8';
                    return (
                      <span style={{ display: 'inline-flex', alignItems: 'center', padding: '3px 10px', borderRadius: 999, border: `1.5px solid ${c}`, fontSize: 11, fontWeight: 700, color: c, textTransform: 'uppercase' }}>
                        {lead.consentStatus.label}
                      </span>
                    );
                  })()}
                </Card>
              )}
              {role === 'admin' && isLoan && loanStatuses.length > 0 && (
                <Card size="small" title={sectionLabel('Loan Status')} style={cardStyle} styles={{ body: cardBodyStyle }}>
                  <Select showSearch optionFilterProp="searchText" allowClear placeholder="Set loan stage..." value={lead.loanStatus?._id || lead.loanStatus || undefined} loading={loanStatusSaving} onChange={(val) => updateLoanStatus(val || null)} size="small" style={{ width: '100%' }} options={loanStatuses.map((s) => ({ value: s._id, searchText: s.label, label: <Tag color={s.color}>{s.label}</Tag> }))} />
                </Card>
              )}
            </>
          )}

          {/* Product Card — bottom of right column */}
          {product && (
            <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0', padding: '16px 18px', marginBottom: 12, boxShadow: '0 1px 6px rgba(0,0,0,0.04)' }}>
              <div style={{ fontWeight: 700, fontSize: 14, color: '#0f172a', marginBottom: 2 }}>
                {product.name}
              </div>
              <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: ['approved', 'disbursed'].includes(lead.status) ? 8 : 12 }}>
                {lead.bank?.name || ''}
                {lead.productType === 'account' && <> · Account</>}
                {lead.productType === 'credit_card' && lead.cardProduct?.cardType && (
                  <> · {cardTypeLabel(cardTypeLabels, lead.cardProduct.cardType)}</>
                )}
                {isLoan && lead.loanProduct?.loanCategory && (
                  <> · {loanKindLabel(lead.loanProduct.loanCategory)}</>
                )}
              </div>
              {['approved', 'disbursed'].includes(lead.status) && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 12 }}>
                  <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#22c55e', flexShrink: 0 }} />
                  <span style={{ color: '#16a34a', fontWeight: 600, fontSize: 12 }}>Authorized</span>
                </div>
              )}
              <div style={{ background: '#f8fafc', borderRadius: 10, padding: '12px 14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <div>
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 3 }}>Min Salary</div>
                    <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>
                      {aed(minSalary)}
                    </div>
                  </div>
                  {/* Payout is hidden from agency staff (Coordinator, CPV, Sales) — only the agency owner and Accountant see it. */}
                  {!(role === 'employee' && user.employeeType !== 'account') && (
                    <>
                      <span style={{ color: '#cbd5e1', fontSize: 20, fontWeight: 300 }}>→</span>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 3 }}>Payout</div>
                        <div style={{ fontWeight: 800, fontSize: 17, color: '#16a34a' }}>
                          {aed(isSubLead ? lead.myCommission : role === 'agency' ? lead.grossCommission : lead.commission)}
                        </div>
                      </div>
                    </>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between' }}>
                  <div>
                    {!isLoan && matchedCardBracket?.feeType && (
                      <span style={{ background: feeTypeColors(matchedCardBracket.feeType).bg, border: `1px solid ${feeTypeColors(matchedCardBracket.feeType).border}`, color: feeTypeColors(matchedCardBracket.feeType).text, fontSize: 11, fontWeight: 600, padding: '2px 10px', borderRadius: 5 }}>
                        {feeTypeLabel(matchedCardBracket.feeType)}
                      </span>
                    )}
                    {isLoan && lead.loanProduct?.interestRateRange && (
                      <div style={{ fontSize: 11, color: '#64748b' }}>Rate: {lead.loanProduct.interestRateRange}</div>
                    )}
                  </div>
                  {productImgSrc && (
                    <img src={productImgSrc} alt={product.name} style={{ height: 46, objectFit: 'contain', borderRadius: 5, boxShadow: '0 2px 6px rgba(0,0,0,0.12)' }} />
                  )}
                </div>
              </div>
              {isLoan && (lead.loanAmount > 0 || lead.loanType) && (
                <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  {lead.loanAmount > 0 && <InfoItem label="Loan Amount" value={aed(lead.loanAmount)} />}
                  {lead.loanType && <InfoItem label="Loan Type" value={LOAN_TYPE_LABELS[lead.loanType] || lead.loanType} />}
                  {lead.loanProduct?.maxLoanAmount > 0 && <InfoItem label="Max Loan" value={aed(lead.loanProduct.maxLoanAmount)} />}
                </div>
              )}
              {productInfoTabs.length > 0 && (
                <button
                  onClick={() => setBenefitsOpen(true)}
                  style={{ marginTop: 12, width: '100%', background: 'linear-gradient(90deg, #7C3AED, #0EA5E9)', border: 'none', borderRadius: 10, padding: '10px 0', fontSize: 13, fontWeight: 700, color: '#fff', cursor: 'pointer', letterSpacing: 0.3, boxShadow: '0 4px 14px rgba(124,58,237,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                >
                  <SendOutlined style={{ fontSize: 13 }} /> Benefits &amp; Fees ↗
                </button>
              )}
            </div>
          )}

          {/* Commission — bottom right */}
          {role !== 'employee' && (
            <Card size="small" style={cardStyle} styles={{ body: cardBodyStyle }}>
              <div style={{ marginBottom: 10 }}>{sectionLabel('Commission')}</div>
              {isSubLead ? (
                <div>
                  <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>Your Commission</div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: '#0f172a' }}>{aed(lead.myCommission)}</div>
                  {lead.myCommissionStatus !== 'none' && (
                    <Tag color={overrideStatusTag(lead.myCommissionStatus).color} style={{ marginTop: 4 }}>
                      {overrideStatusTag(lead.myCommissionStatus).label}
                    </Tag>
                  )}
                  {lead.myCommissionPaidAt && (
                    <div style={{ fontSize: 11, color: '#888', marginTop: 3 }}>
                      Paid {new Date(lead.myCommissionPaidAt).toLocaleDateString()}
                      {lead.myCommissionStatus === 'clawed_back' && <span style={{ color: '#dc2626', fontWeight: 600 }}> · Clawed back</span>}
                    </div>
                  )}
                </div>
              ) : role === 'agency' ? (
                <div>
                  <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>Payable to Admin</div>
                  <div style={{ fontSize: 22, fontWeight: 700, color: '#0f172a' }}>{aed(lead.grossCommission)}</div>
                  {AGENCY_PAY_TAGS[lead.agencyPaymentStatus] ? (
                    <Tag color={AGENCY_PAY_TAGS[lead.agencyPaymentStatus].color} style={{ marginTop: 4 }}>{AGENCY_PAY_TAGS[lead.agencyPaymentStatus].label}</Tag>
                  ) : lead.commissionStatus !== 'none' && (
                    <Tag color={COMM_COLORS[lead.commissionStatus]} style={{ marginTop: 4 }}>{COMM_LABELS[lead.commissionStatus]}</Tag>
                  )}
                </div>
              ) : (
                <>
                  {role === 'admin' && lead.grossCommission > 0 && (
                    <>
                      <div style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>Gross (Receivable)</div>
                        <div style={{ fontSize: 20, fontWeight: 700, color: '#0f172a' }}>{aed(lead.grossCommission)}</div>
                        {isLoan && lead.loanProduct && (
                          <div style={{ fontSize: 11, color: '#888' }}>{pct(lead.loanProduct.commissionBrackets?.[0]?.receivable)} of {aed(lead.loanAmount)}</div>
                        )}
                      </div>
                      <Divider style={{ margin: '6px 0' }} />
                    </>
                  )}
                  <div>
                    <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>
                      {role === 'agent' ? 'Expected Earning' : 'Agent Payout'}
                    </div>
                    <div style={{ fontSize: 20, fontWeight: 700, color: '#0f172a' }}>{aed(lead.commission)}</div>
                    {lead.commissionStatus !== 'none' && (
                      <Tag color={COMM_COLORS[lead.commissionStatus]} style={{ marginTop: 4 }}>{COMM_LABELS[lead.commissionStatus]}</Tag>
                    )}
                    {lead.commissionPaidAt && (
                      <div style={{ fontSize: 11, color: '#888', marginTop: 3 }}>
                        Paid {new Date(lead.commissionPaidAt).toLocaleDateString()}
                        {locked && <span style={{ color: '#dc2626', fontWeight: 600 }}> · Clawed back</span>}
                      </div>
                    )}
                    {role === 'admin' && lead.commissionStatus === 'paid' && lead.commissionTakenBack > 0 && (
                      <div style={{ fontSize: 11, color: '#dc2626', marginTop: 3 }}>{aed(lead.commissionTakenBack)} taken back</div>
                    )}
                  </div>
                  {role === 'admin' && lead.smallAgency && (
                    <>
                      <Divider style={{ margin: '10px 0' }} />
                      <SmallAgencyShare lead={lead} />
                    </>
                  )}
                </>
              )}
            </Card>
          )}

        </Col>
      </Row>

      {/* Clawback modal (agency owner) */}
      <Modal
        title="Clawback this card?"
        open={clawback.open}
        onCancel={() => !clawback.saving && setClawback({ open: false, reason: '', saving: false })}
        onOk={confirmClawback}
        okText="Clawback"
        okButtonProps={{ danger: true, disabled: !clawback.reason.trim() }}
        confirmLoading={clawback.saving}
        destroyOnClose
        width={440}
      >
        <div style={{ fontSize: 13, color: '#334155', marginBottom: 6 }}>
          {clawbackConfirmText(lead.clawback)}
        </div>
        {lead.clawback?.until && (
          <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 12 }}>
            Clawback allowed until {new Date(lead.clawback.until).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })}
          </div>
        )}
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Reason</div>
        <Input.TextArea
          rows={3}
          maxLength={300}
          showCount
          placeholder="e.g. Customer closed the card"
          value={clawback.reason}
          onChange={(e) => setClawback((c) => ({ ...c, reason: e.target.value }))}
        />
      </Modal>

      {/* Status update modal */}
      <Modal title={`Move to: ${statusModal.label}`} open={statusModal.open} onCancel={() => setStatusModal({ open: false, status: null, label: '' })} onOk={confirmStatusUpdate} okText={isLoan && statusModal.status === 'disbursed' ? 'Yes, mark disbursed' : 'Confirm'} confirmLoading={statusSaving} destroyOnClose>
        {isLoan && statusModal.status === 'disbursed' && <FinalLoanAmount lead={lead} />}
        {role === 'admin' && statusModal.status === 'rejected' && hasPaidPart(lead) && (
          <Alert type="warning" showIcon style={{ marginBottom: 12, borderRadius: 10 }} title="Money was already paid for this lead. It will be taken back from the next payouts." />
        )}
        <Form form={statusNoteForm} layout="vertical">
          <Form.Item name="note" label="Note (optional)">
            <Input.TextArea rows={3} placeholder="Add a note for this stage update..." />
          </Form.Item>
        </Form>
      </Modal>

      {/* Loan amount modal */}
      <Modal title="Edit Loan Amount" open={loanOpen} onCancel={() => setLoanOpen(false)} onOk={saveLoanAmount} okText="Save" destroyOnClose width={440}>
        <ModalSummary items={[{ label: 'Client', value: lead.customerName }, { label: 'Product', value: lead.loanProduct?.name }]} />
        <Form form={loanForm} layout="vertical">
          <Form.Item name="loanAmount" label="Loan Amount (AED)" rules={[{ required: true }]}>
            <InputNumber min={1} step={1000} style={{ width: '100%' }} prefix={aedSymbol()} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Edit Customer Details modal — phone and salary shown read-only */}
      <Modal title="Edit Customer Details" open={customerModalOpen} onCancel={() => setCustomerModalOpen(false)} onOk={saveCustomerDetails} okText="Save" confirmLoading={customerSaving} destroyOnClose width={560}>
        <ModalSummary items={[{ label: 'Phone (not editable)', value: lead.phone }, { label: 'Monthly Salary (not editable)', value: lead.customerSalary > 0 ? aed(lead.customerSalary) : null }]} />
        <Form form={customerForm} layout="vertical">
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="customerName" label="Full Name (as per Emirates ID)" rules={[{ required: true, whitespace: true, message: 'Name required' }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="email" label="Email" rules={[{ type: 'email', message: 'Invalid email' }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="referenceNo" label="Reference No.">
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="nationality" label="Nationality">
                <Select showSearch allowClear placeholder="Select nationality" options={NATIONALITIES} filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="city" label="City">
                <Select showSearch optionFilterProp="label" allowClear placeholder="Select city" options={CITIES} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="visaType" label="Visa Type">
                <Select showSearch optionFilterProp="label" allowClear placeholder="Select visa type" options={VISA_OPTIONS} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="companyName" label="Company">
                <CompanyCombobox />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="jobTitle" label="Job Title">
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="yearsOfExperience" label="Length of Service (yrs)">
                <InputNumber min={0} max={60} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>

      {/* Change Product modal */}
      <Modal title="Change Product" open={productModalOpen} onCancel={() => setProductModalOpen(false)} onOk={saveProductChange} okText="Save" confirmLoading={productSaving} destroyOnClose width={480}>
        <ModalSummary items={[{ label: 'Client', value: lead.customerName }, { label: 'Current Product', value: product?.name }]} />
        <Form form={productForm} layout="vertical">
          <Form.Item name="bank" label="Bank" rules={[{ required: true, message: 'Select a bank' }]}>
            <Select
              showSearch
              allowClear
              placeholder="Select bank"
              loading={productCatalogueLoading}
              options={productBankOptions}
              onChange={onProductBankChange}
              filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
            />
          </Form.Item>
          <Form.Item name="productId" label="Product" rules={[{ required: true, message: 'Select a product' }]}>
            <Select
              showSearch
              disabled={!selectedProductBankId}
              placeholder={selectedProductBankId ? 'Select product' : 'Select a bank first'}
              loading={productCatalogueLoading}
              options={productOptions}
              filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* CPV / Activate modal */}
      <Modal title={`Mark ${ACTION_LABELS[actionModal.type] || ''} Done`} open={actionModal.open} onCancel={() => setActionModal({ open: false, type: null })} onOk={confirmAction} okText="Confirm" confirmLoading={actionSaving} destroyOnClose>
        <Form form={actionForm} layout="vertical">
          <Form.Item name="note" label="Note (optional)">
            <Input.TextArea rows={3} placeholder="Add a note..." />
          </Form.Item>
        </Form>
      </Modal>

      {/* Complete Referral Lead modal */}
      <Modal
        title="Complete Referral Lead"
        open={completeOpen}
        onCancel={() => setCompleteOpen(false)}
        onOk={submitCompleteReferral}
        okText="Submit Lead"
        confirmLoading={completing}
        destroyOnClose
        width={480}
      >
        <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 16 }}>
          Select the product for <strong>{lead.customerName}</strong>. The lead will be sent to the agency once submitted.
        </Typography.Text>
        <Segmented
          block
          value={completeProdType}
          onChange={(v) => {
            setCompleteProdType(v);
            setSelectedCard(null);
            setSelectedCompleteLoan(null);
            setSelectedBracket(null);
            completeForm.resetFields(['cardProduct', 'loanProduct', 'salaryBracket', 'loanAmount', 'loanType']);
          }}
          options={[
            { label: 'Credit Card', value: 'credit_card' },
            { label: 'Loan', value: 'loan' },
          ]}
          style={{ marginBottom: 16 }}
        />
        <Form form={completeForm} layout="vertical">
          {completeProdType === 'credit_card' ? (
            <>
              <Form.Item name="cardProduct" label="Card Product" rules={[{ required: true, message: 'Select a card' }]}>
                <Select
                  showSearch
                  placeholder="Select card product"
                  optionFilterProp="label"
                  onChange={onCompleteCardSelect}
                  options={cardProducts.map((c) => ({ value: c._id, label: `${c.name} — ${c.bank?.name || ''}` }))}
                />
              </Form.Item>
              {selectedCard?.commissionBrackets?.length > 0 && !completeSalaryBased && (
                <Form.Item name="salaryBracket" label="Salary Bracket" rules={[{ required: true, message: 'Select salary bracket' }]}>
                  <Select
                    onChange={onCompleteBracketSelect}
                    options={[...selectedCard.commissionBrackets]
                      .sort((a, b) => a.minimumSalary - b.minimumSalary)
                      .map((b) => ({
                        value: b.minimumSalary,
                        label: <>Min. {aed(b.minimumSalary)} · {feeTypeLabel(b.feeType)} · {aed(b.payable)}</>,
                      }))}
                  />
                </Form.Item>
              )}
              {selectedBracket && (
                <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 8, padding: '10px 14px', marginBottom: 8 }}>
                  <div style={{ fontSize: 11, color: '#166534', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5 }}>Expected Earning</div>
                  <div style={{ fontWeight: 800, fontSize: 18, color: '#15803d' }}>{aed(selectedBracket.payable)}</div>
                  {completeSalaryBased && (
                    <div style={{ fontSize: 11, color: '#166534', marginTop: 2 }}>
                      Salary tier <span style={{ whiteSpace: 'nowrap' }}>{aedSymbol()}{tierRangeText(selectedCard.commissionBrackets, selectedBracket.minimumSalary)}</span> · client salary {aed(lead.customerSalary)}
                    </div>
                  )}
                </div>
              )}
              {completeSalaryBased && !selectedBracket && (
                <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '10px 14px', marginBottom: 8, fontSize: 12, color: '#b91c1c', fontWeight: 600 }}>
                  Client salary ({aed(lead.customerSalary)}) is below this card's minimum of {aed(lowestTierSalary(selectedCard.commissionBrackets))}. Choose another card.
                </div>
              )}
            </>
          ) : (
            <>
              <Form.Item name="loanProduct" label="Loan Product" rules={[{ required: true, message: 'Select a loan product' }]}>
                <Select
                  showSearch
                  placeholder="Select loan product"
                  optionFilterProp="label"
                  onChange={onCompleteLoanSelect}
                  options={loanProducts.map((l) => ({ value: l._id, label: `${l.name} — ${l.bank?.name || ''}` }))}
                />
              </Form.Item>
              <Form.Item name="loanAmount" label="Loan Amount (AED)">
                <InputNumber min={1} step={1000} style={{ width: '100%' }} placeholder="e.g. 50000" />
              </Form.Item>
              {selectedCompleteLoan && (() => {
                // Single-option categories (auto_loan/pos_loan) were already
                // set automatically in onCompleteLoanSelect and don't need a
                // dropdown at all — everything else, including mortgage's
                // genuine New/Buyout choice, is shown and required so this
                // never silently completes with loanType left blank.
                const fixed = LOAN_TYPE_OPTIONS_BY_CATEGORY[selectedCompleteLoan.loanCategory];
                if (fixed && fixed.length === 1) return null;
                return (
                  <Form.Item name="loanType" label="Loan Type" rules={[{ required: true, message: 'Select loan type' }]}>
                    <Select placeholder="Select type" options={fixed || OTHER_LOAN_TYPE_OPTIONS} />
                  </Form.Item>
                );
              })()}
            </>
          )}
        </Form>
      </Modal>

      {/* Terms & Conditions modal — shown before completing referral lead */}
      <Modal
        title="Terms & Conditions"
        open={termsOpen}
        onCancel={() => setTermsOpen(false)}
        onOk={confirmCompleteReferral}
        okText="I Agree — Submit Lead"
        confirmLoading={completing}
        width={520}
        destroyOnClose
      >
        <div style={{ background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: 6, padding: 16, maxHeight: 320, overflowY: 'auto' }}>
          <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, margin: 0, color: '#374151' }}>
            {TERMS}
          </pre>
        </div>
      </Modal>
    </>
  );
}
