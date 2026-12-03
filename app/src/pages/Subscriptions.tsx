import { ImagePlus, MoreHorizontal, Plus } from "lucide-react";
import { useState } from "react";
import { IdentityIcon } from "@/components/common";
import {
  Badge,
  Button,
  Card,
  Dialog,
  ErrorState,
  inputClass,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Segmented,
  Tip,
} from "@/components/ui";
import { useData } from "@/lib/data";
import { clientColor, clientIcon, clientLabel, modelBrand } from "@/lib/labels";
import { todayIn } from "@/lib/range";
import {
  MAX_SUBSCRIPTIONS,
  money,
  newSubscription,
  type Period,
  PRESETS,
  projectionLabel,
  roiLabel,
  type Subscription,
  subscriptionRange,
  type SubscriptionStore,
  totals,
  validRate,
  type Valuation,
} from "@/lib/subscriptions";
import { useReportScope, useValuations } from "@/lib/useValuations";
import { LocalQuotas, SubscriptionCard, useNow, useQuotas } from "./Quota";
import { SubscriptionEditor } from "./SubscriptionEditor";

const periods: { key: Period; label: string }[] = [{ key: "month", label: "本月" }, { key: "last", label: "上月" }, {
  key: "year",
  label: "今年",
}, { key: "all", label: "全部" }];
const shortcuts = ["claude-max-20x", "chatgpt-pro", "cursor-pro", "glm-coding", "custom"];
const feeHint = "按自然月估算，与实际扣费日可能差几天";

function Progress({ ratio }: { ratio: number }) {
  const line = 100 / Math.max(1, ratio);
  return (
    <div className="mb-1 mt-3 max-w-2xl" aria-label={`回本进度 ${Math.round(ratio * 100)}%`}>
      <div className="relative h-2 rounded-full bg-surface-2">
        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, ratio * 100)}%` }} />
        <span className="absolute -top-1 h-4 w-px bg-ink" style={{ left: `calc(${line}% - 1px)` }} />
      </div>
      <div className="mt-1 text-[10px] text-ink-3" style={{ width: `${line}%` }}>
        <span className="block w-max min-w-full text-right">回本线</span>
      </div>
    </div>
  );
}
function Projection({ ratio }: { ratio: number | null }) {
  return ratio === null ? null : <p className="mt-2 text-xs text-ink-2">{projectionLabel(ratio)}</p>;
}
function Roi({ row }: { row: Valuation }) {
  const ratio = row.value !== null ? row.value / row.fee : null;
  return (
    <>
      {ratio !== null
        ? (
          <>
            <p className="display text-2xl">{roiLabel(ratio)}</p>
            <Tip content={feeHint}>
              <p className="mt-2 text-sm text-ink-2">按 API 价 {money(row.value!)} / 订阅 {money(row.fee)}</p>
            </Tip>
            <Progress ratio={ratio} />
            {ratio < 1 && <p className="text-xs text-ink-2">还差 {money(row.fee - row.value!)} 回本</p>}
            <Projection ratio={row.projected === null ? null : row.projected / row.fee} />
          </>
        )
        : <p className="text-sm text-ink-2">这些模型暂无公开价格，算不出 API 价值</p>}
      {row.unpriced > 0 && (
        <p className="mt-2 text-xs text-ink-3">另有 {row.unpriced.toLocaleString("en-US")} tokens 暂无公开价格，未计入</p>
      )}
    </>
  );
}
function ExchangeRate({ rate, save }: { rate: number; save: (v: number) => void }) {
  const [value, set] = useState(rate.toFixed(2));
  const [invalid, setInvalid] = useState(false);
  return (
    <div className="space-y-1 text-xs text-ink-2">
      <label>
        人民币汇率：1 美元 ={" "}
        <input
          aria-label="人民币汇率"
          type="number"
          step="any"
          min="1"
          max="20"
          className={inputClass + " !w-24"}
          value={value}
          onChange={(e) => set(e.target.value)}
          onBlur={() => {
            const n = Number(value);
            setInvalid(!validRate(n));
            if (validRate(n)) save(n);
            else set(String(rate));
          }}
        />{" "}
        元
      </label>
      {invalid && <p role="alert">汇率范围为 1–20，已保留上次的值。</p>}
    </div>
  );
}
export function Subscriptions(
  { store, setStore, share }: { store: SubscriptionStore; setStore: (s: SubscriptionStore) => void; share: () => void },
) {
  const { options, timeZone, refresh } = useData();
  const scope = useReportScope();
  const [period, setPeriod] = useState<Period>("month");
  const [editor, setEditor] = useState<Subscription | null>(null);
  const [deleting, setDeleting] = useState<Subscription | null>(null);
  const now = useNow(30000);
  const today = todayIn(timeZone, new Date(now));
  const range = subscriptionRange(period, today, store.items);
  const { rows, loading, failed } = useValuations(store, range, today, period === "month");
  const summary = totals(rows);
  const local = useQuotas();
  const owners = new Map<string, string>();
  store.items.forEach((s) => {
    if (s.quotaClient && !owners.has(s.quotaClient)) owners.set(s.quotaClient, s.id);
  });
  const add = (key: string) => setEditor(newSubscription(key, today.slice(0, 7)));
  return (
    <div data-testid="quota-page" className="space-y-[var(--stack-space)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl">
          <p className="text-sm leading-6 text-ink-2">
            登记你的 AI 订阅，按官方 API 价看看每份订阅用出了多少。订阅信息只存在这台电脑上，不会上传。
          </p>
          <p className="mt-1 text-xs text-ink-3">
            {scope === "all" ? "统计全部设备" : "统计这台电脑"} · {range.from} 至 {range.to}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="订阅时段" value={period} options={periods} onChange={setPeriod} />
          <Button variant="primary" onClick={share}>
            <ImagePlus size={15} />生成分享图
          </Button>
          <Button disabled={store.items.length >= MAX_SUBSCRIPTIONS} title="最多登记 20 项订阅" onClick={() => add("custom")}>
            <Plus size={15} />添加订阅
          </Button>
        </div>
      </div>
      {store.items.length
        ? (
          <Card title="订阅合计" data-testid="subscription-total">
            {failed
              ? <ErrorState compact message="暂时读不到订阅用量。" onRetry={refresh} />
              : loading
              ? <p>正在读取用量…</p>
              : summary.ratio !== null
              ? (
                <>
                  <p className="display text-[32px] text-primary">{roiLabel(summary.ratio)}</p>
                  <Tip content={feeHint}>
                    <p className="mt-1 text-sm text-ink-2">订阅 {money(summary.fee)} · 按 API 价用出 {money(summary.value)}</p>
                  </Tip>
                  <Progress ratio={summary.ratio} />
                  <Projection ratio={summary.projected} />
                </>
              )
              : (
                <p className="text-sm text-ink-2">
                  {rows.some((r) => r.span) ? "本时段没有可计算 API 价值的订阅" : "这段时间没有订阅"}
                </p>
              )}
            {summary.overlaps.map((line, i) => <p key={i} className="mt-2 text-xs text-ink-2">{line}</p>)}
          </Card>
        )
        : (
          <Card title="还没有登记订阅" subtitle="登记后就能看到每份订阅回本几倍">
            <div className="flex flex-wrap gap-2">
              {shortcuts.map((key) => (
                <Button
                  key={key}
                  onClick={() => add(key)}
                >
                  {PRESETS.find((p) => p.preset === key)!.name}
                </Button>
              ))}
            </div>
          </Card>
        )}
      <div className="grid grid-cols-1 items-start gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
        {rows.map((row) => {
          const s = row.item;
          const q = s.quotaClient && owners.get(s.quotaClient) === s.id
            ? local.quotas?.subscriptions.find((q) => q.client === s.quotaClient)
            : null;
          const brand = s.clients[0]
            ? { icon: clientIcon(s.clients[0]), color: clientColor(s.clients[0]) }
            : modelBrand(options?.models.find((m) => modelBrand(m.key).label === s.vendors[0])?.key ?? "");
          return (
            <Card
              key={s.id}
              data-testid="subscription-card"
              className={!row.span ? "bg-surface-2" : ""}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <IdentityIcon {...brand} className="h-5 w-5" />
                  <span className="break-all">{s.name}</span>
                  <Badge>{s.currency === "USD" ? "$" : "¥"}{s.price}/{s.cycle === "year" ? "年 · 年付" : "月"}</Badge>
                </span>
              }
              action={
                <Popover>
                  <PopoverTrigger asChild>
                    <Button size="icon" variant="ghost" aria-label={s.name + " 操作"}>
                      <MoreHorizontal size={16} />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="grid gap-1">
                    <Button variant="ghost" onClick={() => setEditor(s)}>编辑</Button>
                    <Button
                      variant="danger"
                      onClick={() => setDeleting(s)}
                    >
                      删除
                    </Button>
                  </PopoverContent>
                </Popover>
              }
            >
              {!row.span
                ? <p className="text-sm text-ink-3">这段时间没有订阅</p>
                : row.failed
                ? <p className="text-xs text-ink-2">暂时读不到订阅用量，请重试或缩小统计范围。</p>
                : loading
                ? <p>正在读取用量…</p>
                : <Roi row={row} />}
              <p className="mt-3 break-words text-xs leading-5 text-ink-3">
                {s.clients.map((k) => clientLabel(k)).join("、") || "所有工具"} ·{" "}
                {s.vendors.length ? s.vendors.join("、") + " 模型" : "所有模型厂商"}
              </p>
              {q && <SubscriptionCard embedded subscription={q} now={now} />}
            </Card>
          );
        })}
      </div>
      <LocalQuotas {...local} now={now} claimed={new Set(owners.keys())} />
      {store.items.some((s) => s.currency === "CNY") && (
        <ExchangeRate
          rate={store.cnyPerUsd}
          save={(cnyPerUsd) => setStore({ ...store, cnyPerUsd })}
        />
      )}
      {editor && (
        <SubscriptionEditor
          initial={editor}
          options={options}
          editing={store.items.some((s) => s.id === editor.id)}
          close={() => setEditor(null)}
          remove={() => {
            setDeleting(editor);
            setEditor(null);
          }}
          save={(item) => {
            const items = store.items.some((s) => s.id === item.id)
              ? store.items.map((s) => s.id === item.id ? item : s)
              : [...store.items, item];
            setStore({ ...store, items });
            setEditor(null);
          }}
        />
      )}
      {deleting && (
        <Dialog open onOpenChange={() => setDeleting(null)} title="删除订阅？">
          <p className="text-sm text-ink-2">删除「{deleting.name}」的登记？历史用量会保留。</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)}>取消</Button>
            <Button
              variant="danger"
              onClick={() => {
                setStore({ ...store, items: store.items.filter((s) => s.id !== deleting.id) });
                setDeleting(null);
              }}
            >
              确认删除
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
