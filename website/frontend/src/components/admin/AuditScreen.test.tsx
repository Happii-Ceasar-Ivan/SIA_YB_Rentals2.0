import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiProblem, type AuditItem } from "@/api";
import { AuditScreen } from "./AuditScreen";

vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({
    status: "authenticated",
    user: { role: "it_admin", name: "Felix Ong", branch: null },
  }),
}));
vi.mock("@/config", () => ({ useMocks: true }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const row: AuditItem = {
  service: "customer",
  id: 1,
  at: "2026-12-02T10:15:00+08:00",
  actor_id: "u-staff-1",
  actor_role: "branch_staff",
  action: "licence.verify",
  entity: "licence",
  entity_id: "lic-1",
  detail: { result: "VERIFIED", reason: "[removed]" },
};
const anonymous: AuditItem = {
  ...row,
  id: 2,
  actor_id: null,
  actor_role: null,
  action: "system.tick",
  entity_id: null,
};

function problem(
  status: number,
  detail?: string,
  errors?: { field?: string; msg?: string }[],
) {
  return new ApiProblem({
    type: "about:blank",
    title: `HTTP ${status}`,
    status,
    detail,
    errors,
  });
}

let list: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  list = vi.spyOn(api, "listAudit").mockResolvedValue({
    items: [row, anonymous],
    total: 2,
    limit: 50,
    offset: 0,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("AuditScreen with the real picker", () => {
  it("uses our picker, never a native date input", async () => {
    const { container } = render(<AuditScreen />);
    await screen.findByText("licence.verify");
    expect(container.querySelector('input[type="date"]')).toBeNull();
    expect(screen.getByRole("button", { name: /^From/ })).toBeInTheDocument();
  });
});

describe("AuditScreen", () => {
  it("renders rows with actor, entity, time and detail as sent", async () => {
    const { container } = render(<AuditScreen />);
    await screen.findByText("licence.verify");
    expect(screen.getByRole("table")).toHaveAccessibleName(
      /Audit entries, showing 1.2 of 2/,
    );
    expect(screen.getAllByText("Not given")).toHaveLength(2); // actor id and role
    expect(screen.getByText("u-staff-1")).toBeInTheDocument();
    expect(screen.getAllByText("VERIFIED")).toHaveLength(2);
    expect(screen.getAllByText("[removed]")).toHaveLength(2);
    expect(container.querySelector("time[datetime]")).not.toBeNull();
    expect(list).toHaveBeenCalledWith({ limit: 50, offset: 0 });
  });

  it("applies the filters once and clears the dates", async () => {
    const user = userEvent.setup();
    render(<AuditScreen />);
    await screen.findByText("licence.verify");
    await user.selectOptions(screen.getByLabelText("Service"), "customer");
    await user.type(screen.getByLabelText("Action starts with"), "user.");
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(list).toHaveBeenLastCalledWith({
      service: "customer",
      action: "user.",
      limit: 50,
      offset: 0,
    });
    expect(window.location.search).toBe("");
  });

  it("shows the server's 422 message", async () => {
    list.mockRejectedValue(
      problem(422, undefined, [
        { field: "query.offset", msg: "offset + limit must be at most 1000" },
      ]),
    );
    render(<AuditScreen />);
    expect(
      await screen.findAllByText(/offset \+ limit must be at most 1000/),
    ).not.toHaveLength(0);
  });

  it("shows a 503 detail naming the service", async () => {
    list.mockRejectedValue(problem(503, "billing did not answer"));
    render(<AuditScreen />);
    expect(
      await screen.findByText("billing did not answer"),
    ).toBeInTheDocument();
  });

  it("shows the lockout panel on a 403", async () => {
    list.mockRejectedValue(problem(403));
    render(<AuditScreen />);
    expect(
      await screen.findByText(
        "This account can no longer use the IT admin tools.",
      ),
    ).toBeInTheDocument();
  });

  it("says when nothing matches", async () => {
    list.mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 });
    render(<AuditScreen />);
    expect(
      await screen.findByText("No audit entries match these filters."),
    ).toBeInTheDocument();
  });
});
