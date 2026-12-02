import { UserModel } from '../models/User';
import { executeQuery } from './database';

/**
 * Initialize database with default data
 */
export const initializeDatabase = async (): Promise<void> => {
  try {
    console.log('🔄 Initializing database...');
    
    // Check if admin user exists
    const adminUser = await UserModel.findByUsername('mti.admin');
    
    if (!adminUser) {
      console.log('👤 Creating default admin user...');
      
      // Create admin user
      await UserModel.create({
        Username: 'mti.admin',
        Email: 'admin@mti.com',
        Password: 'admin123',
        FirstName: 'MTI',
        LastName: 'Administrator',
        Role: 'admin',
        Department: 'IT'
      });
      
      console.log('✅ Default admin user created:');
      console.log('   Username: mti.admin');
      console.log('   Password: admin123');
      console.log('   Role: Admin');
    } else {
      console.log('✅ Admin user already exists');
    }
    
    console.log('✅ Database initialization completed');
  } catch (error) {
    console.error('❌ Database initialization failed:', error);
    throw error;
  }
};

/**
 * Ensure required tables exist
 */
export const ensureTablesExist = async (): Promise<void> => {
  try {
    // Check if Users table exists, if not create it
    const checkTableQuery = `
      SELECT COUNT(*) as TableCount
      FROM INFORMATION_SCHEMA.TABLES 
      WHERE TABLE_NAME = 'Users'
    `;
    
    const result = await executeQuery<{ TableCount: number }>(checkTableQuery);
    const tableExists = result.recordset[0]?.TableCount > 0;
    
    if (!tableExists) {
      console.log('📋 Creating Users table...');
      
      const createTableQuery = `
        CREATE TABLE Users (
          UserID int IDENTITY(1,1) PRIMARY KEY,
          Username nvarchar(50) UNIQUE NOT NULL,
          Email nvarchar(100),
          PasswordHash nvarchar(255) NOT NULL,
          FirstName nvarchar(50),
          LastName nvarchar(50),
          Role nvarchar(20) DEFAULT 'User',
          Department nvarchar(50),
          IsActive bit DEFAULT 1,
          CreatedAt datetime2 DEFAULT GETDATE(),
          UpdatedAt datetime2 DEFAULT GETDATE(),
          LastLogin datetime2
        )
      `;
      
      await executeQuery(createTableQuery);
      console.log('✅ Users table created');
    }

    const checkSettingsTable = `
      SELECT COUNT(*) as TableCount
      FROM INFORMATION_SCHEMA.TABLES 
      WHERE TABLE_NAME = 'AppSettings'
    `;
    const settingsResult = await executeQuery<{ TableCount: number }>(checkSettingsTable);
    const settingsTableExists = settingsResult.recordset[0]?.TableCount > 0;
    if (!settingsTableExists) {
      console.log('📋 Creating AppSettings table...');
      const createSettingsQuery = `
        CREATE TABLE AppSettings (
          SettingsID INT IDENTITY(1,1) PRIMARY KEY,
          Provider NVARCHAR(20) NOT NULL CHECK (Provider IN ('gemini','openai')),
          UploadExtractionMethod NVARCHAR(10) NOT NULL DEFAULT 'llm' CHECK (UploadExtractionMethod IN ('llm','local')),
          GeminiApiKeyEnc NVARCHAR(MAX) NULL,
          OpenAIApiKeyEnc NVARCHAR(MAX) NULL,
          Enabled BIT NOT NULL DEFAULT 0,
          Model NVARCHAR(100) NULL,
          SharedFolderPath NVARCHAR(500) NULL,
          ProntoSyncEnabled BIT NOT NULL DEFAULT 0,
          ProntoSyncHeaderEnabled BIT NOT NULL DEFAULT 1,
          ProntoSyncItemsEnabled BIT NOT NULL DEFAULT 1,
          ProntoSyncBudgetYear INT NULL,
          ProntoSyncIntervalMinutes INT NOT NULL DEFAULT 60,
          ProntoSyncApply BIT NOT NULL DEFAULT 0,
          ProntoSyncMaxPrfs INT NULL,
          ProntoSyncLimit INT NOT NULL DEFAULT 1000,
          ProntoSyncLogEvery INT NOT NULL DEFAULT 25,
          ProntoHeadless BIT NOT NULL DEFAULT 1,
          ProntoCaptureScreenshots BIT NOT NULL DEFAULT 0,
          ProntoWritePerPoJson BIT NOT NULL DEFAULT 0,
          UpdatedAt DATETIME2 NOT NULL DEFAULT GETDATE()
        )
      `;
      await executeQuery(createSettingsQuery);
      console.log('✅ AppSettings table created');
    }

    const ensureProntoColumns = `
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncEnabled') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncEnabled BIT NOT NULL CONSTRAINT DF_AppSettings_ProntoSyncEnabled DEFAULT 0;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncHeaderEnabled') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncHeaderEnabled BIT NOT NULL CONSTRAINT DF_AppSettings_ProntoSyncHeaderEnabled DEFAULT 1;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncItemsEnabled') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncItemsEnabled BIT NOT NULL CONSTRAINT DF_AppSettings_ProntoSyncItemsEnabled DEFAULT 1;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncBudgetYear') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncBudgetYear INT NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncIntervalMinutes') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncIntervalMinutes INT NOT NULL CONSTRAINT DF_AppSettings_ProntoSyncIntervalMinutes DEFAULT 60;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncApply') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncApply BIT NOT NULL CONSTRAINT DF_AppSettings_ProntoSyncApply DEFAULT 0;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncMaxPrfs') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncMaxPrfs INT NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncLimit') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncLimit INT NOT NULL CONSTRAINT DF_AppSettings_ProntoSyncLimit DEFAULT 1000;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncLogEvery') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncLogEvery INT NOT NULL CONSTRAINT DF_AppSettings_ProntoSyncLogEvery DEFAULT 25;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoHeadless') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoHeadless BIT NOT NULL CONSTRAINT DF_AppSettings_ProntoHeadless DEFAULT 1;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoCaptureScreenshots') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoCaptureScreenshots BIT NOT NULL CONSTRAINT DF_AppSettings_ProntoCaptureScreenshots DEFAULT 0;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoWritePerPoJson') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoWritePerPoJson BIT NOT NULL CONSTRAINT DF_AppSettings_ProntoWritePerPoJson DEFAULT 0;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncRunNowRequestedAt') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncRunNowRequestedAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncRunNowRequestedBy') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncRunNowRequestedBy NVARCHAR(100) NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncLastRunStartedAt') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncLastRunStartedAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncLastRunFinishedAt') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncLastRunFinishedAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncLastRunExitCode') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncLastRunExitCode INT NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncLastRunError') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncLastRunError NVARCHAR(1000) NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncLastRunKind') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncLastRunKind NVARCHAR(20) NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoSyncTimeZone') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoSyncTimeZone NVARCHAR(64) NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoQueueCheckedAt') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoQueueCheckedAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoQueueLastSuccessAt') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoQueueLastSuccessAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoQueueUser') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoQueueUser NVARCHAR(50) NULL;
      IF COL_LENGTH('dbo.AppSettings', 'ProntoQueueError') IS NULL
        ALTER TABLE dbo.AppSettings ADD ProntoQueueError NVARCHAR(1000) NULL;
    `;
    await executeQuery(ensureProntoColumns);

    // Acknowledge requests from the Immediate Action page, same definition as migration 033.
    await executeQuery(`
      IF OBJECT_ID('dbo.ProntoQueueActionRequest', 'U') IS NULL
      BEGIN
        CREATE TABLE dbo.ProntoQueueActionRequest (
          RequestID INT IDENTITY(1,1) PRIMARY KEY,
          OrderNo NVARCHAR(20) NOT NULL,
          Action NVARCHAR(30) NOT NULL CONSTRAINT DF_ProntoQueueActionRequest_Action DEFAULT 'acknowledge',
          PRFID INT NULL,
          RequestedByUserID INT NULL,
          RequestedByName NVARCHAR(200) NULL,
          RequestedAt DATETIME2 NOT NULL,
          Status NVARCHAR(20) NOT NULL CONSTRAINT DF_ProntoQueueActionRequest_Status DEFAULT 'pending'
              CONSTRAINT CK_ProntoQueueActionRequest_Status
              CHECK (Status IN ('pending', 'running', 'done', 'skipped', 'failed', 'unverified')),
          Message NVARCHAR(1000) NULL,
          StartedAt DATETIME2 NULL,
          FinishedAt DATETIME2 NULL
        );
        CREATE INDEX IX_ProntoQueueActionRequest_Status_RequestedAt
          ON dbo.ProntoQueueActionRequest(Status, RequestedAt);
      END
    `);

    // Pronto Immediate Action queue (PO M094), same definition as migration 032.
    await executeQuery(`
      IF OBJECT_ID('dbo.ProntoActionQueue', 'U') IS NULL
        CREATE TABLE dbo.ProntoActionQueue (
          OrderNo NVARCHAR(20) NOT NULL PRIMARY KEY,
          Supplier NVARCHAR(50) NULL,
          Warehouse NVARCHAR(20) NULL,
          DueDate DATE NULL,
          RequestUser NVARCHAR(50) NULL,
          CostCategory NVARCHAR(50) NULL,
          ReqTotal DECIMAL(18,2) NULL,
          Currency NVARCHAR(10) NULL,
          LocalValue DECIMAL(18,2) NULL,
          Auth NVARCHAR(10) NULL,
          ActionGroup NVARCHAR(50) NULL,
          Buyer NVARCHAR(100) NULL,
          StockGroup NVARCHAR(100) NULL,
          Priority NVARCHAR(10) NULL,
          NextActionByJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_ProntoActionQueue_NextActionBy DEFAULT '[]',
          ApprovalsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_ProntoActionQueue_Approvals DEFAULT '[]',
          ReadErrors NVARCHAR(1000) NULL,
          CheckedAt DATETIME2 NOT NULL
        );
    `);

    // When PRF.Status last changed, same definition and backfill as migration 035.
    await executeQuery(`
      IF COL_LENGTH('dbo.PRF', 'StatusChangedAt') IS NULL
        ALTER TABLE dbo.PRF ADD StatusChangedAt DATETIME2 NULL
          CONSTRAINT DF_PRF_StatusChangedAt DEFAULT SYSUTCDATETIME();
    `);
    await executeQuery(`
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
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_PRF_StatusChangedAt' AND object_id = OBJECT_ID('dbo.PRF'))
        CREATE INDEX IX_PRF_StatusChangedAt ON dbo.PRF(StatusChangedAt DESC);
    `);

    // Phase 31 columns, same definition as migration 034.
    await executeQuery(`
      IF COL_LENGTH('dbo.ProntoActionQueue', 'MenuActionsJson') IS NULL
        ALTER TABLE dbo.ProntoActionQueue ADD MenuActionsJson NVARCHAR(1000) NULL;
      IF COL_LENGTH('dbo.ProntoQueueActionRequest', 'Comment') IS NULL
        ALTER TABLE dbo.ProntoQueueActionRequest ADD Comment NVARCHAR(500) NULL;
    `);

    // Follow-up notes (Phase 33), same definition as migration 036.
    await executeQuery(`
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
    `);

    const checkSettingsRow = `SELECT COUNT(*) AS Count FROM AppSettings`;
    const settingsCount = await executeQuery<{ Count: number }>(checkSettingsRow);
    const hasSettingsRow = (settingsCount.recordset[0]?.Count || 0) > 0;
    if (!hasSettingsRow) {
      console.log('🌱 Seeding default AppSettings row...');
      const insertDefault = `
        INSERT INTO AppSettings (Provider, GeminiApiKeyEnc, OpenAIApiKeyEnc, Enabled, Model, SharedFolderPath)
        VALUES (@Provider, NULL, NULL, @Enabled, @Model, NULL)
      `;
      await executeQuery(insertDefault, {
        Provider: 'gemini',
        Enabled: 0,
        Model: 'gemini-2.5-flash'
      });
      console.log('✅ Default AppSettings row inserted');
    }
  } catch (error) {
    console.error('❌ Table creation failed:', error);
    throw error;
  }
};
