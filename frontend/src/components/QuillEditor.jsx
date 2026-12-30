import { useEffect, useRef, useState } from 'react';
import Quill from 'quill';
import 'quill/dist/quill.snow.css';
import { Modal, Input, Button, Space } from 'antd';
import { withScheme } from '../utils/linkUrl';

const LinkBlot = Quill.import('formats/link');

const MODULES = {
  toolbar: [
    [{ header: [2, 3, false] }],
    ['bold', 'italic'],
    [{ list: 'ordered' }, { list: 'bullet' }],
    ['clean'],
  ],
};

// The words and place of the link at range: the whole link when the cursor or
// selection sits inside one, otherwise the selected words (first line only, so
// a new link never joins two lines).
function linkAt(quill, range) {
  let { index, length } = range;
  let url = '';
  const [link, offset] = quill.scroll.descendant(LinkBlot, index);
  if (link && offset + length <= link.length()) {
    index -= offset;
    length = link.length();
    url = LinkBlot.formats(link.domNode) || '';
  }
  let text = quill.getText(index, length);
  const nl = text.indexOf('\n');
  if (nl !== -1) { length = nl; text = text.slice(0, nl); }
  return { index, length, text, url, isLink: !!url };
}

// options: extra Quill config (modules/formats/placeholder) merged over the
// default toolbar. minHeight: editing area height.
// linkDialog: the toolbar link button and the link popup's "Edit" open one box
// for both the link's words and its URL (Quill's own box edits the URL only).
export default function QuillEditor({ value, onChange, style, options, minHeight, linkDialog }) {
  const wrapperRef = useRef(null);
  const quillRef = useRef(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [link, setLink] = useState(null); // { index, length, text, url, isLink } while the box is open

  useEffect(() => {
    // Capture DOM node now — React 19 clears ref.current before cleanup runs
    const wrapper = wrapperRef.current;
    const container = document.createElement('div');
    wrapper.appendChild(container);

    const quill = new Quill(container, { theme: 'snow', modules: MODULES, ...options });
    quillRef.current = quill;
    // A fixed wrapper height covers toolbar + editing area, so a toolbar that
    // wraps to two lines on narrow screens doesn't push the editor past it.
    container.style.flex = '0 1 auto';
    container.style.minHeight = '0';
    const toolbar = quill.getModule('toolbar');
    if (toolbar?.container) toolbar.container.style.flexShrink = '0';
    if (minHeight) quill.root.style.minHeight = `${minHeight}px`;
    if (value) quill.clipboard.dangerouslyPasteHTML(value);

    if (linkDialog) {
      toolbar?.addHandler('link', () => {
        const range = quill.getSelection(true);
        if (range) setLink(linkAt(quill, range));
      });
      // Clicking a link shows Quill's popup (Visit URL · Edit · Remove). Its "Edit"
      // opens our box instead; caught before Quill's own handler sees the click.
      const tooltip = quill.theme.tooltip;
      const editBtn = tooltip?.root.querySelector('a.ql-action');
      tooltip?.root.addEventListener('click', (e) => {
        if (e.target !== editBtn || tooltip.root.classList.contains('ql-editing') || !tooltip.linkRange) return;
        e.preventDefault();
        e.stopPropagation();
        const range = tooltip.linkRange;
        tooltip.hide();
        setLink(linkAt(quill, range));
      }, true);
    }

    quill.on('text-change', () => {
      const html = quill.root.innerHTML;
      onChangeRef.current(html === '<p><br></p>' ? '' : html);
    });

    return () => {
      quillRef.current = null;
      wrapper.innerHTML = ''; // use captured node, not wrapperRef.current (null in React 19)
    };
  }, []);

  useEffect(() => {
    const quill = quillRef.current;
    if (!quill) return;
    if (value !== quill.root.innerHTML) {
      quill.clipboard.dangerouslyPasteHTML(value || '');
    }
  }, [value]);

  const closeLink = () => {
    setLink(null);
    quillRef.current?.focus();
  };

  const saveLink = () => {
    const quill = quillRef.current;
    const url = withScheme(link.url);
    if (!quill || !url) return;
    const text = link.text.trim() ? link.text : url;
    const { index, length } = link;
    if (length > 0 && text === quill.getText(index, length)) {
      quill.formatText(index, length, 'link', url, 'user');
    } else {
      // New words: keep bold/italic of the words being replaced
      const { bold, italic } = quill.getFormat(index, length);
      const formats = { link: url };
      if (bold === true) formats.bold = true;
      if (italic === true) formats.italic = true;
      quill.deleteText(index, length, 'user');
      quill.insertText(index, text, formats, 'user');
    }
    setLink(null);
    quill.setSelection(index + text.length, 0, 'user');
  };

  const removeLink = () => {
    quillRef.current?.formatText(link.index, link.length, 'link', false, 'user');
    closeLink();
  };

  return (
    <>
      <div ref={wrapperRef} style={{ background: '#fff', display: 'flex', flexDirection: 'column', ...style }} />
      {linkDialog && (
        <Modal
          open={!!link}
          title={link?.isLink ? 'Edit link' : 'Add link'}
          onCancel={closeLink}
          width={440}
          footer={
            <Space>
              {link?.isLink && <Button danger onClick={removeLink}>Remove link</Button>}
              <Button onClick={closeLink}>Cancel</Button>
              <Button type="primary" onClick={saveLink} disabled={!link?.url.trim()}>Save</Button>
            </Space>
          }
        >
          {link && (
            <Space orientation="vertical" style={{ width: '100%' }} size={12}>
              <div>
                <div style={{ fontSize: 13, marginBottom: 4 }}>Link text</div>
                <Input
                  value={link.text}
                  onChange={(e) => setLink({ ...link, text: e.target.value })}
                  placeholder="Words people click, e.g. View full terms"
                  onPressEnter={saveLink}
                />
              </div>
              <div>
                <div style={{ fontSize: 13, marginBottom: 4 }}>Link URL</div>
                <Input
                  value={link.url}
                  onChange={(e) => setLink({ ...link, url: e.target.value })}
                  placeholder="https://..."
                  onPressEnter={saveLink}
                />
              </div>
            </Space>
          )}
        </Modal>
      )}
    </>
  );
}
