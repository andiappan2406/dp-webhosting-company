import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  users: defineTable({
    email: v.string(),
    username: v.optional(v.string()),
    name: v.string(),
    phone: v.optional(v.string()),
    address: v.optional(v.string()),
    role: v.optional(v.string()),
    createdAt: v.string(),
    lastLoginAt: v.string()
  }).index("by_email", ["email"]),

  orders: defineTable({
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
    .index("by_orderId", ["orderId"])
    .index("by_email", ["email"]),

  bills: defineTable({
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
    .index("by_billId", ["billId"])
    .index("by_email", ["email"])
    .index("by_status", ["status"]),

  emailLogs: defineTable({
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
    .index("by_logId", ["logId"])
    .index("by_billId", ["billId"]),

  subscribers: defineTable({
    email: v.string(),
    subscribedAt: v.string()
  }).index("by_email", ["email"])
});
