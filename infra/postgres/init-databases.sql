-- Ensures separate service databases exist on fresh PostgreSQL installations
SELECT 'CREATE DATABASE exam_ops_db'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'exam_ops_db')\gexec

SELECT 'CREATE DATABASE result_db'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'result_db')\gexec

SELECT 'CREATE DATABASE notification_db'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'notification_db')\gexec
