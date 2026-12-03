import { useEffect, useMemo, useState } from "react";
import { Copy, Download } from "lucide-react";
import { app } from "@/lib/api";
import { useDashboard, useData } from "@/lib/data";
import { todayIn } from "@/lib/range";
import { DIRECTIONS, useSettings } from "@/lib/settings";
import { buildShareCardSvg, rasterizeShareCard } from "@/lib/shareCard";
import { bannerYear, buildShareCardModel, type ReportPeriod, reportRange, reportTitle } from "@/lib/shareModel";
import type { SubscriptionStore } from "@/lib/subscriptions";
import type { Heatmap, Summary } from "@/lib/types";
import { useReportScope, useValuations } from "@/lib/useValuations";
import { Button, Dialog, Segmented, Switch } from "./ui";

export function ShareDialog({ store, annual, close }: { store: SubscriptionStore; annual: boolean; close: () => void }) {
  const { timeZone } = useData();
  const today = todayIn(timeZone);
  const [period, setPeriod] = useState<ReportPeriod>(() => annual || bannerYear(today) ? "year" : "month");
  const { appliedDirection, dark } = useSettings();
  const [direction, setDirection] = useState(appliedDirection);
  const [theme, setTheme] = useState<"dark" | "light">(dark ? "dark" : "light");
  const [showMoney, setMoney] = useState(true);
  const [showRoi, setRoi] = useState(true);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
      title="生成分享图"
      className="w-[min(850px,94vw)] max-h-[92vh] overflow-y-auto"
    >
      <Report
        key={period + today}
        {...{ store, period, today, direction, theme, showMoney, showRoi }}
        controls={(hasRoi) => (
          <>
            <Group label="报告时段">
              <Segmented
                label="报告时段"
                value={period}
                onChange={setPeriod}
                options={[{ key: "week", label: "本周" }, { key: "month", label: "本月" }, { key: "year", label: "年度" }]}
              />
            </Group>
            <Group label="卡片风格">
              <Segmented label="卡片风格" value={direction} onChange={setDirection} options={DIRECTIONS} />
            </Group>
            <Group label="明暗">
              <Segmented
                label="明暗"
                value={theme}
                onChange={setTheme}
                options={[{ key: "light", label: "浅色" }, { key: "dark", label: "深色" }]}
              />
            </Group>
            <div className="flex items-center justify-between border-t border-line pt-4">
              显示金额<Switch label="显示金额" checked={showMoney} onChange={setMoney} />
            </div>
            <div className="flex items-center justify-between">
              显示订阅回本<Switch label="显示订阅回本" checked={showRoi && hasRoi} onChange={setRoi} disabled={!hasRoi} />
            </div>
            {!hasRoi && <p className="text-xs text-ink-3">本时段没有可计算回本的有效订阅。</p>}
          </>
        )}
      />
    </Dialog>
  );
}
function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-xs text-ink-2">{label}</p>
      {children}
    </div>
  );
}
interface ReportProps {
  store: SubscriptionStore;
  period: ReportPeriod;
  today: string;
  direction: ReturnType<typeof useSettings>["appliedDirection"];
  theme: "dark" | "light";
  showMoney: boolean;
  showRoi: boolean;
  controls: (hasRoi: boolean) => React.ReactNode;
}
function Report({ store, period, today, direction, theme, showMoney, showRoi, controls }: ReportProps) {
  const { options, refresh } = useData();
  const range = reportRange(period, today);
  const scope = useReportScope();
  const q = { ...range, deviceScope: scope };
  const summary = useDashboard<Summary>("summary", q);
  const calendar = useDashboard<Heatmap>("heatmap", { ...q, kind: "calendar" });
  const hours = useDashboard<Heatmap>("heatmap", { ...q, kind: "hour_weekday" });
  // A week card compares a week of use with a week of fees, not a whole month.
  const values = useValuations(store, range, today, false, period === "week");
  const hasRoi = values.rows.some((r) => r.span && (r.value !== null || r.failed));
  const empty = summary.data?.messageCount === 0;
  const failed = summary.error || calendar.error || hours.error || (showRoi && values.failed);
  const waiting = !summary.data || !calendar.data || !hours.data || (showRoi && values.loading);
  const svg = useMemo(() => {
    if (empty || failed || waiting || !summary.data || !calendar.data || !hours.data) return null;
    const model = buildShareCardModel({
      period,
      range,
      summary: summary.data,
      days: calendar.data.days ?? [],
      cells: hours.data.cells ?? [],
      deviceCount: scope === "all" ? options?.devices.length ?? summary.data.byDevice.length : 1,
      rows: values.rows,
      showMoney,
      showRoi,
    });
    return buildShareCardSvg(model, { direction, dark: theme === "dark" });
  }, [
    period,
    range.from,
    range.to,
    scope,
    options,
    summary.data,
    calendar.data,
    hours.data,
    values.rows,
    empty,
    failed,
    waiting,
    showMoney,
    showRoi,
    direction,
    theme,
  ]);
  const [attempt, setAttempt] = useState(0);
  const [render, setRender] = useState<{ svg: string; png?: string }>();
  const [status, setStatus] = useState<{ png: string; text: string }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!svg) return;
    let alive = true;
    rasterizeShareCard(svg).then((png) => {
      if (alive) setRender({ svg, png });
    }, () => {
      if (alive) setRender({ svg });
    });
    return () => {
      alive = false;
    };
  }, [svg, attempt]);
  const png = render?.svg === svg ? render?.png : undefined;
  const renderError = render?.svg === svg && !png;
  async function output(save: boolean) {
    if (!png || busy) return;
    setBusy(true);
    try {
      const bytes = png.slice(png.indexOf(",") + 1);
      const date = range.from.slice(0, period === "year" ? 4 : period === "month" ? 7 : 10);
      const name = "TokenLens-" + date + "-" + reportTitle[period] + ".png";
      if (save) {
        const file = await app.saveShareImage(bytes, name);
        setStatus({ png, text: "已保存：" + file });
      } else {
        await app.copyShareImage(bytes);
        setStatus({ png, text: "已复制，可以直接粘贴到微信、小红书" });
      }
    } catch {
      setStatus({ png, text: save ? "保存失败，请检查下载目录后重试。" : "复制失败，请重试或保存到下载。" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid items-start gap-6 min-[1000px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
      <div className="mx-auto grid aspect-[3/4] w-full max-w-[min(390px,47vh)] place-items-center overflow-hidden rounded-[var(--radius-control)] border border-line bg-surface-2 text-sm text-ink-2 min-[1000px]:max-w-[min(420px,53vh)]">
        {png
          ? <img src={png} className="block w-full" alt="分享图预览" />
          : <p role="status">{empty ? "这段时间还没有用量" : failed || renderError ? "暂时无法生成分享图" : "正在生成预览…"}
          </p>}
      </div>
      <div className="space-y-3.5 text-sm">
        {controls(hasRoi)}
        <div className="flex flex-wrap gap-2 pt-3">
          <Button variant="primary" disabled={!png || busy} onClick={() => void output(false)}>
            <Copy size={15} />复制图片
          </Button>
          <Button disabled={!png || busy} onClick={() => void output(true)}>
            <Download size={15} />保存到下载
          </Button>
          {(Boolean(failed) || renderError) && (
            <Button
              onClick={() => {
                setRender(undefined);
                setAttempt((n) => n + 1);
                refresh();
              }}
            >
              重试
            </Button>
          )}
        </div>
        <p role="status" className="min-h-5 break-words text-xs text-ink-2">{png && status?.png === png ? status.text : ""}</p>
      </div>
    </div>
  );
}
