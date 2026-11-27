import sql from 'mssql';
import { isStatusGroup, statusGroupSql } from '../utils/prfStatusGroups';
import { executeQuery } from '../config/database';
import { PRF, CreatePRFRequest, UpdatePRFRequest, PRFQueryParams, PRFSummary, PRFItem, CreatePRFItemRequest, UpdatePRFParams, AddPRFItemsParams, UpdatePRFItemParams, PRFStatistics } from './types';

// Interface for count query results
interface CountResult {
  Total: number;
}

export class PRFModel {
  // PRFNumber generation removed - PRFNo is now mandatory from Excel data

  /**
   * Create a new PRF
   */
  static async create(prfData: CreatePRFRequest, requestorId: number, transaction?: sql.Transaction): Promise<PRF> {
    if (!prfData.PRFNo || prfData.PRFNo.trim().length === 0) {
      throw new Error('PRFNo is required and cannot be empty');
    }
    
    const query = `
      INSERT INTO PRF (
        PRFNo, Title, Description, RequestorID, Department, COAID, 
        RequestedAmount, Priority, RequiredDate, RequiredASAP, Justification, 
        VendorName, VendorContact, Notes, DateSubmit, SubmitBy, 
        SumDescriptionRequested, ProjectArea, PurchaseCostCode, RequiredFor, BudgetYear, CurrencyCode, ExchangeRateToIDR
      )
      OUTPUT INSERTED.*
      VALUES (
        @PRFNo, @Title, @Description, @RequestorID, @Department, @COAID,
        @RequestedAmount, @Priority, @RequiredDate, @RequiredASAP, @Justification,
        @VendorName, @VendorContact, @Notes, @DateSubmit, @SubmitBy,
        @SumDescriptionRequested, @ProjectArea, @PurchaseCostCode, @RequiredFor, @BudgetYear, @CurrencyCode, @ExchangeRateToIDR
      )
    `;
    
    const params = {
      PRFNo: prfData.PRFNo.trim(),
      Title: prfData.Title,
      Description: prfData.Description || null,
      RequestorID: requestorId,
      Department: prfData.Department,
      COAID: prfData.COAID,
      RequestedAmount: prfData.RequestedAmount,
      Priority: prfData.Priority || 'Medium',
      RequiredDate: prfData.RequiredDate || null,
      RequiredASAP: prfData.RequiredASAP === true,
      Justification: prfData.Justification || null,
      VendorName: prfData.VendorName || null,
      VendorContact: prfData.VendorContact || null,
      Notes: prfData.Notes || null,
      DateSubmit: prfData.DateSubmit || null,
      SubmitBy: prfData.SubmitBy || null,
      SumDescriptionRequested: prfData.SumDescriptionRequested || null,
      ProjectArea: prfData.ProjectArea || null,
      PurchaseCostCode: prfData.PurchaseCostCode || null,
      RequiredFor: prfData.RequiredFor || null,
      BudgetYear: prfData.BudgetYear || null,
      CurrencyCode: prfData.CurrencyCode || 'IDR',
      ExchangeRateToIDR: prfData.ExchangeRateToIDR && prfData.ExchangeRateToIDR > 0 ? prfData.ExchangeRateToIDR : 1
    };
    
    const result = await executeQuery<PRF>(query, params, transaction);
    const prf = result.recordset[0];

    // Add PRF items if provided
    if (prfData.Items && prfData.Items.length > 0) {
      await this.addItems(prf.PRFID, prfData.Items, transaction);
    }

    return prf;
  }

  /**
   * Find PRF by ID
   */
  static async findById(prfId: number): Promise<PRF | null> {
    const query = `
      SELECT * FROM PRF WHERE PRFID = @PRFID
    `;
    
    const result = await executeQuery<PRF>(query, { PRFID: prfId });
    return (result.recordset[0] as PRF) || null;
  }

  /**
   * Find PRF by PRFNo
   */
  static async findByPRFNo(prfNo: string): Promise<PRF | null> {
    const query = `
      SELECT * FROM PRF WHERE PRFNo = @PRFNo
    `;
    
    const result = await executeQuery<PRF>(query, { PRFNo: prfNo });
    return (result.recordset[0] as PRF) || null;
  }

  /**
   * Get PRF with items
   */
  static async findByIdWithItems(prfId: number): Promise<(PRF & { Items: PRFItem[] }) | null> {
    const prf = await this.findById(prfId);
    if (!prf) return null;

    const items = await this.getItems(prfId);
    return { ...prf, Items: items };
  }

  /**
   * Update PRF
   */
  static async update(prfId: number, updateData: UpdatePRFRequest): Promise<PRF> {
    const setClause = [];
    const params: UpdatePRFParams = { PRFID: prfId };

    if (updateData.Title) {
      setClause.push('Title = @Title');
      params.Title = updateData.Title;
    }
    if (updateData.Description !== undefined) {
      setClause.push('Description = @Description');
      params.Description = updateData.Description;
    }
    if (updateData.Department) {
      setClause.push('Department = @Department');
      params.Department = updateData.Department;
    }
    if (updateData.COAID) {
      setClause.push('COAID = @COAID');
      params.COAID = updateData.COAID;
    }
    if (updateData.RequestedAmount) {
      setClause.push('RequestedAmount = @RequestedAmount');
      params.RequestedAmount = updateData.RequestedAmount;
    }
    if (updateData.CurrencyCode) {
      setClause.push('CurrencyCode = @CurrencyCode');
      params.CurrencyCode = updateData.CurrencyCode;
    }
    if (updateData.ExchangeRateToIDR !== undefined) {
      setClause.push('ExchangeRateToIDR = @ExchangeRateToIDR');
      params.ExchangeRateToIDR = updateData.ExchangeRateToIDR;
    }
    if (updateData.Priority) {
      setClause.push('Priority = @Priority');
      params.Priority = updateData.Priority;
    }
    if (updateData.Status) {
      setClause.push('Status = @Status');
      // Right-hand sides read the row before the update, so this compares old and new status.
      setClause.push("StatusChangedAt = CASE WHEN ISNULL(Status, '') <> @Status THEN SYSUTCDATETIME() ELSE StatusChangedAt END");
      params.Status = updateData.Status;
    }
    if (updateData.RequiredDate !== undefined) {
      setClause.push('RequiredDate = @RequiredDate');
      params.RequiredDate = updateData.RequiredDate;
    }
    if (updateData.RequiredASAP !== undefined) {
      setClause.push('RequiredASAP = @RequiredASAP');
      params.RequiredASAP = updateData.RequiredASAP;
    }
    if (updateData.ApprovedAmount !== undefined) {
      setClause.push('ApprovedAmount = @ApprovedAmount');
      params.ApprovedAmount = updateData.ApprovedAmount;
    }
    if (updateData.ActualAmount !== undefined) {
      setClause.push('ActualAmount = @ActualAmount');
      params.ActualAmount = updateData.ActualAmount;
    }
    if (updateData.ApprovalDate !== undefined) {
      setClause.push('ApprovalDate = @ApprovalDate');
      params.ApprovalDate = updateData.ApprovalDate;
    }
    if (updateData.CompletionDate !== undefined) {
      setClause.push('CompletionDate = @CompletionDate');
      params.CompletionDate = updateData.CompletionDate;
    }
    if (updateData.ApprovedBy !== undefined) {
      setClause.push('ApprovedBy = @ApprovedBy');
      params.ApprovedBy = updateData.ApprovedBy;
    }
    if (updateData.ApprovedByName !== undefined) {
      setClause.push('ApprovedByName = @ApprovedByName');
      params.ApprovedByName = updateData.ApprovedByName;
    }
    if (updateData.AllocatedBuyer !== undefined) {
      setClause.push('AllocatedBuyer = @AllocatedBuyer');
      params.AllocatedBuyer = updateData.AllocatedBuyer;
    }
    if (updateData.Justification !== undefined) {
      setClause.push('Justification = @Justification');
      params.Justification = updateData.Justification;
    }
    if (updateData.VendorName !== undefined) {
      setClause.push('VendorName = @VendorName');
      params.VendorName = updateData.VendorName;
    }
    if (updateData.VendorContact !== undefined) {
      setClause.push('VendorContact = @VendorContact');
      params.VendorContact = updateData.VendorContact;
    }
    if (updateData.Notes !== undefined) {
      setClause.push('Notes = @Notes');
      params.Notes = updateData.Notes;
    }
    if (updateData.DateSubmit !== undefined) {
      setClause.push('DateSubmit = @DateSubmit');
      params.DateSubmit = updateData.DateSubmit;
    }
    if (updateData.SubmitBy !== undefined) {
      setClause.push('SubmitBy = @SubmitBy');
      params.SubmitBy = updateData.SubmitBy;
    }
    if (updateData.SumDescriptionRequested !== undefined) {
      setClause.push('SumDescriptionRequested = @SumDescriptionRequested');
      params.SumDescriptionRequested = updateData.SumDescriptionRequested;
    }
    if (updateData.ProjectArea !== undefined) {
      setClause.push('ProjectArea = @ProjectArea');
      params.ProjectArea = updateData.ProjectArea;
    }
    if (updateData.PurchaseCostCode !== undefined) {
      setClause.push('PurchaseCostCode = @PurchaseCostCode');
      params.PurchaseCostCode = updateData.PurchaseCostCode;
    }
    if (updateData.RequiredFor !== undefined) {
      setClause.push('RequiredFor = @RequiredFor');
      params.RequiredFor = updateData.RequiredFor;
    }
    if (updateData.BudgetYear !== undefined) {
      setClause.push('BudgetYear = @BudgetYear');
      params.BudgetYear = updateData.BudgetYear;
    }

    setClause.push('UpdatedAt = GETDATE()');

    const query = `
      UPDATE PRF 
      SET ${setClause.join(', ')}
      OUTPUT INSERTED.*
      WHERE PRFID = @PRFID
    `;

    const result = await executeQuery<PRF>(query, params);
    const updatedPRF = result.recordset[0];

    // If Status was updated, cascade the status to all non-overridden items
    if (updateData.Status) {
      await this.cascadeStatusToItems(prfId, updateData.Status);
    }

    return updatedPRF;
  }

  /**
   * Delete PRF
   */
  static async delete(prfId: number): Promise<boolean> {
    const query = `DELETE FROM PRF WHERE PRFID = @PRFID`;
    const result = await executeQuery(query, { PRFID: prfId });
    return result.rowsAffected[0] > 0;
  }

  /**
   * Get all PRFs with filtering and pagination
   */
  static async findAll(queryParams: PRFQueryParams): Promise<{ prfs: PRFSummary[], total: number }> {
    const {
      page = 1,
      limit = 10,
      Year,
      Status,
      Department,
      Priority,
      RequestorID,
      COAID,
      DateFrom,
      DateTo,
      Search
    } = queryParams;

    const offset = (page - 1) * limit;
    const whereConditions = [];
    const params: PRFQueryParams = { Offset: offset, Limit: limit };

    if (Status) {
      whereConditions.push('v.Status = @Status');
      params.Status = Status;
    }
    if (isStatusGroup(queryParams.StatusGroup)) {
      whereConditions.push(`${statusGroupSql('v.Status')} = @StatusGroup`);
      params.StatusGroup = queryParams.StatusGroup;
    }
    if (Year) {
      whereConditions.push('YEAR(COALESCE(v.DateSubmit, v.RequestDate)) = @Year');
      params.Year = Year;
    }
    if (Department) {
      whereConditions.push('v.Department = @Department');
      params.Department = Department;
    }
    if (Priority) {
      whereConditions.push('v.Priority = @Priority');
      params.Priority = Priority;
    }
    if (RequestorID) {
      whereConditions.push('prf.RequestorID = @RequestorID');
      params.RequestorID = RequestorID;
    }
    if (COAID) {
      whereConditions.push('prf.COAID = @COAID');
      params.COAID = COAID;
    }
    if (DateFrom) {
      whereConditions.push('v.RequestDate >= @DateFrom');
      params.DateFrom = DateFrom;
    }
    if (DateTo) {
      whereConditions.push('v.RequestDate <= @DateTo');
      params.DateTo = DateTo;
    }
    if (Search) {
      whereConditions.push(`(
        v.PRFNo LIKE @Search OR
        v.Title LIKE @Search OR
        v.SumDescriptionRequested LIKE @Search OR
        v.SubmitBy LIKE @Search OR
        v.RequiredFor LIKE @Search
      )`);
      params.Search = `%${Search}%`;
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    const query = `
      SELECT v.*, prf.ApprovedByName, prf.AllocatedBuyer, prf.RequiredASAP
      FROM vw_PRFSummary v
      INNER JOIN PRF prf ON prf.PRFID = v.PRFID
      ${whereClause}
      ORDER BY v.RequestDate DESC
      OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
    `;

    const countQuery = `
      SELECT COUNT(*) as Total 
      FROM vw_PRFSummary v
      INNER JOIN PRF prf ON prf.PRFID = v.PRFID
      ${whereClause}
    `;

    const countParams = { ...params };
    delete countParams.Offset;
    delete countParams.Limit;

    const [prfsResult, countResult] = await Promise.all([
      executeQuery<PRFSummary>(query, params),
      executeQuery<{ Total: number }>(countQuery, countParams)
    ]);

    return {
      prfs: prfsResult.recordset,
      total: (countResult.recordset[0] as CountResult).Total
    };
  }

  static async searchSummaries(search: string, limit: number): Promise<PRFSummary[]> {
    const trimmed = search.trim();
    if (trimmed.length === 0) {
      return [];
    }

    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 20;
    const params: { Limit: number; Search: string } = {
      Limit: safeLimit,
      Search: `%${trimmed}%`
    };

    const query = `
      SELECT TOP (@Limit) *
      FROM vw_PRFSummary
      WHERE (
        PRFNo LIKE @Search OR
        Title LIKE @Search OR
        Description LIKE @Search OR
        SumDescriptionRequested LIKE @Search OR
        SubmitBy LIKE @Search OR
        RequiredFor LIKE @Search
      )
      ORDER BY RequestDate DESC
    `;

    const result = await executeQuery<PRFSummary>(query, params);
    return result.recordset;
  }

  /**
   * Find all PRFs with items (enhanced search includes PRF items)
   */
  static async findAllWithItems(queryParams: PRFQueryParams): Promise<{ prfs: (PRFSummary & { Items: PRFItem[] })[], total: number }> {
    const {
      page = 1,
      limit = 10,
      Year,
      Status,
      Department,
      Priority,
      RequestorID,
      COAID,
      HasSplitPO,
      DateFrom,
      DateTo,
      Search,
      SearchList
    } = queryParams;

    const offset = (page - 1) * limit;
    const whereConditions = [];
    const params: PRFQueryParams = { Offset: offset, Limit: limit };

    if (Status) {
      whereConditions.push('prf.Status = @Status');
      params.Status = Status;
    }
    if (isStatusGroup(queryParams.StatusGroup)) {
      whereConditions.push(`${statusGroupSql('prf.Status')} = @StatusGroup`);
      params.StatusGroup = queryParams.StatusGroup;
    }
    if (Year) {
      whereConditions.push('YEAR(COALESCE(prf.DateSubmit, prf.RequestDate)) = @Year');
      params.Year = Year;
    }
    if (Department) {
      whereConditions.push('prf.Department = @Department');
      params.Department = Department;
    }
    if (Priority) {
      whereConditions.push('prf.Priority = @Priority');
      params.Priority = Priority;
    }
    if (RequestorID) {
      whereConditions.push('prf.RequestorID = @RequestorID');
      params.RequestorID = RequestorID;
    }
    if (COAID) {
      whereConditions.push('prf.COAID = @COAID');
      params.COAID = COAID;
    }
    if (DateFrom) {
      whereConditions.push('prf.RequestDate >= @DateFrom');
      params.DateFrom = DateFrom;
    }
    if (DateTo) {
      whereConditions.push('prf.RequestDate <= @DateTo');
      params.DateTo = DateTo;
    }
    if (SearchList && Array.isArray(SearchList) && SearchList.length > 0) {
      const normalized = Array.from(
        new Set(
          SearchList
            .map((v) => (typeof v === 'string' ? v.trim() : ''))
            .filter((v) => v.length > 0)
        )
      ).slice(0, 200);

      if (normalized.length > 0) {
        const placeholders = normalized.map((_, i) => `@SearchList${i}`).join(', ');
        normalized.forEach((value, i) => {
          (params as Record<string, unknown>)[`SearchList${i}`] = value;
        });

        whereConditions.push(`(
          prf.PRFNo IN (${placeholders})
          OR EXISTS (
            SELECT 1
            FROM PRFItems pi
            WHERE pi.PRFID = prf.PRFID
              AND (
                pi.OriginalPONumber IN (${placeholders})
                OR pi.SplitPONumber IN (${placeholders})
              )
          )
        )`);
      }
    }
    if (Search) {
      // Enhanced search: include PRF fields AND PRF items fields
      whereConditions.push(`(
        prf.PRFNo LIKE @Search OR 
        prf.Title LIKE @Search OR 
        prf.SumDescriptionRequested LIKE @Search OR 
        prf.SubmitBy LIKE @Search OR 
        prf.RequiredFor LIKE @Search OR
        prf.Description LIKE @Search OR
        EXISTS (
          SELECT 1 FROM PRFItems pi 
          WHERE pi.PRFID = prf.PRFID AND (
            pi.ItemName LIKE @Search OR 
            pi.Description LIKE @Search OR 
            pi.Specifications LIKE @Search OR
            pi.OriginalPONumber LIKE @Search OR
            pi.SplitPONumber LIKE @Search
          )
        )
      )`);
      params.Search = `%${Search}%`;
    }
    if (HasSplitPO) {
      whereConditions.push(`
        EXISTS (
          SELECT 1 FROM PRFItems pi
          WHERE pi.PRFID = prf.PRFID
            AND pi.SplitPONumber IS NOT NULL
            AND LTRIM(RTRIM(pi.SplitPONumber)) <> ''
        )
      `);
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    // Query to get PRFs with enhanced search
    const query = `
      SELECT DISTINCT p.*, prf.ApprovedByName, prf.AllocatedBuyer, prf.RequiredASAP
      FROM vw_PRFSummary p
      INNER JOIN PRF prf ON prf.PRFID = p.PRFID
      ${whereClause}
      ORDER BY p.RequestDate DESC
      OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
    `;

    // Count query for pagination
    const countQuery = `
      SELECT COUNT(DISTINCT p.PRFID) as Total 
      FROM vw_PRFSummary p
      INNER JOIN PRF prf ON prf.PRFID = p.PRFID
      ${whereClause}
    `;

    const countParams = { ...params };
    delete countParams.Offset;
    delete countParams.Limit;

    const [prfsResult, countResult] = await Promise.all([
      executeQuery<PRFSummary>(query, params),
      executeQuery<{ Total: number }>(countQuery, countParams)
    ]);

    // Get items for each PRF
    const pendingApprovers = await this.getPendingApprovers(prfsResult.recordset.map((prf) => prf.PRFID));
    const prfsWithItems = await Promise.all(
      prfsResult.recordset.map(async (prf) => {
        const items = await this.getItems(prf.PRFID);
        return { ...prf, Items: items, PendingApprovers: pendingApprovers.get(prf.PRFID) ?? [] };
      })
    );
    
    return {
      prfs: prfsWithItems,
      total: (countResult.recordset[0] as CountResult).Total
    };
  }

  /**
   * Approvers Pronto still lists without an action (empty status and date), per PRF, across all
   * of its POs, in approval order. Same rule as "Next Action By" in the approval history.
   */
  static async getPendingApprovers(prfIds: number[]): Promise<Map<number, string[]>> {
    const ids = [...new Set(prfIds.filter((id) => Number.isInteger(id)))];
    const out = new Map<number, string[]>();
    if (ids.length === 0) return out;
    const params: Record<string, number> = {};
    const placeholders = ids.map((id, index) => {
      params[`PRFID${index}`] = id;
      return `@PRFID${index}`;
    });
    const result = await executeQuery<{ PRFID: number; ApprovalUser: string }>(
      `SELECT PRFID, ApprovalUser, MIN(PONumber) AS PONumber, MIN(EntrySeq) AS EntrySeq
         FROM dbo.PRFProntoApprovalHistory
        WHERE PRFID IN (${placeholders.join(', ')})
          AND ISNULL(LTRIM(RTRIM(Status)), '') = ''
          AND ActionAt IS NULL
          AND ISNULL(LTRIM(RTRIM(ApprovalUser)), '') <> ''
        GROUP BY PRFID, ApprovalUser
        ORDER BY PRFID, MIN(PONumber), MIN(EntrySeq)`,
      params
    );
    for (const row of result.recordset) {
      const list = out.get(row.PRFID) ?? [];
      list.push(row.ApprovalUser);
      out.set(row.PRFID, list);
    }
    return out;
  }

  /**
   * Add items to PRF
   */
  static async addItems(prfId: number, items: CreatePRFItemRequest[], transaction?: sql.Transaction): Promise<PRFItem[]> {
    const insertValues = items.map((_, index) => 
      `(@PRFID, @ItemName${index}, @Description${index}, @ItemCode${index}, @Quantity${index}, @UnitPrice${index}, @Specifications${index}, @PurchaseCostCode${index}, @COAID${index}, @BudgetYear${index}, @OriginalPONumber${index}, @SplitPONumber${index})`
    ).join(', ');

    const params: AddPRFItemsParams = { PRFID: prfId };
    items.forEach((item, index) => {
      params[`ItemName${index}`] = item.ItemName;
      params[`Description${index}`] = item.Description || null;
      params[`ItemCode${index}`] = item.ItemCode || null;
      params[`Quantity${index}`] = item.Quantity;
      params[`UnitPrice${index}`] = item.UnitPrice;
      params[`Specifications${index}`] = item.Specifications || null;
      params[`PurchaseCostCode${index}`] = item.PurchaseCostCode || null;
      params[`COAID${index}`] = item.COAID || null;
      params[`BudgetYear${index}`] = item.BudgetYear || null;
      params[`OriginalPONumber${index}`] = item.OriginalPONumber ?? null;
      params[`SplitPONumber${index}`] = item.SplitPONumber ?? null;
    });

    const query = `
      INSERT INTO PRFItems (PRFID, ItemName, Description, ItemCode, Quantity, UnitPrice, Specifications, PurchaseCostCode, COAID, BudgetYear, OriginalPONumber, SplitPONumber)
      OUTPUT INSERTED.*
      VALUES ${insertValues}
    `;

    const result = await executeQuery<PRFItem>(query, params, transaction);
    return result.recordset;
  }

  /**
   * Get PRF items
   */
  static async getItems(prfId: number): Promise<PRFItem[]> {
    const query = `
      SELECT * FROM PRFItems WHERE PRFID = @PRFID ORDER BY PRFItemID
    `;
    
    const result = await executeQuery<PRFItem>(query, { PRFID: prfId });
    return result.recordset;
  }

  /**
   * Update PRF item
   */
  static async updateItem(itemId: number, updateData: Partial<UpdatePRFItemParams>): Promise<PRFItem> {
    const setClause = [];
    const params: UpdatePRFItemParams = { PRFItemID: itemId };

    if (updateData.ItemName) {
      setClause.push('ItemName = @ItemName');
      params.ItemName = updateData.ItemName;
    }
    if (updateData.Description !== undefined) {
      setClause.push('Description = @Description');
      params.Description = updateData.Description;
    }
    if (updateData.ItemCode !== undefined) {
      setClause.push('ItemCode = @ItemCode');
      params.ItemCode = updateData.ItemCode;
    }
    if (updateData.Quantity) {
      setClause.push('Quantity = @Quantity');
      params.Quantity = updateData.Quantity;
    }
    if (updateData.UnitPrice) {
      setClause.push('UnitPrice = @UnitPrice');
      params.UnitPrice = updateData.UnitPrice;
    }
    if (updateData.Specifications !== undefined) {
      setClause.push('Specifications = @Specifications');
      params.Specifications = updateData.Specifications;
    }
    if (updateData.PickedUpBy !== undefined) {
      setClause.push('PickedUpBy = @PickedUpBy');
      params.PickedUpBy = updateData.PickedUpBy;
    }
    if (updateData.PickedUpByUserID !== undefined) {
      setClause.push('PickedUpByUserID = @PickedUpByUserID');
      params.PickedUpByUserID = updateData.PickedUpByUserID;
    }
    if (updateData.PickedUpDate !== undefined) {
      setClause.push('PickedUpDate = @PickedUpDate');
      params.PickedUpDate = updateData.PickedUpDate;
    }
    if (updateData.Notes !== undefined) {
      setClause.push('Notes = @Notes');
      params.Notes = updateData.Notes;
    }
    if (updateData.UpdatedBy !== undefined) {
      setClause.push('UpdatedBy = @UpdatedBy, UpdatedAt = GETDATE()');
      params.UpdatedBy = updateData.UpdatedBy;
    }
    
    // Cost code fields
    if (updateData.PurchaseCostCode !== undefined) {
      setClause.push('PurchaseCostCode = @PurchaseCostCode');
      params.PurchaseCostCode = updateData.PurchaseCostCode;
    }
    if (updateData.OriginalPONumber !== undefined) {
      setClause.push('OriginalPONumber = @OriginalPONumber');
      params.OriginalPONumber = updateData.OriginalPONumber;
    }
    if (updateData.SplitPONumber !== undefined) {
      setClause.push('SplitPONumber = @SplitPONumber');
      params.SplitPONumber = updateData.SplitPONumber;
    }
    if (updateData.COAID !== undefined) {
      setClause.push('COAID = @COAID');
      params.COAID = updateData.COAID;
    }
    if (updateData.BudgetYear !== undefined) {
      setClause.push('BudgetYear = @BudgetYear');
      params.BudgetYear = updateData.BudgetYear;
    }

    if (setClause.length === 0) {
      throw new Error('No fields to update');
    }

    const query = `
      UPDATE PRFItems 
      SET ${setClause.join(', ')}
      OUTPUT INSERTED.*
      WHERE PRFItemID = @PRFItemID
    `;

    const result = await executeQuery<PRFItem>(query, params);
    return result.recordset[0] as PRFItem;
  }

  /**
   * Delete PRF item
   */
  static async deleteItem(itemId: number): Promise<boolean> {
    const query = `DELETE FROM PRFItems WHERE PRFItemID = @PRFItemID`;
    const result = await executeQuery(query, { PRFItemID: itemId });
    return result.rowsAffected[0] > 0;
  }

  /**
   * Get PRF statistics
   */
  static async getStatistics(): Promise<PRFStatistics> {
    const query = `
      SELECT 
        COUNT(*) as TotalPRFs,
        SUM(CASE WHEN Status IN ('Draft', 'Submitted', 'Under Review') THEN 1 ELSE 0 END) as PendingPRFs,
        SUM(CASE WHEN Status = 'Approved' THEN 1 ELSE 0 END) as ApprovedPRFs,
        SUM(CASE WHEN Status = 'Completed' THEN 1 ELSE 0 END) as CompletedPRFs,
        SUM(CASE WHEN Status = 'Rejected' THEN 1 ELSE 0 END) as RejectedPRFs,
        SUM(RequestedAmount) as TotalRequestedAmount,
        SUM(COALESCE(ApprovedAmount, RequestedAmount)) as TotalApprovedAmount,
        AVG(DATEDIFF(day, RequestDate, COALESCE(ApprovalDate, GETDATE()))) as AvgProcessingDays
      FROM PRF
      WHERE RequestDate >= DATEADD(year, -1, GETDATE())
    `;

    const result = await executeQuery(query);
    return result.recordset[0] as PRFStatistics;
  }

  /**
   * Get unique status values from database
   */
  static async getUniqueStatusValues(): Promise<string[]> {
    const query = `
      SELECT DISTINCT Status
      FROM PRF
      WHERE Status IS NOT NULL AND Status != ''
      ORDER BY Status
    `;

    const result = await executeQuery<{ Status: string }>(query);
    return result.recordset.map(row => row.Status);
  }

  static async getUniqueSubmitYears(): Promise<number[]> {
    const query = `
      SELECT DISTINCT YEAR(COALESCE(DateSubmit, RequestDate)) AS SubmitYear
      FROM PRF
      WHERE COALESCE(DateSubmit, RequestDate) IS NOT NULL
      ORDER BY SubmitYear DESC
    `;
    const result = await executeQuery<{ SubmitYear: number }>(query);
    return result.recordset
      .map((row) => row.SubmitYear)
      .filter((value) => Number.isInteger(value));
  }

  /**
   * Cascade status update to all non-overridden items
   */
  private static async cascadeStatusToItems(prfId: number, newStatus: string): Promise<void> {
    const normalized = typeof newStatus === 'string' ? newStatus.trim().toLowerCase() : '';
    let itemStatus: 'Pending' | 'Approved' | 'Picked Up' | 'On Hold' | 'Cancelled' = 'Pending';

    if (normalized.includes('cancel')) {
      itemStatus = 'Cancelled';
    } else if (normalized.includes('hold')) {
      itemStatus = 'On Hold';
    } else if (normalized.includes('picked')) {
      itemStatus = 'Picked Up';
    } else if (normalized.includes('req. approved') || normalized === 'approved' || normalized.includes('approved')) {
      itemStatus = 'Approved';
    } else {
      itemStatus = 'Pending';
    }

    const query = `
      UPDATE PRFItems 
      SET Status = @ItemStatus, UpdatedAt = GETDATE()
      WHERE PRFID = @PRFID
        AND (StatusOverridden IS NULL OR StatusOverridden = 0)
    `;

    await executeQuery(query, {
      PRFID: prfId,
      ItemStatus: itemStatus
    });
  }
}
