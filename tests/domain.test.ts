import assert from "node:assert/strict";
import test from "node:test";
// Node's built-in TypeScript execution needs the actual extension.
// @ts-ignore TS5097: no emit; tests run using --experimental-strip-types.
import { ACTORS, DEFAULT_ROUTING, canAccessTicket, canManageTicket, makeSampleTickets, nextDueAt, routeTicket, validateTicketInput } from "../lib/domain.ts";
// @ts-ignore TS5097: see runtime import above.
import type { Actor, Ticket } from "../lib/domain.ts";

const now = "2026-11-30T10:00:00.000Z";
const tickets = makeSampleTickets(now);
const actor = (id: string): Actor => ACTORS.find((item: Actor) => item.id === id)!;
const ticket = (category: string): Ticket => tickets.find((item: Ticket) => item.category === category)!;

test("students can access only their own tickets and cannot manage them", () => {
  assert.equal(canAccessTicket(actor("student-maya"), ticket("fees")), true);
  assert.equal(canAccessTicket(actor("student-arjun"), ticket("fees")), false);
  assert.equal(canAccessTicket(actor("student-maya"), ticket("academics")), false);
  assert.equal(canManageTicket(actor("student-maya"), ticket("fees")), false);
});

test("staff access requires both the responsible team and department", () => {
  assert.equal(canAccessTicket(actor("staff-accounts"), ticket("fees")), true);
  assert.equal(canAccessTicket(actor("staff-faculty"), ticket("fees")), false);
  assert.equal(canManageTicket(actor("staff-faculty"), ticket("attendance")), true);
  assert.equal(canAccessTicket(actor("staff-faculty"), { ...ticket("attendance"), department: "ECE" }), false);
  assert.equal(canAccessTicket(actor("staff-accounts"), { ...ticket("fees"), department: "ECE" }), true);
});

test("an assignee id cannot bypass department or team access", () => {
  assert.equal(canAccessTicket(actor("staff-faculty"), { ...ticket("fees"), assigneeId: "staff-faculty" }), false);
  assert.equal(canAccessTicket(actor("staff-faculty"), { ...ticket("attendance"), department: "ECE", assigneeId: "staff-faculty" }), false);
});

test("teaching concerns are restricted to the author and department HOD", () => {
  const concern = ticket("teaching");
  assert.equal(canAccessTicket(actor("student-maya"), concern), true);
  assert.equal(canManageTicket(actor("staff-hod"), concern), true);
  assert.equal(canAccessTicket(actor("coordinator"), concern), false);
  assert.equal(canAccessTicket(actor("staff-faculty"), concern), false);
  assert.equal(canAccessTicket(actor("student-arjun"), concern), false);
  assert.equal(canAccessTicket(actor("staff-hod"), { ...concern, department: "ECE" }), false);
  assert.equal(canAccessTicket(actor("staff-faculty"), { ...concern, assignedTeam: "Faculty", assigneeId: "staff-faculty" }), false);
  assert.equal(canAccessTicket(actor("coordinator"), ticket("fees")), true);
});

test("routing selects the appropriate team and eligible demo staff", () => {
  assert.deepEqual(routeTicket("fees", "ECE"), { assignedTeam: "Accounts", assigneeId: "staff-accounts" });
  assert.deepEqual(routeTicket("certificates", "CSE"), { assignedTeam: "Administration", assigneeId: "staff-admin" });
  assert.deepEqual(routeTicket("labs", "CSE"), { assignedTeam: "Lab Support", assigneeId: "staff-lab" });
  assert.deepEqual(routeTicket("attendance", "ECE"), { assignedTeam: "Faculty", assigneeId: null });
  assert.deepEqual(routeTicket("teaching", "CSE"), { assignedTeam: "HOD", assigneeId: "staff-hod" });
  assert.deepEqual(routeTicket("labs", "CSE", { ...DEFAULT_ROUTING, labs: "HOD" }), { assignedTeam: "HOD", assigneeId: "staff-hod" });
});

test("routing refuses invalid departments, teams and unsafe teaching routing", () => {
  assert.throws(() => routeTicket("fees", "Unknown"), /department/);
  assert.throws(() => routeTicket("fees", "CSE", { ...DEFAULT_ROUTING, fees: "Student" }), /team/);
  assert.throws(() => routeTicket("teaching", "CSE", { ...DEFAULT_ROUTING, teaching: "Faculty" }), /HOD/);
  assert.throws(() => routeTicket("fees", "CSE", { ...DEFAULT_ROUTING, teaching: "Faculty" }), /HOD/);
});

const valid = { title: "Fee status mismatch", description: "I paid my semester fee but the portal still shows it as unpaid.", category: "fees", department: "CSE", priority: "normal" };

test("input is trimmed and client-supplied authority fields are discarded", () => {
  const parsed = validateTicketInput({ ...valid, title: `  ${valid.title}  `, subject: "  Fee payment  ", createdById: "student-arjun", assignedTeam: "Faculty", status: "resolved" });
  assert.equal(parsed.title, valid.title);
  assert.equal(parsed.subject, "Fee payment");
  assert.equal("createdById" in parsed, false);
  assert.equal("assignedTeam" in parsed, false);
  assert.equal("status" in parsed, false);
  assert.equal(validateTicketInput(valid).subject, "");
});

test("input validation rejects malformed and oversized requests", () => {
  assert.throws(() => validateTicketInput(null), /details/);
  assert.throws(() => validateTicketInput([]), /details/);
  assert.throws(() => validateTicketInput({ ...valid, title: "     " }), /title/);
  assert.throws(() => validateTicketInput({ ...valid, title: "A".repeat(141) }), /title/);
  assert.throws(() => validateTicketInput({ ...valid, description: "Too short" }), /Describe/);
  assert.throws(() => validateTicketInput({ ...valid, description: "A".repeat(4001) }), /4,000/);
  assert.throws(() => validateTicketInput({ ...valid, category: "toString" }), /category/);
  assert.throws(() => validateTicketInput({ ...valid, department: "Unknown" }), /department/);
  assert.throws(() => validateTicketInput({ ...valid, priority: "critical" }), /priority/);
  assert.throws(() => validateTicketInput({ ...valid, subject: 12 }), /text/);
  assert.throws(() => validateTicketInput({ ...valid, subject: "A".repeat(121) }), /120/);
});

test("deadlines use documented elapsed hours across date boundaries", () => {
  assert.equal(nextDueAt("urgent", now), "2026-12-01T10:00:00.000Z");
  assert.equal(nextDueAt("normal", now), "2026-12-03T10:00:00.000Z");
  assert.throws(() => nextDueAt("normal", "invalid"), /date/);
});

test("sample data covers an overdue case, a resolved case and separate student ownership", () => {
  assert.equal(tickets.length, 6);
  assert.equal(tickets.filter((item: Ticket) => item.createdById === "student-maya").length, 5);
  assert.equal(tickets.filter((item: Ticket) => item.createdById === "student-arjun").length, 1);
  assert.ok(tickets.some((item: Ticket) => item.status !== "resolved" && item.dueAt < now));
  assert.ok(tickets.some((item: Ticket) => item.status === "resolved"));
  assert.ok(tickets.every((item: Ticket) => item.description.startsWith("Sample")));
  assert.equal(new Set(tickets.map((item: Ticket) => item.id)).size, tickets.length);
});
