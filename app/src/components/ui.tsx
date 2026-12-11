import { uiText } from "../i18n/zh-CN/ui";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { cva, type VariantProps } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { AlertTriangle, RefreshCw, X } from "lucide-react";
import { forwardRef, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] text-[13px] font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-ink hover:opacity-90",
        secondary: "bg-surface-2 text-ink hover:bg-line/70",
        outline: "border border-line bg-surface text-ink hover:bg-surface-2",
        ghost: "text-ink-2 hover:bg-surface-2 hover:text-ink",
        danger: "border border-bad/40 text-bad hover:bg-bad/10",
      },
      size: {
        sm: "h-[var(--control-md)] px-2.5",
        md: "h-[calc(var(--control-md)+4px)] px-3",
        lg: "h-[var(--control-lg)] px-4 text-sm",
        icon: "h-[calc(var(--control-md)+4px)] w-[calc(var(--control-md)+4px)]",
      },
    },
    defaultVariants: { variant: "outline", size: "md" },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, type = "button", ...props },
  ref,
) {
  return <button ref={ref} type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
});

interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  bodyClassName?: string;
}

export function Card({ title, subtitle, action, className, bodyClassName, children, ...props }: CardProps) {
  return (
    <section className={cn("card flex min-w-0 flex-col", className)} {...props}>
      {(title || action) && (
        <header className="flex items-start justify-between gap-3 px-[var(--card-px)] pt-[var(--card-header)]">
          <div className="min-w-0">
            {title && <h2 className="display text-[length:var(--section-title-size)] leading-6 text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-ink-3">{subtitle}</p>}
          </div>
          {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
        </header>
      )}
      <div className={cn("min-w-0 flex-1 px-[var(--card-px)] pb-[var(--card-pb)] pt-[var(--card-pt)]", bodyClassName)}>{children}</div>
    </section>
  );
}

const badgeVariants = cva("inline-flex items-center gap-1 rounded-[var(--radius-small)] px-1.5 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap", {
  variants: {
    tone: {
      neutral: "bg-surface-2 text-ink-2",
      primary: "bg-primary-soft text-primary",
      accent: "bg-accent-soft text-[color-mix(in_oklch,var(--accent)_75%,var(--ink))]",
      warn: "bg-warn/15 text-[color-mix(in_oklch,var(--warn)_60%,var(--ink))]",
      bad: "bg-bad/12 text-bad",
      good: "bg-good/12 text-good",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export function Badge({ tone, className, ...props }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

export function TipProvider({ children }: { children: ReactNode }) {
  return (
    <TooltipPrimitive.Provider delayDuration={250} skipDelayDuration={100}>
      {children}
    </TooltipPrimitive.Provider>
  );
}

export function Tip({ content, children, side = "top" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  if (!content) return <>{children}</>;
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="z-50 max-w-72 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1.5 text-xs leading-5 text-ink shadow-lg"
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = "md",
  label,
}: {
  value: T;
  options: { key: T; label: ReactNode; disabled?: boolean }[];
  onChange: (value: T) => void;
  size?: "sm" | "md";
  label?: string;
}) {
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const activeIndex = options.findIndex((option) => option.key === value && !option.disabled);
  const firstEnabled = options.findIndex((option) => !option.disabled);
  const focusableIndex = activeIndex >= 0 ? activeIndex : firstEnabled;

  const move = (fromIndex: number, step: number) => {
    const enabled = options.map((option, index) => (!option.disabled ? index : -1)).filter((index) => index >= 0);
    if (!enabled.length) return;
    const currentPos = enabled.indexOf(fromIndex);
    const nextPos = currentPos < 0 ? 0 : (currentPos + step + enabled.length) % enabled.length;
    const nextIndex = enabled[nextPos]!;
    buttonRefs.current[nextIndex]?.focus();
    onChange(options[nextIndex]!.key);
  };

  return (
    <div role="radiogroup" aria-label={label} data-ui="segmented" className="inline-flex shrink-0 rounded-[var(--radius-control)] bg-surface-2 p-0.5">
      {options.map((option, index) => (
        <button
          key={option.key}
          ref={(element) => {
            buttonRefs.current[index] = element;
          }}
          type="button"
          role="radio"
          aria-checked={option.key === value}
          aria-disabled={option.disabled || undefined}
          tabIndex={option.disabled ? -1 : index === focusableIndex ? 0 : -1}
          onClick={() => {
            if (!option.disabled) onChange(option.key);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowDown") {
              event.preventDefault();
              move(index, 1);
            } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
              event.preventDefault();
              move(index, -1);
            }
          }}
          className={cn(
            "rounded-[calc(var(--radius-control)-2px)] px-2.5 font-medium text-ink-2 transition-colors hover:text-ink aria-disabled:opacity-40 aria-disabled:hover:text-ink-2",
            size === "sm" ? "h-[var(--control-sm)] text-xs" : "h-[var(--control-md)] text-[13px]",
            option.key === value && "bg-raised text-ink shadow-sm",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("skeleton", className)} />;
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50",
        checked ? "bg-primary" : "bg-line",
      )}
    >
      <span
        className={cn(
          "inline-block h-4 w-4 rounded-full shadow transition-transform",
          checked ? "translate-x-[18px] bg-primary-ink" : "translate-x-0.5 bg-surface",
        )}
      />
    </button>
  );
}

export function StatusDot({ tone }: { tone: "good" | "neutral" | "warn" | "bad" }) {
  const color = { good: "bg-good", neutral: "bg-ink-3/60", warn: "bg-warn", bad: "bg-bad" }[tone];
  return <span aria-hidden className={cn("inline-block h-2 w-2 shrink-0 rounded-full", color)} />;
}

export function EmptyState({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 px-6 py-10 text-center">
      <p className="text-sm font-medium text-ink-2">{title}</p>
      {hint && <p className="max-w-md text-xs leading-5 text-ink-3">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry, compact }: { message: string; onRetry?: () => void; compact?: boolean }) {
  return (
    <div role="alert" className={cn("flex items-center gap-3 text-sm text-ink-2", compact ? "py-3" : "flex-col justify-center px-6 py-12 text-center")}>
      <AlertTriangle className="h-5 w-5 shrink-0 text-warn" aria-hidden />
      <p className="leading-6">{message}</p>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />{uiText().retry}</Button>
      )}
    </div>
  );
}

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;

export function PopoverContent({
  className,
  children,
  align = "end",
  side,
}: {
  className?: string;
  children: ReactNode;
  align?: "start" | "center" | "end";
  side?: "top" | "right" | "bottom" | "left";
}) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        side={side}
        align={align}
        sideOffset={6}
        collisionPadding={12}
        className={cn("z-40 rounded-[var(--radius-card)] border border-line bg-surface p-3 text-ink shadow-xl outline-none", className)}
      >
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  width = "min(720px, 92vw)",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  width?: string;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/25 dark:bg-black/50" />
        <DialogPrimitive.Content
          style={{ width }}
          data-portal-card="paper"
          className="fixed inset-y-0 right-0 z-50 flex flex-col border-l border-line bg-bg shadow-2xl outline-none"
        >
          <header className="flex items-start justify-between gap-4 border-b border-line px-6 pb-4 pt-6">
            <div className="min-w-0">
              <DialogPrimitive.Title className="display truncate text-lg text-ink">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-xs text-ink-3">{description}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{uiText().details}</DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close asChild>
              <Button variant="ghost" size="icon" aria-label={uiText().close}>
                <X className="h-4 w-4" />
              </Button>
            </DialogPrimitive.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function Dialog({
  open,
  onOpenChange,
  title,
  children,
  brand,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  children: ReactNode;
  /** Optional compact brand header, e.g. the sign-in chooser. */
  brand?: ReactNode;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/25 dark:bg-black/50" />
        <DialogPrimitive.Content data-portal-card="paper" className="card fixed left-1/2 top-1/2 z-50 w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 p-6 shadow-2xl outline-none">
          {brand && <div className="mb-6 flex items-center justify-center gap-2">{brand}</div>}
          <DialogPrimitive.Close aria-label={uiText().dismiss} className="absolute right-4 top-4 rounded-[var(--radius-control)] p-1.5 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink">
            <span aria-hidden className="block text-lg leading-4">×</span>
          </DialogPrimitive.Close>
          <DialogPrimitive.Title className={brand ? "sr-only" : "display pr-8 truncate text-base text-ink"}>{title}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">{uiText().dialog}</DialogPrimitive.Description>
          <div className={brand ? "" : "mt-3"}>{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-[13px] font-medium text-ink">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="mt-1 block text-xs leading-5 text-ink-3">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "h-[var(--control-input)] w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-primary focus:outline-none";
