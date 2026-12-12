-- Admin soft delete: add the REMOVED report status in its own migration so
-- PostgreSQL commits the new enum value before later migrations use it.
ALTER TYPE "ReportStatus" ADD VALUE IF NOT EXISTS 'REMOVED';
