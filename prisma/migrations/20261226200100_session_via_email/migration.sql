-- Sessions started from an emailed link may set a new password for a short while without the old one.
ALTER TABLE "Session" ADD COLUMN "viaEmail" BOOLEAN NOT NULL DEFAULT false;
