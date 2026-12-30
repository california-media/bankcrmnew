import { useState } from 'react';
import { Drawer } from 'antd';
import SlabEditor from './SlabEditor';
import { askToLeave } from './useUnsavedGuard';

/** The common slabs, for every small agency without its own. */
export default function CommonSlabsDrawer({ open, onClose, canEdit }) {
  const [unsaved, setUnsaved] = useState(false);
  const close = () => (unsaved ? askToLeave(onClose) : onClose());
  return (
    <Drawer title="Common slabs" open={open} onClose={close} size={640} destroyOnHidden>
      <div style={{ fontSize: 13, color: '#334155', marginBottom: 8 }}>For every small agency that has no slabs of its own.</div>
      <SlabEditor canEdit={canEdit} onUnsaved={setUnsaved} />
    </Drawer>
  );
}
