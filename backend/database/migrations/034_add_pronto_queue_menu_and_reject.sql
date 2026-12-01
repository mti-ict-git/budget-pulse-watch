-- Reject for approval from the Immediate Action page (Phase 31).
-- ProntoActionQueue.MenuActionsJson: enabled Pronto Approve menu items (JSON array of labels) read
-- for rows that wait for IT; NULL when not read. The page offers Acknowledge / Reject only when
-- Pronto enables them.
-- ProntoQueueActionRequest.Comment: the reason entered in POMON for a reject request.
-- The backend also adds these columns at startup (initializeDatabase.ts).
IF COL_LENGTH('dbo.ProntoActionQueue', 'MenuActionsJson') IS NULL
    ALTER TABLE dbo.ProntoActionQueue ADD MenuActionsJson NVARCHAR(1000) NULL;
GO

IF COL_LENGTH('dbo.ProntoQueueActionRequest', 'Comment') IS NULL
    ALTER TABLE dbo.ProntoQueueActionRequest ADD Comment NVARCHAR(500) NULL;
GO
