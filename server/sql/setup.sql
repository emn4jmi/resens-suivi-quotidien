:setvar DatabaseName "RESENS_TimeTracker"
:setvar AppLogin "resens_app"
:setvar AppPassword "CHANGE_ME"

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

USE [master];
GO

IF DB_ID(N'$(DatabaseName)') IS NULL
BEGIN
  EXEC(N'CREATE DATABASE [' + '$(DatabaseName)' + N']');
END;
GO

IF SUSER_ID(N'$(AppLogin)') IS NULL
BEGIN
  DECLARE @createLogin NVARCHAR(MAX) =
    N'CREATE LOGIN [' + REPLACE(N'$(AppLogin)', N']', N']]') +
    N'] WITH PASSWORD = N''' + REPLACE(N'$(AppPassword)', N'''', N'''''') +
    N''', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF';
  EXEC(@createLogin);
END;
GO

USE [$(DatabaseName)];
GO

IF OBJECT_ID(N'dbo.users', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.users (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_users PRIMARY KEY,
    nom NVARCHAR(200) NOT NULL,
    poste NVARCHAR(200) NOT NULL,
    last_checkin_date CHAR(10) NULL,
    is_admin BIT NOT NULL CONSTRAINT DF_users_is_admin DEFAULT (0),
    active BIT NOT NULL CONSTRAINT DF_users_active DEFAULT (1),
    CONSTRAINT UQ_users_nom UNIQUE (nom)
  );
END;
GO

IF OBJECT_ID(N'dbo.entries', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.entries (
    id NVARCHAR(100) NOT NULL CONSTRAINT PK_entries PRIMARY KEY,
    [date] CHAR(10) NOT NULL,
    nom NVARCHAR(200) NOT NULL,
    poste NVARCHAR(200) NOT NULL,
    tache NVARCHAR(500) NOT NULL,
    projet NVARCHAR(300) NOT NULL,
    client NVARCHAR(300) NOT NULL CONSTRAINT DF_entries_client DEFAULT (N''),
    heures DECIMAL(8,2) NOT NULL,
    start_time CHAR(5) NULL,
    end_time CHAR(5) NULL,
    collaboration_id NVARCHAR(100) NULL,
    essai NVARCHAR(300) NULL,
    statut NVARCHAR(50) NOT NULL,
    [desc] NVARCHAR(MAX) NULL,
    CONSTRAINT CK_entries_heures CHECK (heures >= 0)
  );

END;
GO

IF COL_LENGTH(N'dbo.entries', N'essai') IS NULL
  ALTER TABLE dbo.entries ADD essai NVARCHAR(300) NULL;
GO

IF COL_LENGTH(N'dbo.entries', N'date_fin') IS NULL
  ALTER TABLE dbo.entries ADD date_fin CHAR(10) NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_entries_date' AND object_id = OBJECT_ID(N'dbo.entries'))
  CREATE INDEX IX_entries_date ON dbo.entries ([date]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_entries_nom_date' AND object_id = OBJECT_ID(N'dbo.entries'))
  CREATE INDEX IX_entries_nom_date ON dbo.entries (nom, [date]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_entries_poste_date' AND object_id = OBJECT_ID(N'dbo.entries'))
  CREATE INDEX IX_entries_poste_date ON dbo.entries (poste, [date]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_entries_collaboration' AND object_id = OBJECT_ID(N'dbo.entries'))
  CREATE INDEX IX_entries_collaboration ON dbo.entries (collaboration_id)
    WHERE collaboration_id IS NOT NULL;
GO

IF OBJECT_ID(N'dbo.projets', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.projets (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_projets PRIMARY KEY,
    nom NVARCHAR(300) NOT NULL,
    CONSTRAINT UQ_projets_nom UNIQUE (nom)
  );
END;
GO

IF DATABASE_PRINCIPAL_ID(N'$(AppLogin)') IS NULL
BEGIN
  DECLARE @createUser NVARCHAR(MAX) =
    N'CREATE USER [' + REPLACE(N'$(AppLogin)', N']', N']]') +
    N'] FOR LOGIN [' + REPLACE(N'$(AppLogin)', N']', N']]') + N']';
  EXEC(@createUser);
END;
GO

IF IS_ROLEMEMBER(N'db_datareader', N'$(AppLogin)') <> 1
  ALTER ROLE [db_datareader] ADD MEMBER [$(AppLogin)];
IF IS_ROLEMEMBER(N'db_datawriter', N'$(AppLogin)') <> 1
  ALTER ROLE [db_datawriter] ADD MEMBER [$(AppLogin)];
IF IS_ROLEMEMBER(N'db_backupoperator', N'$(AppLogin)') <> 1
  ALTER ROLE [db_backupoperator] ADD MEMBER [$(AppLogin)];
GO

-- Notifications table for in-app private messages from Super Admin
IF OBJECT_ID(N'dbo.notifications', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.notifications (
    id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_notifications PRIMARY KEY,
    from_nom NVARCHAR(200) NOT NULL,
    to_nom NVARCHAR(200) NOT NULL,
    subject NVARCHAR(300) NULL,
    message NVARCHAR(MAX) NOT NULL,
    created_at NVARCHAR(30) NOT NULL,
    is_read BIT NOT NULL CONSTRAINT DF_notifications_is_read DEFAULT (0)
  );
END;
GO

IF COL_LENGTH(N'dbo.notifications', N'subject') IS NULL
  ALTER TABLE dbo.notifications ADD subject NVARCHAR(300) NULL;
GO
