import React, { useMemo, useState, type ComponentType, type ReactNode } from "react";

const SAFE_URL = /^https?:\/\//i;

// Extracted verbatim from Twetch web/src/components/aichat/Markdown.tsx
const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|switch|case|break|continue|import|export|from|default|type|interface|class|extends|implements|new|async|await|try|catch|throw|finally|typeof|keyof|readonly|as|in|of|fn|pub|struct|enum|impl|trait|match|mod|use|mut|ref|where|def|elif|pass|lambda|with|yield|SELECT|FROM|WHERE|INSERT|INTO|UPDATE|DELETE|CREATE|TABLE|JOIN|ORDER|BY|GROUP|LIMIT|AND|OR|NOT|NULL|true|false|null|undefined|None|True|False|self|Self|this|super)\b|\b(?:0x[0-9a-fA-F_]+|\d+(?:\.\d+)?)\b)/g;

export function highlightCode(code: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(code)) !== null) {
    if (m.index > last) out.push(code.slice(last, m.index));
    const tok = m[0];
    let cls = "creg-tok-kw";
    if (tok.startsWith("//") || tok.startsWith("/*") || tok.startsWith("#")) cls = "creg-tok-cm";
    else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) cls = "creg-tok-str";
    else if (/^(?:0x|\d)/.test(tok)) cls = "creg-tok-num";
    else if (/^(?:true|false|null|undefined|None|True|False)$/.test(tok)) cls = "creg-tok-lit";
    out.push(
      <span key={key++} className={cls}>
        {tok}
      </span>,
    );
    last = m.index + tok.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

export interface MarkdownLinkProps {
  href: string;
  children: ReactNode;
}

export interface MarkdownProps {
  content: string;
  LinkComponent?: ComponentType<MarkdownLinkProps>;
  renderEntityText?: (text: string) => ReactNode;
  onExternalLink?: (href: string) => void;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const highlighted = useMemo(() => highlightCode(code), [code]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };
  return (
    <div className="creg-code-wrap">
      <div className="creg-code-head">
        <span>{language || "code"}</span>
        <button type="button" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="creg-code">
        <code>{highlighted}</code>
      </pre>
    </div>
  );
}

function renderInline(
  text: string,
  opts: Pick<MarkdownProps, "LinkComponent" | "renderEntityText" | "onExternalLink">,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Handles inline code, links [label](url), bold **...**, italic *...*, strike ~~...~~
  const re =
    /(`[^`]+`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*)/g;
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      const plain = text.slice(last, m.index);
      nodes.push(
        <React.Fragment key={key++}>
          {opts.renderEntityText ? opts.renderEntityText(plain) : plain}
        </React.Fragment>,
      );
    }
    const full = m[0];
    if (full.startsWith("`")) {
      nodes.push(<code key={key++}>{full.slice(1, -1)}</code>);
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const label = m[2];
      const href = m[3];
      if (href.startsWith("/")) {
        const Link = opts.LinkComponent;
        nodes.push(
          Link ? (
            <Link key={key++} href={href}>
              {label}
            </Link>
          ) : (
            <a key={key++} href={href}>
              {label}
            </a>
          ),
        );
      } else if (SAFE_URL.test(href)) {
        nodes.push(
          <a
            key={key++}
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            onClick={
              opts.onExternalLink
                ? (e) => {
                    e.preventDefault();
                    opts.onExternalLink?.(href);
                  }
                : undefined
            }
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(<span key={key++}>{label}</span>);
      }
    } else if (m[4] !== undefined) {
      nodes.push(<strong key={key++}>{renderInline(m[4], opts)}</strong>);
    } else if (m[5] !== undefined) {
      nodes.push(<del key={key++}>{renderInline(m[5], opts)}</del>);
    } else if (m[6] !== undefined) {
      nodes.push(<em key={key++}>{renderInline(m[6], opts)}</em>);
    }
    last = m.index + full.length;
  }
  if (last < text.length) {
    const rest = text.slice(last);
    nodes.push(
      <React.Fragment key={key++}>
        {opts.renderEntityText ? opts.renderEntityText(rest) : rest}
      </React.Fragment>,
    );
  }
  return nodes;
}

export function CregMarkdown({
  content,
  LinkComponent,
  renderEntityText,
  onExternalLink,
}: MarkdownProps) {
  const inlineOpts = { LinkComponent, renderEntityText, onExternalLink };

  const blocks = useMemo(() => {
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    const out: ReactNode[] = [];
    let i = 0;
    let key = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fence = /^```([a-zA-Z0-9_+-]*)/.exec(line);
      if (fence) {
        const lang = fence[1] || "";
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !/^```/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        out.push(<CodeBlock key={key++} language={lang} code={codeLines.join("\n")} />);
        continue;
      }

      // Blank line
      if (!line.trim()) {
        i += 1;
        continue;
      }

      // Headings
      const h = /^(#{1,4})\s+(.+)$/.exec(line);
      if (h) {
        const level = h[1].length;
        const inner = renderInline(h[2], inlineOpts);
        if (level === 1) out.push(<h1 key={key++}>{inner}</h1>);
        else if (level === 2) out.push(<h2 key={key++}>{inner}</h2>);
        else if (level === 3) out.push(<h3 key={key++}>{inner}</h3>);
        else out.push(<h4 key={key++}>{inner}</h4>);
        i += 1;
        continue;
      }

      // GFM Table
      if (
        line.includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      ) {
        const splitRow = (r: string) =>
          r
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((c) => c.trim());
        const header = splitRow(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
          rows.push(splitRow(lines[i]));
          i += 1;
        }
        out.push(
          <div key={key++} className="creg-table-wrap">
            <table>
              <thead>
                <tr>
                  {header.map((c, ci) => (
                    <th key={ci}>{renderInline(c, inlineOpts)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri}>
                    {row.map((c, ci) => (
                      <td key={ci}>{renderInline(c, inlineOpts)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      // Blockquote
      if (line.startsWith(">")) {
        const qLines: string[] = [];
        while (i < lines.length && lines[i].startsWith(">")) {
          qLines.push(lines[i].replace(/^>\s?/, ""));
          i += 1;
        }
        out.push(<blockquote key={key++}>{renderInline(qLines.join(" "), inlineOpts)}</blockquote>);
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
          i += 1;
        }
        out.push(
          <ul key={key++}>
            {items.map((it, idx) => (
              <li key={idx}>{renderInline(it, inlineOpts)}</li>
            ))}
          </ul>,
        );
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
          i += 1;
        }
        out.push(
          <ol key={key++}>
            {items.map((it, idx) => (
              <li key={idx}>{renderInline(it, inlineOpts)}</li>
            ))}
          </ol>,
        );
        continue;
      }

      // Paragraph
      const pLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^```/.test(lines[i]) &&
        !/^#{1,4}\s+/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !lines[i].startsWith(">")
      ) {
        pLines.push(lines[i]);
        i += 1;
      }
      out.push(<p key={key++}>{renderInline(pLines.join("\n"), inlineOpts)}</p>);
    }

    return out;
  }, [content, LinkComponent, renderEntityText, onExternalLink]);

  return <div className="creg-md">{blocks}</div>;
}
