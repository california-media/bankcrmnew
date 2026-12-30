import { useContext, useEffect } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import { Modal } from 'antd';

/** Asks before typed but unsaved amounts are lost. Returns the dialog. */
export const askToLeave = (onLeave) => Modal.confirm({
  title: 'Leave without saving?',
  content: 'What you changed here is not saved yet.',
  okText: 'Leave',
  okButtonProps: { danger: true },
  cancelText: 'Stay',
  onOk: () => { onLeave(); },
});

// Browser Back and Forward: window listeners run in the order they were added, so this
// one is added when the file loads, before the router adds its own and changes the page.
let onPopState = null;
window.addEventListener('popstate', (event) => onPopState?.(event));

// The website uses <BrowserRouter>, which has no useBlocker: every link, menu entry
// and navigate() goes through these two functions of its history, so they ask first.
const holdNavigation = (history) => {
  const { push, replace } = history;
  const startedAt = window.history.state?.idx ?? 0;
  let dialog = null;
  let puttingBack = false;
  let leaving = false;

  const ask = (leave) => {
    dialog?.destroy();
    dialog = askToLeave(leave);
  };
  history.push = (...args) => ask(() => push(...args));
  history.replace = (...args) => ask(() => replace(...args));

  // The address has already changed. Put it back, then ask.
  onPopState = (event) => {
    if (leaving) return;
    event.stopImmediatePropagation();
    if (puttingBack) { puttingBack = false; return; }
    const steps = (window.history.state?.idx ?? 0) - startedAt;
    if (!steps) return;
    puttingBack = true;
    window.history.go(-steps);
    ask(() => { leaving = true; window.history.go(steps); });
  };
  const onUnload = (event) => event.preventDefault();
  window.addEventListener('beforeunload', onUnload);

  return () => {
    dialog?.destroy();
    history.push = push;
    history.replace = replace;
    onPopState = null;
    window.removeEventListener('beforeunload', onUnload);
  };
};

/** While `unsaved` is true, leaving the page (or its tab in the URL) asks first. */
export default function useUnsavedGuard(unsaved) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  useEffect(() => (unsaved ? holdNavigation(navigator) : undefined), [unsaved, navigator]);
}
