import { X } from "lucide-react";
import { useDashboard, useData } from "@/lib/data";
import { todayIn } from "@/lib/range";
import { bannerYear, reportRange } from "@/lib/shareModel";
import { usePersistent } from "@/lib/store";
import type { Summary } from "@/lib/types";
import { useReportScope } from "@/lib/useValuations";
import { Button } from "./ui";

export function YearReportBanner({ open }: { open: () => void }) {
  const { timeZone } = useData();
  const today = todayIn(timeZone);
  const year = bannerYear(today);
  const [dismissed, setDismissed] = usePersistent<number[]>(
    "tokenlens.yearReport.dismissed.v1",
    [],
    undefined,
    (v) => Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : [],
  );
  const eligible = year !== null && !dismissed.includes(year);
  const range = reportRange("year", today);
  const { data, error } = useDashboard<Summary>(eligible ? "summary" : null, { ...range, deviceScope: useReportScope() });
  if (!eligible || error || data?.range.from !== range.from || data.activeDays < 7) return null;
  return (
    <aside className="mb-4 flex items-center gap-2 rounded-[var(--radius-control)] border border-primary/25 bg-primary-soft px-3 py-1.5 text-sm">
      <span className="mr-auto font-medium">{year} 年度 AI 编程报告可以生成了</span>
      <Button variant="ghost" size="sm" onClick={open}>生成</Button>
      <Button variant="ghost" size="icon" aria-label="关闭年度报告横幅" onClick={() => setDismissed([...dismissed, year])}>
        <X size={15} />
      </Button>
    </aside>
  );
}
