const EmployeeStatus = require('../models/EmployeeStatus');
const Lead = require('../models/Lead');
const { createAndEmit, getAdminIds } = require('../utils/notify');

/**
 * GET /api/employee-statuses  (all roles)
 */
exports.list = async (req, res) => {
  try {
    const filter = {};
    if (req.query.statusType) filter.statusType = req.query.statusType;
    const statuses = await EmployeeStatus.find(filter).sort({ order: 1, createdAt: 1 });
    res.json(statuses);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/employee-statuses  (admin)
 */
exports.create = async (req, res) => {
  try {
    const { label, color, statusType } = req.body;
    if (!label || !String(label).trim()) {
      return res.status(400).json({ message: 'label is required' });
    }
    const status = await EmployeeStatus.create({
      label: String(label).trim(),
      color: color ? String(color).trim() : 'default',
      statusType: statusType || 'lead_label',
      createdBy: req.user._id,
    });
    res.status(201).json(status);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/employee-statuses/:id  (admin)
 */
exports.update = async (req, res) => {
  try {
    const { label, color, isActive, order, isDefault, isFixed } = req.body;
    const status = await EmployeeStatus.findById(req.params.id);
    if (!status) return res.status(404).json({ message: 'Status not found' });
    if (label != null) status.label = String(label).trim();
    if (color != null) status.color = String(color).trim();
    if (isActive != null) status.isActive = Boolean(isActive);
    if (order != null) status.order = Number(order);
    if (isDefault === true) {
      // Clear default from all others of the same statusType first
      await EmployeeStatus.updateMany({ statusType: status.statusType, _id: { $ne: status._id } }, { isDefault: false });
      status.isDefault = true;
    } else if (isDefault === false) {
      status.isDefault = false;
    }
    if (isFixed != null) status.isFixed = Boolean(isFixed);
    await status.save();
    res.json(status);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/employee-statuses/:id  (admin)
 */
exports.remove = async (req, res) => {
  try {
    const status = await EmployeeStatus.findById(req.params.id);
    if (!status) return res.status(404).json({ message: 'Status not found' });
    if (status.isFixed) return res.status(400).json({ message: 'This status is fixed and cannot be deleted.' });
    await status.deleteOne();
    // Clear this status from any leads that had it
    await Lead.updateMany({ employeeStatus: req.params.id }, { $unset: { employeeStatus: 1 } });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/employee-status  (employee)
 * Employee sets a custom status on their assigned lead.
 */
exports.setOnLead = async (req, res) => {
  try {
    const { employeeStatusId } = req.body;

    let lead;
    if (req.user.role === 'agency') {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    } else if (req.user.employeeType === 'coordinator') {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
    } else {
      const empId = req.user._id;
      lead = await Lead.findOne({
        _id: req.params.id,
        $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }],
      });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    if (employeeStatusId) {
      const status = await EmployeeStatus.findOne({ _id: employeeStatusId, isActive: true });
      if (!status) return res.status(404).json({ message: 'Status not found or inactive' });
      lead.employeeStatus = employeeStatusId;
      lead.statusHistory.push({ status: 'employee_status', note: status.label, changedBy: req.user._id, changedAt: new Date() });
    } else {
      lead.employeeStatus = undefined;
      lead.statusHistory.push({ status: 'employee_status', note: 'Status cleared', changedBy: req.user._id, changedAt: new Date() });
    }

    await lead.save();
    await lead.populate([
      { path: 'bank', select: 'name code' },
      { path: 'agency', select: 'name email' },
      { path: 'agent', select: 'name email' },
      { path: 'cardProduct', select: 'name cardType commissionBrackets cashbackCategories cardImage benefits', populate: { path: 'cashbackCategories.category', select: 'name' } },
      { path: 'loanProduct', select: 'name productImage loanCategory commissionBrackets benefits' },
      { path: 'accountProduct', select: 'name productImage accountCategory commissionBrackets benefits' },
      { path: 'employeeStatus', select: 'label color' },
      { path: 'consentStatus', select: 'label color' },
      { path: 'assignedCpvEmployee', select: 'name email employeeType' },
      { path: 'assignedSalesEmployee', select: 'name email employeeType' },
    ]);
    try {
      const adminIds = await getAdminIds();
      const statusLabel = employeeStatusId
        ? (lead.employeeStatus?.label || String(employeeStatusId))
        : 'cleared';
      const data = { type: 'employee_status_updated', title: 'Status Updated', lead: lead._id };
      const what = `${lead.customerName} — ${statusLabel}`;
      const agentId = String(lead.agent?._id || lead.agent);
      // Agents work with MySilah: never tell them which agency (or who) changed the lead.
      await createAndEmit([agentId], { ...data, body: what }, req.user._id);
      await createAndEmit(
        [...adminIds, String(lead.agency?._id || lead.agency)].filter((id) => id !== agentId),
        { ...data, body: `${what} by ${req.user.role === 'employee' ? 'Staff' : (req.user.name || req.user.email)}` },
        req.user._id,
      );
    } catch (_) {}
    res.json(lead);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/consent-status  (employee, agency)
 * Sets the WhatsApp consent status on a lead.
 */
exports.setConsentOnLead = async (req, res) => {
  try {
    const { consentStatusId } = req.body;

    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'agency') {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    } else if (req.user.employeeType === 'coordinator') {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
    } else {
      const empId = req.user._id;
      lead = await Lead.findOne({
        _id: req.params.id,
        $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }],
      });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    if (consentStatusId) {
      const status = await EmployeeStatus.findOne({ _id: consentStatusId, statusType: 'whatsapp_consent', isActive: true });
      if (!status) return res.status(404).json({ message: 'Consent status not found or inactive' });
      lead.consentStatus = consentStatusId;
    } else {
      lead.consentStatus = undefined;
    }

    lead.consentStatusHistory = lead.consentStatusHistory || [];
    lead.consentStatusHistory.push({
      consentStatus: consentStatusId || null,
      changedBy: req.user._id,
      changedAt: new Date(),
    });

    await lead.save();
    await lead.populate([
      { path: 'bank', select: 'name code' },
      { path: 'agency', select: 'name email' },
      { path: 'agent', select: 'name email' },
      { path: 'cardProduct', select: 'name cardType commissionBrackets cashbackCategories cardImage benefits', populate: { path: 'cashbackCategories.category', select: 'name' } },
      { path: 'loanProduct', select: 'name productImage loanCategory commissionBrackets benefits' },
      { path: 'accountProduct', select: 'name productImage accountCategory commissionBrackets benefits' },
      { path: 'employeeStatus', select: 'label color' },
      { path: 'consentStatus', select: 'label color' },
      { path: 'assignedCpvEmployee', select: 'name email employeeType' },
      { path: 'assignedSalesEmployee', select: 'name email employeeType' },
      { path: 'consentStatusHistory.changedBy', select: 'name email role' },
      { path: 'consentStatusHistory.consentStatus', select: 'label color' },
    ]);
    res.json(lead);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/loan-status  (admin, agency, employee)
 * Sets the loan-specific stage status on a loan lead.
 */
exports.setLoanStatusOnLead = async (req, res) => {
  try {
    const { loanStatusId } = req.body;
    const role = req.user.role;

    let lead;
    if (role === 'admin') {
      lead = await Lead.findById(req.params.id);
    } else if (role === 'agency') {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    } else if (req.user.employeeType === 'coordinator') {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
    } else {
      const empId = req.user._id;
      lead = await Lead.findOne({
        _id: req.params.id,
        $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }],
      });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (lead.productType !== 'loan') return res.status(400).json({ message: 'Loan status only applies to loan leads' });

    if (loanStatusId) {
      const status = await EmployeeStatus.findOne({ _id: loanStatusId, statusType: 'loan_status', isActive: true });
      if (!status) return res.status(404).json({ message: 'Loan status not found or inactive' });
      lead.loanStatus = loanStatusId;
      lead.statusHistory.push({ status: 'loan_status', note: status.label, changedBy: req.user._id, changedAt: new Date() });
    } else {
      lead.loanStatus = undefined;
      lead.statusHistory.push({ status: 'loan_status', note: 'Cleared', changedBy: req.user._id, changedAt: new Date() });
    }

    await lead.save();
    await lead.populate([
      { path: 'bank', select: 'name code' },
      { path: 'agency', select: 'name email' },
      { path: 'agent', select: 'name email' },
      { path: 'cardProduct', select: 'name cardType commissionBrackets cashbackCategories cardImage benefits feesEligibility', populate: { path: 'cashbackCategories.category', select: 'name' } },
      { path: 'loanProduct', select: 'name productImage loanCategory commissionBrackets benefits feesEligibility minSalary maxLoanAmount maxTenure interestRateRange' },
      { path: 'accountProduct', select: 'name productImage accountCategory commissionBrackets benefits feesEligibility' },
      { path: 'employeeStatus', select: 'label color' },
      { path: 'consentStatus',  select: 'label color' },
      { path: 'loanStatus',     select: 'label color' },
      { path: 'assignedCpvEmployee',  select: 'name email employeeType' },
      { path: 'assignedSalesEmployee', select: 'name email employeeType' },
    ]);

    // Notify admin, agency, agent, and assigned employees
    try {
      const loanStatusLabel = lead.loanStatus?.label || 'Cleared';
      const notifPayload = {
        type: 'status_changed',
        title: 'Loan Status Updated',
        body: `${lead.customerName} — loan status set to "${loanStatusLabel}"`,
        lead: lead._id,
      };

      const recipientIds = new Set();
      (await getAdminIds()).forEach((id) => recipientIds.add(String(id)));
      if (lead.agency?._id) recipientIds.add(String(lead.agency._id));
      if (lead.agent?._id)  recipientIds.add(String(lead.agent._id));
      if (lead.assignedCpvEmployee?._id)   recipientIds.add(String(lead.assignedCpvEmployee._id));
      if (lead.assignedSalesEmployee?._id) recipientIds.add(String(lead.assignedSalesEmployee._id));
      // Don't notify the person who made the change
      recipientIds.delete(String(req.user._id));

      if (recipientIds.size > 0) {
        await createAndEmit([...recipientIds], notifPayload, req.user._id);
      }
    } catch (_) {}

    res.json(lead);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
