import { useEffect, useState } from 'react';
import {
  Button, Table, Modal, Form, Input, InputNumber, Select, Space,
  Popconfirm, Typography, Tag, message, Divider, Tabs, Switch, Row, Col,
} from 'antd';
import { PlusOutlined, EditOutlined, DeleteOutlined, MinusCircleOutlined, SearchOutlined } from '@ant-design/icons';
import QuillEditor from '../../components/QuillEditor';
import api from '../../api/client';
import BulkToggleBar from '../../components/BulkToggleBar';
import { aed } from '../../utils/dirham';
import ProductImageUpload from '../../components/ProductImageUpload';
import productImageUrl, { initialImageList, saveProductImage } from '../../utils/productImage';

// Same toolbar as the card content editors: the link button opens one box for the link's text and URL.
const PRODUCT_EDITOR_OPTIONS = {
  modules: {
    toolbar: [
      [{ header: [2, 3, false] }],
      ['bold', 'italic'],
      [{ list: 'ordered' }, { list: 'bullet' }],
      ['link'],
      ['clean'],
    ],
  },
};

const pct = (n) => `${Number(n || 0)}%`;

const LOAN_CATEGORIES = [
  { value: 'personal',  label: 'Personal Loan' },
  { value: 'mortgage',  label: 'Mortgage Loan' },
  { value: 'investor',  label: 'Investor Loan' },
  { value: 'business',  label: 'Business Loan' },
  { value: 'auto_loan', label: 'Auto Loan' },
  { value: 'buyout',    label: 'Buyout Loan' },
  { value: 'fresh',     label: 'Fresh Loan' },
  { value: 'pdc',       label: 'PDC Loans' },
  { value: 'stl',       label: 'STL Loan' },
  { value: 'pos_loan',  label: 'POS Loan' },
];

// Buyout / Fresh / PDC / STL are no longer offered as categories (removed
// from the filter and the add/edit form). They stay in LOAN_CATEGORIES only
// so any older product still saved with one shows a proper label.
const RETIRED_CATEGORIES = ['buyout', 'fresh', 'pdc', 'stl'];
const CATEGORY_OPTIONS = LOAN_CATEGORIES.filter((c) => !RETIRED_CATEGORIES.includes(c.value));

const CATEGORY_COLOR = {
  personal:  'cyan',
  mortgage:  'purple',
  investor:  'gold',
  business:  'blue',
  auto_loan: 'green',
  buyout:    'volcano',
  fresh:     'lime',
  pdc:       'geekblue',
  stl:       'orange',
  pos_loan:  'magenta',
};

function LoanProducts() {
  const [loans, setLoans] = useState([]);
  const [selectedRowKeys, setSelectedRowKeys] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(null);
  const [banks, setBanks] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [loanSearch, setLoanSearch] = useState('');
  const [bankFilter, setBankFilter] = useState(null);
  const [agencyFilter, setAgencyFilter] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState(null);
  const [benefitsHtml, setBenefitsHtml] = useState('');
  const [feesHtml, setFeesHtml] = useState('');
  const [imageList, setImageList] = useState([]);
  const [form] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const [loansRes, banksRes, agenciesRes] = await Promise.all([
        api.get('/loan-products'),
        api.get('/banks'),
        api.get('/agencies'),
      ]);
      setLoans(loansRes.data);
      setBanks(banksRes.data);
      setAgencies(agenciesRes.data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ isActive: true, agentVisible: true, sendConsent: true, websiteVisible: true });
    setBenefitsHtml('');
    setFeesHtml('');
    setImageList([]);
    setOpen(true);
  };
  const openEdit = (l) => {
    setEditing(l);
    form.setFieldsValue({
      name: l.name,
      loanCategory: l.loanCategory,
      bank: l.bank?._id,
      agency: l.agency?._id,
      assignedAgencies: (l.assignedAgencies || []).map((a) => a?._id || a),
      isActive: l.isActive,
      agentVisible: l.agentVisible !== false,
      sendConsent: l.sendConsent !== false,
      websiteVisible: l.websiteVisible !== false,
      commissionBrackets: l.commissionBrackets || [],
      interestRateRange: l.interestRateRange,
      rateMin: l.rateMin ?? null,
      rateMax: l.rateMax ?? null,
      rateType: l.rateType || '',
      rateBasis: l.rateBasis || 'reducing',
      loanType: l.loanType || 'Conventional',
      tenureMaxMonths: l.tenureMaxMonths ?? null,
      minSalary: l.minSalary ?? null,
      maxAmountNum: l.maxAmountNum ?? null,
      minTurnover: l.minTurnover ?? null,
      collateralRequired: l.collateralRequired || false,
      minPosHistoryMonths: l.minPosHistoryMonths ?? null,
      maxAmountNote: l.maxAmountNote || '',
      salaryTransferRequired: l.salaryTransferRequired === true ? 'yes' : l.salaryTransferRequired === false ? 'no' : 'varies',
      tags: l.tags || [],
      processingFee: l.processingFee || '',
      earlySettlement: l.earlySettlement || '',
      lateFee: l.lateFee || '',
      disclosedNote: l.disclosedNote || '',
      source: l.source || '',
      sourceLabel: l.sourceLabel || '',
      keyNotes: l.keyNotes,
      redirectUrl: l.redirectUrl || '',
      redirectActive: l.redirectActive || false,
      referralVisible: l.referralVisible || false,
    });
    setBenefitsHtml(l.benefits || '');
    setFeesHtml(l.feesEligibility || '');
    setImageList(initialImageList('loan', l));
    setOpen(true);
  };

  const onSubmit = async () => {
    const values = await form.validateFields();
    try {
      const strVal = values.salaryTransferRequired;
      values.salaryTransferRequired = strVal === 'yes' ? true : strVal === 'no' ? false : null;
      const payload = { ...values, benefits: benefitsHtml, feesEligibility: feesHtml };
      const { data: saved } = editing
        ? await api.put(`/loan-products/${editing._id}`, payload)
        : await api.post('/loan-products', payload);
      try {
        await saveProductImage('/loan-products', saved._id, imageList, !!editing?.productImage);
        message.success(editing ? 'Loan product updated' : 'Loan product created');
      } catch (err) {
        message.warning(`Loan product saved, but the image failed: ${err.response?.data?.message || err.message}`);
      }
      setOpen(false);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Save failed');
    }
  };

  const onDelete = async (id) => {
    try {
      await api.delete(`/loan-products/${id}`);
      message.success('Loan product deleted');
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Delete failed');
    }
  };

  // Bulk on/off for Status / Agent Visible / Website Visible / Send Consent — same PUT the row switches use.
  const bulkUpdate = async (field, value) => {
    setBulkBusy(`${field}:${value}`);
    try {
      const results = await Promise.allSettled(
        selectedRowKeys.map((id) => {
          return api.put(`/loan-products/${id}`, { [field]: value });
        })
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      const done = results.length - failed;
      if (done) message.success(`Updated ${done} product${done !== 1 ? 's' : ''}`);
      if (failed) message.error(`${failed} update${failed !== 1 ? 's' : ''} failed`);
      setSelectedRowKeys([]);
      load();
    } finally {
      setBulkBusy(null);
    }
  };

  const toggleActive = async (row) => {
    try {
      await api.put(`/loan-products/${row._id}`, { isActive: !row.isActive });
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const toggleAgentVisible = async (row) => {
    try {
      await api.put(`/loan-products/${row._id}`, { agentVisible: row.agentVisible === false });
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const toggleSendConsent = async (row) => {
    try {
      await api.put(`/loan-products/${row._id}`, { sendConsent: row.sendConsent === false });
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const toggleWebsiteVisible = async (row) => {
    try {
      await api.put(`/loan-products/${row._id}`, { websiteVisible: row.websiteVisible === false });
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const bankOptions = banks.map((b) => ({ value: b._id, label: b.name }));
  const agencyOptions = agencies.map((a) => ({ value: a._id, label: a.name || a.email }));

  const columns = [
    {
      title: 'Image',
      width: 70,
      render: (_, row) => row.productImage
        ? <img src={productImageUrl('loan', row)} alt="" onClick={() => openEdit(row)} style={{ width: 52, height: 34, objectFit: 'contain', borderRadius: 4, border: '1px solid #e2e8f0', cursor: 'pointer' }} />
        : <span style={{ color: '#cbd5e1', fontSize: 12 }}>—</span>,
    },
    { title: 'Loan Name', dataIndex: 'name', render: (v, row) => <span onClick={() => openEdit(row)} style={{ fontWeight: 600, cursor: 'pointer' }}>{v}</span> },
    {
      title: 'Category',
      dataIndex: 'loanCategory',
      render: (v) => {
        const cat = LOAN_CATEGORIES.find((c) => c.value === v);
        return <Tag color={CATEGORY_COLOR[v] || 'default'}>{cat?.label || v}</Tag>;
      },
    },
    { title: 'Bank', render: (_, row) => row.bank?.name || '—' },
    { title: 'Agency', render: (_, row) => row.agency?.name || row.agency?.email || '—' },
    {
      title: 'Brackets',
      render: (_, row) => {
        const b = row.commissionBrackets || [];
        if (!b.length) return <Typography.Text type="secondary">—</Typography.Text>;
        return (
          <Space direction="vertical" size={2}>
            {b.map((br, i) => (
              <Typography.Text key={i} style={{ fontSize: 12 }}>
                ≥ {aed(br.minimumSalary)} → R: {pct(br.receivable)} / P: {pct(br.payable)}
              </Typography.Text>
            ))}
          </Space>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'isActive',
      render: (v, row) => (
        <Switch
          checked={v}
          checkedChildren="Active"
          unCheckedChildren="Inactive"
          onChange={() => toggleActive(row)}
        />
      ),
    },
    {
      title: 'Agent Visible',
      dataIndex: 'agentVisible',
      render: (v, row) => (
        <Switch
          checked={v !== false}
          checkedChildren="Visible"
          unCheckedChildren="Hidden"
          onChange={() => toggleAgentVisible(row)}
        />
      ),
    },
    {
      title: 'Website Visible',
      dataIndex: 'websiteVisible',
      render: (v, row) => (
        <Switch
          checked={v !== false}
          checkedChildren="Visible"
          unCheckedChildren="Hidden"
          onChange={() => toggleWebsiteVisible(row)}
        />
      ),
    },
    {
      title: 'Send Consent',
      dataIndex: 'sendConsent',
      render: (v, row) => (
        <Switch
          checked={v !== false}
          checkedChildren="On"
          unCheckedChildren="Off"
          onChange={() => toggleSendConsent(row)}
        />
      ),
    },
    {
      title: 'Actions',
      width: 200,
      render: (_, row) => (
        <Space>
          <Button icon={<EditOutlined />} onClick={() => openEdit(row)}>Edit</Button>
          <Popconfirm title="Delete this loan product?" onConfirm={() => onDelete(row._id)}>
            <Button danger icon={<DeleteOutlined />}>Delete</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>Loan Products</h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>Add Loan</Button>
        </div>
      </div>

      <div className="leads-filter-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        <Input
          allowClear
          placeholder="Search loan name..."
          prefix={<SearchOutlined />}
          value={loanSearch}
          onChange={(e) => setLoanSearch(e.target.value)}
          style={{ width: 260, maxWidth: '100%', flexShrink: 1, borderRadius: 6 }}
        />
        <Select
          showSearch optionFilterProp="label"
          allowClear
          placeholder="All Banks"
          value={bankFilter}
          onChange={setBankFilter}
          options={banks.map((b) => ({ value: b._id, label: b.name }))}
          style={{ width: 180, maxWidth: '100%', flexShrink: 1, borderRadius: 6 }}
        />
        <Select
          showSearch optionFilterProp="label"
          allowClear
          placeholder="All Agencies"
          value={agencyFilter}
          onChange={setAgencyFilter}
          options={agencies.map((a) => ({ value: a._id, label: a.name }))}
          style={{ width: 180, maxWidth: '100%', flexShrink: 1 }}
        />
        <Select
          showSearch optionFilterProp="label"
          allowClear
          placeholder="All Categories"
          value={categoryFilter}
          onChange={setCategoryFilter}
          options={CATEGORY_OPTIONS}
          style={{ width: 180, maxWidth: '100%', flexShrink: 1 }}
        />
      </div>
      <BulkToggleBar count={selectedRowKeys.length} busy={bulkBusy} onApply={bulkUpdate} onClear={() => setSelectedRowKeys([])} />
      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <Table size="small" rowKey="_id" rowSelection={{ selectedRowKeys, onChange: setSelectedRowKeys }} loading={loading} scroll={{ x: 'max-content' }} dataSource={loans.filter((l) => {
          if (loanSearch.trim()) {
            const q = loanSearch.trim().toLowerCase();
            if (!l.name.toLowerCase().includes(q) && !(l.bank?.name || '').toLowerCase().includes(q)) return false;
          }
          if (bankFilter && l.bank?._id !== bankFilter) return false;
          if (agencyFilter && l.agency?._id !== agencyFilter) return false;
          if (categoryFilter && l.loanCategory !== categoryFilter) return false;
          return true;
        })} columns={columns} />
      </div>

      <Modal
        title={editing ? 'Edit Loan Product' : 'Add Loan Product'}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={onSubmit}
        okText="Save"
        destroyOnClose
        width={780}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="Loan Name" rules={[{ required: true, message: 'Loan name is required' }]}>
            <Input placeholder="e.g. Emirates NBD Personal Loan" />
          </Form.Item>
          <Form.Item name="loanCategory" label="Loan Category" rules={[{ required: true, message: 'Loan category is required' }]}>
            <Select showSearch optionFilterProp="label" options={CATEGORY_OPTIONS} placeholder="Select category" />
          </Form.Item>
          <Form.Item name="bank" label="Bank" rules={[{ required: true, message: 'Bank is required' }]}>
            <Select
              showSearch
              options={bankOptions}
              placeholder="Select bank"
              filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
            />
          </Form.Item>
          <Form.Item name="agency" label="Agency" rules={[{ required: true, message: 'Agency is required' }]}>
            <Select
              showSearch
              options={agencyOptions}
              placeholder="Select agency"
              filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
            />
          </Form.Item>
          <Form.Item
            name="assignedAgencies"
            label="Assign to Agencies"
            tooltip="Leave empty to keep this product visible to every agency (default). Pick specific agencies to restrict it to only them."
          >
            <Select
              mode="multiple"
              allowClear
              showSearch
              placeholder="All agencies (default) — pick to restrict"
              options={agencyOptions}
              filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
            />
          </Form.Item>

          <ProductImageUpload label="Loan Image" fileList={imageList} setFileList={setImageList} />

          <Divider orientation="left" style={{ fontSize: 13 }}>Bank Product Info</Divider>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="loanType" label="Loan Type">
                <Select options={[{ value: 'Conventional', label: 'Conventional' }, { value: 'Islamic', label: 'Islamic' }]} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="rateBasis" label="Rate Basis">
                <Select options={[{ value: 'reducing', label: 'Reducing Balance' }, { value: 'flat', label: 'Flat Rate' }, { value: 'fixed', label: 'Fixed' }]} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col xs={24} sm={8}>
              <Form.Item name="rateMin" label="Rate Min (%)">
                <InputNumber min={0} max={100} step={0.01} precision={2} style={{ width: '100%' }} placeholder="2.00" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="rateMax" label="Rate Max (%)">
                <InputNumber min={0} max={100} step={0.01} precision={2} style={{ width: '100%' }} placeholder="10.00" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="rateType" label="Rate Label">
                <Input placeholder="e.g. Flat Profit Rate" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="interestRateRange" label="Interest Rate Range (display text)">
            <Input placeholder="e.g. 2.00%–10.00% flat p.a." />
          </Form.Item>
          <Row gutter={12}>
            <Col xs={24} sm={8}>
              <Form.Item name="tenureMaxMonths" label="Max Tenure (months)">
                <InputNumber min={0} style={{ width: '100%' }} placeholder="48" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="minSalary" label="Min Salary (AED)">
                <InputNumber min={0} step={500} style={{ width: '100%' }} placeholder="8000" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="maxAmountNum" label="Max Amount (AED)">
                <InputNumber min={0} step={100000} style={{ width: '100%' }} placeholder="4000000" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col xs={24} sm={8}>
              <Form.Item name="minTurnover" label="Min Business Turnover (AED)">
                <InputNumber min={0} step={50000} style={{ width: '100%' }} placeholder="500000" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="minPosHistoryMonths" label="Min POS History (months)">
                <InputNumber min={0} style={{ width: '100%' }} placeholder="6" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="collateralRequired" label="Collateral Required" valuePropName="checked" style={{ marginTop: 4 }}>
                <Switch checkedChildren="Required" unCheckedChildren="Not Required" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="maxAmountNote" label="Amount Detail (shown on card back)">
            <Input placeholder="e.g. AED 4M for Nationals · AED 3M for Expats" />
          </Form.Item>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="salaryTransferRequired" label="Salary Transfer">
                <Select options={[{ value: 'yes', label: 'Required' }, { value: 'no', label: 'Not Required' }, { value: 'varies', label: 'Varies' }]} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="tags" label="Tags">
                <Select optionFilterProp="label" mode="multiple" options={[{ value: 'fast', label: 'Fast Approval' }, { value: 'national', label: 'UAE Nationals' }]} placeholder="Select tags" />
              </Form.Item>
            </Col>
          </Row>

          <Divider orientation="left" style={{ fontSize: 13 }}>Fees &amp; Charges</Divider>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="processingFee" label="Processing Fee">
                <Input placeholder="e.g. 0.7875%–1.05% of finance amount" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="earlySettlement" label="Early Settlement">
                <Input placeholder="e.g. 1.05% of outstanding balance" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="lateFee" label="Late Payment Fee">
                <Input placeholder="e.g. AED 210" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="disclosedNote" label="Disclosed Note (warning)">
                <Input placeholder="e.g. Rate valid until 30 Jun 2026" />
              </Form.Item>
            </Col>
          </Row>

          <Divider orientation="left" style={{ fontSize: 13 }}>Source</Divider>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="sourceLabel" label="Source Label">
                <Input placeholder="e.g. emiratesislamic.ae" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="source" label="Source URL">
                <Input placeholder="https://..." />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="keyNotes" label="Key Notes">
            <Input.TextArea rows={2} placeholder="Key product notes..." />
          </Form.Item>

          <Divider orientation="left" style={{ fontSize: 13 }}>Commission Brackets</Divider>
          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12, fontSize: 12 }}>
            Receivable = % of loan amount agency receives from bank. Payable = % of loan amount paid to agent. Highest eligible bracket applies.
          </Typography.Text>

          <Form.List name="commissionBrackets">
            {(fields, { add, remove }) => (
              <>
                {fields.map(({ key, name, ...restField }) => (
                  <Space key={key} align="baseline" style={{ display: 'flex', marginBottom: 8 }} wrap>
                    <Form.Item
                      {...restField}
                      name={[name, 'minimumSalary']}
                      label="Min Salary (AED)"
                      rules={[{ required: true, message: 'Required' }]}
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} step={500} placeholder="5000" style={{ width: 130 }} />
                    </Form.Item>
                    <Form.Item
                      {...restField}
                      name={[name, 'receivable']}
                      label="Receivable (%)"
                      tooltip="Total commission MySilah earns from the bank for this deal, as a % of the loan amount. Payable and SA Differ are paid out of this."
                      rules={[{ required: true, message: 'Required' }]}
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} max={100} step={0.1} placeholder="2.0" style={{ width: 120 }} />
                    </Form.Item>
                    <Form.Item
                      {...restField}
                      name={[name, 'payable']}
                      label="Payable (%)"
                      tooltip="Agent's share — paid to whoever submitted the lead (the agent, or the agency itself if it submitted directly). % of loan amount."
                      rules={[{ required: true, message: 'Required' }]}
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} max={100} step={0.1} placeholder="1.2" style={{ width: 120 }} />
                    </Form.Item>
                    <Form.Item
                      {...restField}
                      name={[name, 'agencyOverridePct']}
                      label="SA Differ (%)"
                      tooltip="% of the loan amount paid to the super agent (or tagging referral agency) of the submitting agent, on top of the agent's own Payable. A super agent submitting their own lead earns Payable % + this %. 0 = none."
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} max={100} step={0.1} placeholder="0.3" style={{ width: 150 }} />
                    </Form.Item>
                    {/* Legacy flat AED SA Differ — kept so leads created before the % rule still calculate the same */}
                    <Form.Item {...restField} name={[name, 'agencyOverride']} hidden>
                      <InputNumber />
                    </Form.Item>
                    {/* The level's fixed id: amounts agreed with a small agency hang on it */}
                    <Form.Item {...restField} name={[name, 'level']} hidden>
                      <Input />
                    </Form.Item>
                    <MinusCircleOutlined
                      onClick={() => remove(name)}
                      style={{ color: '#ff4d4f', marginTop: 28, cursor: 'pointer' }}
                    />
                  </Space>
                ))}
                <Button type="dashed" onClick={() => add()} icon={<PlusOutlined />} block>
                  Add Bracket
                </Button>
              </>
            )}
          </Form.List>

          <Divider orientation="left" style={{ fontSize: 13 }}>Redirect Link</Divider>
          <Row gutter={16}>
            <Col xs={24} md={14}>
              <Form.Item
                name="redirectUrl"
                label="Redirect URL after submission"
                tooltip="Write {LEAD_NUMBER} anywhere in the link (e.g. utm_term={LEAD_NUMBER}). When a client is redirected it's replaced with their lead number, like LD-944913-0005, so the partner can match the client to our lead."
              >
                <Input placeholder="https://app.mysilah.ae/apply/..." />
              </Form.Item>
            </Col>
            <Col xs={12} md={5}>
              <Form.Item name="redirectActive" label="Redirect Active" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            <Col xs={12} md={5}>
              <Form.Item name="isActive" label="Product Active" valuePropName="checked">
                <Switch checkedChildren="Active" unCheckedChildren="Inactive" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col xs={12} md={6}>
              <Form.Item name="agentVisible" label="Visible in Agent Panel" valuePropName="checked">
                <Switch checkedChildren="Visible" unCheckedChildren="Hidden" />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <Form.Item name="websiteVisible" label="Visible in Website" valuePropName="checked">
                <Switch checkedChildren="Visible" unCheckedChildren="Hidden" />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <Form.Item
                name="sendConsent"
                label="Send Consent Message"
                valuePropName="checked"
                tooltip="Whether submitting a lead for this product sends the WhatsApp consent message to the customer."
              >
                <Switch checkedChildren="On" unCheckedChildren="Off" />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <Form.Item
                name="referralVisible"
                label="Show on Referral Form"
                valuePropName="checked"
                tooltip="Whether this product is a pickable option on the public /ref/:code referral partner form. Independent from Redirect Active."
              >
                <Switch checkedChildren="Shown" unCheckedChildren="Hidden" />
              </Form.Item>
            </Col>
          </Row>

          <Divider orientation="left" style={{ fontSize: 13 }}>Product Content</Divider>
          <Tabs
            items={[
              {
                key: 'benefits',
                label: 'Product Benefits',
                children: (
                  <QuillEditor
                    value={benefitsHtml}
                    onChange={setBenefitsHtml}
                    style={{ height: 302 }}
                    options={PRODUCT_EDITOR_OPTIONS}
                    linkDialog
                  />
                ),
              },
              {
                key: 'fees',
                label: 'Fees & Eligibility',
                children: (
                  <QuillEditor
                    value={feesHtml}
                    onChange={setFeesHtml}
                    style={{ height: 302 }}
                    options={PRODUCT_EDITOR_OPTIONS}
                    linkDialog
                  />
                ),
              },
            ]}
          />
        </Form>
      </Modal>
    </>
  );
}

export default LoanProducts;
