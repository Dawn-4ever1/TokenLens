import { cloudText } from "../i18n/zh-CN/cloud";
import { ArrowRight, Check, Cloud as CloudIcon, Laptop, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, cn } from "@/components/ui";
import { useNav } from "@/lib/nav";
import { useStatus } from "@/lib/status";
import { ConnectServer } from "./Pairing";

function localFeatures() {
  return [
  cloudText().trackLocal,
  cloudText().analytics,
  cloudText().localHistory,
  cloudText().noLogin,
];
}

function cloudFeatures() {
  return [
  cloudText().multiDevice,
  cloudText().includesLocal,
  cloudText().sharedDashboard,
  cloudText().offlineSync,
  cloudText().privacy,
];
}

export function Cloud() {
  const { status } = useStatus();
  const { go } = useNav();
  const [connecting, setConnecting] = useState(false);
  const connected = Boolean(status?.server);
  const selfHosted = Boolean(status?.server && status.server !== status.cloudServer && !status.accountEmail);

  return (
    <div className="space-y-[var(--stack-space)]">
      <div className="max-w-2xl">
        <p className="text-sm leading-6 text-ink-2">{cloudText().localIntro}</p>
        <p className="mt-1 text-xs leading-5 text-ink-3">{cloudText().cloudIntro}</p>
      </div>

      <div className="grid grid-cols-1 items-stretch gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
        <Card data-plan="local" className="min-w-0" bodyClassName="flex flex-1 flex-col pt-1">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="display flex items-center gap-2 text-[length:var(--section-title-size)] leading-6 text-ink">
                <Laptop className="h-[18px] w-[18px] text-ink-3" aria-hidden />{cloudText().localPlan}</h2>
              <p className="mt-3 text-[13px] leading-6 text-ink-2">{cloudText().localDescription}</p>
            </div>
            <Badge tone={connected ? "neutral" : "primary"}>{connected ? cloudText().localStorage : cloudText().current}</Badge>
          </div>
          <div className="mt-6">
            <div className="display text-3xl text-ink">{cloudText().free}</div>
            <p className="mt-2 text-xs leading-5 text-ink-3">{cloudText().localPrice}</p>
          </div>
          <FeatureList items={localFeatures()} />
          <div className="mt-auto pt-6">
            <Button className="w-full" onClick={() => go("devices")}>{cloudText().viewLocal}<ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </div>
        </Card>

        <Card
          data-plan="cloud"
          className={cn("min-w-0 border-primary bg-primary-soft/20 ring-1 ring-primary")}
          bodyClassName="flex flex-1 flex-col pt-1"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="display flex items-center gap-2 text-[length:var(--section-title-size)] leading-6 text-ink">
                <CloudIcon className="h-[18px] w-[18px] text-primary" aria-hidden />{cloudText().cloudPlan}</h2>
              <p className="mt-3 text-[13px] leading-6 text-ink-2">{cloudText().cloudDescription}</p>
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
              <Badge tone="primary">{cloudText().recommended}</Badge>
              {connected && <Badge tone="good">{cloudText().connected}</Badge>}
            </div>
          </div>
          <div className="mt-6">
            <div className="display text-3xl text-ink">{cloudText().free}</div>
            <p className="mt-2 text-xs leading-5 text-ink-3">{cloudText().cloudPrice}</p>
          </div>
          <FeatureList items={cloudFeatures()} />
          <div className="mt-auto pt-6">
            {connected ? (
              <Button variant="primary" className="w-full" onClick={() => go("devices")}>{cloudText().manageDevices}<ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Button>
            ) : (
              <Button variant="primary" className="w-full" onClick={() => setConnecting(true)}>{cloudText().connect}<ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Button>
            )}
          </div>
        </Card>
      </div>

      <div className="border-t border-line/70 pt-4">
        <p className="flex items-start gap-2 text-xs leading-5 text-ink-3">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {selfHosted ? (
            <>{cloudText().hostedHelp({ server: <span className="font-mono text-ink-2">{status?.server}</span> })}</>
          ) : (
            cloudText().hostedCloudHelp
          )}
        </p>
      </div>
      <ConnectServer open={connecting} onOpenChange={setConnecting} />
    </div>
  );
}

function FeatureList({ items }: { items: string[] }) {
  return (
    <ul className="mt-6 space-y-3 border-t border-line/70 pt-5">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-2.5 text-[13px] leading-5 text-ink-2">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-good" aria-hidden />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}
