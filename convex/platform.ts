import { query, mutation } from "./_generated/server";
import { v } from "convex/values";

function assertSyncAuthorized(providedSecret?: string) {
  const expected = process.env.CONVEX_SYNC_SECRET;
  if (expected && providedSecret !== expected) {
    throw new Error("Unauthorized Convex sync secret.");
  }
}

export const getFullState = query({
  args: { syncSecret: v.optional(v.string()) },
  handler: async (ctx, args) => {
    assertSyncAuthorized(args.syncSecret);

    const [userDocs, orderDocs, billDocs, logDocs, subDocs] = await Promise.all([
      ctx.db.query("users").collect(),
      ctx.db.query("orders").collect(),
      ctx.db.query("bills").collect(),
      ctx.db.query("emailLogs").collect(),
      ctx.db.query("subscribers").collect()
    ]);

    const users: Record<string, unknown> = {};
    for (const u of userDocs) {
      const { _id, _creationTime, ...rest } = u;
      users[u.email] = rest;
    }

    const orders = orderDocs
      .map(({ _id, _creationTime, ...rest }) => rest)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const bills = billDocs
      .map(({ _id, _creationTime, ...rest }) => rest)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const emailLogs = logDocs
      .map(({ _id, _creationTime, logId, ...rest }) => ({ id: logId, ...rest }))
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt));

    const subscribers = subDocs
      .map(({ _id, _creationTime, ...rest }) => rest)
      .sort((a, b) => a.subscribedAt.localeCompare(b.subscribedAt));

    return { users, orders, bills, emailLogs, subscribers };
  }
});

export const getPublicStats = query({
  args: {},
  handler: async (ctx) => {
    const [billDocs, orderDocs, subDocs, logDocs] = await Promise.all([
      ctx.db.query("bills").collect(),
      ctx.db.query("orders").collect(),
      ctx.db.query("subscribers").collect(),
      ctx.db.query("emailLogs").collect()
    ]);

    let pendingCount = 0;
    let overdueCount = 0;
    let paidCount = 0;
    for (const b of billDocs) {
      if (b.status === "Paid") paidCount += 1;
      else if (b.status === "Overdue") overdueCount += 1;
      else pendingCount += 1;
    }

    return {
      ok: true,
      service: "dpweb-convex-cloud",
      bills: {
        total: billDocs.length,
        pending: pendingCount,
        overdue: overdueCount,
        paid: paidCount
      },
      orders: orderDocs.length,
      subscribers: subDocs.length,
      emailLogs: logDocs.length
    };
  }
});

export const syncSnapshot = mutation({
  args: {
    syncSecret: v.optional(v.string()),
    users: v.array(
      v.object({
        email: v.string(),
        username: v.optional(v.string()),
        name: v.string(),
        phone: v.optional(v.string()),
        address: v.optional(v.string()),
        role: v.optional(v.string()),
        createdAt: v.string(),
        lastLoginAt: v.string()
      })
    ),
    orders: v.array(
      v.object({
        orderId: v.string(),
        email: v.string(),
        username: v.optional(v.string()),
        firstName: v.optional(v.string()),
        lastName: v.optional(v.string()),
        datacenter: v.string(),
        paymentMethod: v.string(),
        items: v.array(
          v.object({
            type: v.string(),
            name: v.string(),
            billing: v.string(),
            basePriceUSD: v.number()
          })
        ),
        totals: v.object({
          subtotalUSD: v.number(),
          discountUSD: v.number(),
          taxUSD: v.number(),
          totalUSD: v.number()
        }),
        status: v.string(),
        nameservers: v.optional(v.array(v.string())),
        createdAt: v.string()
      })
    ),
    bills: v.array(
      v.object({
        billId: v.string(),
        clientUsername: v.optional(v.string()),
        clientName: v.string(),
        email: v.string(),
        phone: v.optional(v.string()),
        description: v.string(),
        billingPeriod: v.optional(v.string()),
        currency: v.string(),
        subtotal: v.number(),
        taxRate: v.number(),
        taxAmount: v.number(),
        totalAmount: v.number(),
        amountPaid: v.number(),
        balanceDue: v.number(),
        dueDate: v.string(),
        status: v.string(),
        issuer: v.optional(v.string()),
        paymentToken: v.string(),
        reminderCount: v.number(),
        lastReminderAt: v.optional(v.union(v.string(), v.null())),
        paymentMethod: v.optional(v.string()),
        paymentReference: v.optional(v.string()),
        paidAt: v.optional(v.union(v.string(), v.null())),
        createdAt: v.string()
      })
    ),
    emailLogs: v.array(
      v.object({
        logId: v.string(),
        kind: v.string(),
        billId: v.string(),
        to: v.string(),
        subject: v.string(),
        reminderType: v.optional(v.string()),
        deliveredVia: v.string(),
        previewUrl: v.optional(v.string()),
        error: v.optional(v.string()),
        sentAt: v.string()
      })
    ),
    subscribers: v.array(
      v.object({
        email: v.string(),
        subscribedAt: v.string()
      })
    )
  },
  handler: async (ctx, args) => {
    assertSyncAuthorized(args.syncSecret);

    for (const u of args.users) {
      const existing = await ctx.db
        .query("users")
        .withIndex("by_email", (q) => q.eq("email", u.email))
        .first();
      if (existing) await ctx.db.patch(existing._id, u);
      else await ctx.db.insert("users", u);
    }

    for (const o of args.orders) {
      const existing = await ctx.db
        .query("orders")
        .withIndex("by_orderId", (q) => q.eq("orderId", o.orderId))
        .first();
      if (existing) await ctx.db.patch(existing._id, o);
      else await ctx.db.insert("orders", o);
    }

    for (const b of args.bills) {
      const existing = await ctx.db
        .query("bills")
        .withIndex("by_billId", (q) => q.eq("billId", b.billId))
        .first();
      if (existing) await ctx.db.patch(existing._id, b);
      else await ctx.db.insert("bills", b);
    }

    for (const l of args.emailLogs) {
      const existing = await ctx.db
        .query("emailLogs")
        .withIndex("by_logId", (q) => q.eq("logId", l.logId))
        .first();
      if (!existing) await ctx.db.insert("emailLogs", l);
    }

    for (const s of args.subscribers) {
      const existing = await ctx.db
        .query("subscribers")
        .withIndex("by_email", (q) => q.eq("email", s.email))
        .first();
      if (!existing) await ctx.db.insert("subscribers", s);
    }

    return { ok: true, syncedAt: new Date().toISOString() };
  }
});
