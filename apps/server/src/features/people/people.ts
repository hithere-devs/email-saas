import { and, asc, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db";
import {
  mailbox,
  message,
  person,
  personAddress,
  personApart,
  personNote,
  thread,
} from "../../db/schema";
import { inView } from "../../mail/access";
import { automatedPattern } from "../../mail/rules";
import { threadRow } from "../../mail/threads";
import type { FeatureSettings } from "../settings";

export type Settings = FeatureSettings<"people">;
export const cleanAddress = (address: string) => address.trim().toLowerCase();

/** Mail services that anyone can use. What stands behind the @ says nothing about where they work. */
export const openServices =
  "gmail.com googlemail.com outlook.com hotmail.com live.com msn.com yahoo.com yahoo.co.uk yahoo.co.in ymail.com icloud.com me.com mac.com aol.com proton.me protonmail.com pm.me gmx.de gmx.net gmx.com web.de t-online.de mail.com mail.ru yandex.ru yandex.com qq.com 163.com 126.com zoho.com fastmail.com hey.com rediffmail.com tutanota.com homemail.example".split(
    " ",
  );
export const organisationOf = (address: string) => {
  const domain = address.split("@")[1] ?? "";
  return domain && !openServices.includes(domain) ? domain : null;
};

/*
 * Who the people are is worked out from the mail each time. With 20,000 messages and 1,500 people
 * that takes a tenth of a second, and there is no second list that could disagree with the mail.
 */
type Who = Settings["who"];
const list = (items: string[]) =>
  sql.join(
    items.map((item) => sql`${item}`),
    sql`, `,
  );

/** One row for each time someone wrote or was written to, never the owner of the mail. */
function seen(db: Db, userId: string, mailboxId: string | undefined, only?: SQL) {
  return sql`
    select lower(p.value ->> 'address') as address, trim(p.value ->> 'name') as name,
      m.id, m.sent_at, m.outgoing,
      (m.automated or m.unsubscribe_url is not null) as program
    from message m
    inner join thread on thread.id = m.thread_id
    cross join lateral jsonb_array_elements(
      case when m.outgoing then m."to" || m.cc else jsonb_build_array(m."from") end
    ) p(value)
    where ${inView(db, userId, mailboxId, thread.mailboxId)}
      and thread.status not in ('trash', 'spam')
      and lower(p.value ->> 'address') not in (
        select lower(b.address) from mailbox b where b.user_id = ${userId}
      )
      ${only ? sql`and ${only}` : sql``}`;
}
const unattended = sql`(split_part(e.address, '@', 1) || '@') ~* ${automatedPattern}`;
const included: Record<Who, SQL> = {
  written: sql`e.sent > 0`,
  // Someone who was answered is a person, whatever their address looks like.
  people: sql`(e.sent > 0 or (e.human and not ${unattended}))`,
  everyone: sql`true`,
};
const latestName = sql`(array_agg(s.name order by (s.name = '' or s.name = s.address), s.sent_at desc))[1]`;

export type PersonRow = {
  address: string;
  name: string;
  addresses: string[];
  organisation: string | null;
  tags: string[];
  received: number;
  sent: number;
  lastAt: Date;
  /** Since when they wait for an answer from you. */
  waitingSince: Date | null;
  /** When it is time to write again, for those you want to keep in touch with. */
  dueAt: Date | null;
};
export type PeopleQuery = {
  mailboxId?: string;
  who: Who;
  sort: Settings["sort"];
  search?: string;
  tag?: string;
  /** What stands behind the @, or an organisation you typed yourself. */
  organisation?: string;
  /** Only those whose turn it is to be written to. */
  due?: boolean;
  /** Only those without contact since then, or with contact after it. */
  before?: Date;
  after?: Date;
  offset?: number;
  limit?: number;
  now?: Date;
};

/** Everyone with their numbers, as a part of a larger query. */
const everyone = (db: Db, userId: string, mailboxId: string | undefined, who: Who) => sql`
  seen as (${seen(db, userId, mailboxId)}),
  -- First by address, so everything after this works with a few thousand rows at most.
  each as (
    select s.address, ${latestName} as name,
      count(*) filter (where not s.outgoing) as received,
      count(*) filter (where s.outgoing) as sent,
      max(s.sent_at) as last_at, bool_or(not s.outgoing and not s.program) as human
    from seen s group by 1
  ),
  known as (
    select coalesce(pa.person_id, e.address) as key, max(pa.person_id) as person_id,
      (array_agg(e.address order by e.last_at desc))[1] as address,
      array_agg(e.address) as addresses,
      (array_agg(e.name order by (e.name = '' or e.name = e.address), e.last_at desc))[1] as name,
      sum(e.received) as received, sum(e.sent) as sent, max(e.last_at) as last_at
    from each e
    left join person_address pa on pa.user_id = ${userId} and pa.address = e.address
    group by 1
    having bool_or(${included[who]})
  ),
  waiting as (
    select lower(thread.people -> 0 ->> 'address') as address, min(thread.last_message_at) as since
    from thread
    where ${inView(db, userId, mailboxId, thread.mailboxId)}
      and thread.status = 'inbox' and thread.lane = 'reply'
      and (thread.snoozed_until is null or thread.snoozed_until <= now())
    group by 1
  ),
  listed as (
    select k.address, k.addresses, coalesce(nullif(pe.name, ''), nullif(k.name, ''), k.address) as name,
      coalesce(nullif(pe.organisation, ''),
        case when split_part(k.address, '@', 2) in (${list(openServices)}) then null
          else split_part(k.address, '@', 2) end) as organisation,
      coalesce(pe.tags, '{}'::text[]) as tags, k.received::int, k.sent::int, k.last_at,
      (select min(w.since) from waiting w where w.address = any(k.addresses)) as waiting_since,
      case when pe.keep_weeks is null then null
        else greatest(k.last_at + make_interval(weeks => pe.keep_weeks), coalesce(pe.quiet_until, k.last_at)) end as due_at
    from known k
    left join person pe on pe.id = k.person_id
  )`;

type Raw = Record<string, unknown>;
const rowsOf = async (db: Db, query: SQL) => {
  const result = (await db.execute(query)) as unknown as Raw[] | { rows: Raw[] };
  return Array.isArray(result) ? result : result.rows;
};
const date = (value: unknown) => (value ? new Date(value as string) : null);
const like = (text: string) => `%${text.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;

const orders: Record<Settings["sort"], SQL> = {
  recent: sql`last_at desc, address`,
  most: sql`received + sent desc, last_at desc, address`,
  name: sql`lower(name), address`,
  waiting: sql`waiting_since asc nulls last, last_at desc, address`,
};

export async function listPeople(db: Db, userId: string, query: PeopleQuery) {
  const { mailboxId, who, sort, offset = 0, limit = 60, now = new Date() } = query;
  const words = (query.search ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 6);
  const where = [
    ...words.map(
      (word) =>
        sql`lower(name || ' ' || array_to_string(addresses, ' ') || ' ' || coalesce(organisation, '') || ' ' || array_to_string(tags, ' ')) like ${like(word)}`,
    ),
    query.tag ? sql`${query.tag} = any(tags)` : null,
    query.organisation ? sql`lower(organisation) = ${query.organisation.toLowerCase()}` : null,
    query.due ? sql`due_at <= ${now.toISOString()}::timestamptz` : null,
    query.before ? sql`last_at < ${query.before.toISOString()}::timestamptz` : null,
    query.after ? sql`last_at >= ${query.after.toISOString()}::timestamptz` : null,
  ].filter((part) => part !== null);
  const found = await rowsOf(
    db,
    sql`with ${everyone(db, userId, mailboxId, who)}
      select *, count(*) over ()::int as total from listed
      ${where.length ? sql`where ${sql.join(where, sql` and `)}` : sql``}
      order by ${query.due ? sql`due_at, address` : orders[sort]}
      limit ${limit} offset ${offset}`,
  );
  const people = found.map(
    (row): PersonRow => ({
      address: row.address as string,
      name: row.name as string,
      addresses: row.addresses as string[],
      organisation: row.organisation as string | null,
      tags: row.tags as string[],
      received: row.received as number,
      sent: row.sent as number,
      lastAt: date(row.last_at) as Date,
      waitingSince: date(row.waiting_since),
      dueAt: date(row.due_at),
    }),
  );
  const total = (found[0]?.total as number | undefined) ?? 0;
  return { people, total, next: offset + people.length < total ? offset + people.length : null };
}

/** What the list can be narrowed down to: tags, and the organisations with the most people. */
export async function peopleFacets(
  db: Db,
  userId: string,
  { mailboxId, who, now = new Date() }: { mailboxId?: string; who: Who; now?: Date },
) {
  const [row] = await rowsOf(
    db,
    sql`with ${everyone(db, userId, mailboxId, who)}
      select
        (select count(*)::int from listed where due_at <= ${now.toISOString()}::timestamptz) as due,
        (select coalesce(jsonb_agg(jsonb_build_object('name', tag, 'count', n) order by n desc, tag), '[]')
          from (select unnest(tags) as tag, count(*) as n from listed group by 1) t) as tags,
        (select coalesce(jsonb_agg(jsonb_build_object('name', organisation, 'count', n) order by n desc, organisation), '[]')
          from (select organisation, count(*) as n from listed where organisation is not null
            group by 1 order by n desc, 1 limit 40) o) as organisations`,
  );
  type Facet = { name: string; count: number };
  return {
    due: (row?.due as number) ?? 0,
    tags: (row?.tags as Facet[]) ?? [],
    organisations: (row?.organisations as Facet[]) ?? [],
  };
}

/* One person. */

/** All addresses of the person who has this one. Without any joining that is the address itself. */
export async function addressesOf(db: Db, userId: string, address: string) {
  const wanted = cleanAddress(address);
  const rows = await db
    .select({ address: personAddress.address, personId: personAddress.personId })
    .from(personAddress)
    .where(
      and(
        eq(personAddress.userId, userId),
        inArray(
          personAddress.personId,
          db
            .select({ id: personAddress.personId })
            .from(personAddress)
            .where(and(eq(personAddress.userId, userId), eq(personAddress.address, wanted))),
        ),
      ),
    )
    .orderBy(asc(personAddress.address));
  return {
    personId: rows[0]?.personId ?? null,
    addresses: rows.length ? rows.map((r) => r.address) : [wanted],
  };
}

/** Messages this person wrote or got. Mail between others that only names them does not count. */
const withThem = (addresses: string[]) => sql`(
  (not ${message.outgoing} and lower(${message.from} ->> 'address') in (${list(addresses)}))
  or (${message.outgoing} and exists (
    select 1 from jsonb_array_elements(${message.to} || ${message.cc}) r
    where lower(r.value ->> 'address') in (${list(addresses)})
  )))`;
const hours = (value: unknown) =>
  value === null || value === undefined ? null : Number(value) / 3600;

export async function getPerson(
  db: Db,
  userId: string,
  address: string,
  { showOpens = true }: { showOpens?: boolean } = {},
) {
  const { personId, addresses } = await addressesOf(db, userId, address);
  const mine = inView(db, userId, undefined, thread.mailboxId);
  const [numbers] = await rowsOf(
    db,
    sql`with seen as (${seen(db, userId, undefined, sql`lower(p.value ->> 'address') in (${list(addresses)})`)}),
      theirs as (select distinct message.thread_id from message
        inner join thread on thread.id = message.thread_id
        where ${mine} and thread.status not in ('trash', 'spam') and ${withThem(addresses)}),
      steps as (
        select m.outgoing, m.sent_at, m.automated,
          lower(m."from" ->> 'address') in (${list(addresses)}) as by_them,
          lag(m.sent_at) over turn as before_at, lag(m.outgoing) over turn as before_out,
          lag(lower(m."from" ->> 'address') in (${list(addresses)})) over turn as before_them
        from message m where m.thread_id in (select thread_id from theirs)
        window turn as (partition by m.thread_id order by m.sent_at)
      ),
      alone as (
        select tr.opens, tr.last_clicked_at from message
        inner join thread on thread.id = message.thread_id
        inner join tracking tr on tr.message_id = message.id
        where ${mine} and message.outgoing and jsonb_array_length(message."to" || message.cc) = 1
          and lower(message."to" -> 0 ->> 'address') in (${list(addresses)})
      )
      select ${latestName} as name, min(sent_at) as first_at, max(sent_at) as last_at,
        (array_agg(outgoing order by sent_at desc))[1] as last_by_you,
        (count(distinct id) filter (where not outgoing))::int as received,
        (count(distinct id) filter (where outgoing))::int as sent,
        (select percentile_cont(0.5) within group (order by extract(epoch from sent_at - before_at))
          from steps where by_them and before_out and not automated) as they_take,
        (select percentile_cont(0.5) within group (order by extract(epoch from sent_at - before_at))
          from steps where outgoing and before_them) as you_take,
        (select count(*)::int from theirs) as conversations,
        (select count(*)::int from alone) as tracked,
        (select (count(*) filter (where opens > 0))::int from alone) as opened,
        (select (count(*) filter (where last_clicked_at is not null))::int from alone) as clicked,
        (select min(thread.last_message_at) from thread where ${mine} and thread.status = 'inbox'
          and thread.lane = 'reply' and lower(thread.people -> 0 ->> 'address') in (${list(addresses)})) as waiting_since
      from seen s`,
  );
  const [saved] = personId ? await db.select().from(person).where(eq(person.id, personId)) : [];
  const lastAt = date(numbers?.last_at);
  if (!saved && !lastAt) return null;
  const notes = personId
    ? await db
        .select({
          id: personNote.id,
          text: personNote.text,
          createdAt: personNote.createdAt,
          updatedAt: personNote.updatedAt,
        })
        .from(personNote)
        .where(eq(personNote.personId, personId))
        .orderBy(desc(personNote.createdAt))
    : [];
  const wanted = cleanAddress(address);
  const main = addresses.includes(wanted) ? wanted : (addresses[0] as string);
  return {
    address: main,
    addresses,
    name: saved?.name || (numbers?.name as string | null) || main,
    ownName: saved?.name ?? null,
    organisation: saved?.organisation || organisationOf(main),
    ownOrganisation: saved?.organisation ?? null,
    tags: saved?.tags ?? [],
    fields: saved?.fields ?? [],
    notes,
    keep: {
      weeks: saved?.keepWeeks ?? null,
      dueAt: dueAt(saved, lastAt),
    },
    about: saved?.about ?? null,
    aboutAt: saved?.aboutAt ?? null,
    numbers: {
      firstAt: date(numbers?.first_at),
      lastAt,
      lastByYou: (numbers?.last_by_you as boolean | null) ?? false,
      received: (numbers?.received as number) ?? 0,
      sent: (numbers?.sent as number) ?? 0,
      conversations: (numbers?.conversations as number) ?? 0,
      theyTakeHours: hours(numbers?.they_take),
      youTakeHours: hours(numbers?.you_take),
      waitingSince: date(numbers?.waiting_since),
      opens: showOpens
        ? {
            tracked: (numbers?.tracked as number) ?? 0,
            opened: (numbers?.opened as number) ?? 0,
            clicked: (numbers?.clicked as number) ?? 0,
          }
        : null,
    },
  };
}
export type PersonPage = NonNullable<Awaited<ReturnType<typeof getPerson>>>;

/** When it is time to write again. A reminder that was put off comes back on its own day. */
export function dueAt(
  saved: { keepWeeks: number | null; quietUntil: Date | null } | undefined,
  lastAt: Date | null,
) {
  if (!saved?.keepWeeks) return null;
  const turn = (lastAt?.getTime() ?? 0) + saved.keepWeeks * 7 * 86_400_000;
  return new Date(Math.max(turn, saved.quietUntil?.getTime() ?? 0));
}

const PAGE = 20;
/** Every conversation with them, in all mailboxes, newest first. */
export async function personThreads(
  db: Db,
  userId: string,
  address: string,
  cursor?: { at: Date; id: string } | null,
) {
  const { addresses } = await addressesOf(db, userId, address);
  const rows = await db
    .select(threadRow)
    .from(thread)
    .where(
      and(
        inView(db, userId, undefined, thread.mailboxId),
        sql`${thread.status} not in ('trash', 'spam')`,
        inArray(
          thread.id,
          db.select({ id: message.threadId }).from(message).where(withThem(addresses)),
        ),
        cursor
          ? sql`(${thread.lastMessageAt}, ${thread.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(thread.lastMessageAt), desc(thread.id))
    .limit(PAGE + 1);
  const threads = rows.slice(0, PAGE);
  const last = threads.at(-1);
  return {
    threads,
    nextCursor: rows.length > PAGE && last ? { at: last.lastMessageAt, id: last.id } : null,
  };
}

/** Files that went between you and them, newest first. */
export async function personFiles(db: Db, userId: string, address: string) {
  const { addresses } = await addressesOf(db, userId, address);
  const { attachment } = await import("../../db/schema");
  return db
    .select({
      id: attachment.id,
      name: attachment.name,
      mimeType: attachment.mimeType,
      size: attachment.size,
      downloadable: sql<boolean>`(${attachment.partId} is not null or ${attachment.fileId} is not null)`,
      threadId: message.threadId,
      outgoing: message.outgoing,
      sentAt: message.sentAt,
    })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        inView(db, userId, undefined, thread.mailboxId),
        sql`${thread.status} not in ('trash', 'spam')`,
        sql`${attachment.contentId} is null`,
        withThem(addresses),
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(100);
}

/* What you write down. */

type Tx = Pick<Db, "select" | "insert" | "update" | "delete">;

/** The row for a person, made when the first thing about them is written down. */
export async function ensurePerson(db: Tx, userId: string, address: string): Promise<string> {
  const wanted = cleanAddress(address);
  const find = async () =>
    (
      await db
        .select({ id: personAddress.personId })
        .from(personAddress)
        .where(and(eq(personAddress.userId, userId), eq(personAddress.address, wanted)))
    )[0]?.id;
  const known = await find();
  if (known) return known;
  const [made] = await db.insert(person).values({ userId }).returning({ id: person.id });
  if (!made) throw new Error("The person was not saved.");
  const [linked] = await db
    .insert(personAddress)
    .values({ userId, address: wanted, personId: made.id })
    .onConflictDoNothing()
    .returning();
  if (linked) return made.id;
  // Someone else was a moment faster. Theirs stays.
  await db.delete(person).where(eq(person.id, made.id));
  return (await find()) as string;
}

export type PersonPatch = Partial<
  Pick<
    typeof person.$inferSelect,
    "name" | "organisation" | "tags" | "fields" | "keepWeeks" | "quietUntil" | "about" | "aboutAt"
  >
>;
export async function updatePerson(db: Db, userId: string, address: string, patch: PersonPatch) {
  const id = await ensurePerson(db, userId, address);
  const change = {
    ...patch,
    ...(patch.tags && { tags: tidyTags(patch.tags) }),
    // A new rhythm starts fresh, without an old pause.
    ...(patch.keepWeeks !== undefined && { quietUntil: null, remindedAt: null }),
    updatedAt: new Date(),
  };
  await db.update(person).set(change).where(eq(person.id, id));
}
export const tidyTags = (tags: string[]) => {
  const seen = new Set<string>();
  return tags
    .map((tag) => tag.replace(/\s+/g, " ").trim().slice(0, 30))
    .filter((tag) => tag && !seen.has(tag.toLowerCase()) && seen.add(tag.toLowerCase()));
};

export async function addNote(db: Db, userId: string, address: string, text: string) {
  const personId = await ensurePerson(db, userId, address);
  const [made] = await db.insert(personNote).values({ personId, text }).returning();
  return made;
}
const ownNote = (db: Db, userId: string, id: string) =>
  and(
    eq(personNote.id, id),
    inArray(
      personNote.personId,
      db.select({ id: person.id }).from(person).where(eq(person.userId, userId)),
    ),
  );
/** Changes a note, or removes it when no text is given. */
export async function changeNote(db: Db, userId: string, id: string, text: string | null) {
  const mine = ownNote(db, userId, id);
  const [found] = text
    ? await db.update(personNote).set({ text, updatedAt: new Date() }).where(mine).returning()
    : await db.delete(personNote).where(mine).returning();
  return Boolean(found);
}

/* One person with several addresses. */

/** Makes two into one. Everything written down about either of them is kept. */
export async function joinPeople(db: Db, userId: string, address: string, other: string) {
  return db.transaction(async (tx) => {
    const into = await ensurePerson(tx, userId, address);
    const from = await ensurePerson(tx, userId, other);
    if (into === from) return into;
    const rows = await tx
      .select()
      .from(person)
      .where(and(eq(person.userId, userId), inArray(person.id, [into, from])))
      .for("update");
    const keep = rows.find((r) => r.id === into);
    const gone = rows.find((r) => r.id === from);
    if (!keep || !gone) throw new Error("One of them no longer exists.");
    const have = new Set(keep.fields.map((f) => f.name.toLowerCase()));
    await tx
      .update(person)
      .set({
        name: keep.name ?? gone.name,
        organisation: keep.organisation ?? gone.organisation,
        tags: tidyTags([...keep.tags, ...gone.tags]),
        fields: [...keep.fields, ...gone.fields.filter((f) => !have.has(f.name.toLowerCase()))],
        keepWeeks: keep.keepWeeks ?? gone.keepWeeks,
        // It was written about only half of their mail.
        about: null,
        aboutAt: null,
        updatedAt: new Date(),
      })
      .where(eq(person.id, into));
    await tx.update(personNote).set({ personId: into }).where(eq(personNote.personId, from));
    await tx.update(personAddress).set({ personId: into }).where(eq(personAddress.personId, from));
    await tx.delete(person).where(eq(person.id, from));
    return into;
  });
}

const pair = (a: string, b: string) => (a < b ? { one: a, other: b } : { one: b, other: a });
export async function keepApart(db: Tx, userId: string, a: string, others: string[]) {
  const values = others.filter((b) => b !== a).map((b) => ({ userId, ...pair(a, b) }));
  if (values.length) await db.insert(personApart).values(values).onConflictDoNothing();
}

/** Takes one address out again. The notes stay with the others, because nobody can tell them apart. */
export async function splitPerson(db: Db, userId: string, address: string) {
  const wanted = cleanAddress(address);
  return db.transaction(async (tx) => {
    const { addresses, personId } = await addressesOf(tx as unknown as Db, userId, wanted);
    if (!personId || addresses.length < 2 || !addresses.includes(wanted)) return false;
    await tx
      .delete(personAddress)
      .where(and(eq(personAddress.userId, userId), eq(personAddress.address, wanted)));
    await tx.update(person).set({ about: null, aboutAt: null }).where(eq(person.id, personId));
    await keepApart(tx, userId, wanted, addresses);
    return true;
  });
}

/** Names that belong to a desk and not to a person, so the same one says nothing. */
const desks =
  /\b(team|support|service|services|info|sales|news|newsletter|billing|customer|help|helpdesk|account|accounts|office|admin|marketing|notifications?|orders?|store|shop|bank|hr|recruiting|careers)\b/i;

/** Addresses that seem to be one person, because the full name is the same. */
export async function likelySame(db: Db, userId: string, address?: string) {
  const [rows, apart] = await Promise.all([
    rowsOf(
      db,
      sql`with ${everyone(db, userId, undefined, "people")}
        select lower(regexp_replace(name, '\\s+', ' ', 'g')) as same,
          jsonb_agg(jsonb_build_object('address', address, 'name', name, 'addresses', addresses, 'count', received + sent) order by received + sent desc) as people
        from listed where name like '% %' and name not like '%@%'
        group by 1 having count(*) between 2 and 5
        limit 200`,
    ),
    db.select().from(personApart).where(eq(personApart.userId, userId)),
  ]);
  const no = new Set(apart.map((p) => `${p.one} ${p.other}`));
  type Same = { address: string; name: string; addresses: string[]; count: number };
  const wanted = address && cleanAddress(address);
  return rows.flatMap((row) => {
    const people = row.people as Same[];
    const [first, ...rest] = people;
    if (!first || desks.test(first.name)) return [];
    const own = wanted ? people.find((p) => p.addresses.includes(wanted)) : first;
    if (!own) return [];
    const others = (wanted ? people.filter((p) => p !== own) : rest).filter((p) => {
      const { one, other } = pair(own.address, p.address);
      return !no.has(`${one} ${other}`);
    });
    return others.length ? [{ person: own, others }] : [];
  });
}

/** For a private server the owner's own addresses are not people. */
export async function isOwnAddress(db: Db, userId: string, address: string) {
  const [own] = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(
      and(eq(mailbox.userId, userId), sql`lower(${mailbox.address}) = ${cleanAddress(address)}`),
    );
  return Boolean(own);
}
