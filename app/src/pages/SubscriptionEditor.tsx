import { useState } from "react";
import { Button, cn, Dialog, Field, inputClass, Segmented, Switch } from "@/components/ui";
import { clientLabel, modelBrand } from "@/lib/labels";
import { newSubscription, PRESETS, type Subscription, validationError } from "@/lib/subscriptions";
import type { FilterOptions } from "@/lib/types";

const unique = (values: string[]) => [...new Set(values)];
const toggle = (values: string[], key: string) => values.includes(key) ? values.filter((x) => x !== key) : [...values, key];

function MonthSelect({ label, value, onChange }: { label: string; value: string; onChange: (s: string) => void }) {
  const [year, month] = value.split("-");
  return (
    <fieldset>
      <legend className="mb-1 text-[13px] font-medium">{label}</legend>
      <div className="flex gap-2">
        <select
          className={inputClass}
          aria-label={label + "年"}
          value={year}
          onChange={(e) => onChange(e.target.value + "-" + month)}
        >
          {Array.from({ length: 101 }, (_, i) => 2000 + i).map((y) => <option key={y} value={y}>{y} 年</option>)}
        </select>
        <select
          className={inputClass}
          aria-label={label + "月"}
          value={month}
          onChange={(e) => onChange(year + "-" + e.target.value)}
        >
          {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")).map((m) => (
            <option key={m} value={m}>{Number(m)} 月</option>
          ))}
        </select>
      </div>
    </fieldset>
  );
}
function ChipList(
  { values, selected, label, onSelect }: {
    values: string[];
    selected: string[];
    label?: (key: string) => string;
    onSelect: (key: string) => void;
  },
) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {values.map((key) => (
        <Button
          size="sm"
          key={key}
          aria-pressed={selected.includes(key)}
          variant={selected.includes(key) ? "secondary" : "outline"}
          className={cn(selected.includes(key) && "bg-primary-soft text-primary")}
          onClick={() => onSelect(key)}
        >
          {label?.(key) ?? key}
        </Button>
      ))}
    </div>
  );
}
export function SubscriptionEditor({ initial, editing, options, close, save, remove }: {
  initial: Subscription;
  editing: boolean;
  options: FilterOptions | null;
  close: () => void;
  save: (s: Subscription) => void;
  remove: () => void;
}) {
  const [s, set] = useState(initial);
  const [price, setPrice] = useState(initial.price ? String(initial.price) : "");
  const [error, setError] = useState("");
  const patch = (v: Partial<Subscription>) => {
    set((prev) => ({ ...prev, ...v }));
    setError("");
  };
  const choose = (key: string) => {
    const p = newSubscription(key, s.startMonth);
    patch({ ...p, id: s.id, endMonth: s.endMonth });
    setPrice(p.price ? String(p.price) : "");
  };
  const clients = unique([...(options?.clients.map((c) => c.key) ?? []), ...PRESETS.flatMap((p) => p.clients), ...s.clients]);
  const vendors = unique([...(options?.models.map((m) => modelBrand(m.key).label) ?? []), ...s.vendors]);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
      title={editing ? "编辑订阅" : "添加订阅"}
      className="w-[min(680px,94vw)] max-h-[92vh] overflow-y-auto"
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const next = { ...s, name: s.name.trim(), price: Number(price) };
          const problem = validationError(next);
          if (problem) setError(problem);
          else save(next);
        }}
      >
        <div className="space-y-2">
          {["海外", "国内", "自定义"].map((group) => (
            <div key={group} className="grid grid-cols-[48px_minmax(0,1fr)] items-baseline gap-2">
              <span className="text-xs text-ink-3">{group}</span>
              <ChipList
                values={PRESETS.filter((p) =>
                  (p.preset === "custom" ? "自定义" : p.currency === "USD" ? "海外" : "国内") === group
                ).map((p) =>
                  p.preset
                )}
                selected={[s.preset]}
                label={(key) => PRESETS.find((p) => p.preset === key)!.name}
                onSelect={choose}
              />
            </div>
          ))}
        </div>
        <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
          <Field label="名称">
            <input aria-label="名称" className={inputClass} value={s.name} onChange={(e) => patch({ name: e.target.value })} />
          </Field>
          <Field label="价格" hint="参考价，请按自己的账单修改">
            <input
              aria-label="价格"
              className={inputClass}
              type="number"
              step="any"
              placeholder="填写实际价格"
              value={price}
              onChange={(e) => {
                setPrice(e.target.value);
                setError("");
              }}
            />
          </Field>
          <Segmented
            label="币种"
            value={s.currency}
            options={[{ key: "USD", label: "美元" }, { key: "CNY", label: "人民币" }]}
            onChange={(currency) => patch({ currency })}
          />
          <Segmented
            label="付费周期"
            value={s.cycle}
            options={[{ key: "month", label: "月付" }, { key: "year", label: "年付" }]}
            onChange={(cycle) => patch({ cycle })}
          />
          <MonthSelect label="开始月份" value={s.startMonth} onChange={(startMonth) => patch({ startMonth })} />
          <div className="flex items-center justify-between gap-4 text-sm">
            仍在订阅<Switch
              label="仍在订阅"
              checked={!s.endMonth}
              onChange={(active) => patch({ endMonth: active ? undefined : s.startMonth })}
            />
          </div>
          {s.endMonth && <MonthSelect label="结束月份" value={s.endMonth} onChange={(endMonth) => patch({ endMonth })} />}
        </div>
        <details className="rounded-[var(--radius-control)] bg-surface-2 p-3 text-sm">
          <summary className="cursor-pointer font-medium">统计范围</summary>
          <p className="my-2 text-xs text-ink-3">工具与模型厂商分别筛选，每组留空表示全部。</p>
          <p className="my-2">工具</p>
          <ChipList
            values={clients}
            selected={s.clients}
            label={(k) => clientLabel(k)}
            onSelect={(k) => patch({ clients: toggle(s.clients, k) })}
          />
          <p className="my-2">模型厂商</p>
          <ChipList values={vendors} selected={s.vendors} onSelect={(k) => patch({ vendors: toggle(s.vendors, k) })} />
        </details>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          {editing && <Button variant="danger" className="mr-auto" onClick={remove}>删除</Button>}
          <Button onClick={close}>取消</Button>
          <Button variant="primary" type="submit">保存</Button>
        </div>
      </form>
    </Dialog>
  );
}
