import { useState } from 'react';
import { Alert, Checkbox, Modal, message } from 'antd';
import api from '../../api/client';
import { partnerName } from '../../utils/smallAgencyRates';

/**
 * Turns an agent into a super agent. `blocked` is the server's reason why that is not
 * possible (null when it is), `invitedCount` how many invited agents could move along.
 * `onReload` loads the page's agent again and gives the answer.
 */
export default function MakeSuperAgentModal({ agent, blocked, invitedCount, onClose, onReload }) {
  const [moveInvited, setMoveInvited] = useState(false);
  const [saving, setSaving] = useState(false);
  const partner = agent.superAgent ? partnerName(agent.superAgent) : null;

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await api.patch(`/admin/agents/${agent._id}/make-super-agent`, { moveInvited });
      message.success(`Now a super agent, code ${data.superAgentCode}${data.movedCount ? `. Invited agents moved: ${data.movedCount}` : ''}`);
      onClose();
      onReload().catch(() => message.error('Please reload the page'));
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not change this');
      // Another admin may have done it, or only the answer got lost: show how it is now.
      const now = await onReload().catch(() => null);
      if (now?.agent.isSuperAgent) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`Make ${agent.name || agent.email} a super agent?`}
      open
      onCancel={onClose}
      onOk={save}
      okText="Make Super Agent"
      okButtonProps={{ disabled: !!blocked }}
      confirmLoading={saving}
      width={480}
    >
      {blocked ? <Alert type="warning" showIcon title={blocked} /> : (
        <>
          <ul style={{ margin: '0 0 12px', paddingLeft: 18, lineHeight: 1.7 }}>
            <li>They get a super agent code, and agents can join them with it.</li>
            <li>New leads earn their normal amount plus the SA Differ.</li>
            <li>Leads already sent do not change and keep the normal amount.</li>
            {partner && <li>They leave {partner}. Leads already sent stay with {partner}.</li>}
          </ul>
          {invitedCount > 0 && (
            <Checkbox checked={moveInvited} onChange={(e) => setMoveInvited(e.target.checked)}>
              Also move the agents they invited under them ({invitedCount})
              <div style={{ fontSize: 12, color: '#64748b' }}>
                Only active agents without another partner. They get a message and cannot leave by themselves.
              </div>
            </Checkbox>
          )}
          <p style={{ margin: '12px 0 0', color: '#b45309' }}>There is no button to change this back.</p>
        </>
      )}
    </Modal>
  );
}
