import express from 'express';
import { asyncHandler } from '../middleware/errorHandler';
import { authenticateToken, requireContentManager } from '../middleware/auth';
import { STATUS_GROUPS, StatusGroup, statusGroupSql } from '../utils/prfStatusGroups';
import { PRFModel } from '../models/PRF';

const router = express.Router();
const allocatedAmountToIdrExpr = `
  CAST(
    b.AllocatedAmount *
    CASE
      WHEN COALESCE(b.CurrencyCode, 'IDR') = 'USD' THEN COALESCE(NULLIF(b.ExchangeRateToIDR, 0), 1)
      ELSE 1
    END
    AS DECIMAL(18,2)
  )
`;
const prfFiscalYearExpr = `COALESCE(p.BudgetYear, YEAR(p.RequestDate))`;
const prfItemFiscalYearExpr = `COALESCE(pi.BudgetYear, p.BudgetYear, YEAR(p.RequestDate))`;
const prfItemResolvedCoaExpr = `coa_map.COAID`;
const prfItemAmountExpr = `CAST(COALESCE(pi.Quantity, 0) * COALESCE(pi.UnitPrice, 0) AS DECIMAL(18,2))`;
const prfItemToCoaJoinExpr = `
  NULLIF(LTRIM(RTRIM(pi.PurchaseCostCode)), '') IS NOT NULL
  AND UPPER(LTRIM(RTRIM(pi.PurchaseCostCode))) = UPPER(LTRIM(RTRIM(coa_map.COACode)))
`;
const nonCancelledSpendExpr = `
  LOWER(LTRIM(RTRIM(COALESCE(p.Status, '')))) NOT LIKE '%cancel%'
  AND LOWER(LTRIM(RTRIM(COALESCE(pi.Status, '')))) NOT LIKE '%cancel%'
`;

router.get('/audit-log', authenticateToken, requireContentManager, asyncHandler(async (req, res) => {
  const pageRaw = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
  const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 50;
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 && limitRaw <= 200 ? limitRaw : 50;
  const offset = (page - 1) * limit;

  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
  const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';

  const where: string[] = [
    `a.TableName = 'PRF'`,
    `a.Action = 'UPDATE'`,
    `a.NewValues LIKE '%"source":"pronto"%'`
  ];
  const params: Record<string, unknown> = { Offset: offset, Limit: limit };

  if (search) {
    where.push(`p.PRFNo LIKE @Search`);
    params.Search = `%${search}%`;
  }
  if (dateFrom) {
    where.push(`a.ChangedAt >= @DateFrom`);
    params.DateFrom = dateFrom;
  }
  if (dateTo) {
    where.push(`a.ChangedAt <= @DateTo`);
    params.DateTo = dateTo;
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const { executeQuery } = await import('../config/database');

  type AuditLogRow = {
    AuditID: number;
    TableName: string;
    RecordID: number;
    Action: string;
    ChangedAt: Date;
    ChangedByName: string | null;
    PRFNo: string | null;
    OldValues: string | null;
    NewValues: string | null;
  };

  const query = `
    SELECT
      a.AuditID,
      a.TableName,
      a.RecordID,
      a.Action,
      a.ChangedAt,
      a.OldValues,
      a.NewValues,
      p.PRFNo,
      u.FirstName + ' ' + u.LastName AS ChangedByName
    FROM AuditLog a
    LEFT JOIN PRF p ON a.RecordID = p.PRFID
    LEFT JOIN Users u ON a.ChangedBy = u.UserID
    ${whereClause}
    ORDER BY a.ChangedAt DESC
    OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
  `;

  const countQuery = `
    SELECT COUNT(1) AS Total
    FROM AuditLog a
    LEFT JOIN PRF p ON a.RecordID = p.PRFID
    ${whereClause}
  `;

  const countParams = { ...params };
  delete countParams.Offset;
  delete countParams.Limit;

  const [rowsResult, countResult] = await Promise.all([
    executeQuery<AuditLogRow>(query, params),
    executeQuery<{ Total: number }>(countQuery, countParams)
  ]);

  const total = countResult.recordset[0]?.Total ?? 0;
  return res.json({
    success: true,
    data: rowsResult.recordset,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    }
  });
}));

/**
 * @route   GET /api/reports/dashboard
 * @desc    Get dashboard metrics (budget totals, utilization, PRF counts)
 * @access  Private
 */
router.get('/dashboard', asyncHandler(async (req, res) => {
  const { fiscalYear = new Date().getFullYear(), department } = req.query;
  
  try {
    const { executeQuery } = await import('../config/database');
    
    let whereClause = 'WHERE b.FiscalYear = @FiscalYear';
    const params: Record<string, unknown> = { FiscalYear: fiscalYear };
    
    if (department && department !== 'all') {
      whereClause += ' AND coa.Department = @Department';
      params.Department = department;
    }
    
    const budgetQuery = `
      WITH AnnualBudgetByCoa AS (
        SELECT
          b.COAID,
          SUM(${allocatedAmountToIdrExpr}) as AnnualAllocated
        FROM Budget b
        INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
        ${whereClause}
        GROUP BY b.COAID
      ),
      CarryForwardByCoa AS (
        SELECT
          cf.COAID,
          SUM(
            CAST(
              cf.CarryForwardAmount *
              CASE
                WHEN COALESCE(cf.CurrencyCode, 'IDR') = 'USD' THEN COALESCE(NULLIF(cf.ExchangeRateToIDR, 0), 1)
                ELSE 1
              END
              AS DECIMAL(18,2)
            )
          ) as CarryForwardAllocated
        FROM BudgetCarryForward cf
        INNER JOIN ChartOfAccounts coa ON cf.COAID = coa.COAID
        WHERE cf.TargetFiscalYear = @FiscalYear
        ${department && department !== 'all' ? 'AND coa.Department = @Department' : ''}
        GROUP BY cf.COAID
      ),
      BudgetByCoa AS (
        SELECT
          COALESCE(ab.COAID, cf.COAID) AS COAID,
          COALESCE(ab.AnnualAllocated, 0) + COALESCE(cf.CarryForwardAllocated, 0) AS TotalAllocated
        FROM AnnualBudgetByCoa ab
        FULL OUTER JOIN CarryForwardByCoa cf ON ab.COAID = cf.COAID
      ),
      PRFByCoa AS (
        SELECT
          ${prfItemResolvedCoaExpr} as COAID,
          SUM(${prfItemAmountExpr}) as TotalSpent
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr}
          AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      )
      SELECT
        SUM(bb.TotalAllocated) as TotalBudget,
        SUM(COALESCE(pb.TotalSpent, 0)) as TotalSpent,
        SUM(bb.TotalAllocated) - SUM(COALESCE(pb.TotalSpent, 0)) as TotalRemaining,
        COUNT(CASE WHEN bb.TotalAllocated > 0 THEN 1 END) as TotalBudgetItems,
        COUNT(CASE WHEN COALESCE(pb.TotalSpent, 0) > bb.TotalAllocated THEN 1 END) as OverBudgetCount,
        CASE
          WHEN SUM(bb.TotalAllocated) > 0
          THEN ROUND((SUM(COALESCE(pb.TotalSpent, 0)) * 100.0 / SUM(bb.TotalAllocated)), 2)
          ELSE 0
        END as OverallUtilization
      FROM BudgetByCoa bb
      LEFT JOIN PRFByCoa pb ON bb.COAID = pb.COAID
    `;
    
    // Get PRF metrics
    // PRF counts by status group. The year is the submit year, the same rule as the PRF Monitoring
    // year filter, so a pipeline number and the filtered list it opens always agree.
    const prfQuery = `
      SELECT ${statusGroupSql('p.Status')} AS StatusGroup, COUNT(*) AS N
      FROM PRF p
      WHERE YEAR(COALESCE(p.DateSubmit, p.RequestDate)) = @FiscalYear
      GROUP BY ${statusGroupSql('p.Status')}
    `;
    const syncQuery = `
      SELECT TOP 1 ProntoSyncLastRunFinishedAt, ProntoSyncLastRunExitCode, ProntoSyncLastRunError
      FROM dbo.AppSettings ORDER BY SettingsID
    `;

    // Get CAPEX/OPEX breakdown
    const expenseTypeQuery = `
      WITH AnnualBudgetByCoa AS (
        SELECT
          b.COAID,
          coa.ExpenseType,
          SUM(${allocatedAmountToIdrExpr}) as AnnualAllocated
        FROM Budget b
        INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
        ${whereClause}
        GROUP BY b.COAID, coa.ExpenseType
      ),
      CarryForwardByCoa AS (
        SELECT
          cf.COAID,
          coa.ExpenseType,
          SUM(
            CAST(
              cf.CarryForwardAmount *
              CASE
                WHEN COALESCE(cf.CurrencyCode, 'IDR') = 'USD' THEN COALESCE(NULLIF(cf.ExchangeRateToIDR, 0), 1)
                ELSE 1
              END
              AS DECIMAL(18,2)
            )
          ) as CarryForwardAllocated
        FROM BudgetCarryForward cf
        INNER JOIN ChartOfAccounts coa ON cf.COAID = coa.COAID
        WHERE cf.TargetFiscalYear = @FiscalYear
        ${department && department !== 'all' ? 'AND coa.Department = @Department' : ''}
        GROUP BY cf.COAID, coa.ExpenseType
      ),
      BudgetByCoa AS (
        SELECT
          COALESCE(ab.COAID, cf.COAID) AS COAID,
          COALESCE(ab.ExpenseType, cf.ExpenseType) AS ExpenseType,
          COALESCE(ab.AnnualAllocated, 0) + COALESCE(cf.CarryForwardAllocated, 0) AS TotalAllocated
        FROM AnnualBudgetByCoa ab
        FULL OUTER JOIN CarryForwardByCoa cf ON ab.COAID = cf.COAID
      ),
      PRFByCoa AS (
        SELECT
          ${prfItemResolvedCoaExpr} as COAID,
          SUM(${prfItemAmountExpr}) as TotalSpent
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr}
          AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      )
      SELECT
        bb.ExpenseType,
        SUM(bb.TotalAllocated) as TotalAllocated,
        SUM(COALESCE(pb.TotalSpent, 0)) as TotalSpent,
        COUNT(bb.COAID) as BudgetCount
      FROM BudgetByCoa bb
      LEFT JOIN PRFByCoa pb ON bb.COAID = pb.COAID
      GROUP BY bb.ExpenseType
    `;
    
    const [budgetResult, prfResult, expenseTypeResult, syncResult] = await Promise.all([
      executeQuery(budgetQuery, params),
      executeQuery<{ StatusGroup: StatusGroup; N: number }>(prfQuery, params),
      executeQuery(expenseTypeQuery, params),
      executeQuery<{ ProntoSyncLastRunFinishedAt: Date | null; ProntoSyncLastRunExitCode: number | null; ProntoSyncLastRunError: string | null }>(syncQuery)
    ]);
    
    const budgetMetrics = (budgetResult.recordset?.[0] || {}) as Record<string, unknown>;
    const statusGroups = Object.fromEntries(STATUS_GROUPS.map((g) => [g, 0])) as Record<StatusGroup, number>;
    for (const row of prfResult.recordset || []) {
      if (row.StatusGroup in statusGroups) statusGroups[row.StatusGroup] = Number(row.N) || 0;
    }
    const totalPRFs = STATUS_GROUPS.reduce((sum, g) => sum + statusGroups[g], 0);
    const sync = syncResult.recordset?.[0];
    const expenseBreakdown = (expenseTypeResult.recordset || []) as Record<string, unknown>[];
    
    res.json({
      success: true,
      message: 'Dashboard metrics retrieved successfully',
      data: {
        fiscalYear: parseInt(fiscalYear as string),
        budget: {
          totalBudget: budgetMetrics['TotalBudget'] || 0,
          totalSpent: budgetMetrics['TotalSpent'] || 0,
          totalRemaining: budgetMetrics['TotalRemaining'] || 0,
          overallUtilization: budgetMetrics['OverallUtilization'] || 0,
          totalBudgetItems: budgetMetrics['TotalBudgetItems'] || 0,
          overBudgetCount: budgetMetrics['OverBudgetCount'] || 0
        },
        prfs: {
          totalPRFs,
          approvedPRFs: statusGroups.approved + statusGroups.on_order + statusGroups.completed,
          pendingPRFs: statusGroups.waiting_approval,
          rejectedPRFs: statusGroups.cancelled,
          statusGroups
        },
        prontoSync: {
          lastFinishedAt: sync?.ProntoSyncLastRunFinishedAt ? new Date(sync.ProntoSyncLastRunFinishedAt).toISOString() : null,
          lastExitCode: sync?.ProntoSyncLastRunExitCode ?? null,
          lastError: sync?.ProntoSyncLastRunError ?? null
        },
        expenseBreakdown: expenseBreakdown.map((item: Record<string, unknown>) => ({
          expenseType: item['ExpenseType'],
          totalAllocated: item['TotalAllocated'] || 0,
          totalSpent: item['TotalSpent'] || 0,
          budgetCount: item['BudgetCount'] || 0,
          utilization: item['TotalAllocated'] && Number(item['TotalAllocated']) > 0 
            ? Math.round((Number(item['TotalSpent']) / Number(item['TotalAllocated'])) * 100 * 100) / 100 
            : 0
        }))
      }
    });
  } catch (error) {
    console.error('Error getting dashboard metrics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get dashboard metrics',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}));

/**
 * @route   GET /api/reports/recent-status-changes
 * @desc    PRFs whose status changed most recently (dashboard "Recent PRFs")
 * @access  Private
 */
router.get('/recent-status-changes', authenticateToken, asyncHandler(async (req, res) => {
  const { executeQuery } = await import('../config/database');
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '5'), 10) || 5, 1), 20);
  const result = await executeQuery<{
    PRFID: number; PRFNo: string | null; Status: string | null; StatusChangedAt: Date | null; SubmitBy: string | null;
    RequestedAmount: number | null; CurrencyCode: string | null; PurchaseCostCode: string | null; DateSubmit: Date | null;
  }>(
    `SELECT TOP (@Limit) p.PRFID, p.PRFNo, p.Status, p.StatusChangedAt, p.SubmitBy, p.RequestedAmount, p.CurrencyCode,
            p.PurchaseCostCode, p.DateSubmit
       FROM PRF p
      WHERE p.StatusChangedAt IS NOT NULL
      ORDER BY p.StatusChangedAt DESC, p.PRFID DESC`,
    { Limit: limit }
  );
  const rows = result.recordset || [];
  const pending = await PRFModel.getPendingApprovers(rows.map((r) => r.PRFID));
  res.json({
    success: true,
    data: rows.map((r) => ({
      prfId: r.PRFID,
      prfNo: r.PRFNo,
      status: r.Status,
      statusChangedAt: r.StatusChangedAt ? new Date(r.StatusChangedAt).toISOString() : null,
      submitBy: r.SubmitBy,
      amount: r.RequestedAmount === null ? null : Number(r.RequestedAmount),
      currency: r.CurrencyCode,
      costCode: r.PurchaseCostCode,
      dateSubmit: r.DateSubmit ? new Date(r.DateSubmit).toISOString() : null,
      nextActionBy: pending.get(r.PRFID) ?? [],
    })),
  });
}));

/**
 * @route   GET /api/reports/budget-summary
 * @desc    Get budget vs PRF totals per category
 * @access  Private
 */
router.get('/budget-summary', asyncHandler(async (req, res) => {
  const { fiscalYear = new Date().getFullYear(), department, expenseType } = req.query;
  try {
    const { executeQuery } = await import('../config/database');
    const summaryLabelExpr = `COALESCE(NULLIF(LTRIM(RTRIM(coa.COAName)), ''), NULLIF(LTRIM(RTRIM(coa.Category)), ''), coa.COACode)`;
    let whereClause = 'WHERE b.FiscalYear = @FiscalYear AND b.AllocatedAmount > 0 AND coa.IsActive = 1';
    const params: Record<string, unknown> = { FiscalYear: fiscalYear };
    if (department && department !== 'all') {
      whereClause += ' AND coa.Department = @Department';
      params.Department = department;
    }
    if (expenseType && (expenseType === 'CAPEX' || expenseType === 'OPEX')) {
      whereClause += ' AND coa.ExpenseType = @ExpenseType';
      params.ExpenseType = expenseType;
    }
    const query = `
      WITH BudgetTotals AS (
        SELECT b.COAID, SUM(${allocatedAmountToIdrExpr}) AS TotalAllocated
        FROM Budget b
        INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
        ${whereClause}
        GROUP BY b.COAID
      ), PRFTotals AS (
        SELECT ${prfItemResolvedCoaExpr} AS COAID, SUM(${prfItemAmountExpr}) AS TotalSpent
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr} AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      )
      SELECT ${summaryLabelExpr} AS Category, coa.ExpenseType, COUNT(DISTINCT bt.COAID) AS BudgetCount,
             SUM(bt.TotalAllocated) AS TotalAllocated,
             SUM(COALESCE(pt.TotalSpent, 0)) AS TotalSpent,
             SUM(bt.TotalAllocated) - SUM(COALESCE(pt.TotalSpent, 0)) AS TotalRemaining,
             CASE WHEN SUM(bt.TotalAllocated) > 0 THEN ROUND((SUM(COALESCE(pt.TotalSpent, 0)) * 100.0 / SUM(bt.TotalAllocated)), 2) ELSE 0 END AS UtilizationPercentage
      FROM BudgetTotals bt
      INNER JOIN ChartOfAccounts coa ON bt.COAID = coa.COAID
      LEFT JOIN PRFTotals pt ON bt.COAID = pt.COAID
      GROUP BY ${summaryLabelExpr}, coa.ExpenseType
      ORDER BY coa.ExpenseType, ${summaryLabelExpr}
    `;
    interface BudgetSummaryRow {
      Category: string;
      ExpenseType: string;
      BudgetCount: number;
      TotalAllocated: number;
      TotalSpent: number;
      TotalRemaining: number;
      UtilizationPercentage: number;
    }
    const result = await executeQuery<BudgetSummaryRow>(query, params);
    res.json({
      success: true,
      message: 'Budget summary retrieved successfully',
      data: result.recordset
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to get budget summary data',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}));

/**
 * @route   GET /api/reports/unallocated-budgets
 * @desc    Get non-defined allocation budgets and non-IT departments
 * @access  Private
 */
router.get('/unallocated-budgets', asyncHandler(async (req, res) => {
  const { fiscalYear = new Date().getFullYear() } = req.query;
  
  try {
    const { executeQuery } = await import('../config/database');
    
    // Get budgets with zero allocation or non-IT departments
    const unallocatedQuery = `
      SELECT 
        b.BudgetID,
        coa.COACode,
        coa.COAName,
        coa.Category,
        coa.Department,
        ${allocatedAmountToIdrExpr} as AllocatedAmount,
        b.FiscalYear,
        COALESCE(prf_spent.TotalSpent, 0) as TotalSpent,
        CASE 
          WHEN b.AllocatedAmount = 0 THEN 'Zero Allocation'
          WHEN coa.Department NOT LIKE '%IT%' AND coa.Department NOT LIKE '%Information Technology%' THEN 'Non-IT Department'
          ELSE 'Other'
        END as ReasonType
      FROM Budget b
      INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
      LEFT JOIN (
        SELECT 
          ${prfItemResolvedCoaExpr} as COAID,
          SUM(${prfItemAmountExpr}) as TotalSpent
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr}
          AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      ) prf_spent ON b.COAID = prf_spent.COAID
      WHERE b.FiscalYear = @FiscalYear
        AND (
          b.AllocatedAmount = 0 
          OR (coa.Department NOT LIKE '%IT%' AND coa.Department NOT LIKE '%Information Technology%')
        )
      ORDER BY 
        CASE 
          WHEN b.AllocatedAmount = 0 THEN 1
          ELSE 2
        END,
        coa.Department,
        coa.COAName
    `;
    
    // Get summary statistics
    const summaryQuery = `
      SELECT 
        COUNT(CASE WHEN b.AllocatedAmount = 0 THEN 1 END) as ZeroAllocationCount,
        COUNT(CASE WHEN coa.Department NOT LIKE '%IT%' AND coa.Department NOT LIKE '%Information Technology%' AND b.AllocatedAmount > 0 THEN 1 END) as NonITCount,
        SUM(CASE WHEN b.AllocatedAmount = 0 THEN COALESCE(prf_spent.TotalSpent, 0) ELSE 0 END) as ZeroAllocationSpent,
        SUM(CASE WHEN coa.Department NOT LIKE '%IT%' AND coa.Department NOT LIKE '%Information Technology%' THEN ${allocatedAmountToIdrExpr} ELSE 0 END) as NonITBudget,
        SUM(CASE WHEN coa.Department NOT LIKE '%IT%' AND coa.Department NOT LIKE '%Information Technology%' THEN COALESCE(prf_spent.TotalSpent, 0) ELSE 0 END) as NonITSpent
      FROM Budget b
      INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
      LEFT JOIN (
        SELECT 
          ${prfItemResolvedCoaExpr} as COAID,
          SUM(${prfItemAmountExpr}) as TotalSpent
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr}
          AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      ) prf_spent ON b.COAID = prf_spent.COAID
      WHERE b.FiscalYear = @FiscalYear
        AND (
          b.AllocatedAmount = 0 
          OR (coa.Department NOT LIKE '%IT%' AND coa.Department NOT LIKE '%Information Technology%')
        )
    `;
    
    const params = { FiscalYear: fiscalYear };
    
    const [unallocatedResult, summaryResult] = await Promise.all([
      executeQuery(unallocatedQuery, params),
      executeQuery(summaryQuery, params)
    ]);
    
    const unallocatedBudgets = (unallocatedResult.recordset || []) as Record<string, unknown>[];
    const summary = (summaryResult.recordset?.[0] || {}) as Record<string, unknown>;
    
    res.json({
      success: true,
      message: 'Unallocated budgets retrieved successfully',
      data: {
        fiscalYear: parseInt(fiscalYear as string),
        budgets: unallocatedBudgets.map((item: Record<string, unknown>) => ({
          budgetId: item['BudgetID'],
          purchaseCostCode: item['PurchaseCostCode'],
          coaCode: item['COACode'],
          coaName: item['COAName'],
          category: item['Category'],
          department: item['Department'],
          expenseType: item['ExpenseType'],
          allocatedAmount: item['AllocatedAmount'] || 0,
          totalSpent: item['TotalSpent'] || 0,
          reasonType: item['ReasonType']
        })),
        summary: {
          zeroAllocationCount: (summary as Record<string, unknown>)['ZeroAllocationCount'] || 0,
          nonITCount: (summary as Record<string, unknown>)['NonITCount'] || 0,
          zeroAllocationSpent: (summary as Record<string, unknown>)['ZeroAllocationSpent'] || 0,
          nonITBudget: (summary as Record<string, unknown>)['NonITBudget'] || 0,
          nonITSpent: (summary as Record<string, unknown>)['NonITSpent'] || 0,
          totalItems: unallocatedBudgets.length
        }
      }
    });
  } catch (error) {
    console.error('Error getting unallocated budgets:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get unallocated budgets',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}));

/**
 * @route   GET /api/reports/prf-trend
 * @desc    Get PRF submission and approval trends
 * @access  Private
 */
router.get('/prf-trend', asyncHandler(async (req, res) => {
  const { year = new Date().getFullYear(), period = 'monthly', department } = req.query;
  try {
    const { executeQuery } = await import('../config/database');
    const isMonthly = !period || period === 'monthly';
    const periodExpr = isMonthly ? 'MONTH(RequestDate)' : 'DATEPART(QUARTER, RequestDate)';
    let whereClause = 'WHERE YEAR(RequestDate) = @Year';
    const params: Record<string, unknown> = { Year: year };
    if (department && department !== 'all') {
      whereClause += ' AND Department = @Department';
      params.Department = department;
    }
    const query = `
      SELECT ${periodExpr} AS Period,
             COUNT(*) AS TotalPRFs,
             COUNT(CASE WHEN Status IN ('Approved','Completed') THEN 1 END) AS ApprovedPRFs,
             SUM(RequestedAmount) AS TotalRequested,
             SUM(COALESCE(ApprovedAmount, 0)) AS TotalApproved
      FROM PRF
      ${whereClause}
      GROUP BY ${periodExpr}
      ORDER BY ${periodExpr}
    `;
    interface TrendRow {
      Period: number;
      TotalPRFs: number;
      ApprovedPRFs: number;
      TotalRequested: number;
      TotalApproved: number;
    }
    const result = await executeQuery<TrendRow>(query, params);
    res.json({
      success: true,
      message: 'PRF trend retrieved successfully',
      data: {
        period: isMonthly ? 'monthly' : 'quarterly',
        year: parseInt(String(year)),
        trends: result.recordset
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to get PRF trend data',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}));

/**
 * @route   GET /api/reports/utilization
 * @desc    Get utilization data for dashboard charts
 * @access  Private
 */
router.get('/utilization', asyncHandler(async (req, res) => {
  const { fiscalYear = new Date().getFullYear() } = req.query;
  
  try {
    const { executeQuery } = await import('../config/database');
    
    const query = `
      WITH BudgetByCoa AS (
        SELECT
          b.COAID,
          coa.Category,
          coa.ExpenseType,
          SUM(${allocatedAmountToIdrExpr}) as TotalAllocated
        FROM Budget b
        INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
        WHERE b.FiscalYear = @FiscalYear
          AND b.AllocatedAmount > 0
        GROUP BY b.COAID, coa.Category, coa.ExpenseType
      ),
      PRFByCoa AS (
        SELECT
          ${prfItemResolvedCoaExpr} as COAID,
          SUM(${prfItemAmountExpr}) as TotalSpent
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr}
          AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      )
      SELECT
        bb.Category as category,
        bb.ExpenseType as expenseType,
        SUM(bb.TotalAllocated) as totalAllocated,
        SUM(COALESCE(pb.TotalSpent, 0)) as totalSpent,
        COUNT(bb.COAID) as budgetCount,
        CASE
          WHEN SUM(bb.TotalAllocated) > 0
          THEN ROUND((SUM(COALESCE(pb.TotalSpent, 0)) * 100.0 / SUM(bb.TotalAllocated)), 2)
          ELSE 0
        END as utilizationPercentage
      FROM BudgetByCoa bb
      LEFT JOIN PRFByCoa pb ON bb.COAID = pb.COAID
      GROUP BY bb.Category, bb.ExpenseType
      ORDER BY bb.ExpenseType, bb.Category
    `;
    
    const result = await executeQuery(query, { FiscalYear: fiscalYear });
    
    res.json({
      success: true,
      message: 'Utilization data retrieved successfully',
      data: result.recordset
    });
  } catch (error) {
    console.error('Error getting utilization data:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get utilization data',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}));

/**
 * @route   GET /api/reports/budget-utilization
 * @desc    Get budget utilization by category and expense type
 * @access  Private
 */
router.get('/budget-utilization', asyncHandler(async (req, res) => {
  const { fiscalYear = new Date().getFullYear(), expenseType, department } = req.query;
  
  try {
    const { executeQuery } = await import('../config/database');
    const utilizationLabelExpr = `COALESCE(NULLIF(LTRIM(RTRIM(coa.COAName)), ''), NULLIF(LTRIM(RTRIM(coa.Category)), ''), coa.COACode)`;
    
    let annualWhereClause = 'WHERE b.FiscalYear = @FiscalYear AND coa.IsActive = 1';
    let carryForwardWhereClause = 'WHERE cf.TargetFiscalYear = @FiscalYear AND coa.IsActive = 1';
    const params: Record<string, unknown> = { FiscalYear: fiscalYear };
    
    if (expenseType && (expenseType === 'CAPEX' || expenseType === 'OPEX')) {
      annualWhereClause += ' AND coa.ExpenseType = @ExpenseType';
      carryForwardWhereClause += ' AND coa.ExpenseType = @ExpenseType';
      params.ExpenseType = expenseType;
    }
    if (department && department !== 'all') {
      annualWhereClause += ' AND coa.Department = @Department';
      carryForwardWhereClause += ' AND coa.Department = @Department';
      params.Department = department;
    }
    
    const query = `
      WITH AnnualBudgetSummary AS (
        SELECT 
          b.COAID,
          SUM(${allocatedAmountToIdrExpr}) as AnnualAllocated
        FROM Budget b
        INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
        ${annualWhereClause}
        GROUP BY b.COAID
      ),
      CarryForwardSummary AS (
        SELECT
          cf.COAID,
          SUM(
            CAST(
              cf.CarryForwardAmount *
              CASE
                WHEN COALESCE(cf.CurrencyCode, 'IDR') = 'USD' THEN COALESCE(NULLIF(cf.ExchangeRateToIDR, 0), 1)
                ELSE 1
              END
              AS DECIMAL(18,2)
            )
          ) as CarryForwardAllocated
        FROM BudgetCarryForward cf
        INNER JOIN ChartOfAccounts coa ON cf.COAID = coa.COAID
        ${carryForwardWhereClause}
        GROUP BY cf.COAID
      ),
      BudgetSummary AS (
        SELECT
          COALESCE(ab.COAID, cf.COAID) AS COAID,
          COALESCE(ab.AnnualAllocated, 0) AS AnnualAllocated,
          COALESCE(cf.CarryForwardAllocated, 0) AS CarryForwardAllocated,
          COALESCE(ab.AnnualAllocated, 0) + COALESCE(cf.CarryForwardAllocated, 0) AS TotalAllocated
        FROM AnnualBudgetSummary ab
        FULL OUTER JOIN CarryForwardSummary cf ON ab.COAID = cf.COAID
      )
      SELECT 
        ${utilizationLabelExpr} as Category,
        coa.ExpenseType,
        coa.Department,
        COUNT(DISTINCT bs.COAID) as BudgetCount,
        SUM(bs.AnnualAllocated) as AnnualAllocated,
        SUM(bs.CarryForwardAllocated) as CarryForwardAllocated,
        SUM(bs.TotalAllocated) as TotalAllocated,
        SUM(COALESCE(prf_spent.TotalSpent, 0)) as TotalSpent,
        SUM(bs.TotalAllocated) - SUM(COALESCE(prf_spent.TotalSpent, 0)) as TotalRemaining,
        CASE 
          WHEN SUM(bs.TotalAllocated) > 0 
          THEN ROUND((SUM(COALESCE(prf_spent.TotalSpent, 0)) * 100.0 / SUM(bs.TotalAllocated)), 2)
          ELSE 0 
        END as UtilizationPercentage
      FROM BudgetSummary bs
      INNER JOIN ChartOfAccounts coa ON bs.COAID = coa.COAID
      LEFT JOIN (
        SELECT 
          ${prfItemResolvedCoaExpr} as COAID,
          SUM(${prfItemAmountExpr}) as TotalSpent
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr}
          AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      ) prf_spent ON bs.COAID = prf_spent.COAID
      GROUP BY ${utilizationLabelExpr}, coa.ExpenseType, coa.Department
      ORDER BY coa.ExpenseType, ${utilizationLabelExpr}
    `;
    
    const result = await executeQuery(query, params);
    
    res.json({
      success: true,
      message: 'Budget utilization by category retrieved successfully',
      data: result.recordset
    });
  } catch (error) {
    console.error('Error getting budget utilization:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get budget utilization data',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}));

/**
 * @route   GET /api/reports/alerts
 * @desc    Get system alerts (over budget, high utilization)
 * @access  Private
 */
router.get('/alerts', asyncHandler(async (req, res) => {
  const { fiscalYear = new Date().getFullYear() } = req.query;
  try {
    const { executeQuery } = await import('../config/database');
    interface BudgetAlertRow {
      BudgetID: number;
      FiscalYear: number;
      AllocatedAmount: number;
      UtilizedAmount: number;
      UtilizationPercentage: number;
      COACode: string;
      COAName: string;
      UtilizationLevel: string;
    }
    interface OverBudgetPRFRow {
      PRFID: number;
      PRFNo: string;
      Department: string;
      Amount: number;
      BudgetAllocated: number;
      COACode: string;
      COAName: string;
    }
    interface PendingApprovalRow {
      PRFID: number;
      PRFNo: string;
      Department: string;
      RequestDate: Date;
      MaxLevel: number;
    }
    const budgetQuery = `
      WITH PRFByCoa AS (
        SELECT
          ${prfItemResolvedCoaExpr} AS COAID,
          SUM(${prfItemAmountExpr}) AS UtilizedAmount
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr}
          AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      )
      SELECT b.BudgetID, b.FiscalYear, b.AllocatedAmount,
             COALESCE(spend.UtilizedAmount, 0) AS UtilizedAmount,
             CASE WHEN b.AllocatedAmount > 0
                  THEN COALESCE(spend.UtilizedAmount, 0) * 100.0 / b.AllocatedAmount
                  ELSE 0 END AS UtilizationPercentage,
             coa.COACode, coa.COAName,
             CASE 
               WHEN COALESCE(spend.UtilizedAmount, 0) * 100.0 / b.AllocatedAmount > 90 THEN 'Critical'
               WHEN COALESCE(spend.UtilizedAmount, 0) * 100.0 / b.AllocatedAmount > 75 THEN 'High'
               WHEN COALESCE(spend.UtilizedAmount, 0) * 100.0 / b.AllocatedAmount > 50 THEN 'Medium'
               ELSE 'Low'
             END AS UtilizationLevel
      FROM Budget b
      INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
      LEFT JOIN PRFByCoa spend ON b.COAID = spend.COAID
      WHERE b.FiscalYear = @FiscalYear
        AND b.AllocatedAmount > 0
        AND COALESCE(spend.UtilizedAmount, 0) * 100.0 / b.AllocatedAmount >= 75
      ORDER BY UtilizationPercentage DESC
    `;
    const overPrfQuery = `
      WITH BudgetAlloc AS (
        SELECT
          b.COAID,
          b.FiscalYear,
          SUM(${allocatedAmountToIdrExpr}) AS Alloc
        FROM Budget b
        WHERE FiscalYear = @FiscalYear
        GROUP BY b.COAID, b.FiscalYear
      ), PRFSpend AS (
        SELECT p.PRFID, p.PRFNo, p.Department,
               ${prfItemResolvedCoaExpr} AS COAID,
               ${prfItemFiscalYearExpr} AS FiscalYear,
               SUM(${prfItemAmountExpr}) AS Amount
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr}
          AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY p.PRFID, p.PRFNo, p.Department,
                 ${prfItemResolvedCoaExpr}, ${prfItemFiscalYearExpr}
      )
      SELECT s.PRFID, s.PRFNo, s.Department, s.Amount, a.Alloc AS BudgetAllocated, coa.COACode, coa.COAName
      FROM PRFSpend s
      INNER JOIN BudgetAlloc a ON s.COAID = a.COAID AND s.FiscalYear = a.FiscalYear
      INNER JOIN ChartOfAccounts coa ON s.COAID = coa.COAID
      WHERE s.Amount > a.Alloc
      ORDER BY s.Amount DESC
    `;
    const pendingQuery = `
      SELECT TOP 50 p.PRFID, p.PRFNo, p.Department, p.RequestDate, MAX(a.ApprovalLevel) AS MaxLevel
      FROM PRFApprovals a
      INNER JOIN PRF p ON a.PRFID = p.PRFID
      WHERE a.Status = 'Pending'
      GROUP BY p.PRFID, p.PRFNo, p.Department, p.RequestDate
      ORDER BY p.RequestDate DESC
    `;
    const params = { FiscalYear: fiscalYear };
    const [budgetRes, overPrfRes, pendingRes] = await Promise.all([
      executeQuery<BudgetAlertRow>(budgetQuery, params),
      executeQuery<OverBudgetPRFRow>(overPrfQuery, params),
      executeQuery<PendingApprovalRow>(pendingQuery)
    ]);
    const overBudgetPRFs = overPrfRes.recordset;
    const highUtilizationBudgets = budgetRes.recordset;
    const pendingApprovals = pendingRes.recordset;
    const totalAlerts = overBudgetPRFs.length + highUtilizationBudgets.length + pendingApprovals.length;
    res.json({
      success: true,
      message: 'Alerts retrieved successfully',
      data: { overBudgetPRFs, highUtilizationBudgets, pendingApprovals, totalAlerts }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to get alerts',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}));

/**
 * @route   GET /api/reports/export
 * @desc    Export data to CSV/Excel
 * @access  Private
 */
router.get('/export', asyncHandler(async (req, res) => {
  const { type = 'csv', data = 'budget-summary', year = new Date().getFullYear(), department, expenseType } = req.query;
  try {
    const { executeQuery } = await import('../config/database');
    if (type !== 'csv') {
      res.status(400).json({ success: false, message: 'Only CSV export is supported' });
      return;
    }
    let whereClause = 'WHERE b.FiscalYear = @FiscalYear AND b.AllocatedAmount > 0';
    const params: Record<string, unknown> = { FiscalYear: year };
    if (department && department !== 'all') {
      whereClause += ' AND coa.Department = @Department';
      params.Department = department;
    }
    if (expenseType && (expenseType === 'CAPEX' || expenseType === 'OPEX')) {
      whereClause += ' AND coa.ExpenseType = @ExpenseType';
      params.ExpenseType = expenseType;
    }
    if (data !== 'budget-summary') {
      res.status(400).json({ success: false, message: 'Unsupported data type for export' });
      return;
    }
    const query = `
      WITH BudgetTotals AS (
        SELECT b.COAID, SUM(${allocatedAmountToIdrExpr}) AS TotalAllocated
        FROM Budget b
        INNER JOIN ChartOfAccounts coa ON b.COAID = coa.COAID
        ${whereClause}
        GROUP BY b.COAID
      ), PRFTotals AS (
        SELECT ${prfItemResolvedCoaExpr} AS COAID, SUM(${prfItemAmountExpr}) AS TotalSpent
        FROM PRF p
        INNER JOIN PRFItems pi ON p.PRFID = pi.PRFID
        LEFT JOIN ChartOfAccounts coa_map ON ${prfItemToCoaJoinExpr}
        WHERE ${nonCancelledSpendExpr} AND ${prfItemFiscalYearExpr} = @FiscalYear
        GROUP BY ${prfItemResolvedCoaExpr}
      )
      SELECT coa.Category AS Category, coa.ExpenseType AS ExpenseType,
             COUNT(DISTINCT bt.COAID) AS BudgetCount,
             SUM(bt.TotalAllocated) AS TotalAllocated,
             SUM(COALESCE(pt.TotalSpent, 0)) AS TotalSpent,
             SUM(bt.TotalAllocated) - SUM(COALESCE(pt.TotalSpent, 0)) AS TotalRemaining,
             CASE WHEN SUM(bt.TotalAllocated) > 0 THEN ROUND((SUM(COALESCE(pt.TotalSpent, 0)) * 100.0 / SUM(bt.TotalAllocated)), 2) ELSE 0 END AS UtilizationPercentage
      FROM BudgetTotals bt
      INNER JOIN ChartOfAccounts coa ON bt.COAID = coa.COAID
      LEFT JOIN PRFTotals pt ON bt.COAID = pt.COAID
      GROUP BY coa.Category, coa.ExpenseType
      ORDER BY coa.ExpenseType, coa.Category
    `;
    interface Row {
      Category: string;
      ExpenseType: string;
      BudgetCount: number;
      TotalAllocated: number;
      TotalSpent: number;
      TotalRemaining: number;
      UtilizationPercentage: number;
    }
    const result = await executeQuery<Row>(query, params);
    const dataRows = result.recordset;
    const headers = ['Category','ExpenseType','BudgetCount','TotalAllocated','TotalSpent','TotalRemaining','UtilizationPercentage'];
    const escape = (v: unknown) => {
      const s = String(v ?? '');
      if (s.includes(',') || s.includes('"') || s.includes('\n')) return '"' + s.replace(/"/g, '""') + '"';
      return s;
    };
    const csv = [headers.join(',')].concat(
      dataRows.map(r => [r.Category, r.ExpenseType, r.BudgetCount, r.TotalAllocated, r.TotalSpent, r.TotalRemaining, r.UtilizationPercentage].map(escape).join(','))
    ).join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="budget_summary.csv"');
    res.status(200).send(csv);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to export data',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}));

/**
 * @route   POST /api/reports/custom
 * @desc    Generate custom report
 * @access  Private
 */
router.post('/custom', asyncHandler(async (req, res) => {
  // TODO: Implement custom report generation
  res.json({
    success: true,
    message: 'Generate custom report endpoint - Coming soon',
    data: null
  });
}));

export default router;
