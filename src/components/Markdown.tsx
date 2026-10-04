import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Diagram } from "@/components/Diagram";

export function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        code({ className, children, ...props }) {
          const match = /language-(\w+)/.exec(className ?? "");
          const lang = match?.[1];
          const text = String(children).replace(/\n$/, "");
          if (lang === "mermaid") return <Diagram chart={text} className="my-2" />;
          if (lang) {
            return (
              <pre className="bg-muted rounded-md p-3 overflow-x-auto text-xs font-mono my-2">
                <code {...props}>{text}</code>
              </pre>
            );
          }
          return (
            <code className="rounded bg-muted px-1 py-0.5 text-[0.85em] font-mono break-words" {...props}>
              {children}
            </code>
          );
        },
        table({ children }) {
          return (
            <div className="my-2 overflow-x-auto">
              <table className="min-w-full text-sm border-collapse">{children}</table>
            </div>
          );
        },
        th({ children }) {
          return <th className="border-b border-border px-2 py-1 text-left font-semibold">{children}</th>;
        },
        td({ children }) {
          return <td className="border-b border-border/40 px-2 py-1">{children}</td>;
        },
        a({ children, href }) {
          return (
            <a href={href} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
              {children}
            </a>
          );
        },
        p({ children }) {
          return <p className="my-2 leading-relaxed break-words">{children}</p>;
        },
        ul({ children }) {
          return <ul className="my-2 ml-5 list-disc space-y-1">{children}</ul>;
        },
        ol({ children }) {
          return <ol className="my-2 ml-5 list-decimal space-y-1">{children}</ol>;
        },
        h1({ children }) {
          return <h1 className="mt-3 mb-2 text-lg font-semibold">{children}</h1>;
        },
        h2({ children }) {
          return <h2 className="mt-3 mb-1 text-base font-semibold">{children}</h2>;
        },
        h3({ children }) {
          return <h3 className="mt-2 mb-1 text-sm font-semibold">{children}</h3>;
        },
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
