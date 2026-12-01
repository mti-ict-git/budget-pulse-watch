import { useCallback, useEffect, useState } from "react";
import { MetricCard } from "@/components/dashboard/MetricCard";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  FileText,
  TrendingUp,
  Clock,
  AlertTriangle,
  DollarSign,
  ListChecks,
  RefreshCw
} from "lucide-react";
import { StatusPipeline } from "@/components/dashboard/StatusPipeline";
import { STATUS_GROUP_BADGE, statusGroupOf, type StatusGroup } from "@/lib/prfStatusGroups";
import { useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { authService } from "@/services/authService";
import { budgetService, type DashboardMetrics } from "@/services/budgetService";

interface RecentPRFItem {
  prfId: number;
  prfNo: string | null;
  status: string | null;
  statusChangedAt: string | null;
  submitBy: string | null;
  amount: number | null;
  currency: string | null;
  costCode: string | null;
  nextActionBy: string[];
}

interface RecentPRFApiResponse {
  success: boolean;
  data?: RecentPRFItem[];
  message?: string;
}

interface QueueCounts {
  itAction: number;
  rejected: number;
}

interface AlertHighUtilizationBudget {
  BudgetID: number;
  FiscalYear: number;
  AllocatedAmount: number;
  UtilizedAmount: number;
  UtilizationPercentage: number;
  COACode: string;
  COAName: string;
  UtilizationLevel: string;
}

interface AlertOverBudgetPRF {
  PRFID: number;
  PRFNo: string;
  Department: string;
  Amount: number;
  BudgetAllocated: number;
  COACode: string;
  COAName: string;
}

interface AlertPendingApproval {
  PRFID: number;
  PRFNo: string;
  Department: string;
  RequestDate: string;
  MaxLevel: number;
}

interface AlertsResponse {
  success: boolean;
  data?: {
    overBudgetPRFs: AlertOverBudgetPRF[];
    highUtilizationBudgets: AlertHighUtilizationBudget[];
    pendingApprovals: AlertPendingApproval[];
    totalAlerts: number;
  };
  message?: string;
}

interface BudgetSummaryRow {
  Category: string;
  ExpenseType: string;
  BudgetCount: number;
  TotalAllocated: number;
  TotalSpent: number;
  TotalRemaining: number;
  UtilizationPercentage: number;
}

interface BudgetSummaryResponse {
  success: boolean;
  data?: BudgetSummaryRow[];
  message?: string;
}

const StatusBadge = ({ status }: { status: string | null }) => {
  const text = (status || "").trim() || "No status";
  return (
    <span className={cn("inline-block whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium", STATUS_GROUP_BADGE[statusGroupOf(status)])}>
      {text}
    </span>
  );
};

const formatShortDate = (iso: string | null): string => {
  if (!iso) return "-";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
};

const formatDateTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "never";

const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0
  }).format(amount);
};

export default function Dashboard() {
  const navigate = useNavigate();
  const currentYear = new Date().getFullYear();
  const [dashboardMetrics, setDashboardMetrics] = useState<DashboardMetrics | null>(null);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState<boolean>(false);
  const [budgetSummary, setBudgetSummary] = useState<BudgetSummaryRow[]>([]);
  const [budgetSummaryLoading, setBudgetSummaryLoading] = useState<boolean>(false);
  const [budgetSummaryError, setBudgetSummaryError] = useState<string | null>(null);
  const [recentPRFs, setRecentPRFs] = useState<RecentPRFItem[]>([]);
  const [recentPRFsLoading, setRecentPRFsLoading] = useState<boolean>(false);
  const [recentPRFsError, setRecentPRFsError] = useState<string | null>(null);
  const [queueCounts, setQueueCounts] = useState<QueueCounts | null>(null);
  const [highUtilizationBudgets, setHighUtilizationBudgets] = useState<AlertHighUtilizationBudget[]>([]);
  const [overBudgetPRFs, setOverBudgetPRFs] = useState<AlertOverBudgetPRF[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<AlertPendingApproval[]>([]);
  const [alertsLoading, setAlertsLoading] = useState<boolean>(false);
  const [alertsError, setAlertsError] = useState<string | null>(null);

  const fetchRecentPRFs = useCallback(async () => {
    setRecentPRFsLoading(true);
    setRecentPRFsError(null);
    try {
      const response = await fetch("/api/reports/recent-status-changes?limit=5", {
        headers: authService.getAuthHeaders(),
      });
      const result: RecentPRFApiResponse = await response.json();
      if (!response.ok || !result.success || !Array.isArray(result.data)) {
        throw new Error(result.message || "Failed to fetch recent PRFs");
      }
      setRecentPRFs(result.data);
    } catch (error) {
      setRecentPRFs([]);
      setRecentPRFsError(error instanceof Error ? error.message : "Failed to fetch recent PRFs");
    } finally {
      setRecentPRFsLoading(false);
    }
  }, []);

  const fetchQueueCounts = useCallback(async () => {
    try {
      const response = await fetch("/api/pronto-queue", { headers: authService.getAuthHeaders() });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error("queue");
      setQueueCounts({ itAction: result.data.counts.itAction ?? 0, rejected: result.data.counts.rejected ?? 0 });
    } catch {
      setQueueCounts(null);
    }
  }, []);

  const fetchDashboardMetrics = useCallback(async () => {
    setDashboardLoading(true);
    setDashboardError(null);
    try {
      const result = await budgetService.getDashboardMetrics(currentYear);
      if (!result.success || !result.data) {
        throw new Error(result.message || "Failed to fetch dashboard metrics");
      }
      setDashboardMetrics(result.data);
    } catch (error) {
      setDashboardMetrics(null);
      setDashboardError(error instanceof Error ? error.message : "Failed to fetch dashboard metrics");
    } finally {
      setDashboardLoading(false);
    }
  }, [currentYear]);

  const fetchBudgetSummary = useCallback(async () => {
    setBudgetSummaryLoading(true);
    setBudgetSummaryError(null);
    try {
      const response = await fetch(`/api/reports/budget-summary?fiscalYear=${currentYear}`, {
        headers: authService.getAuthHeaders(),
      });
      const result: BudgetSummaryResponse = await response.json();
      if (!response.ok || !result.success || !Array.isArray(result.data)) {
        throw new Error(result.message || "Failed to fetch budget summary");
      }
      setBudgetSummary(result.data);
    } catch (error) {
      setBudgetSummary([]);
      setBudgetSummaryError(error instanceof Error ? error.message : "Failed to fetch budget summary");
    } finally {
      setBudgetSummaryLoading(false);
    }
  }, [currentYear]);

  const fetchAlerts = useCallback(async () => {
    setAlertsLoading(true);
    setAlertsError(null);
    try {
      const response = await fetch(`/api/reports/alerts?fiscalYear=${currentYear}`, {
        headers: authService.getAuthHeaders(),
      });
      const result: AlertsResponse = await response.json();
      if (!response.ok || !result.success || !result.data) {
        throw new Error(result.message || "Failed to fetch alerts");
      }
      setHighUtilizationBudgets(result.data.highUtilizationBudgets ?? []);
      setOverBudgetPRFs(result.data.overBudgetPRFs ?? []);
      setPendingApprovals(result.data.pendingApprovals ?? []);
    } catch (error) {
      setHighUtilizationBudgets([]);
      setOverBudgetPRFs([]);
      setPendingApprovals([]);
      setAlertsError(error instanceof Error ? error.message : "Failed to fetch alerts");
    } finally {
      setAlertsLoading(false);
    }
  }, [currentYear]);

  useEffect(() => {
    fetchRecentPRFs();
    fetchDashboardMetrics();
    fetchBudgetSummary();
    fetchAlerts();
    fetchQueueCounts();
  }, [fetchRecentPRFs, fetchDashboardMetrics, fetchBudgetSummary, fetchAlerts, fetchQueueCounts]);

  const openStatusGroup = (group: StatusGroup) => navigate(`/prf?statusGroup=${group}&year=${currentYear}`);
  const overBudgetLines = highUtilizationBudgets.filter((b) => Number(b.UtilizationPercentage) >= 100).length;
  const sync = dashboardMetrics?.prontoSync;

  const metrics = [
    {
      title: "Budget Utilization",
      value: dashboardMetrics ? `${Math.round(Number(dashboardMetrics.budget.overallUtilization))}%` : "—",
      change: dashboardMetrics
        ? `Remaining ${formatCurrency(Number(dashboardMetrics.budget.totalRemaining))}${overBudgetLines > 0 ? ` · ${overBudgetLines} line${overBudgetLines === 1 ? "" : "s"} over budget` : ""}`
        : "Awaiting data",
      changeType: (overBudgetLines > 0 ? "negative" as const : "neutral" as const),
      icon: TrendingUp,
      onClick: () => navigate("/budget"),
    },
    {
      title: "Immediate Action (Pronto)",
      value: queueCounts ? `${queueCounts.itAction} needs IT` : "—",
      change: queueCounts ? `${queueCounts.rejected} rejected` : "Not available",
      changeType: ((queueCounts?.rejected ?? 0) > 0 ? "negative" as const : "neutral" as const),
      icon: ListChecks,
      onClick: () => navigate("/immediate-action"),
    }
  ];

  return (
    <div className="merdeka-dashboard merdeka-overview space-y-6" aria-busy={dashboardLoading}>
      <nav className="merdeka-breadcrumb" aria-label="Breadcrumb"><span aria-current="page">Dashboard</span></nav>
      {/* Page Header */}
      <div className="merdeka-overview-heading">
        <h1 className="text-3xl font-bold text-foreground">Dashboard</h1>
        <p className="text-muted-foreground">
          Monitor your purchase orders and budget utilization
        </p>
        {sync && (
          <p className={cn("text-xs", sync.lastExitCode && sync.lastExitCode !== 0 ? "text-destructive" : "text-muted-foreground")}>
            Last Pronto sync: {formatDateTime(sync.lastFinishedAt)}
            {sync.lastExitCode && sync.lastExitCode !== 0 ? " (failed; data is from the last successful sync)" : ""}
          </p>
        )}
        <Button variant="outline" className="merdeka-dashboard-refresh" disabled={dashboardLoading || budgetSummaryLoading || recentPRFsLoading || alertsLoading} onClick={() => { void fetchDashboardMetrics(); void fetchBudgetSummary(); void fetchRecentPRFs(); void fetchAlerts(); void fetchQueueCounts(); }}><RefreshCw className={cn("h-4 w-4", dashboardLoading && "animate-spin")} />Refresh dashboard</Button>
        {dashboardError && (
          <p role="alert" className="text-sm text-destructive mt-2">{dashboardError}</p>
        )}
      </div>

      {/* PRF status pipeline */}
      <StatusPipeline year={currentYear} groups={dashboardMetrics?.prfs.statusGroups ?? null} onOpen={openStatusGroup} />

      {/* Metrics Cards */}
      <div className="merdeka-summary-grid grid grid-cols-1 md:grid-cols-2 gap-6">
        {metrics.map(({ onClick, ...metric }, index) => (
          <button key={metric.title} type="button" onClick={onClick} className="rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <MetricCard {...metric} className={cn("h-full transition-colors hover:bg-muted/30", `merdeka-tone-${["violet", "amber"][index]}`)} />
          </button>
        ))}
      </div>

      {/* Main Content Grid */}
      <div className="merdeka-dashboard-panels grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Budget Utilization */}
        <Card className="dashboard-card merdeka-dashboard-utilization">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <DollarSign className="h-5 w-5 text-primary" />
              Budget Utilization by Budget Line
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {dashboardMetrics && !dashboardLoading && (
              <div className="merdeka-budget-total">
                <div><p className="text-xs text-muted-foreground">Total available budget · FY {currentYear}</p><p className="merdeka-budget-total-value">{formatCurrency(dashboardMetrics.budget.totalBudget)}</p><p className="text-xs text-muted-foreground">Spent {formatCurrency(dashboardMetrics.budget.totalSpent)}</p></div>
                <div className="merdeka-utilization-ring" role="img" aria-label={`Overall budget utilization ${Math.round(dashboardMetrics.budget.overallUtilization)} percent`} style={{ background: `conic-gradient(var(--mdka-blue-600) ${Math.max(0, Math.min(dashboardMetrics.budget.overallUtilization, 100))}%, var(--mdka-gray-100) 0)` }}><span>{Math.round(dashboardMetrics.budget.overallUtilization)}<small>%</small></span></div>
              </div>
            )}
            {budgetSummaryLoading ? (
              <p className="text-sm text-muted-foreground">Loading budget utilization...</p>
            ) : budgetSummaryError ? (
              <p className="text-sm text-destructive">{budgetSummaryError}</p>
            ) : budgetSummary.length > 0 ? (
              budgetSummary.map((row) => (
              <div key={`${row.ExpenseType}-${row.Category}`} className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="font-medium">{row.Category || row.ExpenseType || "Uncategorized"}</span>
                  <span className="text-muted-foreground">{Math.round(Number(row.UtilizationPercentage))}%</span>
                </div>
                <Progress 
                  aria-label={`${row.Category || row.ExpenseType} utilization ${Math.round(Number(row.UtilizationPercentage))} percent`}
                  value={Math.max(0, Math.min(100, Number(row.UtilizationPercentage)))}
                  className="h-2"
                />
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>Remaining: {formatCurrency(Math.max(Number(row.TotalRemaining), 0))}</span>
                  <span>Total: {formatCurrency(Number(row.TotalAllocated))}</span>
                </div>
              </div>
              ))
            ) : (dashboardMetrics?.expenseBreakdown.length ?? 0) > 0 ? (
              dashboardMetrics!.expenseBreakdown.map((category) => (
              <div key={category.expenseType} className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="font-medium">{category.expenseType}</span>
                  <span className="text-muted-foreground">{Math.round(Number(category.utilization))}%</span>
                </div>
                <Progress 
                  aria-label={`${category.expenseType} utilization ${Math.round(Number(category.utilization))} percent`}
                  value={Math.max(0, Math.min(100, Number(category.utilization)))}
                  className="h-2"
                />
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>Remaining: {formatCurrency(Math.max(Number(category.totalAllocated) - Number(category.totalSpent), 0))}</span>
                  <span>Total: {formatCurrency(Number(category.totalAllocated))}</span>
                </div>
              </div>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">No budget utilization data available.</p>
            )}
          </CardContent>
        </Card>

        {/* Recent PRFs */}
        <Card className="dashboard-card merdeka-recent-panel">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-primary" />
              Recent PRFs
            </CardTitle>
            <p className="text-xs text-muted-foreground">Latest status changes, as synced from Pronto</p>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {recentPRFsLoading ? (
                <p className="text-sm text-muted-foreground">Loading recent PRFs...</p>
              ) : recentPRFsError ? (
                <p className="text-sm text-destructive">{recentPRFsError}</p>
              ) : recentPRFs.length === 0 ? (
                <p className="text-sm text-muted-foreground">No recent PRFs available.</p>
              ) : (
                recentPRFs.map((prf) => (
                  <button
                    key={prf.prfId}
                    type="button"
                    onClick={() => prf.prfNo && navigate(`/prf?search=${encodeURIComponent(prf.prfNo)}`)}
                    className="merdeka-recent-row flex w-full items-center justify-between gap-3 rounded-lg border border-border p-3 text-left hover:bg-muted/40"
                  >
                    <div className="min-w-0 space-y-1">
                      <p className="font-medium text-sm">{prf.prfNo || `PRF ${prf.prfId}`}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {prf.submitBy || "-"} · changed {formatShortDate(prf.statusChangedAt)}
                        {prf.nextActionBy.length > 0 ? ` · next: ${prf.nextActionBy.slice(0, 2).join(", ")}${prf.nextActionBy.length > 2 ? ` +${prf.nextActionBy.length - 2}` : ""}` : ""}
                      </p>
                    </div>
                    <div className="shrink-0 space-y-1 text-right">
                      <p className="font-medium text-sm">{prf.amount === null ? "-" : formatCurrency(prf.amount)}</p>
                      <StatusBadge status={prf.status} />
                    </div>
                  </button>
                ))
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Alerts Section */}
      <Card className="dashboard-card merdeka-alerts-panel border-warning/20 bg-warning/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-warning">
            <AlertTriangle className="h-5 w-5" />
            Budget Alerts
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {alertsLoading ? (
              <p className="text-sm text-muted-foreground">Loading alerts...</p>
            ) : alertsError ? (
              <p className="text-sm text-destructive">{alertsError}</p>
            ) : (
              <>
                {highUtilizationBudgets.slice(0, 2).map((alert) => (
                  <button
                    key={`hu-${alert.BudgetID}`}
                    type="button"
                    onClick={() => navigate("/budget")}
                    className={cn(
                      "w-full text-left flex items-center gap-3 p-3 bg-warning/10 border border-warning/20 rounded-lg",
                      "hover:bg-warning/15 transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warning focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    )}
                  >
                    <AlertTriangle className="h-4 w-4 text-warning flex-shrink-0" />
                    <div>
                      <p className="font-medium text-sm">{alert.COAName} {Number(alert.UtilizationPercentage) >= 100 ? "over budget" : "near limit"}</p>
                      <p className="text-xs text-muted-foreground">
                        {Math.round(Number(alert.UtilizationPercentage))}% utilized - Remaining {formatCurrency(Math.max(Number(alert.AllocatedAmount) - Number(alert.UtilizedAmount), 0))}
                      </p>
                    </div>
                  </button>
                ))}
                {overBudgetPRFs.slice(0, 2).map((alert) => (
                  <button
                    key={`ob-${alert.PRFID}`}
                    type="button"
                    onClick={() => navigate("/budget")}
                    className={cn(
                      "w-full text-left flex items-center gap-3 p-3 bg-destructive/10 border border-destructive/20 rounded-lg",
                      "hover:bg-destructive/15 transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    )}
                  >
                    <AlertTriangle className="h-4 w-4 text-destructive flex-shrink-0" />
                    <div>
                      <p className="font-medium text-sm">{alert.PRFNo} exceeds budget</p>
                      <p className="text-xs text-muted-foreground">
                        PRF {formatCurrency(Number(alert.Amount))} vs budget {formatCurrency(Number(alert.BudgetAllocated))}
                      </p>
                    </div>
                  </button>
                ))}
                {pendingApprovals.slice(0, 2).map((alert) => (
                  <button
                    key={`pa-${alert.PRFID}`}
                    type="button"
                    onClick={() => navigate("/prf")}
                    className={cn(
                      "w-full text-left flex items-center gap-3 p-3 bg-primary/10 border border-primary/20 rounded-lg",
                      "hover:bg-primary/15 transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    )}
                  >
                    <Clock className="h-4 w-4 text-primary flex-shrink-0" />
                    <div>
                      <p className="font-medium text-sm">{alert.PRFNo} pending approval</p>
                      <p className="text-xs text-muted-foreground">
                        {alert.Department} • level {alert.MaxLevel}
                      </p>
                    </div>
                  </button>
                ))}
                {highUtilizationBudgets.length === 0 && overBudgetPRFs.length === 0 && pendingApprovals.length === 0 && (
                  <p className="text-sm text-muted-foreground">No active budget alerts.</p>
                )}
              </>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
