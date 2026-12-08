import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StaffShell } from "./StaffShell";

const h = vi.hoisted(() => ({
  replace: vi.fn(),
  status: "authenticated",
  role: "branch_staff",
  signOut: vi.fn(),
  pathname: "/desk",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: h.replace }),
  usePathname: () => h.pathname,
}));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({
    status: h.status,
    user: { role: h.role, name: "Carla Santos", branch: "QC" },
    signOut: h.signOut,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  h.status = "authenticated";
  h.role = "branch_staff";
  h.pathname = "/desk";
});

describe("StaffShell", () => {
  it("renders generic staff navigation around its page content", () => {
    render(
      <StaffShell>
        <h1>Staff workspace</h1>
      </StaffShell>,
    );
    expect(screen.getByRole("navigation", { name: "Staff" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute(
      "href",
      "/desk",
    );
    expect(screen.getByText("Carla Santos")).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Staff workspace" }),
    ).toBeVisible();
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("marks the current desk route and offers the licence queue", () => {
    h.pathname = "/desk";
    render(
      <StaffShell nextPath="/desk" branchOnly>
        <h1>Today</h1>
      </StaffShell>,
    );
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Licence queue" })).toHaveAttribute(
      "href",
      "/desk/licences",
    );
  });

  it("returns a signed-out visitor to the requested desk path after login", () => {
    h.status = "anonymous";
    render(
      <StaffShell nextPath="/desk" branchOnly>
        <h1>Today</h1>
      </StaffShell>,
    );
    expect(h.replace).toHaveBeenCalledWith("/login?next=%2Fdesk");
  });

  it("redirects admins away from the branch-only desk routes", () => {
    h.role = "fleet_admin";
    render(
      <StaffShell nextPath="/desk" branchOnly>
        <h1>Today</h1>
      </StaffShell>,
    );
    expect(h.replace).toHaveBeenCalledWith("/staff");
    expect(screen.queryByRole("heading", { name: "Today" })).toBeNull();
  });

  it("redirects a customer away from staff pages", async () => {
    h.role = "customer";
    render(
      <StaffShell>
        <h1>Staff workspace</h1>
      </StaffShell>,
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Checking staff access",
    );
    expect(h.replace).toHaveBeenCalledWith("/account/bookings");
    expect(
      screen.queryByRole("heading", { name: "Staff workspace" }),
    ).toBeNull();
  });

  it("waits while the session is being restored", () => {
    h.status = "unknown";
    render(
      <StaffShell>
        <h1>Staff workspace</h1>
      </StaffShell>,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Checking staff access",
    );
    expect(
      screen.queryByRole("heading", { name: "Staff workspace" }),
    ).toBeNull();
  });

  it("redirects an anonymous visitor to staff login", () => {
    h.status = "anonymous";
    render(
      <StaffShell>
        <h1>Staff workspace</h1>
      </StaffShell>,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Checking staff access",
    );
    expect(h.replace).toHaveBeenCalledWith("/login?next=%2Fstaff");
    expect(
      screen.queryByRole("heading", { name: "Staff workspace" }),
    ).toBeNull();
  });

  it("allows an admin role into the same generic shell", () => {
    h.role = "owner_admin";
    render(
      <StaffShell>
        <h1>Staff workspace</h1>
      </StaffShell>,
    );
    expect(
      screen.getByRole("heading", { name: "Staff workspace" }),
    ).toBeVisible();
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("signs out and returns to login", async () => {
    render(
      <StaffShell>
        <h1>Staff workspace</h1>
      </StaffShell>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(h.signOut).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "Signing out…" })).toHaveClass(
      "staff-signout",
    );
    expect(h.replace).toHaveBeenCalledWith("/login");
  });
});
