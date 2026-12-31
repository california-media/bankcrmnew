import { useEffect, useState } from 'react';
import { Alert, Modal, Select, message } from 'antd';
import api from '../../api/client';
import { agentOptions } from '../../utils/agencyAgents';
import { partnerName } from '../../utils/smallAgencyRates';

/** The super admin puts an existing agent under a small agency. `onReload` loads the page again. */
export default function AddAgencyAgentModal({ agency, onClose, onReload }) {
  const [options, setOptions] = useState(null);
  const [agentId, setAgentId] = useState(null);
  const [saving, setSaving] = useState(false);
  const agencyName = partnerName(agency);
  const chosen = options?.find((o) => o.value === agentId);

  useEffect(() => {
    api.get('/admin/agents')
      .then(({ data }) => setOptions(agentOptions(data, agency._id)))
      .catch(() => { setOptions([]); message.error('Could not load the agents'); });
  }, [agency._id]);

  const save = async () => {
    setSaving(true);
    try {
      await api.post(`/small-agencies/${agency._id}/agents`, { agentId });
      message.success(`${chosen.name} is now an agent of ${agencyName}`);
      onClose();
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not add the agent');
    } finally {
      setSaving(false);
      onReload().catch(() => message.error('Please reload the page'));
    }
  };

  return (
    <Modal
      title={`Add an agent to ${agencyName}`}
      open
      onCancel={onClose}
      onOk={save}
      okText="Add agent"
      okButtonProps={{ disabled: !chosen }}
      confirmLoading={saving}
      width={480}
    >
      <Select
        showSearch={{ filterOption: (typed, option) => option.search.toLowerCase().includes(typed.trim().toLowerCase()) }}
        aria-label="Agent"
        placeholder="Search by name, email or phone"
        style={{ width: '100%' }}
        loading={!options}
        options={options || []}
        value={agentId}
        onChange={setAgentId}
        notFoundContent={options ? 'No agent found' : 'Loading…'}
      />
      <p style={{ margin: '6px 0 12px', fontSize: 12, color: '#64748b' }}>
        Agents who are switched off or under a processing agency are not in the list.
      </p>
      {chosen && (
        <Alert
          type={chosen.partner ? 'warning' : 'info'}
          showIcon
          title={chosen.partner
            ? `${chosen.name} is with ${chosen.partner} now and will leave them.`
            : `${chosen.name} works directly with MySilah now.`}
          description={`From now on the new leads count for ${agencyName}, with the amounts of ${agencyName}. Leads already sent do not change. Everybody gets a message.`}
        />
      )}
    </Modal>
  );
}
