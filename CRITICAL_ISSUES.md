# Critical Issues - Implementation Roadmap

This document tracks critical issues identified in the Email SaaS project and provides detailed implementation steps for each.

---

## 🔴 Issue #1: Missing TODO Implementation - Mark as Read

**Priority:** HIGH
**Status:** 🔴 Not Implemented
**Location:** `src/app/mail/thread-display.tsx` (lines 29-30)

### Problem Description

The application currently lacks the ability to mark emails or threads as read/unread. This is a fundamental email client feature that affects:

- User workflow and email management
- Inbox organization
- Email tracking and notifications
- User experience (users can't distinguish between read/unread emails)

### Current State

```typescript
// TODO - take out all the messageIds from the current thread here and call the mark as read fn on them
// TODO - for a Single message handle the mark as read as well!
```

The TODO comments indicate the feature was planned but never implemented.

### Technical Requirements

#### 1. Database Schema Changes

**File:** `prisma/schema.prisma`

Add a `read` field to the `Email` model to track read/unread status:

```prisma
model Email {
  // ... existing fields

  read Boolean @default(false)
  readAt DateTime?

  @@index([read])
  // ... rest of model
}
```

**Why:**

- `read`: Boolean flag for quick filtering of unread emails
- `readAt`: Timestamp for tracking when email was marked as read (useful for analytics)
- Index on `read`: Performance optimization for filtering unread emails

#### 2. Database Migration

**Command to run:**

```bash
npm run db:generate
```

**Migration name:** `add_email_read_status`

This will create a new migration file in `prisma/migrations/` and update the Prisma client.

#### 3. API Endpoints (tRPC Router)

**File:** `src/server/api/routers/account.ts`

Add the following procedures:

##### 3.1. Mark Single Email as Read

```typescript
markEmailAsRead: privateProcedure
  .input(
    z.object({
      emailId: z.string(),
      read: z.boolean(),
    })
  )
  .mutation(async ({ ctx, input }) => {
    const { emailId, read } = input;

    // Get the email to verify ownership via account
    const email = await ctx.db.email.findUnique({
      where: { id: emailId },
      include: {
        thread: {
          include: {
            account: true,
          },
        },
      },
    });

    if (!email) {
      throw new Error("Email not found");
    }

    // Verify user owns this email account
    if (email.thread.account.userId !== ctx.auth.userId) {
      throw new Error("Unauthorized");
    }

    // Update the email
    const updatedEmail = await ctx.db.email.update({
      where: { id: emailId },
      data: {
        read,
        readAt: read ? new Date() : null,
      },
    });

    return updatedEmail;
  }),
```

##### 3.2. Mark Thread as Read (All Emails in Thread)

```typescript
markThreadAsRead: privateProcedure
  .input(
    z.object({
      threadId: z.string(),
      read: z.boolean(),
    })
  )
  .mutation(async ({ ctx, input }) => {
    const { threadId, read } = input;

    // Get the thread to verify ownership
    const thread = await ctx.db.thread.findUnique({
      where: { id: threadId },
      include: {
        account: true,
        emails: true,
      },
    });

    if (!thread) {
      throw new Error("Thread not found");
    }

    // Verify user owns this thread
    if (thread.account.userId !== ctx.auth.userId) {
      throw new Error("Unauthorized");
    }

    // Update all emails in the thread
    const updatedEmails = await ctx.db.email.updateMany({
      where: { threadId },
      data: {
        read,
        readAt: read ? new Date() : null,
      },
    });

    return {
      threadId,
      updatedCount: updatedEmails.count,
    };
  }),
```

##### 3.3. Mark Multiple Emails as Read (Bulk Operation)

```typescript
markEmailsAsRead: privateProcedure
  .input(
    z.object({
      emailIds: z.array(z.string()),
      read: z.boolean(),
    })
  )
  .mutation(async ({ ctx, input }) => {
    const { emailIds, read } = input;

    // Verify all emails belong to user's accounts
    const emails = await ctx.db.email.findMany({
      where: {
        id: { in: emailIds },
      },
      include: {
        thread: {
          include: {
            account: true,
          },
        },
      },
    });

    // Check authorization
    const unauthorized = emails.some(
      (email) => email.thread.account.userId !== ctx.auth.userId
    );

    if (unauthorized) {
      throw new Error("Unauthorized access to one or more emails");
    }

    // Update emails
    const result = await ctx.db.email.updateMany({
      where: {
        id: { in: emailIds },
      },
      data: {
        read,
        readAt: read ? new Date() : null,
      },
    });

    return {
      updatedCount: result.count,
    };
  }),
```

#### 4. Frontend Hook

**File:** `src/hooks/use-mark-read.ts` (NEW FILE)

Create a custom hook to handle marking emails as read:

```typescript
import { api } from "@/trpc/react";
import { useToast } from "@/components/ui/use-toast";

export function useMarkRead() {
  const { toast } = useToast();
  const utils = api.useUtils();

  // Mark single email
  const markEmail = api.account.markEmailAsRead.useMutation({
    onSuccess: () => {
      // Invalidate queries to refetch threads
      utils.account.getThreads.invalidate();
    },
    onError: (error) => {
      toast({
        title: "Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Mark thread
  const markThread = api.account.markThreadAsRead.useMutation({
    onSuccess: () => {
      utils.account.getThreads.invalidate();
      toast({
        title: "Success",
        description: "Thread marked as read",
      });
    },
    onError: (error) => {
      toast({
        title: "Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Mark multiple emails
  const markEmails = api.account.markEmailsAsRead.useMutation({
    onSuccess: (data) => {
      utils.account.getThreads.invalidate();
      toast({
        title: "Success",
        description: `${data.updatedCount} emails marked`,
      });
    },
    onError: (error) => {
      toast({
        title: "Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  return {
    markEmail: markEmail.mutate,
    markThread: markThread.mutate,
    markEmails: markEmails.mutate,
    isLoading:
      markEmail.isPending || markThread.isPending || markEmails.isPending,
  };
}
```

#### 5. UI Updates

##### 5.1. Thread Display Component

**File:** `src/app/mail/thread-display.tsx`

Update the dropdown menu to include "Mark as read/unread":

```typescript
import { useMarkRead } from "@/hooks/use-mark-read";

const ThreadDisplay = (props: Props) => {
  const { threadId, threads } = useThreads();
  const thread = threads?.find((t) => t.id === threadId);
  const { markThread } = useMarkRead();

  // Check if thread has any unread emails
  const hasUnreadEmails = thread?.emails.some((email) => !email.read);

  // Remove the TODO comments and implement functionality
  const handleMarkThreadAsRead = () => {
    if (thread) {
      markThread({ threadId: thread.id, read: true });
    }
  };

  const handleMarkThreadAsUnread = () => {
    if (thread) {
      markThread({ threadId: thread.id, read: false });
    }
  };

  return (
    // ... existing JSX
    <DropdownMenuContent>
      <DropdownMenuItem onClick={handleMarkThreadAsUnread}>
        Mark as unread
      </DropdownMenuItem>
      <DropdownMenuItem onClick={handleMarkThreadAsRead}>
        Mark as read
      </DropdownMenuItem>
      <DropdownMenuItem>Star Thread</DropdownMenuItem>
      <DropdownMenuItem>Add Label</DropdownMenuItem>
      <DropdownMenuItem>Mute Thread</DropdownMenuItem>
    </DropdownMenuContent>
  );
};
```

##### 5.2. Thread List Component

**File:** `src/app/mail/thread-list.tsx`

Add visual indicator for unread emails:

```typescript
// Add unread indicator
const hasUnreadEmails = thread.emails.some((email) => !email.read);

// In the JSX:
<div className={cn(
  "flex flex-col items-start gap-2 rounded-lg border p-3 text-left text-sm transition-all hover:bg-accent",
  selected && "bg-muted",
  hasUnreadEmails && "font-bold" // Bold text for unread threads
)}>
  {hasUnreadEmails && (
    <div className="h-2 w-2 rounded-full bg-blue-500" /> // Blue dot indicator
  )}
  {/* ... rest of thread display */}
</div>
```

##### 5.3. Email Display Component

**File:** `src/app/mail/email-display.tsx`

Add automatic mark as read when email is viewed:

```typescript
import { useEffect } from "react";
import { useMarkRead } from "@/hooks/use-mark-read";

const EmailDisplay = ({ email }) => {
  const { markEmail } = useMarkRead();

  // Automatically mark as read when viewed
  useEffect(() => {
    if (email && !email.read) {
      // Debounce to avoid marking as read immediately
      const timer = setTimeout(() => {
        markEmail({ emailId: email.id, read: true });
      }, 1000); // Mark as read after 1 second

      return () => clearTimeout(timer);
    }
  }, [email?.id]);

  // ... rest of component
};
```

#### 6. Update getThreads Query

**File:** `src/server/api/routers/account.ts`

Ensure the `getThreads` query includes the `read` status:

```typescript
getThreads: privateProcedure
  .input(/* ... existing input */)
  .query(async ({ ctx, input }) => {
    // ... existing code

    return await ctx.db.thread.findMany({
      // ... existing where clause
      include: {
        emails: {
          orderBy: { sentAt: "asc" },
          select: {
            // ... existing fields
            read: true,        // ADD THIS
            readAt: true,      // ADD THIS
          },
        },
      },
      // ... rest of query
    });
  }),
```

#### 7. Keyboard Shortcut (Optional Enhancement)

**File:** `src/components/k-bar/index.tsx`

Add keyboard shortcut for marking threads as read:

```typescript
{
  id: "markAsReadAction",
  name: "Mark as Read",
  shortcut: ["e"],
  keywords: "read mark email",
  section: "Actions",
  subtitle: "Mark current thread as read",
  perform: () => {
    if (threadId) {
      markThread({ threadId, read: true });
    }
  },
},
{
  id: "markAsUnreadAction",
  name: "Mark as Unread",
  shortcut: ["u"],
  keywords: "unread mark email",
  section: "Actions",
  subtitle: "Mark current thread as unread",
  perform: () => {
    if (threadId) {
      markThread({ threadId, read: false });
    }
  },
},
```

### Implementation Steps (In Order)

1. ✅ **Update Prisma Schema**

   - Add `read` and `readAt` fields to Email model
   - Add index on `read` field

2. ✅ **Run Database Migration**

   ```bash
   npm run db:generate
   ```

3. ✅ **Add tRPC Procedures**

   - Implement `markEmailAsRead`
   - Implement `markThreadAsRead`
   - Implement `markEmailsAsRead` (bulk)

4. ✅ **Create Custom Hook**

   - Create `src/hooks/use-mark-read.ts`
   - Implement mutation handlers with optimistic updates

5. ✅ **Update UI Components**

   - Update `thread-display.tsx` - Add mark as read/unread actions
   - Update `thread-list.tsx` - Add visual indicators for unread
   - Update `email-display.tsx` - Auto-mark as read on view

6. ✅ **Update Queries**

   - Modify `getThreads` to include read status
   - Test data fetching

7. ✅ **Add Keyboard Shortcuts** (Optional)

   - Update KBar configuration

8. ✅ **Testing**
   - Test marking single email as read/unread
   - Test marking entire thread as read/unread
   - Test visual indicators
   - Test auto-mark on view
   - Test keyboard shortcuts

### Expected Behavior After Implementation

- **Thread List View:**

  - Unread threads shown in bold with blue dot indicator
  - Read threads shown in regular font weight

- **Thread Display:**

  - Dropdown menu has functional "Mark as read/unread" options
  - Clicking marks all emails in thread

- **Email Viewing:**

  - Opening an email automatically marks it as read after 1 second

- **Keyboard Shortcuts:**
  - Press 'E' to mark current thread as read
  - Press 'U' to mark current thread as unread

### Testing Checklist

- [ ] Database migration runs successfully
- [ ] Can mark single email as read via API
- [ ] Can mark thread as read via API
- [ ] Visual indicators appear for unread emails
- [ ] Dropdown menu actions work correctly
- [ ] Auto-mark on view works (1 second delay)
- [ ] Keyboard shortcuts work
- [ ] Unread count updates in real-time
- [ ] Authorization checks prevent unauthorized access
- [ ] Performance is acceptable with large email volumes

### Potential Issues & Considerations

1. **Performance:** With large email volumes, marking threads with 100+ emails might be slow

   - Solution: Consider background job or optimize with database batch updates

2. **Race Conditions:** Multiple tabs/devices might conflict

   - Solution: Implement optimistic updates with conflict resolution

3. **Sync with Email Provider:** Aurinko API might have its own read status

   - Solution: Consider syncing read status back to email provider

4. **Notification Systems:** Future notification features might need read status
   - Solution: Schema already supports this with `readAt` timestamp

### Files to Create/Modify

**New Files:**

- `src/hooks/use-mark-read.ts`

**Modified Files:**

- `prisma/schema.prisma`
- `src/server/api/routers/account.ts`
- `src/app/mail/thread-display.tsx`
- `src/app/mail/thread-list.tsx`
- `src/app/mail/email-display.tsx`
- `src/components/k-bar/index.tsx` (optional)

### Dependencies

No new dependencies required. Uses existing:

- tRPC for API
- Prisma for database
- React Query for state management

---

## 🟡 Issue #2: Sequential Email Sync (Performance Bottleneck)

**Priority:** HIGH
**Status:** 🔴 Not Implemented
**Location:** `src/lib/sync-to-db.ts:33-42`

### Problem Description

Emails are currently synced one-by-one sequentially, causing slow initial sync times.

_(Details to be added after Issue #1 is approved and implemented)_

---

## 🟡 Issue #3: No Error Recovery in Sync Process

**Priority:** HIGH
**Status:** 🔴 Not Implemented

_(Details to be added after Issue #2 is approved and implemented)_

---

## 🟡 Issue #4: Inconsistent Error Logging

**Priority:** HIGH
**Status:** 🔴 Not Implemented

_(Details to be added after Issue #3 is approved and implemented)_

---

## 🟡 Issue #5: No Rate Limiting

**Priority:** HIGH
**Status:** 🔴 Not Implemented

_(Details to be added after Issue #4 is approved and implemented)_

---

## 🟡 Issue #6: Missing Input Validation

**Priority:** HIGH
**Status:** 🔴 Not Implemented

_(Details to be added after Issue #5 is approved and implemented)_

---

## 🟡 Issue #7: No Webhook Signature Verification

**Priority:** CRITICAL (Security)
**Status:** 🔴 Not Implemented

_(Details to be added after Issue #6 is approved and implemented)_

---

## Progress Tracker

- [ ] Issue #1: Mark as Read Implementation
- [ ] Issue #2: Sequential Email Sync Optimization
- [ ] Issue #3: Error Recovery in Sync
- [ ] Issue #4: Consistent Error Logging
- [ ] Issue #5: Rate Limiting
- [ ] Issue #6: Input Validation
- [ ] Issue #7: Webhook Signature Verification

**Last Updated:** October 6, 2025
