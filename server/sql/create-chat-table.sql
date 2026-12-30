-- Run this as SQL admin to create the chat_messages table
-- This enables the in-app chat feature for version 1.2.0

USE RESENS_TimeTracker;
GO

IF OBJECT_ID(N'dbo.chat_messages', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.chat_messages (
        id         INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_chat_messages PRIMARY KEY,
        from_nom   NVARCHAR(200) NOT NULL,
        to_nom     NVARCHAR(200) NOT NULL,
        message    NVARCHAR(MAX) NOT NULL,
        created_at NVARCHAR(30)  NOT NULL,
        is_read    BIT NOT NULL CONSTRAINT DF_chat_messages_is_read DEFAULT (0)
    );
    PRINT 'Table chat_messages created successfully.';
END
ELSE
BEGIN
    PRINT 'Table chat_messages already exists.';
END
GO
