import { useState, type ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { columnGuides, findGuide, sectionGuides } from "@/lib/ui-guidance";

export function HelpTip({ label, help }: { label: string; help: string }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip open={open || pinned} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`About ${label}`}
            className="inline-flex size-6 shrink-0 align-middle text-muted-foreground hover:text-foreground"
            onClick={event => { event.preventDefault(); event.stopPropagation(); setPinned(value => !value); }}
          >
            <CircleHelp className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          onEscapeKeyDown={() => { setPinned(false); setOpen(false); }}
          onPointerDownOutside={() => { setPinned(false); setOpen(false); }}
          className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal break-words bg-popover text-popover-foreground border border-border text-sm leading-relaxed shadow-md"
        >
          {help}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function Explained({ children, help, label }: { children: ReactNode; help: string; label: string }) {
  return <span className="inline-flex max-w-full items-center gap-1 align-middle"><span className="min-w-0">{children}</span><HelpTip label={label} help={help} /></span>;
}

export function ColumnHeading({ text, help }: { text: string; help?: string }) {
  const guide = findGuide(text, columnGuides);
  const description = help ?? guide?.help;
  const label = guide?.label ?? text;
  return description ? <Explained label={label} help={description}>{label}</Explained> : <>{label}</>;
}

export function SectionHelp({ title }: { title: string }) {
  const help = sectionGuides[title];
  return help ? <HelpTip label={title} help={help} /> : null;
}