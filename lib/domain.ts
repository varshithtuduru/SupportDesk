/**
 * The rules shared by the UI and server.
 * These actors belong to a private demo workspace, not to a real college.
 * The server must obtain the actor from that workspace before applying these rules.
 */
export type Role = "student" | "staff" | "coordinator";
export type Category = "fees" | "certificates" | "academics" | "attendance" | "labs" | "teaching";
export type Status = "open" | "in_progress" | "awaiting_student" | "resolved";
export type Priority = "normal" | "urgent";
export type Team = "Accounts" | "Administration" | "Faculty" | "Lab Support" | "HOD" | "Support Office";

export type Actor = {
  id: string;
  name: string;
  role: Role;
  team: Team | "Student";
  department: string;
  initials: string;
};

export type Ticket = {
  id: string;
  reference: string;
  title: string;
  description: string;
  category: Category;
  department: string;
  subject: string;
  priority: Priority;
  status: Status;
  assignedTeam: Team;
  assigneeId: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  dueAt: string;
  revision?: number;
  escalated?: number;
};

export const DEPARTMENTS = ["CSE", "ECE", "Mechanical", "Civil", "IT"] as const;
export const TEAMS: Team[] = ["Accounts", "Administration", "Faculty", "Lab Support", "HOD", "Support Office"];

export const ACTORS: Actor[] = [
  { id: "student-maya", name: "Maya Iyer", role: "student", team: "Student", department: "CSE", initials: "MI" },
  { id: "student-arjun", name: "Arjun Rao", role: "student", team: "Student", department: "CSE", initials: "AR" },
  { id: "staff-accounts", name: "Priya Sharma", role: "staff", team: "Accounts", department: "ALL", initials: "PS" },
  { id: "staff-admin", name: "Kiran Reddy", role: "staff", team: "Administration", department: "ALL", initials: "KR" },
  { id: "staff-faculty", name: "Dr. Neha Rao", role: "staff", team: "Faculty", department: "CSE", initials: "NR" },
  { id: "staff-lab", name: "Ravi Kumar", role: "staff", team: "Lab Support", department: "CSE", initials: "RK" },
  { id: "staff-hod", name: "Dr. Meera Nair", role: "staff", team: "HOD", department: "CSE", initials: "MN" },
  { id: "coordinator", name: "Aditi Sen", role: "coordinator", team: "Support Office", department: "ALL", initials: "AS" },
];

export const CATEGORY_INFO: Record<Category, { label: string; team: Team; description: string }> = {
  fees: { label: "Fees & payments", team: "Accounts", description: "Payment status, receipts, and fee discrepancies." },
  certificates: { label: "Certificates", team: "Administration", description: "Bonafide certificates, letters, and document requests." },
  academics: { label: "Study support", team: "Faculty", description: "Subject questions, assignments, and learning materials." },
  attendance: { label: "Attendance", team: "Faculty", description: "Ask faculty to review an attendance entry." },
  labs: { label: "Lab support", team: "Lab Support", description: "Report lab equipment, software, or access problems." },
  teaching: { label: "Teaching concerns", team: "HOD", description: "A restricted request reviewed by your department HOD." },
};

export const STATUS_LABELS: Record<Status, string> = {
  open: "Open",
  in_progress: "In progress",
  awaiting_student: "Awaiting student",
  resolved: "Resolved",
};

export const DEFAULT_ROUTING: Record<Category, Team> = {
  fees: "Accounts",
  certificates: "Administration",
  academics: "Faculty",
  attendance: "Faculty",
  labs: "Lab Support",
  teaching: "HOD",
};

function departmentMatches(actor: Actor, ticketDepartment: string): boolean {
  return actor.department === "ALL" || actor.department === ticketDepartment;
}

/** An assignee id never overrides department/team access. */
export function canAccessTicket(actor: Actor, ticket: Ticket): boolean {
  if (actor.role === "student") return actor.id === ticket.createdById;

  // Teaching complaints are visible to their student author and designated HOD.
  // General coordinators and the subject teacher must not see their contents.
  if (ticket.category === "teaching") {
    return actor.role === "staff"
      && actor.team === "HOD"
      && ticket.assignedTeam === "HOD"
      && departmentMatches(actor, ticket.department);
  }

  if (actor.role === "coordinator") return true;
  return actor.role === "staff"
    && actor.team === ticket.assignedTeam
    && departmentMatches(actor, ticket.department);
}

export function canManageTicket(actor: Actor, ticket: Ticket): boolean {
  return actor.role !== "student" && canAccessTicket(actor, ticket);
}

export function routeTicket(
  category: Category,
  department: string,
  routing: Record<Category, string> = DEFAULT_ROUTING,
  actors: Actor[] = ACTORS,
): { assignedTeam: Team; assigneeId: string | null } {
  if (!Object.prototype.hasOwnProperty.call(CATEGORY_INFO, category)) {
    throw new Error("Choose a valid request category.");
  }
  if (!(DEPARTMENTS as readonly string[]).includes(department)) {
    throw new Error("Choose a valid department.");
  }
  if (routing.teaching !== "HOD") {
    throw new Error("Teaching concerns must remain assigned to the HOD.");
  }
  const assignedTeam = routing[category];
  if (!TEAMS.includes(assignedTeam as Team)) {
    throw new Error("Choose a valid responsible team.");
  }
  const assignee = actors.find((actor) =>
    actor.role !== "student"
    && actor.team === assignedTeam
    && departmentMatches(actor, department),
  );
  return { assignedTeam: assignedTeam as Team, assigneeId: assignee?.id ?? null };
}

/** Demo deadlines use elapsed hours, not a college's business-day calendar. */
export function nextDueAt(priority: Priority, nowISOString: string): string {
  if (priority !== "normal" && priority !== "urgent") throw new Error("Choose a valid priority.");
  const start = Date.parse(nowISOString);
  if (!Number.isFinite(start)) throw new Error("The request date is invalid.");
  return new Date(start + (priority === "urgent" ? 24 : 72) * 60 * 60 * 1000).toISOString();
}

export type TicketInput = {
  title: string;
  description: string;
  category: Category;
  department: string;
  subject: string;
  priority: Priority;
};

export function validateTicketInput(input: unknown): TicketInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Provide the request details.");
  }
  const value = input as Record<string, unknown>;
  if (typeof value.title !== "string") throw new Error("Enter a request title.");
  const title = value.title.trim();
  if (title.length < 6 || title.length > 140) throw new Error("Use a title between 6 and 140 characters.");

  if (typeof value.description !== "string") throw new Error("Describe your request.");
  const description = value.description.trim();
  if (description.length < 20 || description.length > 4000) {
    throw new Error("Describe the issue using between 20 and 4,000 characters.");
  }
  if (typeof value.category !== "string" || !Object.prototype.hasOwnProperty.call(CATEGORY_INFO, value.category)) {
    throw new Error("Choose a valid request category.");
  }
  if (typeof value.department !== "string" || !(DEPARTMENTS as readonly string[]).includes(value.department)) {
    throw new Error("Choose a valid department.");
  }
  if (value.priority !== "normal" && value.priority !== "urgent") {
    throw new Error("Choose normal or urgent priority.");
  }
  if (value.subject !== undefined && typeof value.subject !== "string") {
    throw new Error("Enter the subject or lab as text.");
  }
  const subject = (value.subject as string | undefined)?.trim() ?? "";
  if (subject.length > 120) throw new Error("Keep the subject or lab name within 120 characters.");

  // Return only accepted fields: client-supplied owner, assignment and status are ignored.
  return {
    title,
    description,
    category: value.category as Category,
    department: value.department,
    subject,
    priority: value.priority,
  };
}

/** Six explicitly fictional examples; called when a new demo workspace is created. */
export function makeSampleTickets(nowISO: string): Ticket[] {
  const now = Date.parse(nowISO);
  if (!Number.isFinite(now)) throw new Error("The sample date is invalid.");
  const ago = (hours: number) => new Date(now - hours * 60 * 60 * 1000).toISOString();
  const examples: Array<{
    suffix: string; title: string; description: string; category: Category;
    subject?: string; status: Status; priority?: Priority; age: number; student?: string;
  }> = [
    {
      suffix: "1042", title: "Semester fee paid, status still pending",
      description: "Sample request: I completed the semester fee payment, but the student portal still shows a pending balance. Please review the sample transaction record and advise the next step.",
      category: "fees", status: "in_progress", priority: "urgent", age: 30,
    },
    {
      suffix: "1043", title: "Bonafide certificate for an internship",
      description: "Sample request: I need a bonafide certificate for my internship application. Please let me know which documents I should provide and when I can collect the certificate.",
      category: "certificates", status: "open", age: 6,
    },
    {
      suffix: "1039", title: "Please review my DBMS attendance entry",
      description: "Sample request: I attended the database management class, but the attendance entry shows absent. Please verify the class register before making any correction.",
      category: "attendance", subject: "Database Management Systems", status: "awaiting_student", age: 20,
    },
    {
      suffix: "1034", title: "Database software unavailable in lab",
      description: "Sample request: The database software on a lab workstation would not start during the practical session. The lab team checked the workstation and restored access.",
      category: "labs", subject: "Database lab", status: "resolved", age: 96,
    },
    {
      suffix: "1040", title: "Request to discuss classroom feedback",
      description: "Sample confidential request: I would like to discuss a concern about the pace of lectures with the department HOD. Please arrange a suitable time for a private conversation.",
      category: "teaching", subject: "Computer Science", status: "open", age: 18,
    },
    {
      suffix: "1041", title: "Clarification about the assignment brief",
      description: "Sample request from another student: I need clarification on the expected format of the operating systems assignment before I submit it. Please explain the required sections.",
      category: "academics", subject: "Operating Systems", status: "open", age: 12, student: "student-arjun",
    },
  ];
  return examples.map((item) => {
    const priority = item.priority ?? "normal";
    const createdAt = ago(item.age);
    return {
      id: `sample-${item.suffix}`,
      reference: `SD-${item.suffix}`,
      title: item.title,
      description: item.description,
      category: item.category,
      department: "CSE",
      subject: item.subject ?? "",
      priority,
      status: item.status,
      ...routeTicket(item.category, "CSE"),
      createdById: item.student ?? "student-maya",
      createdAt,
      updatedAt: item.status === "open" ? createdAt : ago(2),
      dueAt: nextDueAt(priority, createdAt),
      revision: 0,
    };
  });
}
