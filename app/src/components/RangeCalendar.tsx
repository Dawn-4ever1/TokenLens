import { rangeCalendarText } from "../i18n/zh-CN/rangeCalendar";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  MIN_DATE,
  MIN_MONTH,
  WEEKDAYS,
  clampDate,
  clampMonth,
  compareMonths,
  daysInMonth,
  defaultTabStop,
  formatDate,
  formatFullDate,
  formatMonthTitle,
  formatRange,
  inclusiveDays,
  monthGrid,
  monthOf,
  parseDate,
  rangeShortcuts,
  shiftDateByMonths,
  shiftMonth,
  weekEnd,
  type YearMonth,
} from "@/lib/calendar";
import { useData } from "@/lib/data";
import { addDays, resolveRange, todayIn, weekStart, type Filters } from "@/lib/range";
import { Button, cn } from "./ui";

export function RangeCalendar({
  filters,
  onChange,
  onDone,
}: {
  filters: Filters;
  onChange: (patch: Partial<Filters>) => void;
  onDone: () => void;
}) {
  const { timeZone } = useData();
  const today = todayIn(timeZone);
  const todayYear = parseDate(today).year;
  const todayMonth = useMemo(() => monthOf(today), [today]);

  const committed = resolveRange(filters, timeZone);
  const committedFrom = committed.from;
  const committedTo = committed.to;

  const [visibleMonth, setVisibleMonth] = useState<YearMonth>(() => {
    const base = committedTo ? monthOf(committedTo) : todayMonth;
    return clampMonth(base, MIN_MONTH, todayMonth);
  });
  const [anchor, setAnchor] = useState<string | null>(null);
  const [previewDate, setPreviewDate] = useState<string | null>(null);
  const [activeDate, setActiveDate] = useState<string | null>(null);

  const dayRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pendingFocusRef = useRef<string | null>(null);

  const shortcuts = rangeShortcuts(today);
  const cells = useMemo(() => monthGrid(visibleMonth.year, visibleMonth.month), [visibleMonth.year, visibleMonth.month]);
  const weeks = useMemo(
    () => Array.from({ length: 6 }, (_, row) => cells.slice(row * 7, row * 7 + 7)),
    [cells],
  );
  const totalDays = daysInMonth(visibleMonth.year, visibleMonth.month);
  const monthTitle = formatMonthTitle(visibleMonth);

  const canPrevMonth = compareMonths(visibleMonth, MIN_MONTH) > 0;
  const canNextMonth = compareMonths(visibleMonth, todayMonth) < 0;

  const tabStopDate =
    activeDate &&
    activeDate >= MIN_DATE &&
    activeDate <= today &&
    compareMonths(monthOf(activeDate), visibleMonth) === 0
      ? activeDate
      : defaultTabStop(visibleMonth, committedTo, today);

  useLayoutEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    const element = dayRefs.current.get(target);
    if (element) {
      element.focus();
      pendingFocusRef.current = null;
    }
  }, [visibleMonth, activeDate]);

  const navigateMonth = (delta: number) => {
    setVisibleMonth((current) => clampMonth(shiftMonth(current, delta), MIN_MONTH, todayMonth));
    setPreviewDate(null);
  };

  const commitRange = (from: string, to: string) => {
    setAnchor(null);
    setPreviewDate(null);
    onChange({ customFrom: from, customTo: to });
    onDone();
  };

  const handleDayClick = (date: string) => {
    if (date < MIN_DATE || date > today) return;
    if (anchor === null) {
      setAnchor(date);
      setPreviewDate(null);
      setActiveDate(date);
      return;
    }
    const [from, to] = date < anchor ? [date, anchor] : [anchor, date];
    commitRange(from, to);
  };

  const handleDayKeyDown = (event: KeyboardEvent<HTMLButtonElement>, date: string) => {
    let target: string | null = null;
    switch (event.key) {
      case "ArrowLeft":
        target = addDays(date, -1);
        break;
      case "ArrowRight":
        target = addDays(date, 1);
        break;
      case "ArrowUp":
        target = addDays(date, -7);
        break;
      case "ArrowDown":
        target = addDays(date, 7);
        break;
      case "Home":
        target = weekStart(date);
        break;
      case "End":
        target = weekEnd(date);
        break;
      case "PageUp":
        target = shiftDateByMonths(date, -1);
        break;
      case "PageDown":
        target = shiftDateByMonths(date, 1);
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextDate = clampDate(target, MIN_DATE, today);
    if (nextDate === date) return;
    pendingFocusRef.current = nextDate;
    setActiveDate(nextDate);
    if (anchor !== null) setPreviewDate(nextDate);
    const nextMonth = monthOf(nextDate);
    if (compareMonths(nextMonth, visibleMonth) !== 0) {
      setVisibleMonth(nextMonth);
    }
  };

  let spanStart: string | null = null;
  let spanEnd: string | null = null;
  if (anchor !== null) {
    if (previewDate && previewDate !== anchor) {
      spanStart = anchor < previewDate ? anchor : previewDate;
      spanEnd = anchor < previewDate ? previewDate : anchor;
    } else {
      spanStart = anchor;
      spanEnd = anchor;
    }
  } else if (committedFrom && committedTo) {
    spanStart = committedFrom;
    spanEnd = committedTo;
  }
  const isSingleDay = !spanStart || !spanEnd || spanStart === spanEnd;

  return (
    <div className="flex flex-col">
      <div className="flex">
        <div
          role="group"
          aria-label={rangeCalendarText().shortcuts}
          className="flex w-[112px] shrink-0 flex-col gap-0.5 border-r border-line p-2"
        >
          {shortcuts.map((item) => {
            const active = committedFrom === item.from && committedTo === item.to;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => commitRange(item.from, item.to)}
                className={cn(
                  "flex h-8 w-full items-center whitespace-nowrap rounded-[var(--radius-control)] px-2.5 text-left text-[13px] transition-colors",
                  active ? "bg-primary-soft font-medium text-primary" : "text-ink hover:bg-surface-2",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="p-3">
          <div className="mb-1.5 flex h-8 items-center justify-between">
            <Button
              variant="ghost"
              size="icon"
              className="ml-0.5 h-8 w-8"
              aria-label={rangeCalendarText().previousMonth}
              disabled={!canPrevMonth}
              onClick={() => navigateMonth(-1)}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </Button>
            <div aria-live="polite" className="display text-[14px] text-ink">
              {monthTitle}
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="mr-0.5 h-8 w-8"
              aria-label={rangeCalendarText().nextMonth}
              disabled={!canNextMonth}
              onClick={() => navigateMonth(1)}
            >
              <ChevronRight className="h-4 w-4" aria-hidden />
            </Button>
          </div>

          <div
            role="grid"
            aria-label={monthTitle}
            className="w-[252px]"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setPreviewDate(null);
              }
            }}
          >
            <div role="row" className="mb-1 grid grid-cols-[repeat(7,36px)]">
              {WEEKDAYS.map((day) => (
                <div
                  key={day.short}
                  role="columnheader"
                  aria-label={day.full}
                  className="flex h-6 items-center justify-center text-[11px] text-ink-3"
                >
                  <abbr title={day.full} className="no-underline">
                    {day.short}
                  </abbr>
                </div>
              ))}
            </div>

            <div
              role="rowgroup"
              className="flex flex-col gap-[2px]"
              onMouseLeave={() => setPreviewDate(null)}
            >
              {weeks.map((week, rowIndex) => (
                <div key={rowIndex} role="row" className="grid h-[34px] grid-cols-[repeat(7,36px)]">
                  {week.map((date, colIndex) => {
                    if (date === null) {
                      return <div key={colIndex} role="gridcell" className="h-[34px] w-[36px]" />;
                    }
                    const dayNum = parseDate(date).day;
                    const isDisabled = date < MIN_DATE || date > today;
                    const isToday = date === today;
                    const isStart = spanStart === date;
                    const isEnd = spanEnd === date;
                    const isBetween = Boolean(spanStart && spanEnd && date > spanStart && date < spanEnd);
                    const isFilled = anchor !== null ? date === anchor : isStart || isEnd;
                    const isTentative = Boolean(anchor !== null && previewDate && previewDate !== anchor && date === previewDate);
                    const isSelected =
                      anchor !== null
                        ? date === anchor
                        : Boolean(committedFrom && committedTo && date >= committedFrom && date <= committedTo);

                    let bandClass: string | null = null;
                    if (!isSingleDay) {
                      if (isBetween) {
                        const roundLeft = colIndex === 0 || dayNum === 1;
                        const roundRight = colIndex === 6 || dayNum === totalDays;
                        bandClass = cn(
                          "pointer-events-none absolute inset-y-[1px] bg-primary-soft",
                          roundLeft ? "left-0.5 rounded-l-[var(--radius-control)]" : "left-0",
                          roundRight ? "right-0.5 rounded-r-[var(--radius-control)]" : "right-0",
                        );
                      } else if (isStart && colIndex < 6 && dayNum < totalDays) {
                        bandClass = "pointer-events-none absolute inset-y-[1px] left-1/2 right-0 bg-primary-soft";
                      } else if (isEnd && colIndex > 0 && dayNum > 1) {
                        bandClass = "pointer-events-none absolute inset-y-[1px] left-0 right-1/2 bg-primary-soft";
                      }
                    }

                    return (
                      <div
                        key={date}
                        role="gridcell"
                        aria-selected={isSelected}
                        className="relative flex h-[34px] w-[36px] items-center justify-center"
                      >
                        {bandClass && <span aria-hidden className={bandClass} />}
                        <button
                          ref={(element) => {
                            if (element) dayRefs.current.set(date, element);
                            else dayRefs.current.delete(date);
                          }}
                          type="button"
                          aria-label={formatFullDate(date)}
                          aria-current={isToday ? "date" : undefined}
                          aria-disabled={isDisabled || undefined}
                          tabIndex={isDisabled ? -1 : date === tabStopDate ? 0 : -1}
                          onClick={() => handleDayClick(date)}
                          onKeyDown={(event) => handleDayKeyDown(event, date)}
                          onMouseEnter={() => {
                            if (!isDisabled && anchor !== null) setPreviewDate(date);
                          }}
                          onFocus={() => {
                            if (!isDisabled) {
                              setActiveDate(date);
                              if (anchor !== null) setPreviewDate(date);
                            }
                          }}
                          className={cn(
                            "relative z-10 flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] text-[13px]",
                            isDisabled
                              ? "text-ink-3 opacity-40"
                              : isFilled
                                ? "bg-primary font-medium text-primary-ink"
                                : isTentative
                                  ? "bg-surface font-medium text-ink ring-1 ring-inset ring-primary"
                                  : cn("text-ink", anchor === null && "hover:bg-surface-2"),
                          )}
                        >
                          <span aria-hidden className={cn("num leading-none", isToday && "font-semibold")}>
                            {dayNum}
                          </span>
                          {isToday && (
                            <span
                              aria-hidden
                              className={cn(
                                "pointer-events-none absolute bottom-[3px] left-1/2 h-1 w-1 -translate-x-1/2 rounded-full",
                                isFilled ? "bg-primary-ink" : "bg-primary",
                              )}
                            />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="border-t border-line px-3 py-2.5">
        {anchor !== null ? (
          <p className="num text-[13px] text-ink">
            {formatDate(anchor, parseDate(anchor).year !== todayYear)} –{" "}
            <span className="text-ink-3">{rangeCalendarText().chooseEnd}</span>
          </p>
        ) : committedFrom && committedTo ? (
          <p className="num text-[13px] text-ink">
            {formatRange(committedFrom, committedTo, today)}{" "}
            <span className="text-ink-3">{rangeCalendarText().dayCount({ days: inclusiveDays(committedFrom, committedTo) })}</span>
          </p>
        ) : (
          <p className="text-[13px] text-ink-3">{rangeCalendarText().chooseStart}</p>
        )}
        <p className="mt-0.5 text-[11px] text-ink-3">{rangeCalendarText().inclusiveHint}</p>
      </div>
    </div>
  );
}
