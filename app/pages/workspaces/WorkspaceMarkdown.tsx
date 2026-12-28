import ReactMarkdown from 'react-markdown';

export function WorkspaceMarkdown({ text, label = '建议正文' }: { text: string; label?: string }) {
  return (
    <div className="p3-business-result" tabIndex={0} role="region" aria-label={label}>
      <ReactMarkdown skipHtml disallowedElements={['a', 'img']} unwrapDisallowed>
        {text}
      </ReactMarkdown>
    </div>
  );
}
