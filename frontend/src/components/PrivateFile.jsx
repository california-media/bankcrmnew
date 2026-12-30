import { openPrivateFile } from '../utils/privateFileLinks';
import { fileKey } from '../utils/privateFiles';
import usePrivateFileUrls from '../hooks/usePrivateFileUrls';

// Customer documents open through short-lived signed links (utils/privateFiles.js).

// A link that opens a customer document. Same look as a plain <a>; `onClick`
// still runs first (e.g. to stop a table row click).
export function PrivateFileLink({ folder, name, onClick, children, ...rest }) {
  return (
    <a
      href="#"
      {...rest}
      onClick={(e) => {
        onClick?.(e);
        e.preventDefault();
        openPrivateFile(folder, name);
      }}
    >
      {children}
    </a>
  );
}

// A picture preview of a customer document (a grey box while its link loads).
export function PrivateImage({ folder, name, alt, ...rest }) {
  const urls = usePrivateFileUrls([{ folder, name }]);
  const src = urls[fileKey(folder, name)];
  return src
    ? <img src={src} alt={alt} {...rest} />
    : <span {...rest} style={{ ...(rest.style || {}), display: 'inline-block', background: '#f1f5f9' }} />;
}
