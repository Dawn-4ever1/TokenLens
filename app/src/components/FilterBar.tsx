import { projectName } from "@/lib/labels";
import { filterBarText } from "../i18n/zh-CN/filterBar";
import { CalendarRange, Check, ChevronDown, ListFilter, MonitorSmartphone, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ClientName, ModelName } from "@/components/common";
import { compact, relativeTime } from "@/lib/format";
import { useDashboard, useData } from "@/lib/data";
import { clientLabel, modelLabel, NO_PROJECT_KEY } from "@/lib/labels";
import { RANGE_PRESETS, activeFilterCount, rangeLabel, resolveRange, todayIn, type RangePreset } from "@/lib/range";
import { useStatus } from "@/lib/status";
import type { FilterOption, FilterOptions, Summary } from "@/lib/types";
import { RangeCalendar } from "./RangeCalendar";
import { Badge, Button, Popover, PopoverContent, PopoverTrigger, Segmented, Tip, cn } from "./ui";

type ListKey = "devices" | "clients" | "models" | "projects";

const SECTIONS: { key: ListKey; label: string; display: (option: FilterOption) => string }[] = [
  { key: "devices", get label() { return filterBarText().devices; }, display: (option) => option.label },
  { key: "clients", get label() { return filterBarText().tools; }, display: (option) => clientLabel(option.key, option.label) },
  { key: "models", get label() { return filterBarText().models; }, display: (option) => modelLabel(option.key) },
  { key: "projects", get label() { return filterBarText().projects; }, display: (option) => (option.key === NO_PROJECT_KEY ? filterBarText().noProject : projectName(option.key, option.label)) },
];

export function RangePicker() {
  const { filters, setFilters, timeZone } = useData();
  const [open, setOpen] = useState(false);
  const span = resolveRange(filters, timeZone);
  const choose = (preset: RangePreset) => {
    if (preset === "custom") {
      const current = resolveRange(filters, timeZone);
      const today = todayIn(timeZone);
      setFilters((previous) => ({
        ...previous,
        preset,
        customFrom: previous.customFrom ?? current.from ?? today,
        customTo: previous.customTo ?? current.to ?? today,
      }));
      setOpen(true);
    } else {
      setFilters((previous) => ({ ...previous, preset }));
    }
  };
  return (
    <div className="flex items-center gap-1.5">
      <Segmented label={filterBarText().range} value={filters.preset} options={RANGE_PRESETS} onChange={choose} />
      {filters.preset === "custom" && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button size="md" aria-label={filterBarText().editDate}>
              <CalendarRange className="h-3.5 w-3.5" aria-hidden />
              <span className="num">
                {span.from?.slice(5) ?? "…"} – {span.to?.slice(5) ?? "…"}
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0">
            <RangeCalendar
              filters={filters}
              onChange={(patch) => setFilters((previous) => ({ ...previous, ...patch }))}
              onDone={() => setOpen(false)}
            />
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

export function DeviceScopePicker() {
  const { filters, setFilters, options } = useData();
  const { status } = useStatus();
  const [open, setOpen] = useState(false);
  const local = status?.mode === "local";
  const devices = options?.devices ?? [];
  const selectedDevice = local
    ? devices.find((device) => device.isCurrent) ?? devices[0]
    : filters.devices.length === 1
      ? devices.find((device) => device.key === filters.devices[0])
      : undefined;
  const selectedLabel = local
    ? selectedDevice ? `${selectedDevice.label}${selectedDevice.isCurrent ? filterBarText().localSuffix : ""}` : filterBarText().currentDevice
    : selectedDevice
      ? `${selectedDevice.label}${selectedDevice.isCurrent ? filterBarText().localSuffix : ""}`
      : filters.devices.length === 1
        ? filterBarText().selectedDevice
        : filters.devices.length > 1
          ? filterBarText().selectedDevices({ count: filters.devices.length })
          : filterBarText().allDevices;
  const allChecked = !local && filters.devices.length === 0 && filters.deviceScope === "all";
  const choose = (deviceKey: string | null) => {
    setFilters((previous) => ({
      ...previous,
      deviceScope: deviceKey ? "all" : local ? "current" : "all",
      devices: deviceKey ? [deviceKey] : [],
    }));
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button aria-label={filterBarText().scopeWithName({ selectedLabel })} aria-haspopup="menu" className="max-w-48 min-w-[108px] justify-start">
          <MonitorSmartphone className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">{selectedLabel}</span>
          <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-3" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-1.5" align="start">
        <div role="menu" aria-label={filterBarText().deviceScope} className="max-h-[60vh] space-y-0.5 overflow-y-auto" aria-busy={!options}>
          {!local && (
            <button type="button" role="menuitemradio" aria-checked={allChecked} onClick={() => choose(null)} className="flex h-8 w-full items-center gap-2 rounded-[var(--radius-control)] px-2.5 text-left text-[13px] text-ink hover:bg-surface-2">
              <span className="min-w-0 flex-1">{filterBarText().allDevices}</span>
              {allChecked && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />}
            </button>
          )}
          {devices.map((device) => {
            const label = `${device.label}${device.isCurrent ? filterBarText().localSuffix : ""}`;
            const checked = selectedDevice?.key === device.key;
            return (
              <button type="button" role="menuitemradio" aria-checked={checked} key={device.key} onClick={() => choose(device.key)} className="flex h-8 w-full items-center gap-2 rounded-[var(--radius-control)] px-2.5 text-left text-[13px] text-ink hover:bg-surface-2">
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {checked && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />}
              </button>
            );
          })}
          {!options && <p className="px-2.5 py-2 text-center text-xs text-ink-3">{filterBarText().loadingDevices}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function FilterMenu() {
  const { filters, setFilters, options, timeZone } = useData();
  const { status } = useStatus();
  const local = status?.mode === "local";
  const count = activeFilterCount(filters, local);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button aria-label={filterBarText().filter}>
          <ListFilter className="h-3.5 w-3.5" aria-hidden />{filterBarText().filterCount({ badge: count > 0 && <Badge tone="primary" className="num ml-0.5 px-1">{count}</Badge> })}</Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(560px,90vw)] p-0">
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <span className="text-[13px] font-medium">{filterBarText().filter}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={count === 0}
            onClick={() => setFilters((previous) => ({ ...previous, devices: [], deviceScope: local ? "current" : "all", clients: [], models: [], projects: [] }))}
          >{filterBarText().clearAll}</Button>
        </div>
        {!options ? (
          <p className="px-4 py-6 text-center text-xs text-ink-3">{filterBarText().loadingOptions}</p>
        ) : (
          <FilterChoices key={JSON.stringify(resolveRange(filters, timeZone))} options={options} />
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Mounted only while the picker is open; dates alone determine option counts. */
function FilterChoices({ options }: { options: FilterOptions }) {
  const { filters, setFilters, query, timeZone } = useData();
  const usage = useDashboard<Summary>("summary", query({ devices: [], clients: [], models: [], projects: [] }));
  const slices = { devices: usage.data?.byDevice, clients: usage.data?.byClient, models: usage.data?.byModel, projects: usage.data?.byProject };
  const ready = !usage.loading && !usage.error && usage.data !== null;
  const toggle = (key: ListKey, value: string) =>
    setFilters((previous) => {
      const list = previous[key];
      const next = list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
      return { ...previous, [key]: next };
    });
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-4 pt-2 text-[11px] text-ink-3" aria-live="polite">
        <span>{filterBarText().rangeUsage({ rangeLabel: rangeLabel(filters, resolveRange(filters, timeZone)) })}</span>
        {usage.loading ? <span>{filterBarText().loading}</span> : usage.error ? (
          <button type="button" className="text-primary hover:underline" onClick={usage.reload}>{filterBarText().usageFailed}</button>
        ) : null}
      </div>
      <div className="grid max-h-[60vh] grid-cols-2 gap-x-2 overflow-y-auto p-2" aria-busy={usage.loading}>
        {SECTIONS.map((section) => (
          <FilterSection
            key={section.key}
            label={section.label}
            sectionKey={section.key}
            options={options[section.key]}
            totals={ready ? new Map(slices[section.key]?.map((slice) => [slice.key, slice.totalTokens])) : null}
            selected={filters[section.key]}
            display={section.display}
            onToggle={(value) => toggle(section.key, value)}
            onClear={() => setFilters((previous) => ({ ...previous, [section.key]: [] }))}
          />
        ))}
      </div>
    </>
  );
}

function FilterSection({
  label,
  sectionKey,
  options,
  totals,
  selected,
  display,
  onToggle,
  onClear,
}: {
  label: string;
  sectionKey: ListKey;
  options: FilterOption[];
  totals: Map<string, number> | null;
  selected: string[];
  display: (option: FilterOption) => string;
  onToggle: (value: string) => void;
  onClear: () => void;
}) {
  const visible = [
    ...options.slice(0, 40),
    ...options.slice(40).filter((option) => selected.includes(option.key)),
  ];
  return (
    <fieldset className="min-w-0 p-2">
      <legend className="flex w-full items-center justify-between px-1 pb-1 text-xs text-ink-3">
        {label}
        {selected.length > 0 && (
          <button type="button" className="text-primary hover:underline" onClick={onClear}>{filterBarText().all}</button>
        )}
      </legend>
      {options.length === 0 && <p className="px-1 py-1 text-xs text-ink-3">{filterBarText().empty}</p>}
      <ul className="space-y-px">
        {visible.map((option) => {
          const checked = selected.includes(option.key);
          return (
            <li key={option.key}>
              <button
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => onToggle(option.key)}
                className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-[13px] hover:bg-surface-2"
              >
                <span
                  className={cn(
                    "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border",
                    checked ? "border-primary bg-primary text-primary-ink" : "border-line",
                  )}
                >
                  {checked && <Check className="h-3 w-3" strokeWidth={3} aria-hidden />}
                </span>
                <Tip content={option.key !== display(option) ? option.key : undefined}>
                  {sectionKey === "clients" ? (
                    <ClientName id={option.key} label={option.label} className="min-w-0 flex-1 text-ink" />
                  ) : sectionKey === "models" ? (
                    <ModelName id={option.key} className="min-w-0 flex-1 text-ink" />
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{display(option)}</span>
                  )}
                </Tip>
                <span className="num shrink-0 text-[11px] text-ink-3">{totals ? compact(totals.get(option.key) ?? 0) : "—"}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {options.length > visible.length && (
        <p className="px-1.5 pt-1 text-[11px] text-ink-3">{filterBarText().truncated({ total: options.length })}</p>
      )}
    </fieldset>
  );
}

export function RefreshStatus() {
  const { refresh, lastLoadedAt } = useData();
  const [, setNow] = useState(0);
  const spinTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") setNow((n) => n + 1);
    }, 30_000);
    return () => {
      clearInterval(id);
      if (spinTimer.current) clearTimeout(spinTimer.current);
    };
  }, []);
  const [spinning, setSpinning] = useState(false);
  return (
    <div className="flex items-center gap-1 text-xs text-ink-3">
      <span className="hidden whitespace-nowrap min-[1000px]:inline">{lastLoadedAt ? filterBarText().updatedAt({ age: relativeTime(lastLoadedAt) }) : filterBarText().refreshing}</span>
      <Tip content={filterBarText().refreshNow}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={filterBarText().refresh}
          onClick={() => {
            refresh();
            setSpinning(true);
            if (spinTimer.current) clearTimeout(spinTimer.current);
            spinTimer.current = setTimeout(() => {
              spinTimer.current = null;
              setSpinning(false);
            }, 700);
          }}
        >
          <RefreshCw className={cn("h-4 w-4", spinning && "animate-spin")} aria-hidden />
        </Button>
      </Tip>
    </div>
  );
}
