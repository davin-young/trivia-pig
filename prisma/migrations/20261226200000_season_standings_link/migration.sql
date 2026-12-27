-- The public season standings link (/season/<token>). Null until the host presses Share.
ALTER TABLE "User" ADD COLUMN "seasonToken" TEXT;
CREATE UNIQUE INDEX "User_seasonToken_key" ON "User"("seasonToken");
