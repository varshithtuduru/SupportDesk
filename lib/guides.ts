// Fictional procedures for the demo, not policies of any real college.
export const GUIDES = [
  { id: "fee-check", title: "Payment made, but the balance is still pending?", category: "fees", body: "Sample procedure: create a Fees request with the payment date, amount, and transaction reference. Attach a receipt if available. An accounts officer must verify the official payment record before confirming a correction. Never share a card PIN, password, or OTP." },
  { id: "certificate", title: "Request a student certificate", category: "certificates", body: "Sample procedure: tell the administrative office which certificate you need, its purpose, and any genuine deadline. The office will confirm eligibility, required documents, and collection details. Submitting a request does not mean a certificate has been issued." },
  { id: "attendance", title: "Ask for an attendance correction", category: "attendance", body: "Sample procedure: specify the subject, class date, and the discrepancy. The faculty member checks the class record and records a decision. Any approved change must be made in the college's authorised attendance system." },
  { id: "labs", title: "Report a lab problem clearly", category: "labs", body: "Sample procedure: include the lab name, workstation or equipment identifier, and the problem you observed. Routine equipment and software issues go to Lab Support. If there is an immediate physical hazard, contact the lab supervisor directly." },
  { id: "teaching", title: "Raise a teaching-related concern", category: "teaching", body: "Sample procedure: select Teaching concern and describe the issue factually. This category is restricted to the requester and their department HOD. It is not sent to the teacher concerned or included in the general coordinator queue." },
];
export function responseTemplate(category: string, title: string): string {
  const intros: Record<string, string> = {
    fees: "We have received your payment-related request. Please confirm the payment date, amount, and transaction reference if these are not already included. Our accounts team will check the official transaction record before confirming the outcome.",
    certificates: "We have received your certificate request. Please confirm the certificate type, purpose, and required date. The administrative team will check the requirements and share the next step.",
    academics: "We have received your subject-related question. Please include the subject name and the specific topic or question you need help with. The relevant faculty member will review it.",
    attendance: "We have received your attendance-correction request. Please include the subject, class date, and the discrepancy. The responsible faculty member will check the official record and explain the decision.",
    labs: "We have received your lab report. Please include the lab name and equipment or workstation number. Lab Support will investigate and share an update.",
    teaching: "Your concern has been received for review by the department HOD. Please include the relevant course and factual details. Access to this request is restricted.",
  };
  return `Regarding: ${title}\n\n${intros[category] ?? "We have received your request and will review the information provided."}\n\nWe will update this request once the review is complete.`;
}
