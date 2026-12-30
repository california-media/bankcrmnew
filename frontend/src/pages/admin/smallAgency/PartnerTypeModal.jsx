import { useState } from 'react';
import { Input, Modal, message } from 'antd';
import api from '../../../api/client';

/** The wrong choice was made at sign-up: turns a pending request into the other kind of partner. */
export default function PartnerTypeModal({ partner, toSmallAgency, onClose, onChanged }) {
  const [companyName, setCompanyName] = useState(partner?.companyName || '');
  const [saving, setSaving] = useState(false);
  const target = toSmallAgency ? 'Small Agency' : 'Super Agent';

  const save = async () => {
    setSaving(true);
    try {
      await api.patch(`/admin/agencies/${partner._id}/partner-type`, toSmallAgency
        ? { type: 'small_agency', companyName: companyName.trim() }
        : { type: 'super_agent' });
      message.success(`Changed. It is now under ${toSmallAgency ? 'Small Agencies' : 'Super Agents'}, Pending Approval.`);
      onClose();
      onChanged();
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not change this');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`Change to ${target}?`}
      open={!!partner}
      onCancel={onClose}
      onOk={save}
      okText="Change"
      okButtonProps={{ disabled: toSmallAgency && !companyName.trim() }}
      confirmLoading={saving}
      width={440}
    >
      <p style={{ marginTop: 0 }}>
        {partner?.name || partner?.email} still has to be approved after this. It is possible only while the request is pending.
      </p>
      {toSmallAgency && (
        <label>
          <div style={{ marginBottom: 6 }}>Company name</div>
          <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} maxLength={120} placeholder="e.g. City Finance LLC" />
        </label>
      )}
    </Modal>
  );
}
