import type { AuditQuery, AuditService } from "@/api";

export interface AuditForm {
  service: AuditService | "";
  actor: string;
  action: string;
  entity: string;
  from: string;
  to: string;
}

export const AUDIT_PAGE = 50;

/** Trim and leave out empty values. Nothing is validated here: the server's 422 shows. */
export function toAuditQuery(form: AuditForm, offset: number): AuditQuery {
  const query: AuditQuery = {};
  if (form.service) query.service = form.service;
  const actor = form.actor.trim();
  const action = form.action.trim();
  const entity = form.entity.trim();
  if (actor) query.actor = actor;
  if (action) query.action = action;
  if (entity) query.entity = entity;
  if (form.from) query.from = form.from;
  if (form.to) query.to = form.to;
  return { ...query, limit: AUDIT_PAGE, offset };
}
