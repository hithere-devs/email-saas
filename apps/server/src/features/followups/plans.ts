import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db";
import { type FollowUpStep, followUpPlan } from "../../db/schema";

export type Plan = typeof followUpPlan.$inferSelect;

export const stepShape = z
  .object({
    days: z.number().int().min(1).max(60),
    when: z.enum(["unanswered", "unopened", "opened", "clicked"]),
    write: z.enum(["ai", "guided", "fixed"]),
    text: z.string().trim().max(4000),
    subject: z.string().trim().max(200),
  })
  .refine((s) => s.write === "ai" || s.text.length > 0, "Write what this step should say.");
export const planShape = z.object({
  name: z.string().trim().min(1, "Give the plan a name.").max(60),
  steps: z.array(stepShape).min(1, "A plan needs at least one step.").max(6),
});

const step = (days: number, rest: Partial<FollowUpStep> = {}): FollowUpStep => ({
  days,
  when: "unanswered",
  write: "ai",
  text: "",
  subject: "",
  ...rest,
});

/** What everyone starts with. They are ordinary plans, so they can be changed or thrown away. */
const starters: { key: string; name: string; steps: FollowUpStep[] }[] = [
  { key: "gentle", name: "Gentle nudge", steps: [step(3), step(7)] },
  {
    key: "outreach",
    name: "Reaching out",
    steps: [
      step(3, {
        when: "unopened",
        write: "guided",
        text: "They may not have seen the first email. Say in a fresh way, in three sentences at most, why this is worth their time.",
        subject: "Quick question about {subject}",
      }),
      step(3, {
        when: "opened",
        write: "guided",
        text: "Add one new useful point that was not in the earlier emails, then ask one question that is easy to answer.",
      }),
      step(6, {
        write: "guided",
        text: "Say kindly that this is the last email about it, and that they can write back whenever it suits them.",
      }),
    ],
  },
  {
    key: "reminder",
    name: "Something is due",
    steps: [
      step(2, {
        write: "fixed",
        text: "Hi {first name},\n\nA short reminder about my email from {date}. Could you have a look when you get a moment?\n\nThank you",
      }),
      step(3, {
        write: "guided",
        text: "Be friendly but clear: name what is still open and ask for a day by which it will be done.",
      }),
      step(4, {
        write: "guided",
        text: "Say plainly that this is still open and that you need an answer to go on. Offer a call.",
      }),
    ],
  },
];

/** Every plan of theirs, oldest first. Whoever has none gets the starting ones. */
export async function listPlans(db: Db, userId: string): Promise<Plan[]> {
  const all = () =>
    db
      .select()
      .from(followUpPlan)
      .where(eq(followUpPlan.userId, userId))
      .orderBy(asc(followUpPlan.createdAt), asc(followUpPlan.name));
  const found = await all();
  if (found.length) return found;
  // Fixed IDs, so two requests at the same time do not make them twice.
  await db
    .insert(followUpPlan)
    .values(
      starters.map(({ key, name, steps }, i) => ({
        id: `${userId}-${key}`,
        userId,
        name,
        steps,
        createdAt: new Date(Date.now() + i),
      })),
    )
    .onConflictDoNothing();
  return all();
}

export async function savePlan(
  db: Db,
  userId: string,
  { id, ...plan }: { id?: string; name: string; steps: FollowUpStep[] },
) {
  if (!id) {
    const [made] = await db
      .insert(followUpPlan)
      .values({ userId, ...plan })
      .returning();
    return made ?? null;
  }
  const [saved] = await db
    .update(followUpPlan)
    .set({ ...plan, updatedAt: new Date() })
    .where(and(eq(followUpPlan.id, id), eq(followUpPlan.userId, userId)))
    .returning();
  return saved ?? null;
}

/** The last plan stays, because without any there is nothing to choose from. */
export async function deletePlan(db: Db, userId: string, id: string) {
  const plans = await listPlans(db, userId);
  if (plans.length < 2 && plans[0]?.id === id) return "last" as const;
  const [gone] = await db
    .delete(followUpPlan)
    .where(and(eq(followUpPlan.id, id), eq(followUpPlan.userId, userId)))
    .returning({ id: followUpPlan.id });
  return gone ? ("gone" as const) : ("missing" as const);
}

/** The one asked for, or the person's default, or their first. */
export async function choosePlan(
  db: Db,
  userId: string,
  defaultPlanId: string | null,
  wanted?: string | null,
) {
  const plans = await listPlans(db, userId);
  if (wanted) return plans.find((p) => p.id === wanted) ?? null;
  return plans.find((p) => p.id === defaultPlanId) ?? plans[0] ?? null;
}
