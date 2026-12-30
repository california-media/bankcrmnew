import { useRef, useState } from 'react';
import { Modal, Checkbox, Button, message } from 'antd';
import api from '../api/client';
import './ClawbackPolicy.css';

// Renders the admin-managed Clawback Policy HTML with the policy styles.
// Also used by Admin → Legal Pages to preview the same look.
export function ClawbackPolicyContent({ html }) {
  return <div className="cb-policy" dangerouslySetInnerHTML={{ __html: html || '' }} />;
}

// Modal contents — mounted fresh on every open (destroyOnHidden), so the
// tick box always starts unticked.
function ClawbackPolicyPanel({ policy, onAccepted, onCancel }) {
  const [current, setCurrent] = useState(policy);
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const bodyRef = useRef(null);

  const accept = async () => {
    setSaving(true);
    try {
      const { data } = await api.post('/legal/clawback/accept', { version: current.version });
      onAccepted(data);
    } catch (err) {
      if (err.response?.status === 409 && err.response.data?.content) {
        // Policy changed while it was open — show the new text, untick.
        const { version, title, content, lastUpdated } = err.response.data;
        setCurrent({ ...current, version, title, content, lastUpdated });
        setAgreed(false);
        bodyRef.current?.scrollTo({ top: 0 });
        message.warning('The policy was just updated. Please read the latest version.');
      } else {
        message.error(err.response?.data?.message || 'Could not save your agreement. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="cb-modal-body" ref={bodyRef}>
        <ClawbackPolicyContent html={current?.content} />
      </div>
      <div className="cb-modal-footer">
        <Checkbox checked={agreed} onChange={(e) => setAgreed(e.target.checked)}>
          I have read, understood and agree to the Terms &amp; Conditions and Clawback Policy
        </Checkbox>
        <div className="cb-actions" style={{ display: 'flex', gap: 8 }}>
          <Button onClick={onCancel}>Not now</Button>
          <Button
            type="primary"
            disabled={!agreed}
            loading={saving}
            onClick={accept}
            style={agreed ? { background: 'linear-gradient(90deg,#7C3AED,#0EA5E9)', border: 'none', fontWeight: 700 } : { fontWeight: 700 }}
          >
            Agree &amp; continue
          </Button>
        </div>
      </div>
    </>
  );
}

/**
 * Shown to agents, super agents and agencies the first time they submit a lead (and again
 * whenever the super admin changes the policy text). Ticking the box and
 * pressing "Agree & continue" saves acceptance on the account, then calls
 * onAccepted so the normal submit flow carries on.
 */
export default function ClawbackPolicyModal({ open, policy, onAccepted, onCancel }) {
  return (
    <Modal
      open={open}
      onCancel={onCancel}
      footer={null}
      width={880}
      centered
      destroyOnHidden
      className="cb-modal"
      title={null}
      maskClosable={false}
    >
      {open && policy && <ClawbackPolicyPanel policy={policy} onAccepted={onAccepted} onCancel={onCancel} />}
    </Modal>
  );
}
