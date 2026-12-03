-- Message replies and lightweight emoji reactions.
ALTER TABLE "messages" ADD COLUMN "replyToMessageId" TEXT;
CREATE INDEX "messages_replyToMessageId_idx" ON "messages"("replyToMessageId");
ALTER TABLE "messages" ADD CONSTRAINT "messages_replyToMessageId_fkey"
  FOREIGN KEY ("replyToMessageId") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "message_reactions" (
  "messageId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "emoji" VARCHAR(16) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "message_reactions_pkey" PRIMARY KEY ("messageId", "userId", "emoji"),
  CONSTRAINT "message_reactions_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "message_reactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "message_reactions_messageId_emoji_idx" ON "message_reactions"("messageId", "emoji");
CREATE INDEX "message_reactions_userId_createdAt_idx" ON "message_reactions"("userId", "createdAt");
