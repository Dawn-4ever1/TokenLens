import { useLocale } from "../i18n/react";
import { BarChart, HeatmapChart, LineChart } from "echarts/charts";
import { CalendarComponent, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import { usePalette, type Palette } from "@/lib/colors";

echarts.use([
  LineChart, BarChart, HeatmapChart, GridComponent, TooltipComponent, LegendComponent,
  VisualMapComponent, CalendarComponent, MarkLineComponent, CanvasRenderer,
]);

export type ChartOption = echarts.EChartsCoreOption;

export function baseOption(palette: Palette): ChartOption {
  return {
    animationDuration: 300,
    animationDurationUpdate: 250,
    textStyle: { fontFamily: palette.fontFamily, color: palette.ink2, fontSize: 11 },
    tooltip: {
      backgroundColor: palette.surface,
      borderColor: palette.border,
      borderWidth: 1,
      padding: palette.direction === "graphite" ? [6, 8] : [8, 10],
      textStyle: { color: palette.ink, fontSize: 12, fontFamily: palette.fontFamily },
      extraCssText: `border-radius:${palette.tooltipRadius}px;box-shadow:${palette.direction === "editorial" ? "0 8px 24px rgba(0,0,0,.12)" : "none"};`,
      confine: true,
    },
  };
}

export function Chart({
  option,
  height,
  className,
  onClick,
  label,
}: {
  option: (palette: Palette) => ChartOption;
  height: number | string;
  className?: string;
  onClick?: (params: { dataIndex: number; seriesIndex?: number; data?: unknown; name?: string }) => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const palette = usePalette();
  const locale = useLocale();
  const click = useRef(onClick);
  click.current = onClick;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const instance = echarts.init(el, undefined, { renderer: "canvas" });
    chart.current = instance;
    instance.on("click", (params) => click.current?.(params as never));
    let rafId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (el.clientWidth > 0 && el.clientHeight > 0) instance.resize();
      });
    });
    observer.observe(el);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    chart.current?.setOption(option(palette), { notMerge: true });
  }, [option, palette, locale]);

  return <div ref={ref} role="img" aria-label={label} data-chart-direction={palette.direction} className={className} style={{ height, width: "100%" }} />;
}
