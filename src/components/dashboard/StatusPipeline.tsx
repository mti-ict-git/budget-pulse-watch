import { ChevronRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { STATUS_GROUP_LABEL, type StatusGroup } from "@/lib/prfStatusGroups";

const FLOW: StatusGroup[] = ["waiting_approval", "approved", "on_order", "completed"];
const VALUE_TONE: Partial<Record<StatusGroup, string>> = {
  waiting_approval: "text-amber-700 dark:text-amber-300",
  on_order: "text-blue-700 dark:text-blue-300",
  completed: "text-emerald-700 dark:text-emerald-300",
};
const STEP_TONE: Partial<Record<StatusGroup, string>> = {
  waiting_approval: "border-amber-300 dark:border-amber-700",
  on_order: "border-blue-300 dark:border-blue-700",
};

interface StatusPipelineProps {
  year: number;
  groups: Record<StatusGroup, number> | null;
  onOpen: (group: StatusGroup) => void;
}

/** PRF counts by status group, in pipeline order; each number opens PRF Monitoring filtered. */
export function StatusPipeline({ year, groups, onOpen }: StatusPipelineProps) {
  const value = (g: StatusGroup) => (groups ? groups[g] : "—");
  const total = groups ? Object.values(groups).reduce((a, b) => a + b, 0) : null;
  return (
    <Card className="dashboard-card merdeka-status-pipeline">
      <CardContent className="space-y-3 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm font-medium text-muted-foreground">PRF status · submitted in {year}</p>
          <p className="text-xs text-muted-foreground">{total ?? "—"} PRFs · select a number to open the list</p>
        </div>
        <div className="flex flex-wrap items-stretch gap-2">
          {FLOW.map((g, i) => (
            <div key={g} className="flex min-w-[120px] flex-1 items-center gap-2">
              <button
                type="button"
                onClick={() => onOpen(g)}
                className={cn(
                  "flex-1 rounded-lg border bg-background px-3 py-2 text-left transition-colors hover:bg-muted/50",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  STEP_TONE[g]
                )}
                aria-label={`${STATUS_GROUP_LABEL[g]}: ${value(g)} PRFs, open the list`}
              >
                <span className="block text-xs text-muted-foreground">{STATUS_GROUP_LABEL[g]}</span>
                <span className={cn("block text-2xl font-bold", VALUE_TONE[g])}>{value(g)}</span>
              </button>
              {i < FLOW.length - 1 && <ChevronRight className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" aria-hidden="true" />}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
          <button type="button" className="hover:text-foreground hover:underline" onClick={() => onOpen("cancelled")}>
            {STATUS_GROUP_LABEL.cancelled}: <span className="font-semibold text-red-700 dark:text-red-300">{value("cancelled")}</span>
          </button>
          <button type="button" className="hover:text-foreground hover:underline" onClick={() => onOpen("unknown")}>
            {STATUS_GROUP_LABEL.unknown}: <span className="font-semibold">{value("unknown")}</span>
          </button>
        </div>
      </CardContent>
    </Card>
  );
}
