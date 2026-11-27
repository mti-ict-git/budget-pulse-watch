-- When PRF.Status last changed (dashboard "Recent PRFs", ordered by status change).
-- New PRFs get the insert time (default). PRFModel.update and the OneDrive/Excel sync set it when
-- they change Status; no trigger, because PRF writes use OUTPUT INSERTED.* without INTO.
-- Existing rows are backfilled with an estimate: CompletionDate for completed PRFs, else the
-- latest Pronto approval action, else ApprovalDate, DateSubmit, RequestDate, UpdatedAt.
-- The backend applies the same at startup (initializeDatabase.ts).
IF COL_LENGTH('dbo.PRF', 'StatusChangedAt') IS NULL
    ALTER TABLE dbo.PRF ADD StatusChangedAt DATETIME2 NULL
        CONSTRAINT DF_PRF_StatusChangedAt DEFAULT SYSUTCDATETIME();
GO

UPDATE p
   SET StatusChangedAt = COALESCE(
         CASE WHEN LOWER(LTRIM(RTRIM(COALESCE(p.Status, '')))) LIKE 'complete%' THEN CAST(p.CompletionDate AS DATETIME2) END,
         h.LastActionAt,
         CAST(p.ApprovalDate AS DATETIME2),
         CAST(p.DateSubmit AS DATETIME2),
         CAST(p.RequestDate AS DATETIME2),
         p.UpdatedAt)
  FROM dbo.PRF p
  OUTER APPLY (SELECT MAX(ActionAt) AS LastActionAt FROM dbo.PRFProntoApprovalHistory WHERE PRFID = p.PRFID) h
 WHERE p.StatusChangedAt IS NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_PRF_StatusChangedAt' AND object_id = OBJECT_ID('dbo.PRF'))
    CREATE INDEX IX_PRF_StatusChangedAt ON dbo.PRF(StatusChangedAt DESC);
GO
