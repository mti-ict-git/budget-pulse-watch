-- Follow-up notes on the "Need Follow-up" list (Phase 33). A user marks a PRF as followed up with a
-- note; the PRF is hidden from the active list until HiddenUntil (3 days later) and shows again if it
-- still matches a follow-up rule. Rows are never deleted: "Undo" sets CancelledAt, so the history
-- per PRF stays complete. Shared by all users. The backend applies the same at startup
-- (initializeDatabase.ts).
IF OBJECT_ID('dbo.PRFFollowUpNote', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.PRFFollowUpNote (
        NoteID INT IDENTITY(1,1) PRIMARY KEY,
        PRFID INT NOT NULL CONSTRAINT FK_PRFFollowUpNote_PRF REFERENCES dbo.PRF(PRFID) ON DELETE CASCADE,
        Note NVARCHAR(1000) NOT NULL,
        CreatedByUserID INT NULL,
        CreatedByName NVARCHAR(200) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_PRFFollowUpNote_CreatedAt DEFAULT SYSUTCDATETIME(),
        HiddenUntil DATETIME2 NOT NULL,
        CancelledAt DATETIME2 NULL,
        CancelledByName NVARCHAR(200) NULL
    );
    CREATE INDEX IX_PRFFollowUpNote_PRFID_CreatedAt ON dbo.PRFFollowUpNote(PRFID, CreatedAt DESC);
END
GO
