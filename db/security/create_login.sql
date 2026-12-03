/*
  Creates the SQL login the IntelliDoc services run as, with rights only in this database (through the intellidoc_app role from migration 0002).
  Run it in SQLCMD mode (SSMS: Query > SQLCMD Mode) or with sqlcmd, as an administrator, after db:migrate has run in the database:
    sqlcmd -S HOST -d <database> -i create_login.sql -v DB_NAME="<database>" LOGIN_NAME="intellidoc_app_login" LOGIN_PASSWORD="<long random password>"
  The password is not kept in this file. Put it in INTELLIDOC_DB in api/.env and ingest/.env, then restart the services. The login needs SQL Server
  authentication (mixed mode). Do not give it db_owner. Use a different account, with rights to change the schema, for db:migrate.
*/
IF SUSER_ID(N'$(LOGIN_NAME)') IS NULL
    CREATE LOGIN [$(LOGIN_NAME)] WITH PASSWORD = N'$(LOGIN_PASSWORD)', DEFAULT_DATABASE = [$(DB_NAME)], CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;
GO
IF DATABASE_PRINCIPAL_ID(N'$(LOGIN_NAME)') IS NULL
    CREATE USER [$(LOGIN_NAME)] FOR LOGIN [$(LOGIN_NAME)];
GO
ALTER ROLE intellidoc_app ADD MEMBER [$(LOGIN_NAME)];
GO
