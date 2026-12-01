"use client";

import * as React from "react";
import * as LabelPrimitive from "@radix-ui/react-label";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";
import { fieldGuides, findGuide } from "@/lib/ui-guidance";
import { HelpTip } from "@/components/HelpText";

const labelVariants = cva(
  "text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
);

const Label = React.forwardRef<
  React.ElementRef<typeof LabelPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof LabelPrimitive.Root> & VariantProps<typeof labelVariants> & { help?: string; helpLabel?: string }
>(({ className, children, help, helpLabel, ...props }, ref) => {
  const guide = typeof children === "string" ? findGuide(children, fieldGuides) : undefined;
  const description = help ?? guide?.help;
  const label = guide?.label ?? (typeof children === "string" ? children : "this field");
  const fieldLabel = (
    <LabelPrimitive.Root ref={ref} className={cn(labelVariants(), "leading-snug", className)} {...props}>
      {guide ? <span>{label}{typeof children === "string" && children.trim().endsWith("*") ? " *" : ""}</span> : children}
    </LabelPrimitive.Root>
  );
  if (!description) return fieldLabel;
  return (
    <span className="inline-flex max-w-full items-center gap-1 leading-snug">
      {fieldLabel}
      <HelpTip label={helpLabel ?? label} help={description} />
    </span>
  );
});
Label.displayName = LabelPrimitive.Root.displayName;

export { Label };
